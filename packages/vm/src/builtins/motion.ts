import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { Prim } from '../prim.js'
import type { LinksetClock, QueuedEvent } from '../clock.js'
import type { LslValue, Rotation, Vector } from '../values/types.js'
import { ZERO_ROTATION, ZERO_VECTOR } from '../values/types.js'
import { conjugate, mulRotation } from '../values/ops.js'
import { ruleElementType } from '../values/list-types.js'
import { KFM_COMMAND, KFM_DATA, KFM_MODE, KFM_ROTATION, KFM_TRANSLATION,
  KFM_FORWARD, KFM_LOOP, KFM_REVERSE, KFM_PING_PONG,
  KFM_CMD_PLAY, KFM_CMD_PAUSE, KFM_CMD_STOP, STATUS_PHYSICS, AGENT_SITTING, AGENT_IN_AIR,
  PRIM_PHYSICS_SHAPE_PRIM } from '../generated/constants.js'
import { addVec, getOrInit, normalizeQuat, subVec } from './helpers.js'
import { llGround } from './ground.js'
import { matrixToRotation } from './math.js'
import type { Script } from '../script.js'
import { edgeChange, type Linkset } from '../linkset.js'
import { FRAME_MS, wornPullCatches, wornPullHeld, wornPullHolds, wornPullLetGo } from '../avatar-motion.js'
import type { World, WorldAvatar } from '../world.js'

interface Frame { translation: Vector; rotation: Rotation; duration: number }
interface Transform { position: Vector; rotation: Rotation }
interface Segment { from: Transform; to: Transform; duration: number }

const approach = (from: Vector, to: Vector, t: number): Vector =>
  ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t })
const rootWatch = (linkset: Linkset, root: Prim) =>
  ({ get dead() { return linkset.dead || linkset.prims[0] !== root } })
const cancelSettle = (state: { settle?: (() => void) | undefined }): void => {
  state.settle?.()
  state.settle = undefined
}
function normalize(r: Rotation): Rotation {
  const n = Math.hypot(r.x, r.y, r.z, r.s)
  return { x: r.x / n, y: r.y / n, z: r.z / n, s: r.s / n }
}

function interpolate(a: Rotation, b: Rotation, t: number): Rotation {
  let dot=a.x*b.x+a.y*b.y+a.z*b.z+a.s*b.s
  if (dot<0) { b={x:-b.x,y:-b.y,z:-b.z,s:-b.s};dot=-dot }
  let u=1-t,v=t
  if (dot<.9995) {
    const angle=Math.acos(Math.min(1,dot)), sine=Math.sin(angle)
    u=Math.sin((1-t)*angle)/sine;v=Math.sin(t*angle)/sine
  }
  return normalize({x:a.x*u+b.x*v,y:a.y*u+b.y*v,z:a.z*u+b.z*v,s:a.s*u+b.s*v})
}

type MovingEvent = 'moving_start' | 'moving_end'

/**
 * Raise `event` in every script of the prim's object, root and children alike.
 * Keyframed motion and llSetRegionPos raise moving_start/end (llSetPos does not),
 * coalescing pending events so two llSetRegionPos calls in one handler emit one pair;
 * `jump` queues immediately without waiting for handler completion.
 */
function raiseMoving(prim: Prim, event: MovingEvent, at: number, jump = false): void {
  const linkset = prim.linkset
  if (!linkset || linkset.dead) return
  for (const script of linkset.allScripts()) {
    if (jump) queueMoving(linkset.clock, script, event, at)
    else raiseFor(linkset.clock, script, event, at)
  }
}

/** The moving event a script was last given, and the change it has not been given yet. */
interface MovingState { given?: MovingEvent | undefined; held?: MovingEvent | undefined }
const movingStates = new WeakMap<Script, MovingState>()
const movingState = (script: Script) => getOrInit(movingStates, script, (): MovingState => ({}))

function hold(script: Script, event: MovingEvent): void {
  const state = movingState(script)
  state.held = event
  const clock = script.linkset.clock
  clock.holdMoving(script, (when) => {
    const change = state.held
    state.held = undefined
    if (change && change !== (state.given ?? 'moving_end')) queueMoving(clock, script, change, when)
  })
}

/** A copy of a script that carries on where it was (not one that starts from the top) knows what it knew. */
export function copyMovingState(from: Script, to: Script): void {
  const { given: event, held: change } = movingState(from)
  if (event) movingState(to).given = event
  if (change) hold(to, change)
}

/** Whether the object moves, in keyframed motion or physically. */
function moving(linkset: Linkset): boolean {
  const wearer = linkset.wearer
  return !!linkset.prims[0]?.keyframedMotion?.playing || !!physicalMotion.get(linkset)?.moving ||
    !!wearer && !!wearerMotion.get(wearer)?.moving
}

/** Clear motion tracking on start/reset (including mid-handler resets or scripts added to a looping box); holds moving_start while moving. */
export function forgetMoving(script: Script): void {
  const state = movingState(script)
  state.given = state.held = undefined
  if (!script.dead && moving(script.linkset)) hold(script, 'moving_start')
}

/**
 * Queue a moving change for wake/handler-end only if the object ends in a different motion state
 * than `script` was last told (a motion that finishes inside a sleep emits neither event).
 */
function raiseFor(clock: LinksetClock, script: Script, event: MovingEvent, at: number): void {
  // A script that has not started is told how its object moves when it starts.
  if (script.dead || !script.hasStarted) return
  if (script.handling || script.wakeAt !== undefined) {
    hold(script, event)
    return
  }
  queueMoving(clock, script, event, at)
}

/** Queue a moving event unless one of its kind waits; moving_start clears a queued moving_end. */
export function queueMoving(clock: LinksetClock, script: Script, event: MovingEvent, at: number): void {
  if (script.dead || !script.hasStarted) return
  // A change queued now replaces one the script was still to be told of.
  const state = movingState(script)
  state.held = undefined
  state.given = event
  if (event === 'moving_start' && script.running) clock.purgeWhere((e) => e.target === script && e.event === 'moving_end')
  if (!clock.hasPending(script, event)) clock.schedule(script, at, event)
}

/** Whether a physical object's scripts were told it moves, and the settle that will end it. */
interface PhysicalMotion { moving: boolean; settle?: (() => void) | undefined; settleMs?: number }
const physicalMotion = new WeakMap<Linkset, PhysicalMotion>()

/**
 * Delay before zeroed physical velocity emits moving_end (SL measured 0.09-0.13 s on a floating box
 * after llSetVelocity(ZERO_VECTOR); floating boxes at >= 0.04 m/s never settle on their own, while
 * 0.001-0.035 m/s stop after 0.8-2.2 s).
 */
export const SETTLE_MS = 133

/**
 * Delay before a resting object emits moving_end on subsequent switches to physical
 * (0.73-0.80 s in SL regardless of size, shape, or rest duration; falls from above are test-driven).
 */
export const PHYSICS_ON_SETTLE_MS = 800

/**
 * Delay before a newly rezzed or duplicated resting object emits moving_end on its first switch
 * to physical (0.86-0.93 s in SL vs 0.75-0.82 s on later switches, even for copies of previously physical objects).
 */
export const FIRST_PHYSICS_SETTLE_MS = 900

/** Objects whose physics has been switched on since they were rezzed or copied. */
const physicalBefore = new WeakSet<Linkset>()
function firstSettleMs(linkset: Linkset, later: number): number {
  if (physicalBefore.has(linkset)) return later
  physicalBefore.add(linkset)
  return FIRST_PHYSICS_SETTLE_MS
}

/** The velocity the object was rezzed or placed with, which llGetVel reads unless a test set one. */
function launchVelocity(linkset: Linkset): Vector {
  return linkset.rez?.velocity ?? linkset.world?.sensorProperties.get(linkset)?.velocity ?? ZERO_VECTOR
}
function velocityOf(linkset: Linkset): Vector {
  return linkset.prims[0]?.physics.velocity ?? launchVelocity(linkset)
}
const still = (v: Vector) => v.x === 0 && v.y === 0 && v.z === 0

function settleLater(linkset: Linkset, state: PhysicalMotion, ms = SETTLE_MS): void {
  if (state.settle || !state.moving) return
  const root = linkset.prims[0]!
  state.settleMs = ms
  state.settle = linkset.clock.scheduleTask(rootWatch(linkset, root), linkset.clock.now + ms, () => {
    state.settle = undefined
    // A copy rezzed with a velocity during the settle is still moving.
    if (!still(velocityOf(linkset))) return
    state.moving = false
    raiseMoving(root, 'moving_end', linkset.clock.now)
  })
}

/**
 * The object's motion state, which a velocity read now also counts as moving: an object made
 * physical some other way, or a copy rezzed with a velocity, moves as its velocity says.
 */
function motionOf(linkset: Linkset): PhysicalMotion {
  const state = physicalMotion.get(linkset) ?? { moving: false }
  state.moving ||= !still(velocityOf(linkset))
  return state
}

/** A copy keeps the original's motion state; a settle under way starts again in the copy. */
export function copyPhysicalMotion(from: Linkset, to: Linkset): void {
  const state = physicalMotion.get(from)
  if (!state) return
  const copied: PhysicalMotion = { moving: state.moving }
  physicalMotion.set(to, copied)
  if (state.settle) settleLater(to, copied, state.settleMs)
}

/** Call after switching physics: enabling physics emits moving_start immediately whether resting or falling. */
export function physicsSwitched(linkset: Linkset, wasPhysical: boolean): void {
  const root = linkset.prims[0]
  if (!root || !!(root.statusFlags & STATUS_PHYSICS) === wasPhysical) return
  const before = motionOf(linkset)
  before.settle?.()
  dropRelease(linkset)
  if (wasPhysical) {
    physicalMotion.delete(linkset)
    // Switching physics off emits moving_end and zeroes llGetVel immediately; leave unset if already zero so rezzing can supply velocity.
    root.physics.velocity = still(launchVelocity(linkset)) ? null : { ...ZERO_VECTOR }
    if (before.moving) raiseMoving(root, 'moving_end', linkset.clock.now)
    return
  }
  const state: PhysicalMotion = { moving: true }
  physicalMotion.set(linkset, state)
  raiseMoving(root, 'moving_start', linkset.clock.now)
  const ms = firstSettleMs(linkset, PHYSICS_ON_SETTLE_MS)
  if (still(velocityOf(linkset))) settleLater(linkset, state, ms)
}

/**
 * Set the velocity llGetVel reads, as a push, a fall or a stop would. A physical object that
 * was at rest raises moving_start, and one whose velocity becomes zero raises moving_end
 * SETTLE_MS later.
 */
export function setVelocity(linkset: Linkset, velocity: Vector): void {
  const root = linkset.prims[0]
  if (!root) return
  if (!(root.statusFlags & STATUS_PHYSICS)) { root.physics.velocity = { ...velocity }; return }
  const state = motionOf(linkset)
  physicalMotion.set(linkset, state)
  root.physics.velocity = { ...velocity }
  if (still(velocity)) { settleLater(linkset, state); return }
  dropRelease(linkset)
  cancelSettle(state)
  if (!state.moving) {
    state.moving = true
    raiseMoving(root, 'moving_start', linkset.clock.now)
  }
}

/**
 * Mark a resting physical object as moving from an impulse (~0.04-0.07 s start, ~0.47-0.51 s land),
 * push (~0.1 s start, ~0.64-1.07 s rest), or move target; ignored on non-physical prims.
 */
export function setMoving(linkset: Linkset, target = false): void {
  const root = linkset.prims[0]
  if (!root || !(root.statusFlags & STATUS_PHYSICS)) return
  // An impulse/push on a selected object is ignored; a move target waits for release.
  const selection = releases.get(linkset)
  if (selection) {
    selection.target ||= target
    return
  }
  const state = motionOf(linkset)
  physicalMotion.set(linkset, state)
  dropRelease(linkset)
  cancelSettle(state)
  if (state.moving) return
  state.moving = true
  raiseMoving(root, 'moving_start', linkset.clock.now)
}

/**
 * Emit rez motion events once `object` is rezzed (after on_rez). Physical objects rezzed by script start moving
 * and settle at FIRST_PHYSICS_SETTLE_MS (~0.88-0.93 s); viewer rezzes emit on_rez only; non-physical script
 * rezzes (not playing KFM) emit moving_start and moving_end together.
 */
export function rezzedMoving(object: Linkset, byScript: boolean): void {
  const root = object.prims[0]
  if (!root) return
  if (!(root.statusFlags & STATUS_PHYSICS)) {
    // Non-physical KFM objects re-rezzed while playing emit on_rez only and keep moving.
    if (!byScript || root.keyframedMotion?.playing) return
    raiseMoving(root, 'moving_start', object.clock.now, true)
    raiseMoving(root, 'moving_end', object.clock.now, true)
    return
  }
  physicalMotion.get(object)?.settle?.()
  physicalBefore.add(object)
  if (!byScript) {
    physicalMotion.set(object, { moving: !still(velocityOf(object)) })
    return
  }
  const state: PhysicalMotion = { moving: true }
  physicalMotion.set(object, state)
  raiseMoving(root, 'moving_start', object.clock.now)
  if (still(velocityOf(object))) settleLater(object, state, FIRST_PHYSICS_SETTLE_MS)
}

/**
 * How long after a Duplicate the viewer's selection stops the copy of a physical object, and how
 * long the copy and the original take to come to rest once the viewer lets go of them.
 */
const DUPLICATE_HELD_MS = 200
const RELEASE_SETTLE_MS = 700

/**
 * The restart due when the viewer lets go of a physical object it selected, whether a move
 * target set during the selection waits for it, and whether the object moved when selected.
 */
interface Selection { cancel: () => void; target: boolean; moving: boolean }
const releases = new WeakMap<Linkset, Selection>()

/** A velocity set or a physics switch during the selection leaves the motion to the test. */
function dropRelease(linkset: Linkset): void {
  releases.get(linkset)?.cancel()
  releases.delete(linkset)
}

/** Whether the viewer holds the physical object selected, which keeps a move target from acting. */
export function heldBySelection(linkset: Linkset): boolean {
  return releases.has(linkset)
}

/** Resume physical motion when the viewer releases a selected object (in-flight move targets continue on release; resting ones stay silent). */
function releaseLater(linkset: Linkset, state: PhysicalMotion, ms: number, moving: boolean): void {
  const root = linkset.prims[0]!
  const selection: Selection = { cancel: () => {}, target: false, moving }
  selection.cancel = linkset.clock.scheduleTask(rootWatch(linkset, root), linkset.clock.now + ms, () => {
    releases.delete(linkset)
    if (!(root.statusFlags & STATUS_PHYSICS) || physicalMotion.get(linkset) !== state) return
    // A move target moves the object on from the release, and its rest is the test's to set.
    const targeted = !!acting(root.targetMotion.move)
    if (targeted && !selection.target && !selection.moving) return
    state.moving = true
    raiseMoving(root, 'moving_start', linkset.clock.now)
    if (!targeted) settleLater(linkset, state, RELEASE_SETTLE_MS)
  })
  releases.set(linkset, selection)
}

/**
 * Pause a resting or settling physical object during viewer selection (edit, Duplicate, or Take Copy):
 * emits `moving_end` immediately if settling, then on release `ms` later an untargeted object gets
 * `moving_start` and `moving_end` after `RELEASE_SETTLE_MS` (measured: original `moving_start`
 * ~0.53-0.69 s after Duplicate copy appears and `moving_end` ~0.64-0.76 s later; edit and Take Copy
 * follow the same sequence, with `moving_end` ~0.51-0.76 s after release; active move targets follow
 * `releaseLater`). Call before any copy is made; returns whether the object was physical and at rest
 * or settling.
 */
export function selectPhysical(linkset: Linkset, ms: number = SELECTION_MS.copy): boolean {
  const root = linkset.prims[0]
  if (!root || !(root.statusFlags & STATUS_PHYSICS) || !still(velocityOf(linkset))) return false
  if (releases.has(linkset)) return true
  const state = motionOf(linkset)
  physicalMotion.set(linkset, state)
  cancelSettle(state)
  const moving = state.moving
  if (moving) {
    state.moving = false
    raiseMoving(root, 'moving_end', linkset.clock.now)
  }
  releaseLater(linkset, state, ms, moving)
  return true
}

/**
 * Handle a Duplicate's copy of a physical object. Records physical copies in `physicalBefore` and
 * returns early when `selected` is false (from `selectPhysical`). When selected, raises `moving_start`
 * immediately, stops the copy with `moving_end` after `DUPLICATE_HELD_MS` while still selected, and
 * schedules release at `SELECTION_MS.copy` via `releaseLater` without inheriting the original's
 * remaining settle (measured: `moving_start` ~0.01-0.08 s, `moving_end` ~0.15-0.35 s, post-release
 * `moving_start` ~0.44-0.79 s, and `moving_end` ~0.57-0.76 s later).
 */
export function duplicatedPhysical(copy: Linkset, selected: boolean): void {
  const root = copy.prims[0]!
  if (root.statusFlags & STATUS_PHYSICS) physicalBefore.add(copy)
  if (!selected) return
  physicalMotion.get(copy)?.settle?.()
  const state: PhysicalMotion = { moving: true }
  physicalMotion.set(copy, state)
  raiseMoving(root, 'moving_start', copy.clock.now)
  state.settle = copy.clock.scheduleTask(rootWatch(copy, root), copy.clock.now + DUPLICATE_HELD_MS, () => {
    state.settle = undefined
    state.moving = false
    raiseMoving(root, 'moving_end', copy.clock.now)
  })
  releaseLater(copy, state, SELECTION_MS.copy, true)
}

/** Duration the viewer holds an object selected (0.31-0.47 s edit/inspect, 0.54-0.86 s Duplicate/Take Copy). */
export const SELECTION_MS = { edit: 400, copy: 700 } as const

/**
 * Pause keyframed motion while selected (emitting moving_end, then moving_start on release even if paused in moving_end
 * unless stopped). Taken/copied items stand still on rez until KFM_CMD_PLAY.
 */
export function selectMotion(linkset: Linkset, ms: number): boolean {
  const motion = linkset.prims[0]?.keyframedMotion
  if (motion && selection(motion, linkset.prims[0]!)) return true
  if (!motion?.playing) return false
  motion.command(KFM_CMD_PAUSE)
  selecting.set(motion, { linkset, stops: motion.stops })
  linkset.clock.scheduleTask({ get dead() { return linkset.dead || linkset.prims[0]?.keyframedMotion !== motion } },
    linkset.clock.now + ms, () => {
      const plays = selecting.get(motion)?.stops === motion.stops
      selecting.delete(motion)
      if (plays) motion.command(KFM_CMD_PLAY)
    })
  return true
}

/** Deliver any due moving_end before Take captures script state (sleeping moving_end handlers pause at Take and finish before on_rez). */
export function endBeforeTake(linkset: Linkset): void {
  const clock = linkset.clock
  for (const script of linkset.allScripts()) {
    if (script.dead || !script.running || script.handling || script.wakeAt !== undefined) continue
    const next = clock.pendingEvents().filter((e) => e.target === script && e.at <= clock.now)
      .reduce<QueuedEvent | undefined>((first, e) => !first || e.at < first.at ? e : first, undefined)
    if (next?.event !== 'moving_end') continue
    clock.purgeWhere((e) => e === next)
    script.deliver(next.event, next.payload)
  }
}

/** Active viewer selections holding KFM paused by stop count; KFM_CMD_PLAY while selected waits for release. */
const selecting = new WeakMap<KeyframedMotion, { linkset: Linkset; stops: number }>()

/** The selection holding `motion`, while its object is still the one the viewer selected. */
function selection(motion: KeyframedMotion, prim: Prim) {
  const held = selecting.get(motion)
  if (!held) return undefined
  if (held.linkset.dead || prim.linkset !== held.linkset || held.linkset.prims[0]?.keyframedMotion !== motion) {
    selecting.delete(motion)
    return undefined
  }
  return held
}

/** Clear queued moving events on a copied/taken KFM object; preserve held moving_end while asleep. */
export function stillCopy(copy: Linkset): void {
  for (const script of copy.allScripts()) {
    copy.clock.purgeWhere((e) => e.target === script && (e.event === 'moving_start' || e.event === 'moving_end'))
    const state = movingState(script)
    if (state.held === undefined) state.given = 'moving_end'
  }
}

/** Object-owned motion. Simulator frame drift is not simulated. */
export class KeyframedMotion {
  playing = true
  /** The vertical speed of the stretch the motion last placed the prim on, in m/s, and when. */
  rising = 0
  /** The horizontal velocity of that stretch, in m/s. */
  across = { x: 0, y: 0 }
  placedAt = -Infinity
  /** How far the motion has moved the prim in all, leaving out moves made to it by other means. */
  carried: Vector = { x: 0, y: 0, z: 0 }
  private placed: Vector | undefined
  /** How many times the motion was stopped. */
  stops = 0
  private completed = false
  private elapsed = 0
  private startedAt: number
  private segments: Segment[] = []
  private duration = 0
  private cancel: (() => void) | undefined
  /** Cancels the wake for the root going past a region edge. */
  private edge: (() => void) | undefined
  /** When a one-way motion that is playing ends. */
  private endsAt = Infinity
  private held: Transform
  /** A restored object's first cycle runs relative to its new rez pose. */
  private restored: { segments: Segment[]; anchor?: Transform } | undefined

  constructor(private readonly prim: Prim, private readonly clock: LinksetClock,
    private readonly frames: readonly Frame[], private readonly mode: number) {
    this.startedAt=clock.now
    this.held=this.transform()
    this.rebuild()
    this.observe()
  }

  private transform(): Transform {
    return {position:{...this.prim.params.position},rotation:normalize(this.prim.params.rotation)}
  }

  private get repeating(): boolean {
    return this.mode===KFM_LOOP || this.mode===KFM_PING_PONG
  }

  private rebuild(): void {
    let current=this.transform()
    this.segments=[]
    this.restored=undefined
    const frames=this.mode===KFM_REVERSE ? [...this.frames].reverse() : this.frames
    for (const frame of frames) {
      const reverse=this.mode===KFM_REVERSE
      const delta=reverse ? {x:-frame.translation.x,y:-frame.translation.y,z:-frame.translation.z} : frame.translation
      const rotation=reverse ? conjugate(frame.rotation) : frame.rotation
      const next={position:addVec(current.position,delta),rotation:normalize(mulRotation(rotation,current.rotation))}
      this.segments.push({from:current,to:next,duration:frame.duration})
      current=next
    }
    if (this.mode===KFM_PING_PONG) {
      this.segments.push(...this.segments.slice().reverse().map(s=>({from:s.to,to:s.from,duration:s.duration})))
    }
    this.duration=this.segments.reduce((n,s)=>n+s.duration,0)
  }

  private observe(): void {
    if (this.cancel) return
    const stop=this.clock.onAdvance(now=>this.update(now))
    // The clock stops where a one-way motion ends, so its moving_end comes then.
    const prim=this.prim
    const repeating=this.repeating
    this.endsAt=repeating ? Infinity : this.startedAt+this.duration-this.elapsed
    const end=repeating ? undefined
      : this.clock.scheduleTask({get dead() { return !!prim.linkset?.dead }},this.endsAt,()=>this.update(this.clock.now))
    this.cancel=()=>{stop();end?.();this.edge?.();this.edge=undefined}
    this.watchEdge()
  }

  /**
   * Wake when the path ahead next takes the root more than 1 m past a region edge, where it crosses,
   * or brings it back within that, where a crossing not yet made is called off.
   */
  private watchEdge(): void {
    this.edge?.();this.edge=undefined
    const linkset=this.prim.linkset
    if (!this.playing || this.restored?.anchor || !linkset || linkset.prims[0]!==this.prim) return
    const now=this.clock.now
    let elapsed=this.elapsed+now-this.startedAt
    if (this.repeating) elapsed%=this.duration
    let start=now-elapsed
    for (const segments of this.repeating ? [this.restored?.segments ?? this.segments,this.segments] : [this.restored?.segments ?? this.segments]) {
      for (const s of segments) {
        const end=start+s.duration,from=Math.max(start,now)
        const t=end>now ? edgeChange(approach(s.from.position,s.to.position,(from-start)/s.duration),s.to.position) : undefined
        if (t!==undefined) {
          const at=Math.max(now,Math.min(end,Math.floor(from+(end-from)*t)+1))
          this.edge=this.clock.scheduleTask(rootWatch(linkset,this.prim),at,()=>{
            this.edge=undefined
            this.update(this.clock.now)
            linkset.rootPlaced()
            this.watchEdge()
          })
          return
        }
        start=end
      }
    }
  }

  /** The object crossed into another region: the rest of the path follows in its coordinates. */
  moveBy(delta: Vector): void {
    const move=(t: Transform): Transform=>({position:addVec(t.position,delta),rotation:t.rotation})
    const all=(segments: Segment[])=>segments.map(s=>({...s,from:move(s.from),to:move(s.to)}))
    this.segments=all(this.segments)
    this.held=move(this.held)
    if (this.placed) this.placed=addVec(this.placed,delta)
    if (this.restored) this.restored.segments=all(this.restored.segments)
    if (this.repeating && this.playing) {
      // In-world: a loop that crossed went on from where its cycle ended, not from its first start.
      const now=this.clock.now,cycle=this.restored?.segments ?? this.segments
      const d=subVec(cycle.at(-1)!.to.position,this.segments[0]!.from.position)
      this.restored={segments:cycle}
      this.segments=this.segments.map(s=>({...s,from:{...s.from,position:addVec(s.from.position,d)},to:{...s.to,position:addVec(s.to.position,d)}}))
      this.elapsed=(this.elapsed+now-this.startedAt)%this.duration
      this.startedAt=now
    }
    if (this.cancel) this.watchEdge()
  }

  private shift(segments: Segment[], held: Transform): Segment[] {
    const current=this.transform(),delta=subVec(current.position,held.position)
    const rotation=mulRotation(conjugate(held.rotation),current.rotation)
    const shifted=(t: Transform): Transform=>({position:addVec(t.position,delta),rotation:normalize(mulRotation(t.rotation,rotation))})
    return segments.map(s=>({...s,from:shifted(s.from),to:shifted(s.to)}))
  }

  /** Snapshot plain playback data and bind a fresh controller to the destination clock. */
  copyTo(prim: Prim, clock: LinksetClock): KeyframedMotion {
    this.update(this.clock.now)
    const saved=structuredClone({frames:this.frames,segments:this.segments,
      current:this.restored?.segments,mode:this.mode,playing:this.playing,
      elapsed:this.playing ? this.elapsed+this.clock.now-this.startedAt : 0,pose:this.transform()})
    const copy=new KeyframedMotion(prim,clock,saved.frames,saved.mode)
    // Active progress survives copy; paused playback restarts full frames on play.
    const first=saved.playing ? saved.current ?? saved.segments : copy.segments
    copy.segments=saved.segments
    copy.elapsed=this.repeating ? saved.elapsed%copy.duration : saved.elapsed
    copy.held=saved.pose
    copy.restored={segments:first}
    if (saved.playing) {
      copy.restored.anchor=saved.pose
      // The end comes when the restored progress runs out.
      copy.cancel?.();copy.cancel=undefined
      copy.observe()
    } else copy.dispose()
    return copy
  }

  private update(now: number): void {
    if (this.prim.linkset?.dead) { this.dispose();return }
    if (!this.playing) return
    if (this.restored?.anchor) {
      this.restored.segments=this.shift(this.restored.segments,this.restored.anchor)
      delete this.restored.anchor
      this.watchEdge()
    }
    let elapsed=this.elapsed+now-this.startedAt
    const repeating=this.repeating
    // Repeating modes return to the original region path after a restored partial cycle.
    if (repeating && elapsed>=this.duration) this.restored=undefined
    if (repeating) elapsed%=this.duration
    const ended=!repeating && (elapsed>=this.duration || now>=this.endsAt)
    if (ended) {
      raiseMoving(this.prim,'moving_end',this.endsAt)
      elapsed=this.duration
      this.elapsed=this.duration
      this.playing=false
      this.completed=true
      this.cancel?.();this.cancel=undefined
    }
    const segments=this.restored?.segments ?? this.segments
    for (let i=0;i<segments.length;i++) {
      const s=segments[i]!
      if (elapsed>s.duration && i<segments.length-1) { elapsed-=s.duration;continue }
      const t=Math.min(1,elapsed/s.duration)
      this.rising=(s.to.position.z-s.from.position.z)/s.duration*1000
      this.across={ x:(s.to.position.x-s.from.position.x)/s.duration*1000,y:(s.to.position.y-s.from.position.y)/s.duration*1000 }
      this.placedAt=now
      // Travel counts from where the prim was first placed, and only once its move has been seen.
      const next=approach(s.from.position,s.to.position,t), was=this.placed ?? { ...this.prim.params.position }
      this.prim.params.position=next
      this.carried={ x:this.carried.x+next.x-was.x,y:this.carried.y+next.y-was.y,z:this.carried.z+next.z-was.z }
      this.placed=next
      this.prim.params.rotation=interpolate(s.from.rotation,s.to.rotation,t)
      // The end can come before the wake for an edge passed in its last moment.
      if (ended && this.prim.linkset?.prims[0]===this.prim) this.prim.linkset.rootPlaced()
      return
    }
  }

  command(command: number): void {
    if (command===KFM_CMD_PAUSE && !this.playing && !this.completed) return
    if (command===KFM_CMD_PAUSE || command===KFM_CMD_STOP) {
      this.update(this.clock.now)
      if (this.playing) {
        this.elapsed+=this.clock.now-this.startedAt
        if (this.repeating) this.elapsed%=this.duration
      }
      if (this.playing) raiseMoving(this.prim,'moving_end',this.clock.now)
      this.playing=false
      this.completed=false
      this.held=this.transform()
      this.cancel?.();this.cancel=undefined
      if (command===KFM_CMD_STOP) { this.elapsed=0;this.stops++;this.rebuild() }
    } else if (command===KFM_CMD_PLAY && selection(this,this.prim)) {
      selection(this,this.prim)!.stops=this.stops
    } else if (command===KFM_CMD_PLAY && !this.playing) {
      if (this.completed) {
        this.completed=false
        this.elapsed=0
        this.held=this.transform()
        this.rebuild()
      }
      if (this.elapsed>=this.duration) return
      // Moving a paused object shifts the remainder of its path by the same transform.
      if (this.restored) {
        this.restored.segments=this.shift(this.restored.segments,this.held)
        delete this.restored.anchor
      } else this.segments=this.shift(this.segments,this.held)
      // Its travel counts on from where it resumes, leaving out any move made while it was paused.
      this.placed={ ...this.prim.params.position }
      this.startedAt=this.clock.now
      this.playing=true
      this.observe()
      raiseMoving(this.prim,'moving_start',this.clock.now)
    }
  }

  dispose(): void { this.cancel?.();this.cancel=undefined;this.playing=false }
}

function vector(v: LslValue | undefined): v is Vector {
  return !!v && typeof v==='object' && !Array.isArray(v) && !('s' in v)
    && 'x' in v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
}
function rotation(v: LslValue | undefined): v is Rotation {
  if (!v || typeof v!=='object' || Array.isArray(v) || !('s' in v)) return false
  const r=v as Rotation
  return [r.x,r.y,r.z,r.s].every(Number.isFinite) && Math.abs(r.x*r.x+r.y*r.y+r.z*r.z+r.s*r.s-1)<=1e-6
}
function integer(list: readonly LslValue[], index: number): boolean {
  return typeof list[index]==='number' && Number.isInteger(list[index]) && ruleElementType(list,index)!=='float'
}

export const llSetKeyframedMotion: BuiltinImpl = (ctx,args) => {
  const frames=args[0] as readonly LslValue[], options=args[1] as readonly LslValue[]
  const root=ctx.linkset.prims[0]!
  if (options.length%2) return
  if (options[0]===KFM_COMMAND) {
    if (frames.length || options.length!==2 || !integer(options,0) || !integer(options,1)) return
    root.keyframedMotion?.command(options[1] as number)
    return
  }
  let mode=KFM_FORWARD,data=KFM_TRANSLATION|KFM_ROTATION
  for (let i=0;i<options.length;i+=2) {
    if (!integer(options,i) || !integer(options,i+1)) return
    const value=options[i+1] as number
    if (options[i]===KFM_MODE && value>=KFM_FORWARD && value<=KFM_REVERSE) mode=value
    else if (options[i]===KFM_DATA && value>=1 && value<=3) data=value
    else return
  }
  if (!frames.length) {
    if (options.length) return
    if (root.keyframedMotion?.playing) raiseMoving(root,'moving_end',ctx.state.clock.now)
    root.keyframedMotion?.dispose();root.keyframedMotion=null
    return
  }
  if (root.statusFlags&STATUS_PHYSICS || !ctx.linkset.prims.some(p=>p.params.physicsShapeType!==PRIM_PHYSICS_SHAPE_PRIM)) return
  const stride=1+Number(!!(data&KFM_TRANSLATION))+Number(!!(data&KFM_ROTATION))
  if (frames.length%stride) return
  const parsed: Frame[]=[]
  for (let i=0;i<frames.length;) {
    let translation: Vector=ZERO_VECTOR,orientation: Rotation=ZERO_ROTATION
    if (data&KFM_TRANSLATION) { const v=frames[i++];if (!vector(v)) return;translation={...v} }
    if (data&KFM_ROTATION) { const r=frames[i++];if (!rotation(r)) return;orientation=normalize(r) }
    const seconds=frames[i++]
    if (typeof seconds!=='number' || !Number.isFinite(seconds) || seconds<1/9 || Math.hypot(translation.x,translation.y,translation.z)/seconds>250) return
    parsed.push({translation,rotation:orientation,duration:seconds*1000})
  }
  const moving=root.keyframedMotion?.playing
  root.keyframedMotion?.dispose()
  root.keyframedMotion=new KeyframedMotion(root,ctx.linkset.clock,parsed,mode)
  if (!moving) raiseMoving(root,'moving_start',ctx.state.clock.now)
}

// Worn objects cannot llSetRegionPos.
export const llSetRegionPos: BuiltinImpl = (ctx,args) => {
  const target=args[0] as Vector,root=ctx.linkset.prims[0]!
  if (ctx.linkset.attachment || !vector(target) || target.x < -10 || target.x>266 || target.y < -10 || target.y>266 || target.z<0 || target.z>4096
    || root.statusFlags&STATUS_PHYSICS || root.keyframedMotion?.playing) return 0
  const from=ctx.prim.regionPosition()
  const ground=Number(llGround(ctx,[subVec(target,from)]))
  const before=root.params.position
  root.params.position={...target,z:Math.max(target.z,ground)}
  const after=root.params.position
  ctx.linkset.rootPlaced()
  if (before.x!==after.x || before.y!==after.y || before.z!==after.z) {
    raiseMoving(root,'moving_start',ctx.state.clock.now,true)
    raiseMoving(root,'moving_end',ctx.state.clock.now,true)
  }
  return Number(root.params.position.z-target.z<.1)
}


interface TargetOwner { prim: string; script: string }
interface MoveRequest { owner: TargetOwner; target: Vector; tau: number; slack?: boolean }
interface LookRequest {
  owner: TargetOwner
  slack?: boolean
  target: { position: Vector } | { rotation: Rotation }
  strength: number
  damping: number
}
export interface TargetMotionState { move: MoveRequest | null; look: LookRequest | null }

// Minimum tau/strength accepted in-world (.044 rejected, .044444 accepted).
const MIN_RESPONSE = Math.fround(.044444)
const owner = (ctx: CallContext): TargetOwner => ({ prim: ctx.prim.key, script: ctx.script.instanceId })
const scriptOwner = (script: Script): TargetOwner => ({ prim: script.host.key, script: script.instanceId })
const ownedBy = (request: { owner: TargetOwner } | null, caller: TargetOwner): boolean =>
  !!request && request.owner.prim === caller.prim && request.owner.script === caller.script

function stopTargetMotion(prim: Prim, kind: 'move' | 'look', caller: TargetOwner): void {
  if (ownedBy(prim.targetMotion[kind], caller)) prim.targetMotion[kind] = null
}

/** Release or re-engage move/look targets owned by `script` when stopped or started. */
export function slackenTargetMotion(script: Script, slack: boolean): void {
  if (editing.has(script)) return
  const root = script.linkset.prims[0]!, move = root.targetMotion.move, wasSlack = !!move?.slack
  const caller = scriptOwner(script)
  for (const request of [move, root.targetMotion.look]) {
    if (ownedBy(request, caller)) {
      if (slack) request!.slack = true
      else delete request!.slack
    }
  }
  if (!ownedBy(move, caller) || wasSlack === slack) return
  // Stopping holds the wearer; starting wakes every held worn target.
  if (slack) holdWearer(script.linkset)
  else wakeWearer(script.linkset)
}

const editing = new WeakSet<Script>()
/** Run `edit`, in which `script` reads as not running, without its targets letting go. */
export function whileEditing(script: Script, edit: () => void): void {
  editing.add(script)
  try { edit() } finally { editing.delete(script) }
}

// A sibling's new target set while the owning script is stopped stays slack until the owner script starts.
const slackOf = (request: { slack?: boolean } | null) => request?.slack ? { slack: true } : {}

const acting = <T extends { slack?: boolean }>(request: T | null) => request?.slack ? null : request

/** The initiating script retains stop/reset ownership even when a sibling retargets it. */
export function clearTargetMotion(script: Script): void {
  const root = script.linkset.prims[0]!, caller = scriptOwner(script)
  stopTargetMotion(root, 'move', caller)
  stopTargetMotion(root, 'look', caller)
}

/** Clear targets owned by a resetting script; holds the wearer if a target cleared while resting. */
export function resetTargetMotion(script: Script): void {
  const root = script.linkset.prims[0]!, before = acting(root.targetMotion.move)
  clearTargetMotion(script)
  if (before && !root.targetMotion.move) holdWearer(script.linkset)
}

/** Clear targets owned by a script that goes; lets the wearer go only if no other worn target acts. */
export function dropTargetMotion(script: Script): void {
  const root = script.linkset.prims[0]!, before = acting(root.targetMotion.move)
  clearTargetMotion(script)
  if (before && !root.targetMotion.move) wornTargetGone(script.linkset)
}

function lookRotation(position: Vector, target: Vector): Rotation {
  const delta = subVec(target, position), length = Math.hypot(delta.x, delta.y, delta.z)
  const dir = length ? [delta.x / length, delta.y / length, delta.z / length] : [0, 0, 0]
  const [x, y, z] = dir as [number, number, number]
  // Second Life leaves left = Z x dir unnormalised, so the turn about the aim drifts with elevation.
  return normalize(matrixToRotation([[x * z, y * z, -(x * x + y * y)], [-y, x, 0], dir]))
}

const TARGET_STEP_MS = 10
interface CoupledStep {
  at: number
  ticks: number
  held: Transform
  output: Transform
  move: MoveRequest
  look: LookRequest
}
function pose(prim: Prim): Transform {
  return { position: { ...prim.params.position }, rotation: { ...prim.params.rotation } }
}
function samePose(prim: Prim, value: Transform): boolean {
  const p = prim.params.position, r = prim.params.rotation
  return p.x === value.position.x && p.y === value.position.y && p.z === value.position.z
    && r.x === value.rotation.x && r.y === value.rotation.y && r.z === value.rotation.z && r.s === value.rotation.s
}

/** Coupled move/look uses a fixed cadence. Partial steps are sampled, never committed. */
export class TargetMotionStepper {
  private coupled: CoupledStep | undefined
  constructor(private readonly prim: Prim, private previous: number) {}

  advance(now: number): void {
    const from = this.previous
    this.previous = now
    if (now <= from) return
    if (this.prim.linkset && heldBySelection(this.prim.linkset)) {
      this.coupled = undefined
      return
    }
    const wearer = this.prim.linkset?.wearer
    if (wearer) {
      this.coupled = undefined
      advanceWearer(this.prim.linkset!.world!, wearer, from, now)
      return
    }
    const move = acting(this.prim.targetMotion.move), look = acting(this.prim.targetMotion.look)
    if (!(this.prim.statusFlags & STATUS_PHYSICS) || !move || !look || !('position' in look.target)) {
      this.coupled = undefined
      advanceTargetMotion(this.prim, (now - from) / 1000)
      return
    }
    let step = this.coupled
    if (!step || step.move !== move || step.look !== look || !samePose(this.prim, step.output)) {
      step = this.coupled = { at: from, ticks: 0, held: pose(this.prim), output: pose(this.prim), move, look }
    }
    this.prim.params.position = { ...step.held.position }
    this.prim.params.rotation = { ...step.held.rotation }
    const ticks = Math.floor((now - step.at) / TARGET_STEP_MS + 1e-9)
    while (step.ticks < ticks) {
      advanceTargetMotion(this.prim, TARGET_STEP_MS / 1000)
      step.ticks++
    }
    step.held = pose(this.prim)
    const remainder = Math.max(0, now - step.at - ticks * TARGET_STEP_MS)
    if (remainder) advanceTargetMotion(this.prim, remainder / 1000)
    step.output = pose(this.prim)
  }
}

/** Nominal exponential kinematics. No gravity, angular wobble, contacts or inertia. */
function advanceTargetMotion(prim: Prim, seconds: number): void {
  if (!(prim.statusFlags & STATUS_PHYSICS)) return
  const move = acting(prim.targetMotion.move), look = acting(prim.targetMotion.look)
  if (move) prim.params.position = approach(prim.params.position, move.target, -Math.expm1(-seconds / move.tau))
  if (look) {
    const target = 'rotation' in look.target ? look.target.rotation : lookRotation(prim.params.position, look.target.position)
    prim.params.rotation = interpolate(normalize(prim.params.rotation), target,
      -Math.expm1(-seconds / (look.strength * look.damping)))
  }
}

/** The objects `avatar` wears in `world`. */
function wornBy(world: World, avatar: WorldAvatar): Linkset[] {
  const key = avatar.key.toLowerCase()
  return world.linksets.filter(linkset => !linkset.dead && linkset.attachment?.avatar.toLowerCase() === key)
}

function raiseWorn(world: World, avatar: WorldAvatar, event: MovingEvent, jump = false): void {
  for (const linkset of wornBy(world, avatar)) raiseMoving(linkset.prims[0]!, event, linkset.clock.now, jump)
}

interface WearerPull { target: Vector, rate: number }
interface WearerMotion {
  at: number; moving: boolean; dormant: boolean; pull?: WearerPull; settle?: (() => void) | undefined
  /** Where the pull had the wearer at the last frame. */
  framed?: Vector | undefined
}
const wearerMotion = new WeakMap<WorldAvatar, WearerMotion>()
const wearerMotionOf = (avatar: WorldAvatar): WearerMotion =>
  getOrInit(wearerMotion, avatar, () => ({ at: -Infinity, moving: false, dormant: false }))
let wearerQuiet = false

/** @internal Whether the avatar position being set now comes from outside the motion model, as a test's does. */
export const placedFromOutside = () => !wearerQuiet

/** Notify worn scripts of external avatar movement (walk, turn, same-region TP, stand; not sits) unless active worn targets pull. */
export function wearerMoved(world: World, avatar: WorldAvatar): void {
  if (wearerQuiet) return
  // A wearer the worn targets move is still on its way; it gets there later or sooner.
  if (wearerMotionOf(avatar).moving && wearerPull(world, avatar)) { pullWearer(world, avatar); return }
  interruptWearer(avatar)
  raiseWorn(world, avatar, 'moving_start', true)
  raiseWorn(world, avatar, 'moving_end', true)
}

/** A move from outside ends what the worn targets were doing; a pull that goes on starts anew. */
function interruptWearer(avatar: WorldAvatar): void {
  const state = wearerMotionOf(avatar)
  state.dormant = false
  state.moving = false
  state.framed = undefined
  cancelSettle(state)
}

/** Run `move` without telling the wearer's objects; the caller tells them. */
function quietWearer(move: () => void): void {
  const was = wearerQuiet
  wearerQuiet = true
  try { move() } finally { wearerQuiet = was }
}

/** @internal Move a wearer by its held keys without the moving events a set position gives; see {@link tellWornMoving}. */
export const moveWearerQuietly = quietWearer

/** @internal Tell the wearer's worn objects that it set off or came to rest by its held keys. */
export function tellWornMoving(world: World, avatar: WorldAvatar, event: MovingEvent): void {
  raiseWorn(world, avatar, event)
}

/**
 * Teleport wearer via `relocate` and run `report`: in-region teleports emit moving_start,
 * CHANGED_TELEPORT (~21 ms in SL), then moving_end; cross-region teleports release the worn
 * scripts' URLs and emit only CHANGED_TELEPORT | CHANGED_REGION (unless pulled back by a worn
 * move target).
 */
export function wearerTeleported(world: World, avatar: WorldAvatar, crossing: boolean, relocate: () => void, report: () => void): void {
  quietWearer(relocate)
  interruptWearer(avatar)
  if (crossing) {
    for (const linkset of wornBy(world, avatar)) for (const script of linkset.allScripts()) script.releaseUrls()
    report()
    return
  }
  raiseWorn(world, avatar, 'moving_start', true)
  report()
  raiseWorn(world, avatar, 'moving_end', true)
}

function settleWearer(world: World, avatar: WorldAvatar, state: WearerMotion): void {
  cancelSettle(state)
  if (!state.moving) return
  state.moving = false
  raiseWorn(world, avatar, 'moving_end')
}

/** Where the worn move targets pull a standing wearer, and how fast, or nothing while none acts. */
function wearerPull(world: World, wearer: WorldAvatar): WearerPull | undefined {
  const moves = wornBy(world, wearer).map(linkset => acting(linkset.prims[0]!.targetMotion.move)).filter(move => !!move)
  if (!moves.length || wearer.info & AGENT_SITTING || wearerMotionOf(wearer).dormant) return undefined
  let rate = 0
  const sum = { x: 0, y: 0, z: 0 }
  for (const move of moves) {
    const k = 1 / move.tau
    rate += k
    sum.x += move.target.x * k; sum.y += move.target.y * k; sum.z += move.target.z * k
  }
  return { target: { x: sum.x / rate, y: sum.y / rate, z: sum.z / rate }, rate }
}

/**
 * How close counts as there on each axis: half a single-precision step at the larger of the two
 * coordinates, so a target at 0 or on a power of two is reached in the same time as any other.
 */
function slack(position: number, target: number): number {
  const value = Math.max(Math.abs(position), Math.abs(target))
  return value ? 2 ** (Math.floor(Math.log2(value)) - 24) : 0
}
const samePull = (a: WearerPull | undefined, b: WearerPull) => !!a && a.rate === b.rate &&
  a.target.x === b.target.x && a.target.y === b.target.y && a.target.z === b.target.z
/** A wearer a worn target holds off its floor comes to rest within this far of where it hangs. */
const HANGS_STILL = 0.002
/** How close on each axis counts as there for `wearer`. */
const near = (wearer: WorldAvatar, position: number, target: number) => wornPullHeld(wearer) ? HANGS_STILL : slack(position, target)
const arrived = (wearer: WorldAvatar, position: Vector, target: Vector) =>
  (['x', 'y', 'z'] as const).every(axis => Math.abs(target[axis] - position[axis]) <= near(wearer, position[axis], target[axis]))

/** The seconds until a wearer pulled at `rate` from `position` is within `close` of `target` on each axis. */
function arrival(position: Vector, target: Vector, rate: number, close: (position: number, target: number) => number): number {
  let seconds = 0
  for (const axis of ['x', 'y', 'z'] as const) {
    const left = Math.abs(target[axis] - position[axis]), half = close(position[axis], target[axis])
    if (left > half) seconds = Math.max(seconds, Math.log(left / half) / rate)
  }
  return seconds
}

/** Whether any active worn move target pulls `avatar` (suppresses conflicting viewer ground sits, e.g. failing after ~3.4 s). */
export function wornTargetPulls(world: World, avatar: WorldAvatar): boolean {
  return !!wearerPull(world, avatar)
}

/** Start telling the wearer's objects it moves, if a worn move target will move it, from where it was at `at`. */
function pullWearer(world: World, wearer: WorldAvatar, at = world.clock.now): void {
  const state = wearerMotionOf(wearer), pull = wearerPull(world, wearer)
  if (!pull) return
  if (!state.moving && !arrived(wearer, wearer.position, pull.target)) {
    state.moving = true
    state.framed ??= wearer.position
    // A wearer it catches as it falls already set off.
    if (!wornPullCatches(world, wearer)) raiseWorn(world, wearer, 'moving_start')
  } else if (!state.moving && wearer.info & AGENT_IN_AIR && wornPullCatches(world, wearer)) {
    // Caught as it falls where the target already is, it comes to rest there.
    state.moving = true
  }
  if (arrived(wearer, wearer.position, pull.target)) {
    // There, give or take rounding or how still it hangs: put the wearer on the target.
    if (state.moving) quietWearer(() => { wearer.position = { ...pull.target } })
    settleWearer(world, wearer, state)
    return
  }
  state.settle?.()
  state.pull = pull
  const after = (close: (position: number, target: number) => number) =>
    Math.max(world.clock.now, at + Math.max(1, Math.ceil(arrival(wearer.position, pull.target, pull.rate, close) * 1000)))
  // A wearer the pull holds off its floor by then comes to rest once it hangs still; one it doesn't goes on to the target.
  const still = after(() => HANGS_STILL), there = wornPullHeld(wearer) ? still : after(slack)
  settleAt(world, wearer, state, pull, Math.min(still, there), there)
}

function settleAt(world: World, wearer: WorldAvatar, state: WearerMotion, pull: WearerPull, due: number, there: number): void {
  state.settle = world.clock.scheduleTask({ get dead() { return !world.avatars.includes(wearer) } }, due, () => {
    state.settle = undefined
    const now = wearerPull(world, wearer)
    // Targets that changed since this end was set take their own time.
    if (now && !samePull(pull, now)) { pullWearer(world, wearer); return }
    if (now && due < there && !wornPullHeld(wearer)) { settleAt(world, wearer, state, pull, there, there); return }
    // The pull is there by now, give or take rounding: put the wearer on the target.
    if (now) {
      const from = wearer.position
      quietWearer(() => { wearer.position = { ...now.target } })
      wornPullHolds(world, wearer, from)
    }
    settleWearer(world, wearer, state)
  })
}

/** @internal Whether a move target in an object the avatar wears acts on it. */
export const wornTargetHolds = (world: World, wearer: WorldAvatar) =>
  wornBy(world, wearer).some(linkset => acting(linkset.prims[0]!.targetMotion.move))

/**
 * Pull a standing wearer toward the 1/tau-weighted average of active worn move targets (ignored while seated);
 * emits moving_start on departure and moving_end at single-precision target (~3.2-7 s for 2 m with tau 0.3-1.5),
 * or within HANGS_STILL of it for a wearer it holds off its floor. A wearer the pull takes off its floor is held
 * up until the last worn move target lets go, then falls.
 */
function advanceWearer(world: World, wearer: WorldAvatar, from: number, now: number): void {
  const state = wearerMotionOf(wearer)
  if (now <= state.at) return
  let t = Math.max(from, state.at)
  state.at = now
  const held = wornTargetHolds(world, wearer)
  if (!held) state.dormant = false
  const pull = wearerPull(world, wearer)
  if (!pull) {
    settleWearer(world, wearer, state)
    if (!held) letGo(world, wearer, state, ZERO_VECTOR, false)
    return
  }
  if (!arrived(wearer, wearer.position, pull.target) && (!state.moving || !samePull(state.pull, pull))) pullWearer(world, wearer)
  // The pull moves the wearer frame by frame on the clock's frame grid and looks at the floor under
  // it at each frame, so how the clock steps doesn't change where it holds or drops the wearer.
  while (t < now) {
    const frame = (Math.floor(t / FRAME_MS) + 1) * FRAME_MS, to = Math.min(now, frame)
    const position = wearer.position, resting = arrived(wearer, position, pull.target)
    if (!resting) quietWearer(() => { wearer.position = approach(position, pull.target, -Math.expm1(-(to - t) / 1000 * pull.rate)) })
    // Within reach by this frame, it comes to rest on the target, however far the clock jumps.
    else if (state.moving) pullWearer(world, wearer, t)
    t = to
    if (to < frame && !resting) break
    const was = state.framed ?? position
    state.framed = wearer.position
    wornPullHolds(world, wearer, was)
    // At rest it stays where it is, and one look at the floor will do.
    if (resting) break
  }
}

export const llMoveToTarget: BuiltinImpl = (ctx, args) => {
  const root = ctx.linkset.prims[0]!, target = args[0] as Vector, tau = Number(args[1])
  const held = root.targetMotion.move, initiator = held?.owner ?? owner(ctx), before = acting(held)
  stopTargetMotion(root, 'move', owner(ctx))
  // A target it ignores cancels the one before; if no other worn target acts, that lets the wearer go as a stop does.
  const cancel = () => { if (before && !root.targetMotion.move) wornTargetGone(ctx.linkset) }
  if (!vector(target) || !Number.isFinite(tau) || tau < MIN_RESPONSE) { cancel(); return }
  const delta = subVec(target, root.regionPosition())
  // Targets past 64.0 m (e.g. 64.01 or 64.9 m) are ignored.
  if (Math.hypot(delta.x, delta.y, delta.z) > 64) { cancel(); return }
  root.targetMotion.move = { owner: initiator, target: { ...target }, tau, ...slackOf(held) }
  // A new target from either worn object wakes all held worn targets.
  wakeWearer(ctx.linkset)
  setMoving(ctx.linkset, true)
}
// Stopping leaves the object where it rests; gravity falls are test-driven.
export const llStopMoveToTarget: BuiltinImpl = ctx => {
  const root = ctx.linkset.prims[0]!, before = acting(root.targetMotion.move)
  stopTargetMotion(root, 'move', owner(ctx))
  if (before && !root.targetMotion.move) holdWearer(ctx.linkset)
}

/**
 * Handle a worn target stopping: mid-pull lets remaining worn targets continue; at rest leaves
 * other targets dormant until external movement or a new target sets.
 */
function holdWearer(linkset: Linkset): void {
  const wearer = linkset.wearer, world = linkset.world
  if (wearer && world) wornTargetLeft(world, wearer)
}

/** @internal A worn target went, with no stop: the others pull on from here, and if none acts the wearer goes. */
export function wornTargetGone(linkset: Linkset, wearer = linkset.wearer): void {
  const world = linkset.world
  if (!wearer || !world) return
  if (wornTargetHolds(world, wearer)) pullWearer(world, wearer)
  else wornTargetLeft(world, wearer)
}

/** @internal The wearer that a worn object's acting move target pulls, if any. */
export function pulledWearer(linkset: Linkset): WorldAvatar | undefined {
  return acting(linkset.prims[0]!.targetMotion.move) ? linkset.wearer : undefined
}

/**
 * @internal A worn move target let go of `wearer`, or left with its object: one that let go on the
 * way drops the wearer at the speed it last pulled at, once no other holds it.
 */
export function wornTargetLeft(world: World, wearer: WorldAvatar): void {
  const state = wearerMotionOf(wearer)
  if (state.moving && wearerPull(world, wearer)) { pullWearer(world, wearer); return }
  const pull = state.moving ? state.pull : undefined, p = wearer.position
  const velocity = pull ? { x: (pull.target.x - p.x) * pull.rate, y: (pull.target.y - p.y) * pull.rate, z: (pull.target.z - p.z) * pull.rate } : ZERO_VECTOR
  if (wornTargetHolds(world, wearer)) state.dormant = true
  // A wearer that falls on from its way there comes to rest only once it lands.
  else if (letGo(world, wearer, state, velocity, state.moving)) {
    state.moving = false
    cancelSettle(state)
  }
  settleWearer(world, wearer, state)
}

/**
 * The last worn target let go of `wearer`: one it took off its floor since the last frame is held
 * there first, so that it falls too.
 */
function letGo(world: World, wearer: WorldAvatar, state: WearerMotion, velocity: Vector, moving: boolean) {
  if (state.framed) wornPullHolds(world, wearer, state.framed)
  state.framed = undefined
  return wornPullLetGo(world, wearer, velocity, moving)
}

/** A worn target acts again, and every held target with it. */
function wakeWearer(linkset: Linkset): void {
  const wearer = linkset.wearer, world = linkset.world
  if (!wearer || !world) return
  wearerMotionOf(wearer).dormant = false
  pullWearer(world, wearer)
}

function setLook(ctx: CallContext, target: LookRequest['target'], strength: number, damping: number): void {
  const root = ctx.linkset.prims[0]!
  const held = root.targetMotion.look, initiator = held?.owner ?? owner(ctx)
  stopTargetMotion(root, 'look', owner(ctx))
  const physical = !!(root.statusFlags & STATUS_PHYSICS)
  if (!Number.isFinite(strength) || !Number.isFinite(damping) || strength <= 0 || (physical && strength < MIN_RESPONSE)) return
  if (!physical) {
    const rotation = 'rotation' in target ? target.rotation : lookRotation(ctx.prim.regionPosition(), target.position)
    ctx.prim.params.rotation = rotation
    return
  }
  root.targetMotion.look = { owner: initiator, target, strength, damping: Math.max(MIN_RESPONSE, Math.min(1, damping)), ...slackOf(held) }
}
export const llLookAt: BuiltinImpl = (ctx, args) => {
  if (!vector(args[0])) return
  setLook(ctx, { position: { ...args[0] } }, Number(args[1]), Number(args[2]))
}
export const llRotLookAt: BuiltinImpl = (ctx, args) => {
  const target = args[0] as Rotation
  if (![target.x, target.y, target.z, target.s].every(Number.isFinite)) return
  setLook(ctx, { rotation: normalizeQuat(target) }, Number(args[1]), Number(args[2]))
}
export const llStopLookAt: BuiltinImpl = ctx => { stopTargetMotion(ctx.linkset.prims[0]!, 'look', owner(ctx)) }
