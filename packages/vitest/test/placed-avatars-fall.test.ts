import { describe, expect, it } from 'vitest'
import { AGENT_FLYING, AGENT_IN_AIR, AGENT_WALKING, loadLinkset, World } from '../src/index.js'
import type { Vector, WorldAvatar } from '../src/index.js'

// In-world: a standing avatar teleported above a 0.5 m box on the Aditi beta grid (SLua Tideland,
// i doll, 2026-12-23), sampled by a worn script every 0.05 s, with llTeleportAgent and the
// viewer's teleport. Teleported 0.15, 0.2, 0.3, 0.5, 1, 3 or 8 m up, it read "Falling Down" with
// AGENT_IN_AIR from its first sample, fell to the box, read "Landing" (3 m) or "Soft Landing"
// (8 m) with no flags, then "Standing" at its standing height. Forward held during a 3 m fall
// carried it on forward, and after a moment of "Landing" it walked on; rezless walks on at once.
// Up to 0.1 m above standing height (0.03, 0.05, 0.1) it never read "Falling Down" and settled
// onto the box, so the limit lies between 0.1 and 0.15 m. It read "Landing" for a moment there, as
// after a teleport straight onto the box, so that comes from the teleport. Held up 3 or 8 m by
// llMoveToTarget in a worn object and let go, it fell and landed the same way. A worn object heard
// moving_start as the fall began and moving_end once it landed, for 0.15 m as for 3 m; rezless
// doesn't model the extra pairs that flickered for about 2 s after landing. Second Life places avatars only
// through teleports and logins: a teleport shorter than about 1 m did not happen and left the
// avatar frozen in place reading "Hovering", and a login after logging off in flight came back
// flying. Neither puts a standing avatar in the air.

const KEY = '00000000-0000-4000-8000-000000001033'
const GROUND = 22
const STAND = 0.975
const v = (x: number, y: number, z: number) => ({ x, y, z })

function scene(placedAvatarsFall = true, at = v(100, 100, GROUND + 3)) {
  const world = new World({ placedAvatarsFall })
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND })
  const avatar = world.addAvatar({ region: 'home', key: KEY, username: 'placed', position: at })
  return { world, avatar }
}

const state = (world: World, avatar: WorldAvatar) => world.locomotion(avatar) ?? 'Standing'

/** The states the avatar reads, frame by frame, over `ms`. */
function states(world: World, avatar: WorldAvatar, ms: number) {
  const seen = [state(world, avatar)]
  for (let t = 0; t < ms; t += 22) {
    world.advanceTime(22)
    if (state(world, avatar) !== seen.at(-1)) seen.push(state(world, avatar))
  }
  return seen
}

/** A 10 m box 0.5 m thick with its top at `top`, under the avatar. */
async function box(world: World, top: number, params = '') {
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: KEY, position: v(100, 100, top - 0.25),
    prims: [{ scripts: [{ name: 'set', source: { source: `default { state_entry() { ${params} } }` } }] }],
  })
  linkset.prims[0]!.params.size = v(10, 10, 0.5)
  scripts.set!.start()
  return linkset
}

describe('a world with placedAvatarsFall', () => {
  it('drops an avatar added 3 m up to the ground, reading "Falling Down" and then "Landing"', () => {
    const { world, avatar } = scene()
    world.advanceTime(100)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    expect(avatar.velocity.z).toBeLessThan(0)
    expect(states(world, avatar, 3000)).toEqual(['Falling Down', 'Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
    expect(avatar.info).toBe(0)
    expect(avatar.velocity).toEqual(v(0, 0, 0))
  })

  it('lands an avatar added 8 m up with "Soft Landing"', () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND + 8))
    expect(states(world, avatar, 5000)).toEqual(['Standing', 'Falling Down', 'Soft Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
  })

  it('ends the reporter\'s example at 22.975, idle and then walking', () => {
    const { world, avatar } = scene(true, v(100, 100, 25))
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(22.975, 6)
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(3000)
    expect(avatar.position.x).toBeGreaterThan(105)
    expect(avatar.position.z).toBeCloseTo(22.975, 6)
    expect(state(world, avatar)).toBe('Walking')
  })

  it('carries a walker forward as it falls and walks on once it lands', () => {
    const { world, avatar } = scene()
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(300)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & (AGENT_IN_AIR | AGENT_WALKING)).toBe(AGENT_IN_AIR)
    expect(avatar.position.x).toBeGreaterThan(100)
    world.advanceTime(1500)
    expect(state(world, avatar)).toBe('Walking')
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
  })

  it('turns an avatar with a turning key held once it has landed', () => {
    const { world, avatar } = scene()
    world.holdKeys(avatar, ['turnLeft'])
    world.advanceTime(3000)
    expect(avatar.position).toEqual(v(100, 100, GROUND + STAND))
    expect(state(world, avatar)).toBe('Turning Left')
  })

  it('drops an avatar whose position a test sets in the air as it drops one added there', () => {
    const added = scene()
    const moved = scene(true, v(100, 100, GROUND + STAND))
    moved.world.advanceTime(1000)
    moved.avatar.position = v(100, 100, GROUND + 3)
    const track = (s: typeof added) => Array.from({ length: 60 }, () => {
      s.world.advanceTime(50)
      return [Math.round(s.avatar.position.z * 1e6) / 1e6, state(s.world, s.avatar), s.avatar.info]
    })
    expect(track(moved)).toEqual(track(added))
  })

  it('reads the position the test set until the clock moves', () => {
    const { world, avatar } = scene()
    expect(avatar.position).toEqual(v(100, 100, GROUND + 3))
    expect(state(world, avatar)).toBe('Standing')
    world.advanceTime(3000)
    avatar.position = v(120, 120, GROUND + 9)
    expect(avatar.position).toEqual(v(120, 120, GROUND + 9))
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
    world.advanceTime(0)
    expect(avatar.position).toEqual(v(120, 120, GROUND + 9))
    expect(state(world, avatar)).toBe('Standing')
    world.advanceTime(50)
    expect(avatar.position.z).toBeLessThan(GROUND + 9)
  })

  it('keeps a placed avatar as placed while a script starts before the clock moves', async () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND + 0.05))
    const start = async () => {
      const { scripts } = await loadLinkset({ world, region: 'home', owner: KEY, position: v(50, 50, 30),
        prims: [{ scripts: [{ name: 'idle', source: { source: 'default { state_entry() {} }' } }] }] })
      scripts.idle!.start()
    }
    await start()
    expect(avatar.position).toEqual(v(100, 100, GROUND + STAND + 0.05))
    avatar.position = v(100, 100, GROUND + 3)
    await start()
    expect(avatar.position).toEqual(v(100, 100, GROUND + 3))
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
  })

  it('ends a fall in the same place however the clock is stepped', () => {
    const ends = [5000, 500, 22, 7].map(by => {
      const { world, avatar } = scene(true, v(100, 100, GROUND + 6))
      world.holdKeys(avatar, ['forward'])
      for (let t = 0; t < 1500; t += by) world.advanceTime(Math.min(by, 1500 - t))
      world.releaseKeys(avatar)
      for (let t = 0; t < 3500; t += by) world.advanceTime(Math.min(by, 3500 - t))
      return avatar.position
    })
    for (const end of ends.slice(1)) {
      expect(Math.abs(end.x - ends[0]!.x)).toBeLessThan(0.06)
      expect(end.z).toBeCloseTo(ends[0]!.z, 6)
    }
  })

  /** Worn object that keeps each moving event with the avatar's height, and how to read it. */
  async function wornLog(world: World) {
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: KEY, position: v(100, 100, GROUND + STAND),
      prims: [{ scripts: [{ name: 'log', source: { source: `
list got;
default {
  moving_start() { got += ["ms", llGetPos()]; }
  moving_end() { got += ["me", llGetPos()]; }
}
` } }] }],
    })
    linkset.attachToAvatar(KEY, 1)
    scripts.log!.start()
    return () => scripts.log!.global('got') as Array<string | Vector>
  }

  it.each([
    ['added 3 m up', 3, false],
    ['added 0.2 m above its standing height', STAND + 0.2, false],
    ['added 0.15 m above its standing height', STAND + 0.15, false],
    ['moved 3 m up', 3, true],
    ['moved 0.15 m above its standing height', STAND + 0.15, true],
  ] as const)('tells worn objects one moving_start as an avatar %s falls and one moving_end once it lands', async (_what, up, moved) => {
    const { world, avatar } = scene(true, v(100, 100, moved ? GROUND + STAND : GROUND + up))
    const got = await wornLog(world)
    if (moved) {
      world.advanceTime(1000)
      avatar.position = v(100, 100, GROUND + up)
    }
    world.advanceTime(4000)
    expect(got().filter(g => typeof g === 'string')).toEqual(['ms', 'me'])
    expect((got()[1] as Vector).z).toBeGreaterThan(GROUND + STAND)
    expect((got()[3] as Vector).z).toBeCloseTo(GROUND + STAND, 5)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
  })

  it.each([0, 0.05])('tells worn objects of an avatar moved to %f m above its standing height as it does without the option', async (above) => {
    const heard = async (placedAvatarsFall: boolean) => {
      const { world, avatar } = scene(placedAvatarsFall, v(100, 100, GROUND + STAND))
      const got = await wornLog(world)
      world.advanceTime(1000)
      avatar.position = v(110, 100, GROUND + STAND + above)
      world.advanceTime(2000)
      return got()
    }
    const on = await heard(true), off = await heard(false)
    expect(on.filter(g => typeof g === 'string')).toEqual(['ms', 'me'])
    expect(off.filter(g => typeof g === 'string')).toEqual(['ms', 'me'])
    expect(on[1]).toEqual(off[1])
    // By the time moving_end runs, the avatar has settled onto the floor.
    expect((on[3] as Vector).z).toBeCloseTo(GROUND + STAND, 5)
  })

  it('lands on a solid prim and on a solid world.addObject object below', async () => {
    const prim = scene(true, v(100, 100, 30))
    await box(prim.world, 26)
    prim.world.advanceTime(3000)
    expect(prim.avatar.position.z).toBeCloseTo(26 + STAND, 5)
    const object = scene(true, v(100, 100, 30))
    object.world.addObject({ region: 'home', position: v(100, 100, 25.75), size: v(4, 4, 0.5) })
    object.world.advanceTime(3000)
    expect(object.avatar.position.z).toBeCloseTo(26 + STAND, 5)
  })

  it.each([
    ['a phantom prim', 'llSetStatus(STATUS_PHANTOM, TRUE);'],
    ['a volume detect prim', 'llVolumeDetect(TRUE);'],
  ])('falls through %s', async (_what, params) => {
    const { world, avatar } = scene(true, v(100, 100, 30))
    await box(world, 26, params)
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })

  it('falls through a phantom world.addObject object', () => {
    const { world, avatar } = scene(true, v(100, 100, 30))
    world.addObject({ region: 'home', position: v(100, 100, 25.75), size: v(4, 4, 0.5), phantom: true })
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })

  it.each([0, 0.03, 0.05, 0.08, 0.1])('settles an avatar placed %f m above its standing height onto the floor without a fall', (above) => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND + above))
    expect(states(world, avatar, 2000)).toEqual(['Standing'])
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
    expect(avatar.info).toBe(0)
  })

  it('drops an avatar placed 0.15 m above its standing height', () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND + 0.15))
    expect(states(world, avatar, 2000)).toEqual(['Standing', 'Falling Down', 'Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
  })

  it.each([
    ['a teleport', (world: World, avatar: WorldAvatar) => { world.teleportAvatar(avatar, v(120, 120, GROUND + STAND)) }],
    ['a stand', (world: World, avatar: WorldAvatar) => { world.sitAvatarOnGround(avatar); world.advanceTime(1000); world.standAvatar(avatar) }],
  ] as const)('drops an avatar placed in the air while it lands from %s', (_what, move) => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND))
    world.advanceTime(1000)
    move(world, avatar)
    avatar.position = v(100, 100, GROUND + 3)
    world.advanceTime(22)
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    expect(states(world, avatar, 3000)).toEqual(['Falling Down', 'Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
    expect(avatar.info).toBe(0)
  })

  it('drops an avatar placed in the air while it lands from walking off an edge as one added there', async () => {
    const { world, avatar } = scene(true, v(100, 100, 25 + STAND))
    await box(world, 25)
    world.advanceTime(500)
    world.holdKeys(avatar, ['forward'])
    for (let t = 0; t < 5000 && state(world, avatar) !== 'Falling Down'; t += 22) world.advanceTime(22)
    world.releaseKeys(avatar)
    for (let t = 0; t < 5000 && state(world, avatar) === 'Falling Down'; t += 22) world.advanceTime(22)
    expect(state(world, avatar)).toBe('Landing')
    avatar.position = v(150, 150, GROUND + 3)
    world.advanceTime(22)
    expect(states(world, avatar, 3000)).toEqual(['Falling Down', 'Landing', 'Standing'])
    expect(avatar.info).toBe(0)
  })

  it('stands an avatar placed on the floor while it lands from a teleport', () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND))
    world.advanceTime(1000)
    world.teleportAvatar(avatar, v(120, 120, GROUND + 6))
    avatar.position = v(100, 100, GROUND + STAND)
    expect(states(world, avatar, 2000)).toEqual(['Falling Down', 'Standing'])
    expect(avatar.position.z).toBe(GROUND + STAND)
    expect(avatar.info).toBe(0)
  })

  it('keeps a flying avatar where it is put', () => {
    const world = new World({ placedAvatarsFall: true })
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND })
    const avatar = world.addAvatar({ region: 'home', key: KEY, username: 'placed', position: v(100, 100, 30), info: AGENT_FLYING })
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(30)
    avatar.position = v(100, 100, 40)
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(40)
  })

  it('keeps an avatar placed below the terrain where it is', () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND - 5))
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(GROUND - 5)
  })

  it('keeps a seated avatar on its seat and a ground-sitting one where it sits', async () => {
    const { world, avatar } = scene(true, v(100, 100, GROUND + STAND))
    const seat = await box(world, 30)
    world.advanceTime(500)
    expect(world.sitAvatar(avatar, seat.prims[0]!)).toBe(true)
    world.advanceTime(1000)
    const seated = avatar.position
    world.advanceTime(3000)
    expect(avatar.position).toEqual(seated)

    const ground = scene(true, v(100, 100, GROUND + STAND))
    ground.world.advanceTime(500)
    ground.world.sitAvatarOnGround(ground.avatar)
    ground.world.advanceTime(1000)
    const sitting = ground.avatar.position
    ground.world.advanceTime(3000)
    expect(ground.avatar.position).toEqual(sitting)
  })
})

describe('a world without placedAvatarsFall', () => {
  it.each([0, 1000])('keeps the height of an avatar moved into the air %i ms after it was added', (wait) => {
    const { world, avatar } = scene(false, v(100, 100, GROUND + STAND))
    world.advanceTime(wait)
    avatar.position = v(100, 100, GROUND + 3)
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(GROUND + 3)
    expect(state(world, avatar)).toBe('Walking')
  })

  it('drops a placed avatar once it flies and lands, and not when it only lands', () => {
    const { world, avatar } = scene(false)
    world.advanceTime(1000)
    world.attemptAvatarMovement(avatar, 'land')
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(GROUND + 3)
    world.attemptAvatarMovement(avatar, 'fly')
    world.attemptAvatarMovement(avatar, 'land')
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
    expect(avatar.info).toBe(0)
    expect(avatar.velocity).toEqual(v(0, 0, 0))
    expect(state(world, avatar)).toBe('Standing')
  })
})

describe('placedAvatarsFall', () => {
  const moves: Record<string, (world: World, avatar: WorldAvatar) => void | Promise<void>> = {
    'a teleport into the air': (world, avatar) => { world.teleportAvatar(avatar, v(120, 120, GROUND + 6)) },
    'a logoff and a logon in the air': (world, avatar) => {
      world.logOffAvatar(avatar)
      world.advanceTime(500)
      world.logOnAvatar(avatar, { position: v(120, 120, GROUND + 6) })
    },
    'a stand from a raised seat': async (world, avatar) => {
      const seat = await box(world, 30)
      world.sitAvatar(avatar, seat.prims[0]!)
      world.advanceTime(1500)
      world.standAvatar(avatar)
    },
    'a push up': (world, avatar) => world.pushAvatar(avatar, v(0, 0, 12)),
    'a jump': (world, avatar) => { void world.jumpAvatar(avatar).catch(() => {}) },
  }
  it.each(Object.keys(moves))('leaves %s as it was without the option', async (move) => {
    const track = async (placedAvatarsFall: boolean) => {
      const { world, avatar } = scene(placedAvatarsFall, v(100, 100, GROUND + STAND))
      world.advanceTime(1000)
      await moves[move]!(world, avatar)
      return Array.from({ length: 80 }, () => {
        world.advanceTime(50)
        return [avatar.position, state(world, avatar), avatar.info]
      })
    }
    expect(await track(true)).toEqual(await track(false))
  })
})
