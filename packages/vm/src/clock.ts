/**
 * Virtual clock + event queue.
 *
 * The clock is the only source of "time" in the VM. Tests advance it
 * explicitly (`vm.advanceTime` / `linkset.advanceTime`); a script in
 * `llSleep` or a builtin delay is suspended until its wake time while the
 * clock runs other scripts' events. Real wall-clock time is never read.
 *
 * The queue is **linkset-wide**, or world-wide for linksets in a `World`:
 * every script shares one `now` and one event queue. Each queued event carries a `target: Script`
 * — the script whose handler will run when the event fires. Per-script
 * state (timer interval, llGetTime reference) lives on `ScriptClockView`,
 * a thin facade exposed to builtins as `ctx.state.clock`.
 */
import { EventQueue } from './event-queue.js'
import type { Script } from './script.js'

export interface QueuedEvent {
  /** Virtual ms timestamp at which this event becomes ready to fire. */
  readonly at: number
  /** Script whose handler is invoked when the event fires. */
  readonly target: Script
  readonly event: string
  readonly payload: Record<string, unknown>
  /** Set on an event that was queued again: whether it was held back for a sleeping handler. */
  readonly held?: boolean
  /** Came up while the handler was busy, or held back as then: released in the order it came up. */
  readonly busy?: boolean
  /** A touch event carried out of a handler that spun, through a take or a detach. */
  readonly carried?: Carried
  /** How many rezzes inside the running handler it waited through, if any. */
  readonly rezzes?: number
  /** When an event due later came up and was judged, if before `at`. */
  readonly raisedAt?: number
  /** The earliest it may run, if after `at`: it comes up at `at` but runs a frame later. */
  readonly notBefore?: number
  /** On a timer tick: what the scheduler keeps of when it was due. */
  readonly timer?: TimerMarks
  /** On a touch event: how it merged and where it waits. */
  readonly touch?: TouchMarks
  /** On a land event: how it was held in a sleep and released. */
  readonly land?: LandMarks
  /** On on_damage: the delivery of a damage in progress that its handler starts and ends. */
  readonly damage?: DamageDelivery
}

/** What the scheduler keeps of a queued event apart from its payload, the event's own data. */
export type EventMarks = Pick<QueuedEvent, 'timer' | 'touch' | 'land' | 'damage'>

/** The marks `e` carries, without the ones it has none of. */
export const marksOf = (e: EventMarks): EventMarks =>
  ({ ...(e.timer && { timer: e.timer }), ...(e.touch && { touch: e.touch }), ...(e.land && { land: e.land }), ...(e.damage && { damage: e.damage }) })

/** One script's part in a damage in progress, active while its handler runs. */
export interface DamageDelivery {
  active: boolean
  readonly complete: () => void
}

/** How a land event was held in a sleep and released. */
export interface LandMarks {
  /**
   * Released at a wake, with the release's LandTail once it holds land_collision events. It reads
   * the prim's position when it runs.
   */
  here?: LandTail | true
  /** On a held land_collision_end: its object touched the land again after it. */
  readonly reopened?: true
}

/** How a touch event merged with others and where it waits among them. */
export interface TouchMarks {
  /** A touch_start waiting behind another avatar's touch_end; see lateIn for `'merged'`. */
  readonly late?: true | 'merged'
  /** One of the touch events of a click pressed while a touch_start runs for a click that ended before it began. */
  readonly again?: true
  /** A touch moved ahead of an earlier touch_start: it keeps that place. */
  readonly ahead?: true
  /** The touch events one merge made, which keep their order when released. */
  readonly group?: object
  /** On a merged event: when each detected click came up, in the order they are listed. */
  readonly at?: ReadonlyArray<number>
}

/** A timer tick's lag and schedule. A tick waiting in the queue has them changed in place. */
export interface TimerMarks {
  /** When a tick that an llSetTimerEvent call queued was due, and the interval it was due on. */
  due?: number
  interval?: number
  /** When it could first have run behind another handler: its lag counts from then. */
  passedAt?: number
  /**
   * On a tick that stands for the later ticks a busy handler held back: when the first of them was
   * due, or Infinity once a trip through inventory means it no longer starts the schedule again.
   * Later ticks still merge into it, also after an llSetTimerEvent call in the busy handler.
   */
  standsFor?: number
}

/** Whether `e` is `script`'s tick that stands for the later ticks its busy handler held back. */
const standsFor = (e: QueuedEvent, script: Script) => e.target === script && e.event === 'timer' && e.timer?.standsFor !== undefined

/** When `e` came up: before it falls due for a prim change a frame late. */
export const cameUp = (e: QueuedEvent) => e.raisedAt ?? e.at

/**
 * `plain`, the waiting events of a handler whose touch events were carried through `rezzes` takes
 * or detaches, split into those that run ahead of the carried events and those that run behind
 * them, ahead of the held-back click, each in the order it runs. Events of a held kind keep their
 * place.
 *
 * In SL, LSL runs on_rez, the carried click, then every other event in arrival order,
 * then the held-back click (prior sleep listens, detach attach, wear attach, post-rez
 * listens, and subsequent on_rez/attach events). SLua runs on_rez first and, on each rez,
 * reverses waiting events (including carried clicks) while keeping later on_rez order.
 */
function aroundCarried(plain: ReadonlyArray<QueuedEvent>, rezzes: number, slua: boolean): [QueuedEvent[], QueuedEvent[]] {
  if (!rezzes) return [[...plain], []]
  const from = plain.findIndex((e) => e.event === 'on_rez')
  const stays = (e: QueuedEvent, i: number) => i <= from || HELD_ORDER.has(e.event)
  const moves = plain.filter((e, i) => !stays(e, i))
  if (!slua) return [plain.filter(stays), moves]
  // null stands for the carried click.
  const came = (n: number) => moves.filter((e) => Math.min(e.rezzes ?? 0, rezzes) === n)
  let order: Array<QueuedEvent | null> = [null, ...came(rezzes)]
  for (let n = rezzes - 1; n >= 0; n--) {
    const loose = order.filter((e) => e?.event !== 'on_rez').reverse()
    order = [...order.map((e) => e?.event === 'on_rez' ? e : loose.shift()!), ...came(n)]
  }
  const click = order.indexOf(null)
  const ahead = order.slice(0, click) as QueuedEvent[]
  return [[...plain.filter((e, i) => i <= from), ...ahead, ...plain.filter((e, i) => i > from && HELD_ORDER.has(e.event))], order.slice(click + 1) as QueuedEvent[]]
}

/** How many takes or detaches inside their handler the carried events among `events` came through. */
const carriedRezzes = (events: ReadonlyArray<QueuedEvent>) => Math.max(0, ...events.filter((e) => e.carried).map((e) => e.rezzes ?? 0))

/**
 * Events Second Life holds back while a handler sleeps. When the handler wakes or ends they go
 * behind the events that waited for it, in this order, whatever order they came up in. Events
 * of one rank keep the order they came up in.
 */
const HELD_ORDER: ReadonlyMap<string, number> = new Map([
  ['timer', 0], ['sensor', 1], ['no_sensor', 1],
  ['at_target', 2], ['not_at_target', 2], ['at_rot_target', 2], ['not_at_rot_target', 2],
  // land_collision_start runs ahead of a collision_start that came up before it.
  ['land_collision_start', 2.5], ['collision_start', 3], ['collision', 3],
  ['touch_start', 4], ['touch', 5], ['touch_end', 6], ['changed', 7], ['__unseated', 7], ['__ownerChanged', 7],
  // game_control runs after touch, stand changed, and collision_start, and before collision_end.
  ['game_control', 8],
  ['collision_end', 9], ['land_collision', 9], ['land_collision_end', 9],
])

/** How a touch event came through a take or a detach out of a handler that spun. */
export interface Carried {
  /** It came up in the sleep after the busy part, not before the busy part ended. */
  readonly late: boolean
  /** It was held back and came up after the handler began, so a later click merges into it. */
  readonly takesIn: boolean
  /** It was held back behind an event of its kind, so it runs among the held events. */
  readonly behind: boolean
  /** It came through a detach and wear rather than a take. */
  readonly detached?: boolean
  /** SLua loses it, unless a second take or detach in the same handler brings it back. */
  readonly lost?: boolean
}

/** How `schedule` queues an event besides its payload. */
export type ScheduleFlags = { carried?: Carried | undefined; busy?: boolean; rezzes?: number | undefined } & EventMarks

/** Changes to running state held from the rest of a handler that was busy at a detach; they take no event slot. */
export const HELD_CONTROL: ReadonlySet<string> = new Set(['__running', '__scriptState'])

/** How many of `events` count against MAX_PENDING_EVENTS. */
const counted = (events: ReadonlyArray<QueuedEvent>) => events.filter((e) => !HELD_CONTROL.has(e.event)).length

/** `changed` and the events a rez raises that run as `changed`. */
const CHANGED_EVENTS: ReadonlySet<string> = new Set(['changed', '__unseated', '__ownerChanged'])
const changedName = (event: string) => CHANGED_EVENTS.has(event) ? 'changed' : event

type TouchKind = 'touch_start' | 'touch' | 'touch_end'
const TOUCH_KINDS: ReadonlyArray<TouchKind> = ['touch_start', 'touch', 'touch_end']
interface DetectedTouch { readonly key?: string }

/**
 * Merge events that wait together: held back in a sleep, or behind llMinEventDelay.
 *
 * Wait-merging rules (sleeps or llMinEventDelay):
 * - Repeated clicks from one avatar merge into one touch_start (first face), one touch, and one touch_end (last face).
 * - Multi-avatar clicks coalesce in each avatar's first click order for touch_start and each avatar's last click order for touch/touch_end.
 * - Distinct changed flags bit-OR into a single changed event; keyed object collisions merge in first-seen order, with later entries replacing earlier ones for the same key.
 */
function mergeHeld(events: ReadonlyArray<QueuedEvent>): QueuedEvent[] {
  const held = mergeIntoCarried(events)
  const merged: QueuedEvent[] = []
  const land = new Map<string, number>()
  const touches: { slot?: number; parts: TouchPart[] } = { parts: [] }
  const collisions = new Map<string, number>()
  let changed: number | undefined
  let gameControl: number | undefined
  let landEnd: number | undefined
  for (const e of held) {
    // A release followed by a press during sleep coalesces into one game_control for the press.
    if (e.event === 'game_control') {
      if (gameControl === undefined) gameControl = merged.push(e) - 1
      else merged[gameControl] = { ...merged[gameControl]!, payload: e.payload }
      continue
    }
    if (CHANGED_EVENTS.has(e.event)) {
      if (changed === undefined) changed = merged.push(e) - 1
      else {
        // The event a rez raises keeps its name: it runs after attach.
        const first = merged[changed]!
        merged[changed] = {
          ...first,
          event: e.event === 'changed' ? first.event : e.event,
          payload: { changes: (first.payload['changes'] as number) | (e.payload['changes'] as number) },
        }
      }
      continue
    }
    if (LAND_EVENTS.has(e.event)) {
      // The end kept is the last contact's; a contact that starts after it marks it as reopened.
      if (landEnd !== undefined && e.event !== 'land_collision') {
        const end = merged[landEnd]!
        merged[landEnd] = e.event === 'land_collision_end' ? e : { ...end, land: { ...end.land, reopened: true } }
      }
      const kept = land.get(e.event) ?? 0
      if (kept < (e.event === 'land_collision' ? HELD_LAND_COLLISIONS : 1)) {
        land.set(e.event, kept + 1)
        if (e.event === 'land_collision_end') landEnd = merged.length
        merged.push(e)
      }
      continue
    }
    const detected = e.payload['detected'] as ReadonlyArray<DetectedTouch> | undefined
    const keyed = !!detected?.length && detected.every((entry) => entry.key !== undefined)
    if (COLLISION_EVENTS.has(e.event) && keyed) {
      const at = collisions.get(e.event)
      if (at === undefined) {
        collisions.set(e.event, merged.push(e) - 1)
        continue
      }
      const first = merged[at]!
      const entries = [...first.payload['detected'] as DetectedTouch[]]
      for (const entry of detected!) {
        const same = entries.findIndex((x) => x.key!.toLowerCase() === entry.key!.toLowerCase())
        if (same < 0) entries.push(entry)
        else entries[same] = entry
      }
      merged[at] = { ...first, payload: { ...first.payload, num_detected: entries.length, detected: entries } }
      continue
    }
    if (!TOUCH_EVENTS.has(e.event) || !keyed || e.touch?.late || e.touch?.ahead || e.carried) {
      merged.push(e)
      continue
    }
    // When each click came up; an event merged before carries its clicks' own times.
    const arrived = e.touch?.at
    touches.slot ??= merged.push(e) - 1
    const again = !!e.touch?.again
    detected.forEach((entry, i) => touches.parts.push({ kind: e.event as TouchKind, entry, at: arrived?.[i] ?? e.at, seq: touches.parts.length, again }))
  }
  if (touches.slot !== undefined) merged.splice(touches.slot, 1, ...touchGroup(touches.parts, merged[touches.slot]!))
  return merged
}

/**
 * Merge each new touch event into the last carried held-back touch event of its kind
 * (never into unheld carried clicks, and missing kinds stay standalone).
 */
function mergeIntoCarried(held: ReadonlyArray<QueuedEvent>): QueuedEvent[] {
  const out: QueuedEvent[] = []
  const last = new Map<string, number>()
  for (const e of held) {
    const detected = e.payload['detected'] as ReadonlyArray<DetectedTouch> | undefined
    if (!TOUCH_EVENTS.has(e.event) || !detected?.length || detected.some((d) => d.key === undefined) || e.touch?.late) {
      out.push(e)
      continue
    }
    if (e.carried) {
      const at = out.push(e) - 1
      if (e.carried.takesIn) last.set(e.event, at)
      continue
    }
    const at = last.get(e.event)
    if (at === undefined) {
      out.push(e)
      continue
    }
    const into = out[at]!
    const entries = [...into.payload['detected'] as DetectedTouch[]]
    const times = [...into.touch?.at ?? entries.map(() => into.at)]
    const arrived = e.touch?.at
    // As in touchGroup: an avatar's later click keeps its first touch_start and its last touch and touch_end.
    detected.forEach((entry, i) => {
      const same = entries.findIndex((x) => x.key!.toLowerCase() === entry.key!.toLowerCase())
      if (same < 0) {
        entries.push(entry)
        times.push(arrived?.[i] ?? e.at)
      } else if (e.event !== 'touch_start') {
        entries[same] = entry
        times[same] = arrived?.[i] ?? e.at
      }
    })
    const order = entries.map((_, i) => i).sort((a, b) => times[a]! - times[b]!)
    out[at] = { ...into, payload: { ...into.payload, num_detected: entries.length, detected: order.map((i) => entries[i]!) }, touch: { ...into.touch, at: order.map((i) => times[i]!) } }
  }
  return out
}

/**
 * Order carried touch events for SLua: reverses each run (up to touch_end or busy/sleep boundary)
 * while dropping uncarried `touch` repeats unless merged from a spin/stuck click.
 */
function sluaCarriedOrder(held: ReadonlyArray<QueuedEvent>, carriedAs: ReadonlyMap<QueuedEvent, Carried>): QueuedEvent[] {
  const out = held.filter((e) => e.event !== 'touch' || carriedAs.has(e))
  const slots = out.flatMap((e, i) => carriedAs.has(e) ? [i] : [])
  const part = (e: QueuedEvent) => carriedAs.get(e)!.late
  let run: QueuedEvent[] = []
  const order: QueuedEvent[] = []
  for (const [k, i] of slots.entries()) {
    const e = out[i]!
    run.unshift(e)
    const next = slots[k + 1] === undefined ? undefined : out[slots[k + 1]!]!
    const land = (x?: QueuedEvent) => !!x && LAND_EVENTS.has(x.event)
    if ((e.event === 'touch_end' || land(e) && e.event !== 'land_collision_start') && !land(next) || !next || part(next) !== part(e)) order.push(...run.splice(0))
  }
  slots.forEach((i, k) => { out[i] = order[k]! })
  return out
}

type TouchPart = { kind: TouchKind; entry: DetectedTouch; at: number; seq: number; again: boolean }

/**
 * Which of `events` wait behind the touch_end as late touch_start events. One marked `'merged'`
 * waits only when a touch_end among `events` lists its avatar among others, and otherwise keeps
 * its place. Neither merges with other touch_start events.
 */
function lateIn(events: ReadonlyArray<QueuedEvent>): (e: QueuedEvent) => boolean {
  const listed = (e: QueuedEvent) => (e.payload['detected'] as ReadonlyArray<DetectedTouch> | undefined) ?? []
  return (e) => e.touch?.late === true || e.touch?.late === 'merged' &&
    events.some((t) => t.event === 'touch_end' && listed(t).length > 1 && listed(t).some((d) => d.key?.toLowerCase() === listed(e)[0]?.key?.toLowerCase()))
}

/** The touch events `parts` merge into, made from `first`. */
function touchGroup(parts: ReadonlyArray<TouchPart>, merged: QueuedEvent): QueuedEvent[] {
  // Each merged event gets only touch marks: the first event's other marks went with its payload.
  const { timer: _, land: __, damage: ___, ...first } = merged
  type Clicks = Map<string, Partial<Record<TouchKind, TouchPart>>>
  const clicks: Clicks = new Map()
  // Clicks pressed while a touch_start runs for a click that ended before it began wait as one
  // click behind it.
  const again: Clicks = new Map()
  // The rules follow the order the events are in; the times only order each merged event's list.
  for (const part of parts) {
    const by = part.entry.key!.toLowerCase()
    const into = part.again ? again : clicks
    const click = into.get(by) ?? {}
    into.set(by, click)
    if (part.kind === 'touch_start') {
      if (!click.touch_start && !click.touch && !click.touch_end) click.touch_start = part
    } else if (part.kind === 'touch_end' || click.touch || !click.touch_end) click[part.kind] = part
  }
  const group = (clicks: Clicks, marks: TouchMarks) => {
    const tag = {}
    return TOUCH_KINDS.flatMap((kind): QueuedEvent[] => {
      // Merged touch_end lists avatars in release order in both LSL and SLua.
      const kept = [...clicks.values()].flatMap((click) => click[kind] ?? []).sort((x, y) => x.at - y.at || x.seq - y.seq)
      if (!kept.length) return []
      const payload = { num_detected: kept.length, detected: kept.map((p) => p.entry) }
      return [{ ...first, at: Math.min(...kept.map((p) => p.at)), event: kind, payload, touch: { at: kept.map((p) => p.at), group: tag, ...marks } }]
    })
  }
  return [...group(clicks, {}), ...group(again, { again: true })]
}

const TOUCH_EVENTS: ReadonlySet<string> = new Set(TOUCH_KINDS)

/** Sort by time while keeping merged touch groups together in canonical touch_start/touch/touch_end order so releases cannot overtake starts. */
function byTimeKeepingTouches(events: ReadonlyArray<QueuedEvent>): QueuedEvent[] {
  const sorted = [...events].sort((a, b) => a.at - b.at)
  const groups = new Map<unknown, number[]>()
  sorted.forEach((e, i) => {
    const group = e.touch?.group
    if (group) groups.set(group, [...groups.get(group) ?? [], i])
  })
  for (const slots of groups.values()) {
    const members = slots.map((i) => sorted[i]!).sort((a, b) => TOUCH_KINDS.indexOf(a.event as TouchKind) - TOUCH_KINDS.indexOf(b.event as TouchKind))
    slots.forEach((i, k) => { sorted[i] = members[k]! })
  }
  return sorted
}
const SENSOR_EVENTS: ReadonlySet<string> = new Set(['sensor', 'no_sensor'])

const heldKind = (event: string) => event === 'no_sensor' ? 'sensor' : changedName(event)

/**
 * Events held back by a busy handler when one of their kind is already waiting (first of each kind
 * stays in arrival order; e.g. 2 changed events for multiple drops/recolors, merged later clicks,
 * 2 ticks across multiple intervals, 2 sensor events across multiple scans).
 */
const BUSY_HELD: ReadonlySet<string> = new Set([...CHANGED_EVENTS, ...TOUCH_EVENTS, 'timer', ...SENSOR_EVENTS,
  'collision', 'collision_end', 'game_control'])

/** Events dropped by a busy handler when one of their kind is already waiting (e.g. second land contact, redundant target events). */
const BUSY_DROPPED: ReadonlySet<string> = new Set(['land_collision_start', 'land_collision', 'land_collision_end',
  'at_target', 'not_at_target', 'at_rot_target', 'not_at_rot_target'])

/** Equivalence key used by busy handlers to group holding/dropping (collision_end shares holding state with collision). */
function busyKind(event: string): string {
  if (event === 'not_at_target') return 'at_target'
  if (event === 'not_at_rot_target') return 'at_rot_target'
  return heldKind(event)
}
const COLLISION_ORDER = ['collision_start', 'collision', 'collision_end']
const COLLISION_EVENTS: ReadonlySet<string> = new Set(COLLISION_ORDER)

const detectedKeys = (payload: Record<string, unknown>) =>
  ((payload['detected'] as ReadonlyArray<{ key?: string }> | undefined) ?? []).flatMap((d) => d.key ? [d.key.toLowerCase()] : [])

/** Land drops during a long sleep coalesce to one start, one end, and up to four land_collision events (reading live position on fire). */
const LAND_EVENTS: ReadonlySet<string> = new Set(['land_collision_start', 'land_collision', 'land_collision_end'])

/** The avatars the touch events in `events` list. */
const clicksBy = (events: ReadonlyArray<QueuedEvent>) =>
  new Set(events.filter((e) => TOUCH_EVENTS.has(e.event)).flatMap((e) => (e.payload['detected'] as ReadonlyArray<DetectedTouch> | undefined ?? []).map((d) => d.key?.toLowerCase())))

/** The events of the one land contact held in `held`, and with `objects` of the one contact with an object; a kind with more or fewer than one start gives none. */
function heldContact(held: ReadonlyArray<QueuedEvent>, objects: boolean): QueuedEvent[] {
  const one = (kinds: ReadonlySet<string>, start: string) => {
    const contact = held.filter((e) => kinds.has(e.event))
    return contact.filter((e) => e.event === start).length === 1 ? contact : []
  }
  const land = one(LAND_EVENTS, 'land_collision_start')
  return objects ? held.filter((e) => land.includes(e) || one(COLLISION_EVENTS, 'collision_start').includes(e)) : land
}

/** Whether a contact event runs ahead of the touch_end of the click it is held inside. */
const insideClick = (e: QueuedEvent) => e.event === 'land_collision_start' || e.event === 'collision_start' || e.event === 'collision'
const HELD_LAND_COLLISIONS = 4

/**
 * Held land events released together, carried in their `land.here`: the script's events taken
 * by then, and how many land_collision ran. A copy of the script keeps its own count.
 */
export interface LandTail {
  readonly script: Script; readonly since: number; limit?: number; ran: number; dropped: number
  readonly copies: WeakMap<Script, LandTail>
}

function landTailOf(tail: LandTail, script: Script): LandTail {
  if (tail.script === script) return tail
  let copy = tail.copies.get(script)
  if (!copy) tail.copies.set(script, copy = { script, since: 0, ran: 0, dropped: 0, copies: tail.copies })
  return copy
}

/** Events that wait behind one llMinEventDelay holds back. */
const WAITS_BEHIND: ReadonlySet<string> = new Set([...TOUCH_EVENTS, 'timer'])

/**
 * Events llMinEventDelay spaces out; other events are not delayed (delayed events queue through
 * at delay boundaries while unrelated events run normally).
 */
export const DELAYED_EVENTS: ReadonlySet<string> = new Set(['timer', 'touch_start', 'sensor', 'no_sensor'])

/** Events a script can hold in its queue; more are dropped, as in Second Life. */
export const MAX_PENDING_EVENTS = 64

/** `seconds` to the nearest microsecond: the SLua script clock. */
export const toMicroseconds = (seconds: number) => Math.round(seconds * 1e6) / 1e6

/** One region simulator frame, at 45 frames a second. */
export const SIM_FRAME_MS = 1000 / 45

/** `ms` rounded up to whole simulator frames; within `slack` (10 µs by default) of a frame counts as on it. */
const framesFor = (ms: number, slack = 0.01) => Math.ceil((ms - slack) / SIM_FRAME_MS) * SIM_FRAME_MS

/**
 * How close a sleep of `ms` may end to a frame and count as on it: 10 µs, or half a float's step
 * at `ms` past 256 s, where a whole-frame sleep reaches the script more than 10 µs past its frame,
 * and never more than half a frame.
 */
function sleepSlack(ms: number) {
  const step = ms >= 1000 ? 2 ** (Math.floor(Math.log2(ms / 1000)) - 24) * 1000 : 0
  return Math.min(Math.max(0.01, step), SIM_FRAME_MS / 2)
}

/** `ms` rounded up to whole simulator frames, as a sleep or llMinEventDelay of `ms` rounds it. */
const sleepFrames = (ms: number) => framesFor(ms, sleepSlack(ms))

/**
 * How long a sleep or forced delay of `ms` that starts at `now` lasts: to the first simulator
 * frame on or after its end, counting from the call frame even after a mid-frame spin.
 */
export function waitFrames(now: number, from: number, ms: number) {
  const past = (now - from) % SIM_FRAME_MS
  const into = past < 0.01 || SIM_FRAME_MS - past < 0.01 ? 0 : past
  return ms > 0 ? framesFor(into + Math.max(ms, 0.02), sleepSlack(ms)) - into : 0
}

/** When llMinEventDelay lets a queued event run, or 0 when it doesn't delay it. */
function delayedUntil(e: QueuedEvent): number {
  const v = e.target.clockView
  if (DELAYED_EVENTS.has(e.event)) return v.delayHolds(cameUp(e)) ? v.delayedUntilMs : 0
  return e.event === 'touch' ? v.touchDelayUntil() : 0
}

/**
 * Events exempt from handler pacing (only __reset; held running-state changes after a detach still wait behind on_rez and attach).
 */
const PACING_EXEMPT: ReadonlySet<string> = new Set(['__reset'])

/** Events whose second queued occurrence runs 2 simulator frames apart in LSL vs 1 in SLua. */
const LSL_TWO_FRAMES: ReadonlySet<string> = new Set(['changed', 'timer'])


/** The events llTarget and llRotTarget raise at each check. */
const TARGET_EVENTS: ReadonlySet<string> = new Set(['at_target', 'not_at_target', 'at_rot_target', 'not_at_rot_target'])

/** The kind a reset leaves as the script's last handler: no event follows it closer than a frame. */
const RESTART = '__restart'

/** Linkset-wide clock. One instance per Linkset. */
export class LinksetClock {
  /** Virtual milliseconds since linkset construction. Strictly monotonic. */
  private time = 0
  private readonly timeListeners = new Set<(now: number) => void>()

  get now(): number { return this.time }
  set now(value: number) {
    this.time = value
    for (const update of this.timeListeners) update(value)
  }

  /** Continuous simulator properties update before scripts observe the new time. */
  onAdvance(update: (now: number) => void): () => void {
    this.timeListeners.add(update)
    return () => { this.timeListeners.delete(update) }
  }

  /** @param startUnixTime Unix time in seconds when `now` is 0. */
  constructor(readonly startUnixTime = 0) {}

  /** Wall-clock time in microseconds since the Unix epoch, floored. */
  unixMicros(): number {
    return Math.floor(this.startUnixTime * 1e6 + this.now * 1000)
  }

  private readonly tasks = new Set<{ target: Pick<Script, 'dead'>; at: number; run: () => void; afterEvents: boolean }>()

  /**
   * Simulator work follows its target's lifetime, even while script handlers
   * sleep. It runs before the events due at the same instant, or after them
   * with `afterEvents`.
   */
  scheduleTask(target: Pick<Script, 'dead'>, at: number, run: () => void, afterEvents = false): () => void {
    const task = { target, at, run, afterEvents }
    this.tasks.add(task)
    return () => { this.tasks.delete(task) }
  }

  /** The last change in motion each script in a handler has not been told of yet. */
  private readonly unseenMoving = new Map<Script, (at: number) => void>()

  /**
   * Keep a change in its object's motion from `script` while it is in a handler; `settle`
   * runs when the script wakes or its handler ends. A later change replaces it.
   */
  holdMoving(script: Script, settle: (at: number) => void): void {
    this.unseenMoving.set(script, settle)
  }

  private settleMoving(script: Script, at: number): void {
    const settle = this.unseenMoving.get(script)
    if (!settle) return
    this.unseenMoving.delete(script)
    if (!script.dead) settle(at)
  }

  private readonly queue = new EventQueue()

  /** How many script handlers are running now, one inside another when a handler drives another. */
  handlersRunning = 0
  private requeueing = false

  /** Queue again events that were waiting for a stopped script: they came up before, not now. */
  scheduleWaiting(target: Script, events: ReadonlyArray<{ event: string; payload: Record<string, unknown> } & EventMarks>): void {
    this.requeueing = true
    try {
      for (const e of events) this.schedule(target, this.now, e.event, e.payload, undefined, this.now, marksOf(e))
    } finally {
      this.requeueing = false
    }
  }

  /**
   * Schedule a one-shot event on `target`'s handler at virtual time `at`.
   * A stopped or crashed script never gets an event raised while it is down;
   * the events it already held wait for it. A script holds at most
   * MAX_PENDING_EVENTS queued events, counting those waiting while it is
   * stopped; further events are dropped. Pass `held` to queue again an event
   * that was waiting, with what `heldBack` said of it. An event judged at `at` that falls due
   * later, at `dueAt`, keeps what it was judged then.
   */
  schedule(target: Script, at: number, event: string, payload: Record<string, unknown> = {}, held?: boolean, dueAt = at, { carried, busy: keptBusy = false, rezzes, ...marks }: ScheduleFlags = {}): void {
    // Events raised inside a handler run at least one frame later; control events aren't script events except changed aliases.
    const raised = !event.startsWith('__') || CHANGED_EVENTS.has(event)
    const notBefore = held === undefined && !this.requeueing && this.handlersRunning > 0 && raised ? this.now + SIM_FRAME_MS : 0
    if (event !== '__reset' && !target.running) return
    // Events arriving before a script starts are dropped.
    if (!target.hasStarted && !event.startsWith('__')) return
    // A land contact ending at wake runs behind the held land_collision events paced out after it.
    if (LAND_EVENTS.has(event) && held === undefined) {
      for (const e of this.queue.events) if (this.paced(target, e) && e.at > dueAt) dueAt = e.at
    }
    // Due now, in the middle of a sleep: held back even at the instant the handler began.
    const wakeAt = target.wakeAt
    // A busy handler holds events back until it sleeps or ends, also those it raises itself.
    let busy = false
    if (held === undefined && at <= this.now) {
      if (target.busy) {
        const collision = COLLISION_EVENTS.has(event) ? this.busyCollisionHeld(target, event, payload) : false
        if (collision === undefined || BUSY_DROPPED.has(event) && this.waitsFor(target, event)) return
        held = busy = COLLISION_EVENTS.has(event) ? collision : BUSY_HELD.has(event) && this.waitsFor(target, event)
      } else if (wakeAt !== undefined && wakeAt > this.now) {
        held = true
        // In sleep after a busy phase, events whose kind waited while busy retain arrival order.
        busy = BUSY_HELD.has(event) && this.waitsFor(target, event, target.handlerStartedAt)
      }
    }
    held &&= HELD_ORDER.has(event)
    if (dueAt > at) held ??= false
    const queued: QueuedEvent = { at: dueAt, ...(dueAt > at && { raisedAt: at }), ...(notBefore > dueAt && { notBefore }), target, event, payload, ...(held !== undefined && { held }), ...((target.busy && at <= Math.max(wakeAt ?? 0, this.now) || held && busy || !!carried || keptBusy) && { busy: true }), ...(carried && { carried }), ...(rezzes && { rezzes }), ...marksOf(marks) }
    // A game_control press overwrites an earlier waiting input from the same handler's sleep, while busy-held input keeps its slot.
    if (held && event === 'game_control') {
      const since = target.handlerStartedAt
      const waiting = this.queue.events.findIndex((e) => e.target === target && e.event === event && !(e.busy && e.held === false) && e.payload['heldFor'] === since && e.at <= this.now)
      if (waiting >= 0) {
        this.queue.replace(waiting, { ...this.queue.events[waiting]!, payload })
        return
      }
    }
    if (held && at <= this.now) {
      // A click or a change that merges into one already held back takes no room of its own.
      if (this.mergeWaiting(target, this.queue.events.filter((e) => e.target === target && e.held && cameUp(e) <= this.now), queued)) return
    }
    if (event !== '__reset' && !HELD_CONTROL.has(event) && this.full(target)) return
    this.queue.push(queued)
  }

  /** Queue `event` one simulator frame later (behind messages sent after it, into any post-call state change). */
  scheduleNextFrame(target: Script, event: string, payload: Record<string, unknown>): void {
    this.schedule(target, this.now, event, payload, undefined, this.now + SIM_FRAME_MS)
  }

  private full(target: Script): boolean {
    return this.pending(target) >= MAX_PENDING_EVENTS
  }

  /** Per-object collision hold rule while busy: first contact runs in arrival order, overlapping later contacts merge/hold, duplicate starts drop. */
  private busyCollisionHeld(target: Script, event: string, payload: Record<string, unknown>): boolean | undefined {
    const waiting = this.queue.events.filter((e) => e.target === target && e.at <= this.now && COLLISION_EVENTS.has(e.event))
    const keys = detectedKeys(payload)
    const same = (e: QueuedEvent) => !keys.length || detectedKeys(e.payload).some((k) => keys.includes(k))
    const waits = (kind: string, held?: boolean) => waiting.some((e) => e.event === kind && (held === undefined || !!e.held === held) && same(e))
    if (event === 'collision') return waits('collision') || waits('collision_end') || waits('collision_start', true)
    if (event === 'collision_end') return waits('collision_end') || waits('collision', true) || waits('collision_start', true)
    if (!waiting.some((e) => e.event === 'collision_start')) return false
    return waits('collision', true) ? undefined : true
  }

  /** Whether an event of `event`'s kind waits for `target`; with `since`, one that came up while busy after it. */
  private waitsFor(target: Script, event: string, since?: number): boolean {
    const kinds = event === 'collision_end' ? ['collision', 'collision_end'] : [busyKind(event)]
    return this.queue.events.some((e) => e.target === target && !e.held && cameUp(e) <= this.now && (since === undefined || cameUp(e) > since && e.busy === true)
      && kinds.includes(busyKind(e.event)))
  }

  /** Queue a touch event, merging waiting clicks under `llMinEventDelay` (touch_start keeps first face, touch/touch_end take last). */
  scheduleTouch(target: Script, event: string, payload: Record<string, unknown>, held?: boolean, touch?: TouchMarks): void {
    // A sleeping script's events go through the sleep's own merge in schedule().
    if (target.clockView.minEventDelayMs > 0 && target.running && target.wakeAt === undefined) {
      const before = this.queue.events.filter((e) => e.target === target && !e.held && TOUCH_EVENTS.has(e.event))
      if (this.mergeWaiting(target, before, { at: this.now, target, event, payload, ...(touch && { touch }) })) return
    }
    this.schedule(target, this.now, event, payload, held, this.now, touch && { touch })
  }

  /** Merge `queued` into `before` in place, or drop if the target queue has no room. */
  private mergeWaiting(target: Script, before: ReadonlyArray<QueuedEvent>, queued: QueuedEvent): boolean {
    if (!before.length) return false
    const after = mergeHeld([...before, queued])
    if (after.length > before.length && this.pending(target) + after.length - before.length > MAX_PENDING_EVENTS) return true
    const at = this.queue.events.indexOf(before[0]!)
    for (const e of before) this.queue.splice(this.queue.events.indexOf(e), 1)
    this.queue.splice(at, 0, ...after)
    return true
  }

  /**
   * Let a touch_start held back in a sleep through, ahead of the touch waiting un-held for the
   * same script that its click joined. touch_start events moved there one after another merge.
   */
  putAhead(start: QueuedEvent): void {
    const waiting = (e: QueuedEvent) => e.target === start.target && e.event === 'touch' && e.held === false && e.at <= this.now
    const from = this.queue.events.indexOf(start)
    if (from < 0 || !this.queue.events.some(waiting)) return
    this.queue.splice(from, 1)
    const to = this.queue.events.findIndex(waiting)
    const before = this.queue.events[to - 1]
    if (before?.target === start.target && before.event === 'touch_start' && before.held === false) {
      const detected = [...before.payload['detected'] as unknown[], ...start.payload['detected'] as unknown[]]
      this.queue.replace(to - 1, { ...before, payload: { ...before.payload, num_detected: detected.length, detected } })
    } else this.queue.splice(to, 0, { ...start, at: Math.min(start.at, this.queue.events[to]!.at), held: false })
  }

  /** Move the touch `target` raised last to just ahead of the last touch_start that lists `by`. */
  putTouchAhead(target: Script, by: string): void {
    const last = (match: (e: QueuedEvent) => boolean) => this.queue.events.reduce((found, e, i) => e.target === target && e.at <= this.now && match(e) ? i : found, -1)
    const from = last((e) => e.event === 'touch')
    const to = last((e) => e.event === 'touch_start' && detectedKeys(e.payload).includes(by))
    if (to < 0 || from < to) return
    const [moved] = this.queue.splice(from, 1)
    const { group: _, ...touch } = moved!.touch ?? {}
    this.queue.splice(to, 0, { ...moved!, at: Math.min(moved!.at, this.queue.events[to]!.at), touch: { ...touch, ahead: true } })
  }

  /** Remove the queued events that `match`, leaving the others as they are. */
  purgeWhere(match: (e: QueuedEvent) => boolean): void {
    this.queue.removeWhere(match)
  }

  /**
   * Whether a waiting event is held back for its target's handler, which began at `since`:
   * an event of a held kind that fell due after the handler began.
   */
  heldBack(e: QueuedEvent, since: number | undefined): boolean {
    return HELD_ORDER.has(e.event) && (e.held ?? (since !== undefined && e.at > since))
  }

  /** Whether `target` has a queued `event` that has not been delivered yet. */
  hasPending(target: Script, event: string): boolean {
    return this.queue.events.some((e) => e.target === target && e.event === event)
  }

  /** Move the clock forward unconditionally; does not drain queues. */
  advance(ms: number): void {
    if (ms < 0) throw new Error('cannot advance time backwards')
    this.now += ms
  }

  /** Pop and return the next due event, timer tick, or `__wake` up to `horizon`. */
  takeNextDue(scripts: ReadonlyArray<Script>, horizon = this.now): QueuedEvent | null {
    for (;;) {
      let next = this.takeNextEventOrTask(scripts, horizon)
      if (next && next !== 'task' && this.owesLandStart(next.target, next.event)) {
        this.queue.unshift(next)
        next = { ...next, event: 'land_collision_start' }
      }
      if (next !== 'task' && !(next && this.dropsLandCollision(next))) return next
    }
  }

  /** Events each script has run, other than land_collision_start, and the wakes of its handlers. */
  private readonly ran = new WeakMap<Script, number>()
  /** The released contact still going on, by script: its live land_collision events to drop. */
  private readonly openContacts = new WeakMap<Script, LandTail>()
  /** Scripts whose last land event taken was not a land_collision_end. */
  private readonly onLand = new WeakSet<Script>()
  /** Scripts reset during a land contact, owed a land_collision_start ahead of its next land_collision. */
  private readonly restarted = new WeakSet<Script>()

  /** Held-contact land_collision capacity (~0.2 s at 1/physics-step): starts at 4 and loses 1 per 2 preceding events (min 1); also suppresses ran+1 subsequent live ticks. */
  private dropsLandCollision(e: QueuedEvent): boolean {
    // A stopped script keeps the event for when it runs again; it is judged then.
    if (!e.target.running) return false
    const before = this.ran.get(e.target)
    const ran = before ?? 0
    // A copy taken asleep starts counting at the wake of the handler it was taken in. An event
    // with no handler never runs.
    const counts = e.event === '__wake' ? before !== undefined
      : e.event !== 'land_collision_start' && e.target.handles(changedName(e.event))
    this.ran.set(e.target, ran + (counts ? 1 : 0))
    this.landEventCame(e.target, e.event)
    const released = e.land?.here
    const tail = typeof released === 'object' ? landTailOf(released, e.target) : undefined
    if (!tail) return this.dropsLiveLandEvent(e.target, e.event)
    if (e.event !== 'land_collision') {
      this.restarted.delete(e.target)
      return false
    }
    tail.limit ??= Math.max(1, HELD_LAND_COLLISIONS - Math.floor((ran - tail.since) / 2))
    if (tail.ran >= tail.limit) return true
    tail.ran++
    return false
  }

  /**
   * Whether a live land event of `script`, one that wasn't held, gives nothing: a land_collision
   * of a contact whose held land_collision events ran at the wake, until one more has come than
   * those. Another land_collision_start or a land_collision_end ends the contact.
   */
  dropsLiveLandEvent(script: Script, event: string): boolean {
    if (event !== 'land_collision') {
      if (LAND_EVENTS.has(event)) {
        this.openContacts.delete(script)
        this.restarted.delete(script)
      }
      return false
    }
    const open = this.openContacts.get(script)
    if (!open?.ran || open.ran + 1 <= open.dropped) return false
    open.dropped++
    return true
  }

  /** A land event of `script` was taken from the queue or given to it at once. */
  landEventCame(script: Script, event: string): void {
    if (event === 'land_collision_end') this.onLand.delete(script)
    else if (LAND_EVENTS.has(event)) this.onLand.add(script)
  }

  /**
   * Reset or state change ends live land_collision suppression for prior held contacts;
   * a script reset mid-contact receives a fresh land_collision_start on the next physics step.
   */
  landContactRestarted(script: Script, reset: boolean): void {
    this.openContacts.delete(script)
    // A reset while sleeping through a contact start still gets the new start; count only due events.
    const due = this.queue.events.filter((e) => e.target === script && e.at <= this.now && LAND_EVENTS.has(e.event))
      .reduce<QueuedEvent | undefined>((last, e) => !last || e.at >= last.at ? e : last, undefined)
    // A held end that a later contact reopened isn't the end of the contact going on.
    if (due) this.landEventCame(script, due.land?.reopened ? 'land_collision' : due.event)
    if (reset && this.onLand.has(script)) this.restarted.add(script)
  }

  /** Whether `event`, about to run, is the first land_collision of `script` since a reset during the contact. */
  owesLandStart(script: Script, event: string): boolean {
    if (event !== 'land_collision' || !this.restarted.has(script)) return false
    this.restarted.delete(script)
    return true
  }

  private takeNextEventOrTask(scripts: ReadonlyArray<Script>, horizon: number): QueuedEvent | 'task' | null {
    for (const script of this.unseenMoving.keys()) {
      // A script is told once its state_entry has run.
      if (!script.handling && script.wakeAt === undefined && !this.queue.events.some((e) => e.target === script && e.event === 'state_entry')) {
        this.settleMoving(script, this.now)
      }
    }
    let bestIdx = -1
    let bestAt = Infinity
    // When the event would have run had its script not run another a frame before: a timer's lag
    // does not count that frame.
    let bestWaited = Infinity
    const queued = this.nextEvents()
    for (const { index, due, waited } of queued.values()) {
      if (due <= horizon && (due < bestAt || due === bestAt && index < bestIdx)) {
        bestAt = due
        bestIdx = index
        bestWaited = waited
      }
    }
    let bestTimerScript: Script | null = null
    let bestTimerAt = Infinity
    let bestTimerWaited = Infinity
    let waking: Script | null = null
    let wakeAt = Infinity
    // First tick due while busy stays at arrival slot; later ticks coalesce into one event at the final held position.
    let ticking: Script | null = null
    let tickAt = Infinity
    for (const s of scripts) {
      // Per LSL: dead and stopped scripts don't generate timer events. Skip
      // their timer state so we don't waste catch-up iterations or accumulate
      // back-logged events that flood the script on resume.
      if (s.dead || !s.running || s.handling || s.rezHeld) continue
      const w = s.wakeAt === undefined ? undefined : Math.max(s.wakeAt, this.now)
      if (w !== undefined) {
        if (w <= horizon && w < wakeAt) {
          wakeAt = w
          waking = s
        }
        const tick = Math.max(s.clockView.timerFrameMs, this.now)
        if (s.busy && s.clockView.timerIntervalMs > 0 && tick <= w && tick <= horizon && tick < tickAt && (!this.full(s) || this.queue.events.some((e) => e.target === s && e.event === 'timer' && e.held))) {
          tickAt = tick
          ticking = s
        }
        continue
      }
      const v = s.clockView
      // A tick that falls due while one standing for the later ticks of a busy handler waits goes into it.
      if (v.timerIntervalMs > 0 && v.timerNextFireMs <= horizon && !this.queue.events.some((e) => standsFor(e, s))) {
        const waited = Math.max(v.timerNextFireMs, v.busyUntilMs, v.delayHolds(v.timerNextFireMs) ? v.delayedUntilMs : 0)
        // Overdue timer ticks on a revived crashed script wait behind state_entry and on_rez.
        const ahead = queued.get(s)
        const first = ahead && this.queue.events[ahead.index]!
        const starting = first?.notBefore !== undefined && (first.event === 'state_entry' || first.event === 'on_rez') && first.at <= v.timerNextFireMs
        const due = Math.max(v.timerFrameMs, waited, v.nextEventAt('timer'), starting ? ahead!.due : 0)
        if (due <= horizon && due < bestTimerAt) {
          bestTimerAt = due
          bestTimerWaited = waited
          bestTimerScript = s
        }
      }
    }

    const nextEvent = Math.min(bestAt, bestTimerAt, wakeAt)
    let task: { target: Pick<Script, 'dead'>; at: number; run: () => void; afterEvents: boolean } | undefined
    for (const candidate of this.tasks) {
      if (candidate.target.dead) { this.tasks.delete(candidate); continue }
      if (candidate.afterEvents && nextEvent <= Math.max(candidate.at, this.now)) continue
      if (candidate.at <= horizon && (!task || candidate.at < task.at)) task = candidate
    }
    if (ticking && tickAt <= nextEvent && (!task || tickAt < task.at)) {
      this.now = tickAt
      // The ticks after the first that waits give one event, which keeps when the first of them was due.
      const later = this.queue.events.find((e) => standsFor(e, ticking!))
      const waits = this.queue.events.some((e) => e.target === ticking && e.event === 'timer')
      this.purgeWhere((e) => e === later)
      this.schedule(ticking, tickAt, 'timer', {}, undefined, tickAt, waits ? { timer: { standsFor: later?.timer?.standsFor ?? ticking.clockView.timerNextFireMs } } : {})
      ticking.clockView.timerFired(tickAt)
      return 'task'
    }
    if (task && task.at <= nextEvent) {
      this.tasks.delete(task)
      this.now = Math.max(this.now, task.at)
      task.run()
      return 'task'
    }

    // When a sensor result and timer tick are due together (including under llMinEventDelay), the timer runs first.
    const waiting = bestIdx === -1 ? undefined : this.queue.events[bestIdx]!
    const own = waiting && SENSOR_EVENTS.has(waiting.event) ? waiting.target : undefined
    const ownTimer = own?.clockView
    // A sensor result due with the tick waits for the frame the tick runs in, and runs behind it.
    if (own?.running && ownTimer && ownTimer.timerIntervalMs > 0 && waiting!.at === ownTimer.timerNextFireMs &&
        ownTimer.timerFrameMs - bestAt > 1e-6 && (waiting!.notBefore ?? 0) < ownTimer.timerFrameMs) {
      this.queue.replace(bestIdx, { ...waiting!, notBefore: ownTimer.timerFrameMs })
      return this.takeNextEventOrTask(scripts, horizon)
    }
    const sensorWaits = !!own?.running && !!ownTimer && ownTimer.timerIntervalMs > 0 && bestAt <= bestTimerAt &&
      (bestAt === ownTimer.delayedUntilMs || waiting!.at === ownTimer.timerNextFireMs) &&
      Math.abs(bestAt - Math.max(ownTimer.timerFrameMs, ownTimer.timerNextFireMs, ownTimer.busyUntilMs, ownTimer.delayedUntilMs, ownTimer.nextEventAt('timer'))) < 1e-6
    if (sensorWaits) {
      bestTimerScript = own
      bestTimerAt = bestAt
      bestTimerWaited = Math.max(ownTimer.timerNextFireMs, ownTimer.busyUntilMs, ownTimer.delayedUntilMs)
    }
    // A tick that could have run before an event came up runs ahead of it (also ahead of target checks and delayed events).
    const tickFirst = !!waiting && waiting.target === bestTimerScript && bestTimerAt - bestAt < 1e-6 &&
      (bestTimerWaited < waiting.at || bestTimerWaited === waiting.at && TARGET_EVENTS.has(waiting.event) ||
        (waiting.event === 'touch' || DELAYED_EVENTS.has(waiting.event)) && delayedUntil(waiting) > 0)
    if (bestIdx !== -1 && bestAt <= bestTimerAt && !sensorWaits && !tickFirst && bestAt <= wakeAt) {
      const ev = this.queue.events[bestIdx]!
      this.queue.splice(bestIdx, 1)
      const at = Math.max(bestAt, this.now)
      const due = ev.timer?.due
      const tv = ev.target.clockView
      if (ev.event === 'timer' && due !== undefined) {
        const passed = ev.timer!.passedAt
        const interval = ev.timer!.interval
        // A held tick pushed past more than one full interval by a call resets its lag to 0.
        const once = interval === undefined || due + interval > at
        tv.timerLate(once ? (passed ?? Math.min(at, bestWaited)) - due : 0)
      } else {
        // Coalesced busy ticks overdue by >= 1 interval restart the schedule from when the placeholder runs; within an interval keep schedule.
        const first = ev.event === 'timer' ? ev.timer?.standsFor : undefined
        if (first !== undefined && first + tv.timerIntervalMs <= at + 1e-6) tv.timerRestarted(at)
        // A tick that waited behind another handler keeps its lag from when that handler started.
        const started = Math.min(at, bestWaited)
        if (tv.timerIntervalMs > 0 && tv.timerNextFireMs <= bestAt) tv.timerPassedAt ??= Math.max(started, tv.timerNextFireMs)
        for (const e of this.queue.events) {
          const tick = e.timer
          if (e.target === ev.target && e.event === 'timer' && tick?.due !== undefined && e.at <= bestAt) tick.passedAt ??= Math.max(started, tick.due)
        }
      }
      return bestAt > ev.at ? { ...ev, at: bestAt } : ev
    }
    if (bestTimerScript && bestTimerAt <= wakeAt) {
      const at = bestTimerAt
      const v = bestTimerScript.clockView
      // Held timer ticks restart +2 frames after an LSL timer sleep wake (+1 in SLua); other handlers restart on wake.
      let restartAt = at
      if (v.sleptUntilMs === v.busyUntilMs && v.busyUntilMs > v.timerNextFireMs && bestTimerWaited <= v.busyUntilMs) {
        const wake = Math.max(v.timerFrameMs, v.timerFrameAt(v.busyUntilMs))
        if (v.sleptIn === 'timer') restartAt = wake + (bestTimerScript.language === 'lsl' ? 2 : 1) * SIM_FRAME_MS
        else if (v.lastEndedEvent !== 'timer') restartAt = wake
      }
      v.timerFired(at, at - Math.max(v.timerFrameMs, bestTimerWaited) > 1e-6 ? at : bestTimerWaited, Math.min(at, restartAt))
      return { at, target: bestTimerScript, event: 'timer', payload: {} }
    }
    if (waking) this.settleMoving(waking, wakeAt)
    return waking && { at: wakeAt, target: waking, event: '__wake', payload: {} }
  }

  /** Each script's next queued event and when it is due, respecting frame pacing and target yielding. */
  private nextEvents(): Map<Script, { index: number; due: number; waited: number; delayed: number; undelayed: number }> {
    type NextEntry = { index: number; due: number; waited: number; delayed: number; undelayed: number }
    const heldFrom = new Map<Script, { index: number; until: number }>()
    for (let i = 0; i < this.queue.events.length; i++) {
      const e = this.queue.events[i]!
      const until = delayedUntil(e)
      if (until > e.at && WAITS_BEHIND.has(e.event) && !heldFrom.has(e.target)) heldFrom.set(e.target, { index: i, until })
    }
    const next = new Map<Script, NextEntry>()
    const resets = new Map<Script, NextEntry>()
    for (let i = 0; i < this.queue.events.length; i++) {
      const e = this.queue.events[i]!
      const v = e.target.clockView
      if (e.target.handling || e.target.rezHeld || !(e.event === '__reset' || (e.event === '__running' && !e.target.running) ||
          (e.target.wakeAt === undefined && !e.target.detachedInHandler))) continue
      let due = Math.max(e.at, v.busyUntilMs)
      if (PACING_EXEMPT.has(e.event)) {
        // PACING_EXEMPT holds only '__reset', which never carries a delay (delayed: 0).
        const reset = resets.get(e.target)
        if (!reset || due < reset.due) resets.set(e.target, { index: i, due, waited: due, delayed: 0, undelayed: due })
        continue
      }
      const held = heldFrom.get(e.target)
      const delayed = Math.max(delayedUntil(e), held && i >= held.index && WAITS_BEHIND.has(e.event) ? held.until : 0)
      // Picked by the one-frame pace; the second frame an LSL changed or tick may wait is added below.
      const undelayed = Math.max(due, v.nextEventAt(''))
      const waited = Math.max(due, delayed)
      due = Math.max(waited, v.nextEventAt(''))
      const mine = next.get(e.target)
      const first = mine && this.queue.events[mine.index]!
      // Target checks due together yield to non-target events raised since the script's last handler (reset runs ahead when due simultaneously).
      if (!mine || due < mine.due || due === mine.due && (first!.raisedAt !== undefined && e.at < first!.at ||
          TARGET_EVENTS.has(first!.event) && !TARGET_EVENTS.has(e.event) && e.at >= v.lastEndedAt)) {
        next.set(e.target, { index: i, due, waited, delayed, undelayed })
      }
    }
    // Selected events wait at least one frame after the handler that raised them.
    for (const [script, e] of next) {
      const { event, notBefore = 0 } = this.queue.events[e.index]!
      e.due = Math.max(e.due, notBefore, script.clockView.nextEventAt(event))
      e.undelayed = Math.max(e.undelayed, notBefore, script.clockView.nextEventAt(event))
    }
    for (const [script, reset] of resets) {
      const mine = next.get(script)
      if (!mine || reset.due <= mine.due) next.set(script, reset)
    }
    return next
  }

  /** Each script's next queued event, when it runs, and whether llMinEventDelay holds it past now. */
  nextQueued(): Map<Script, { event: QueuedEvent; due: number; delayed: boolean }> {
    return new Map([...this.nextEvents()].map(([script, { index, due, delayed, undelayed }]) =>
      [script, { event: this.queue.events[index]!, due, delayed: delayed > Math.max(undelayed, this.now) + 1e-6 }]))
  }

  /** When `script`'s next queued event runs, or undefined when it has none it can run. */
  nextEventDue(script: Script): number | undefined {
    return this.nextEvents().get(script)?.due
  }

  /** Snapshot of the pending one-shot queue. Read-only; for inspection/tests. */
  pendingEvents(): readonly QueuedEvent[] {
    return this.queue.events.slice()
  }

  /**
   * Move `script`'s events that are due by now behind every other queued
   * event, in their order. Called when a handler that took time finishes,
   * so the events that waited for it follow other scripts' events at that
   * instant. The events held back since it began, at `since`, follow the
   * others, with a timer tick that fell due ahead of them, and ahead of the events raised since
   * the handler last woke: those not in `queued`, the queue as it was at that wake. `spunUntil`
   * is when the handler's last busy part ended, if it had one.
   */
  requeue(script: Script, since: number, queued?: ReadonlySet<QueuedEvent>, spunUntil?: number): void {
    const all = this.queue.events.filter((e) => e.target === script && cameUp(e) <= this.now)
    this.purgeWhere((e) => all.includes(e))
    // SLua loses the new click's touch if the handler wakes after an odd number of carries.
    const loses = script.losesNewClickTouch(since)
    const waited = loses ? all.filter((e) => !(e.event === 'touch' && e.touch?.again)) : all
    // One that falls due later keeps its place in time and is not held back by a later handler.
    const plain = (e: QueuedEvent): QueuedEvent =>
      ({ at: e.at, target: e.target, event: e.event, payload: e.payload, ...marksOf(e), ...(e.at > this.now && { held: false, raisedAt: this.now }) })
    const raised = waited.filter((e) => queued && !queued.has(e))
    const early = waited.filter((e) => !raised.includes(e))
    const carried = carriedRezzes(early.filter((e) => this.heldBack(e, since)))
    const [before, after] = aroundCarried(this.byDue(early.filter((e) => !this.heldBack(e, since))), carried, script.language === 'slua')
    // Self-sent messages after wake run between carried and held-back clicks.
    const behindCarried = carried ? raised.filter((e) => !HELD_ORDER.has(e.event)) : []
    const ahead = before.map(plain)
    const attach = [...after, ...behindCarried].map(plain)
    this.queue.push(...ahead)
    let released = this.release(script, early.filter((e) => this.heldBack(e, since)), false, raised.length ? raised : undefined, attach)
    const rest = raised.filter((e) => !behindCarried.includes(e))
    // Without inventory transfer, a held land contact runs inside a spin click ahead of another held-back click.
    const end = ahead.find((e) => e.event === 'touch_end')
    const behind = early.filter((e) => TOUCH_EVENTS.has(e.event) && this.heldBack(e, since))
    const fromSpin = behind.filter((e) => e.event === 'touch_start').length === 1 && behind.some((e) => e.event === 'touch_end') && behind.every((e) => cameUp(e) <= (spunUntil ?? -Infinity))
    const oneContact = early.filter((e) => e.event === 'land_collision_start' && this.heldBack(e, since)).length === 1
    const land = !raised.length && end && clicksBy(ahead).size === 1 && fromSpin && oneContact ? heldContact(released, false) : []
    if (land.length && ![...clicksBy(behind)].some((k) => clicksBy(ahead).has(k))) {
      const inside = land.filter(insideClick)
      released = released.filter((e) => !land.includes(e))
      this.queue.splice(this.queue.events.indexOf(end!), 1, ...inside, end!, ...land.filter((e) => !inside.includes(e)))
    }
    this.fit(rest, MAX_PENDING_EVENTS - this.pending(script) - counted(released), (e) => this.heldBack(e, since))
    // Post-wake land_collision steps pace out one per physics step behind post-wake messages/changes.
    const steps = raised.length ? released.filter((e) => e.event === 'land_collision' || e.event === 'land_collision_end') : []
    this.queue.push(...released.filter((e) => !steps.includes(e)))
    this.queue.push(...rest.filter((e) => !this.heldBack(e, since)).map(plain))
    let step = 0
    for (const e of steps) {
      const at = this.now + 2 * SIM_FRAME_MS * (e.event === 'land_collision' ? step++ : Math.max(0, step - 1))
      this.queue.push(at > this.now ? { ...e, at, raisedAt: this.now } : e)
    }
    this.queue.push(...this.release(script, rest.filter((e) => this.heldBack(e, since)), false))
  }

  /**
   * Sort `events` keeping events raised early ahead of delayed calls (e.g. a link message
   * sent right after llUnSit/llSetLinkColor/llBreakLink runs before the 1-frame changed event).
   */
  private byDue(events: QueuedEvent[]): QueuedEvent[] {
    const out = [...events]
    for (const e of events) {
      if (e.raisedAt === undefined || e.at > this.now) continue
      let i = out.indexOf(e)
      out.splice(i, 1)
      while (i < out.length && cameUp(out[i]!) < e.at) i++
      out.splice(i, 0, e)
    }
    return out
  }

  /**
   * Release held events on mid-handler wake except kinds already waiting from an earlier wake
   * (sensor and no_sensor share one kind; ordered before post-wake events raised since).
   */
  releaseAtWake(script: Script, since: number, queued?: ReadonlySet<QueuedEvent>): void {
    const kind = (e: QueuedEvent) => heldKind(e.event)
    const waited = this.queue.events.filter((e) => e.target === script && cameUp(e) <= this.now)
    const waiting = new Set(waited.filter((e) => HELD_ORDER.has(e.event) && !this.heldBack(e, since)).map(kind))
    // Contacts held whole while busy remain whole through the subsequent sleep.
    const contact = (e: QueuedEvent) => e.busy === true && COLLISION_EVENTS.has(e.event) && this.heldBack(e, since)
    const contactStays = waited.some((e) => contact(e) && waiting.has(kind(e)))
    // Clicks held back behind a carried click stay behind later wake events.
    // A click made in a touch_start that runs for an ended click stays held to the handler's end.
    const held = waited.filter((e) => this.heldBack(e, since) && !waiting.has(kind(e)) && !(contactStays && contact(e)) && !e.carried?.behind && !e.touch?.again)
    const isRaised = (e: QueuedEvent) => queued !== undefined && e.target === script && !queued.has(e)
    const raised = this.queue.events.filter(isRaised)
    if (!held.length && !raised.length) return
    const early = held.filter((e) => !queued || queued.has(e))
    // A detach and wear in the busy part carried touch events that the end of the busy part releases.
    const pool = waited.filter((e) => !this.heldBack(e, since) && !raised.includes(e))
    const [ahead, attach] = aroundCarried(pool, carriedRezzes(early), script.language === 'slua')
    // With no click left held back behind the carried ones, the end of the handler does not see
    // them again, so what runs ahead of them takes its order now.
    if (!waited.some((e) => e.carried?.behind)) {
      const slots = pool.filter((e) => ahead.includes(e)).map((e) => this.queue.events.indexOf(e)).sort((x, y) => x - y)
      slots.forEach((slot, i) => { this.queue.replace(slot, ahead[i]!) })
    }
    this.purgeWhere((e) => held.includes(e) || attach.includes(e))
    const late = held.filter((e) => !early.includes(e))
    const released = this.release(script, early, waiting.has('timer'), raised.length ? raised : undefined, attach)
    const queuedRaised = counted(raised.filter((e) => !late.includes(e)))
    const dropped = this.fit(raised, MAX_PENDING_EVENTS - this.pending(script) + queuedRaised - counted(released), (e) => late.includes(e))
    this.purgeWhere((e) => dropped.includes(e))
    const first = this.queue.events.findIndex(isRaised)
    this.queue.splice(first < 0 ? this.queue.events.length : first, 0, ...released)
    this.queue.push(...this.release(script, late.filter((e) => !dropped.includes(e)), waiting.has('timer')))
  }

  /**
   * Drop the newest of `raised`, events the handler raised after its wake in the order they came
   * up, until they take no more than `room`, counting those that `merges` once merged. The newest
   * is the last to fall due. In-world, a colour change made before or after 63 link messages was
   * lost, and every message ran. Returns the dropped events.
   */
  private fit(raised: QueuedEvent[], room: number, merges: (e: QueuedEvent) => boolean): QueuedEvent[] {
    const size = () => counted(raised.filter((e) => !merges(e))) + counted(mergeHeld(raised.filter(merges)))
    const newest = () => raised.reduce((last, e, i) => HELD_CONTROL.has(e.event) || last >= 0 && e.at < raised[last]!.at ? last : i, -1)
    const dropped: QueuedEvent[] = []
    for (let i = newest(); i >= 0 && size() > room; i = newest()) dropped.push(...raised.splice(i, 1))
    return dropped
  }

  /** Whether `e` is a held land event of `script` still being paced out after its wake. */
  private paced(script: Script, e: QueuedEvent): boolean {
    return e.target === script && LAND_EVENTS.has(e.event) && !!e.land?.here && e.at > this.now
  }

  /** Whether held land events of `script` are still being paced out after its wake. */
  pacesLand(script: Script): boolean {
    return this.queue.events.some((e) => this.paced(script, e))
  }

  /** The events `script` holds, counted against MAX_PENDING_EVENTS. */
  private pending(script: Script): number {
    let pending = script.parkedEvents.filter((e) => !HELD_CONTROL.has(e.event)).length
    for (const e of this.queue.events) if (e.target === script && !HELD_CONTROL.has(e.event)) pending++
    return pending
  }

  /**
   * Held-back events to queue behind the others, merged and in the held order. With `raised`,
   * the events the handler raised after its wake wait behind them, so a tick that fell due in the
   * sleep is queued even with nothing else held, and takes its room ahead of them.
   */
  private release(script: Script, events: QueuedEvent[], timerWaits: boolean, raised?: ReadonlyArray<QueuedEvent>, attach: ReadonlyArray<QueuedEvent> = []): QueuedEvent[] {
    // Parity of inventory carries within one sleep flips SLua's held-back touch retention.
    const forward = carriedRezzes(events) % 2 === 0
    if (script.language === 'slua' && !forward) events = events.filter((e) => !e.carried?.lost)
    // Events held solely while busy stay in arrival order; mixed busy+sleep holds sort by held order.
    const inOrder = events.every((e) => e.busy)
    const merged = mergeHeld(byTimeKeepingTouches(events))
    // The contact goes on past the wake when no end of it was held.
    const open = !merged.some((e) => e.event === 'land_collision_end' && !e.land?.reopened)
    const kept = merged.filter((e) => !e.land?.reopened)
    const held = kept.map((e): QueuedEvent => ({ at: e.at, target: e.target, event: e.event, held: false, ...(e.at > this.now && { raisedAt: this.now }),
      payload: e.payload, ...marksOf(e), ...(LAND_EVENTS.has(e.event) && { land: { ...e.land, here: true } }) }))
    const carriedAs = new Map(held.flatMap((e, i) => kept[i]!.carried ? [[e, kept[i]!.carried!] as const] : []))
    // Carried touch events (excluding held-back clicks) run right after on_rez in arrival order.
    const first = held.filter((e) => carriedAs.has(e) && !carriedAs.get(e)!.behind)
    // Held land contacts after detach+wear interleave with a single carried click.
    const oneClick = clicksBy(first).size === 1 && first.some((e) => e.event === 'touch_end')
    const contact = !raised && oneClick && [...carriedAs.values()].some((c) => c.behind && c.detached) ? heldContact(held, true) : []
    if (contact.length) {
      const end = first.map((e) => e.event).lastIndexOf('touch_end')
      const inside = contact.filter(insideClick)
      const { late } = carriedAs.get(first[end]!)!
      first.splice(end, 0, ...inside)
      first.push(...contact.filter((e) => !inside.includes(e)))
      for (const e of contact) carriedAs.set(e, { late, takesIn: false, behind: false })
    }
    const lands = held.filter((e) => e.event === 'land_collision')
    if (lands.length) {
      const tail: LandTail = { script, since: this.ran.get(script) ?? 0, ran: 0, dropped: 0, copies: new WeakMap() }
      for (const e of held) if (LAND_EVENTS.has(e.event)) e.land!.here = tail
      if (open) this.openContacts.set(script, tail)
      else this.openContacts.delete(script)
    }
    const v = script.clockView
    // An overdue timer tick releases with held events (leaving room ahead of post-wake events); with nothing held, takeNextDue handles it.
    let pending = script.parkedEvents.length + events.length + attach.length
    for (const e of this.queue.events) if (e.target === script && !raised?.includes(e)) pending++
    const busyTick = events.some((e) => e.busy && e.event === 'timer')
    if ((held.length || raised) && pending < MAX_PENDING_EVENTS && script.running && v.timerIntervalMs > 0 && v.timerNextFireMs <= this.now &&
        !timerWaits && (busyTick || !held.some((e) => e.event === 'timer'))) {
      if (!busyTick) held.push({ at: this.now, target: script, event: 'timer', payload: {}, held: false })
      v.timerFired(this.now)
    }
    // Held land collisions slot its first hit after `changed` and second after `game_control`.
    const isLate = lateIn(held)
    // A late touch_start whose touch_end went ahead with a carried click runs ahead of its own click's touches.
    const lateBy = new Set(held.some((e) => e.event === 'touch_end' && !e.touch?.again && !first.includes(e)) ? [] : held.filter(isLate).flatMap((e) => detectedKeys(e.payload)))
    const followsLate = (e: QueuedEvent) => (e.event === 'touch' || e.event === 'touch_end') && detectedKeys(e.payload).length > 0 && detectedKeys(e.payload).every((k) => lateBy.has(k))
    const rank = (e: QueuedEvent) => e === lands[0] ? HELD_ORDER.get('changed')! + 0.5
      : e === lands[1] ? HELD_ORDER.get('game_control')! + 0.5
      : e.touch?.again || followsLate(e) ? HELD_ORDER.get('touch_end')! + 0.5 + HELD_ORDER.get(e.event)! / 100
      : isLate(e) ? HELD_ORDER.get('touch_end')! + 0.5
      : e.touch?.ahead ? HELD_ORDER.get('touch_start')! - 0.5
      : carriedAs.get(e)?.behind ? HELD_ORDER.get('changed')! + 0.5 + HELD_ORDER.get(e.event)! / 100 : HELD_ORDER.get(e.event)!
    if (!inOrder) held.sort((a, b) => rank(a) - rank(b))
    else {
      // Held in arrival order, a late touch_start still runs behind its paired touch_end.
      const end = held.map((e) => e.event).lastIndexOf('touch_end')
      const late = end < 0 ? [] : held.slice(0, end).filter(isLate)
      if (late.length) held.splice(0, end + 1, ...held.slice(0, end + 1).filter((e) => !late.includes(e)), ...late)
    }
    // `attach` runs between carried clicks and held-back events.
    if (first.length || attach.length) held.splice(0, held.length, ...first, ...attach, ...held.filter((e) => !first.includes(e)))
    if (carriedAs.size && script.language === 'slua' && !forward) held.splice(0, held.length, ...sluaCarriedOrder(held, carriedAs))
    for (const [i, e] of held.entries()) {
      if (!e.touch?.late && !e.touch?.ahead && !e.touch?.again) continue
      const { late: _, ahead: __, again: ___, ...touch } = e.touch
      held[i] = { ...e, touch }
    }
    // Busy-held collisions reorder into collision_start, collision, collision_end.
    const collisions = events.filter((e) => COLLISION_EVENTS.has(e.event))
    if (collisions.length && collisions.every((e) => e.busy)) {
      const slots = held.flatMap((e, i) => COLLISION_EVENTS.has(e.event) ? [i] : [])
      const contact = slots.map((i) => held[i]!).sort((a, b) => COLLISION_ORDER.indexOf(a.event) - COLLISION_ORDER.indexOf(b.event))
      if (inOrder) slots.forEach((i, n) => { held[i] = contact[n]! })
      else held.splice(0, held.length, ...held.filter((e) => !COLLISION_EVENTS.has(e.event)), ...contact)
    }
    return held
  }

  /** Remove queued events for `script` due by `upTo`, except names in `keep`. */
  purgeTarget(script: Script, upTo = Infinity, keep: readonly string[] = []): void {
    if (upTo === Infinity) this.openContacts.delete(script)
    this.purgeWhere((e) => e.target === script && e.at <= upTo && !keep.includes(e.event))
  }

  /** Remove and return the queued `event`s due by now whose target is `script` and that `match`, in queue order. */
  takeDue(script: Script, event: string, match: (e: QueuedEvent) => boolean): QueuedEvent[] {
    const taken = this.queue.events.filter((e) => e.target === script && e.event === event && e.at <= this.now && match(e))
    this.purgeWhere((e) => taken.includes(e))
    return taken
  }

  /** Remove every queued `event` whose target is `script`. */
  purgeEvent(script: Script, event: string): void {
    this.purgeWhere((e) => e.target === script && e.event === event)
  }
}

/**
 * Per-script clock facade. Builtins read `ctx.state.clock` and call
 * `.schedule()` / `.setTimer()` / `.elapsedSeconds()` against this view; it
 * forwards shared state to the linkset and keeps per-script state local.
 */
export class ScriptClockView {
  /** Script clocks stop while their attachment is saved in inventory. */
  private inventorySince: number | undefined
  /** Reference time for `llGetTime`/`llResetTime` (virtual ms); the script's creation, reset or last llResetTime. */
  timeReferenceMs: number
  /** Monotonic completed-handler count used to bound synchronous settling. */
  completedHandlers = 0
  /** Recurring timer interval in ms; 0 = no timer. */
  timerIntervalMs = 0
  /** Virtual time at which the next timer event falls due. */
  timerNextFireMs = 0
  /** When the timer's schedule started: its ticks run on simulator frames counted from then. */
  timerFramesFromMs = 0
  /** Where the frames of the schedule an owed tick belongs to count from. */
  private lateFramesFromMs = 0
  /** Where the frames of a schedule set while a tick was owed count from. */
  private setFramesFromMs = 0

  /**
   * When the next tick may run: on the first simulator frame on or after it falls due, counting
   * frames from when the timer was last set, started or ticked. In-world, timers ticked on frames:
   * a 50 ms LSL timer 3, 2, 2 and 3 frames apart, and a 30 ms LLTimers timer 2, 1, 2, 1, 1 and 2.
   */
  get timerFrameMs(): number {
    return this.timerFrameAt(this.timerNextFireMs)
  }

  /** The first simulator frame on or after `t`, counting frames from where the timer's schedule started. */
  timerFrameAt(t: number): number {
    const from = this.timerFramesFromMs
    if (t <= from) return t
    // A time within 10 µs of a frame is on that frame. So is a tick of an interval that is whole
    // frames as a sleep counts them, however far the interval's float error has added up since then.
    const interval = this.timerIntervalMs
    const error = Math.abs(interval - Math.round(interval / SIM_FRAME_MS) * SIM_FRAME_MS)
    const drift = interval > 0 && error <= sleepSlack(interval) ? Math.max(1, Math.round((t - from) / interval)) * error : 0
    const frame = from + framesFor(t - from, Math.min(0.01 + drift, SIM_FRAME_MS / 2))
    return frame < t + 0.01 ? t : frame
  }
  /** When the tick that fell due while the script was down should have fired, until that tick fires. */
  timerLateDueMs: number | undefined
  /**
   * How late the last tick ran after it was due; for the tick a start caught up on, how late the
   * start was. An LSL llSetTimerEvent call counts its interval from that much earlier.
   */
  timerLagMs = 0
  /** When the overdue tick first waited behind another event. */
  timerPassedAt: number | undefined
  /** Whether the owed tick leaves a lag when it fires. */
  private owedTickLags = false
  /** For a tick a start owes: the next tick on the schedule the timer had at the start. */
  private owedNextMs = 0
  /** When the start that owes a tick came. */
  private owedStartMs = 0
  /** Whether the owed tick fell due while the script was stopped. */
  private owedWhileStopped = false
  /** The owed tick's start was moved to when the script's on_rez ran. */
  private owedFromStart = false
  /** When the script was last stopped. */
  private stoppedAtMs = 0
  /** Whether the script was in a handler, asleep or not, when it was last stopped. */
  private stoppedInHandler = false
  /** Whether the due tick is the one that follows an owed tick, which a call replaces. */
  private followsOwed = false
  /** Whether an llSetTimerEvent call made the owed tick due, so a later call replaces it. */
  private owedBySet = false
  /** When the first tick is due on the schedule of a call made while a start's tick is owed. */
  private owedSetDueMs: number | undefined
  /** Virtual time at which the script's last handler finished, when it took time (llSleep, delays). */
  busyUntilMs = 0
  /** When the script last woke from a sleep, and the event whose handler slept. */
  sleptUntilMs = -Infinity
  sleptIn: string | undefined
  /** When the script's last handler ended, and the event it ran. */
  private lastEnd: { at: number; event: string } | undefined

  /** Record handler end; per-script queued events wait at least 1 simulator frame behind handler exit in LSL and SLua. */
  handlerEnded(event: string): void {
    if (this.lastEnd?.event === RESTART && this.lastEnd.at === this.linksetClock.now) return
    this.lastEnd = { at: this.linksetClock.now, event: changedName(event) }
  }

  /** When the script's last handler ended, or a reset started it again. */
  get lastEndedAt(): number {
    return this.lastEnd?.at ?? -Infinity
  }

  /** The event the script's last handler ran. */
  get lastEndedEvent(): string | undefined {
    return this.lastEnd?.event
  }

  /** A reset starts the script again now: its next event waits one frame after reset. */
  restarted(): void {
    this.lastEnd = { at: this.linksetClock.now, event: RESTART }
  }

  /** The earliest time the script may run `event` next. */
  nextEventAt(event: string): number {
    if (!this.lastEnd) return 0
    const kind = changedName(event)
    const frames = kind === this.lastEnd.event && LSL_TWO_FRAMES.has(kind) && this.self().language === 'lsl' ? 2 : 1
    return this.lastEnd.at + frames * SIM_FRAME_MS
  }

  /** llMinEventDelay in ms; 0 = none. */
  minEventDelayMs = 0
  /** Earliest virtual time the next timer or touch_start may start, under llMinEventDelay. */
  delayedUntilMs = 0
  /** When llMinEventDelay last let events through: those due before then ran one after another. */
  private delayPassedMs = -Infinity

  /** Whether llMinEventDelay holds back an event that came up `at`: one due before it last let events through goes too. */
  delayHolds(at: number): boolean {
    return at >= this.delayPassedMs
  }

  /**
   * Under llMinEventDelay, a delayed event runs on whole simulator frames from the previous
   * delayed batch, firing queued delayed events at that boundary a frame apart.
   */
  delayedEventRan(): void {
    if (this.now < this.delayedUntilMs) return
    this.delayPassedMs = this.now
    this.delayedUntilMs = this.now + sleepFrames(this.minEventDelayMs)
  }
  /** Earliest virtual time a held click's next `touch` may be raised, under llMinEventDelay. */
  private touchDelayedUntilMs = 0
  /** The first `touch` after a `touch_start` is not delayed and leaves the delay where touch_start put it. */
  private touchAfterStart = false

  constructor(
    private readonly linksetClock: LinksetClock,
    private readonly self: () => Script,
  ) {
    this.timeReferenceMs = linksetClock.now
  }

  get now(): number {
    return this.linksetClock.now
  }

  /** Schedule a one-shot event on this script. */
  schedule(at: number, event: string, payload: Record<string, unknown> = {}, held?: boolean, flags: ScheduleFlags = {}): void {
    this.linksetClock.schedule(this.self(), at, event, payload, held, at, flags)
  }

  /** Schedule a one-shot event on a specific script. */
  scheduleOn(target: Script, at: number, event: string, payload: Record<string, unknown> = {}): void {
    this.linksetClock.schedule(target, at, event, payload)
  }

  /** A reset chain finishes when its replacement state_entry finishes. */
  finishHandler(restarting: boolean): void {
    if (!restarting) this.completedHandlers++
  }

  /** llSetTimerEvent(0): the lag a caught-up tick left stays. */
  cancelTimer(): void {
    this.linksetClock.purgeWhere((e) => e.target === this.self() && e.event === 'timer')
    this.timerIntervalMs = 0
    this.timerNextFireMs = 0
    this.timerLateDueMs = undefined
    this.timerPassedAt = undefined
    this.owedBySet = false
    this.followsOwed = false
    this.owedSetDueMs = undefined
  }

  /** The script stopped running. */
  stopped(): void {
    const script = this.self()
    this.stoppedAtMs = this.now
    this.stoppedInHandler = script.handling || script.wakeAt !== undefined
  }

  /** A reset ends the timer and its lag. */
  resetTimer(): void {
    this.cancelTimer()
    this.timerLagMs = 0
  }

  /**
   * A tick fired `at`. The next comes an interval after this one was due if that is still ahead,
   * and this one leaves a lag of how late it was; otherwise the next comes a full interval later
   * and there is no lag. An owed tick is followed at once by the next tick when that is due by the
   * time it runs: on the schedule the timer had, or on that of a call made while it was owed.
   */
  timerFired(at: number, lagAt = at, restartAt = at): void {
    const late = this.timerLateDueMs
    const due = this.timerNextFireMs
    const passed = this.timerPassedAt
    this.timerPassedAt = undefined
    const follows = this.followsOwed
    this.followsOwed = false
    const kept = (late ?? due) + this.timerIntervalMs
    const bySet = this.owedBySet
    const setDue = this.owedSetDueMs
    this.timerLateDueMs = undefined
    this.owedBySet = false
    this.owedSetDueMs = undefined
    const keptFrom = late === undefined ? this.timerFramesFromMs : this.lateFramesFromMs
    // A tick a start owes, and the one that follows it, count from when they ran, whatever held them.
    const from = late === undefined && !follows ? restartAt : at
    this.timerNextFireMs = kept > at ? kept : from + this.timerIntervalMs
    this.timerFramesFromMs = kept > at ? keptFrom : from
    // Held ticks waiting <= 1 interval keep schedule and carry lateness as lag; > 1 interval drop lag.
    if (late === undefined) {
      this.timerLate(kept > at ? (passed ?? lagAt) - due : 0)
      return
    }
    // Overdue restart ticks drop lag if missed by > 1 interval unless followed immediately by an owed tick;
    // a llSetTimerEvent call before a caught-up tick drops lag when overdue >= 1 interval.
    const overdue = !bySet && at >= this.owedNextMs
    const lags = bySet ? kept > at : !overdue || this.owedWhileStopped
    this.timerLagMs = lags && this.owedTickLags ? Math.max(0, (overdue ? this.owedStartMs : passed ?? lagAt) - late) : 0
    const fromStart = this.owedFromStart
    this.owedFromStart = false
    if (fromStart && !bySet && setDue === undefined && kept <= at) {
      this.timerNextFireMs = this.owedStartMs + this.timerIntervalMs
      this.timerFramesFromMs = this.owedStartMs
    }
    if (bySet || (setDue === undefined && !this.owedWhileStopped)) return
    // Restarting after multiple missed ticks runs the caught-up tick then another one interval from start (or call schedule).
    const running = setDue ?? (kept > this.owedStartMs ? kept : this.owedStartMs + this.timerIntervalMs)
    this.timerNextFireMs = running
    this.timerFramesFromMs = setDue !== undefined ? this.setFramesFromMs : kept > this.owedStartMs ? keptFrom : this.owedStartMs
    this.followsOwed = running <= at
  }

  /** The timer counts its next tick from `at`, with no lag, unless a start owes a tick. */
  timerRestarted(at: number): void {
    if (this.timerIntervalMs <= 0 || this.timerLateDueMs !== undefined) return
    this.timerNextFireMs = at + this.timerIntervalMs
    this.timerFramesFromMs = at
    this.timerLagMs = 0
    this.timerPassedAt = undefined
  }

  /** The script starts now rather than when its tick was caught up: an interval after it comes the next tick. */
  startedNow(): void {
    if (this.timerLateDueMs === undefined) return
    this.owedStartMs = this.now
    this.owedFromStart = true
  }

  /** A tick ran `ms` after it was due. */
  timerLate(ms: number): void {
    this.timerLagMs = Math.max(0, ms)
  }

  /**
   * A script that was stopped or crashed runs again: ticks that fell due
   * meanwhile collapse into one, fired once the events already waiting have
   * run. The tick after it keeps the old schedule if that is still ahead, and
   * otherwise comes a full interval later, unless a call before it runs
   * starts a new schedule. If the tick was missed while the script was
   * stopped, a tick on that schedule that falls due before it runs follows it
   * at once.
   */
  catchUpTimer(lag = true): void {
    if (this.timerIntervalMs <= 0 || this.timerNextFireMs > this.now) return
    // A tick already owed from an earlier start keeps its place.
    if (this.timerLateDueMs === undefined) {
      this.timerLateDueMs = this.timerNextFireMs
      this.lateFramesFromMs = this.timerFramesFromMs
    }
    this.timerNextFireMs = this.now
    this.timerFramesFromMs = this.now
    // LSL scripts started via llSetScriptState and SLua LLTimers carry single-interval lag unless >1 tick missed or revived from crash.
    this.owedBySet = false
    this.timerPassedAt = undefined
    this.owedStartMs = this.now
    this.owedWhileStopped = lag && !this.stoppedInHandler && this.timerLateDueMs >= this.stoppedAtMs
    this.owedNextMs = this.timerLateDueMs + this.timerIntervalMs
    this.owedTickLags = lag && this.owedNextMs > this.now
    this.timerLagMs = this.owedTickLags ? this.now - this.timerLateDueMs : 0
  }

  setTimer(intervalMs: number): void {
    if (intervalMs <= 0) {
      this.cancelTimer()
      return
    }
    // Pending unfollowed tick still fires and sets lag; ticks following a caught-up tick skip once restarted.
    if (this.timerIntervalMs > 0 && this.timerNextFireMs <= this.now && this.timerLateDueMs === undefined && !this.followsOwed) {
      // Its due time is bookkeeping: a copy in inventory drops it, and with it the lag.
      const passed = this.timerPassedAt === undefined ? {} : { passedAt: this.timerPassedAt }
      this.schedule(this.timerNextFireMs, 'timer', {}, undefined, { timer: { due: this.timerNextFireMs, interval: this.timerIntervalMs, ...passed } })
    }
    this.followsOwed = false
    this.timerIntervalMs = intervalMs
    this.timerFramesFromMs = this.now
    // A tick still owed from before the script started keeps its place. The call starts the
    // schedule of the ticks after it, earlier by the lag the start left if the next tick on the
    // old schedule is still ahead.
    if (this.timerLateDueMs !== undefined && !this.owedBySet) {
      this.owedSetDueMs = this.now + intervalMs - (this.now < this.owedNextMs ? this.timerLagMs : 0)
      this.setFramesFromMs = this.now
      return
    }
    this.timerPassedAt = undefined
    // A lag moves the first tick earlier. One that would be due already is owed: it fires once the
    // handler ends, unless a later call replaces it.
    const due = this.now + intervalMs - this.timerLagMs
    this.owedBySet = due <= this.now
    this.owedTickLags = this.owedBySet
    this.timerLateDueMs = this.owedBySet ? due : undefined
    this.lateFramesFromMs = this.now
    this.timerNextFireMs = this.owedBySet ? this.now : due
  }

  /**
   * When llMinEventDelay lets the next `touch` run, or 0 when it doesn't delay it: the first
   * touch after a touch_start is not delayed.
   */
  touchDelayUntil(): number {
    return this.minEventDelayMs > 0 && !this.touchAfterStart ? this.touchDelayedUntilMs : 0
  }

  /** Held `touch` events are spaced from `touch_start` and each other in whole simulator frames (e.g. 0.3 s delay -> ~0.311 s, 0.25 s -> ~0.267 s). */
  touchDelivered(event: string): void {
    if (event === 'touch_start') {
      this.touchDelayedUntilMs = this.now + sleepFrames(this.minEventDelayMs)
      this.touchAfterStart = true
    } else if (event === 'touch') {
      if (!this.touchAfterStart) this.touchDelayedUntilMs = this.now + sleepFrames(this.minEventDelayMs)
      this.touchAfterStart = false
    }
  }

  /** llMinEventDelay: `ms` below 0 counts as 0, and the delay starts now. */
  setMinEventDelay(ms: number): void {
    this.minEventDelayMs = Math.max(0, ms)
    this.delayedUntilMs = this.now + sleepFrames(this.minEventDelayMs)
    this.delayPassedMs = -Infinity
    // A delay set inside touch_start delays the second held touch until delayedUntilMs.
    this.touchDelayedUntilMs = this.delayedUntilMs
  }

  /** Advances the linkset clock. */
  advance(ms: number): void {
    this.linksetClock.advance(ms)
  }

  /** Wall-clock time in microseconds since the Unix epoch, floored. */
  unixMicros(): number {
    return this.linksetClock.unixMicros()
  }

  elapsedSeconds(): number {
    return ((this.inventorySince ?? this.now) - this.timeReferenceMs) / 1000
  }

  resetReference(): void {
    this.timeReferenceMs = this.inventorySince ?? this.now
  }

  /** True between a detach into inventory and the next wear. */
  get inInventory(): boolean {
    return this.inventorySince !== undefined
  }

  /** The time the script's own clock stands at: `now`, or when it went into inventory. */
  get stoppedAt(): number {
    return this.inventorySince ?? this.now
  }

  pauseForInventory(): void {
    this.inventorySince = this.now
    // Detaching and re-wearing clears accumulated timer lag.
    this.timerLagMs = 0
    this.timerPassedAt = undefined
    this.followsOwed = false
    this.owedWhileStopped = false
    this.owedSetDueMs = undefined
    for (const e of this.linksetClock.pendingEvents()) {
      const tick = e.timer
      if (e.target === this.self() && e.event === 'timer' && tick) {
        delete tick.due
        delete tick.passedAt
        delete tick.interval
        if (tick.standsFor !== undefined) tick.standsFor = Infinity
      }
    }
  }

  /** llGetTime and the timer's schedule, owed and held ticks' included, stand still for `ms` from now. */
  pauseFor(ms: number): void {
    this.timeReferenceMs += ms
    for (const e of this.linksetClock.pendingEvents()) {
      const tick = e.timer
      if (e.target !== this.self() || e.event !== 'timer' || !tick) continue
      for (const stamp of ['due', 'passedAt', 'standsFor'] as const) {
        const at = tick[stamp]
        if (at !== undefined && Number.isFinite(at)) tick[stamp] = at + ms
      }
    }
    if (this.timerIntervalMs <= 0) return
    this.timerNextFireMs += ms
    this.timerFramesFromMs += ms
    if (this.timerPassedAt !== undefined) this.timerPassedAt += ms
    if (this.owedSetDueMs !== undefined) this.owedSetDueMs += ms
    this.setFramesFromMs += ms
    if (this.timerLateDueMs === undefined) return
    this.timerLateDueMs += ms
    this.lateFramesFromMs += ms
    this.owedNextMs += ms
    this.owedStartMs += ms
  }

  /** Restore saved timer phase; lifecycle events must already be queued. */
  resumeFromInventory(): void {
    if (this.inventorySince === undefined) return
    const pausedMs = this.now - this.inventorySince
    this.self().postponeWake(this.inventorySince)
    this.inventorySince = undefined
    this.timeReferenceMs += pausedMs
    if (this.timerIntervalMs > 0) {
      this.timerNextFireMs += pausedMs
      this.timerFramesFromMs += pausedMs
      if (this.timerNextFireMs <= this.now && this.self().running) {
        this.schedule(this.now, 'timer')
        const next = this.timerNextFireMs + this.timerIntervalMs
        this.timerNextFireMs = next > this.now ? next : this.now + this.timerIntervalMs
        if (next <= this.now) this.timerFramesFromMs = this.now
      }
    }
  }
}
