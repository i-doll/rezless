import {
  AGENT_CROUCHING, AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING, AGENT_WALKING,
  CONTROL_BACK, CONTROL_DOWN, CONTROL_FWD, CONTROL_LEFT, CONTROL_RIGHT, CONTROL_ROT_LEFT, CONTROL_ROT_RIGHT, CONTROL_UP,
} from './generated/constants.js'
import { moveWearerQuietly, tellWornMoving } from './builtins/motion.js'
import type { AnimationState } from './builtins/animation.js'
import { rotateVector } from './values/ops.js'
import type { Vector } from './values/types.js'
import type { World, WorldAvatar } from './world.js'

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
const FRAME_MS = 22
/** The viewer sends one agent update, and a held key one control event, about every 42 ms. */
const AGENT_UPDATE_MS = 42
const WALK_SPEED = 3.2
/** After the last key comes up a walker slows to rest and reads "Standing" 0.42 s later. */
const STOP_MS = 420
/** Crouched with a direction key, the avatar creeps "Crouching" for 0.71 s, then crouch-walks. */
const CROUCH_CREEP = 0.8
const CROUCH_WALK_AFTER_MS = 710
const CROUCH_WALK_SPEED = 2
const PRE_JUMP_MS = 650
const JUMP_SPEED = 8.82
/** In the air a held direction key pushes the avatar toward 5 m/s; without one it keeps its speed. */
const AIR_SPEED = 5
const AIR_TAU = 0.53
const GRAVITY = 9.8
const LANDING_MS = 650
const STAND_UP_MS = 2800
/** Landing at or above this speed reads "Standing Up", below it "Landing". */
const HARD_LANDING_SPEED = 13
/** Taking off from the ground rises 2.65 m, reading "Hovering Up" for its first 0.36 s. */
const TAKE_OFF_HEIGHT = 2.65
const TAKE_OFF_TAU = 0.28
const TAKE_OFF_HOVER_UP_MS = 360
const FLY_SPEED = 16
const FLY_TAU = 0.25
const FLY_UP_SPEED = 16
const FLY_UP_TAU = 0.22
const FLY_DOWN_SPEED = 23
const FLY_DOWN_TAU = 0.21
const COAST_TAU = 0.34
/** Flying reads "FlyingSlow" until the avatar is this fast, and again once it slows below FLYING_SLOWS. */
const FLYING_FAST = 9
const FLYING_SLOWS = 4
const HOVER_BELOW = 2
const REST_SPEED = 1
/** Worn objects hear moving_start 0.22 s after the avatar sets off and moving_end 0.12 s after it rests. */
const MOVING_START_MS = 220
const MOVING_END_MS = 120

type Phase = 'idle' | 'walk' | 'stop' | 'crouch' | 'preJump' | 'jump' | 'fall' | 'land' | 'standUp' | 'takeOff' | 'fly'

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
  at: number
}

const motions = new WeakMap<WorldAvatar, Motion>()

function motionOf(avatar: WorldAvatar, now: number): Motion {
  let motion = motions.get(avatar)
  if (!motion) {
    motion = {
      keys: new Set(), pressed: new Set(), phase: 'idle', since: now, velocity: { x: 0, y: 0, z: 0 }, floor: null,
      stopFrom: { x: 0, y: 0, z: 0 }, crouchMoving: null, ticking: null, updating: null, moving: false, announced: false, movingTask: null, at: now,
    }
    motions.set(avatar, motion)
  }
  return motion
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

function keysChanged(world: World, avatar: WorldAvatar, motion: Motion, before: number): void {
  const level = controlLevel(motion)
  if (level !== before) {
    sendControls(world, avatar, level)
    motion.updating?.()
    motion.updating = null
  }
  if (level && !motion.updating) repeatControls(world, avatar, motion)
  startTicking(world, avatar, motion)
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
    if (taken && !taken.passOn) blocked |= taken.controls
  }
  return blocked
}

function presence(world: World, avatar: WorldAvatar): { readonly dead: boolean } {
  return { get dead() { return !world.avatars.includes(avatar) } }
}

/** Play out the frame so far and tick on from now, so a change of keys or flying takes effect at once. */
function startTicking(world: World, avatar: WorldAvatar, motion: Motion): void {
  const dt = motion.ticking ? (world.clock.now - motion.at) / 1000 : 0
  motion.ticking?.()
  motion.ticking = null
  motion.at = world.clock.now
  step(world, avatar, motion, dt)
  scheduleTick(world, avatar, motion)
}

function scheduleTick(world: World, avatar: WorldAvatar, motion: Motion): void {
  if (!needsTicks(avatar, motion)) { motion.ticking = null; return }
  motion.ticking = world.clock.scheduleTask(presence(world, avatar), world.clock.now + FRAME_MS, () => {
    motion.ticking = null
    const dt = (world.clock.now - motion.at) / 1000
    motion.at = world.clock.now
    step(world, avatar, motion, dt)
    scheduleTick(world, avatar, motion)
  })
}

function needsTicks(avatar: WorldAvatar, motion: Motion): boolean {
  // A sitter's held keys move it again once it stands.
  if (avatar.info & AGENT_SITTING) return motion.keys.size > 0
  const { x, y, z } = motion.velocity
  return motion.phase !== 'idle' && motion.phase !== 'fly' || !!(x || y || z) || motion.keys.size > 0 || motion.pressed.size > 0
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
  motion.phase = phase
  motion.since = world.clock.now
}

function step(world: World, avatar: WorldAvatar, motion: Motion, dt: number): void {
  const keys = effectiveKeys(world, avatar, motion.keys)
  const pressed = effectiveKeys(world, avatar, motion.pressed)
  motion.pressed.clear()
  if (avatar.info & AGENT_SITTING) {
    motion.velocity = { x: 0, y: 0, z: 0 }
    if (motion.phase !== 'fly') enter(world, motion, 'idle')
    settle(world, avatar, motion)
    return
  }
  if (avatar.info & AGENT_FLYING) fly(world, avatar, motion, keys, dt)
  else walk(world, avatar, motion, keys, pressed, dt)
  const v = motion.velocity
  avatar.velocity = { x: v.x, y: v.y, z: v.z }
  settle(world, avatar, motion)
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
  if (phase === 'jump' || phase === 'fall') return airborne(world, avatar, motion, dir, dt)
  if (phase === 'preJump') {
    // Getting ready to jump, the avatar walks on with a direction key held, and keeps its speed without one.
    if (moving) motion.velocity = scaled(dir, WALK_SPEED)
    if (elapsed(world, motion) < PRE_JUMP_MS) {
      move(world, avatar, motion, scaled(motion.velocity, dt), null)
      return
    }
    enter(world, motion, 'jump')
    // A jump from the terrain lands on the terrain; one from anything else lands back at its height.
    motion.floor = onTerrain(world, avatar) ? null : avatar.position.z
    motion.velocity = { x: motion.velocity.x, y: motion.velocity.y, z: JUMP_SPEED }
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'Jumping')
    return airborne(world, avatar, motion, dir, dt)
  }
  if (phase === 'land' || phase === 'standUp') {
    if (elapsed(world, motion) < (phase === 'land' ? LANDING_MS : STAND_UP_MS)) return
    enter(world, motion, 'idle')
    setState(world, avatar, 'Standing')
  }
  if (pressed.has('up')) {
    takeOver(world, avatar)
    enter(world, motion, 'preJump')
    motion.velocity = moving ? scaled(dir, WALK_SPEED) : { x: motion.velocity.x, y: motion.velocity.y, z: 0 }
    setFlags(avatar, 0, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, 'PreJumping')
    return
  }
  if (keys.has('down')) {
    takeOver(world, avatar)
    if (motion.phase !== 'crouch') { enter(world, motion, 'crouch'); motion.crouchMoving = null }
    if (!moving) {
      motion.crouchMoving = null
      motion.velocity = { x: 0, y: 0, z: 0 }
      setFlags(avatar, AGENT_CROUCHING, AGENT_WALKING)
      setState(world, avatar, 'Crouching')
      return
    }
    motion.crouchMoving ??= world.clock.now
    const crept = world.clock.now - motion.crouchMoving
    if (crept < CROUCH_WALK_AFTER_MS) {
      motion.velocity = scaled(dir, CROUCH_CREEP * crept / 1000)
      setFlags(avatar, AGENT_CROUCHING, AGENT_WALKING)
      setState(world, avatar, 'Crouching')
    } else {
      motion.velocity = scaled(dir, CROUCH_WALK_SPEED)
      setFlags(avatar, AGENT_CROUCHING | AGENT_WALKING, 0)
      setState(world, avatar, 'CrouchWalking')
    }
    move(world, avatar, motion, scaled(motion.velocity, dt), null)
    return
  }
  if (moving) {
    takeOver(world, avatar)
    enter(world, motion, 'walk')
    motion.velocity = scaled(dir, WALK_SPEED)
    setFlags(avatar, AGENT_WALKING, AGENT_CROUCHING)
    setState(world, avatar, 'Walking')
    move(world, avatar, motion, scaled(motion.velocity, dt), null)
    return
  }
  if (motion.phase === 'walk' || motion.phase === 'crouch' && (motion.velocity.x || motion.velocity.y)) {
    enter(world, motion, 'stop')
    motion.stopFrom = { ...motion.velocity }
    setFlags(avatar, AGENT_WALKING, AGENT_CROUCHING)
    setState(world, avatar, 'Walking')
  } else if (motion.phase === 'crouch') {
    enter(world, motion, 'idle')
    setFlags(avatar, 0, AGENT_CROUCHING | AGENT_WALKING)
    setState(world, avatar, 'Standing')
    return
  }
  if (motion.phase === 'stop') {
    const t = elapsed(world, motion)
    // The walker slows evenly to rest.
    const before = Math.max(0, 1 - (t - dt * 1000) / STOP_MS), after = Math.max(0, 1 - t / STOP_MS)
    move(world, avatar, motion, scaled(motion.stopFrom, (before + after) / 2 * dt), null)
    if (t < STOP_MS) {
      motion.velocity = scaled(motion.stopFrom, after)
      return
    }
    enter(world, motion, 'idle')
    motion.velocity = { x: 0, y: 0, z: 0 }
    setFlags(avatar, 0, AGENT_WALKING)
    setState(world, avatar, 'Standing')
  }
}

/** A jump or a fall: gravity until the avatar is back on its floor. */
function airborne(world: World, avatar: WorldAvatar, motion: Motion, dir: Vector, dt: number): void {
  const steering = !!(dir.x || dir.y)
  const v = steering
    ? { x: approach(motion.velocity.x, dir.x * AIR_SPEED, dt, AIR_TAU), y: approach(motion.velocity.y, dir.y * AIR_SPEED, dt, AIR_TAU), z: motion.velocity.z }
    : motion.velocity
  const vz = v.z - GRAVITY * dt
  const p = avatar.position
  const floor = motion.floor ?? world.standingHeight(avatar.region, { x: p.x + v.x * dt, y: p.y + v.y * dt, z: p.z })
  const z = p.z + (v.z + vz) / 2 * dt
  motion.velocity = { x: v.x, y: v.y, z: vz }
  if (z > floor || vz > 0) {
    move(world, avatar, motion, { x: v.x * dt, y: v.y * dt, z: z - p.z }, floor)
    return
  }
  move(world, avatar, motion, { x: v.x * dt, y: v.y * dt, z: floor - p.z }, floor)
  const hard = -vz >= HARD_LANDING_SPEED
  if (!hard && steering) {
    // A jump that lands with a direction key held walks on at once.
    enter(world, motion, 'walk')
    motion.floor = null
    motion.velocity = scaled(dir, WALK_SPEED)
    setFlags(avatar, AGENT_WALKING, AGENT_IN_AIR)
    setState(world, avatar, 'Walking')
    return
  }
  enter(world, motion, hard ? 'standUp' : 'land')
  motion.floor = null
  motion.velocity = { x: 0, y: 0, z: 0 }
  setFlags(avatar, 0, AGENT_IN_AIR | AGENT_WALKING)
  setState(world, avatar, hard ? 'Standing Up' : 'Landing')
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
  const ground = world.standingHeight(avatar.region, avatar.position)
  if (motion.phase === 'takeOff' && !up && !down) {
    const base = motion.floor ?? avatar.position.z
    const t = elapsed(world, motion) / 1000
    const target = base + TAKE_OFF_HEIGHT * (1 - Math.exp(-t / TAKE_OFF_TAU))
    dz = target - avatar.position.z
    vz = dt ? dz / dt : 0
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
  const moving = !!(x || y || z)
  if (moving === motion.moving) return
  motion.moving = moving
  motion.movingTask?.()
  motion.movingTask = null
  // A move that ends before its moving_start is due, or starts again before its moving_end, tells nothing.
  if (moving === motion.announced) return
  motion.movingTask = world.clock.scheduleTask(presence(world, avatar), world.clock.now + (moving ? MOVING_START_MS : MOVING_END_MS), () => {
    motion.movingTask = null
    motion.announced = moving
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
    if (motion.phase === 'fly' || motion.phase === 'takeOff') return
    world.cancelLanding(avatar)
    const grounded = motion.phase !== 'jump' && motion.phase !== 'fall'
    enter(world, motion, grounded ? 'takeOff' : 'fly')
    motion.floor = avatar.position.z
    if (grounded) motion.velocity = { x: 0, y: 0, z: 0 }
    setFlags(avatar, AGENT_IN_AIR, AGENT_WALKING | AGENT_CROUCHING)
    setState(world, avatar, grounded ? 'Hovering Up' : 'Hovering')
  } else {
    // An avatar hovering after a sit, stand or teleport falls the way the world plays it out.
    if (motion.phase !== 'fly' && motion.phase !== 'takeOff') return
    world.cancelLanding(avatar)
    enter(world, motion, 'fall')
    motion.floor = null
    motion.velocity = { x: motion.velocity.x, y: motion.velocity.y, z: Math.min(0, motion.velocity.z) }
    setFlags(avatar, AGENT_IN_AIR, 0)
    setState(world, avatar, 'Falling Down')
  }
  startTicking(world, avatar, motion)
}

/** Stop an avatar's movement where it is, as a sit or teleport does; held keys stay held. */
export function stopMotion(world: World, avatar: WorldAvatar): void {
  const motion = motions.get(avatar)
  if (!motion) return
  motion.ticking?.()
  motion.ticking = null
  motion.at = world.clock.now
  motion.velocity = { x: 0, y: 0, z: 0 }
  avatar.velocity = { x: 0, y: 0, z: 0 }
  motion.floor = null
  enter(world, motion, 'idle')
  setFlags(avatar, 0, AGENT_CROUCHING | AGENT_WALKING)
  settle(world, avatar, motion)
  scheduleTick(world, avatar, motion)
}

/** Forget a logged-off avatar's keys and movement. */
export function forgetMotion(avatar: WorldAvatar): void {
  const motion = motions.get(avatar)
  if (!motion) return
  motion.ticking?.()
  motion.updating?.()
  motion.movingTask?.()
  motions.delete(avatar)
}
