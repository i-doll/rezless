/**
 * Choosing what runs next: the queued event, timer tick, wake or simulator task, picked by the
 * Second Life ordering rules below without changing any state. LinksetClock applies the choice.
 *
 * The rules apply in this order. For each script's next queued event (nextEvents):
 * 1. `mayRunQueued`: a script in a handler or held by a rez runs none, nor one asleep or detached in
 *    a handler, except a reset or the start of a stopped script.
 * 2. `delayChains`: behind a touch or tick llMinEventDelay holds, the later ones wait too.
 * 3. `queuedTimes`: an event waits for the script's busy handler, llMinEventDelay and the frame
 *    after its last handler.
 * 4. `takesTie`: of two events due together, which the script runs first.
 * 5. `paceAfterHandler`: an event waits a frame behind the handler that raised it, two between
 *    LSL changed or timer events.
 * 6. `resetRunsAhead`: a reset runs ahead of the event due with it.
 *
 * Across scripts (chooseNext):
 * 7. `firstQueued`: the earliest queued event, the one queued first on a tie.
 * 8. `wakeCandidate`, `busyTickCandidate`, `timerCandidate`: the earliest wake, tick held by a
 *    busy handler, and tick of an awake script.
 * 9. `taskCandidate`: the earliest simulator task; one that runs after events waits while an event
 *    is due by its time.
 * 10. `busyTickRunsNow`, then `taskRunsNow`: a held tick, then a task, run before events due with them.
 * 11. `sensorMovesToTickFrame`, `sensorWaitsForTick`, `tickRunsFirst`: a tick runs ahead of a
 *     sensor result or other event due with it.
 * 12. The queued event, the tick, then the wake.
 *
 * Before choosing, LinksetClock tells scripts out of a handler, whose state_entry has run, of held
 * motion changes. Taking applies the timer's lag and restart rules.
 */
import type { QueuedEvent } from './clock.js'
import { DELAYED_EVENTS, PACING_EXEMPT, SENSOR_EVENTS, TARGET_EVENTS, WAITS_BEHIND, delayedUntil } from './event-kinds.js'
import type { Script } from './script.js'

/** Simulator work queued with LinksetClock.scheduleTask. */
export interface Task { readonly target: Pick<Script, 'dead'>; readonly at: number; readonly run: () => void; readonly afterEvents: boolean }

/** A script's next queued event: where it is in the queue, when it runs, and what held it. */
export interface NextQueued {
  index: number
  due: number
  /** When it would have run had its script not run another a frame before. */
  waited: number
  /** When llMinEventDelay lets it run. */
  delayed: number
  /** When it would run without llMinEventDelay. */
  undelayed: number
}

/** What runs next, for LinksetClock to apply. */
export type Choice =
  /** A tick falls due while a busy handler sleeps: it is queued, held back. */
  | { readonly kind: 'busy-tick'; readonly script: Script; readonly at: number }
  | { readonly kind: 'task'; readonly task: Task }
  /** A sensor result due with its script's tick moves to the frame the tick runs in; choose again. */
  | { readonly kind: 'sensor-frame'; readonly index: number; readonly notBefore: number }
  | { readonly kind: 'event'; readonly index: number; readonly at: number; readonly waited: number }
  | { readonly kind: 'timer'; readonly script: Script; readonly at: number; readonly waited: number }
  | { readonly kind: 'wake'; readonly script: Script; readonly at: number }

/** What the choice is made from. */
export interface Scene {
  readonly queue: ReadonlyArray<QueuedEvent>
  readonly scripts: ReadonlyArray<Script>
  readonly tasks: Iterable<Task>
  readonly now: number
  readonly horizon: number
  /** Whether a script's queue has no room for another event. */
  readonly full: (script: Script) => boolean
}

/** Whether `e` is `script`'s tick that stands for the later ticks its busy handler held back. */
export const standsFor = (e: QueuedEvent, script: Script) => e.target === script && e.event === 'timer' && e.timer?.standsFor !== undefined

/**
 * Whether `e`'s script may run it now: not while it is in a handler or held by a rez, and not while
 * it sleeps or was detached in a handler, unless `e` is a reset or starts a stopped script.
 */
const mayRunQueued = (e: QueuedEvent) => !e.target.handling && !e.target.rezHeld &&
  (e.event === '__reset' || (e.event === '__running' && !e.target.running) || (e.target.wakeAt === undefined && !e.target.detachedInHandler))

/**
 * For each script, the first touch or tick that llMinEventDelay holds past when it falls due, and
 * until when: the touch and tick events queued after it wait behind it.
 */
function delayChains(queue: ReadonlyArray<QueuedEvent>) {
  const heldFrom = new Map<Script, { index: number; until: number }>()
  for (let i = 0; i < queue.length; i++) {
    const e = queue[i]!
    const until = delayedUntil(e)
    if (until > e.at && WAITS_BEHIND.has(e.event) && !heldFrom.has(e.target)) heldFrom.set(e.target, { index: i, until })
  }
  return heldFrom
}

/**
 * When `e`, at `index`, runs: after its script's busy handler ends, when llMinEventDelay or the
 * touch or tick ahead of it lets it, and a frame after the script's last handler. The second
 * frame an LSL changed or tick may wait is added by paceAfterHandler.
 */
function queuedTimes(e: QueuedEvent, index: number, held: { index: number; until: number } | undefined) {
  const v = e.target.clockView
  const due = Math.max(e.at, v.busyUntilMs)
  const delayed = Math.max(delayedUntil(e), held && index >= held.index && WAITS_BEHIND.has(e.event) ? held.until : 0)
  const undelayed = Math.max(due, v.nextEventAt(''))
  const waited = Math.max(due, delayed)
  return { index, due: Math.max(waited, v.nextEventAt('')), waited, delayed, undelayed }
}

/**
 * Whether `e` runs ahead of `first`, its script's event due at the same time: an event raised
 * early that falls due later yields to one due before it, and target checks yield to other events
 * raised since the script's last handler.
 */
function takesTie(e: QueuedEvent, first: QueuedEvent) {
  return first.raisedAt !== undefined && e.at < first.at ||
    TARGET_EVENTS.has(first.event) && !TARGET_EVENTS.has(e.event) && e.at >= e.target.clockView.lastEndedAt
}

/**
 * The chosen event waits for its `notBefore` frame, at least one frame after the handler that
 * raised it, and two after an LSL changed or tick of its kind.
 */
function paceAfterHandler(e: QueuedEvent, next: NextQueued) {
  const { event, notBefore = 0 } = e
  next.due = Math.max(next.due, notBefore, e.target.clockView.nextEventAt(event))
  next.undelayed = Math.max(next.undelayed, notBefore, e.target.clockView.nextEventAt(event))
}

/** A reset is not paced: it runs ahead of the script's next event when due with it or before. */
const resetRunsAhead = (reset: NextQueued, mine: NextQueued | undefined) => !mine || reset.due <= mine.due

/** Each script's next queued event and when it is due, respecting frame pacing and target yielding. */
export function nextEvents(queue: ReadonlyArray<QueuedEvent>) {
  const heldFrom = delayChains(queue)
  const next = new Map<Script, NextQueued>()
  const resets = new Map<Script, NextQueued>()
  for (let i = 0; i < queue.length; i++) {
    const e = queue[i]!
    if (!mayRunQueued(e)) continue
    if (PACING_EXEMPT.has(e.event)) {
      // PACING_EXEMPT holds only '__reset', which never carries a delay (delayed: 0).
      const due = Math.max(e.at, e.target.clockView.busyUntilMs)
      const reset = resets.get(e.target)
      if (!reset || due < reset.due) resets.set(e.target, { index: i, due, waited: due, delayed: 0, undelayed: due })
      continue
    }
    const times = queuedTimes(e, i, heldFrom.get(e.target))
    const mine = next.get(e.target)
    if (!mine || times.due < mine.due || times.due === mine.due && takesTie(e, queue[mine.index]!)) next.set(e.target, times)
  }
  for (const e of next.values()) paceAfterHandler(queue[e.index]!, e)
  for (const [script, reset] of resets) if (resetRunsAhead(reset, next.get(script))) next.set(script, reset)
  return next
}

/** The earliest queued event due by `horizon`; on a tie, the one queued first. */
function firstQueued(queued: ReadonlyMap<Script, NextQueued>, horizon: number) {
  let best: NextQueued | undefined
  for (const next of queued.values()) {
    if (next.due <= horizon && (next.due < (best?.due ?? Infinity) || !!best && next.due === best.due && next.index < best.index)) best = next
  }
  return best
}

/** When a sleeping script `s` wakes: when its sleep ends, or now if that has passed. */
const wakeCandidate = (s: Script, now: number) => Math.max(s.wakeAt!, now)

/**
 * When a tick of busy, sleeping `s` that falls due by its wake `w` is queued, held back, or
 * undefined. It needs room in the script's queue, unless a held tick already waits to take it in.
 */
function busyTickCandidate(scene: Scene, s: Script, w: number) {
  const tick = Math.max(s.clockView.timerFrameMs, scene.now)
  const room = () => !scene.full(s) || scene.queue.some((e) => e.target === s && e.event === 'timer' && e.held)
  return s.busy && s.clockView.timerIntervalMs > 0 && tick <= w && tick <= scene.horizon && room() ? tick : undefined
}

/**
 * When awake `s`'s next tick runs, and when it would have run had the script not run another
 * event a frame before, or undefined. A tick that falls due while one standing for the later ticks
 * of a busy handler waits goes into it. A tick waits on its simulator frame, for a busy handler,
 * llMinEventDelay and the frame after the last handler; overdue ticks of a revived crashed script
 * wait behind state_entry and on_rez.
 */
function timerCandidate(scene: Scene, s: Script, queued: ReadonlyMap<Script, NextQueued>) {
  const v = s.clockView
  if (!(v.timerIntervalMs > 0 && v.timerNextFireMs <= scene.horizon && !scene.queue.some((e) => standsFor(e, s)))) return undefined
  const waited = Math.max(v.timerNextFireMs, v.busyUntilMs, v.delayHolds(v.timerNextFireMs) ? v.delayedUntilMs : 0)
  const ahead = queued.get(s)
  const first = ahead && scene.queue[ahead.index]!
  const starting = first?.notBefore !== undefined && (first.event === 'state_entry' || first.event === 'on_rez') && first.at <= v.timerNextFireMs
  return { due: Math.max(v.timerFrameMs, waited, v.nextEventAt('timer'), starting ? ahead!.due : 0), waited }
}

/**
 * The earliest simulator task due by `horizon`. A task that runs after events waits while an event
 * is due by its time. LinksetClock drops tasks whose target is gone before choosing.
 */
function taskCandidate(scene: Scene, nextEvent: number) {
  let task: Task | undefined
  for (const candidate of scene.tasks) {
    if (candidate.afterEvents && nextEvent <= Math.max(candidate.at, scene.now)) continue
    if (candidate.at <= scene.horizon && (!task || candidate.at < task.at)) task = candidate
  }
  return task
}

/** A tick held by a busy handler is queued before the events due with it, and before a task only when due earlier. */
const busyTickRunsNow = (tickAt: number, nextEvent: number, task: Task | undefined) => tickAt <= nextEvent && (!task || tickAt < task.at)

/** A task runs before the events due with it. */
const taskRunsNow = (task: Task, nextEvent: number) => task.at <= nextEvent

/** A sensor result due with its script's tick waits for the frame the tick runs in, and runs behind it. */
function sensorMovesToTickFrame(waiting: QueuedEvent, at: number) {
  const v = waiting.target.clockView
  return SENSOR_EVENTS.has(waiting.event) && waiting.target.running && v.timerIntervalMs > 0 && waiting.at === v.timerNextFireMs &&
    v.timerFrameMs - at > 1e-6 && (waiting.notBefore ?? 0) < v.timerFrameMs ? v.timerFrameMs : undefined
}

/**
 * When a sensor result and its script's tick are due together, also under llMinEventDelay, the
 * tick runs first: it is chosen in place of the earliest tick, with when it waited from.
 */
function sensorWaitsForTick(waiting: QueuedEvent, at: number, timerAt: number) {
  const s = waiting.target
  const v = s.clockView
  if (!(SENSOR_EVENTS.has(waiting.event) && s.running && v.timerIntervalMs > 0 && at <= timerAt &&
      (at === v.delayedUntilMs || waiting.at === v.timerNextFireMs) &&
      Math.abs(at - Math.max(v.timerFrameMs, v.timerNextFireMs, v.busyUntilMs, v.delayedUntilMs, v.nextEventAt('timer'))) < 1e-6)) return undefined
  return { script: s, at, waited: Math.max(v.timerNextFireMs, v.busyUntilMs, v.delayedUntilMs) }
}

/**
 * Whether the tick of `waiting`'s script, due with it, runs ahead of it: a tick that could have run
 * before the event came up, one due with a target check, or one due with an event llMinEventDelay holds.
 */
function tickRunsFirst(waiting: QueuedEvent, at: number, timer: { script: Script; at: number; waited: number }) {
  return waiting.target === timer.script && timer.at - at < 1e-6 &&
    (timer.waited < waiting.at || timer.waited === waiting.at && TARGET_EVENTS.has(waiting.event) ||
      (waiting.event === 'touch' || DELAYED_EVENTS.has(waiting.event)) && delayedUntil(waiting) > 0)
}

/** Pick what runs next in `scene`, or null when nothing is due by its horizon. Changes nothing. */
export function chooseNext(scene: Scene): Choice | null {
  const { scripts, now, horizon } = scene
  const queued = nextEvents(scene.queue)
  const event = firstQueued(queued, horizon)
  const eventAt = event?.due ?? Infinity
  let timer: { script: Script; at: number; waited: number } | undefined
  let wake: { script: Script; at: number } | undefined
  // First tick due while busy stays at arrival slot; later ticks coalesce into one event at the final held position.
  let busyTick: { script: Script; at: number } | undefined
  for (const s of scripts) {
    // Per LSL: dead and stopped scripts don't generate timer events. Skip
    // their timer state so we don't waste catch-up iterations or accumulate
    // back-logged events that flood the script on resume.
    if (s.dead || !s.running || s.handling || s.rezHeld) continue
    if (s.wakeAt !== undefined) {
      const w = wakeCandidate(s, now)
      if (w <= horizon && w < (wake?.at ?? Infinity)) wake = { script: s, at: w }
      const tick = busyTickCandidate(scene, s, w)
      if (tick !== undefined && tick < (busyTick?.at ?? Infinity)) busyTick = { script: s, at: tick }
      continue
    }
    const tick = timerCandidate(scene, s, queued)
    if (tick && tick.due <= horizon && tick.due < (timer?.at ?? Infinity)) timer = { script: s, at: tick.due, waited: tick.waited }
  }
  const wakeAt = wake?.at ?? Infinity
  const nextEvent = Math.min(eventAt, timer?.at ?? Infinity, wakeAt)
  const task = taskCandidate(scene, nextEvent)
  if (busyTick && busyTickRunsNow(busyTick.at, nextEvent, task)) return { kind: 'busy-tick', ...busyTick }
  if (task && taskRunsNow(task, nextEvent)) return { kind: 'task', task }

  const waiting = event && scene.queue[event.index]!
  if (waiting) {
    const notBefore = sensorMovesToTickFrame(waiting, eventAt)
    if (notBefore !== undefined) return { kind: 'sensor-frame', index: event.index, notBefore }
  }
  const sensorTick = waiting && sensorWaitsForTick(waiting, eventAt, timer?.at ?? Infinity)
  if (sensorTick) timer = sensorTick
  const tickFirst = !!waiting && !!timer && tickRunsFirst(waiting, eventAt, timer)
  if (event && eventAt <= (timer?.at ?? Infinity) && !sensorTick && !tickFirst && eventAt <= wakeAt) {
    return { kind: 'event', index: event.index, at: eventAt, waited: event.waited }
  }
  if (timer && timer.at <= wakeAt) return { kind: 'timer', ...timer }
  return wake ? { kind: 'wake', ...wake } : null
}
