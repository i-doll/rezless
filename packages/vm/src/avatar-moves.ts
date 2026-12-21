import { AGENT_ALWAYS_RUN, AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING } from './generated/constants.js'
import {
  COAST_TAU, FLY_DOWN_SPEED, FLY_DOWN_TAU, FLY_SPEED, FLY_TAU, FLY_UP_SPEED, FLY_UP_TAU, FRAME_MS, REST_SPEED, RUN_SPEED,
  STOP_MS, TURN_FROM_MS, TURN_RATE, TURN_UNTIL_MS, WALK_SPEED, heldKeys, type MovementKey,
} from './avatar-motion.js'
import { rotateVector } from './values/ops.js'
import type { Vector } from './values/types.js'
import type { World, WorldAvatar } from './world.js'

export interface WalkAvatarOptions {
  /** Turn always-run on for the walk, and off again after it. */
  readonly run?: boolean
}

/** How long a tap of up stays down: well short of the hold that flies instead. */
const JUMP_TAP_MS = 100
/** Closer than this, in metres or radians, a move or turn is left out. */
const NEAR = 0.01

interface Move {
  /** Run `next` `ms` from now on the virtual clock. */
  after(ms: number, next: () => void): void
  /** Run `next` once `ready` holds, checking every frame from half a frame on. */
  when(ready: () => boolean, next: () => void): void
  readonly done: () => void
  readonly fail: (error: Error) => void
}

function play(world: World, avatar: WorldAvatar, name: string, start: (move: Move) => void): Promise<void> {
  if (!world.avatars.includes(avatar)) throw new Error(`${name}: the avatar is not in the world`)
  if (avatar.info & AGENT_SITTING) throw new Error(`${name}: the avatar is sitting`)
  const held = heldKeys(avatar)
  if (held.length) throw new Error(`${name}: release the held keys first (${held.join(', ')})`)
  return new Promise((resolve, reject) => {
    let ended = false
    const target = { get dead() { return ended } }
    const run = (step: () => void) => {
      if (!world.avatars.includes(avatar)) return move.fail(new Error(`${name}: the avatar left the world`))
      step()
    }
    const move: Move = {
      after(ms, next) { world.clock.scheduleTask(target, world.clock.now + ms, () => run(next)) },
      when(ready, next) {
        // Frames run every FRAME_MS from the last key change, so check between them: a key
        // pressed on a frame's own instant would play that frame out with the new keys.
        const check = () => ready() ? next() : move.after(FRAME_MS, check)
        move.after(FRAME_MS / 2, check)
      },
      done() { ended = true; resolve() },
      fail(error) { ended = true; reject(error) },
    }
    // Check every frame, so a logoff ends the move at once.
    const watch = () => move.after(FRAME_MS, watch)
    watch()
    run(() => start(move))
  })
}

const still = (avatar: WorldAvatar) => !avatar.velocity.x && !avatar.velocity.y && !avatar.velocity.z

/** On its feet and at rest: done walking, landing and turning. */
function standing(world: World, avatar: WorldAvatar): boolean {
  if (avatar.info & (AGENT_FLYING | AGENT_IN_AIR) || !still(avatar)) return false
  const state = world.locomotion(avatar)
  return state === undefined || state === 'Standing'
}

function hovering(world: World, avatar: WorldAvatar): boolean {
  return !!(avatar.info & AGENT_FLYING) && still(avatar) && world.locomotion(avatar) === 'Hovering'
}

/** Where the avatar faces, flat. */
function heading(avatar: WorldAvatar): Vector {
  const f = rotateVector({ x: 1, y: 0, z: 0 }, avatar.rotation)
  const length = Math.hypot(f.x, f.y)
  return length ? { x: f.x / length, y: f.y / length, z: 0 } : { x: 1, y: 0, z: 0 }
}

/** How far `to` lies ahead of the avatar, flat. */
function ahead(avatar: WorldAvatar, to: Vector): number {
  const h = heading(avatar), p = avatar.position
  return (to.x - p.x) * h.x + (to.y - p.y) * h.y
}

/** Hold a turning key just long enough to face `to`, then run `next` once the turn has played out. */
function turnToward(world: World, avatar: WorldAvatar, to: Vector, move: Move, next: () => void): void {
  const h = heading(avatar), p = avatar.position
  let angle = Math.atan2(to.y - p.y, to.x - p.x) - Math.atan2(h.y, h.x)
  angle = Math.atan2(Math.sin(angle), Math.cos(angle))
  if (Math.abs(angle) < NEAR) return next()
  const key: MovementKey = angle > 0 ? 'turnLeft' : 'turnRight'
  world.holdKeys(avatar, [key])
  // The turn runs from TURN_FROM_MS after the press to TURN_UNTIL_MS after the release.
  move.after(Math.abs(angle) / TURN_RATE * 1000 + TURN_FROM_MS - TURN_UNTIL_MS, () => {
    world.releaseKeys(avatar, [key])
    move.after(TURN_UNTIL_MS + FRAME_MS, next)
  })
}

/**
 * How long, in ms, to hold a key that pushes the avatar toward `top` m/s (from `speed`) so that
 * with the coast after the release it covers `distance`.
 */
function holdFor(distance: number, speed: number, top: number, tau: number): number {
  const coast = (v: number) => v > REST_SPEED ? COAST_TAU * (v - REST_SPEED) : 0
  const covered = (t: number) => {
    const e = Math.exp(-t / tau)
    return top * t + (speed - top) * tau * (1 - e) + coast(top + (speed - top) * e)
  }
  let lo = 0, hi = 1
  while (covered(hi) < distance) hi *= 2
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (covered(mid) < distance) lo = mid
    else hi = mid
  }
  return hi * 1000
}

export function walkAvatar(world: World, avatar: WorldAvatar, to: Vector, opts: WalkAvatarOptions = {}): Promise<void> {
  return play(world, avatar, 'walkAvatar', move => {
    let ran = false
    const finish = () => {
      if (ran) world.attemptAvatarMovement(avatar, 'walk')
      move.done()
    }
    const walk = () => {
      const speed = avatar.info & AGENT_ALWAYS_RUN ? RUN_SPEED : WALK_SPEED
      // Once forward comes up the avatar slows evenly to rest over STOP_MS.
      const coast = speed * STOP_MS / 2000
      world.holdKeys(avatar, ['forward'])
      move.after(Math.max(0, ahead(avatar, to) - coast) / speed * 1000, () => {
        world.releaseKeys(avatar, ['forward'])
        move.when(() => standing(world, avatar), finish)
      })
    }
    const go = () => {
      const p = avatar.position
      // Closer than the coast after a release, any press would overshoot.
      if (Math.hypot(to.x - p.x, to.y - p.y) <= WALK_SPEED * STOP_MS / 2000) return move.done()
      if (opts.run && !(avatar.info & AGENT_ALWAYS_RUN)) ran = world.attemptAvatarMovement(avatar, 'alwaysrun').allowed
      turnToward(world, avatar, to, move, walk)
    }
    if (avatar.info & AGENT_FLYING) world.setFlying(avatar, false)
    if (standing(world, avatar)) go()
    else move.when(() => standing(world, avatar), go)
  })
}

export function flyAvatar(world: World, avatar: WorldAvatar, to: Vector): Promise<void> {
  return play(world, avatar, 'flyAvatar', move => {
    const fly = () => {
      // The avatar can't fly below whatever it would stand on there.
      const z = Math.max(to.z, world.floorHeight(avatar.region, to))
      const keys: MovementKey[] = []
      if (ahead(avatar, to) > NEAR) keys.push('forward')
      const rise = z - avatar.position.z
      const vertical: MovementKey | undefined = rise > NEAR ? 'up' : rise < -NEAR ? 'down' : undefined
      if (vertical) keys.push(vertical)
      if (!keys.length) return move.done()
      world.holdKeys(avatar, keys)
      // The press plays out the frame so far, so plan from where it left the avatar.
      const h = heading(avatar), v = avatar.velocity
      const releases = keys.map(key => ({
        key,
        hold: key === 'forward' ? holdFor(ahead(avatar, to), v.x * h.x + v.y * h.y, FLY_SPEED, FLY_TAU)
          : key === 'up' ? holdFor(z - avatar.position.z, v.z, FLY_UP_SPEED, FLY_UP_TAU)
          : holdFor(avatar.position.z - z, -v.z, FLY_DOWN_SPEED, FLY_DOWN_TAU),
      })).sort((a, b) => a.hold - b.hold)
      // A key change plays out the frame since the last one with the new keys, and frames run
      // every FRAME_MS from the last change. So let go mid-frame, after the frame that ends
      // nearest the planned hold.
      const pressed = world.clock.now
      let last = pressed
      for (const { key, hold } of releases) {
        const at = last + FRAME_MS * Math.max(0, Math.round((pressed + hold - last) / FRAME_MS)) + FRAME_MS / 2
        last = at
        move.after(at - pressed, () => {
          world.releaseKeys(avatar, [key])
          if (key === releases.at(-1)!.key) move.when(() => hovering(world, avatar), move.done)
        })
      }
    }
    const go = () => {
      const p = avatar.position
      if (Math.hypot(to.x - p.x, to.y - p.y) > NEAR) turnToward(world, avatar, to, move, fly)
      else fly()
    }
    if (!(avatar.info & AGENT_FLYING)) {
      const action = world.setFlying(avatar, true)
      if (!action.allowed) return move.fail(new Error(`flyAvatar: the avatar cannot fly (${action.reason})`))
    }
    move.when(() => hovering(world, avatar), go)
  })
}

export function jumpAvatar(world: World, avatar: WorldAvatar): Promise<void> {
  return play(world, avatar, 'jumpAvatar', move => {
    if (avatar.info & AGENT_FLYING) return move.fail(new Error('jumpAvatar: the avatar is flying'))
    const jump = () => {
      world.holdKeys(avatar, ['up'])
      if (world.locomotion(avatar) !== 'PreJumping') {
        world.releaseKeys(avatar, ['up'])
        return move.fail(new Error('jumpAvatar: the avatar cannot jump'))
      }
      move.after(JUMP_TAP_MS, () => {
        world.releaseKeys(avatar, ['up'])
        move.when(() => standing(world, avatar), move.done)
      })
    }
    if (standing(world, avatar)) jump()
    else move.when(() => standing(world, avatar), jump)
  })
}
