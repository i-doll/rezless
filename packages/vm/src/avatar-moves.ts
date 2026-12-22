import { AGENT_ALWAYS_RUN, AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING } from './generated/constants.js'
import {
  COAST_TAU, FLY_DOWN_SPEED, FOLLOW_DOWN_SPEED, GRAVITY, FLY_DOWN_TAU, FLY_SPEED, FLY_TAU, FLY_UP_SPEED, FLY_UP_TAU, FRAME_MS, REST_SPEED, RUN_SPEED,
  STOP_MS, TURN_FROM_MS, TURN_RATE, TURN_UNTIL_MS, WALK_SPEED, climbPace, fallSpeed, followsFloor, heldKeys, turning, type MovementKey,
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
/** Closer than this, in metres, a move or turn is left out. */
const NEAR = 0.01

interface Move {
  /** Press `keys` and keep track of them, so a move that fails lets go of them. */
  hold(keys: MovementKey[]): void
  release(keys: MovementKey[]): void
  /** Run `next` `ms` from now on the virtual clock. */
  after(ms: number, next: () => void): void
  /** Run `next` once `ready` holds, checking every frame. */
  when(ready: () => boolean, next: () => void): void
  /** From now on, end the move with `reason` as soon as `holds` stops holding. */
  require(holds: () => boolean, reason: string): void
  /** Run `cleanup` when the move ends, however it ends. */
  finally(cleanup: () => void): void
  readonly done: () => void
  readonly fail: (error: Error) => void
}

/** Avatars a helper is moving, and how to end each move when something else moves the avatar. */
const moving = new WeakMap<WorldAvatar, (reason: string) => void>()

/** End the helper's move of `avatar`, if it is on one, because something else moved it. */
export function moveInterrupted(avatar: WorldAvatar, reason: string): void {
  moving.get(avatar)?.(reason)
}

function play(world: World, avatar: WorldAvatar, name: string, start: (move: Move) => void): Promise<void> {
  if (!world.avatars.includes(avatar)) throw new Error(`${name}: the avatar is not in the world`)
  if (moving.has(avatar)) throw new Error(`${name}: the avatar is already on a move`)
  if (avatar.info & AGENT_SITTING) throw new Error(`${name}: the avatar is sitting`)
  const held = heldKeys(avatar)
  if (held.length) throw new Error(`${name}: release the held keys first (${held.join(', ')})`)
  return new Promise((resolve, reject) => {
    let ended = false
    const own = new Set<MovementKey>()
    const cleanups: (() => void)[] = []
    const requirements: { holds: () => boolean, reason: string }[] = []
    const target = { get dead() { return ended } }
    const run = (step: () => void) => {
      if (avatar.info & AGENT_SITTING) return move.fail(new Error(`${name}: the avatar sat down`))
      const broken = requirements.find(r => !r.holds())
      if (broken) return move.fail(new Error(`${name}: the avatar ${broken.reason}`))
      step()
    }
    const end = () => {
      ended = true
      moving.delete(avatar)
      for (const cleanup of cleanups) cleanup()
    }
    const move: Move = {
      hold(keys) {
        for (const key of keys) own.add(key)
        world.holdKeys(avatar, keys)
      },
      release(keys) {
        for (const key of keys) own.delete(key)
        world.releaseKeys(avatar, keys)
      },
      after(ms, next) {
        // Go last among what is due then, as a test that advances the clock and then presses does.
        world.clock.scheduleTask(target, world.clock.now + ms, () => world.clock.scheduleTask(target, world.clock.now, () => run(next), true))
      },
      when(ready, next) {
        const check = () => ready() ? next() : move.after(FRAME_MS, check)
        move.after(FRAME_MS, check)
      },
      require(holds, reason) { requirements.push({ holds, reason }) },
      finally(cleanup) { cleanups.push(cleanup) },
      done() { end(); resolve() },
      fail(error) {
        if (own.size) move.release([...own])
        end()
        reject(error)
      },
    }
    moving.set(avatar, reason => move.fail(new Error(`${name}: the avatar ${reason}`)))
    // Check every frame, so a sit or a broken requirement ends the move at once.
    const watch = () => move.after(FRAME_MS, watch)
    watch()
    run(() => start(move))
  })
}

const still = (avatar: WorldAvatar) => !avatar.velocity.x && !avatar.velocity.y && !avatar.velocity.z

/** On its feet and at rest: done walking, landing and turning. */
function standing(world: World, avatar: WorldAvatar): boolean {
  if (avatar.info & (AGENT_FLYING | AGENT_IN_AIR) || !still(avatar) || turning(avatar)) return false
  const state = world.locomotion(avatar)
  return state === undefined || state === 'Standing'
}

function hovering(world: World, avatar: WorldAvatar): boolean {
  // An avatar that flies with no state recorded reads "Hovering".
  const state = world.locomotion(avatar)
  return !!(avatar.info & AGENT_FLYING) && still(avatar) && !turning(avatar) && (state === undefined || state === 'Hovering')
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
  // A turn that would shift the end of the move by less than NEAR is left out.
  if (Math.abs(angle) * Math.hypot(to.x - p.x, to.y - p.y) < NEAR) return next()
  const key: MovementKey = angle > 0 ? 'turnLeft' : 'turnRight'
  move.hold([key])
  // The turn runs from TURN_FROM_MS after the press to TURN_UNTIL_MS after the release.
  move.after(Math.abs(angle) / TURN_RATE * 1000 + TURN_FROM_MS - TURN_UNTIL_MS, () => {
    move.release([key])
    // Go on once the frames that play the turn out have stopped, so the next press starts afresh.
    move.after(TURN_UNTIL_MS + FRAME_MS * 2.5, next)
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

/**
 * How far an avatar at `p` coasts toward `to` once forward comes up: `coast` on level ground, less
 * where a climb on the way slows it.
 */
function coastAlong(world: World, avatar: WorldAvatar, p: Vector, to: Vector, speed: number, coast: number) {
  const length = Math.hypot(to.x - p.x, to.y - p.y)
  if (!length) return { distance: 0, stepped: false }
  let fall = fallSpeed(avatar)
  if (fall === null && !followsFloor(world, avatar)) return { distance: coast, stepped: false }
  const dir = { x: (to.x - p.x) / length, y: (to.y - p.y) / length }
  // Partway up a step, a coasting avatar drops back to the floor it stood on.
  let d = 0, level = 0, z = fall === null ? climbPace(world, avatar, p, dir).z : p.z, rise = 0, stepped = false
  const dt = FRAME_MS / 1000
  for (let t = FRAME_MS / 2; t < STOP_MS; t += FRAME_MS) {
    const step = speed * (1 - t / STOP_MS) * dt
    level += step
    if (stepped) continue
    // Off an edge it falls, keeping its pace across, until it lands.
    if (fall !== null) {
      d += step
      const floor = world.floorHeight(avatar.region, { x: p.x + dir.x * d, y: p.y + dir.y * d, z })
      z += (fall - GRAVITY * dt / 2) * dt
      fall -= GRAVITY * dt
      if (z <= floor) { z = floor; fall = null; rise = 0 }
      continue
    }
    // As a step does, it reads the slope just ahead of the feet, or else where the step ends.
    const at = (s: number) => climbPace(world, avatar, { x: p.x + dir.x * (d + s), y: p.y + dir.y * (d + s), z }, dir, s)
    const near = at(0.01)
    const end = near.rise ? null : at(step)
    const ahead = end?.rise ? { ...near, pace: end.pace, rise: end.rise } : near
    // A coasting avatar doesn't go up a step, so the coast ends at its foot.
    if (ahead.object && ahead.z - z > (step + 0.01) * Math.max(rise, ahead.rise) + 1e-3) { stepped = true; continue }
    if (ahead.z < z - FOLLOW_DOWN_SPEED * dt) { fall = 0; d += step; continue }
    d += step * ahead.pace
    z = ahead.z
    rise = ahead.rise
  }
  return { distance: coast * d / level, stepped }
}

export function walkAvatar(world: World, avatar: WorldAvatar, to: Vector, opts: WalkAvatarOptions = {}): Promise<void> {
  return play(world, avatar, 'walkAvatar', move => {
    let ran = false
    move.finally(() => { if (ran) world.attemptAvatarMovement(avatar, 'walk') })
    const speed = () => avatar.info & AGENT_ALWAYS_RUN ? RUN_SPEED : WALK_SPEED
    // Once forward comes up the avatar slows evenly to rest over STOP_MS.
    const coast = () => speed() * STOP_MS / 2000
    const walk = () => {
      move.hold(['forward'])
      // A climb slows the avatar, so it keeps forward held until it is a coast from the goal, at the
      // pace it will keep along the way, or stops getting anywhere.
      let last: Vector | null = null
      const release = () => {
        const p = avatar.position
        const moved = !last || p.x !== last.x || p.y !== last.y || p.z !== last.z
        // Another frame held is worth it while the coast falls short by more than a frame's travel.
        const travel = last ? Math.hypot(p.x - last.x, p.y - last.y) : speed() * FRAME_MS / 1000
        last = p
        const along = coastAlong(world, avatar, p, to, speed(), coast())
        const left = ahead(avatar, to) - along.distance
        // Up a step it goes on a whole coast past the top, so it stops at the foot if that is nearer.
        if (moved && left > travel && !(along.stepped && left < coast() / 2)) return move.after(FRAME_MS, release)
        move.release(['forward'])
        move.when(() => standing(world, avatar), move.done)
      }
      move.after(Math.max(0, ahead(avatar, to) - coast()) / speed() * 1000, release)
    }
    const go = () => {
      if (opts.run && !(avatar.info & AGENT_ALWAYS_RUN)) ran = world.attemptAvatarMovement(avatar, 'alwaysrun').allowed
      const p = avatar.position
      // Closer than the coast after a release, any press would overshoot.
      if (Math.hypot(to.x - p.x, to.y - p.y) <= coast()) return move.done()
      turnToward(world, avatar, to, move, walk)
    }
    if (avatar.info & AGENT_FLYING) world.setFlying(avatar, false)
    move.require(() => !(avatar.info & AGENT_FLYING), 'took off')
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
      move.hold(keys)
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
      // nearest the planned hold, and let go together of keys whose holds end in that frame.
      const pressed = world.clock.now
      const groups: { at: number, keys: MovementKey[] }[] = []
      for (const { key, hold } of releases) {
        const last = groups.at(-1)
        if (last && pressed + hold < last.at) { last.keys.push(key); continue }
        const from = last?.at ?? pressed
        groups.push({ at: from + FRAME_MS * Math.max(0, Math.round((pressed + hold - from) / FRAME_MS)) + FRAME_MS / 2, keys: [key] })
      }
      for (const [i, { at, keys }] of groups.entries()) {
        move.after(at - pressed, () => {
          move.release(keys)
          if (i === groups.length - 1) move.when(() => hovering(world, avatar), move.done)
        })
      }
    }
    const go = () => {
      const p = avatar.position
      if (Math.hypot(to.x - p.x, to.y - p.y) > NEAR) turnToward(world, avatar, to, move, fly)
      else fly()
    }
    const takeOff = () => {
      if (!(avatar.info & AGENT_FLYING)) {
        const action = world.setFlying(avatar, true)
        if (!action.allowed) return move.fail(new Error(`flyAvatar: the avatar cannot fly (${action.reason})`))
      }
      move.require(() => !!(avatar.info & AGENT_FLYING), 'stopped flying')
      move.when(() => hovering(world, avatar), go)
    }
    if (avatar.info & AGENT_FLYING || !turning(avatar)) takeOff()
    else move.when(() => !turning(avatar), takeOff)
  })
}

export function jumpAvatar(world: World, avatar: WorldAvatar): Promise<void> {
  return play(world, avatar, 'jumpAvatar', move => {
    if (avatar.info & AGENT_FLYING) return move.fail(new Error('jumpAvatar: the avatar is flying'))
    move.require(() => !(avatar.info & AGENT_FLYING), 'took off')
    const jump = () => {
      move.hold(['up'])
      if (world.locomotion(avatar) !== 'PreJumping') return move.fail(new Error('jumpAvatar: the avatar cannot jump'))
      move.after(JUMP_TAP_MS, () => {
        move.release(['up'])
        move.when(() => standing(world, avatar), move.done)
      })
    }
    if (standing(world, avatar)) jump()
    else move.when(() => standing(world, avatar), jump)
  })
}
