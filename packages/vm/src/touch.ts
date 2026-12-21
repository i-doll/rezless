import { SIM_FRAME_MS, cameUp, type LinksetClock, type QueuedEvent } from './clock.js'
import type { Script } from './script.js'
import type { Prim } from './prim.js'
import { touchThroughInventory, type DetectedEntry } from './builtins/detected.js'
import { getOrInit } from './builtins/helpers.js'

/** A click a script still counts as held: it gets `touch` for it while `repeating`. */
export interface HeldTouch {
  detected: ReadonlyArray<DetectedEntry>
  repeating: boolean
  /** When it was pressed, if the handler was busy then. */
  pressedBusy?: number
  /** Whether it was pressed while a handler was running. */
  pressedInHandler?: boolean
  /** When it was pressed. */
  pressedAt?: number
  /** When it was let go. */
  releasedAt?: number
  /** When the touch_start began that it was pressed in, if that ran for a click that ended before it began. */
  again?: number
  /** Whether it was pressed in the sleep after the running handler spun, while another avatar held a click. */
  afterSpin?: boolean
  /** Whether it has raised a `touch` yet. */
  touched: boolean
  /** What its last `touch` detected. */
  lastTouch?: ReadonlyArray<DetectedEntry>
  /** Whether the click is stuck: the button came up while the script was stopped, or it was held through a take or a detach. */
  released: boolean
  /** Whether a link change ended it while the button was still down. */
  cut?: boolean
  /** When its next `touch` is due. */
  dueAt: number
}

/** What one script remembers of the clicks on it, besides the clicks it still holds. */
interface TouchState {
  /** The avatars that have clicked it since its held clicks began to overlap. */
  overlapping?: Set<string>
  /** When each avatar last pressed a click on it while its handler was busy. */
  busyPresses?: Map<string, number>
  /** When each avatar last pressed a click on it while its handler was not busy. */
  idlePresses?: Map<string, number>
  /** The touch data it has run a `touch` handler with. */
  delivered?: WeakSet<DetectedEntry>
  /** Its clicks still held, and the last ones let go. */
  recentClicks?: HeldTouch[]
  /** Whether its touch_start that began at `at` runs for a click let go before it began. */
  newClickHandler?: { at: number; makes: boolean }
  /** When its touch_start began, if it spun before a detach, and how many detaches or takes carried it since. */
  spunTouchStart?: { at: number; carries: number }
  /** Its `touch_end` entries of clicks pressed while one of its handlers was running, each with what the click detected at the press. */
  endsOfClicksInHandler?: WeakMap<DetectedEntry, DetectedEntry>
}

const states = new WeakMap<Script, TouchState>()

const touchState = (s: Script) => getOrInit(states, s, (): TouchState => ({}))

/** How often a held click raises `touch`: every second simulator frame. */
export const TOUCH_REPEAT_MS = 2000 / 45

/** The scripts on one clock that hold clicks, and the task that raises their next `touch`. */
const repeaters = new WeakMap<LinksetClock, { scripts: Set<Script>; cancel?: (() => void) | undefined; at?: number | undefined }>()

function repeater(clock: LinksetClock) {
  let found = repeaters.get(clock)
  if (!found) repeaters.set(clock, found = { scripts: new Set() })
  return found
}

function scheduleTouch(s: Script, event: string, detected: ReadonlyArray<DetectedEntry>, extra?: { held?: boolean; late?: true | 'merged'; again?: true }): void {
  if (!s.handles(event)) return
  const touch = extra?.late || extra?.again ? { ...(extra.late && { late: extra.late }), ...(extra.again && { again: extra.again }) } : undefined
  s.linkset.clock.scheduleTouch(s, event, { num_detected: detected.length, detected }, extra?.held, touch)
}

/** Whether touch events carried through take/detach await `s` and reject merges from new clicks. */
const carriedOnly = (s: Script) => {
  const carried = s.linkset.clock.pendingEvents().filter((e) => e.target === s && !!e.carried)
  return carried.length > 0 && carried.every((e) => !e.carried!.takesIn)
}

const detectedIn = (e: QueuedEvent) => (e.payload['detected'] as ReadonlyArray<DetectedEntry> | undefined) ?? []

/** The touch events waiting for `s` that list the avatar `by`, or that list someone else. */
function waitingTouches(s: Script, event: string, by: string) {
  const lists = (e: QueuedEvent) => detectedIn(e).some((d) => d.key?.toLowerCase() === by)
  const clock = s.linkset.clock
  const waiting = clock.pendingEvents().filter((e) => e.target === s && e.event === event && e.at <= clock.now)
  return { own: waiting.find(lists), other: waiting.find((e) => !lists(e)) }
}

/**
 * A copy of `detected` that counts as new touch data, so llMapDestination and llMapBeacon may
 * show the map again from the event that carries it.
 */
const fresh = (detected: ReadonlyArray<DetectedEntry>) => detected.map((e) => ({ ...e }))

/** Whether avatar `k` pressed a click on `s` while the handler running now was busy. */
const pressedInSpin = (s: Script, k: string | undefined) =>
  k !== undefined && s.handlerStartedAt !== undefined && (touchState(s).busyPresses?.get(k) ?? -Infinity) >= s.handlerStartedAt

/** Whether avatar `k` pressed a click on `s` while the handler running now was busy, and again since. */
const pressedAgain = (s: Script, k: string) => pressedInSpin(s, k) && (touchState(s).idlePresses?.get(k) ?? -Infinity) > touchState(s).busyPresses!.get(k)!

/** Whether avatar `k` pressed on `s` in the busy part after avatar `by` did. */
const pressedLater = (s: Script, k: string, by: string) => touchState(s).busyPresses!.get(k)! > touchState(s).busyPresses!.get(by)!

/** Note that `s` runs a `touch` handler with `detected`. */
export function touchDelivered(s: Script, detected: ReadonlyArray<DetectedEntry>): void {
  const seen = touchState(s).delivered ??= new WeakSet()
  for (const e of detected) seen.add(e)
}

const raising = (s: Script) => !s.dead && s.running && s.linkset.peers.includes(s.linkset)

/** Schedule the task for the earliest `touch` a held click owes, or cancel it when none does. */
export function armTouches(clock: LinksetClock): void {
  const found = repeater(clock)
  let next = Infinity
  for (const s of found.scripts) {
    if (s.dead || !s.heldClicks.size) found.scripts.delete(s)
    else if (raising(s)) for (const click of s.heldClicks.values()) if (click.repeating) next = Math.min(next, click.dueAt)
  }
  if (found.at === next) return
  found.cancel?.()
  found.cancel = found.at = undefined
  if (next === Infinity) return
  found.at = next
  found.cancel = clock.scheduleTask({ dead: false }, next, () => {
    found.cancel = found.at = undefined
    raiseHeldTouches(clock)
    armTouches(clock)
  })
}

/** The clicks on `s` still held, and the last ones let go: enough to tell whether one was held as a handler began. */
function keptClicks(s: Script): HeldTouch[] {
  const holds = new Set(s.heldClicks.values())
  const clicks = touchState(s).recentClicks ?? []
  return [...clicks.filter((c) => c.releasedAt === undefined && holds.has(c) && !c.cut), ...clicks.filter((c) => c.releasedAt !== undefined).slice(-8)]
}

/**
 * Whether the touch_start running on `s` since `started` makes a new click of the clicks pressed
 * in it: a click was let go before it began and none still held as it began. Judged once a handler.
 */
function makesNewClick(s: Script, started: number): boolean {
  const known = touchState(s).newClickHandler
  if (known?.at === started) return known.makes
  const recent = keptClicks(s)
  touchState(s).recentClicks = recent
  const makes = recent.some((c) => c.releasedAt !== undefined && c.releasedAt <= started + 1e-6) &&
    !recent.some((c) => (c.pressedAt ?? -Infinity) <= started + 1e-6 && (c.releasedAt === undefined || c.releasedAt > started + 1e-6))
  touchState(s).newClickHandler = { at: started, makes }
  return makes
}

/** Note that a detach carried the touch_start on `s` that began at `started`, once it has spun. */
export function touchStartSpun(s: Script, started: number): void {
  const known = touchState(s).spunTouchStart
  touchState(s).spunTouchStart = { at: started, carries: known?.at === started ? known.carries + 1 : 1 }
}

/** Whether a detach or take already carried the touch_start on `s` that began at `started`. */
export const touchStartCarried = (s: Script, started: number) => touchState(s).spunTouchStart?.at === started

/** Give `copy` the spin of the touch_start running on `s`, which a take carries: taking it counts one carry, rezzing it none. */
function carrySpin(s: Script, copy: Script, taken: boolean, spun: boolean): void {
  const started = s.handlerStartedAt
  const known = touchState(s).spunTouchStart
  if (s.handlerEvent === 'touch_start' && started !== undefined && copy.handlerStartedAt !== undefined && (spun || touchStartHasSpun(s, started))) {
    const carries = (known?.at === started ? known.carries : 0) + (taken ? 1 : 0)
    touchState(copy).spunTouchStart = { at: copy.handlerStartedAt, carries: Math.max(carries, 1) }
  }
}

/** Whether the touch_start on `s` that began at `started` has spun. */
const touchStartHasSpun = (s: Script, started: number) => s.spunSince(started) || touchStartCarried(s, started)

/** Whether the new click on `s` raises a touch: not without a touch_end handler. SLua may still lose it as the handler wakes. */
const newClickTouches = (s: Script) => s.handles('touch_end')

/** Whether SLua loses the new click's touch on `s`, which began at `started`: after an odd number of detaches or takes carried a spin. */
export function losesNewClickTouch(s: Script, started: number | undefined) {
  const spun = touchState(s).spunTouchStart
  return s.language === 'slua' && spun !== undefined && spun.at === started && spun.carries % 2 === 1
}

/** For each avatar whose click on `s` was held as its handler began at `started`, when that click was let go. */
export function heldAsBegan(s: Script, started: number): Map<string, number> {
  return new Map(keptClicks(s).filter((c) => c.pressedAt! <= started + 1e-6 && (c.releasedAt === undefined || c.releasedAt > started + 1e-6))
    .flatMap((c) => c.detected.map((d) => [d.key.toLowerCase(), c.releasedAt ?? Infinity] as const)))
}

/** Keep the new click of the touch_start on `s` that began at `from` once a wear moves its start to `to`. */
export function handlerMoved(s: Script, from: number, to: number): void {
  const state = touchState(s)
  const known = state.newClickHandler
  if (known?.at === from) state.newClickHandler = { ...known, at: to }
  const spun = state.spunTouchStart
  if (spun?.at === from) state.spunTouchStart = { ...spun, at: to }
  for (const click of state.recentClicks ?? []) if (click.again === from) click.again = to
}

/** Whether the handler running on `s` is a touch_start for a click let go before it began. */
export const runsForEndedClick = (s: Script) =>
  s.handlerEvent === 'touch_start' && s.handlerStartedAt !== undefined && makesNewClick(s, s.handlerStartedAt)

/** Whether `click` belongs to the new click of the touch_start running now. */
const inNewClick = (s: Script, click: HeldTouch) =>
  click.again !== undefined && s.handlerEvent === 'touch_start' && s.handlerStartedAt === click.again

/** SLua emits `touch` every simulator frame (~0.022 s); LSL emits every second frame (~0.044 s). */
const repeatMs = (s: Script) => s.language === 'slua' ? TOUCH_REPEAT_MS / 2 : TOUCH_REPEAT_MS

/**
 * Raise `touch` for each due held click: first at ~0.022 s after touch_start, then every
 * ~0.044 s in LSL (~0.022 s in SLua); under llMinEventDelay the first still triggers at
 * 0.022 s and subsequent repeats coalesce until each delay interval.
 */
function raiseHeldTouches(clock: LinksetClock): void {
  for (const s of repeater(clock).scripts) {
    if (!raising(s)) continue
    let raised: { detected: DetectedEntry[]; plain: boolean } | undefined
    const starts: QueuedEvent[] = []
    let ahead: string | undefined
    for (const [by, click] of s.heldClicks) {
      if (!click.repeating || click.dueAt > clock.now + 1e-6) continue
      click.dueAt += repeatMs(s)
      if (!s.handles('touch') || s.handlerEvent === 'touch') continue
      // A click in the new click a touch_start makes waits for one touch of its own.
      if (inNewClick(s, click)) {
        // Without a touch_end handler the new click raises no touch.
        if (newClickTouches(s) && !clock.pendingEvents().some((e) => e.target === s && e.event === 'touch' && e.touch?.again && detectedIn(e).some((d) => click.detected.includes(d)))) {
          scheduleTouch(s, 'touch', click.detected, { again: true })
        }
        click.touched = true
        continue
      }
      // Other avatars join a waiting touch only if it rose after frame 0 of an unspun handler.
      const running = s.handlerEvent !== undefined
      // A touch still waiting for its frame takes the place of a new one, and lists this click too.
      if (!running) {
        const { own, other } = waitingTouches(s, 'touch', by)
        // Only a touch that came up while the script was idle takes this click too, and not before
        // the click's own touch_start: a touch that waited through a handler keeps its avatars.
        if (other && !own && cameUp(other) >= s.clockView.lastEndedAt && !waitingTouches(s, 'touch_start', by).own) {
          other.payload['detected'] = [...detectedIn(other), ...click.detected]
          other.payload['num_detected'] = detectedIn(other).length
          click.touched = true
          click.lastTouch = click.detected
        }
        if (own || other) continue
      }
      const touches = running ? waitingTouches(s, 'touch', by) : { own: undefined, other: undefined }
      const waiting = touches.other
      if (waiting || running && raised) {
        const listed = waiting ? detectedIn(waiting) : raised!.detected
        const came = waiting ? cameUp(waiting) : clock.now
        // In-spin second clicks can join an existing touch pressed later when no prior press was busy.
        const idle = (k: string) => touchState(s).idlePresses?.get(k) ?? -Infinity
        const again = !!waiting && pressedInSpin(s, by) && listed.every((d) => {
          const k = d.key?.toLowerCase()
          const c = k === undefined ? undefined : s.heldClicks.get(k)
          return k !== undefined && (!c || !c.cut && c.pressedBusy === undefined) && pressedAgain(s, k) && pressedLater(s, k, by) && idle(k) < idle(by)
        })
        if (listed.length && s.handlerEvent !== 'touch_start' && !waiting?.carried && (!s.spunSince(came) || again) && came >= s.handlerStartedAt! + SIM_FRAME_MS - 1e-6 && !listed.some((d) => d.key?.toLowerCase() === by)) {
          if (waiting) {
            waiting.payload['detected'] = [...listed, ...click.detected]
            waiting.payload['num_detected'] = listed.length + click.detected.length
          } else raised!.detected.push(...click.detected)
          click.lastTouch = click.detected
          // In an LSL touch_end sleep, the joining click's touch_start runs ahead of the joined touch.
          const start = waitingTouches(s, 'touch_start', by).own
          if (start?.held) starts.push(start)
          click.touched = true
          continue
        }
        // After a spin (or carried touch), a second click from an avatar raises its own touch if all listed holders already released.
        const alone = !!waiting && !(click.afterSpin && click.touched) && (s.spunSince(came) || !!waiting.carried) && !listed.some((d) => { const c = s.heldClicks.get(d.key!.toLowerCase()); return !!c && !c.cut })
        if (!alone && (touches.own || !s.spunSince(came) || !waitingTouches(s, 'touch_end', by).own)) {
          click.touched = true
          continue
        }
        if (!alone && s.language === 'slua') ahead = by
      }
      const plain = running && !waitingTouches(s, 'touch_start', by).own
      // A touch already waiting with this click's data stays as it is, in its place among the
      // avatars it lists; a new click by the same avatar replaces it in the held merge.
      if (touches.own && (plain || detectedIn(touches.own).some((d) => click.detected.includes(d) || !!click.lastTouch?.includes(d)))) continue
      // A touch raised before the last one ran merges into it and keeps its data.
      const last = click.lastTouch
      const detected = !last ? click.detected : touchState(s).delivered?.has(last[0]!) ? fresh(click.detected) : last
      click.touched = true
      click.lastTouch = detected
      const listed = new Set(raised?.detected.map((d) => d.key?.toLowerCase()))
      const others = waiting ? [...s.heldClicks].filter(([k, c]) => k !== by && c.repeating && !c.released && !c.cut && !listed.has(k)).flatMap(([, c]) => c.detected) : []
      if (raised) raised.detected.push(...others, ...detected)
      else raised = { detected: [...others, ...detected], plain }
    }
    if (raised) scheduleTouch(s, 'touch', raised.detected, raised.plain ? { held: false } : undefined)
    for (const start of starts) clock.putAhead(start)
    if (raised && ahead) clock.putTouchAhead(s, ahead)
  }
}

/**
 * Leave stuck the clicks pressed while a handler was running whose waiting `touch_end` an SLua
 * script dropped by removing its last handler: it gets `touch` for them until the avatar's next
 * click, whose release ends it.
 */
export function stickDroppedClicks(s: Script, ends: ReadonlyArray<QueuedEvent>): void {
  for (const d of ends.flatMap(detectedIn)) {
    const by = d.key?.toLowerCase()
    const pressed = touchState(s).endsOfClicksInHandler?.get(d)
    if (by === undefined || !pressed || s.heldClicks.has(by)) continue
    // In-world: its touch events kept reading the avatar as it was at the press.
    s.heldClicks.set(by, { detected: [pressed], repeating: true, touched: true, lastTouch: [pressed], released: true, dueAt: s.linkset.clock.now + repeatMs(s) })
    repeater(s.linkset.clock).scripts.add(s)
  }
  armTouches(s.linkset.clock)
}

/** Schedule next held `touch` repeat after handler exit (~0.044-0.045 s in LSL, ~0.022-0.023 s in SLua). */
export function touchHandlerEnded(s: Script): void {
  if (!s.heldClicks.size) return
  for (const click of s.heldClicks.values()) click.dueAt = s.linkset.clock.now + repeatMs(s)
  armTouches(s.linkset.clock)
}

/** Re-arm held `touch` repeats 0.022 s after a script starts or resumes during a hold. */
export function resumeHeldTouches(s: Script): void {
  if (!s.heldClicks.size) return
  for (const click of s.heldClicks.values()) click.dueAt = s.linkset.clock.now + TOUCH_REPEAT_MS / 2
  repeater(s.linkset.clock).scripts.add(s)
  armTouches(s.linkset.clock)
}

/**
 * Stop repeating held `touch` on reset or state change (`touch_end` still fires on release).
 * Reset also clears stuck clicks (released while stopped/detached or cut by link break), whereas
 * a state change leaves them blocking the avatar's next `touch_start`.
 */
export function forgetHeldTouches(s: Script, reset: boolean): void {
  for (const [by, click] of s.heldClicks) {
    if (reset && (click.released || click.cut)) s.heldClicks.delete(by)
    else click.repeating = false
  }
  armTouches(s.linkset.clock)
}

/** A take or rez leaves the clicks held on `from` stuck on `to` (face -1, no touch_start for another click from the same avatar). */
export function copyTouches(from: Script, to: Script, taken: boolean, spun: boolean): void {
  for (const [by, click] of from.heldClicks) {
    const { lastTouch: _, ...kept } = click
    to.heldClicks.set(by, { ...kept, detected: touchThroughInventory(click.detected), released: true })
  }
  resumeHeldTouches(to)
  carrySpin(from, to, taken, spun)
}

/** Held clicks stay stuck across detach/wear (reading face -1 and raising no touch_end on release). */
export function detachTouches(s: Script): void {
  for (const click of s.heldClicks.values()) {
    click.detected = touchThroughInventory(click.detected)
    click.released = true
    delete click.lastTouch
  }
}

/**
 * End held/stuck clicks in root scripts with `touch_end` when unlinking (llBreakLink, llBreakAllLinks,
 * or llBreakLink(1)); child script clicks and llCreateLink are unaffected, while root scripts still
 * consider the click held until release arrives elsewhere.
 */
export function cutRootClicks(root: Prim): void {
  for (const s of root.scripts) {
    if (!s.running || s.dead) continue
    for (const click of s.heldClicks.values()) {
      if (click.cut) continue
      click.cut = true
      click.repeating = false
      scheduleTouch(s, 'touch_end', fresh(click.detected))
    }
  }
  armTouches(root.linkset!.clock)
}

/** Press `by`'s click on `s`, which the click reaches, and return the click `s` now holds. Its first `touch` is due at `firstAt`. */
export function pressFor(s: Script, by: string, detected: ReadonlyArray<DetectedEntry>, firstAt: number): HeldTouch {
  const clock = s.linkset.clock
  const state = touchState(s)
  // LSL suppresses a first click while another avatar holds one (except inside touch_end sleep); SLua still fires it.
  const held = [...s.heldClicks].some(([k, c]) => k !== by && !c.released && !c.cut)
  const seen = held ? state.overlapping : undefined
  const started = s.handlerStartedAt
  const others = [...s.heldClicks.keys()].filter((k) => k !== by && pressedInSpin(s, k))
  const joinsSpin = s.language === 'slua' && !s.busy && pressedInSpin(s, by) && others.every((k) => s.heldClicks.get(k)!.pressedBusy === undefined && pressedAgain(s, k) && pressedLater(s, k, by))
  const first = held && !seen?.has(by) && !joinsSpin
  const crowded = s.language !== 'slua' && s.handlerEvent !== 'touch_end' && first
  if (seen) seen.add(by)
  else state.overlapping = new Set([by])
  // Route touch_start behind a waiting/merged touch_end when clicked during touch_start sleep or SLua spin.
  const stuck = [...s.heldClicks].some(([k, c]) => k !== by && c.released && c.releasedAt === undefined && !c.cut)
  const late = s.handlerEvent === 'touch_start' && (held || stuck || waitingTouches(s, 'touch_end', by).other !== undefined) ||
    s.language === 'slua' && !s.heldClicks.size && carriedOnly(s) ||
    (s.language === 'slua' && first && started !== undefined && !s.handlerEvent?.startsWith('touch') && s.spunSince(started) ? 'merged' : false)
  // Clicks pressed while a touch_start runs for a click that ended before it began make one
  // new click, which waits behind that click's touch_end.
  // So do clicks pressed after a touch_start spun, while no click outside the new click is held
  // or stuck, unless the avatar's own touch_end waits from the sleep and takes the click in.
  const heldApart = stuck || [...s.heldClicks].some(([k, c]) => k !== by && !c.released && !c.cut && c.again !== started)
  const ownEnd = waitingTouches(s, 'touch_end', by).own
  const again = s.handlerEvent === 'touch_start' && (makesNewClick(s, started!) || !heldApart && !(ownEnd && !ownEnd.busy && !ownEnd.touch?.again) && touchStartHasSpun(s, started!))
  // A new click by an avatar whose touch_start still waits from before a detach joins it.
  const joinsOwnStart = again && touchStartCarried(s, started!) && !!waitingTouches(s, 'touch_start', by).own
  if (!s.heldClicks.has(by) && !crowded && !joinsOwnStart) {
    scheduleTouch(s, 'touch_start', detected, again ? { again, ...(s.busy && { held: true as const }) } : late ? { late } : undefined)
  }
  // Align held-click repeat cadence with any existing live holder.
  const beat = [...s.heldClicks].find(([k, c]) => k !== by && c.repeating && !c.cut)?.[1].dueAt
  const dueAt = beat === undefined ? firstAt : beat > clock.now + 1e-6 ? beat : beat + repeatMs(s)
  const presses = s.busy ? state.busyPresses ??= new Map() : state.idlePresses ??= new Map()
  presses.set(by, clock.now)
  const afterSpin = held && !s.busy && started !== undefined && s.spunSince(started)
  const click: HeldTouch = { detected, repeating: true, touched: false, released: false, dueAt, pressedAt: clock.now, ...(s.busy && { pressedBusy: clock.now }), ...(afterSpin && { afterSpin }), ...(s.handlerEvent !== undefined && { pressedInHandler: true }), ...(again && { again: started! }) }
  s.heldClicks.set(by, click)
  state.recentClicks = [...keptClicks(s), click]
  repeater(clock).scripts.add(s)
  return click
}

/** End `by`'s click on `s`, which the release reaches but the press did not, or a link change cut. */
export function endLateClick(s: Script, by: string, detected: ReadonlyArray<DetectedEntry>): void {
  s.heldClicks.delete(by)
  scheduleTouch(s, 'touch_end', detected)
}

/**
 * Let go `by`'s click on `s`. A click whose release no longer `reaches` its script stays stuck.
 * `now` gives the data the click's touch_end detects.
 */
export function releaseFor(s: Script, by: string, click: HeldTouch, reaches: boolean, now: (d: ReadonlyArray<DetectedEntry>) => ReadonlyArray<DetectedEntry>): void {
  if (click.cut || click.released) return
  const clock = s.linkset.clock
  if (!reaches) {
    click.released = true
    click.releasedAt = clock.now
    return
  }
  if (s.heldClicks.get(by) === click) s.heldClicks.delete(by)
  click.releasedAt = clock.now
  // Every click emits at least one `touch` unless touch_start changed state or `touch` was already running.
  // A busy handler holds the new click back, as it does the touch_start that began it.
  const again = inNewClick(s, click) ? { again: true as const, ...(s.busy && { held: true }) } : undefined
  // A click let go in a touch_start sleep while another avatar's touch waits raises none, as held ones don't.
  const joins = s.handlerEvent === 'touch_start' && !again && !s.spunSince(s.handlerStartedAt!) && waitingTouches(s, 'touch', by).other !== undefined
  const noTouch = joins || !!again && !newClickTouches(s)
  if (!click.touched && click.repeating && s.handlerEvent !== 'touch' && !noTouch) scheduleTouch(s, 'touch', click.detected, again)
  const ends = now(click.detected)
  if (click.pressedInHandler) {
    const pressedIn = touchState(s).endsOfClicksInHandler ??= new WeakMap()
    ends.forEach((d, i) => pressedIn.set(d, click.detected[i] ?? d))
  }
  scheduleTouch(s, 'touch_end', ends, again)
}
