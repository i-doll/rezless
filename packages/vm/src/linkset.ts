import { deliverObjectReceivedChat } from './rlv/received.js'
import { rekeyRlvAttachment, retainRlvAttachment } from './rlv/attachments.js'
import { delaySensors, pauseSensors, resumeSensors } from './builtins/sensor.js'
import { pauseTargets, resumeTargets } from './builtins/targets.js'
import { flushDamageEvents } from './builtins/damage.js'
import { playCollisionSounds, playLandSound } from './builtins/collision.js'
import { copyMovingState, copyPhysicalMotion, duplicatedPhysical, queueMoving, SELECTION_MS, selectMotion, selectPhysical, setVelocity } from './builtins/motion.js'
import { LinksetClock, SIM_FRAME_MS, cameUp, marksOf, type QueuedEvent } from './clock.js'
import { Prim } from './prim.js'
import { deterministicKey } from './keys.js'
import { restepRezzedShape } from './prim-params.js'
import type { Script } from './script.js'
import { mergeLinksetData, type LinksetDataEntry } from './builtins/linksetdata.js'
import type { LinkedMessageEntry } from './builtins/linked.js'
import { touchThroughInventory, type DetectedEntry } from './builtins/detected.js'
import { rememberNotecardAsset } from './builtins/notecard-search.js'
import { stopAnimationsFrom } from './builtins/animation.js'
import { forgetDetaching, noteDetaching, urlsFitWearer } from './builtins/http.js'
import type { ChatType } from './runtime.js'
import type { World, WorldAvatar } from './world.js'
import { NULL_KEY, ZERO_VECTOR, type Rotation, type Vector } from './values/types.js'
import { conjugate, mulRotation, rotateVector } from './values/ops.js'
import type { InventoryItem } from './inventory.js'
import { holdRezzes, type RezFilter, type RezHold, type RezHoldOptions } from './rez-hold.js'
import {
  LINK_ROOT,
  LINK_SET,
  LINK_ALL_OTHERS,
  LINK_ALL_CHILDREN,
  LINK_THIS,
  PASS_ALWAYS,
  PASS_NEVER,
  CHANGED_LINK,
  CHANGED_REGION,
  KFM_CMD_STOP,
  PERM_COPY,
  REGION_FLAG_ALLOW_DAMAGE,
  STATUS_DIE_ON_NO_REZZER,
  STATUS_PHANTOM,
  STATUS_PHYSICS,
  STATUS_ROTATE_X,
  STATUS_ROTATE_Y,
  STATUS_ROTATE_Z,
} from './generated/constants.js'

/** A link of an object: one of its prims, or an avatar seated on it. */
export type Link = Prim | WorldAvatar

export const isPrim = (link: Link | undefined): link is Prim => link instanceof Prim

export interface LinksetOptions {
  /** Owner key applied to all scripts in this linkset. */
  readonly owner?: string
  /**
   * Unix time in seconds at virtual time 0, read by llGetUnixTime and
   * friends. Default 0. Ignored in a world, whose clock the linkset shares.
   */
  readonly startUnixTime?: number
  /** World to join; the linkset shares its clock and chats with its other linksets. */
  readonly world?: World
  /** Region of `world` the linkset is in. */
  readonly region?: string
  /** Start parameter the object was rezzed with, read by llGetStartParameter. Default 0. */
  readonly startParameter?: number
  /** Start string the object was rezzed with, read by llGetStartString. Default "". */
  readonly startString?: string
  /** Whether the object is an animated mesh, so llStartObjectAnimation plays. Default false. */
  readonly animesh?: boolean
}

/** Attachment state shared by every prim in a worn linkset. */
export interface Attachment {
  readonly avatar: string
  readonly point: number
  readonly temporary: boolean
  /** Sequence among this clock's currently worn objects. */
  readonly order: number
}

export interface TouchOptions {
  /** Face of the prim that was clicked. Default 0. */
  readonly face?: number
  /** Where on the face the click landed, as texture coordinates. */
  readonly st?: Vector
  /** Where on the texture the click landed, after repeats and offsets. */
  readonly uv?: Vector
  /** Where the click landed, as the viewer reports it: region coordinates, or the HUD's own for a HUD. */
  readonly pos?: Vector
  /** The surface normal at the point clicked. */
  readonly normal?: Vector
  /** The surface binormal at the point clicked. */
  readonly binormal?: Vector
  /** Milliseconds the click is held before release. Default 0. */
  readonly hold?: number
  /** Who clicked. Defaults to the owner. */
  readonly avatar?: Omit<DetectedEntry, 'linkNumber' | 'touchFace' | 'touchST' | 'touchUV' | 'touchPos' | 'touchNormal' | 'touchBinormal'>
}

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

/** The scripts on one clock that hold clicks, and the task that raises their next `touch`. */
let wornAgain = 0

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

/** The avatars that have clicked each script since its held clicks began to overlap. */
const overlapping = new WeakMap<Script, Set<string>>()

/** When each avatar last pressed a click on each script while its handler was busy. */
const busyPresses = new WeakMap<Script, Map<string, number>>()

/** When each avatar last pressed a click on each script while its handler was not busy. */
const idlePresses = new WeakMap<Script, Map<string, number>>()

/** Whether avatar `k` pressed a click on `s` while the handler running now was busy. */
const pressedInSpin = (s: Script, k: string | undefined) =>
  k !== undefined && s.handlerStartedAt !== undefined && (busyPresses.get(s)?.get(k) ?? -Infinity) >= s.handlerStartedAt

/** Whether avatar `k` pressed a click on `s` while the handler running now was busy, and again since. */
const pressedAgain = (s: Script, k: string) => pressedInSpin(s, k) && (idlePresses.get(s)?.get(k) ?? -Infinity) > busyPresses.get(s)!.get(k)!

/** Whether avatar `k` pressed on `s` in the busy part after avatar `by` did. */
const pressedLater = (s: Script, k: string, by: string) => busyPresses.get(s)!.get(k)! > busyPresses.get(s)!.get(by)!

/** The touch data each script has run a `touch` handler with. */
const deliveredTouches = new WeakMap<Script, WeakSet<DetectedEntry>>()

/** Note that `s` runs a `touch` handler with `detected`. */
export function touchDelivered(s: Script, detected: ReadonlyArray<DetectedEntry>): void {
  let seen = deliveredTouches.get(s)
  if (!seen) deliveredTouches.set(s, seen = new WeakSet())
  for (const e of detected) seen.add(e)
}

const raising = (s: Script) => !s.dead && s.running && s.linkset.peers.includes(s.linkset)

/** Schedule the task for the earliest `touch` a held click owes, or cancel it when none does. */
function armTouches(clock: LinksetClock): void {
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

/** The clicks on each script still held, and the last ones let go. */
const recentClicks = new WeakMap<Script, HeldTouch[]>()

/** The clicks on `s` still held, and the last ones let go: enough to tell whether one was held as a handler began. */
function keptClicks(s: Script): HeldTouch[] {
  const holds = new Set(s.heldClicks.values())
  const clicks = recentClicks.get(s) ?? []
  return [...clicks.filter((c) => c.releasedAt === undefined && holds.has(c) && !c.cut), ...clicks.filter((c) => c.releasedAt !== undefined).slice(-8)]
}

/** Whether each script's touch_start that began at `at` runs for a click let go before it began. */
const newClickHandlers = new WeakMap<Script, { at: number; makes: boolean }>()

/**
 * Whether the touch_start running on `s` since `started` makes a new click of the clicks pressed
 * in it: a click was let go before it began and none still held as it began. Judged once a handler.
 */
function makesNewClick(s: Script, started: number): boolean {
  const known = newClickHandlers.get(s)
  if (known?.at === started) return known.makes
  const recent = keptClicks(s)
  recentClicks.set(s, recent)
  const makes = recent.some((c) => c.releasedAt !== undefined && c.releasedAt <= started + 1e-6) &&
    !recent.some((c) => (c.pressedAt ?? -Infinity) <= started + 1e-6 && (c.releasedAt === undefined || c.releasedAt > started + 1e-6))
  newClickHandlers.set(s, { at: started, makes })
  return makes
}

/** When each script's touch_start began, if it spun before a detach, and how many detaches or takes carried it since. */
const spunTouchStarts = new WeakMap<Script, { at: number; carries: number }>()

/** Note that a detach carried the touch_start on `s` that began at `started`, once it has spun. */
export function touchStartSpun(s: Script, started: number): void {
  const known = spunTouchStarts.get(s)
  spunTouchStarts.set(s, { at: started, carries: known?.at === started ? known.carries + 1 : 1 })
}

/** Whether a detach or take already carried the touch_start on `s` that began at `started`. */
export const touchStartCarried = (s: Script, started: number) => spunTouchStarts.get(s)?.at === started

/** Give `copy` the spin of the touch_start running on `s`, which a take carries: taking it counts one carry, rezzing it none. */
export function carrySpin(s: Script, copy: Script, taken: boolean, spun: boolean): void {
  const started = s.handlerStartedAt
  const known = spunTouchStarts.get(s)
  if (s.handlerEvent === 'touch_start' && started !== undefined && copy.handlerStartedAt !== undefined && (spun || touchStartHasSpun(s, started))) {
    const carries = (known?.at === started ? known.carries : 0) + (taken ? 1 : 0)
    spunTouchStarts.set(copy, { at: copy.handlerStartedAt, carries: Math.max(carries, 1) })
  }
}

/** Whether the touch_start on `s` that began at `started` has spun. */
const touchStartHasSpun = (s: Script, started: number) => s.spunSince(started) || touchStartCarried(s, started)

/** Whether the new click on `s` raises a touch: not without a touch_end handler. SLua may still lose it as the handler wakes. */
const newClickTouches = (s: Script) => s.handles('touch_end')

/** Whether SLua loses the new click's touch on `s`, which began at `started`: after an odd number of detaches or takes carried a spin. */
export function losesNewClickTouch(s: Script, started: number | undefined) {
  const spun = spunTouchStarts.get(s)
  return s.language === 'slua' && spun !== undefined && spun.at === started && spun.carries % 2 === 1
}

/** For each avatar whose click on `s` was held as its handler began at `started`, when that click was let go. */
export function heldAsBegan(s: Script, started: number): Map<string, number> {
  return new Map(keptClicks(s).filter((c) => c.pressedAt! <= started + 1e-6 && (c.releasedAt === undefined || c.releasedAt > started + 1e-6))
    .flatMap((c) => c.detected.map((d) => [d.key.toLowerCase(), c.releasedAt ?? Infinity] as const)))
}

/** Keep the new click of the touch_start on `s` that began at `from` once a wear moves its start to `to`. */
export function handlerMoved(s: Script, from: number, to: number): void {
  const known = newClickHandlers.get(s)
  if (known?.at === from) newClickHandlers.set(s, { ...known, at: to })
  const spun = spunTouchStarts.get(s)
  if (spun?.at === from) spunTouchStarts.set(s, { ...spun, at: to })
  for (const click of recentClicks.get(s) ?? []) if (click.again === from) click.again = to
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
        const idle = (k: string) => idlePresses.get(s)?.get(k) ?? -Infinity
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
      const detected = !last ? click.detected : deliveredTouches.get(s)?.has(last[0]!) ? fresh(click.detected) : last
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

/** Each script's `touch_end` entries of clicks pressed while one of its handlers was running. */
const endsOfClicksInHandler = new WeakMap<Script, WeakSet<DetectedEntry>>()

/**
 * Leave stuck the clicks pressed while a handler was running whose waiting `touch_end` an SLua
 * script dropped by removing its last handler: it gets `touch` for them until the avatar's next
 * click, whose release ends it.
 */
export function stickDroppedClicks(s: Script, ends: ReadonlyArray<QueuedEvent>): void {
  for (const d of ends.flatMap(detectedIn)) {
    const by = d.key?.toLowerCase()
    if (by === undefined || !endsOfClicksInHandler.get(s)?.has(d) || s.heldClicks.has(by)) continue
    s.heldClicks.set(by, { detected: [d], repeating: true, touched: true, lastTouch: [d], released: true, dueAt: s.linkset.clock.now + repeatMs(s) })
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

/**
 * End held/stuck clicks in root scripts with `touch_end` when unlinking (llBreakLink, llBreakAllLinks,
 * or llBreakLink(1)); child script clicks and llCreateLink are unaffected, while root scripts still
 * consider the click held until release arrives elsewhere.
 */
function cutRootClicks(root: Prim): void {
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

export interface RezRecord {
  readonly rezzer: Prim
  readonly rezzerKey: string
  /** The rezzing object's root key at the rez: it stays family after the rezzing prim is unlinked. */
  readonly rezzerRootKey: string
  readonly item: InventoryItem
  readonly copyable: boolean
  flags: number
  velocity: Vector
  acceleration: Vector
  accelerationLocal: boolean
}

const TOUCH_EVENTS = ['touch_start', 'touch', 'touch_end'] as const

/** A click pressed and not yet released. */
interface PressedClick {
  readonly prim: Prim
  readonly by: string
  readonly detected: ReadonlyArray<DetectedEntry>
  readonly receivers: Script[]
  readonly clicks: Map<Script, HeldTouch>
  readonly at: number
}

const live = (s: Script) => s.running && !s.dead

const touchHandlers = (p: Prim) =>
  p.scripts.filter((s) => live(s) && s.hasStarted && TOUCH_EVENTS.some((e) => s.handles(e)))

/** The scripts a click on `prim` reaches now, by its pass setting and links. */
function touchRoute(prim: Prim): Script[] {
  const own = touchHandlers(prim)
  const top = prim.linkset!.prims[0]!
  if (prim === top) return own
  const pass = prim.params.passTouches
  return pass === PASS_ALWAYS || (pass !== PASS_NEVER && own.length === 0) ? [...own, ...touchHandlers(top)] : own
}
/** How often a held click raises `touch`: every second simulator frame. */
export const TOUCH_REPEAT_MS = 2000 / 45

const CHAT_RANGE: Partial<Record<ChatType, number>> = { whisper: 10, say: 20, shout: 100 }

// In-world: a root moved past the edge crossed 30-70 ms of script time after the call. llSetRegionPos
// crossed inside the call in half of 192 hops, with no link to distance, direction, language or
// frame timing; the model has it cross after the call, as every other setter does.
const CROSSING_DELAY_MS = 50

// In-world: crossing, a script's llGetTime fell 75-134 ms behind the clock, most often 75; the grid
// varies with region load. Timer ticks, sensor sweeps and sleeps kept to script time, no event ran
// in the gap, and a crossing straight back paused again.
const CROSSING_PAUSE_MS = 75

// In-world: a root at -1.0 or 257.0 stayed in its region; at -1.01 or 257.01 it crossed or went off-world.
const pastEdge = (p: Vector) => p.x < -1 || p.x > 257 || p.y < -1 || p.y > 257

/**
 * When, from 0 to 1 on the way from `from` to `to`, a root next goes more than 1 m past a region
 * edge or comes back within it, if it does. A line is within it for one stretch at most.
 */
export function edgeChange(from: Vector, to: Vector): number | undefined {
  let enter = 0, exit = 1
  for (const axis of ['x', 'y'] as const) {
    const d = to[axis] - from[axis]
    if (d === 0) {
      if (from[axis] < -1 || from[axis] > 257) return undefined
      continue
    }
    const a = (-1 - from[axis]) / d, b = (257 - from[axis]) / d
    enter = Math.max(enter, Math.min(a, b))
    exit = Math.min(exit, Math.max(a, b))
  }
  if (enter > exit) return undefined
  if (pastEdge(from)) return enter
  return exit < 1 ? exit : undefined
}

/**
 * A linkset owns the shared world state for its prims and scripts: the
 * single virtual clock, the LSD store, the cross-script link_message
 * capture, and the registry of prims + scripts. Per-script state stays on
 * `Script` / `ScriptState`.
 *
 * Single-script default: when `new Script(ast, options)` is called without
 * a host prim, a 1-prim/1-script linkset is auto-allocated. Existing tests
 * see no behavioral change.
 */
export class Linkset {
  readonly clock: LinksetClock
  readonly prims: Prim[] = []
  /** Linkset-wide LSD store (was per-script before multi-script support). */
  readonly linksetData: Map<string, LinksetDataEntry> = new Map()
  /**
   * Cross-script capture of every `llMessageLinked` invocation in this
   * linkset. Append-only; long-running tests should call
   * `clearLinkedMessages()` between scenarios to keep memory bounded.
   */
  readonly linkedMessages: LinkedMessageEntry[] = []
  /** Virtual times of recent llHTTPRequest calls, for the per-object throttle. */
  readonly httpRequestTimes: number[] = []
  /** Virtual times of recent URL requests, granted or not, for the per-object throttle. */
  readonly urlRequestTimes: number[] = []
  /** Scripts the object held when the region last worked out its server cost. */
  countedScripts = 0

  /**
   * Count the scripts for OBJECT_SERVER_COST again. The region does so when
   * the object is rezzed or linked, when an avatar sits on it or stands up,
   * when a script is removed, when a child prim moves or turns in the object
   * and when a prim's size, shape, physics shape, physics or temporary status
   * changes. Adding a script counts those already there.
   */
  recountScripts(): void {
    this.countedScripts = this.allScripts().length
  }

  /** Drop every captured cross-script linked-message entry. */
  clearLinkedMessages(): void {
    this.linkedMessages.length = 0
  }
  /** Whether this object is on damage-enabled land. Defaults to the region damage flag. */
  damageEnabled = false
  owner: string
  /** Null while rezzed or detached; tests may attach fixtures with attachToAvatar. */
  attachment: Attachment | null = null
  private lastAttachmentPoint = 6
  private deleteAfterDetach = false
  /** True once a script in the linkset has called llDie. */
  dead = false
  /** Provenance and initial motion of a script-rezzed object. */
  rez: RezRecord | undefined
  /** Temporary objects expire after 60 seconds of virtual time. */
  expiresAt: number | undefined
  rezCounter = 0
  readonly world?: World
  private rezRegion: string | undefined
  /** Cancels the crossing a root placed past the region's edge has set off, until it happens. */
  private crossing: (() => void) | undefined
  /** When the scripts' pause for the last crossing ends. */
  private pausedUntil = -Infinity
  readonly startParameter: number
  readonly startString: string
  readonly animesh: boolean
  /**
   * The linksets that share this one's clock and hear its chat: its world's,
   * or, outside a world, this one and every linkset broken off it.
   */
  readonly peers: Linkset[]

  /** Whether this is a saved inventory copy rather than an object in a world or a rezzer's clock. */
  private saved = false

  /** `from` is the linkset this one breaks off; outside a world, they share a clock. */
  constructor(opts: LinksetOptions = {}, from?: Linkset) {
    const { owner, region, startParameter, startString, animesh, world, startUnixTime } = opts
    this.owner = owner ?? NULL_KEY
    this.rezRegion = region
    this.startParameter = startParameter ?? 0
    this.startString = startString ?? ''
    this.animesh = animesh ?? false
    if (world) {
      world.corner(region)
      this.world = world
      this.clock = world.clock
      this.peers = world.linksets
    } else if (from) {
      this.clock = from.clock
      this.peers = from.peers
    } else {
      this.clock = new LinksetClock(startUnixTime)
      this.peers = []
    }
    this.damageEnabled = from?.damageEnabled
      ?? (((world?.region(region).flags ?? 0) & REGION_FLAG_ALLOW_DAMAGE) !== 0)
    this.peers.push(this)
  }

  /** The avatar wearing this object, if it is worn by one in its world. */
  get wearer(): WorldAvatar | undefined {
    const worn = this.attachment
    return worn ? this.world?.avatars.find(avatar => avatar.key.toLowerCase() === worn.avatar.toLowerCase()) : undefined
  }

  /** A worn object is in its wearer's region. */
  get region(): string | undefined {
    return this.wearer?.region ?? this.rezRegion
  }

  /** Add a prim to the linkset; assigns a 1-based linkNumber. */
  addPrim(prim: Prim): Prim {
    prim.linkset = this
    prim.createdAt = prim.rezzedAt = this.clock.now
    this.prims.push(prim)
    this.recomputeLinkNumbers()
    return prim
  }

  /** Point used when the next attachment request specifies point zero. */
  get savedAttachmentPoint(): number { return this.lastAttachmentPoint }

  /**
   * Wear a fixture without a script permission request, as a viewer does. An object worn again
   * from inventory gets a new key for every prim. A rezzed object stays rezzed when the URLs it
   * holds don't fit in the avatar's free URLs. Throws for an avatar that is logged off.
   */
  attachToAvatar(avatar: string, point: number, temporary = false): void {
    if (this.world?.avatarOnline(avatar) === false) throw new Error(`attachToAvatar: avatar ${avatar} is logged off`)
    if (this.dead || this.attachment || !this.prims.length) return
    if (this.peers.includes(this) && !urlsFitWearer(this, avatar)) return
    point &= 255
    point = point === 0 ? this.lastAttachmentPoint : point > 55 ? 1 : point
    const order = Math.max(0, ...this.peers.map(l => l.attachment?.order ?? 0)) + 1
    const fromInventory = !this.peers.includes(this)
    if (fromInventory) {
      this.rekeyFromInventory()
      forgetDetaching(this)
      this.peers.push(this)
      this.recountScripts()
      for (const prim of this.prims) restepRezzedShape(prim.params)
    }
    this.lastAttachmentPoint = point
    this.attachment = { avatar, point, temporary, order }
    this.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    for (const script of this.allScripts()) {
      // Scripts stopped at detach (even by a sibling's attach(NULL_KEY)) reset on wear; started ones resume intact.
      if (script.clockView.inInventory) script.resetIntoInventory()
      if (fromInventory) script.releaseUrls()
      // Viewer recovery may already have queued this inventory rez.
      if (fromInventory && !script.rezQueued) script.queueRez()
      resumeSensors(script)
      resumeTargets(script)
    }
    this.broadcastAttach(avatar, this.allScripts().filter(script => script.quietAttach))
    for (const script of this.allScripts()) {
      script.clockView.resumeFromInventory()
      resumeHeldTouches(script)
    }
    this.applyStoppedPastWearChanges()
  }

  private rekeyFromInventory(): void {
    const previous = this.prims.map(prim => prim.key)
    for (const prim of this.prims) prim.key = deterministicKey(`worn-again/${++wornAgain}`)
    rekeyRlvAttachment(this, previous)
  }

  /**
   * Once an object out of inventory has queued its rez: a script that stopped itself after the
   * changes it held for its siblings still made them.
   */
  applyStoppedPastWearChanges(): void {
    for (const script of this.allScripts()) if (!script.running) script.applyPastWearChanges()
  }

  /**
   * Detach into inventory, preserving script state and the remembered point. A wearer logging
   * off takes it with no attach event. `region` is the wearer's region, given when the wearer has
   * already left the world's avatars.
   */
  detachFromAvatar(loggingOff = false, region = this.region): void {
    if (!this.attachment) return
    retainRlvAttachment(this)
    for (const avatar of this.world?.avatars ?? []) avatar.viewer.session.detached(this)
    // Detaching resets camera control even if the locking script already reset.
    for (const prim of this.prims) prim.scriptedCameras.clear()
    this.deleteAfterDetach = this.attachment.temporary
    if (this.allScripts().length) noteDetaching(this, this.attachment.avatar)
    stopAnimationsFrom(this)
    this.attachment = null
    this.leavePeers()
    this.removeOrphans(region)
    // A detached object leaves region queries and recurring timers; attach runs from the shared queue.
    for (const script of this.allScripts()) {
      script.clockView.pauseForInventory()
      script.detached()
      pauseSensors(script)
      pauseTargets(script)
      // Chat waiting on an interrupted handler replays on re-wear; asleep scripts drop waiting game_control.
      if (script.handling) script.detachedInHandler = true
      else if (script.wakeAt === undefined) this.clock.purgeTarget(script)
      if (script.wakeAt !== undefined) this.clock.purgeWhere((e) => e.target === script && e.event === 'game_control')
      // Held clicks stay stuck across detach/wear (reading face -1 and raising no touch_end on release).
      for (const click of script.heldClicks.values()) {
        click.detected = touchThroughInventory(click.detected)
        click.released = true
        delete click.lastTouch
      }
    }
    if (!loggingOff) this.broadcastAttach(NULL_KEY)
    // A quick attach(NULL_KEY) still holds the URLs; they go once the object is in inventory.
    for (const script of this.allScripts()) {
      const release = () => {
        if (this.hasQuickDetach(script)) this.clock.scheduleTask(script, this.clock.now + SIM_FRAME_MS, release, true)
        else if (!this.attachment) {
          script.releaseUrls()
          if (this.allScripts().every(s => !s.urls.length && !this.hasQuickDetach(s))) forgetDetaching(this)
        }
      }
      release()
    }
    this.finishTemporaryDetach()
  }

  private hasQuickDetach(script: Script): boolean {
    return script.running && script.wakeAt === undefined && !script.detachedInHandler && this.clock.hasPending(script, 'attach')
  }

  private finishTemporaryDetach(): void {
    if (!this.deleteAfterDetach || this.allScripts().some(s => this.hasQuickDetach(s))) return
    this.deleteAfterDetach = false
    this.remove()
  }

  private broadcastAttach(avatar: string, skip: readonly Script[] = []): void {
    for (const script of this.allScripts()) {
      if (!skip.includes(script) && script.running && !script.dead) this.clock.schedule(script, this.clock.now, 'attach', { avatar })
    }
  }

  /**
   * Snapshot an inventory object, or instantiate it in the rezzer's world. A snapshot of an
   * object that is sat on stands its sitter up first, as taking it or a copy of it does.
   */
  copy(opts: LinksetOptions = {}, from?: Linkset): Linkset {
    // Taking an object (or a copy into inventory) stands seated avatars first.
    const sitters = opts.world ? [] : this.world?.avatars.filter(avatar => avatar.sittingOn?.linkset === this) ?? []
    // Taken before the stand: the copy's scripts get the stand's event from `unseated`.
    const waiting = this.clock.pendingEvents()
    for (const avatar of sitters) this.world!.standAvatar(avatar)
    const unseated = sitters.length > 0
    const copy = new Linkset({ owner: this.owner, animesh: this.animesh, ...opts }, from)
    // Only a snapshot of a live object is a take; copying a saved one carries nothing more.
    copy.saved = !opts.world && !from
    const taken = copy.saved && !this.saved
    this.fill(copy, (script, prim) => {
      const copied = script.copyTo(prim, { unseated, waiting, taken })
      copyMovingState(script, copied)
      return copied
    })
    // A copy that joins a world or a rezzer's clock is rezzed or worn; any other is a snapshot.
    if (opts.world || from) for (const prim of copy.prims) restepRezzedShape(prim.params)
    // In-world, an object taken and rezzed again read STATUS_DIE_ON_NO_REZZER as FALSE.
    if (copy.prims.length) copy.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    copy.recountScripts()
    return copy
  }

  /**
   * Hold the rezzes this object's scripts make, or those of items `filter` takes, until the
   * returned hold is released, as a lagging region can. A held rez call returns as usual and a
   * no-copy item leaves inventory, but the object, object_rez and the object's state_entry and
   * on_rez wait for `release()`. They then come as for a rez that wasn't held, except that the
   * rez call's forced delay is over, so the calling script takes object_rez as its other
   * scripts do: after the object's state_entry, ahead of its on_rez. With `scriptsOnly`, the
   * object turns up and object_rez comes at the rez call as usual, and only the object's scripts
   * wait: their state_entry and on_rez, and the events that reach them before `release()`.
   */
  holdRezzes(filter?: RezFilter, options?: RezHoldOptions): RezHold {
    return holdRezzes(this, filter, options)
  }

  /**
   * Copy a rezzed object where it stands, as a shift-drag in the viewer does, or `offset` from
   * it, as the viewer's Duplicate does, and return the copy. The copy's scripts start from the
   * top, and an avatar sitting on the original stays. They start together; with
   * `startScripts: false` they wait for `startAll`, so a test can start them in groups, as
   * Second Life does.
   */
  duplicate(offset: Vector = ZERO_VECTOR, { startScripts = true }: { startScripts?: boolean } = {}): Linkset {
    if (this.dead || this.attachment || !this.prims.length || !this.peers.includes(this)) throw new Error('duplicate: only a rezzed object can be copied')
    // A no-copy item makes the object that holds it no-copy to its owner.
    if (!this.ownerCanCopy()) {
      throw new Error('duplicate: the object is no-copy')
    }
    selectMotion(this, SELECTION_MS.copy)
    const selected = selectPhysical(this)
    const region = this.region
    const copy = new Linkset({ owner: this.owner, animesh: this.animesh, ...(this.world ? { world: this.world } : {}),
      ...(region === undefined ? {} : { region }) }, this.world ? undefined : this)
    // Stopped scripts duplicate as stopped (running state_entry once started).
    this.fill(copy, (script, prim) => Object.assign(script.copyTo(prim, { fresh: true }), { running: script.runsWhenDuplicated }))
    // Duplicated copies clear active move and look targets (falling/stopping immediately).
    copy.prims[0]!.targetMotion = { move: null, look: null }
    // In-world, a duplicate of a die-on-no-rezzer object read the status as FALSE.
    copy.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    const root = copy.prims[0]!.params
    root.position = { x: root.position.x + offset.x, y: root.position.y + offset.y, z: root.position.z + offset.z }
    // Region script accounting excludes the duplicated copy's last script (e.g. 1 script -> 0 counted, 2 -> 1).
    copy.countedScripts = Math.max(0, copy.allScripts().length - 1)
    for (const script of copy.allScripts()) {
      if (startScripts) script.queueStart()
      else script.holdStart()
    }
    duplicatedPhysical(copy, selected)
    return copy
  }

  /**
   * Drop a worn object to the ground, as the viewer's Drop does: at `position`, or where its
   * wearer stands. It keeps its key, its scripts run on and get attach(NULL_KEY), the region
   * counts its scripts again, and RLV restrictions it set stay in force. Its scripts lose
   * controls and camera control, and keep their other permissions. Its inventory item is
   * gone. The viewer offers no Drop for a temporary attachment, which has no item.
   */
  dropFromAvatar(position?: Vector): void {
    const attached = this.attachment
    if (!attached || attached.temporary || this.dead) return
    const wearer = this.wearer
    if (wearer) {
      this.rezRegion = wearer.region
      wearer.viewer.inventory.forgetAttachment(this)
    }
    const at = position ?? wearer?.position
    if (at) this.prims[0]!.params.position = { ...at }
    this.attachment = null
    // Dropped scripts already reflect cleared controls and camera permissions inside attach(NULL_KEY).
    for (const script of this.allScripts()) script.droppedFromAvatar()
    this.recountScripts()
    this.broadcastAttach(NULL_KEY)
  }

  /**
   * Move this rezzed object into region `name` of its world, with its root at `position` in that
   * region's coordinates, as crossing a border does. The object moves at once and its scripts
   * pause for 75 ms: llGetTime, timers, repeating sensors and sleeps stand still and events wait. They carry their
   * state over, lose every URL with no event, and get changed(CHANGED_REGION) after the events
   * already queued. Avatars seated on it go too, and their attachments' scripts lose every URL and
   * get changed(CHANGED_REGION) after the object's.
   */
  moveToRegion(name: string, position: Vector): void {
    if (this.dead) throw new Error('moveToRegion: the object has been removed')
    if (this.attachment) throw new Error('moveToRegion: a worn object goes where its wearer goes')
    if (!this.world) throw new Error('moveToRegion: the object is not in a world')
    if (!this.peers.includes(this)) throw new Error('moveToRegion: the object is not rezzed')
    if (this.prims[0]!.keyframedMotion?.playing) throw new Error('moveToRegion: stop the keyframed motion first')
    this.world.region(name)
    if (name === this.region) throw new Error(`moveToRegion: the object is already in '${name}'`)
    if (!(position.x >= 0 && position.x < 256 && position.y >= 0 && position.y < 256)) {
      throw new Error('moveToRegion: position must be inside the region, from 0 up to 256 on x and y')
    }
    this.crossInto(name, position)
  }

  private crossInto(name: string, position: Vector): void {
    this.crossing?.()
    this.crossing = undefined
    for (const avatar of this.sitters()) this.world!.carryAvatar(avatar, name)
    this.removeOrphans()
    this.rezRegion = name
    const root = this.prims[0]!, from = root.params.position
    root.keyframedMotion?.moveBy({ x: position.x - from.x, y: position.y - from.y, z: position.z - from.z })
    root.params.position = { ...position }
    const now = this.clock.now
    const resumeAt = Math.max(now, this.pausedUntil) + CROSSING_PAUSE_MS
    this.pausedUntil = resumeAt
    for (const script of this.allScripts()) {
      script.releaseUrls()
      const view = script.clockView
      // A crossing ends an llMinEventDelay hold, and an event it held runs ahead of changed.
      if (script.running && !script.busy && view.delayedUntilMs > now && view.timerIntervalMs > 0 && view.timerNextFireMs <= now) {
        this.clock.schedule(script, now, 'timer', {})
        view.timerFired(now)
      }
      view.delayedUntilMs = Math.min(view.delayedUntilMs, now)
      if (script.running) this.clock.schedule(script, now, 'changed', { changes: CHANGED_REGION })
      script.pauseFor(CROSSING_PAUSE_MS)
      delaySensors(script, CROSSING_PAUSE_MS)
      view.busyUntilMs = Math.max(view.busyUntilMs, resumeAt)
    }
    // In-world: a sitter's attachments lost their URLs and got changed(CHANGED_REGION) after the seat's.
    const sitters = new Set(this.sitters().map(avatar => avatar.key.toLowerCase()))
    for (const worn of this.world?.linksets ?? []) {
      if (worn.dead || !worn.attachment || !sitters.has(worn.attachment.avatar.toLowerCase())) continue
      for (const script of worn.allScripts()) {
        script.releaseUrls()
        if (script.running) this.clock.schedule(script, resumeAt, 'changed', { changes: CHANGED_REGION })
      }
    }
  }

  /**
   * @internal The root was placed. More than 1 m past its region's edge, the object crosses 50 ms
   * after it first went past into the world's region there, or goes off-world and leaves the world
   * when it has none. Placed back within 1 m of the region before then, it stays.
   */
  rootPlaced(): void {
    const world = this.world
    if (!world || this.attachment || this.dead) return
    if (!pastEdge(this.prims[0]!.params.position)) {
      this.crossing?.()
      this.crossing = undefined
      return
    }
    this.crossing ??= this.clock.scheduleTask(this, this.clock.now + CROSSING_DELAY_MS, () => {
      this.crossing = undefined
      const local = this.prims[0]?.params.position
      // Keyframed motion moves the root without placing it.
      if (!local || this.attachment || !this.peers.includes(this) || !pastEdge(local)) return
      const corner = world.corner(this.region)
      const global = { x: corner.x + local.x, y: corner.y + local.y, z: local.z }
      const region = world.regionAt(global.x, global.y)
      if (region) this.crossInto(region.name, { x: global.x - region.corner.x, y: global.y - region.corner.y, z: global.z })
      else this.remove()
    })
  }

  private fill(copy: Linkset, copyScript: (script: Script, prim: Prim) => Script): void {
    copy.lastAttachmentPoint = this.lastAttachmentPoint
    for (const source of this.prims) {
      const prim = copy.addPrim(new Prim({ name: source.name }))
      for (const [name, value] of Object.entries(source)) {
        if (['key', 'linkset', 'linkNumber', 'createdAt', 'rezzedAt', 'scripts', 'inventory', 'keyframedMotion', 'scriptedCameras'].includes(name)) continue
        Object.assign(prim, { [name]: structuredClone(value) })
      }
      prim.createdAt = source.createdAt + (this.clock.startUnixTime - copy.clock.startUnixTime) * 1000
      // A prim keeps its maker when another avatar gets the copy; an object in a prim's contents has no owner yet.
      if (this.owner !== NULL_KEY && copy.owner !== this.owner) prim.madeBy ??= source.creator
      // Copy KFM state only (never live clock subscriptions), retaining frames for scripted derez.
      prim.keyframedMotion = source.keyframedMotion?.copyTo(prim, copy.clock) ?? null
      for (const item of source.inventory) {
        if (item.script) {
          const script = copyScript(item.script, prim)
          Object.assign(prim.inventory.at(-1)!, { ...item, permMask: { ...item.permMask }, script })
        } else prim.placeInventory({ ...item, permMask: { ...item.permMask } })
      }
    }
    for (const [key, value] of this.linksetData) copy.linksetData.set(key, { ...value })
    copyPhysicalMotion(this, copy)
  }

  private ownerCanCopy() {
    return this.prims.every(prim => prim.permMask.owner & PERM_COPY && prim.inventory.every(item => item.permMask.owner & PERM_COPY))
  }

  /**
   * @internal The object that rezzed this die-on-no-rezzer object has gone. It is deleted, or
   * returned to its owner's inventory when it is no-copy.
   */
  orphaned() {
    if (this.rez?.copyable !== false && this.ownerCanCopy()) return this.remove()
    const saved = this.copy()
    this.remove(false)
    this.world?.recordReturned(saved)
  }

  /** Remove the object and cancel all its scripts, including sleeping handlers. */
  remove(deleted = true): void {
    if (this.dead) return
    forgetDetaching(this)
    for (const avatar of this.world?.avatars ?? []) {
      if (avatar.sittingOn?.linkset === this) this.world!.dropFromRemovedSeat(avatar)
    }
    this.dead = true
    stopAnimationsFrom(this)
    for (const script of this.allScripts()) {
      script.markDead()
      this.clock.purgeTarget(script)
    }
    this.leavePeers()
    this.world?.sensorProperties.delete(this)
    if (deleted) this.world?.recordRemoved(this)
    this.removeOrphans()
  }

  private leavePeers(): void {
    for (const item of this.prims.flatMap((prim) => prim.inventory)) rememberNotecardAsset(this.peers, item)
    const index = this.peers.indexOf(this)
    if (index >= 0) this.peers.splice(index, 1)
  }

  /**
   * @internal A worn object's wearer is leaving its region: what it rezzed there that dies on no
   * rezzer goes, except `carrier`, the seat taking the wearer along.
   */
  leftRegion(carrier?: Linkset) {
    this.removeOrphans(this.region, carrier)
  }

  /**
   * Delete the objects this one rezzed with STATUS_DIE_ON_NO_REZZER set in the region it is leaving,
   * as it goes or crosses into another region. Those in other regions stay.
   */
  private removeOrphans(region = this.region, carrier?: Linkset) {
    const orphans = this.peers.filter(l => l !== carrier && l.rez?.rezzer.linkset === this && l.region === region && (l.prims[0]!.statusFlags & STATUS_DIE_ON_NO_REZZER))
    for (const orphan of orphans) orphan.orphaned()
  }

  /** Temporary status belongs to the whole object; repeated TRUE keeps its deadline. */
  setTemporary(temporary: boolean): void {
    for (const prim of this.prims) prim.params.tempOnRez = temporary
    if (temporary) this.expiresAt ??= this.clock.now + 60000
    else this.expiresAt = undefined
  }

  /** Avatars seated on this object, in seating order. They are the links after the prims. */
  sitters(): WorldAvatar[] {
    return (this.world?.avatars ?? [])
      .filter((a) => a.sittingOn !== null && this.prims.includes(a.sittingOn))
      .sort((a, b) => a.sittingOrder - b.sittingOrder)
  }

  /** The prim or seated avatar at link number `link`. */
  linkAt(link: number): Prim | WorldAvatar | undefined {
    return this.prims.find((p) => p.linkNumber === link) ?? this.sitterAt(link)
  }

  /** The seated avatar at link number `link`. */
  sitterAt(link: number): WorldAvatar | undefined {
    return link > this.prims.length ? this.sitters()[link - this.prims.length - 1] : undefined
  }

  /** Renumber the prims. Runs when prims are linked or unlinked and when an avatar sits or stands. */
  recomputeLinkNumbers(): void {
    if (this.prims.length === 1 && this.sitters().length === 0) {
      // A lone prim is link 0 until an avatar sits on it.
      this.prims[0]!.linkNumber = 0
      return
    }
    for (let i = 0; i < this.prims.length; i++) {
      this.prims[i]!.linkNumber = i + 1
    }
  }

  /**
   * llCreateLink: link `other`'s prims in from link 2, behind this linkset's
   * root, each staying where it is. The root's linkset data stays and keys
   * only `other` holds move over; `other`'s prims take the root's next-owner
   * mask, and `other` is left empty and leaves its world.
   * Every script in the result gets changed(CHANGED_LINK).
   */
  absorb(other: Linkset): void {
    if (other !== this) {
      // Linking a moving child stops KFM while keeping frames for playback after unlink.
      other.prims[0]?.keyframedMotion?.command(KFM_CMD_STOP)
      // Linking a child into a playing KFM root queues moving_start ahead of CHANGED_LINK.
      if (this.prims[0]?.keyframedMotion?.playing) {
        for (const script of other.allScripts()) queueMoving(this.clock, script, 'moving_start', this.clock.now)
      }
      for (const prim of other.prims) prim.permMask = { ...prim.permMask, next: this.prims[0]!.permMask.next }
      this.place([this.prims[0]!, ...other.prims, ...this.prims.slice(1)])
      mergeLinksetData(this.linksetData, other.linksetData)
      other.prims.length = 0
      other.linksetData.clear()
      other.peers.splice(other.peers.indexOf(other), 1)
    }
    this.raiseLinkChanged(this.prims)
  }

  /**
   * llBreakLink: take `prim` out into a linkset of its own. The root prim
   * keeps the linkset data; when `prim` is the root, the rest stay linked
   * under the next prim with no data. Every prim of both parts gets
   * changed(CHANGED_LINK), and avatars seated on the object stand. A lone
   * prim only loses its sitters. `caller` is the script that broke the link.
   */
  breakOff(prim: Prim, caller?: Script): void {
    this.standSitters(caller)
    if (this.prims.length < 2) return
    cutRootClicks(this.prims[0]!)
    const rest = this.prims.filter((p) => p !== prim)
    const all = [...this.prims]
    if (prim === this.prims[0]) {
      this.splitOff(rest)
      this.place([prim])
    } else {
      this.splitOff([prim])
      this.place(rest)
    }
    this.raiseLinkChanged(all)
  }

  /**
   * llBreakAllLinks: break every prim apart; each gets changed(CHANGED_LINK).
   * `caller` is the script that broke the links.
   */
  breakAll(caller?: Script): void {
    this.standSitters(caller)
    if (this.prims.length < 2) return
    cutRootClicks(this.prims[0]!)
    const all = [...this.prims]
    for (const p of all.slice(1)) this.splitOff([p])
    this.place([all[0]!])
    this.raiseLinkChanged(all)
  }

  /** Unlinking a prim stands everyone seated on the object. */
  private standSitters(caller?: Script): void {
    // Stand's changed(CHANGED_LINK) arrives one frame late in LSL and after a frame-spanning handler in SLua.
    const late = caller && (caller.language !== 'slua' || caller.handlerWentOn)
    for (const avatar of this.sitters()) {
      if (late) this.world!.unsitFrom(avatar)
      else this.world!.standAvatar(avatar)
    }
  }

  /** Move `prims` into a new linkset in this one's world and region, with no linkset data. */
  private splitOff(prims: Prim[]): void {
    new Linkset({
      owner: this.owner,
      startParameter: this.startParameter,
      startString: this.startString,
      ...(this.world && { world: this.world }),
      ...(this.region !== undefined && { region: this.region }),
    }, this).place(prims)
  }

  /**
   * Make `prims` this linkset's prims, the first as root, keeping each prim
   * at its region position and rotation.
   */
  private place(prims: Prim[]): void {
    const first = prims[0]!
    // A newly split root preserves physics/phantom and resets other status flags; it also keeps volumeDetect.
    const status = first.linkset?.prims[0] === first ? undefined
      : first.statusFlags & (STATUS_PHYSICS | STATUS_PHANTOM) | STATUS_ROTATE_X | STATUS_ROTATE_Y | STATUS_ROTATE_Z
    const volumeDetect = first.volumeDetect
    const placed = prims.map((p) => ({ p, pos: p.framePosition(), rot: p.frameRotation() }))
    // A sitter stays where it is in the region when its object gets another root.
    const seated = (this.world?.avatars ?? [])
      .filter((a) => a.sittingOn !== null && prims.includes(a.sittingOn))
      // From the local rotation last set, which the region may not show yet.
      .map((a) => ({ a, pos: a.position, rot: mulRotation(a.sitPlacement!.rotation, a.sittingOn!.linkset!.prims[0]!.regionRotation()) }))
    this.prims.splice(0, this.prims.length, ...prims)
    const root = placed[0]!
    const inverse = conjugate(root.rot)
    const toLocal = (pos: Vector, rot: Rotation) => ({
      position: rotateVector({ x: pos.x - root.pos.x, y: pos.y - root.pos.y, z: pos.z - root.pos.z }, inverse),
      rotation: mulRotation(rot, inverse),
    })
    for (const { p, pos, rot } of placed) {
      p.linkset = this
      Object.assign(p.params, p === root.p ? { position: pos, rotation: rot } : toLocal(pos, rot))
    }
    for (const { a, pos, rot } of seated) a.sitPlacement = toLocal(pos, rot)
    if (status !== undefined) {
      first.statusFlags = status
      first.volumeDetect = volumeDetect
    }
    this.recomputeLinkNumbers()
    this.recountScripts()
  }

  /** Queue changed(CHANGED_LINK) on every running script in `prims` a frame later (coalescing past two). */
  private raiseLinkChanged(prims: ReadonlyArray<Prim>): void {
    const pending = this.clock
      .pendingEvents()
      .filter((e) => e.event === 'changed' && e.payload['changes'] === CHANGED_LINK)
    for (const p of prims) {
      for (const s of p.scripts) {
        if (!s.running) continue
        const waiting = pending.filter((e) => e.target === s)
        if (waiting.length >= 2 || waiting.some((e) => cameUp(e) >= s.resumedAt)) continue
        this.clock.scheduleNextFrame(s, 'changed', { changes: CHANGED_LINK })
      }
    }
  }

  /** Flat list of every script in every prim, in prim/inventory order. */
  allScripts(): Script[] {
    return this.prims.flatMap((p) => p.scripts)
  }

  /** Locate the prim containing `script`, or undefined. */
  primOf(script: Script): Prim | undefined {
    return this.prims.find((p) => p.scripts.includes(script))
  }

  /** The first link that is not `from`: link 2 seen from the root, the root seen from any other link. */
  firstOtherLink(from: Link): Link | undefined {
    return from === this.prims[0] ? this.linkAt(2) : this.prims[0]
  }

  /**
   * The link `link` names, seen from `from`, in a call that takes one link.
   * LINK_THIS is `from` and every other negative number is the first other
   * link. Link 0 is the root seen from another link, and a lone prim nobody
   * sits on; seen from the root of a linkset, or of a lone prim someone sits
   * on, it names nothing.
   */
  oneLink(from: Link, link: number): Link | undefined {
    if (link === LINK_THIS) return from
    if (link < 0) return this.firstOtherLink(from)
    if (link > 0) return this.linkAt(link)
    const root = this.prims[0]
    return from !== root || root?.linkNumber === 0 ? root : undefined
  }

  /** The prim `link` names in a call that takes one link; undefined for an avatar link or no link. */
  onePrim(from: Link, link: number): Prim | undefined {
    const one = this.oneLink(from, link)
    return isPrim(one) ? one : undefined
  }

  /**
   * The links `link` names, seen from the prim `from`, in a call that takes
   * LINK_SET, LINK_ALL_OTHERS and LINK_ALL_CHILDREN as groups. The groups hold
   * prims only. Any other number names one link, as in `oneLink`: a number
   * below LINK_THIS is the first other link, and that or a positive number can
   * name a seated avatar.
   */
  linksFrom(from: Prim, link: number): { prims: Prim[]; sitter: WorldAvatar | undefined } {
    const group = link === LINK_THIS ? [from]
      : link === LINK_SET ? [...this.prims]
      : link === LINK_ALL_OTHERS ? this.prims.filter((p) => p !== from)
      : link === LINK_ALL_CHILDREN ? this.prims.slice(1)
      : undefined
    if (group) return { prims: group, sitter: undefined }
    const one = this.oneLink(from, link)
    return isPrim(one) ? { prims: [one], sitter: undefined } : { prims: [], sitter: one }
  }

  /**
   * Set the velocity llGetVel reads, as a push, a fall or the object coming to rest would.
   * A physical object at rest raises moving_start when it gets a velocity, and moving_end a
   * moment after its velocity becomes zero.
   */
  setVelocity(velocity: Vector): void {
    setVelocity(this, velocity)
  }

  /** Play the collision sounds of this object landing on `struck` at `speed` m/s. Collision events are fired separately. */
  collide(struck: Linkset, speed: number) {
    playCollisionSounds(this, struck, speed)
  }

  /** Play the sound of this object landing on the ground at `speed` m/s. Land collision events are fired separately. */
  collideWithLand(speed: number) {
    playLandSound(this, speed)
  }

  /**
   * Prims and seated avatars a link call reaches (group flags LINK_SET, LINK_ALL_OTHERS,
   * and LINK_ALL_CHILDREN include every sitter; avatar link numbers select that sitter).
   */
  linksWithSitters(from: Prim, link: number) {
    const { prims, sitter } = this.linksFrom(from, link)
    if (link === LINK_SET || link === LINK_ALL_OTHERS || link === LINK_ALL_CHILDREN) return [...prims, ...this.sitters()]
    return sitter ? [sitter] : prims
  }

  /** Resolve LINK_* / specific link number to the set of target prims. */
  resolveTargets(senderLink: number, target: number): Prim[] {
    const sender = this.prims.find((p) => p.linkNumber === senderLink)
    // A sender that is not a prim of this object leaves nothing out of LINK_ALL_OTHERS.
    if (!sender && target === LINK_ALL_OTHERS) return [...this.prims]
    const from = sender ?? this.prims[0]
    return from ? this.linksFrom(from, target).prims : []
  }

  /**
   * Schedule `linkset_data` events on every script in the linkset that
   * handles them now. The caller is expected to have already mutated the
   * shared LSD store before broadcasting.
   */
  broadcastLinksetData(action: number, name: string, value: string): void {
    const at = this.clock.now
    for (const s of this.allScripts()) {
      if (s.handles('linkset_data')) this.clock.schedule(s, at, 'linkset_data', { action, name, value })
    }
  }

  /**
   * Send a `link_message` according to LSL fan-out semantics.
   * `senderLink` is the calling prim's link number; the event payload's
   * `sender_num` is set to that value. Scripts that are not running, or that
   * have no `link_message` handler when it is sent, never get the message. The capture array on the linkset records every
   * invocation for cross-script test assertions.
   */
  deliverLinkMessage(
    senderLink: number,
    target: number,
    num: number,
    str: string,
    id: string,
  ): void {
    this.linkedMessages.push({ target, num, str, id, time: this.clock.now })
    const targets = this.resolveTargets(senderLink, target)
    const at = this.clock.now
    for (const p of targets) {
      for (const s of p.scripts) {
        if (s.running && s.hasStarted && s.handles('link_message')) this.clock.schedule(s, at, 'link_message', { sender_num: senderLink, num, str, id })
      }
    }
  }

  /**
   * Deliver chat to every script in the linkset whose listens match. Useful
   * for region/world-level chat simulation. `Script.deliverChat` remains
   * available for the single-script case (delivers only to that script).
   */
  deliverChat(opts: { channel: number; name: string; key: string; message: string }): void {
    this.settle(this.allScripts().filter((s) => s.matchChatListens(opts) && s.handles('listen')))
  }

  /**
   * Queue chat a script in prim `from` sent on the listens of every prim it
   * reaches, in this linkset and the rest of its world. Whisper, say and
   * shout reach prims within 10, 20 and 100 m in any region; llRegionSay
   * reaches the sender's region. llRegionSayTo reaches the prim keyed `to`,
   * or the target avatar's attachments on nonzero channels, in that region.
   * A prim never hears its own chat.
   */
  routeChat(from: Prim, type: ChatType, channel: number, message: string, to?: string): void {
    deliverObjectReceivedChat(this, from, type, channel, message, to)
    const origin = this.globalPosition(from)
    const range = CHAT_RANGE[type] ?? 0
    const reaches = (linkset: Linkset, p: Prim): boolean => {
      if (p === from) return false
      if (type === 'regionSay') return linkset.region === this.region
      if (type === 'regionSayTo') return linkset.region === this.region && to !== NULL_KEY &&
        (p.key === to || channel !== 0 && linkset.attachment !== null &&
          linkset.attachment.avatar.toLowerCase() === to?.toLowerCase())
      return distanceSquared(origin, linkset.globalPosition(p)) <= range * range
    }
    this.broadcast(reaches, { channel, name: from.name, key: from.key, message })
  }

  /** Queue a say by `avatar` on the listens of every prim within 20 m of it and of what it wears. */
  routeAvatarSay(avatar: WorldAvatar, channel: number, message: string): void {
    this.routeViewerReply(avatar, channel, message, 'say')
  }

  /**
   * Queue an avatar's dialog answer on the listens of every prim within
   * 20 m of `from`, the prim that showed the dialog, including `from`
   * itself. Returns the scripts that matched.
   */
  routeAvatarChat(from: Prim, chat: { channel: number; name: string; key: string; message: string }): Script[] {
    const origin = this.globalPosition(from)
    const range = CHAT_RANGE.say!
    return this.broadcast((linkset, p) => distanceSquared(origin, linkset.globalPosition(p)) <= range * range, chat)
  }

  /**
   * Queue avatar chat on the listens it reaches and return the matched
   * scripts; never drain inside a builtin. Channel 0 and positive channels
   * reach `volume` range; a negative channel reaches 20 m whatever the
   * volume. Both cross region borders.
   */
  routeViewerReply(avatar: WorldAvatar, channel: number, message: string, volume: 'whisper' | 'say' | 'shout' = 'shout'): Script[] {
    const corner = this.world!.corner(avatar.region)
    const origin = { x: corner.x + avatar.position.x, y: corner.y + avatar.position.y, z: avatar.position.z }
    const range = CHAT_RANGE[channel < 0 ? 'say' : volume]!
    // Attachment positions are fixture values, but a worn object always hears its wearer.
    return this.broadcast((linkset, prim) => linkset.attachment?.avatar.toLowerCase() === avatar.key.toLowerCase() ||
      distanceSquared(origin, linkset.globalPosition(prim)) <= range ** 2,
      { channel, name: avatar.name, key: avatar.key, message })
  }

  private broadcast(
    reaches: (linkset: Linkset, p: Prim) => boolean,
    chat: { channel: number; name: string; key: string; message: string },
  ): Script[] {
    const matched: Script[] = []
    for (const linkset of this.peers) {
      for (const p of linkset.prims) {
        if (!reaches(linkset, p)) continue
        for (const s of p.scripts) if (s.matchChatListens(chat)) matched.push(s)
      }
    }
    return matched
  }

  /**
   * Click link `link` as an avatar. Each script in that prim gets
   * `touch_start`, `touch` and `touch_end`, if it handles them. The click
   * also reaches the root's scripts when the prim set PASS_ALWAYS, or when
   * no running script in it that has started handles any touch event and it
   * did not set PASS_NEVER. The release goes where a click on that prim
   * would go at that moment, by its pass setting and links then: a script
   * it reaches that did not get the click gets `touch_end` alone, and a
   * clicked script it no longer reaches keeps getting `touch` as if stopped
   * through the release. llDetectedLinkNumber is `link` until the release,
   * whose `touch_end` reads the prim's link number then, and
   * llDetectedTouchFace is `face`. Breaking a link during the hold ends the
   * root's clicks at once; see cutRootClicks.
   *
   * A click with no `hold` raises all three events at once. A held click
   * raises `touch_start`, then `touch` every TOUCH_REPEAT_MS, starting half
   * a beat after the click, to each receiver that is running, and
   * `touch_end` at the release. A receiver that is stopped at the release
   * gets no `touch_end`: once it runs again it keeps getting `touch` for
   * that avatar until the avatar's next click, which raises no
   * `touch_start` there and whose release ends it. An event llMinEventDelay
   * holds back stays queued past the call; advance time to run it.
   */
  touch(link: number, opts: TouchOptions = {}): void {
    const { hold, ...click } = opts
    const by = (opts.avatar?.key ?? this.owner).toLowerCase()
    if (this.pressed.has(by)) throw new Error(`touch: ${by} is holding a click from press`)
    const pressed = this.pressClick(link, click, Math.min(TOUCH_REPEAT_MS / 2, hold ?? 0))
    if (hold) {
      armTouches(this.clock)
      this.advanceTime(hold)
    }
    this.settle(this.releaseClick(pressed))
  }

  /**
   * Press an avatar's click on link `link` and keep it held until `release`, so a test can
   * overlap several avatars' clicks in any order. It reaches the same scripts and raises the
   * same events as `touch`, whose `hold` it leaves out; advance time to run them.
   */
  press(link: number, opts: Omit<TouchOptions, 'hold'> = {}): void {
    const by = (opts.avatar?.key ?? this.owner).toLowerCase()
    if (this.pressed.has(by)) throw new Error(`press: ${by} is already holding a click`)
    this.pressed.set(by, this.pressClick(link, opts, TOUCH_REPEAT_MS / 2))
    armTouches(this.clock)
    this.drainQueue()
  }

  /** Release the click `avatar` (by default the owner) holds from `press`; advance time to run its events. */
  release(avatar: { readonly key: string } = { key: this.owner }): void {
    const by = avatar.key.toLowerCase()
    const pressed = this.pressed.get(by)
    if (!pressed) throw new Error(`release: ${by} is not holding a click`)
    this.pressed.delete(by)
    this.releaseClick(pressed)
    this.drainQueue()
  }

  private readonly pressed = new Map<string, PressedClick>()

  private pressClick(link: number, opts: Omit<TouchOptions, 'hold'>, firstTouchMs: number): PressedClick {
    const prim =
      this.prims.length === 1 && (link === 0 || link === LINK_ROOT)
        ? this.prims[0]
        : this.prims.find((p) => p.linkNumber === link)
    if (!prim) throw new Error(`touch: no prim with link number ${link}`)
    const root = this.prims[0]!
    for (const s of new Set([...prim.scripts, ...root.scripts])) if (s.running && !s.waitsToStart && !s.rezHeld) s.start()
    const avatar = opts.avatar ?? { key: this.owner, name: '' }
    const by = avatar.key.toLowerCase()
    const detected: DetectedEntry[] = [
      {
        ...avatar,
        linkNumber: prim.linkNumber,
        touchFace: opts.face ?? 0,
        ...(opts.st && { touchST: opts.st }),
        ...(opts.uv && { touchUV: opts.uv }),
        ...(opts.pos && { touchPos: opts.pos }),
        ...(opts.normal && { touchNormal: opts.normal }),
        ...(opts.binormal && { touchBinormal: opts.binormal }),
      },
    ]
    const receivers = touchRoute(prim)
    const clicks = new Map<Script, HeldTouch>()
    const firstAt = this.clock.now + firstTouchMs
    for (const s of receivers.filter(live)) {
      // LSL suppresses a first click while another avatar holds one (except inside touch_end sleep); SLua still fires it.
      const held = [...s.heldClicks].some(([k, c]) => k !== by && !c.released && !c.cut)
      const seen = held ? overlapping.get(s) : undefined
      const started = s.handlerStartedAt
      const others = [...s.heldClicks.keys()].filter((k) => k !== by && pressedInSpin(s, k))
      const joinsSpin = s.language === 'slua' && !s.busy && pressedInSpin(s, by) && others.every((k) => s.heldClicks.get(k)!.pressedBusy === undefined && pressedAgain(s, k) && pressedLater(s, k, by))
      const first = held && !seen?.has(by) && !joinsSpin
      const crowded = s.language !== 'slua' && s.handlerEvent !== 'touch_end' && first
      if (seen) seen.add(by)
      else overlapping.set(s, new Set([by]))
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
      const dueAt = beat === undefined ? firstAt : beat > this.clock.now + 1e-6 ? beat : beat + repeatMs(s)
      const presses = s.busy ? busyPresses : idlePresses
      if (!presses.has(s)) presses.set(s, new Map())
      presses.get(s)!.set(by, this.clock.now)
      const afterSpin = held && !s.busy && started !== undefined && s.spunSince(started)
      const click: HeldTouch = { detected, repeating: true, touched: false, released: false, dueAt, pressedAt: this.clock.now, ...(s.busy && { pressedBusy: this.clock.now }), ...(afterSpin && { afterSpin }), ...(s.handlerEvent !== undefined && { pressedInHandler: true }), ...(again && { again: started! }) }
      s.heldClicks.set(by, click)
      recentClicks.set(s, [...keptClicks(s), click])
      clicks.set(s, click)
      repeater(this.clock).scripts.add(s)
    }
    return { prim, by, detected, receivers, clicks, at: this.clock.now }
  }

  /** Release a pressed click and return the scripts it reached. */
  private releaseClick({ prim, by, detected, receivers, clicks, at }: PressedClick): Script[] {
    const held = this.clock.now > at
    // Releases follow the current pass routing and link number; newly reached scripts get only touch_end.
    const now = (d: ReadonlyArray<DetectedEntry>) =>
      held || d.some((e) => e.linkNumber !== prim.linkNumber) ? d.map((e) => ({ ...e, linkNumber: prim.linkNumber })) : d
    const released = touchRoute(prim)
    const late = released.filter((s) => !clicks.has(s) || clicks.get(s)!.cut)
    for (const s of late) {
      s.heldClicks.delete(by)
      scheduleTouch(s, 'touch_end', now(detected))
    }
    for (const [s, click] of clicks) {
      if (click.cut || click.released) continue
      if (!live(s) || !released.includes(s)) {
        click.released = true
        click.releasedAt = this.clock.now
        continue
      }
      if (s.heldClicks.get(by) === click) s.heldClicks.delete(by)
      click.releasedAt = this.clock.now
      // Every click emits at least one `touch` unless touch_start changed state or `touch` was already running.
      // A busy handler holds the new click back, as it does the touch_start that began it.
      const again = inNewClick(s, click) ? { again: true as const, ...(s.busy && { held: true }) } : undefined
      // A click let go in a touch_start sleep while another avatar's touch waits raises none, as held ones don't.
      const joins = s.handlerEvent === 'touch_start' && !again && !s.spunSince(s.handlerStartedAt!) && waitingTouches(s, 'touch', by).other !== undefined
      const noTouch = joins || !!again && !newClickTouches(s)
      if (!click.touched && click.repeating && s.handlerEvent !== 'touch' && !noTouch) scheduleTouch(s, 'touch', click.detected, again)
      const ends = now(click.detected)
      if (click.pressedInHandler) {
        if (!endsOfClicksInHandler.has(s)) endsOfClicksInHandler.set(s, new WeakSet())
        for (const d of ends) endsOfClicksInHandler.get(s)!.add(d)
      }
      scheduleTouch(s, 'touch_end', ends, again)
    }
    armTouches(this.clock)
    return [...receivers, ...late]
  }

  private globalPosition(prim: Prim): Vector {
    const p = prim.regionPosition()
    if (!this.world) return p
    const corner = this.world.corner(this.region)
    return { x: corner.x + p.x, y: corner.y + p.y, z: p.z }
  }

  /**
   * Advance the shared clock by `ms` and drain every event that becomes
   * due across the linkset, or its whole world, dispatching each to its
   * target script. The clock steps to each
   * event's due time before its handler runs, so handlers see the time the
   * event fired rather than the end of the window. The clock ends exactly
   * `ms` later; a handler sleeping past that stays asleep until a later advance.
   */
  advanceTime(ms: number): void {
    if (ms < 0) throw new Error('cannot advance time backwards')
    const until = this.clock.now + ms
    this.drainQueue(until)
    if (this.clock.now < until) this.clock.now = until
  }

  /**
   * Start `scripts` (by default every script in the object) together, as one frame of a rezzed
   * object does, and finish their state_entry handlers. Each one gets the link messages the
   * others send from state_entry, after its own state_entry. Scripts already started are left
   * alone; a stopped one runs state_entry when it is set running. A script started later, by a
   * later call or by `start()`, misses messages sent before it starts.
   */
  startAll(scripts: Iterable<Script> = this.allScripts()): void {
    const batch = [...scripts]
    if (batch.some(s => s.linkset !== this)) throw new Error('startAll: a script is not in this object')
    const starting = batch.filter(s => !s.hasStarted)
    for (const s of starting) s.queueStart()
    this.settle(starting)
  }

  /**
   * Finish the handlers already active or queued on `scripts`, including
   * their reset/state-change chains, moving the clock on to each wake and to
   * the frame each queued event runs in. Future recurring events do not extend
   * this call indefinitely, and it stops at an event llMinEventDelay holds
   * back; tests run those with advanceTime.
   */
  settle(scripts: ReadonlyArray<Script>): void {
    const pending = this.clock.pendingEvents()
    // An event a handler raised waits for a later frame: the call doesn't wait for it.
    // A script a rez hold keeps from starting runs nothing until the release.
    const goals = scripts.filter(script => !script.rezHeld).map(script => ({
      script,
      completed: script.clockView.completedHandlers + Number(script.wakeAt !== undefined) +
        pending.filter(e => e.target === script && e.at <= this.clock.now && script.handles(e.event)).length,
    }))
    this.drainQueue()
    for (;;) {
      let at = Infinity
      const queued = this.clock.nextQueued()
      for (const { script, completed } of goals) {
        // Inventory suspends sleeping detach handlers until the object is worn
        // again. They cannot complete as goals of this settling call.
        // A script whose handler is still on the call stack wakes once that handler returns.
        if (script.running && !script.handling && script.linkset.peers.includes(script.linkset) &&
            script.clockView.completedHandlers < completed) {
          // An idle script runs its next queued event a frame after its last handler ended. One
          // llMinEventDelay holds back waits for a test to advance time.
          const next = queued.get(script)
          const due = script.wakeAt ?? (next?.delayed ? undefined : next?.due)
          if (due !== undefined) at = Math.min(at, due)
        }
      }
      if (at === Infinity) return
      this.drainQueue(at)
    }
  }

  /**
   * Drain due events in chronological order. Each event is delivered to
   * its target script via `script.deliver(event, payload)`. If a handler
   * triggers more events (timers, chained chats, …) they may become due
   * inside this loop and are picked up in the next iteration.
   *
   * Refresh the script roster for each event: a handler may rez or remove
   * an object, changing which scripts can wake on this drain.
   */
  drainQueue(until = this.clock.now): void {
    while (true) {
      flushDamageEvents(this.clock)
      const scripts = this.peers.flatMap((l) => l.allScripts())
      const horizon = Math.max(until, this.clock.now)
      let expiry = Infinity
      for (const linkset of this.peers) {
        if (!linkset.prims[0]?.params.tempOnRez) linkset.expiresAt = undefined
        else {
          linkset.expiresAt ??= this.clock.now + 60000
          expiry = Math.min(expiry, linkset.expiresAt)
        }
      }
      const next = this.clock.takeNextDue(scripts, Math.min(horizon, expiry))
      if (!next) {
        if (expiry > horizon) return
        this.clock.now = Math.max(this.clock.now, expiry)
        // Snapshot: remove() drops the linkset from peers during the loop.
        // oxlint-disable-next-line no-useless-spread
        for (const linkset of [...this.peers]) {
          if (linkset.expiresAt !== undefined && linkset.expiresAt <= this.clock.now) linkset.remove()
        }
        continue
      }
      if (next.at > this.clock.now) this.clock.now = next.at
      const target = next.target
      if (target.dead) continue
      if (next.event === '__wake') {
        // A simulator task may have detached this object after the clock
        // captured its script roster. Inventory must not resume the handler.
        if (target.linkset.peers.includes(target.linkset)) target.wake()
        continue
      }
      // `__reset` (from llResetOtherScript) was requested while the target
      // was running, so it applies even if the target was stopped since; the
      // target just stays stopped afterward.
      // A held running-state change, such as a start after a stop, reaches a stopped script too.
      if (!target.running && next.event !== '__reset' && next.event !== '__running') {
        // Queued before it stopped: keep it for when the script runs again. A paused script
        // must not block other scripts' events, so we stash on the script
        // itself rather than holding a slot in the linkset queue.
        target.parkedEvents.push({ at: next.at, event: next.event, payload: next.payload, ...marksOf(next) })
        continue
      }
      // ResetScriptSignal is caught inside `Script.runHandler`; it never
      // bubbles up to here, so no try/catch is needed.
      target.deliver(next.event, next.payload, next)
      target.linkset.finishTemporaryDetach()
    }
  }
}

function distanceSquared(a: Vector, b: Vector): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2
}
