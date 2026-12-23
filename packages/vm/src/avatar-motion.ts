import {
  AGENT_ALWAYS_RUN, AGENT_CROUCHING, AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING, AGENT_WALKING,
  CONTROL_BACK, CONTROL_DOWN, CONTROL_FWD, CONTROL_LEFT, CONTROL_RIGHT, CONTROL_ROT_LEFT, CONTROL_ROT_RIGHT, CONTROL_UP,
} from './generated/constants.js'
import { moveWearerQuietly, tellWornMoving, wornTargetHolds } from './builtins/motion.js'
import type { KeyframedMotion } from './builtins/motion.js'
import type { AnimationState } from './builtins/animation.js'
import { mulRotation, rotateVector } from './values/ops.js'
import type { Rotation, Vector } from './values/types.js'
import type { Linkset } from './linkset.js'
import type { Prim } from './prim.js'
import { STANDING_OFFSET, type World, type WorldAvatar } from './world.js'

/** A movement key a viewer holds for its avatar. */
export type MovementKey = 'forward' | 'back' | 'left' | 'right' | 'turnLeft' | 'turnRight' | 'up' | 'down'

export const MOVEMENT_KEYS: readonly MovementKey[] = ['forward', 'back', 'left', 'right', 'turnLeft', 'turnRight', 'up', 'down']

const CONTROL_BITS: Record<MovementKey, number> = {
  forward: CONTROL_FWD, back: CONTROL_BACK, left: CONTROL_LEFT, right: CONTROL_RIGHT,
  turnLeft: CONTROL_ROT_LEFT, turnRight: CONTROL_ROT_RIGHT, up: CONTROL_UP, down: CONTROL_DOWN,
}

// Measured on the Aditi beta grid (SLua Tideland, 2026-12-21) with a worn LSL and SLua logger
// while the viewer held the keys; the tests cite each run.
/** One simulator frame. */
export const FRAME_MS = 22
/** The viewer sends one agent update, and a held key one control event, about every 42 ms. */
const AGENT_UPDATE_MS = 42
export const WALK_SPEED = 3.2
/** With always-run on the avatar sets off at 5.13 m/s, reading "Walking" for 0.25 s and then "Running". */
export const RUN_SPEED = 5.13
const RUNNING_AFTER_MS = 250
/**
 * A turning key turns the avatar at 90°/s. Scripts see the turn start 0.6 s after the press and
 * end 0.5 s after the release, and read "Turning Left" or "Turning Right" from 0.75 s after the
 * press to 0.22 s after the release.
 */
export const TURN_RATE = Math.PI / 2
export const TURN_FROM_MS = 600
export const TURN_UNTIL_MS = 500
const TURN_STATE_FROM_MS = 750
const TURN_STATE_UNTIL_MS = 220
/** After the last key comes up a walker slows to rest and reads "Standing" 0.42 s later. */
export const STOP_MS = 420
/**
 * A walk that used back, left or right settles once it stops: the avatar reads "Turning Left" or
 * "Turning Right" for a while. A walk back settles from 0.6 s after the keys come up, reading
 * left; one with a side key settles about as soon as it rests, reading away from that key. A
 * forward walk started before a walk back's settling shows carries a short one of its own. In
 * Second Life the heading also moves a few degrees as it starts; that isn't modelled.
 */
const SETTLINGS = {
  back: { from: 600, ms: 800 },
  backSide: { from: STOP_MS, ms: 850 },
  side: { from: STOP_MS + 50, ms: 650 },
  forwardSide: { from: STOP_MS + 50, ms: 400 },
  carried: { from: STOP_MS, ms: 250 },
}
interface Settling {
  readonly kind: keyof typeof SETTLINGS
  /** 1 reads left, -1 right. */
  readonly sign: number
}
/** Crouched with a direction key, the avatar creeps "Crouching" for 0.71 s, then crouch-walks. */
const CROUCH_CREEP = 0.8
const CROUCH_WALK_AFTER_MS = 710
const CROUCH_WALK_SPEED = 2
const PRE_JUMP_MS = 650
/** Up held this long while getting ready to jump flies instead. */
const HOLD_UP_TO_FLY_MS = 520
const JUMP_SPEED = 8.82
/** In the air a held direction key pushes the avatar toward 5 m/s; without one it keeps its speed. */
const AIR_SPEED = 5
const AIR_TAU = 0.53
export const GRAVITY = 9.8
/** A fall lands "Landing" below 11.6 m/s, "Soft Landing" below 16.4 m/s and "Standing Up" from then on. */
const LANDING_MS = 650
const SOFT_LANDING_SPEED = 11.6
const SOFT_LANDING_MS = 1400
const HARD_LANDING_SPEED = 16.4
const STAND_UP_MS = 2800
/**
 * A walker keeps to its floor going down while that takes at most 3.6 m/s downward: down a 44°
 * slope walking, a 30° one running. Where the floor drops away faster it falls under gravity,
 * keeping the ground's pace across while it reads "Walking" (or what it read), then "Striding"
 * with AGENT_IN_AIR from 0.3 s and "Falling Down" from 0.55 s. From then a held direction key
 * pushes it across toward 14.4 m/s; without one it keeps its speed.
 */
export const FOLLOW_DOWN_SPEED = 3.6
/**
 * Up an object's surface a walker slows with the slope: its speed along its path, walking, running
 * and crouch-walking, as measured at these slopes (in degrees) and straight between them. Past 75°
 * Second Life climbs in surges; the speed is held at 75°'s.
 */
const CLIMB_SPEEDS = {
  walk: [[0, WALK_SPEED], [10, 3.17], [20, 3.07], [30, 2.89], [44, 2.47], [55, 2.06], [60, 1.85], [65, 1.66], [70, 1.51], [75, 1.36]],
  run: [[0, RUN_SPEED], [10, 5.08], [20, 4.89], [30, 4.55], [35, 4.31], [40, 4.04], [44, 3.79], [55, 3.03], [65, 2.37], [70, 2.09], [75, 1.86]],
  crouch: [[0, CROUCH_WALK_SPEED], [44, 1.6], [60, 1.26], [70, 1.04]],
} as const
/** The steepest object surface a walker climbs, in degrees. */
const STEEPEST_CLIMB = { walk: 80, run: 84, crouch: 70 } as const
/** Running up an object's surface at least this steep, in degrees, or up a step, reads "Walking". */
const RUN_READS_WALKING = 40
/** A walker steps up onto an object's top up to this far above its feet, rising at STEP_RISE_SPEED in place. */
const STEP_HEIGHT = 0.75
const STEP_RISE_SPEED = 2
/**
 * A floor stepped up into an avatar pushes it back out, closing PUSH_RATE of the gap a second but
 * rising no faster than PUSH_SPEED. Once the floor's top is more than PUSH_REACH above its centre,
 * the avatar falls through.
 */
const PUSH_RATE = 2
const PUSH_SPEED = 1
const PUSH_REACH = 0.28
const STRIDING_AFTER_MS = 300
/** An avatar at rest whose floor drops away keeps its state for 0.35 s, so a 0.5 m drop leaves it as it was. */
const AT_REST_STRIDING_AFTER_MS = 350
const FALLING_DOWN_AFTER_MS = 550
const FALL_AIR_SPEED = 14.4
const FALL_AIR_TAU = 3.7
/** How far above its floor an avatar a test places settles onto it; higher up, it falls. */
const SETTLES_WITHIN = 0.1
/** How far above its floor a worn move target that lifted an avatar holds it in the air; lower down it stands there. */
const HELD_UP_ABOVE = 0.5
/** A walk-off fall below SOFT_LANDING_SPEED lands "Landing" for a moment, then "Walking" at rest a moment more. */
const TOUCH_DOWN_MS = 60
const LANDED_MS = 100
/** Taking off from the ground rises 2.65 m, reading "Hovering Up" for its first 0.36 s. */
const TAKE_OFF_HEIGHT = 2.65
const TAKE_OFF_TAU = 0.28
const TAKE_OFF_HOVER_UP_MS = 360
export const FLY_SPEED = 16
export const FLY_TAU = 0.25
export const FLY_UP_SPEED = 16
export const FLY_UP_TAU = 0.22
export const FLY_DOWN_SPEED = 23
export const FLY_DOWN_TAU = 0.21
export const COAST_TAU = 0.34
/** Flying reads "FlyingSlow" until the avatar is this fast, and again once it slows below FLYING_SLOWS. */
const FLYING_FAST = 9
const FLYING_SLOWS = 4
const HOVER_BELOW = 2
export const REST_SPEED = 1
/** Down held at the ground while flying lands the avatar 0.3 s later, unless it flies faster than 4 m/s. */
const AUTO_LAND_MS = 300
const AUTO_LAND_BELOW = 4
/** Worn objects hear moving_start 0.22 s after the avatar sets off and moving_end 0.12 s after it rests. */
const MOVING_START_MS = 220
const MOVING_END_MS = 120

/**
 * A push across an avatar on its feet fades with this time constant and stops SHOVE_MS after the
 * last push; one standing reads "Walking" from SHOVE_WALKING_MS after the first.
 */
const SHOVE_TAU = 0.27
const SHOVE_MS = 400
const SHOVE_WALKING_MS = 350

type Phase = 'idle' | 'walk' | 'stop' | 'crouch' | 'preJump' | 'jump' | 'fall' | 'land' | 'landed' | 'softLand' | 'standUp' | 'takeOff' | 'fly'

/** A fall that started under a walker, while it still moves as on the ground. */
interface Drop {
  readonly since: number
  vz: number
  /** Whether a push threw the avatar up, so it lands as from a jump. */
  readonly thrown?: boolean
  /** Whether it started under an avatar standing or crouching in place. */
  readonly atRest?: boolean
}

/** A push across an avatar on its feet, at its speed `from` at the last push `since`, in a run of pushes that `began`. */
interface Shove {
  readonly from: Vector
  readonly since: number
  readonly began: number
  /** Whether the avatar showed a turn when the run of pushes began. */
  readonly turning: boolean
  /** A push on an avatar its keys move, which lasts one frame. */
  readonly brief?: boolean
}

interface Turn {
  /** 1 turns left, -1 right. */
  readonly sign: number
  readonly pressed: number
  released: number | null
}

interface Motion {
  readonly keys: Set<MovementKey>
  /** Keys pressed since the last frame, so a press shorter than a frame still counts. */
  readonly pressed: Set<MovementKey>
  phase: Phase
  since: number
  velocity: Vector
  /** Where a take-off started, and the height a jump or stop keeps. */
  floor: number | null
  stopFrom: Vector
  crouchMoving: number | null
  ticking: (() => void) | null
  updating: (() => void) | null
  moving: boolean
  /** What the worn objects were last told. */
  announced: boolean
  movingTask: (() => void) | null
  /** Whether it started down from rest as its floor dropped away, and worn objects hear so a frame later. */
  sank: boolean
  at: number
  turns: Turn[]
  turnShown: boolean
  /** Whether a turn rotated the avatar in the last frame. */
  rotating: boolean
  /** When a flying avatar holding down reached the ground. */
  grounded: number | null
  /** Whether this pre-jump already tried to fly. */
  flyTried: boolean
  /** Whether up reached the avatar in the last frame, so up that starts reaching it counts as a press. */
  upHeld: boolean
  /** The keys of the walk's last moving frame. */
  walkKeys: Set<MovementKey>
  /** The settling of a walk that stopped at `settleAt`, until it has played out. */
  settling: Settling | null
  settleAt: number
  settleShown: boolean
  /** Which way a walk back's settling, cut short before it showed by a forward walk, read. */
  carried: number
  drop: Drop | null
  /** Whether the fall in progress, or the landing, began by walking off a floor. */
  fellOff: boolean
  /** Down held since a crouch ended in the air, which doesn't crouch again until it comes up. */
  downIgnored: boolean
  /** The vertical speed of following the floor in the last frame. */
  climb: number
  /** How much of its pace across the walker kept going up an object's surface in this frame and the last. */
  pace: number
  lastPace: number
  /** Whether the walker went up a step or a surface steep enough to read "Walking" running in the last frame. */
  steep: boolean
  /** How far up a step the walker has risen above the floor under its feet. */
  lift: number
  /** Where the last step left the walker on its floor, until something else moves it. */
  footing: Vector | null
  /** How far below the top of a floor that rose into it the avatar still is. */
  lag: number
  /** The vertical speed a keyframed floor carried the avatar at in this frame. */
  carry: number
  /** The horizontal velocity a keyframed floor carried the avatar at in this frame. */
  drift: { x: number, y: number }
  /** Whether a floor pushed the avatar up this frame. */
  pushed: boolean
  shove: Shove | null
  /** Pushes made since the last frame, which the next frame plays out. */
  pending: Vector | null
  /**
   * How high a worn move target that took the avatar off its floor holds it: in the air, standing
   * above the floor, or standing just above it.
   */
  held: 'up' | 'stand' | 'near' | null
  /** When up started reaching an avatar a worn move target holds up. */
  upFrom: number | null
  /** Where the last worn move target let the avatar stand above its floor, so a lift from there still takes it off. */
  stoodAt: Vector | null
}

/** A prim an avatar stands on, its object, and its height and its root's position when the avatar last looked. */
interface Floor {
  readonly prim: Prim
  readonly linkset: Linkset | undefined
  readonly z: number
  readonly root: Vector | undefined
  /** The height it held the avatar at. */
  readonly top: number
  /** How fast its keyframed motion last carried the avatar up, if the avatar has followed it. */
  readonly rising: number | undefined
  /** The keyframed motion its object played when the avatar looked, and how far that had moved it. */
  readonly motion: KeyframedMotion | undefined
  readonly carried: Vector | undefined
}

/**
 * The prims an avatar stands on, none on the terrain, and how fast keyframed motion carried it up
 * since its look before.
 */
interface Ground {
  readonly floors: readonly Floor[]
  readonly keyframed: boolean
  readonly speed: number
  readonly from: Vector
  /** How fast keyframed motion carried it across. */
  readonly drift?: { x: number, y: number }
  /** Whether a prim's move recorded these floors since the avatar last looked; a found floor stays recorded until it looks again. */
  noted?: boolean
  /** Whether one of these floors moved, changed size or went phantom since the avatar last followed them. */
  touched?: boolean
}

const grounds = new WeakMap<WorldAvatar, Ground>()

const motions = new WeakMap<WorldAvatar, Motion>()

function motionOf(avatar: WorldAvatar, now: number): Motion {
  let motion = motions.get(avatar)
  if (!motion) {
    motion = {
      keys: new Set(), pressed: new Set(), phase: 'idle', since: now, velocity: { x: 0, y: 0, z: 0 }, floor: null,
      stopFrom: { x: 0, y: 0, z: 0 }, crouchMoving: null, ticking: null, updating: null, moving: false, announced: false, movingTask: null, sank: false, at: now,
      turns: [], turnShown: false, rotating: false, grounded: null, flyTried: false, upHeld: false,
      walkKeys: new Set(), settling: null, settleAt: 0, settleShown: false, carried: 0,
      drop: null, fellOff: false, downIgnored: false, climb: 0, pace: 1, lastPace: 1, steep: false, lift: 0, footing: null,
      lag: 0, carry: 0, drift: { x: 0, y: 0 }, pushed: false, shove: null, pending: null, held: null, upFrom: null, stoodAt: null,
    }
    motions.set(avatar, motion)
  }
  return motion
}

/** Whether a turn of `avatar` is still playing out, after its key came up or not. */
export function turning(avatar: WorldAvatar): boolean {
  const motion = motions.get(avatar)
  return !!motion && (motion.turns.length > 0 || motion.rotating || motion.settling !== null)
}

/** The movement keys `avatar` holds. */
export function heldKeys(avatar: WorldAvatar): MovementKey[] {
  return MOVEMENT_KEYS.filter(key => motions.get(avatar)?.keys.has(key))
}

function checkKeys(keys: readonly MovementKey[]): void {
  for (const key of keys) if (!MOVEMENT_KEYS.includes(key)) throw new Error(`Unknown movement key '${String(key)}'`)
}

export function holdKeys(world: World, avatar: WorldAvatar, keys: readonly MovementKey[]): void {
  checkKeys(keys)
  if (!world.avatars.includes(avatar)) return
  const motion = motionOf(avatar, world.clock.now)
  const before = controlLevel(motion)
  for (const key of keys) {
    if (!motion.keys.has(key)) motion.pressed.add(key)
    motion.keys.add(key)
  }
  keysChanged(world, avatar, motion, before)
}

export function releaseKeys(world: World, avatar: WorldAvatar, keys: readonly MovementKey[] = MOVEMENT_KEYS): void {
  checkKeys(keys)
  if (!world.avatars.includes(avatar)) return
  const motion = motionOf(avatar, world.clock.now)
  const before = controlLevel(motion)
  for (const key of keys) motion.keys.delete(key)
  keysChanged(world, avatar, motion, before)
}

function controlLevel(motion: Motion): number {
  let level = 0
  for (const key of motion.keys) level |= CONTROL_BITS[key]
  return level
}

function turnSign(level: number): number {
  return (level & CONTROL_ROT_LEFT ? 1 : 0) - (level & CONTROL_ROT_RIGHT ? 1 : 0)
}

function keysChanged(world: World, avatar: WorldAvatar, motion: Motion, before: number): void {
  const level = controlLevel(motion)
  if (level !== before) {
    sendControls(world, avatar, level)
    motion.updating?.()
    motion.updating = null
  }
  if (level && !motion.updating) repeatControls(world, avatar, motion)
  if (level !== before) startTicking(world, avatar, motion)
}

/** Scripts holding PERMISSION_TAKE_CONTROLS from `avatar`. */
function controllers(world: World, avatar: WorldAvatar) {
  const key = avatar.key.toLowerCase()
  return world.linksets.flatMap(linkset => linkset.dead ? [] : linkset.allScripts()).filter(script => !script.dead && script.controlAgent === key)
}

function sendControls(world: World, avatar: WorldAvatar, level: number): void {
  for (const script of controllers(world, avatar)) script.queueControl(level)
}

function repeatControls(world: World, avatar: WorldAvatar, motion: Motion): void {
  const next = (): void => {
    motion.updating = world.clock.scheduleTask(presence(world, avatar), world.clock.now + AGENT_UPDATE_MS, () => {
      motion.updating = null
      const level = controlLevel(motion)
      if (!level) return
      sendControls(world, avatar, level)
      next()
    })
  }
  next()
}

/** Keys taken by a script that keeps them from moving the avatar (pass_on FALSE). */
function blockedKeys(world: World, avatar: WorldAvatar): number {
  let blocked = 0
  for (const script of controllers(world, avatar)) {
    const taken = script.controls
    // With accept FALSE, pass_on FALSE takes every control the script did not name.
    if (taken && !taken.passOn) blocked |= taken.accept ? taken.controls : ~taken.controls
  }
  return blocked
}

function presence(world: World, avatar: WorldAvatar): { readonly dead: boolean } {
  return { get dead() { return !world.avatars.includes(avatar) } }
}

/** Play out the frame so far and tick on from now, so a change of keys or flying takes effect at once. */
function startTicking(world: World, avatar: WorldAvatar, motion: Motion, push = false): void {
  const dt = motion.ticking ? (world.clock.now - motion.at) / 1000 : 0
  motion.ticking?.()
  motion.ticking = null
  motion.at = world.clock.now
  step(world, avatar, motion, dt)
  if (push) applyPush(world, avatar, motion)
  scheduleTick(world, avatar, motion)
}

/** Schedule the next frame; pushes still waiting play out once the clock runs its tasks. */
function scheduleTick(world: World, avatar: WorldAvatar, motion: Motion): void {
  if (!motion.pending && !needsTicks(avatar, motion)) { motion.ticking = null; return }
  const at = world.clock.now + (motion.pending ? 0 : FRAME_MS)
  motion.ticking = world.clock.scheduleTask(presence(world, avatar), at, () => {
    motion.ticking = null
    const dt = (world.clock.now - motion.at) / 1000
    motion.at = world.clock.now
    step(world, avatar, motion, dt)
    applyPush(world, avatar, motion)
    scheduleTick(world, avatar, motion)
  })
}

function needsTicks(avatar: WorldAvatar, motion: Motion): boolean {
  // A sitter's held keys move it again once it stands.
  if (avatar.info & AGENT_SITTING) return motion.keys.size > 0
  const { x, y, z } = motion.velocity
  // An avatar a worn move target holds up hangs still between its keys.
  return motion.held !== 'up' && motion.phase !== 'idle' && motion.phase !== 'fly' || !!(x || y || z) || motion.keys.size > 0 || motion.pressed.size > 0 ||
    motion.turns.length > 0 || motion.turnShown || motion.rotating || motion.settling !== null || motion.drop !== null || motion.lift > 0 ||
    motion.lag > 0 || motion.pushed || motion.carry !== 0 || drifting(motion) || motion.shove !== null || !!grounds.get(avatar)?.keyframed
}

/** Start or end a turn when the turning keys that reach the avatar change. */
function turnKeys(world: World, avatar: WorldAvatar, motion: Motion): void {
  const sign = turnSign(controlLevel(motion) & ~blockedKeys(world, avatar))
  const last = motion.turns.at(-1)
  const turning = last && last.released === null ? last.sign : 0
  if (sign === turning) return
  if (last && last.released === null) last.released = world.clock.now
  if (sign) motion.turns.push({ sign, pressed: world.clock.now, released: null })
}

/** Turn the avatar by the turning keys over the frame that just ended, and show the turn when it stands. */
function turn(world: World, avatar: WorldAvatar, motion: Motion, dt: number): void {
  turnKeys(world, avatar, motion)
  const now = world.clock.now, from = now - dt * 1000
  let angle = 0
  for (const t of motion.turns) {
    const start = t.pressed + TURN_FROM_MS, end = t.released === null ? Infinity : t.released + TURN_UNTIL_MS
    angle += t.sign * TURN_RATE * Math.max(0, Math.min(now, end) - Math.max(from, start)) / 1000
  }
  motion.rotating = !!angle
  if (angle) {
    const half = angle / 2
    const spin: Rotation = { x: 0, y: 0, z: Math.sin(half), s: Math.cos(half) }
    moveWearerQuietly(() => { avatar.rotation = mulRotation(avatar.rotation, spin) })
  }
  const shown = motion.turns.find(t => now >= t.pressed + TURN_STATE_FROM_MS && (t.released === null || now < t.released + TURN_STATE_UNTIL_MS))
  motion.turns = motion.turns.filter(t => t.released === null || now < t.released + Math.max(TURN_UNTIL_MS, TURN_STATE_UNTIL_MS))
  const still = standing(world, avatar, motion)
  if (shown && still) {
    setState(world, avatar, shown.sign > 0 ? 'Turning Left' : 'Turning Right')
    motion.turnShown = true
  } else if (motion.turnShown) {
    motion.turnShown = false
    if (still) setState(world, avatar, 'Standing')
  }
}

function standing(world: World, avatar: WorldAvatar, motion: Motion): boolean {
  return motion.phase === 'idle' && !motion.drop && !motion.shove && !(avatar.info & (AGENT_FLYING | AGENT_IN_AIR | AGENT_CROUCHING)) && !world.landing(avatar)
}

/** How a walk on `keys` settles once it stops, if it does. */
function settlingOf(keys: Set<MovementKey>, carried: number): Settling | null {
  const side = (keys.has('right') ? 1 : 0) - (keys.has('left') ? 1 : 0)
  const along = (keys.has('forward') ? 1 : 0) - (keys.has('back') ? 1 : 0)
  if (side) return { kind: along > 0 ? 'forwardSide' : along < 0 ? 'backSide' : 'side', sign: side }
  if (along < 0) return { kind: 'back', sign: 1 }
  return carried ? { kind: 'carried', sign: carried } : null
}

/** Play out the settling after a walk, while nothing else moves the avatar. */
function settleTurn(world: World, avatar: WorldAvatar, motion: Motion): void {
  const settling = motion.settling
  if (!settling || motion.phase === 'stop') return
  const { from, ms } = SETTLINGS[settling.kind]
  const t = world.clock.now - motion.settleAt
  if (!standing(world, avatar, motion) || motion.turns.length || motion.turnShown || t >= from + ms) return endSettle(world, avatar, motion)
  if (t < from || motion.settleShown) return
  motion.settleShown = true
  setState(world, avatar, settling.sign > 0 ? 'Turning Left' : 'Turning Right')
}

function endSettle(world: World, avatar: WorldAvatar, motion: Motion): void {
  if (motion.settleShown && standing(world, avatar, motion)) setState(world, avatar, 'Standing')
  motion.settling = null
  motion.settleShown = false
}

/** The direction the held keys point, in the region frame, before any speed. */
function direction(avatar: WorldAvatar, keys: Set<MovementKey>): Vector {
  const local = {
    x: (keys.has('forward') ? 1 : 0) - (keys.has('back') ? 1 : 0),
    y: (keys.has('left') ? 1 : 0) - (keys.has('right') ? 1 : 0),
    z: 0,
  }
  if (!local.x && !local.y) return { x: 0, y: 0, z: 0 }
  const turned = rotateVector(local, avatar.rotation)
  const length = Math.hypot(turned.x, turned.y)
  return length ? { x: turned.x / length, y: turned.y / length, z: 0 } : { x: 0, y: 0, z: 0 }
}

function effectiveKeys(world: World, avatar: WorldAvatar, from: Set<MovementKey>): Set<MovementKey> {
  const blocked = blockedKeys(world, avatar)
  return new Set([...from].filter(key => !(CONTROL_BITS[key] & blocked)))
}

function setState(world: World, avatar: WorldAvatar, state: AnimationState): void {
  if (world.locomotion(avatar) !== state) world.setLocomotion(avatar, state)
}

function setFlags(avatar: WorldAvatar, on: number, off: number): void {
  const info = (avatar.info & ~off) | on
  if (info !== avatar.info) avatar.info = info
}

/** The keys take over from a sit, stand or teleport landing, which puts the avatar on its feet. */
function takeOver(world: World, avatar: WorldAvatar): void {
  world.cancelLanding(avatar)
  setFlags(avatar, 0, AGENT_IN_AIR)
}

function enter(world: World, motion: Motion, phase: Phase): void {
  if (phase !== 'fly') motion.grounded = null
  if (phase !== 'walk' && phase !== 'stop' && phase !== 'crouch' && phase !== 'idle') motion.drop = null
  if (phase !== 'fall' && phase !== 'land' && phase !== 'softLand' && phase !== 'standUp') motion.fellOff = false
  if (phase !== 'walk' && phase !== 'stop') motion.carried = 0
  if (phase !== 'idle' && phase !== 'walk' && phase !== 'stop' && phase !== 'crouch') motion.shove = null
  motion.phase = phase
  motion.since = world.clock.now
}

function step(world: World, avatar: WorldAvatar, motion: Motion, dt: number): void {
  const keys = effectiveKeys(world, avatar, motion.keys)
  const pressed = effectiveKeys(world, avatar, motion.pressed)
  motion.pressed.clear()
  if (avatar.info & AGENT_SITTING) {
    motion.velocity = { x: 0, y: 0, z: 0 }
    motion.shove = null
    if (motion.phase !== 'fly') enter(world, motion, 'idle')
    // A sitter doesn't turn; a turning key still held turns it afresh once it stands.
    motion.turns = []
    motion.turnShown = false
    motion.rotating = false
    motion.settling = null
    motion.settleShown = false
    motion.carried = 0
    // Up held through the sit gets ready to jump once the avatar stands.
    motion.upHeld = false
    settle(world, avatar, motion)
    return
  }
  if (motion.held === 'up') {
    // Up held as long as a jump takes to fly flies from where the target holds the avatar, one try a press.
    const up = keys.has('up') && !keys.has('down')
    if (!up) { motion.upFrom = null; motion.flyTried = false }
    else motion.upFrom ??= world.clock.now
    if (up && !motion.flyTried && world.clock.now - motion.upFrom! >= HOLD_UP_TO_FLY_MS) {
      motion.flyTried = true
      world.attemptAvatarMovement(avatar, 'fly')
    }
    // A flight, by up or the viewer's Fly button, starts from where the target holds the avatar.
    if (avatar.info & AGENT_FLYING) {
      motion.held = null
      motion.upFrom = null
      enter(world, motion, 'fly')
      motion.floor = avatar.position.z
      setState(world, avatar, 'Hovering')
    }
  }
  if (motion.held === 'up') {
    // Turning keys turn an avatar a worn move target holds up; the others act once it falls.
    motion.velocity = { x: 0, y: 0, z: 0 }
    turn(world, avatar, motion, dt)
    report(world, avatar, motion)
    return
  }
  if (keys.has('up') && !motion.upHeld) pressed.add('up')
  motion.upHeld = keys.has('up')
  motion.lastPace = motion.pace
  motion.pace = 1
  if (onItsFeet(avatar, motion)) ride(world, avatar, motion, dt)
  else { motion.lag = 0; motion.carry = 0; motion.drift = { x: 0, y: 0 }; motion.pushed = false }
  if (avatar.info & AGENT_FLYING) fly(world, avatar, motion, keys, dt)
  else walk(world, avatar, motion, keys, pressed, dt)
  turn(world, avatar, motion, dt)
  settleTurn(world, avatar, motion)
  report(world, avatar, motion)
  if (!onItsFeet(avatar, motion)) grounds.delete(avatar)
  else if (!grounds.get(avatar)?.keyframed) lookDown(world, avatar)
}

/** Show the avatar's velocity, and tell worn objects when it sets off or comes to rest. */
function report(world: World, avatar: WorldAvatar, motion: Motion): void {
  const v = motion.velocity, shoved = scaled(shoveVelocity(world, motion), motion.pace)
  avatar.velocity = { x: v.x * motion.pace + shoved.x + motion.drift.x, y: v.y * motion.pace + shoved.y + motion.drift.y, z: v.z + motion.carry }
  settle(world, avatar, motion)
}

function onItsFeet(avatar: WorldAvatar, motion: Motion) {
  return !(avatar.info & (AGENT_FLYING | AGENT_IN_AIR)) && !motion.drop && motion.phase !== 'jump' && motion.phase !== 'fall' &&
    motion.phase !== 'fly' && motion.phase !== 'takeOff'
}

function primOf(world: World, key: string) {
  for (const linkset of world.linksets) {
    if (linkset.dead || linkset.attachment) continue
    const prim = linkset.prims.find(p => p.key === key)
    if (prim) return prim
  }
  return undefined
}

const height = (prim: Prim) => prim.regionPosition().z
const rootPosition = (prim: Prim) => prim.linkset?.prims[0]?.params.position
const placed = (prim: Prim, top: number, rising?: number): Floor => {
  const motion = prim.linkset?.prims[0]?.keyframedMotion ?? undefined
  return { prim, linkset: prim.linkset, z: height(prim), root: rootPosition(prim), top, rising, motion, carried: motion?.carried }
}
/** How far keyframed motion moved the floor's object since the avatar looked. */
const carriedBy = (f: Floor): Vector => {
  const motion = f.prim.linkset?.prims[0]?.keyframedMotion
  if (!motion) return { x: 0, y: 0, z: 0 }
  const was = f.motion === motion && f.carried || { x: 0, y: 0, z: 0 }
  return { x: motion.carried.x - was.x, y: motion.carried.y - was.y, z: motion.carried.z - was.z }
}
/** Whether the floor's object moved or went since the avatar looked, or the prim left it. */
const shifted = (f: Floor) => {
  const now = rootPosition(f.prim), was = f.root
  return f.prim.linkset !== f.linkset || !!f.linkset?.dead || !now || !was || now.x !== was.x || now.y !== was.y || now.z !== was.z
}
const keyframed = (floors: readonly Floor[]) => floors.some(f => f.prim.linkset?.prims[0]?.keyframedMotion?.playing)
const rose = (floors: readonly Floor[]) => Math.max(-Infinity, ...floors.map(f => height(f.prim) - f.z))

/**
 * Remember the floor under an avatar on its feet before `prim` moves, unless it already stands on
 * it. Whether the prim may carry the avatar.
 */
export function noteFloor(world: World, avatar: WorldAvatar, prim: Prim) {
  const linkset = prim.linkset!
  if (linkset.dead || linkset.attachment || linkset.region !== avatar.region) return false
  if (avatar.info & (AGENT_SITTING | AGENT_FLYING | AGENT_IN_AIR) || world.landing(avatar)) return false
  const motion = motions.get(avatar)
  if (motion && !onItsFeet(avatar, motion)) return false
  const ground = grounds.get(avatar)
  const root = prim === linkset.prims[0]
  const underIt = ground?.floors.some(f => f.prim === prim || root && f.prim.linkset === linkset)
  if (underIt) ground!.touched = true
  if (ground?.noted && ground.floors.length || underIt) return true
  // Moving the root moves every prim in the object. An avatar outside a prim's bounds, whichever way
  // it is turned, plus its own height, can't be standing on it.
  const near = (p: Prim) => {
    const at = p.regionPosition(), { x, y, z } = p.params.size, reach = Math.hypot(x, y, z) / 2
    return Math.hypot(at.x - avatar.position.x, at.y - avatar.position.y) <= reach &&
      Math.abs(at.z - avatar.position.z) <= reach + STANDING_OFFSET + PUSH_REACH
  }
  if (!(root ? linkset.prims.some(near) : near(prim))) return false
  if (!ground?.keyframed) {
    lookDown(world, avatar)
    const looked = grounds.get(avatar)!
    looked.noted = true
    if (looked.floors.some(f => f.prim === prim || root && f.prim.linkset === linkset)) looked.touched = true
  }
  return true
}

/** Remember the prims the avatar stands on, or is pushed out of. */
function lookDown(world: World, avatar: WorldAvatar) {
  const p = avatar.position
  const before = grounds.get(avatar)
  const floor = world.floorUnder(avatar.region, p, STANDING_OFFSET + PUSH_REACH)
  const known = floor.prims.some(key => before?.floors.some(f => f.prim.key === key))
  const on = floor.z - p.z > -0.05 && (floor.z - p.z < 0.05 || known)
  const prims = on ? floor.prims.flatMap(key => primOf(world, key) ?? []) : []
  const floors = prims.map(prim => placed(prim, floor.z))
  const carried = keyframed(floors)
  grounds.set(avatar, {
    floors, keyframed: carried, speed: carried && known ? before!.speed : 0, from: p,
  })
}

function lift(avatar: WorldAvatar, dz: number) {
  moveWearerQuietly(() => { avatar.position = { ...avatar.position, z: avatar.position.z + dz } })
}

/**
 * Push the avatar back out of a floor stepped up into it, or let it fall once that leaves it in the
 * air, or once a floor it stands still on stops holding it up.
 */
function ride(world: World, avatar: WorldAvatar, motion: Motion, dt: number) {
  const ground = grounds.get(avatar)
  const pushed = motion.lag > 0
  motion.carry = ground?.keyframed ? ground.speed : 0
  motion.drift = ground?.keyframed && ground.drift || { x: 0, y: 0 }
  motion.lag = 0
  motion.pushed = false
  if (!ground?.floors.length || ground.keyframed) return
  const floor = world.floorUnder(avatar.region, avatar.position, STANDING_OFFSET + PUSH_REACH)
  const gap = floor.z - avatar.position.z
  if (gap > 1e-5 && (pushed || rose(ground.floors) > 0) && floor.prims.some(key => ground.floors.some(f => f.prim.key === key))) {
    let rise = Math.min(gap * (1 - Math.exp(-PUSH_RATE * dt)), PUSH_SPEED * dt)
    if (gap - rise < 1e-3) rise = gap
    motion.lag = gap - rise
    motion.pushed = true
    lift(avatar, rise)
  } else if (rose(ground.floors) > 0 && -gap > 0.05 || (still(motion) || landing(motion)) && gap < -1e-3 && ground.from === avatar.position) {
    sink(world, motion, 0)
  }
}

/** Start a fall as the floor drops away under an avatar on its feet. */
function sink(world: World, motion: Motion, vz: number, thrown = false) {
  motion.drop = { since: world.clock.now, vz, atRest: still(motion), ...thrown && { thrown } }
  if (!motion.moving && !motion.announced) motion.sank = true
}

/** Whether the avatar stands or crouches in place, rather than walking or slowing to a stop. */
function still(motion: Motion) {
  return motion.phase === 'idle' || motion.phase === 'crouch' && !motion.velocity.x && !motion.velocity.y
}

function drifting(motion: Motion) {
  return motion.drift.x !== 0 || motion.drift.y !== 0
}

function landing(motion: Motion) {
  return motion.phase === 'land' || motion.phase === 'softLand' || motion.phase === 'standUp'
}

/** Keep a motion ticking, starting it at the current time if it isn't. */
function wake(world: World, avatar: WorldAvatar) {
  const motion = motionOf(avatar, world.clock.now)
  if (motion.ticking) return motion
  motion.ticking = world.clock.scheduleTask(presence(world, avatar), world.clock.now, () => {
    motion.ticking = null
    startTicking(world, avatar, motion, true)
  })
  return motion
}

/**
 * Follow the prims an avatar on its feet stands on, whenever the clock moves and after each script
 * runs. Keyframed motion carries the avatar up, down and across with them at once, on the highest of
 * them still under it or on whatever else holds it higher; once a rise stops, or the floors are gone
 * from under the avatar, it goes on at the speed it was carried at. An avatar that isn't moving wakes
 * once its floor's root moves, its floor goes, or a change to its floor leaves it standing lower, to
 * be pushed out of it frame by frame or to fall. A child prim raised through a standing avatar
 * leaves it where it was.
 */
export function watchFloor(world: World, avatar: WorldAvatar) {
  if (avatar.info & (AGENT_SITTING | AGENT_FLYING | AGENT_IN_AIR) || world.landing(avatar)) return
  const motion = motions.get(avatar)
  if (motion && !onItsFeet(avatar, motion)) return
  const before = grounds.get(avatar)
  if (before?.from !== avatar.position) lookDown(world, avatar)
  const looked = grounds.get(avatar)!
  // A walker whose keyframed floor stopped since it last moved goes on up at the speed it was carried at.
  const ground = before?.keyframed && !looked.keyframed && looked.floors.some(f => before.floors.some(b => b.prim === f.prim)) ? before : looked
  ground.noted = false
  const touched = ground.touched
  ground.touched = false
  const now = world.clock.now
  const alive = ground.floors.filter(f => f.prim.linkset && !f.prim.linkset.dead && f.prim.linkset.region === avatar.region)
  const keyframes = (f: Floor) => f.prim.linkset?.prims[0]?.keyframedMotion
  if (!ground.keyframed && !alive.some(f => keyframes(f)?.playing || keyframes(f)?.placedAt === now)) {
    // A floor that moved, or that changed and now holds the avatar lower, wakes it to be pushed out or to fall.
    const lower = () => world.floorUnder(avatar.region, avatar.position, STANDING_OFFSET + PUSH_REACH).z < avatar.position.z - 1e-3
    if (!motion?.ticking && (ground.floors.some(shifted) || touched && rose(ground.floors) <= 0 && lower())) wake(world, avatar)
    return
  }
  // The avatar stays on the floors it stood on while they are under it, at the highest one's top,
  // unless something else under it holds it higher.
  const reached = (f: Floor) => f.top + height(f.prim) - f.z
  // Keyframed motion carries the avatar across with the floor it stands on, though not round as it turns.
  const riding = alive.reduce<Floor | undefined>((best, f) => !best || reached(f) > reached(best) ? f : best, undefined)
  // Only the motion's own travel carries it; a floor moved away by other means leaves it behind.
  const by = riding && carriedBy(riding)
  if (by && (by.x || by.y)) {
    const p = avatar.position
    const x = Math.min(255.999, Math.max(0, p.x + by.x)), y = Math.min(255.999, Math.max(0, p.y + by.y))
    moveWearerQuietly(() => { avatar.position = { x, y, z: p.z } })
  }
  const beneath = world.primsBeneath(avatar.region, avatar.position, Math.max(avatar.position.z, ...alive.map(reached)))
  const floors = alive.filter(f => beneath.has(f.prim.key))
  const support = world.floorUnder(avatar.region, avatar.position, STANDING_OFFSET + PUSH_REACH)
  const leave = (speed: number) => {
    grounds.delete(avatar)
    // A rise that stops throws the avatar on up; a floor that leaves it in the air on the way down
    // leaves it falling from the speed it was carried at.
    if (speed <= 0 && support.z >= avatar.position.z - 1e-3) return
    // The throw's frames start with it, however the clock reached this moment.
    const thrown = motionOf(avatar, now)
    thrown.ticking?.()
    thrown.at = now
    if (speed > 0) thrown.drop = { since: now, vz: speed }
    else sink(world, thrown, Math.min(0, speed, ground.speed))
    scheduleTick(world, avatar, thrown)
  }
  if (!floors.length) return leave(ground.speed)
  const tops = floors.map(reached)
  let top = Math.max(...tops)
  const highest = floors[tops.indexOf(top)]!
  // A floor moved further down than its motion took it since the avatar looked was lowered, and
  // the avatar falls as from a lowered floor.
  const travel = Math.max(0, ...floors.map(f => -carriedBy(f).z))
  if (avatar.position.z - top > travel + 1e-3 && !motion?.lift) {
    grounds.set(avatar, { ...ground, keyframed: false, speed: 0, from: avatar.position })
    wake(world, avatar)
    return
  }
  // Something fixed the avatar already stands at holds it as its floor sinks; one higher up doesn't.
  const held = support.z > top + 1e-3 && support.z <= avatar.position.z + 1e-3
  if (held) top = support.z
  // Motion carries the avatar up or down with its floor, but not down while it steps up off it.
  if (top > avatar.position.z || top < avatar.position.z && !motion?.lift) lift(avatar, top - avatar.position.z)
  // Once a rise stops, the avatar leaves at the speed the motion last rose at. A floor that doesn't
  // hold the avatar carries it at no speed.
  const speed = held || top < avatar.position.z - 1e-3 ? 0 : keyframes(highest)?.rising ?? highest.rising ?? ground.speed
  if (!floors.some(f => keyframes(f)?.playing)) return leave(speed)
  const kept = floors.map((f, i) => placed(f.prim, tops[i]!, keyframes(f)?.rising ?? f.rising))
  if (held) kept.push(...support.prims.filter(key => !kept.some(f => f.prim.key === key)).flatMap(key => primOf(world, key) ?? []).map(prim => placed(prim, support.z, 0)))
  const across = riding && keyframes(riding)
  const drift = !held && across?.playing ? across.across : { x: 0, y: 0 }
  grounds.set(avatar, { floors: kept, keyframed: true, speed, from: avatar.position, drift })
  const carried = wake(world, avatar)
  // The avatar moves at the floor's speed from the moment it is carried, before its next frame.
  if (carried.carry !== speed || carried.drift.x !== drift.x || carried.drift.y !== drift.y) {
    carried.carry = speed
    carried.drift = drift
    const v = carried.velocity
    avatar.velocity = { x: v.x * carried.pace + drift.x, y: v.y * carried.pace + drift.y, z: v.z + speed }
    settle(world, avatar, carried)
  }
}

function elapsed(world: World, motion: Motion): number {
  return world.clock.now - motion.since
}

function move(world: World, avatar: WorldAvatar, motion: Motion, delta: Vector, floor: number | null): void {
  if (!delta.x && !delta.y && !delta.z) return
  const p = avatar.position
  const x = Math.min(255.999, Math.max(0, p.x + delta.x)), y = Math.min(255.999, Math.max(0, p.y + delta.y))
  // The region edge stops the avatar.
  if (x !== p.x + delta.x) motion.velocity = { ...motion.velocity, x: 0 }
  if (y !== p.y + delta.y) motion.velocity = { ...motion.velocity, y: 0 }
  let z = p.z + delta.z
  // An avatar on the ground keeps its height above it; one on something else keeps its height.
  if (floor === null && onTerrain(world, avatar)) z += world.standingHeight(avatar.region, { x, y, z }) - world.standingHeight(avatar.region, p)
  moveWearerQuietly(() => { avatar.position = { x, y, z } })
}

function groundSpeed(avatar: WorldAvatar): number {
  return avatar.info & AGENT_ALWAYS_RUN ? RUN_SPEED : WALK_SPEED
}

function onTerrain(world: World, avatar: WorldAvatar): boolean {
  return Math.abs(avatar.position.z - world.standingHeight(avatar.region, avatar.position)) < 0.05
}

function scaled(v: Vector, by: number): Vector {
  return { x: v.x * by, y: v.y * by, z: v.z * by }
}

function walk(world: World, avatar: WorldAvatar, motion: Motion, keys: Set<MovementKey>, pressed: Set<MovementKey>, dt: number): void {
  const phase = motion.phase
  if (phase === 'fly' || phase === 'takeOff') enter(world, motion, 'idle')
  const dir = direction(avatar, keys)
  const moving = !!(dir.x || dir.y)
  if (moving) motion.walkKeys = new Set(keys)
  if (phase === 'jump' || phase === 'fall') return airborne(world, avatar, motion, dir, dt)
  if (phase === 'preJump') {
    // Getting ready to jump, the avatar walks on with a direction key held, and keeps its speed without one.
    if (moving) motion.velocity = scaled(dir, groundSpeed(avatar))
    // Up held through the start of a jump flies, as the viewer's automatic flight does.
    const tryFly = keys.has('up') && !motion.flyTried && elapsed(world, motion) >= HOLD_UP_TO_FLY_MS
    if (tryFly) motion.flyTried = true
    if (tryFly && world.attemptAvatarMovement(avatar, 'fly').allowed) {
      enter(world, motion, 'fly')
      setState(world, avatar, 'Hovering Up')
      return fly(world, avatar, motion, keys, dt)
    }
    if (elapsed(world, motion) < PRE_JUMP_MS) {
      // Getting ready over an edge, it falls still reading "PreJumping".
      motion.climb = 0
      footstep(world, avatar, motion, scaled({ ...motion.velocity, z: 0 }, dt), dt)
      motion.velocity = { x: motion.velocity.x, y: motion.velocity.y, z: motion.drop?.vz ?? motion.climb }
      return
    }
    const falling = motion.drop?.vz ?? 0
    enter(world, motion, 'jump')
    // A jump from the terrain or a solid object, partway up a step, pushed up by a floor or from a fall off one, lands
    // on what is under it; one from anything else lands back at its height. A jump while falling adds to the fall's speed.
    motion.floor = falling || motion.lift > 0 || motion.lag > 0 || Math.abs(avatar.position.z - world.floorHeight(avatar.region, avatar.position)) < 0.05 ? null : avatar.position.z
    motion.lift = 0
    // A jump up an object's surface leaves at the climb's slowed pace.
    motion.velocity = { x: motion.velocity.x * motion.lastPace, y: motion.velocity.y * motion.lastPace, z: falling + JUMP_SPEED }
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Jumping')
    return airborne(world, avatar, motion, dir, dt)
  }
  if (phase === 'land' || phase === 'softLand' || phase === 'standUp') {
    const ms = phase === 'land' ? (motion.fellOff ? TOUCH_DOWN_MS : LANDING_MS) : phase === 'softLand' ? SOFT_LANDING_MS : STAND_UP_MS
    // A floor gone from under a landing avatar drops it: "Landing" gives way to the drop, while a
    // softer landing plays on as it falls.
    if (phase === 'land' && motion.drop) {
      enter(world, motion, 'idle')
      setState(world, avatar, 'Standing')
      return onFoot(world, avatar, motion, keys, pressed, dir, dt)
    }
    if (elapsed(world, motion) < ms) {
      if (motion.drop) {
        footstep(world, avatar, motion, { x: 0, y: 0, z: 0 }, dt)
        motion.velocity = { x: 0, y: 0, z: motion.drop?.vz ?? 0 }
      }
      return
    }
    if (phase === 'land' && motion.fellOff && !moving && !(keys.has('down') && !motion.downIgnored)) {
      enter(world, motion, 'landed')
      setFlags(avatar, AGENT_WALKING, 0)
      setState(world, avatar, 'Walking')
      return
    }
    enter(world, motion, 'idle')
    setState(world, avatar, 'Standing')
  }
  if (phase === 'landed') {
    if (!moving && !pressed.size && elapsed(world, motion) < LANDED_MS) return
    enter(world, motion, 'idle')
    setFlags(avatar, 0, AGENT_WALKING)
    setState(world, avatar, 'Standing')
  }
  onFoot(world, avatar, motion, keys, pressed, dir, dt)
}

/** Walk, crouch or slow to a stop on the floor, or as the floor drops away under the walker. */
function onFoot(world: World, avatar: WorldAvatar, motion: Motion, keys: Set<MovementKey>, pressed: Set<MovementKey>, dir: Vector, dt: number): void {
  const moving = !!(dir.x || dir.y)
  const drop = motion.drop
  // In the air the ground's states and flags give way to the fall's.
  const airAfter = drop?.atRest ? AT_REST_STRIDING_AFTER_MS : STRIDING_AFTER_MS
  const aloft = !!drop && world.clock.now - drop.since >= airAfter
  const show = (state: AnimationState) => { if (!aloft) setState(world, avatar, state) }
  const flags = (on: number, off: number) => { if (!aloft) setFlags(avatar, on, off) }
  const claim = () => { if (!aloft) takeOver(world, avatar) }
  if (!keys.has('down')) motion.downIgnored = false
  else if (aloft) motion.downIgnored = true
  const down = keys.has('down') && !motion.downIgnored
  // A push across fades on, unless the avatar's own keys move it: then it lasts a frame.
  if (moving && !motion.shove?.brief) motion.shove = null
  const across = shoveStep(world, motion, dt)
  if (motion.shove?.brief && world.clock.now - motion.shove.since >= FRAME_MS) motion.shove = null
  let stepped = false
  const step = (delta: Vector) => {
    stepped = true
    footstep(world, avatar, motion, { x: delta.x + across.x, y: delta.y + across.y, z: delta.z }, dt)
  }
  const ground = (): void => {
    if (!drop && pressed.has('up') && world.attemptAvatarMovement(avatar, 'jump').allowed) {
      takeOver(world, avatar)
      enter(world, motion, 'preJump')
      motion.flyTried = false
      motion.velocity = moving ? scaled(dir, groundSpeed(avatar)) : { x: motion.velocity.x, y: motion.velocity.y, z: 0 }
      setFlags(avatar, 0, AGENT_WALKING | AGENT_CROUCHING)
      setState(world, avatar, 'PreJumping')
      return
    }
    if (down) {
      claim()
      if (motion.phase !== 'crouch') { enter(world, motion, 'crouch'); motion.crouchMoving = null }
      if (!moving) {
        motion.crouchMoving = null
        motion.velocity = { x: 0, y: 0, z: 0 }
        flags(AGENT_CROUCHING, AGENT_WALKING)
        show('Crouching')
        return
      }
      motion.crouchMoving ??= world.clock.now
      const crept = world.clock.now - motion.crouchMoving
      if (crept < CROUCH_WALK_AFTER_MS) {
        motion.velocity = scaled(dir, CROUCH_CREEP * crept / 1000)
        flags(AGENT_CROUCHING, AGENT_WALKING)
        show('Crouching')
      } else {
        motion.velocity = scaled(dir, CROUCH_WALK_SPEED)
        flags(AGENT_CROUCHING | AGENT_WALKING, 0)
        show('CrouchWalking')
      }
      step(scaled(motion.velocity, dt))
      return
    }
    if (moving) {
      claim()
      if (motion.phase !== 'walk') {
        const forward = !keys.has('back') && !keys.has('left') && !keys.has('right')
        if (forward && motion.settling?.kind === 'back' && !motion.settleShown) motion.carried = motion.settling.sign
        enter(world, motion, 'walk')
      }
      motion.velocity = scaled(dir, groundSpeed(avatar))
      flags(AGENT_WALKING, AGENT_CROUCHING)
      step(scaled(motion.velocity, dt))
      show(walkState(world, avatar, motion))
      return
    }
    if (motion.phase === 'walk' || motion.phase === 'crouch' && (motion.velocity.x || motion.velocity.y)) {
      enter(world, motion, 'stop')
      motion.settling = settlingOf(motion.walkKeys, motion.carried)
      motion.settleAt = world.clock.now
      motion.carried = 0
      motion.stopFrom = { x: motion.velocity.x, y: motion.velocity.y, z: 0 }
      flags(AGENT_WALKING, AGENT_CROUCHING)
      show('Walking')
    } else if (motion.phase === 'crouch') {
      enter(world, motion, 'idle')
      flags(0, AGENT_CROUCHING | AGENT_WALKING)
      show('Standing')
      return
    }
    if (motion.phase === 'stop') {
      const t = elapsed(world, motion)
      // The walker slows evenly to rest.
      const before = Math.max(0, 1 - (t - dt * 1000) / STOP_MS), after = Math.max(0, 1 - t / STOP_MS)
      step(scaled(motion.stopFrom, (before + after) / 2 * dt))
      if (t < STOP_MS) {
        motion.velocity = scaled(motion.stopFrom, after)
        return
      }
      enter(world, motion, 'idle')
      motion.velocity = { x: 0, y: 0, z: 0 }
      motion.climb = 0
      // Coming to rest over an edge, it reads "Walking" until it lands.
      if (motion.drop) return
      flags(0, AGENT_WALKING)
      show('Standing')
    }
  }
  motion.climb = 0
  ground()
  if (motion.phase === 'preJump') return
  // A step-up cut short with nothing carrying it on falls back to the floor.
  if ((motion.drop || motion.lift > 0 || across.x || across.y) && !stepped) step({ x: 0, y: 0, z: 0 })
  const shove = motion.shove
  if (shove && motion.phase === 'idle' && !motion.drop) {
    // A standing avatar slid by a push reads "Walking" near the end of the slide, one that was
    // turning all the way, and the turn shows again once it stops.
    const over = world.clock.now - shove.since >= SHOVE_MS
    if (over || shove.turning || world.clock.now - shove.began >= SHOVE_WALKING_MS) {
      setFlags(avatar, over ? 0 : AGENT_WALKING, over ? AGENT_WALKING : 0)
      setState(world, avatar, over ? 'Standing' : 'Walking')
    }
  }
  if (shove && world.clock.now - shove.since >= SHOVE_MS) motion.shove = null
  motion.velocity = { x: motion.velocity.x, y: motion.velocity.y, z: motion.drop ? motion.drop.vz : motion.climb }
  if (!motion.drop) {
    // Landed before it read "Falling Down": it walks on, slows or stands as on the ground.
    if (drop && (aloft || motion.phase === 'idle')) groundAgain(world, avatar, motion)
    return
  }
  const t = world.clock.now - motion.drop.since
  if (t >= FALLING_DOWN_AFTER_MS) {
    const v = motion.velocity
    const thrown = !!motion.drop.thrown
    enter(world, motion, 'fall')
    motion.floor = null
    motion.fellOff = !thrown
    motion.velocity = v
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Falling Down')
  } else if (t >= airAfter) {
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Striding')
  }
}

function walkState(world: World, avatar: WorldAvatar, motion: Motion): AnimationState {
  return avatar.info & AGENT_ALWAYS_RUN && elapsed(world, motion) >= RUNNING_AFTER_MS && !motion.steep ? 'Running' : 'Walking'
}

/** Show the ground's state again after a fall that ended while it read "Striding". */
function groundAgain(world: World, avatar: WorldAvatar, motion: Motion): void {
  if (motion.phase === 'walk' || motion.phase === 'stop') {
    setFlags(avatar, AGENT_WALKING, AGENT_IN_AIR | AGENT_CROUCHING)
    setState(world, avatar, motion.phase === 'walk' ? walkState(world, avatar, motion) : 'Walking')
  } else {
    setFlags(avatar, 0, AGENT_IN_AIR | AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Standing')
  }
}

/**
 * Move a walker across by `delta` on its floor. On the terrain or a solid object it keeps to the
 * floor up any rise of the terrain, up an object's surface no steeper than STEEPEST_CLIMB (slowing
 * as CLIMB_SPEEDS sets), straight up onto an object's top up to STEP_HEIGHT above its feet, and
 * down where that takes at most FOLLOW_DOWN_SPEED, and falls where the floor drops away faster; an
 * avatar standing anywhere else keeps its height.
 */
function footstep(world: World, avatar: WorldAvatar, motion: Motion, delta: Vector, dt: number): void {
  // No time passing leaves a step partway up where it is.
  if (!dt && motion.lift > 0) return
  const p = avatar.position
  let x = Math.min(255.999, Math.max(0, p.x + delta.x)), y = Math.min(255.999, Math.max(0, p.y + delta.y))
  // The region edge stops the avatar, and what is left of a push that way.
  const stopX = x !== p.x + delta.x, stopY = y !== p.y + delta.y
  if (stopX) motion.velocity = { ...motion.velocity, x: 0 }
  if (stopY) motion.velocity = { ...motion.velocity, y: 0 }
  const shove = motion.shove
  if (shove && (stopX || stopY)) {
    const from = { x: stopX ? 0 : shove.from.x, y: stopY ? 0 : shove.from.y, z: 0 }
    // A slide the edge stops ends as one that ran its course, so it reads its ground state again.
    motion.shove = from.x || from.y ? { ...shove, from } : { ...shove, from, since: world.clock.now - SHOVE_MS }
  }
  let z = p.z
  let footed = false
  motion.pace = 1
  motion.steep = false
  if (followsFloor(world, avatar)) {
    const gait = motion.phase === 'crouch' ? 'crouch' : avatar.info & AGENT_ALWAYS_RUN ? 'run' : 'walk'
    const limit = STEEPEST_CLIMB[gait] * Math.PI / 180
    const rise = (n: Vector, across: number) => across * Math.sqrt(1 - n.z * n.z) / n.z
    const across = Math.hypot(x - p.x, y - p.y)
    // The walker walks on the top of a floor that rose into it, still lagging below by `lag`, and a
    // floor that rose under it partway up a step lifts it with it.
    const lag = motion.lag
    const { z: under, normal: standingOn } = world.floorUnder(avatar.region, p, 0.1 + across)
    const base = Math.max(p.z + lag, under + motion.lift)
    motion.lift = 0
    // Look from as high as the steepest climb rises over the step, taking a surface that rises from
    // the feet no steeper than that, or anything up to STEP_HEIGHT.
    const floor = (tx: number, ty: number) => {
      const across = Math.hypot(tx - p.x, ty - p.y)
      return world.floorUnder(avatar.region, { x: tx, y: ty, z: base }, Math.max(STEP_HEIGHT, across * Math.tan(limit)) + 0.01, (n, top) =>
        n.z > Math.cos(limit) - 1e-6 && (top - base <= STEP_HEIGHT + 1e-3 || top - base <= rise(n, across) + 1e-3))
    }
    const rising = (f: ReturnType<typeof floor>) => f.normal && f.z - base > 1e-5 && f.normal.z < 1 ? f.normal : null
    let ahead = floor(x, y)
    // The slope comes from just ahead of the feet, so a step past the top of a climb doesn't miss it.
    const near = across > 0.01 ? rising(floor(p.x + (x - p.x) * 0.01 / across, p.y + (y - p.y) * 0.01 / across)) : null
    const up = across ? near ?? rising(ahead) : null
    if (up) {
      const slope = Math.acos(up.z)
      // Across the fall line the path rises less steeply than the surface.
      const path = Math.atan2(-(up.x * (x - p.x) + up.y * (y - p.y)) / across, up.z)
      motion.pace = climbSpeed(gait, slope) / climbSpeed(gait, 0) * Math.cos(path)
      motion.steep = slope * 180 / Math.PI >= RUN_READS_WALKING
      x = p.x + (x - p.x) * motion.pace
      y = p.y + (y - p.y) * motion.pace
      ahead = floor(x, y)
    }
    let next = ahead.z
    // An object's top reads a few micrometres off in single precision; that keeps the height.
    if (Math.abs(next - p.z - lag) < 1e-5) next = p.z + lag
    // Up a step the walker rises in place, while a key pushes it on; coasting, it drops back.
    const along = (n: Vector) => Math.max(0, -(n.x * (x - p.x) + n.y * (y - p.y)) / n.z)
    const slopes = [ahead.normal, up, standingOn].map(n => n ? along(n) : 0)
    if (ahead.normal && next - base > Math.max(...slopes) + 1e-3) {
      next = motion.phase === 'stop' ? under : Math.min(next, base + STEP_RISE_SPEED * dt)
      motion.lift = next - under
      x = p.x
      y = p.y
      motion.pace = 0
      motion.steep = true
    }
    // A step that goes nowhere settles onto the floor it already stands on.
    if (next >= p.z + lag - FOLLOW_DOWN_SPEED * dt || x === p.x && y === p.y && p.z + lag - next < 0.05) {
      z = next - lag
      footed = true
      motion.climb = dt ? (z - p.z) / dt : 0
    } else {
      motion.drop = { since: world.clock.now, vz: 0 }
    }
  }
  const drop = motion.drop
  if (drop) {
    const vz = drop.vz - GRAVITY * dt
    z = p.z + (drop.vz + vz) / 2 * dt
    drop.vz = vz
    const floor = world.floorHeight(avatar.region, { x, y, z: p.z })
    // A throw up leaves the floor before it can land on it, unless the floor rises faster.
    if (z <= floor && (vz <= 0 || floor > p.z)) {
      z = floor
      footed = true
      motion.drop = null
    }
  }
  if (x !== p.x || y !== p.y || z !== p.z) moveWearerQuietly(() => { avatar.position = { x, y, z } })
  motion.footing = footed ? avatar.position : null
}

/** A jump or a fall: gravity until the avatar is back on its floor. */
function airborne(world: World, avatar: WorldAvatar, motion: Motion, dir: Vector, dt: number): void {
  const steering = !!(dir.x || dir.y)
  const [top, tau] = motion.fellOff ? [FALL_AIR_SPEED, FALL_AIR_TAU] : [AIR_SPEED, AIR_TAU]
  const v = steering
    ? { x: approach(motion.velocity.x, dir.x * top, dt, tau), y: approach(motion.velocity.y, dir.y * top, dt, tau), z: motion.velocity.z }
    : motion.velocity
  const vz = v.z - GRAVITY * dt
  const p = avatar.position
  const floor = motion.floor ?? world.floorHeight(avatar.region, { x: p.x + v.x * dt, y: p.y + v.y * dt, z: p.z })
  const z = p.z + (v.z + vz) / 2 * dt
  motion.velocity = { x: v.x, y: v.y, z: vz }
  if (z > floor || vz > 0) {
    move(world, avatar, motion, { x: v.x * dt, y: v.y * dt, z: z - p.z }, floor)
    return
  }
  move(world, avatar, motion, { x: v.x * dt, y: v.y * dt, z: floor - p.z }, floor)
  const speed = -vz
  const hard = speed >= HARD_LANDING_SPEED, soft = !hard && speed >= SOFT_LANDING_SPEED
  if (!hard && !soft && steering && !motion.fellOff) {
    // A jump that lands with a direction key held walks on at once.
    enter(world, motion, 'walk')
    motion.floor = null
    motion.velocity = scaled(dir, groundSpeed(avatar))
    setFlags(avatar, AGENT_WALKING, AGENT_IN_AIR)
    setState(world, avatar, 'Walking')
    return
  }
  enter(world, motion, hard ? 'standUp' : soft ? 'softLand' : 'land')
  motion.floor = null
  motion.velocity = { x: 0, y: 0, z: 0 }
  setFlags(avatar, 0, AGENT_IN_AIR | AGENT_WALKING)
  setState(world, avatar, hard ? 'Standing Up' : soft ? 'Soft Landing' : 'Landing')
}

/** Whether a walker keeps to the floor under it, rather than keeping its height or falling. */
export function followsFloor(world: World, avatar: WorldAvatar) {
  const motion = motions.get(avatar), p = avatar.position
  return !motion?.drop && (p === motion?.footing || !!motion?.lag || Math.abs(p.z - world.floorHeight(avatar.region, p)) < 0.05)
}

/** How fast a walker falling off an edge is falling, or null if it isn't. */
export function fallSpeed(avatar: WorldAvatar) {
  return motions.get(avatar)?.drop?.vz ?? null
}

/**
 * Where a walker heading along `dir` would stand on reaching `at` (from about `at.z`), and how much of
 * its pace across it keeps there, for walkAvatar to judge its coast.
 */
export function climbPace(world: World, avatar: WorldAvatar, at: Vector, dir: { x: number, y: number }, across = 0) {
  const gait = avatar.info & AGENT_ALWAYS_RUN ? 'run' : 'walk'
  const limit = STEEPEST_CLIMB[gait] * Math.PI / 180
  // As a step does, it reaches as high as the steepest climb rises over `across`.
  const { z, normal } = world.floorUnder(avatar.region, at, Math.max(STEP_HEIGHT, across * Math.tan(limit)) + 0.01, (n, top) =>
    n.z > Math.cos(limit) - 1e-6 && (top - at.z <= STEP_HEIGHT + 1e-3 || top - at.z <= across * Math.sqrt(1 - n.z * n.z) / n.z + 1e-3))
  const length = Math.hypot(dir.x, dir.y)
  const object = !!normal
  if (!normal || normal.z >= 1 || !length) return { z, object, pace: 1, rise: 0 }
  const path = Math.atan2(-(normal.x * dir.x + normal.y * dir.y) / length, normal.z)
  if (path <= 0) return { z, object, pace: 1, rise: 0 }
  return { z, object, pace: climbSpeed(gait, Math.acos(normal.z)) / climbSpeed(gait, 0) * Math.cos(path), rise: Math.tan(path) }
}

/** The walker's speed along an object's surface `slope` radians steep. */
function climbSpeed(gait: keyof typeof CLIMB_SPEEDS, slope: number): number {
  const table = CLIMB_SPEEDS[gait]
  const degrees = slope * 180 / Math.PI
  const i = table.findIndex(([d]) => d >= degrees)
  if (i < 0) return table.at(-1)![1]
  if (i === 0) return table[0][1]
  const [[d0, s0], [d1, s1]] = [table[i - 1]!, table[i]!]
  return s0 + (s1 - s0) * (degrees - d0) / (d1 - d0)
}

function approach(from: number, to: number, dt: number, tau: number): number {
  return to + (from - to) * Math.exp(-dt / tau)
}

function fly(world: World, avatar: WorldAvatar, motion: Motion, keys: Set<MovementKey>, dt: number): void {
  const up = keys.has('up') && !keys.has('down'), down = keys.has('down') && !keys.has('up')
  if (motion.phase !== 'fly' && motion.phase !== 'takeOff') {
    world.cancelLanding(avatar)
    enter(world, motion, 'fly')
  }
  const v = motion.velocity
  const dir = direction(avatar, keys)
  const steering = !!(dir.x || dir.y)
  const tau = steering ? FLY_TAU : COAST_TAU
  let vx = approach(v.x, dir.x * FLY_SPEED, dt, tau), vy = approach(v.y, dir.y * FLY_SPEED, dt, tau)
  if (!steering && Math.hypot(vx, vy) < REST_SPEED) { vx = 0; vy = 0 }
  let vz: number
  let dz: number
  const p = avatar.position
  const ground = world.floorHeight(avatar.region, {
    x: Math.min(255.999, Math.max(0, p.x + (v.x + vx) / 2 * dt)), y: Math.min(255.999, Math.max(0, p.y + (v.y + vy) / 2 * dt)), z: p.z,
  })
  if (motion.phase === 'takeOff' && !up && !down) {
    const base = motion.floor ?? avatar.position.z
    const t = elapsed(world, motion) / 1000
    const target = base + TAKE_OFF_HEIGHT * (1 - Math.exp(-t / TAKE_OFF_TAU))
    dz = target - avatar.position.z
    vz = dt ? dz / dt : v.z
    if (TAKE_OFF_HEIGHT * Math.exp(-t / TAKE_OFF_TAU) < 0.05) {
      dz = base + TAKE_OFF_HEIGHT - avatar.position.z
      vz = 0
      enter(world, motion, 'fly')
    }
  } else {
    if (motion.phase === 'takeOff') enter(world, motion, 'fly')
    vz = up ? approach(v.z, FLY_UP_SPEED, dt, FLY_UP_TAU) : down ? approach(v.z, -FLY_DOWN_SPEED, dt, FLY_DOWN_TAU) : approach(v.z, 0, dt, COAST_TAU)
    if (!up && !down && Math.abs(vz) < REST_SPEED) vz = 0
    dz = (v.z + vz) / 2 * dt
  }
  const z = Math.max(ground, avatar.position.z + dz)
  if (z === ground && vz < 0) vz = 0
  motion.velocity = { x: vx, y: vy, z: vz }
  move(world, avatar, motion, { x: (v.x + vx) / 2 * dt, y: (v.y + vy) / 2 * dt, z: z - avatar.position.z }, z)
  const speed = Math.hypot(vx, vy)
  motion.grounded = down && z === ground && speed < AUTO_LAND_BELOW ? motion.grounded ?? world.clock.now : null
  if (motion.grounded !== null && world.clock.now - motion.grounded >= AUTO_LAND_MS) {
    motion.grounded = null
    enter(world, motion, 'land')
    motion.velocity = { x: 0, y: 0, z: 0 }
    setFlags(avatar, 0, AGENT_FLYING | AGENT_IN_AIR | AGENT_WALKING)
    setState(world, avatar, 'Landing')
    return
  }
  const current = world.locomotion(avatar)
  let state: AnimationState
  if (motion.phase === 'takeOff') state = elapsed(world, motion) < TAKE_OFF_HOVER_UP_MS ? 'Hovering Up' : 'Hovering'
  else if (steering) state = speed >= FLYING_FAST || current === 'Flying' ? 'Flying' : up ? 'Hovering Up' : down ? 'Hovering Down' : 'FlyingSlow'
  else if (speed >= FLYING_SLOWS && current === 'Flying') state = 'Flying'
  else if (speed >= HOVER_BELOW && (current === 'Flying' || current === 'FlyingSlow')) state = 'FlyingSlow'
  else state = up ? 'Hovering Up' : down ? 'Hovering Down' : 'Hovering'
  setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
  setState(world, avatar, state)
}

/** Tell worn objects when the avatar sets off and comes to rest. */
function settle(world: World, avatar: WorldAvatar, motion: Motion): void {
  const { x, y, z } = motion.velocity
  // Turning in place counts as moving, and so does riding a floor up.
  const moving = !!(x || y || z) || motion.rotating || motion.carry !== 0 || drifting(motion) || motion.pushed || motion.shove !== null
  if (x || y || motion.rotating) motion.sank = false
  if (moving === motion.moving) return
  motion.moving = moving
  motion.movingTask?.()
  motion.movingTask = null
  // A move that ends before its moving_start is due, or starts again before its moving_end, tells nothing.
  if (moving === motion.announced) return
  const delay = motion.sank ? FRAME_MS : moving ? MOVING_START_MS : MOVING_END_MS
  motion.movingTask = world.clock.scheduleTask(presence(world, avatar), world.clock.now + delay, () => {
    motion.movingTask = null
    motion.announced = moving
    if (!moving) motion.sank = false
    tellWornMoving(world, avatar, moving ? 'moving_start' : 'moving_end')
  })
}

/**
 * Turn flying on or off for an avatar the way the simulator plays it out: from the ground it
 * takes off, and in the air without flying it falls.
 */
export function flyingChanged(world: World, avatar: WorldAvatar, flying: boolean): void {
  if (avatar.info & AGENT_SITTING || !world.avatars.includes(avatar)) return
  const motion = motionOf(avatar, world.clock.now)
  if (flying) {
    motion.held = null
    if (motion.phase === 'fly' || motion.phase === 'takeOff') return
    world.cancelLanding(avatar)
    const grounded = motion.phase !== 'jump' && motion.phase !== 'fall' && !motion.drop
    motion.downIgnored = false
    enter(world, motion, grounded ? 'takeOff' : 'fly')
    motion.floor = avatar.position.z
    if (grounded) motion.velocity = { x: 0, y: 0, z: 0 }
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, grounded ? 'Hovering Up' : 'Hovering')
  } else {
    // An avatar hovering after a sit, stand or teleport falls the way the world plays it out. One
    // that flew without moving, as one added flying does, falls from where it hovers.
    const hovering = motion.phase === 'idle' && !world.landing(avatar) &&
      avatar.position.z > world.floorHeight(avatar.region, avatar.position) + 0.05
    if (motion.phase !== 'fly' && motion.phase !== 'takeOff' && !hovering) return
    world.cancelLanding(avatar)
    startFall(world, avatar, motion, 0)
    // A worn move target pulling it holds it where it stops flying.
    if (wornTargetHolds(world, avatar)) wornPullHolds(world, avatar)
  }
  startTicking(world, avatar, motion)
}

/** Fall from where the avatar is, reading "Falling Down" from the start. */
function startFall(world: World, avatar: WorldAvatar, motion: Motion, off: number) {
  enter(world, motion, 'fall')
  motion.floor = null
  motion.velocity = { x: motion.velocity.x, y: motion.velocity.y, z: Math.min(0, motion.velocity.z) }
  setFlags(avatar, AGENT_IN_AIR, off)
  setState(world, avatar, 'Falling Down')
}

/**
 * @internal A worn move target moved or holds the avatar, which stood at `from` before, or which
 * it already held without `from`, and whether it starts holding it now. Once it takes the avatar
 * off its floor, catches it falling, or holds it anywhere in a world with placedAvatarsFall, it
 * holds the avatar up: more than HELD_UP_ABOVE above the floor it reads "Falling Down" in the air
 * until let go, wherever the target takes it then, and lower down it stands. An avatar a test
 * placed in the air keeps its height.
 */
export function wornPullHolds(world: World, avatar: WorldAvatar, from?: Vector) {
  if (avatar.info & (AGENT_SITTING | AGENT_FLYING)) return false
  const motion = motionOf(avatar, world.clock.now)
  const above = (p: Vector) => p.z - world.floorHeight(avatar.region, p)
  const height = above(avatar.position)
  // Held up, it stays held up wherever the target takes it until let go.
  // Give or take the rounding of single-precision positions.
  const held = motion.held === 'up' || height > HELD_UP_ABOVE + 1e-4 ? 'up' : height > SETTLES_WITHIN + 1e-4 ? 'stand' : height > 1e-3 ? 'near' : null
  // A sit and stand, or a teleport, in between puts an avatar still held up back in the air.
  if (held === motion.held && (held !== 'up' || motion.phase === 'fall' && avatar.info & AGENT_IN_AIR)) return false
  const stood = motion.stoodAt
  const taken = !from || above(from) <= 1e-3 || motion.phase === 'fall' ||
    !!stood && stood.x === from.x && stood.y === from.y && stood.z === from.z
  if (!motion.held && !taken && !world.placedAvatarsFall) return false
  const began = !motion.held
  motion.held = held
  motion.stoodAt = null
  if (held === 'up') {
    world.cancelLanding(avatar)
    placings.get(avatar)?.()
    placings.delete(avatar)
    enter(world, motion, 'fall')
    motion.floor = null
    motion.fellOff = false
    motion.velocity = { x: 0, y: 0, z: 0 }
    motion.lift = 0
    motion.lag = 0
    motion.upFrom = null
    motion.flyTried = false
    // The pull, not the walk it lifts the avatar from, tells worn objects when it comes to rest.
    motion.movingTask?.()
    motion.movingTask = null
    motion.moving = motion.announced = false
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Falling Down')
    // Its frames take its keys and a flight while it hangs.
    startTicking(world, avatar, motion)
  } else if (motion.phase === 'fall' && held) {
    // Caught low as it falls, it stands where the target holds it.
    enter(world, motion, 'idle')
    motion.velocity = { x: 0, y: 0, z: 0 }
    setFlags(avatar, 0, AGENT_IN_AIR)
    setState(world, avatar, 'Standing')
  }
  return began && !!held
}

/** @internal The avatar's viewer started flying it; one a worn move target holds up flies from where it hangs. */
export function flightStarted(world: World, avatar: WorldAvatar) {
  const motion = motions.get(avatar)
  if (motion?.held === 'up' && world.avatars.includes(avatar)) startTicking(world, avatar, motion)
}

/** @internal Whether a worn move target holds the avatar off its floor. */
export const wornPullHeld = (avatar: WorldAvatar) => !!motions.get(avatar)?.held

/**
 * @internal A worn move target starts pulling the avatar, and catches it if it falls: whether its
 * worn objects already heard it set off, so that the pull, not the fall or the landing just made,
 * tells them it came to rest.
 */
export function wornPullCatches(world: World, avatar: WorldAvatar) {
  const motion = motions.get(avatar)
  if (!motion || motion.held) return false
  const told = motion.announced
  if (motion.phase === 'fall') { if (!wornPullHolds(world, avatar)) return false }
  else if (!['idle', 'land', 'landed', 'softLand', 'standUp'].includes(motion.phase) || motion.moving) return false
  motion.movingTask?.()
  motion.movingTask = null
  motion.moving = motion.announced = false
  return told
}

/**
 * @internal The last worn move target holding the avatar up let go of it, and whether it falls.
 * Held in the air, it falls from `velocity`, the speed the target last moved it at; standing higher
 * than SETTLES_WITHIN it stays there, and lower down it settles onto its floor. Worn objects told it
 * is `moving` hear nothing more until it lands.
 */
export function wornPullLetGo(world: World, avatar: WorldAvatar, velocity: Vector, moving: boolean) {
  const motion = motions.get(avatar)
  const held = motion?.held
  if (!motion || !held) return false
  motion.held = null
  if (held === 'stand') { motion.stoodAt = { ...avatar.position }; return false }
  if (avatar.info & (AGENT_SITTING | AGENT_FLYING)) return false
  if (held === 'near') {
    const p = avatar.position
    moveWearerQuietly(() => { avatar.position = { ...p, z: world.floorHeight(avatar.region, p) } })
    // A wearer at rest sets off a few frames on and comes to rest again; one on its way rests as the pull ends.
    if (!moving) {
      const tell = (event: 'moving_start' | 'moving_end', frames: number, then?: () => void) => {
        motion.movingTask = world.clock.scheduleTask(presence(world, avatar), world.clock.now + frames * FRAME_MS, () => {
          motion.movingTask = null
          motion.announced = event === 'moving_start'
          tellWornMoving(world, avatar, event)
          then?.()
        })
      }
      motion.movingTask?.()
      tell('moving_start', 3, () => tell('moving_end', 5))
    }
    return false
  }
  world.cancelLanding(avatar)
  enter(world, motion, 'fall')
  motion.floor = null
  motion.fellOff = false
  motion.velocity = { ...velocity }
  if (moving) {
    motion.movingTask?.()
    motion.movingTask = null
    motion.moving = motion.announced = true
  }
  // Worn objects hear a frame after it sets off and a frame after it lands, as from a floor that drops away.
  motion.sank = true
  startTicking(world, avatar, motion)
  return true
}

const placings = new WeakMap<WorldAvatar, () => void>()

/**
 * What a placement does to the avatar a frame on: nothing, for one that sits, flies, is in the air
 * or started a landing since; stand it where it is, on or below its floor; settle it onto a floor
 * up to SETTLES_WITHIN below; or drop it from further up.
 */
function placement(world: World, avatar: WorldAvatar, during: object | undefined) {
  if (world.landingOf(avatar) !== during || avatar.info & (AGENT_SITTING | AGENT_FLYING)) return 'keep'
  const motion = motionOf(avatar, world.clock.now)
  // A worn move target holding the avatar, not the placement, decides where it ends up.
  if (motion.held || !onItsFeet({ ...avatar, info: during ? avatar.info & ~AGENT_IN_AIR : avatar.info }, motion)) return 'keep'
  const p = avatar.position
  const floor = world.floorHeight(avatar.region, p)
  return p.z <= floor ? 'stand' : p.z - floor <= SETTLES_WITHIN + 1e-9 ? 'settle' : 'fall'
}

/**
 * A test put the avatar where it is. A frame later, so not before the test advances the clock, an
 * avatar on its feet more than SETTLES_WITHIN above its floor falls from there, as one whose flight
 * stops in the air does, and one closer settles onto the floor. A placement ends the landing it
 * interrupts; a landing that starts with it, as a logon's does, plays out instead. Whether the
 * avatar will fall, as things stand now.
 */
export function placeAvatar(world: World, avatar: WorldAvatar) {
  placings.get(avatar)?.()
  const during = world.landingOf(avatar)
  placings.set(avatar, world.clock.scheduleTask(presence(world, avatar), world.clock.now + FRAME_MS, () => {
    placings.delete(avatar)
    const what = placement(world, avatar, during)
    if (what === 'keep') return
    if (during) {
      world.cancelLanding(avatar)
      setFlags(avatar, 0, AGENT_IN_AIR | AGENT_WALKING)
      setState(world, avatar, 'Standing')
    }
    const motion = motionOf(avatar, world.clock.now)
    // A step up or a push out of a floor belongs to where the avatar was.
    motion.lift = 0
    motion.lag = 0
    const p = avatar.position
    if (what === 'settle') moveWearerQuietly(() => { avatar.position = { ...p, z: world.floorHeight(avatar.region, p) } })
    if (what !== 'fall') return
    motion.fellOff = false
    // Worn objects hear a frame after it sets off and a frame after it lands, as from a floor that drops away.
    if (!motion.moving && !motion.announced) motion.sank = true
    startFall(world, avatar, motion, AGENT_WALKING | AGENT_CROUCHING)
    startTicking(world, avatar, motion)
  }))
  return placement(world, avatar, during) === 'fall'
}

/** A push's speed across now. */
function shoveVelocity(world: World, motion: Motion): Vector {
  const shove = motion.shove
  if (shove?.brief) return shove.from
  const t = shove ? world.clock.now - shove.since : SHOVE_MS
  return t < SHOVE_MS ? scaled(shove!.from, Math.exp(-t / 1000 / SHOVE_TAU)) : { x: 0, y: 0, z: 0 }
}

/** How far a push carries the avatar across over the frame that just ended, `dt` long. */
function shoveStep(world: World, motion: Motion, dt: number): Vector {
  const shove = motion.shove
  if (!shove) return { x: 0, y: 0, z: 0 }
  if (shove.brief) {
    const now = world.clock.now, end = Math.min(now, shove.since + FRAME_MS)
    return scaled(shove.from, Math.max(0, end - Math.max(now - dt * 1000, shove.since)) / 1000)
  }
  const end = world.clock.now - shove.since, start = Math.max(0, end - dt * 1000)
  const fade = (ms: number) => Math.exp(-ms / 1000 / SHOVE_TAU)
  const a = fade(start), b = fade(Math.min(end, SHOVE_MS))
  return b < a ? scaled(shove.from, SHOVE_TAU * (a - b)) : { x: 0, y: 0, z: 0 }
}

/**
 * Change an avatar's velocity by `change`, as a push does, from its next frame. In-world, a push
 * across an avatar standing, slowing or landing faded and stopped within 0.4 s, a walker or runner
 * took about half of it for a frame, and one up threw it into the air without "PreJumping". A push
 * in the air or in flight added to its speed. A seated avatar and one getting ready to jump didn't move.
 */
export function pushAvatar(world: World, avatar: WorldAvatar, change: Vector): void {
  if (!world.avatars.includes(avatar) || avatar.info & AGENT_SITTING || !(change.x || change.y || change.z)) return
  const fresh = !motions.has(avatar)
  if (motions.get(avatar)?.phase === 'preJump') return
  const motion = wake(world, avatar)
  // A flying avatar the test gave a velocity keeps it.
  if (fresh && avatar.info & AGENT_FLYING) motion.velocity = { ...avatar.velocity }
  const was = motion.pending ?? { x: 0, y: 0, z: 0 }
  motion.pending = { x: was.x + change.x, y: was.y + change.y, z: was.z + change.z }
}

/** Play out the pushes made since the last frame, from the end of that frame. */
function applyPush(world: World, avatar: WorldAvatar, motion: Motion): void {
  const change = motion.pending
  if (!change) return
  motion.pending = null
  if (avatar.info & AGENT_SITTING || !(change.x || change.y || change.z)) return
  const now = world.clock.now
  // A push while the avatar lands finds it as if it stood.
  if (motion.phase === 'land' || motion.phase === 'landed') {
    enter(world, motion, 'idle')
    setFlags(avatar, 0, AGENT_WALKING)
    setState(world, avatar, 'Standing')
  } else if (motion.phase === 'idle' && world.locomotion(avatar) === 'Landing') {
    world.cancelLanding(avatar)
    setState(world, avatar, 'Standing')
  }
  const phase = motion.phase
  if (avatar.info & AGENT_FLYING || phase === 'fly' || phase === 'takeOff' || phase === 'jump' || phase === 'fall') {
    // A push up or down ends a take-off's climb, and the flight coasts on from the sum.
    if (phase === 'takeOff' && change.z) enter(world, motion, 'fly')
    const v = motion.velocity
    motion.velocity = { x: v.x + change.x, y: v.y + change.y, z: v.z + change.z }
  } else if (phase === 'idle' || phase === 'walk' || phase === 'stop' || phase === 'crouch') {
    if (change.x || change.y) {
      const dir = direction(avatar, effectiveKeys(world, avatar, motion.keys))
      if (dir.x || dir.y) {
        // A walker or runner takes half the push for a frame, then goes on at its own pace.
        motion.shove = { from: { x: change.x / 2, y: change.y / 2, z: 0 }, since: now, began: now, turning: false, brief: true }
      } else {
        const v = shoveVelocity(world, motion)
        const turning = motion.shove?.turning ?? (motion.turnShown || motion.settleShown)
        const from = { x: v.x + change.x, y: v.y + change.y, z: 0 }
        const shove = motion.shove
        motion.shove = from.x || from.y ? { from, since: now, began: shove?.began ?? now, turning } : shove && { ...shove, from, since: now - SHOVE_MS }
      }
    }
    if (motion.drop) motion.drop.vz += change.z
    else if (change.z > 0) {
      takeOver(world, avatar)
      grounds.delete(avatar)
      motion.lift = 0
      motion.lag = 0
      // The push adds to the avatar's climb or descent, and to the speed of a floor that carries it.
      sink(world, motion, motion.velocity.z + motion.carry + change.z, true)
      motion.carry = 0
    }
    if (motion.drop) motion.velocity = { ...motion.velocity, z: motion.drop.vz }
  }
  report(world, avatar, motion)
}

/** Stop an avatar's movement where it is, as a sit or teleport does; held keys stay held. */
export function stopMotion(world: World, avatar: WorldAvatar): void {
  avatar.velocity = { x: 0, y: 0, z: 0 }
  grounds.delete(avatar)
  const motion = motions.get(avatar)
  if (!motion) return
  motion.ticking?.()
  motion.ticking = null
  motion.at = world.clock.now
  motion.velocity = { x: 0, y: 0, z: 0 }
  motion.floor = null
  enter(world, motion, 'idle')
  motion.drop = null
  motion.lift = 0
  motion.lag = 0
  motion.carry = 0
  motion.drift = { x: 0, y: 0 }
  motion.pushed = false
  motion.shove = null
  motion.pending = null
  motion.downIgnored = false
  setFlags(avatar, 0, AGENT_CROUCHING | AGENT_WALKING)
  motion.turns = motion.turns.filter(t => t.released === null)
  motion.turnShown = false
  motion.rotating = false
  motion.settling = null
  motion.settleShown = false
  motion.carried = 0
  // Up still held gets ready to jump again, and may fly.
  motion.upHeld = false
  settle(world, avatar, motion)
  scheduleTick(world, avatar, motion)
}

/** Forget a logged-off avatar's keys and movement. */
export function forgetMotion(avatar: WorldAvatar): void {
  grounds.delete(avatar)
  const motion = motions.get(avatar)
  if (!motion) return
  motion.ticking?.()
  motion.updating?.()
  motion.movingTask?.()
  motions.delete(avatar)
  avatar.velocity = { x: 0, y: 0, z: 0 }
  setFlags(avatar, 0, AGENT_CROUCHING | AGENT_WALKING)
}
