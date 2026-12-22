import { describe, expect, it } from 'vitest'
import { AGENT_IN_AIR, loadLinkset, World } from '../src/index.js'
import type { Vector, WorldAvatar } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlDie
// https://wiki.secondlife.com/wiki/LlSetRegionPos
// https://wiki.secondlife.com/wiki/LlSetPos
// https://wiki.secondlife.com/wiki/LlSetStatus
// https://wiki.secondlife.com/wiki/LlSetScale
// https://wiki.secondlife.com/wiki/LlSetKeyframedMotion
// https://wiki.secondlife.com/wiki/LlBreakLink
// In-world: SLua Tideland on the Aditi beta grid (2026-12-22). An avatar stood on a 40 × 40 × 0.5 m
// box 8 m above a 50 × 50 m box. It wore a box on the chest whose LSL (Mono) script logged
// llGetPos, llGetVel, llGetAnimation and llGetAgentInfo every 0.05 s, and moving_start and
// moving_end, from the moment it told the upper box to change. The avatar had not moved since a
// teleport, had walked forward for 1 s and stopped 2.5 s before, held the turn-left key, or walked
// forward. A crouching avatar, holding the down key, was measured with the box deleted, lowered
// 0.5 m, made phantom and made thinner.
// - The box deleted with llDie or moved 50 m sideways with llSetRegionPos: the avatar fell 8 m onto
//   the lower box whatever it was doing, and so did a standing one when the box, as a child prim, was
//   broken off with llBreakLink and deleted. It fell from the moment of the change, reading "Standing", then "Striding" and "Walking" with
//   AGENT_IN_AIR from about 0.3 s, "Falling Down" from about 0.6 s, and "Soft Landing" on landing at
//   about 12 m/s, then "Standing".
// - The box lowered once with llSetRegionPos by 0.5 or 5 m, or with llSetPos by 0.1 m, or by 0.05 m
//   20 times with llSetPos: the avatar fell, or stepped down, onto it whatever it was doing. After
//   5 m it read "Falling Down" and landed "Landing" at about 9.5 m/s, then read "Walking" for a
//   moment and "Standing".
// - The box keyframed 3 m down in 3 s: the avatar went down with it at its speed whatever it was
//   doing, with llGetVel reading -1 m/s. Keyframed 5 m down in 0.5 s, it carried a standing or
//   walking avatar the same way at -10 m/s, and keyframed 2 m up and down in 1 s with
//   KFM_PING_PONG, a standing one up and down at 2 m/s with no throw where it turned. Keyframed
//   3 m down in 3 s and deleted with llDie after 1 s, it left a standing or walking avatar falling
//   on from -1 m/s onto the lower box.
// - The box made phantom with llSetStatus, made 0.1 m thin with llSetScale, or (as a child prim)
//   lowered 0.5 m with llSetLinkPrimitiveParamsFast: an avatar that wasn't moving, since a teleport
//   or since a walk, stayed where it was in the air, for 10 s; a turning or walking one fell onto
//   what was then under it, and so did a crouching one on the phantom or thinned box. An avatar left standing above the thinned box fell onto it once it
//   turned.
// - Worn objects heard moving_start as the avatar started down and moving_end once it had landed,
//   for a 0.1 m step down as for a fall.

const OWNER = '00000000-0000-4000-8000-000000001000'
const GROUND = 22
const TOP = 30.25
const LOWER = 23.5
const STAND = 0.975
const CHANGE_MS = 3500
const v = (x: number, y: number, z: number) => ({ x, y, z })
/** What llGetAnimation reads: "Standing" for an avatar that has never moved. */
const state = (world: World, avatar: WorldAvatar) => world.locomotion(avatar) ?? 'Standing'

type Gait = 'still' | 'stopped' | 'turning' | 'walking' | 'crouching'
const gaits: Gait[] = ['still', 'stopped', 'turning', 'walking']

/** A script in the upper box that runs `action` CHANGE_MS after it starts. */
const at = (action: string) => `
default {
  state_entry() { llSetTimerEvent(${CHANGE_MS / 1000}); }
  timer() {
    llSetTimerEvent(0);
    ${action}
  }
}
`

interface Options {
  /** The upper box is a child prim of a small root 30 m to the side. */
  child?: boolean
  /** No lower box. */
  noLower?: boolean
  childSource?: string
  /** Owners grant every permission a script asks for. */
  grant?: boolean
}

/** An avatar on a 40 × 40 × 0.5 m box whose top is TOP, 6.75 m above a 60 × 60 m box. */
async function fixture(gait: Gait, source: string, opts: Options = {}) {
  const world = new World(opts.grant ? { autoGrantPermissions: () => true } : {})
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
  if (!opts.noLower) {
    const { linkset } = await loadLinkset({ world, region: 'home', position: v(100, 100, LOWER - 0.25), prims: [{}] })
    linkset.prims[0]!.params.size = v(60, 60, 0.5)
  }
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(88, 100, TOP + STAND) })
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: opts.child ? v(100, 130, TOP - 0.25) : v(100, 100, TOP - 0.25),
    prims: opts.child
      ? [{ scripts: [{ name: 'change', source: { source } }] }, { scripts: opts.childSource ? [{ name: 'child', source: { source: opts.childSource } }] : [] }]
      : [{ scripts: [{ name: 'change', source: { source } }] }],
  })
  const floor = linkset.prims.at(-1)!
  floor.params.size = v(40, 40, 0.5)
  if (opts.child) floor.params.position = v(0, -30, 0)
  for (const script of Object.values(scripts)) script.start()
  const ms = (t: number) => world.advanceTime(t)
  if (gait === 'stopped') { ms(500); world.holdKeys(avatar, ['forward']); ms(1000); world.releaseKeys(avatar); ms(CHANGE_MS - 1500) }
  else if (gait === 'turning') { ms(2000); world.holdKeys(avatar, ['turnLeft']); ms(CHANGE_MS - 2000) }
  else if (gait === 'walking') { ms(2500); world.holdKeys(avatar, ['forward']); ms(CHANGE_MS - 2500) }
  else if (gait === 'crouching') { ms(2000); world.holdKeys(avatar, ['down']); ms(CHANGE_MS - 2000) }
  else ms(CHANGE_MS)
  return { world, avatar, linkset, floor, scripts }
}

const removals: Array<[string, string]> = [
  ['deleted with llDie', 'llDie();'],
  ['moved 50 m sideways', 'llSetRegionPos(llGetPos() + <0, 50, 0>);'],
]

describe('a floor that goes from under an avatar', () => {
  it.each([...gaits.flatMap(gait => removals.map(([what, action]) => [gait, what, action] as const)), ['crouching', ...removals[0]!] as const])(
    'drops a %s avatar onto the box below when it is %s', async (gait, _what, action) => {
      const f = await fixture(gait, at(action))
      f.world.advanceTime(4000)
      expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
      expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
    })

  it('drops the avatar of the example onto the terrain when its object is removed', async () => {
    const f = await fixture('still', at(''), { noLower: true })
    f.linkset.remove()
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })

  it('drops an avatar added before its floor was sized when the floor is deleted', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
    const { linkset } = await loadLinkset({ world, region: 'home', position: v(100, 100, TOP - 0.25), prims: [{}] })
    linkset.prims[0]!.params.size = v(60, 60, 0.5)
    world.advanceTime(1000)
    linkset.remove()
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })

  it('drops a standing avatar when the child prim it stands on is broken off and deleted', async () => {
    const f = await fixture('still', `
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); llSetTimerEvent(${CHANGE_MS / 1000}); }
  timer() { llSetTimerEvent(0); llBreakLink(2); }
}
`, {
      child: true, grant: true,
      childSource: 'default { changed(integer c) { if (c & CHANGED_LINK && llGetNumberOfPrims() == 1) llDie(); } }',
    })
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it('plays out the fall as walking off an edge does, landing softly', async () => {
    const f = await fixture('still', at('llDie();'))
    const seen: Array<{ t: number, anim: string | undefined, air: boolean }> = []
    for (let t = 0; t < 3000; t += 22) {
      f.world.advanceTime(22)
      seen.push({ t, anim: state(f.world, f.avatar), air: !!(f.avatar.info & AGENT_IN_AIR) })
    }
    const states = seen.map(s => s.anim).filter((s, i, all) => s !== all[i - 1])
    expect(states).toEqual(['Standing', 'Striding', 'Falling Down', 'Soft Landing', 'Standing'])
    expect(seen.find(s => s.anim === 'Striding')!.air).toBe(true)
    expect(seen.find(s => s.anim === 'Falling Down')!.t).toBeGreaterThan(400)
  })
})

const lowerings: Array<[string, string, number]> = [
  ['5 m with llSetRegionPos', 'llSetRegionPos(llGetPos() - <0, 0, 5>);', 5],
  ['0.5 m with llSetRegionPos', 'llSetRegionPos(llGetPos() - <0, 0, 0.5>);', 0.5],
  ['0.1 m with llSetPos', 'llSetPos(llGetPos() - <0, 0, 0.1>);', 0.1],
  ['0.05 m 20 times with llSetPos', 'integer i; for (i = 0; i < 20; ++i) llSetPos(llGetPos() - <0, 0, 0.05>);', 1],
]

describe('a floor lowered under an avatar', () => {
  it.each([...gaits.flatMap(gait => lowerings.map(([what, action, by]) => [gait, what, action, by] as const)), ['crouching', ...lowerings[1]!] as const])(
    'brings a %s avatar down onto it when lowered %s', async (gait, _what, action, by) => {
      const f = await fixture(gait, at(action))
      f.world.advanceTime(6000)
      // Twenty steps in single precision end a few micrometres off.
      expect(f.avatar.position.z).toBeCloseTo(TOP - by + STAND, 4)
      expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
    })

  it('lands a standing avatar dropped 5 m "Landing", then "Walking" and "Standing"', async () => {
    const f = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    const states: Array<string | undefined> = []
    for (let t = 0; t < 2500; t += 22) {
      f.world.advanceTime(22)
      const anim = state(f.world, f.avatar)
      if (anim !== states.at(-1)) states.push(anim)
    }
    expect(states).toEqual(['Standing', 'Striding', 'Falling Down', 'Landing', 'Walking', 'Standing'])
  })

  it('tells worn objects moving_start as the avatar starts down and moving_end once it has landed', async () => {
    const f = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    const { linkset, scripts } = await loadLinkset({
      world: f.world, region: 'home', owner: OWNER, position: v(88, 101, TOP + STAND),
      prims: [{ scripts: [{ name: 'log', source: { source: `
list got;
default {
  moving_start() { got += ["ms", llGetPos()]; }
  moving_end() { got += ["me", llGetPos()]; }
}
` } }] }],
    })
    linkset.attachToAvatar(OWNER, 1)
    scripts.log!.start()
    f.world.advanceTime(4000)
    const got = scripts.log!.global('got') as Array<string | Vector>
    expect(got.filter(g => typeof g === 'string')).toEqual(['ms', 'me'])
    // On its way down: in-world moving_start came within 0.1 s of the floor's move.
    expect((got[1] as Vector).z).toBeGreaterThan(TOP + STAND - 0.5)
    expect((got[3] as Vector).z).toBeCloseTo(TOP - 5 + STAND, 5)
  })

  // In-world moving_start came about 0.07 s after the floor moved. rezless sends it 0.22 s after the
  // avatar sets off, as for a walk, so a step down over in less time tells worn objects nothing.
  it.fails('tells worn objects moving_start and moving_end for a 0.1 m step down', async () => {
    const f = await fixture('still', at('llSetPos(llGetPos() - <0, 0, 0.1>);'))
    const { linkset, scripts } = await loadLinkset({
      world: f.world, region: 'home', owner: OWNER, position: v(88, 101, TOP + STAND),
      prims: [{ scripts: [{ name: 'log', source: { source: 'list got; default { moving_start() { got += "ms"; } moving_end() { got += "me"; } }' } }] }],
    })
    linkset.attachToAvatar(OWNER, 1)
    scripts.log!.start()
    f.world.advanceTime(2000)
    expect(scripts.log!.global('got')).toEqual(['ms', 'me'])
  })

  it('gives the same result for one long clock advance as for many short ones', async () => {
    const long = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    long.world.advanceTime(4000)
    const short = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    for (let t = 0; t < 4000; t += 7) short.world.advanceTime(Math.min(7, 4000 - t))
    expect(short.avatar.position).toEqual(long.avatar.position)
    expect(state(short.world, short.avatar)).toBe(state(long.world, long.avatar))
  })

  it('gives the same result for one long clock advance as for many short ones when the object is removed', async () => {
    const long = await fixture('still', at(''))
    long.linkset.remove()
    long.world.advanceTime(4000)
    const short = await fixture('still', at(''))
    short.linkset.remove()
    for (let t = 0; t < 4000; t += 50) short.world.advanceTime(50)
    expect(short.avatar.position).toEqual(long.avatar.position)
  })
})

describe('a floor keyframed down under an avatar', () => {
  const keyframed = (drop: number, s: number) => at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, -${drop}>, ${s}], [KFM_DATA, KFM_TRANSLATION]);`)

  it.each(gaits)('carries a %s avatar down 3 m in 3 s at its speed', async (gait) => {
    const f = await fixture(gait, keyframed(3, 3))
    f.world.advanceTime(1500)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 1)
    expect(f.avatar.velocity.z).toBeCloseTo(-1, 1)
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 3 + STAND, 3)
  })

  it.each(['still', 'walking'] as const)('carries a %s avatar down 5 m in 0.5 s', async (gait) => {
    const f = await fixture(gait, keyframed(5, 0.5))
    f.world.advanceTime(250)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 1)
    expect(f.avatar.velocity.z).toBeCloseTo(-10, 1)
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 5 + STAND, 3)
  })
})

describe('a floor keyframed down that goes from under an avatar', () => {
  it.each(['still', 'walking'] as const)('drops a %s avatar onto the box below when it is deleted on the way down', async (gait) => {
    const f = await fixture(gait, at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);
    llSleep(1.0);
    llDie();`))
    f.world.advanceTime(5000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
    expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
  })
})

describe('a floor lowered and then keyframed down', () => {
  it('drops an avatar onto it rather than carrying it down the jump', async () => {
    const f = await fixture('still', at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetRegionPos(llGetPos() - <0, 0, 5>);
    llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`), { noLower: true })
    while (f.floor.regionPosition().z > TOP - 1) f.world.advanceTime(1)
    f.world.advanceTime(1)
    expect(f.avatar.position.z).toBeGreaterThan(TOP + STAND - 0.01)
    f.world.advanceTime(6000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 8 + STAND, 3)
  })
})

describe('a small floor keyframed down and sideways', () => {
  it('drops a standing avatar once it slides from under it', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<10, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`) } }] }],
    })
    linkset.prims[0]!.params.size = v(2, 2, 0.5)
    scripts.change!.start()
    world.advanceTime(CHANGE_MS + 8000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })
})

describe('a walker leaving a floor keyframed down', () => {
  it('steps up onto a box beside it that the floor sinks below', async () => {
    const f = await fixture('still', at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, -0.5>, 5.0], [KFM_DATA, KFM_TRANSLATION]);`))
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', position: v(125, 100, TOP - 0.25), prims: [{}] })
    linkset.prims[0]!.params.size = v(10, 10, 0.5)
    f.avatar.position = v(119, 100, f.avatar.position.z)
    f.world.advanceTime(1000)
    f.world.holdKeys(f.avatar, ['forward'])
    f.world.advanceTime(2000)
    expect(f.avatar.position.x).toBeGreaterThan(122)
    expect(f.avatar.position.z).toBeCloseTo(TOP + STAND, 3)
  })
})

describe('a floor that stops holding up an avatar that is not moving', () => {
  const changes: Array<[string, string, Options?]> = [
    ['made phantom', 'llSetStatus(STATUS_PHANTOM, TRUE);'],
    ['made 0.1 m thin', 'llSetScale(<40, 40, 0.1>);'],
    ['lowered 0.5 m as a child prim', 'llSetLinkPrimitiveParamsFast(2, [PRIM_POS_LOCAL, <0, -30, -0.5>]);', { child: true }],
  ]

  it.each((['still', 'stopped'] as const).flatMap(gait => changes.map(([what, action, opts]) => [gait, what, action, opts] as const)))(
    'leaves a %s avatar in the air when it is %s', async (gait, _what, action, opts) => {
      const f = await fixture(gait, at(action), opts)
      const before = f.avatar.position.z
      f.world.advanceTime(10000)
      expect(f.avatar.position.z).toBe(before)
      expect(state(f.world, f.avatar)).toBe('Standing')
    })

  it.each([...gaits.slice(2).flatMap(gait => changes.map(([what, action, opts]) => [gait, what, action, opts] as const)),
    ...changes.slice(0, 2).map(([what, action, opts]) => ['crouching', what, action, opts] as const)])(
    'drops a %s avatar when it is %s', async (gait, what, action, opts) => {
      const f = await fixture(gait, at(action), opts)
      f.world.advanceTime(4000)
      const expected = what === 'made phantom' ? LOWER : what === 'made 0.1 m thin' ? TOP - 0.2 : TOP - 0.5
      expect(f.avatar.position.z).toBeCloseTo(expected + STAND, 5)
    })

  it('drops an avatar left above a thinned floor once it turns', async () => {
    const f = await fixture('still', at('llSetScale(<40, 40, 0.1>);'))
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBe(TOP + STAND)
    f.world.holdKeys(f.avatar, ['turnLeft'])
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 0.2 + STAND, 5)
  })
})

describe('avatars a sinking floor leaves alone', () => {
  it('keeps the height of an avatar with no floor under it when other objects move or go', async () => {
    const f = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    const floating = f.world.addAvatar({ region: 'home', key: '00000000-0000-4000-8000-000000002000', username: 'floater', position: v(150, 150, 40) })
    f.world.advanceTime(1000)
    f.linkset.remove()
    f.world.advanceTime(3000)
    expect(floating.position.z).toBe(40)
  })

  it('leaves a seated avatar on its seat', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const { linkset } = await loadLinkset({ world, region: 'home', position: v(100, 100, TOP - 0.25), prims: [{}] })
    linkset.prims[0]!.params.size = v(40, 40, 0.5)
    const { linkset: seat } = await loadLinkset({ world, region: 'home', position: v(100, 100, TOP + 0.5), prims: [{}] })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'sitter', position: v(100, 99, TOP + STAND) })
    world.advanceTime(500)
    expect(world.sitAvatar(avatar, seat.prims[0]!)).toBe(true)
    world.advanceTime(2000)
    const sitting = avatar.position
    linkset.remove()
    world.advanceTime(3000)
    expect(avatar.position).toEqual(sitting)
  })

  it('leaves a flying avatar where it hovers', async () => {
    const f = await fixture('still', at(''))
    f.world.setFlying(f.avatar, true)
    f.world.advanceTime(3000)
    const hovering = f.avatar.position.z
    expect(hovering).toBeGreaterThan(TOP + STAND)
    f.linkset.remove()
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(hovering, 5)
  })
})
