import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { WorldAvatar } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlSetKeyframedMotion
// https://wiki.secondlife.com/wiki/LlSetRegionPos
// In-world: the runs cited in sinking-floor.test.ts. However its floor changed, an avatar that had
// stood on it ended up standing on what was then under it. These checks hold rezless to that for
// every change and gait, and to the same result however a test steps the clock. An avatar a test
// places in mid-air keeps its height: that is how rezless lets tests place avatars, not a
// measurement. Second Life wasn't measured for it.

const OWNER = '00000000-0000-4000-8000-000000001000'
const GROUND = 22
const TOP = 30.25
const STAND = 0.975
const v = (x: number, y: number, z: number) => ({ x, y, z })
const convex = 'llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);'

const changes: Record<string, string> = {
  'deleted': 'llDie();',
  'moved 50 m sideways': 'llSetRegionPos(llGetPos() + <50, 0, 0>);',
  'lowered 5 m': 'llSetRegionPos(llGetPos() - <0, 0, 5>);',
  'lowered 0.1 m': 'llSetPos(llGetPos() - <0, 0, 0.1>);',
  'made phantom': 'llSetStatus(STATUS_PHANTOM, TRUE);',
  'made 0.1 m thin': 'llSetScale(<40, 40, 0.1>);',
  'keyframed 3 m down in 3 s': `${convex} llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`,
  'keyframed 5 m down in 0.5 s': `${convex} llSetKeyframedMotion([<0, 0, -5>, 0.5], [KFM_DATA, KFM_TRANSLATION]);`,
  'keyframed 2 m down and up with KFM_PING_PONG': `${convex} llSetKeyframedMotion([<0, 0, -2>, 1.0], [KFM_DATA, KFM_TRANSLATION, KFM_MODE, KFM_PING_PONG]);`,
  'keyframed 3 m up in 3 s': `${convex} llSetKeyframedMotion([<0, 0, 3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`,
  'keyframed 60 m across and 3 m down in 3 s': `${convex} llSetKeyframedMotion([<60, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`,
  'lowered 5 m and keyframed 1 m down in 1 s': `${convex} llSetRegionPos(llGetPos() - <0, 0, 5>); llSetKeyframedMotion([<0, 0, -1>, 1.0], [KFM_DATA, KFM_TRANSLATION]);`,
  'moved 50 m sideways and keyframed 1 m down in 1 s': `${convex} llSetRegionPos(llGetPos() + <50, 0, 0>); llSetKeyframedMotion([<0, 0, -1>, 1.0], [KFM_DATA, KFM_TRANSLATION]);`,
}

const gaits: Record<string, (world: World, avatar: WorldAvatar) => void> = {
  still: () => {},
  turning: (world, avatar) => world.holdKeys(avatar, ['turnLeft']),
  walking: (world, avatar) => world.holdKeys(avatar, ['forward']),
  crouching: (world, avatar) => world.holdKeys(avatar, ['down']),
}

/** Advance the clock `ms` in steps of `by`. */
const advance = (world: World, ms: number, by: number) => { for (let t = 0; t < ms; t += by) world.advanceTime(Math.min(by, ms - t)) }

/** A box `size` across and 0.5 m thick with its top at `top`, whose script runs `action` `delay` ms after it starts. */
async function box(world: World, top: number, size: number, action?: string, delay = 3500) {
  const source = action === undefined ? undefined
    : `default { state_entry() { llSetTimerEvent(${delay / 1000}); } timer() { llSetTimerEvent(0); ${action} } }`
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(100, 100, top - 0.25),
    prims: [source ? { scripts: [{ name: 'change', source: { source } }] } : {}],
  })
  linkset.prims[0]!.params.size = v(size, size, 0.5)
  for (const script of Object.values(scripts)) script.start()
  return linkset
}

/** An avatar on a 40 m box whose script runs `action`, with a 40 m box `below` m lower if given. */
async function scene(action: string, below?: number, delay?: number) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND })
  const floor = await box(world, TOP, 40, action, delay)
  if (below) await box(world, TOP - below, 40)
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
  return { world, avatar, floor }
}

describe('a changing floor, however the clock is stepped', () => {
  const cases = Object.keys(changes).flatMap(change => Object.keys(gaits).flatMap(gait => [0, 1.375, 8].map(below => [change, gait, below] as const)))
  it.each(cases)('leaves an avatar in the same place when its floor is %s, %s, with a box %f m below', async (change, gait, below) => {
    const ends: Array<{ x: number, z: number }> = []
    for (const by of [100000, 22, 7, 1]) {
      const { world, avatar } = await scene(changes[change]!, below)
      world.advanceTime(500)
      gaits[gait]!(world, avatar)
      advance(world, 7100, by)
      ends.push({ x: avatar.position.x, z: avatar.position.z })
    }
    for (const end of ends.slice(1)) {
      expect(Math.abs(end.x - ends[0]!.x)).toBeLessThan(0.06)
      expect(Math.abs(end.z - ends[0]!.z)).toBeLessThan(0.03)
    }
  }, 60000)
})

describe('an avatar whose floor changes', () => {
  const kept = Object.keys(changes).filter(change => !/up|PING_PONG/.test(change))
  const cases = kept.flatMap(change => Object.keys(gaits).flatMap(gait => [1, 100, 700, 3500].map(delay => [change, gait, delay] as const)))
  it.each(cases)('ends up standing on what is under it when its floor is %s, %s, %i ms in', async (change, gait, delay) => {
    const { world, avatar } = await scene(changes[change]!, 8, delay)
    if (delay > 1) gaits[gait]!(world, avatar)
    world.advanceTime(1500)
    world.releaseKeys(avatar)
    world.advanceTime(9000)
    expect(Math.abs(avatar.position.z - world.floorHeight('home', avatar.position))).toBeLessThan(0.02)
  })

  it.each(Array.from({ length: 28 }, (_, i) => 300 + i * 100))(
    'lands on the terrain when its floor is deleted %i ms into a jump', async (ms) => {
      const { world, avatar, floor } = await scene('')
      world.advanceTime(500)
      void world.jumpAvatar(avatar).catch(() => {})
      world.advanceTime(ms)
      floor.remove()
      world.advanceTime(8000)
      expect(Math.abs(avatar.position.z - GROUND - STAND)).toBeLessThan(0.02)
    })

  it.each(['moved 50 m sideways', 'moved 50 m sideways and keyframed 1 m down in 1 s'])(
    'stays behind when its floor is %s', async (change) => {
      const { world, avatar } = await scene(changes[change]!, 8)
      world.advanceTime(8000)
      expect(Math.abs(avatar.position.x - 100)).toBeLessThan(1)
    })
})

describe('an avatar a test moves into the air', () => {
  const cases = ['keyframed 3 m down in 3 s', 'keyframed 2 m down and up with KFM_PING_PONG', 'keyframed 3 m up in 3 s']
    .flatMap(change => [3000, 3700, 4000].map(ms => [change, ms] as const))
  it.each(cases)('keeps its height when moved off a floor %s at %i ms', async (change, ms) => {
    const { world, avatar } = await scene(changes[change]!)
    world.advanceTime(ms)
    avatar.position = v(150, 150, 40)
    world.advanceTime(5000)
    expect(avatar.position.z).toBe(40)
  })
})

describe('an avatar a test places in the air', () => {
  const placed = () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'placed', position: v(100, 100, GROUND + 3) })
    world.advanceTime(3000)
    return { world, avatar }
  }

  it('keeps its height, even after landing without flying', () => {
    const { world, avatar } = placed()
    expect(avatar.position.z).toBe(GROUND + 3)
    world.attemptAvatarMovement(avatar, 'land')
    world.advanceTime(3000)
    expect(avatar.position.z).toBe(GROUND + 3)
  })

  it('falls to the ground and stands there once it flies and lands', () => {
    const { world, avatar } = placed()
    world.attemptAvatarMovement(avatar, 'fly')
    world.attemptAvatarMovement(avatar, 'land')
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 6)
    expect(avatar.info).toBe(0)
    expect(avatar.velocity).toEqual(v(0, 0, 0))
    expect(world.locomotion(avatar) ?? 'Standing').toBe('Standing')
  })
})
