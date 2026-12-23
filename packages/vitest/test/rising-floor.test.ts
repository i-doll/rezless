import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlSetPos
// https://wiki.secondlife.com/wiki/LlSetKeyframedMotion
// https://wiki.secondlife.com/wiki/LlSetLinkPrimitiveParamsFast
// In-world: SLua Tideland on the Aditi beta grid (2026-12-22). A 60 × 10 × 0.5 m box 10 m above a
// second box raised itself with llSetPos(llGetPos() + <0, 0, step>) in a loop, 0.2 s apart, under an
// avatar that stood on it after a teleport or walked along it holding forward. After each step, just
// before the next, the box logged the avatar's OBJECT_POS, llGetAnimation and llGetAgentInfo.
// - Steps of 0.05, 0.1, 0.15 and 0.2 m carried the avatar, standing or walking. It rose behind the
//   box, about 0.1 m below its standing height at 0.05 m steps and about 0.4 m below at 0.2 m steps,
//   and a walker walked on along the box. Once the box stopped a walker came back up to its standing
//   height; a standing avatar stopped short, 0.02 m low after 0.05 m steps and 0.09 m after 0.2 m.
// - Steps of 0.25, 0.3, 0.5 and 1 m left it further behind with each one: it rose no faster than
//   about 1 m/s. It kept rising while a step put the box's top up to 0.27 m above its centre, and fell
//   through the box onto the one below at the first step that put it 0.3 m or more above, reading
//   "Falling Down": the 2nd step of 1 m, the 4th of 0.5 m, the 10th of 0.3 m and the 20th of 0.25 m.
// - Keyframed motion of the box (set to a convex hull, as keyframing a box this large needs) 3 m up
//   in 3 s, in 0.6 s and 10 m up in 1 s carried it rigidly at its standing height, with llGetVel
//   reading the box's speed. When a fast rise stopped the avatar went on up and fell back onto the
//   box: about 1 m up after 5 m/s and 3 to 3.3 m after 10 m/s.
// - The same box linked as a child prim and raised with llSetLinkPrimitiveParamsFast(2,
//   [PRIM_POS_LOCAL, ...]) in 0.1 and 0.5 m steps passed up through a standing avatar, which kept its
//   height reading "Standing"; under a walker, 0.1 m steps carried it, unevenly and about 0.5 m behind,
//   and under an avatar turning on the spot, holding the turn key, they carried it the same way.
// - A box keyframed up at 5 m/s that called llDie after 0.6 s threw a standing avatar about 1.1 m on
//   up before it fell to the box below; at 10 m/s, dying after 0.4 s, about 3.4 m.

const OWNER = '00000000-0000-4000-8000-000000001000'
const GROUND = 22
const TOP = 32.25
const STAND = 0.975
const v = (x: number, y: number, z: number) => ({ x, y, z })

/** Raise the box `n` times by `step`, from 1 s after it starts. */
const steps = (step: number, n: number) => `
default {
  state_entry() { llSetTimerEvent(1); }
  timer() {
    llSetTimerEvent(0);
    integer i;
    for (i = 0; i < ${n}; ++i) llSetPos(llGetPos() + <0, 0, ${step}>);
  }
}
`

/** Raise the box by `rise` in `ms` with keyframed motion, from `start` s after it starts. */
const keyframed = (rise: number, ms: number, mode = 'KFM_FORWARD', start = 1) => `
default {
  state_entry() { llSetTimerEvent(${start}); }
  timer() {
    llSetTimerEvent(0);
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, ${rise}>, ${ms / 1000}], [KFM_MODE, ${mode}, KFM_DATA, KFM_TRANSLATION]);
  }
}
`

interface Sample { top: number, pos: Vector, vel: Vector, anim: string | undefined }

/** An avatar 25 m along a 60 × 10 m box whose top is TOP, standing or walking along it. */
async function platform(gait: 'stand' | 'walk' | 'turn', source: string, child = false, upright = false) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND) })
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: child ? v(100, 100, TOP - 1.25) : v(100, 100, TOP - 0.25),
    prims: child ? [{ scripts: [{ name: 'lift', source: { source } }] }, {}] : [{ scripts: [{ name: 'lift', source: { source } }] }],
  })
  const lift = linkset.prims.at(-1)!
  lift.params.size = upright ? v(0.5, 10, 60) : v(60, 10, 0.5)
  // Its long side turned to lie along x.
  if (upright) lift.params.rotation = { x: 0, y: Math.SQRT1_2, z: 0, s: Math.SQRT1_2 }
  if (child) lift.params.position = v(0, 0, 1)
  scripts.lift!.start()
  if (gait === 'walk') world.holdKeys(avatar, ['forward'])
  if (gait === 'turn') world.holdKeys(avatar, ['turnLeft'])
  const sample = (): Sample => ({
    top: lift.regionPosition().z + 0.25, pos: avatar.position, vel: avatar.velocity, anim: world.locomotion(avatar),
  })
  /** Advance to `first` ms after the lift starts, then sample every `every` ms for `ms` more. */
  const run = (first: number, every: number, ms: number) => {
    world.advanceTime(1000 + first)
    const samples = [sample()]
    for (let t = every; t < ms; t += every) {
      world.advanceTime(every)
      samples.push(sample())
    }
    return samples
  }
  /** Samples just before each step after the first, as the in-world log took them. */
  const beforeSteps = (n: number) => run(199, 200, n * 200 + 3000)
  return { world, avatar, lift, scripts, run, beforeSteps }
}

const gaits = ['stand', 'walk'] as const

/** A worn object that notes moving_start and moving_end with the clock time and its wearer's height. */
async function wornLog(world: World) {
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(75, 101, TOP + STAND),
    prims: [{ scripts: [{ name: 'log', source: { source: `
list got;
note(string what) { vector p = llList2Vector(llGetObjectDetails(llGetOwner(), [OBJECT_POS]), 0); got += [what, llGetTime(), p.z]; }
default {
  moving_start() { note("ms"); }
  moving_end() { note("me"); }
}
` } }] }],
  })
  linkset.attachToAvatar(OWNER, 1)
  scripts.log!.start()
  const marks = () => {
    const got = scripts.log!.global('got') as Array<string | number>
    return Array.from({ length: got.length / 3 }, (_, i) => ({ what: got[3 * i] as string, z: got[3 * i + 2] as number }))
  }
  return marks
}

/** The step after which the avatar first went down, from samples taken after each step from the first. */
function fellAt(samples: Sample[]) {
  const i = samples.findIndex((s, i) => i > 0 && s.pos.z < samples[i - 1]!.pos.z - 0.01)
  return i < 0 ? -1 : i + 1
}

describe('a floor stepped up under an avatar', () => {
  it.each(gaits.flatMap(gait => [0.05, 0.1, 0.15, 0.2].map(step => [gait, step] as const)))(
    'carries a %s avatar up steps of %f m', async (gait, step) => {
      const f = await platform(gait, steps(step, 15))
      const samples = f.beforeSteps(15)
      const rising = samples.slice(0, 15)
      for (const s of rising) {
        expect(s.pos.z).toBeGreaterThan(s.top)
        expect(s.pos.z).toBeLessThan(s.top + STAND)
      }
      // It lags further behind larger steps: about 0.1 m at 0.05 m steps and 0.4 m at 0.2 m steps.
      const lag = rising.at(-1)!.top + STAND - rising.at(-1)!.pos.z
      expect(lag).toBeGreaterThan(step * 1.5)
      expect(lag).toBeLessThan(step * 2.5)
      expect(fellAt(samples)).toBe(-1)
      expect(samples.at(-1)!.pos.z).toBeCloseTo(TOP + 15 * step + STAND, 1)
      if (gait === 'walk') expect(samples.at(-1)!.pos.x - samples[0]!.pos.x).toBeGreaterThan(0.9 * 3.2 * (samples.length - 1) * 0.2)
      else expect(samples.at(-1)!.pos.x).toBe(75)
    })

  it.each(gaits.flatMap(gait => [[1, 15, 2], [0.5, 15, 4], [0.3, 25, 10]].map(([step, n, at]) => [gait, step!, n!, at!] as const)))(
    'drops a %s avatar through steps of %f m', async (gait, step, n, at) => {
      const f = await platform(gait, steps(step, n))
      const samples = f.beforeSteps(n)
      // It rises at most 1 m/s behind the box until the box's top is too far above its centre; 200 ms
      // spans 9 or 10 frames.
      for (let i = 1; i < samples.length; i++) expect(samples[i]!.pos.z - samples[i - 1]!.pos.z).toBeLessThan(0.22 + 1e-6)
      expect(fellAt(samples)).toBe(at)
      expect(samples.some(s => s.anim === 'Falling Down')).toBe(true)
      expect(samples.at(-1)!.pos.z).toBeCloseTo(GROUND + STAND, 2)
    })

  // In-world the 20th step dropped it; rezless drops it a few steps sooner.
  it.each(gaits)('drops a %s avatar through steps of 0.25 m', async gait => {
    const f = await platform(gait, steps(0.25, 25))
    const samples = f.beforeSteps(25)
    expect(fellAt(samples)).toBeGreaterThan(14)
    expect(fellAt(samples)).toBeLessThan(21)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(GROUND + STAND, 2)
  })

  it('pushes a standing avatar up a rise the box makes with no delay, however the clock is stepped', async () => {
    const f = await platform('stand', `
default {
  state_entry() { llSetTimerEvent(1); }
  timer() { llSetTimerEvent(0); llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, llGetPos() + <0, 0, 0.2>]); }
}
`)
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 2)
  })

  // In-world: a jump taken while 0.1 and 0.2 m steps pushed the avatar up landed it on the box's top
  // (Aditi, SLua Tideland, 2026-12-22).
  it('lands a jump taken while the box pushes the avatar up on the box', async () => {
    const f = await platform('stand', steps(0.2, 1))
    f.world.advanceTime(1022)
    f.world.holdKeys(f.avatar, ['up'])
    f.world.advanceTime(100)
    f.world.releaseKeys(f.avatar)
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it('pushes a standing avatar up from the first rise its floor makes, in state_entry before the clock moves', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'lift', source: { source: 'default { state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, llGetPos() + <0, 0, 0.2>]); } }' } }] }],
    })
    linkset.prims[0]!.params.size = v(60, 10, 0.5)
    scripts.lift!.start()
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  const once = 'default { state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, llGetPos() + <0, 0, 0.2>]); } }'

  it('pushes a standing avatar up a box loaded under it after it arrived, from the box\'s first rise', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND) })
    world.advanceTime(100)
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25), prims: [{ scripts: [{ name: 'lift', source: { source: once } }] }],
    })
    linkset.prims[0]!.params.size = v(60, 10, 0.5)
    scripts.lift!.start()
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it('pushes every avatar on a box up when a reset script raises it', async () => {
    const f = await platform('stand', once)
    f.world.advanceTime(4000)
    const newcomer = f.world.addAvatar({ region: 'home', key: '00000000-0000-4000-8000-000000002000', username: 'newcomer', position: v(80, 100, TOP + 0.2 + STAND) })
    f.scripts.lift!.reset()
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.4 + STAND, 3)
    expect(newcomer.position.z).toBeCloseTo(TOP + 0.4 + STAND, 3)
  })

  it('pushes a standing avatar up a copy of a box rezzed under it', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const { linkset } = await loadLinkset({
      owner: OWNER, position: v(100, 100, TOP - 0.25), prims: [{ scripts: [{ name: 'lift', source: { source: once } }] }],
    })
    linkset.prims[0]!.params.size = v(60, 10, 0.5)
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND) })
    world.advanceTime(100)
    const copy = linkset.copy({ world, region: 'home', owner: OWNER })
    copy.prims[0]!.scripts[0]!.start()
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it('pushes a standing avatar up a box the test raises directly', async () => {
    const f = await platform('stand', 'default { state_entry() { } }')
    f.world.advanceTime(100)
    f.lift.params.position = v(100, 100, TOP - 0.25 + 0.2)
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it('leaves an avatar turning a little low on a box that never moves where it is', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND - 0.02) })
    const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25), prims: [{}] })
    linkset.prims[0]!.params.size = v(60, 10, 0.5)
    world.holdKeys(avatar, ['turnLeft'])
    for (let t = 0; t < 2000; t += 100) world.advanceTime(100)
    expect(avatar.position.z).toBe(TOP + STAND - 0.02)
  })

  it('leaves an avatar well above a box it once stood on where it is when the box rises', async () => {
    const f = await platform('stand', steps(0.1, 1))
    f.world.advanceTime(500)
    f.avatar.position = v(75, 100, TOP + STAND + 5)
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBe(TOP + STAND + 5)
  })

  it('keeps a walker at its height on an object the world holds outside any linkset', () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    world.addObject({ region: 'home', position: v(100, 100, TOP - 0.25), size: v(60, 10, 0.5) })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'rider', position: v(75, 100, TOP + STAND) })
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(2000)
    expect(avatar.position.x).toBeGreaterThan(80)
    expect(avatar.position.z).toBeCloseTo(TOP + STAND, 6)
  })

  it('carries a walker on a box rising slower than it can climb out of', async () => {
    const f = await platform('walk', steps(0.05, 40))
    const samples = f.beforeSteps(40)
    expect(samples.every(s => s.pos.z > s.top)).toBe(true)
    expect(samples.at(-1)!.anim).toBe('Walking')
  })
})

const childSteps = (step: number) => `
default {
  state_entry() { llSetTimerEvent(1); }
  timer() {
    llSetTimerEvent(0);
    integer i;
    for (i = 0; i < 15; ++i) {
      llSetLinkPrimitiveParamsFast(2, [PRIM_POS_LOCAL, llList2Vector(llGetLinkPrimitiveParams(2, [PRIM_POS_LOCAL]), 0) + <0, 0, ${step}>]);
      llSleep(0.2);
    }
  }
}
`

describe('a child prim raised under an avatar', () => {
  const child = childSteps
  it.each([0.1, 0.5])('passes up through a standing avatar in steps of %f m', async step => {
    const f = await platform('stand', child(step), true)
    const samples = f.beforeSteps(15)
    expect(samples.at(-1)!.top).toBeCloseTo(TOP + 15 * step, 4)
    for (const s of samples) expect(s.pos.z).toBe(TOP + STAND)
  })

  it.each(['walk', 'turn'] as const)('carries a %s avatar up steps of 0.1 m', async gait => {
    const f = await platform(gait, child(0.1), true)
    const samples = f.beforeSteps(15)
    expect(samples.every(s => s.pos.z > s.top)).toBe(true)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(TOP + 1.5 + STAND, 1)
  })
})

// In-world: SLua Tideland on the Aditi beta grid (2026-12-22), a worn object logging moving_start and
// moving_end. Walking on level ground gave moving_start, then moving_end. A box stepped up 0.1 m every
// 0.2 s under a standing avatar gave moving_start as the push began and moving_end once the avatar
// settled, with moving_end and moving_start pairs between while it was pushed. A box keyframed up
// 10 m in 1 s gave moving_start as it rose and moving_end only after the throw and the landing. A
// child prim stepped up through a standing avatar gave neither; under an avatar turning on the spot,
// whose turning alone gives the pair, the last moving_end came once the avatar settled on top.
describe('worn objects on an avatar a floor carries up', () => {
  it('hear moving_start as a stepped box starts pushing and moving_end once the avatar settles', async () => {
    const f = await platform('stand', steps(0.1, 15))
    const marks = await wornLog(f.world)
    f.beforeSteps(15)
    const what = marks().map(m => m.what)
    expect(what[0]).toBe('ms')
    expect(what.at(-1)).toBe('me')
    expect(what.every((w, i) => w === (i % 2 ? 'me' : 'ms'))).toBe(true)
    expect(marks().at(-1)!.z).toBeCloseTo(TOP + 1.5 + STAND, 3)
  })

  it('hear moving_start as a keyframed rise starts and moving_end only after the throw lands', async () => {
    const f = await platform('stand', keyframed(10, 1000))
    const marks = await wornLog(f.world)
    f.run(0, 22, 5000)
    expect(marks().map(m => m.what)).toEqual(['ms', 'me'])
    expect(marks()[0]!.z).toBeLessThan(TOP + 10 + STAND)
    expect(marks()[1]!.z).toBeCloseTo(TOP + 10 + STAND, 3)
  })

  it('hear nothing while a child prim passes up through a standing avatar', async () => {
    const f = await platform('stand', childSteps(0.1), true)
    const marks = await wornLog(f.world)
    f.beforeSteps(15)
    expect(marks()).toEqual([])
  })

  it('hear moving_end on a turning avatar a child prim carried up only once it is on top', async () => {
    const f = await platform('turn', childSteps(0.1), true)
    const marks = await wornLog(f.world)
    f.beforeSteps(15)
    f.world.releaseKeys(f.avatar)
    f.world.advanceTime(2000)
    expect(marks()[0]!.what).toBe('ms')
    expect(marks().at(-1)).toEqual({ what: 'me', z: expect.closeTo(TOP + 1.5 + STAND, 3) })
  })
})

describe('an avatar on a rising floor, however the clock is stepped', () => {
  const cases = [
    ['stand', 'stepped', () => steps(0.2, 15), false],
    ['walk', 'stepped', () => steps(0.2, 15), false],
    ['walk', 'child prim', () => childSteps(0.1), true],
    ['stand', 'keyframed', () => keyframed(10, 1000, 'KFM_FORWARD', 1.01), false],
    ['walk', 'keyframed', () => keyframed(10, 1000, 'KFM_FORWARD', 1.01), false],
  ] as const
  it.each(cases)('puts a %s avatar on a %s floor at the same height', async (gait, _kind, source, child) => {
    for (const at of [1500, 1990, 2000, 2010, 2500, 4000, 6000]) {
      const whole = await platform(gait, source(), child)
      whole.world.advanceTime(at)
      const framed = await platform(gait, source(), child)
      for (let t = 0; t < at; t += 22) framed.world.advanceTime(Math.min(22, at - t))
      expect(whole.avatar.position.z, `${at} ms`).toBeCloseTo(framed.avatar.position.z, 6)
    }
  })
})

describe('a floor raised under a standing avatar in any way', () => {
  const root = (rise: string) => `llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, llGetPos() + <0, 0, ${rise}>]);`
  const nudge = 'llSetLinkPrimitiveParamsFast(2, [PRIM_POS_LOCAL, llList2Vector(llGetLinkPrimitiveParams(2, [PRIM_POS_LOCAL]), 0) + <0.1, 0, 0>]);'
  const at = (when: 'now' | 'later', body: string) => when === 'now'
    ? `default { state_entry() { ${body} } }`
    : `default { state_entry() { llSetTimerEvent(1); } timer() { llSetTimerEvent(0); ${body} } }`
  const raises = [
    ['once', root('0.2')],
    ['twice in one handler', root('0.1') + root('0.1')],
    ['in steps with sleeps', 'integer i; for (i = 0; i < 2; ++i) { llSetPos(llGetPos() + <0, 0, 0.1>); llSleep(0.3); }'],
  ] as const
  const cases = [false, true].flatMap(child => (['now', 'later'] as const).flatMap(when => raises.map(([how, body]) => [child ? 'a wide child of a small root' : 'a root', how, when, child, body] as const)))

  it.each(cases)('carries an avatar on %s raised %s, %s, to the same height however the clock is stepped', async (_floor, _how, when, child, body) => {
    const whole = await platform('stand', at(when, body), child)
    whole.world.advanceTime(6000)
    const framed = await platform('stand', at(when, body), child)
    for (let t = 0; t < 6000; t += 22) framed.world.advanceTime(Math.min(22, 6000 - t))
    expect(whole.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
    expect(framed.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it.each(['now', 'later'] as const)('carries an avatar on a child when the root rises and the child then moves in the same handler, %s', async when => {
    const f = await platform('stand', at(when, root('0.2') + nudge), true)
    f.world.advanceTime(6000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it.each([false, true])('throws an avatar on up from a 1 s keyframed rise the script sleeps through, child floor %s', async child => {
    const source = `default { state_entry() { llSetTimerEvent(1); } timer() { llSetTimerEvent(0);
      llSetLinkPrimitiveParamsFast(LINK_SET, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
      llSetKeyframedMotion([<0, 0, 5>, 1.0], [KFM_DATA, KFM_TRANSLATION]); llSleep(2); } }`
    const whole = await platform('stand', source, child)
    whole.world.advanceTime(2500)
    const framed = await platform('stand', source, child)
    for (let t = 0; t < 2500; t += 22) framed.world.advanceTime(Math.min(22, 2500 - t))
    expect(framed.avatar.position.z).toBeGreaterThan(TOP + 5 + STAND + 0.5)
    expect(whole.avatar.position.z).toBeCloseTo(framed.avatar.position.z, 6)
    whole.world.advanceTime(4000)
    expect(whole.avatar.position.z).toBeCloseTo(TOP + 5 + STAND, 3)
  })
})

describe('a keyframed floor rising under an avatar', () => {
  it.each(gaits.flatMap(gait => [[3, 3000], [3, 600], [10, 1000]].map(([rise, ms]) => [gait, rise!, ms!] as const)))(
    'carries a %s avatar %f m up in %i ms at its height', async (gait, rise, ms) => {
      const f = await platform(gait, keyframed(rise, ms))
      const samples = f.run(0, 22, ms)
      const speed = rise / ms * 1000
      const moving = samples.filter(s => s.top > TOP)
      expect(moving.length).toBeGreaterThan(10)
      for (const s of samples) expect(s.pos.z).toBeCloseTo(s.top + STAND, 4)
      // From its first frame on the moving floor.
      for (const s of moving.slice(1, -1)) expect(s.vel.z).toBeCloseTo(speed, 3)
    })

  it.each(gaits)('throws a %s avatar on up when a fast rise stops, with the clock stepped past the stop at once', async gait => {
    const f = await platform(gait, keyframed(10, 1000, 'KFM_FORWARD', 1.01))
    f.world.advanceTime(2600)
    expect(f.avatar.position.z).toBeGreaterThan(TOP + 10 + STAND + 1)
  })

  it.each(gaits)('throws a %s avatar on up when a fast rise stops, and lands it back on the floor', async gait => {
    const f = await platform(gait, keyframed(10, 1000))
    const samples = f.run(0, 22, 5000)
    const after = samples.filter(s => s.top > TOP + 10 - 1e-3)
    expect(Math.max(...after.map(s => s.pos.z))).toBeGreaterThan(TOP + 10 + STAND + 1)
    expect(after.at(-1)!.pos.z).toBeCloseTo(TOP + 10 + STAND, 3)
  })

  it('leaves an avatar standing after a slow rise stops', async () => {
    const f = await platform('stand', keyframed(3, 3000))
    const samples = f.run(0, 22, 4000)
    expect(Math.max(...samples.map(s => s.pos.z))).toBeLessThan(TOP + 3 + STAND + 0.1)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(TOP + 3 + STAND, 3)
  })

  it.each(gaits.flatMap(gait => [[5, 606], [10, 408]].map(([speed, ms]) => [gait, speed!, ms!] as const)))(
    'throws a %s avatar on up from a floor rising at %f m/s that is derezzed after %i ms', async (gait, speed, ms) => {
    const f = await platform(gait, `
default {
  state_entry() { llSetTimerEvent(1); }
  timer() {
    llSetTimerEvent(0);
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, ${speed * 2}>, 2.0], [KFM_MODE, KFM_FORWARD, KFM_DATA, KFM_TRANSLATION]);
    llSleep(${ms / 1000});
    llDie();
  }
}
`)
    const samples = f.run(0, 22, 5000)
    const last = TOP + speed * ms / 1000 + STAND
    expect(Math.max(...samples.map(s => s.pos.z))).toBeGreaterThan(last + 0.5)
    expect(samples.at(-1)!.pos.z).toBe(GROUND + STAND)
    if (gait === 'stand') expect(samples.at(-1)!.vel).toEqual(v(0, 0, 0))
  })

  it('carries an avatar on a floor going up and down no higher than the floor goes', async () => {
    const f = await platform('stand', keyframed(2, 1000, 'KFM_PING_PONG'))
    const samples = f.run(0, 22, 9000)
    for (const s of samples) expect(s.pos.z).toBeLessThan(TOP + 2 + STAND + 1e-6)
  })

  // In-world: a box keyframed 2 m up and down in 1 s with KFM_PING_PONG carried a standing avatar
  // up and down with it at 2 m/s, with no throw where it turned (Aditi, SLua Tideland, 2026-12-22).
  it('carries an avatar down as well as up on a floor going up and down', async () => {
    const f = await platform('stand', keyframed(2, 1000, 'KFM_PING_PONG'))
    const samples = f.run(0, 22, 5000)
    for (const s of samples) expect(s.pos.z).toBeCloseTo(s.top + STAND, 5)
    expect(samples.some(s => s.vel.z === 2)).toBe(true)
    expect(samples.some(s => s.vel.z === -2)).toBe(true)
  })
})

describe('an avatar a keyframed floor carries, in further ways', () => {
  const sleeping = (stop: string) => `default { state_entry() { llSetTimerEvent(1); } timer() { llSetTimerEvent(0);
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, 20>, 2.0], [KFM_DATA, KFM_TRANSLATION]); llSleep(0.5); ${stop} } }`

  // In-world: a box keyframed 10 m up in 1 s under a standing avatar, stopped after 0.55 s with
  // KFM_CMD_STOP or cleared with llSetKeyframedMotion([], []), twice each -> the same both ways: the
  // box stopped where it was, the avatar went on up from 10 m/s (8 m/s 0.1 s later), rose about
  // 3.2 m, read "Falling Down" and landed back on the box 1.5 s after the stop (Aditi, SLua
  // Tideland, 2026-12-22).
  it.each([['KFM_CMD_STOP', 'llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_STOP]);'], ['an empty list', 'llSetKeyframedMotion([], []);']])(
    'throws an avatar on up when a fast rise is stopped with %s', async (_how, stop) => {
      const f = await platform('stand', sleeping(stop))
      const samples = f.run(0, 22, 3000)
      const last = samples.at(-1)!
      expect(last.top).toBeGreaterThan(TOP + 5)
      expect(Math.max(...samples.map(s => s.pos.z))).toBeGreaterThan(last.top + STAND + 1)
      expect(last.pos.z).toBeCloseTo(last.top + STAND, 3)
    })

  it('gives an avatar the floor\'s speed in one advance ending partway through a rise the script sleeps through', async () => {
    const f = await platform('stand', sleeping('llSleep(2);'))
    f.world.advanceTime(1500)
    expect(f.lift.regionPosition().z + 0.25).toBeGreaterThan(TOP + 1)
    expect(f.avatar.position.z).toBeCloseTo(f.lift.regionPosition().z + 0.25 + STAND, 3)
    expect(f.avatar.velocity.z).toBeCloseTo(10, 3)
  })

  it('carries an avatar on a long box turned to lie flat, raised before the clock moves', async () => {
    const f = await platform('stand', 'default { state_entry() { llSetPos(llGetPos() + <0, 0, 0.2>); } }', false, true)
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(TOP + 0.2 + STAND, 3)
  })

  it('leaves an avatar that logged off a rising floor on the ground where it logs back on', async () => {
    const f = await platform('stand', keyframed(10, 1000))
    f.world.advanceTime(1500)
    f.world.logOffAvatar(f.avatar)
    f.world.logOnAvatar(f.avatar, { position: v(200, 200, GROUND + STAND) })
    for (let t = 0; t < 3000; t += 100) {
      f.world.advanceTime(100)
      expect(f.avatar.position.z).toBeLessThan(GROUND + STAND + 0.5)
    }
    expect(f.avatar.position).toEqual(v(200, 200, GROUND + STAND))
  })
})
