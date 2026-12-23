import { describe, expect, it } from 'vitest'
import { AGENT_CROUCHING, AGENT_FLYING, AGENT_IN_AIR, loadLinkset, PERM_ALL, PERM_COPY, seedRlvInventory, STATUS_PHANTOM, World } from '../src/index.js'
import type { Prim, Vector, WorldAvatar } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlDie
// https://wiki.secondlife.com/wiki/LlSetRegionPos
// https://wiki.secondlife.com/wiki/LlSetPos
// https://wiki.secondlife.com/wiki/LlSetStatus
// https://wiki.secondlife.com/wiki/LlSetScale
// https://wiki.secondlife.com/wiki/LlSetKeyframedMotion
// https://wiki.secondlife.com/wiki/LlBreakLink
// In-world: SLua Tideland on the Aditi beta grid (2026-12-21 and 2026-12-22). An avatar stood on a
// 40 × 40 × 0.5 m box whose top was 8 m above a 50 × 50 m box. It wore a box on the chest whose LSL
// (Mono) script logged llGetPos, llGetVel, llGetAnimation and llGetAgentInfo every 0.05 s, and
// moving_start and moving_end, from the moment it told the upper box to change. The avatar had not
// moved since a teleport (still), had walked forward for 1 s and stopped 2.5 s before (stopped), held
// the turn-left key (turning), walked forward (walking) or held the down key (crouching).
// - The box deleted with llDie (still, stopped, turning, walking, crouching), moved 50 m sideways
//   with llSetRegionPos (still, stopped, turning, walking), or, as a child prim, broken off with
//   llBreakLink and deleted (still, stopped, turning, walking, crouching) or swung from under the
//   avatar by turning the root 90° with llSetRot (still): the avatar fell 8 m onto the lower box. A
//   still one read "Standing", then from about 0.3 s "Walking" with AGENT_WALKING and "Striding" with
//   AGENT_IN_AIR by turns, "Falling Down" from about 0.6 s and "Soft Landing" on landing at about
//   12 m/s, then "Standing". One of four stopped runs on a child prim broken off and deleted stayed
//   where it was for the 4 s logged; the other three fell.
// - The box lowered once with llSetRegionPos by 5 or 0.5 m or with llSetPos by 0.1 m, or by 0.05 m
//   20 times with llSetPos: a still, stopped, turning or walking avatar, and a crouching one lowered
//   0.5 m, fell or stepped down onto it. After 5 m a still one read "Standing", "Walking" and
//   "Striding" by turns, "Falling Down", "Landing" at about 9.5 m/s, then "Walking" for a moment and
//   "Standing". A crouching one read "Crouching" with AGENT_CROUCHING all the way down 0.5 m; one
//   falling 8 m read "Crouching" until about 0.3 s, "CrouchWalking", then "Striding" with
//   AGENT_IN_AIR from about 0.4 s, and stood once it landed.
// - The box keyframed 3 m down in 3 s carried a still, stopped, turning or walking avatar down at its
//   speed, llGetVel reading -1 m/s, and keyframed 5 m down in 0.5 s a still, stopped or walking one
//   at about -10.2 m/s. Keyframed 2 m up and down in 1 s with KFM_PING_PONG it carried a still or
//   stopped one up and down at 2 m/s. Keyframed 3 m down in 3 s and deleted with llDie after 1 s, it
//   left a still, stopped or walking avatar falling on from -1 m/s and landing at about 11.2 m/s.
//   The stopped and walking ones read "Landing"; the still one read "Falling Down", then "Walking"
//   and "Standing", with no "Landing" logged. Lowered 3 m with llSetRegionPos and keyframed 3 m down in 3 s in the same handler, it
//   let a still avatar fall the 3 m, land on it and ride it down at -1 m/s. A 2 × 2 m box keyframed
//   10 m across and 3 m down in 3 s carried a still avatar across and down with it. A walker on a box
//   keyframed 0.5 m down in 5 s stepped up onto a fixed box beside it at the height it started at.
//   Moved 50 m sideways with llSetRegionPos and keyframed 3 m down in 3 s in the same handler, the
//   box let a still avatar fall straight down onto the box below.
// - Lowered 0.5 m, as the whole box or as a child prim, the box let a still or stopped avatar down
//   without "Striding" or AGENT_IN_AIR.
// - An avatar teleported 4, 10 or 20 m above the box fell onto it and landed "Landing", "Soft
//   Landing" or "Standing Up"; the box deleted itself with llDie 0.1 to 1.5 s after its
//   collision_start. After "Landing" the avatar dropped as a standing one does, reading "Walking"
//   and "Striding" by turns, then "Falling Down". "Soft Landing" and "Standing Up" played on as it
//   fell; it read "Falling Down" if the landing ended first, and stood if it reached the box below
//   before then.
// - The box made phantom with llSetStatus, made 0.1 m thin with llSetScale, or, as a child prim,
//   lowered 0.5 m with llSetLinkPrimitiveParamsFast: the avatar fell or stepped down onto what was
//   then under it, still, stopped, turning, walking or crouching. Still and stopped, that held for one
//   avatar; a second, which llGetAgentInfo reports with AGENT_AUTOMATED, stayed where it was still or
//   stopped for as long as it was logged, 3 to 10 s, and fell like the first turning, walking or
//   crouching. rezless plays out the first.
// - Worn objects heard moving_start about a frame after the avatar started down and moving_end about
//   a frame after it landed, for a 0.1 m step down as for a fall, then further pairs as it settled
//   by a few millimetres.

const OWNER = '00000000-0000-4000-8000-000000001000'
const GROUND = 22
const TOP = 30.25
const LOWER = TOP - 8
const STAND = 0.975
const CHANGE_MS = 3500
const v = (x: number, y: number, z: number) => ({ x, y, z })
/** What llGetAnimation reads: "Standing" for an avatar that has never moved. */
const state = (world: World, avatar: WorldAvatar) => world.locomotion(avatar) ?? 'Standing'
/** Advance the clock `ms` in steps of `by`. */
const advance = (world: World, ms: number, by = ms) => { for (let t = 0; t < ms; t += by) world.advanceTime(Math.min(by, ms - t)) }
const steppings = [0, 22, 7, 1]

type Gait = 'still' | 'stopped' | 'turning' | 'walking' | 'crouching'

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
const keyframed = (move: string, s: number, mode = '') => at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([${move}, ${s}], [${mode}KFM_DATA, KFM_TRANSLATION]);`)

interface Options {
  /** The upper box is a child prim of a small root 30 m to the side. */
  child?: boolean
  /** No lower box. */
  noLower?: boolean
  childSource?: string
  /** Owners grant every permission a script asks for. */
  grant?: boolean
}

/** An avatar on a 40 × 40 × 0.5 m box whose top is TOP, 8 m above a 60 × 60 m box. */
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

/** A box with no scripts, `size` across and 0.5 m thick, with its top at `top`. */
async function box(world: World, x: number, top: number, size: number) {
  const { linkset } = await loadLinkset({ world, region: 'home', position: v(x, 100, top - 0.25), prims: [{}] })
  linkset.prims[0]!.params.size = v(size, size, 0.5)
  return linkset
}

/** Worn object script that keeps each moving event with where the avatar was. */
async function wornLog(f: Awaited<ReturnType<typeof fixture>>) {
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
  return () => scripts.log!.global('got') as Array<string | Vector>
}

const removals: Array<[string, string, readonly Gait[]]> = [
  ['deleted with llDie', 'llDie();', ['still', 'stopped', 'turning', 'walking', 'crouching']],
  ['moved 50 m sideways', 'llSetRegionPos(llGetPos() + <0, 50, 0>);', ['still', 'stopped', 'turning', 'walking']],
]
const breakOff = `
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); llSetTimerEvent(${CHANGE_MS / 1000}); }
  timer() { llSetTimerEvent(0); llBreakLink(2); }
}
`

describe('a floor that goes from under an avatar', () => {
  it.each(removals.flatMap(([what, action, gaits]) => gaits.map(gait => [gait, what, action] as const)))(
    'drops a %s avatar onto the box below when it is %s', async (gait, _what, action) => {
      const f = await fixture(gait, at(action))
      f.world.advanceTime(4000)
      expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
      expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
    })

  it.each(['still', 'stopped', 'turning', 'walking', 'crouching'] as const)(
    'drops a %s avatar when the child prim it stands on is broken off and deleted', async (gait) => {
      const f = await fixture(gait, breakOff, {
        child: true, grant: true,
        childSource: 'default { changed(integer c) { if (c & CHANGED_LINK && llGetNumberOfPrims() == 1) llDie(); } }',
      })
      f.world.advanceTime(4000)
      expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
    })

  it('drops a standing avatar when turning the root swings the child prim it stands on away', async () => {
    const f = await fixture('still', at('llSetRot(llEuler2Rot(<0, 0, 90> * DEG_TO_RAD));'), { child: true })
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it('drops a still avatar straight down when its floor is moved 50 m sideways and keyframed down in one handler', async () => {
    const f = await fixture('still', at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetRegionPos(llGetPos() + <0, 50, 0>);
    llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`))
    f.world.advanceTime(4000)
    expect(f.avatar.position).toEqual(expect.objectContaining({ x: 88, y: 100 }))
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it('drops a still avatar when its keyframed floor is paused, moved 50 m sideways and resumed', async () => {
    const f = await fixture('still', at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<10, 0, 0>, 10.0], [KFM_DATA, KFM_TRANSLATION]);
    llSleep(1.0);
    llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_PAUSE]);
    llSetRegionPos(llGetPos() + <0, 50, 0>);
    llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_PLAY]);`))
    f.world.advanceTime(5000)
    expect(f.avatar.position.y).toBeCloseTo(100, 5)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it.each([['made phantom', (floor: Prim) => floor.setStatus(STATUS_PHANTOM, true), LOWER], ['made 0.1 m thin', (floor: Prim) => { floor.params.size = v(40, 40, 0.1) }, TOP - 0.2]] as const)(
    'drops a still avatar when its floor is %s before the clock first moves', async (_what, change, to) => {
      const world = new World()
      world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
      await box(world, 100, LOWER, 60)
      const floor = await box(world, 100, TOP, 40)
      const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
      change(floor.prims[0]!)
      world.advanceTime(6000)
      expect(avatar.position.z).toBeCloseTo(to + STAND, 5)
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
    const floor = await box(world, 100, TOP, 60)
    world.advanceTime(1000)
    floor.remove()
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(GROUND + STAND, 5)
  })

  // rezless leaves out the turns at "Walking" between 0.3 and 0.6 s.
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

/** An avatar that falls `height` onto the upper box, 8 m above the lower one, and has just landed. */
async function landed(height: number) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
  await box(world, 100, LOWER, 60)
  const floor = await box(world, 100, TOP, 40)
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'faller', position: v(100, 100, TOP + STAND + height), info: AGENT_FLYING })
  world.setFlying(avatar, false)
  while (!/Landing|Standing Up/.test(state(world, avatar))) world.advanceTime(22)
  return { world, avatar, floor }
}

describe('a floor that goes from under a landing avatar', () => {
  it('drops an avatar landing "Landing" as it drops one standing', async () => {
    const f = await landed(4)
    expect(state(f.world, f.avatar)).toBe('Landing')
    f.world.advanceTime(100)
    f.floor.remove()
    f.world.advanceTime(22)
    expect(state(f.world, f.avatar)).toBe('Standing')
    f.world.advanceTime(700)
    expect(state(f.world, f.avatar)).toBe('Falling Down')
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it.each([300, 800])('keeps "Soft Landing" playing as the avatar falls when its floor goes %i ms into it', async (ms) => {
    const f = await landed(10)
    expect(state(f.world, f.avatar)).toBe('Soft Landing')
    f.world.advanceTime(ms)
    f.floor.remove()
    f.world.advanceTime(400)
    expect(state(f.world, f.avatar)).toBe('Soft Landing')
    expect(f.avatar.position.z).toBeLessThan(TOP + STAND - 0.1)
    f.world.advanceTime(1450 - ms - 400)
    expect(state(f.world, f.avatar)).toBe('Falling Down')
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })

  it.each([500, 1500])('keeps "Standing Up" playing as the avatar falls when its floor goes %i ms into it', async (ms) => {
    const f = await landed(20)
    expect(state(f.world, f.avatar)).toBe('Standing Up')
    f.world.advanceTime(ms)
    f.floor.remove()
    f.world.advanceTime(600)
    expect(state(f.world, f.avatar)).toBe('Standing Up')
    expect(f.avatar.position.z).toBeLessThan(TOP + STAND - 0.5)
    f.world.advanceTime(5000)
    expect(state(f.world, f.avatar)).toBe('Standing')
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
  })
})

const lowerings: Array<[string, string, number]> = [
  ['5 m with llSetRegionPos', 'llSetRegionPos(llGetPos() - <0, 0, 5>);', 5],
  ['0.5 m with llSetRegionPos', 'llSetRegionPos(llGetPos() - <0, 0, 0.5>);', 0.5],
  ['0.1 m with llSetPos', 'llSetPos(llGetPos() - <0, 0, 0.1>);', 0.1],
  ['0.05 m 20 times with llSetPos', 'integer i; for (i = 0; i < 20; ++i) llSetPos(llGetPos() - <0, 0, 0.05>);', 1],
]

describe('a floor lowered under an avatar', () => {
  it.each((['still', 'stopped', 'turning', 'walking'] as const).flatMap(gait => lowerings.map(([what, action, by]) => [gait, what, action, by] as const)))(
    'brings a %s avatar down onto it when lowered %s', async (gait, _what, action, by) => {
      const f = await fixture(gait, at(action))
      f.world.advanceTime(6000)
      // Twenty steps in single precision end a few micrometres off.
      expect(f.avatar.position.z).toBeCloseTo(TOP - by + STAND, 4)
      expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
    })

  it.each(['still', 'stopped'] as const)('keeps a %s avatar on its feet all the way down 0.5 m', async (gait) => {
    const f = await fixture(gait, at('llSetRegionPos(llGetPos() - <0, 0, 0.5>);'))
    for (let t = 0; t < 2000; t += 22) {
      f.world.advanceTime(22)
      expect(state(f.world, f.avatar)).not.toBe('Striding')
      expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
    }
    expect(f.avatar.position.z).toBeCloseTo(TOP - 0.5 + STAND, 5)
  })

  it('keeps a crouching avatar crouched all the way down 0.5 m', async () => {
    const f = await fixture('crouching', at('llSetRegionPos(llGetPos() - <0, 0, 0.5>);'))
    for (let t = 0; t < 2000; t += 22) {
      f.world.advanceTime(22)
      expect(state(f.world, f.avatar)).toBe('Crouching')
      expect(f.avatar.info & (AGENT_CROUCHING | AGENT_IN_AIR)).toBe(AGENT_CROUCHING)
    }
    expect(f.avatar.position.z).toBeCloseTo(TOP - 0.5 + STAND, 5)
  })

  it('lets a crouching avatar falling 8 m stand once it lands', async () => {
    const f = await fixture('crouching', at('llDie();'))
    f.world.advanceTime(350)
    expect(state(f.world, f.avatar)).toBe('Crouching')
    f.world.advanceTime(150)
    expect(f.avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    f.world.advanceTime(4000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
    expect(f.avatar.info & AGENT_CROUCHING).toBe(0)
  })

  // rezless leaves out the turns at "Walking" before "Falling Down".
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

  it.each([['5 m', 'llSetRegionPos(llGetPos() - <0, 0, 5>);', 5], ['0.1 m', 'llSetPos(llGetPos() - <0, 0, 0.1>);', 0.1]] as const)(
    'tells worn objects moving_start as the avatar starts down %s and moving_end once it has landed', async (_what, action, by) => {
      const f = await fixture('still', at(action))
      const got = await wornLog(f)
      f.world.advanceTime(4000)
      expect(got().filter(g => typeof g === 'string').slice(0, 2)).toEqual(['ms', 'me'])
      expect((got()[1] as Vector).z).toBeGreaterThan(TOP - by + STAND)
      expect((got()[1] as Vector).z).toBeLessThan(TOP + STAND)
      expect((got()[3] as Vector).z).toBeCloseTo(TOP - by + STAND, 5)
    })
})

describe('a floor keyframed down under an avatar', () => {
  it.each(['still', 'stopped', 'turning', 'walking'] as const)('carries a %s avatar down 3 m in 3 s at its speed', async (gait) => {
    const f = await fixture(gait, keyframed('<0, 0, -3>', 3))
    f.world.advanceTime(1500)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 1)
    expect(f.avatar.velocity.z).toBeCloseTo(-1, 1)
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 3 + STAND, 3)
  })

  it.each(['still', 'stopped', 'walking'] as const)('carries a %s avatar down 5 m in 0.5 s', async (gait) => {
    const f = await fixture(gait, keyframed('<0, 0, -5>', 0.5))
    f.world.advanceTime(250)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 1)
    expect(f.avatar.velocity.z).toBeCloseTo(-10, 1)
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 5 + STAND, 3)
  })

  it.each(['still', 'stopped'] as const)('carries a %s avatar up and down with KFM_PING_PONG', async (gait) => {
    const f = await fixture(gait, keyframed('<0, 0, 2>', 1, 'KFM_MODE, KFM_PING_PONG, '))
    const speeds = new Set<number>()
    for (let t = 0; t < 4000; t += 22) {
      f.world.advanceTime(22)
      expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 5)
      speeds.add(Math.round(f.avatar.velocity.z))
    }
    expect([...speeds].filter(Boolean).sort()).toEqual([-2, 2])
  })

  it('carries a standing avatar across and down on a small box keyframed sideways', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<10, 0, -3>', 3) } }] }],
    })
    linkset.prims[0]!.params.size = v(2, 2, 0.5)
    scripts.change!.start()
    world.advanceTime(CHANGE_MS + 6000)
    expect(avatar.position.x).toBeCloseTo(110, 3)
    expect(avatar.position.z).toBeCloseTo(TOP - 3 + STAND, 3)
  })

  // In-world the 2 m box carried across and down sent moving_start as it started and moving_end
  // once it stopped; llGetVel was logged only vertically, reading the box's -1 m/s.
  it('gives an avatar carried across the floor\'s speed and tells worn objects it moves', async () => {
    const f = await fixture('still', keyframed('<10, 0, 0>', 4), { noLower: true })
    const got = await wornLog(f)
    f.world.advanceTime(1000)
    expect(f.avatar.position.x).toBeGreaterThan(89)
    expect(f.avatar.velocity.x).toBeCloseTo(2.5, 5)
    expect(f.avatar.velocity.z).toBe(0)
    expect(got().filter(g => typeof g === 'string')).toEqual(['ms'])
    f.world.advanceTime(5000)
    expect(f.avatar.velocity.x).toBe(0)
    expect(got().filter(g => typeof g === 'string').slice(0, 2)).toEqual(['ms', 'me'])
  })

  it('carries an avatar added onto a small box already keyframed across', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<10, 0, 0>', 2) } }] }],
    })
    linkset.prims[0]!.params.size = v(0.5, 0.5, 0.5)
    scripts.change!.start()
    world.advanceTime(CHANGE_MS + 500)
    const at = linkset.prims[0]!.regionPosition()
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(at.x, at.y, TOP + STAND) })
    world.advanceTime(500)
    expect(avatar.position.x).toBeCloseTo(linkset.prims[0]!.regionPosition().x, 3)
    expect(avatar.position.z).toBeCloseTo(TOP + STAND, 3)
  })

  it('carries an avatar on a moving copy of a box keyframed across only as far as the copy moves', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const taker = world.addAvatar({ region: 'home', key: '00000000-0000-4000-8000-000000003000', username: 'taker', position: v(10, 10, GROUND + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 60, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<10, 0, 0>', 10) } }] }],
    })
    const prim = linkset.prims[0]!
    prim.params.size = v(40, 40, 0.5)
    prim.permMask = { ...prim.permMask, everyone: PERM_COPY, next: PERM_ALL }
    for (const item of prim.inventory) item.permMask = { ...item.permMask, everyone: PERM_COPY, next: PERM_ALL }
    scripts.change!.start()
    world.advanceTime(CHANGE_MS + 3000)
    // Another avatar's Take Copy saves the object moving.
    const taken = world.attemptAvatarTake(taker, prim, { copy: true }).object!
    seedRlvInventory(taker, { sharedRootId: null, entries: [{ id: 'taken', kind: 'item', parentId: null, name: 'platform', object: taken, assetType: 'object' }] })
    const copy = world.attemptAvatarRez(taker, 'taken', v(100, 160, TOP - 0.25)).object!.prims[0]!
    const at = copy.regionPosition()
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(at.x, at.y, TOP + STAND) })
    copy.params.size = v(40, 40, 0.6)
    world.advanceTime(500)
    expect(copy.regionPosition().x).toBeGreaterThan(at.x)
    expect(avatar.position.x - at.x).toBeCloseTo(copy.regionPosition().x - at.x, 3)
  })

  it('leaves an avatar at the region edge when its keyframed floor carries on into the next region', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    world.addRegion('east', { x: 256, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(250, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(234, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<40, 0, 0>', 40) } }] }],
    })
    linkset.prims[0]!.params.size = v(40, 40, 0.5)
    scripts.change!.start()
    world.advanceTime(CHANGE_MS + 30000)
    expect(linkset.region).toBe('east')
    expect(avatar.region).toBe('home')
    expect(avatar.position.x).toBeGreaterThan(255)
  })

  it('carries an avatar across at its height past a fixed box that is too high to step onto', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<20, 0, 0>', 10) } }] }],
    })
    linkset.prims[0]!.params.size = v(2, 2, 0.5)
    scripts.change!.start()
    await box(world, 112, TOP + 1, 6)
    world.advanceTime(CHANGE_MS + 6000)
    expect(avatar.position.x).toBeCloseTo(linkset.prims[0]!.regionPosition().x, 3)
    expect(avatar.position.z).toBeCloseTo(TOP + STAND, 3)
  })

  it('lets a walker step up onto a box beside it that the floor sinks below', async () => {
    const f = await fixture('still', keyframed('<0, 0, -0.5>', 5))
    await box(f.world, 125, TOP, 10)
    f.avatar.position = v(119, 100, f.avatar.position.z)
    f.world.advanceTime(1000)
    f.world.holdKeys(f.avatar, ['forward'])
    f.world.advanceTime(2000)
    expect(f.avatar.position.x).toBeGreaterThan(122)
    expect(f.avatar.position.z).toBeCloseTo(TOP + STAND, 3)
  })

  it('lets an avatar fall onto a floor lowered and keyframed down in one handler, then carries it down', async () => {
    const f = await fixture('still', at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetRegionPos(llGetPos() - <0, 0, 3>);
    llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);`))
    while (f.floor.regionPosition().z > TOP - 3.25 + 0.01) f.world.advanceTime(1)
    f.world.advanceTime(1)
    expect(f.avatar.position.z).toBeGreaterThan(TOP + STAND - 0.01)
    f.world.advanceTime(1500)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 3)
    expect(f.avatar.velocity.z).toBeCloseTo(-1, 3)
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(TOP - 6 + STAND, 3)
  })
})

describe('a floor keyframed down that goes from under an avatar', () => {
  const deleted = at(`
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<0, 0, -3>, 3.0], [KFM_DATA, KFM_TRANSLATION]);
    llSleep(1.0);
    llDie();`)

  it.each(['still', 'stopped', 'walking'] as const)('drops a %s avatar onto the box below when it is deleted on the way down', async (gait) => {
    const f = await fixture(gait, deleted)
    f.world.advanceTime(5000)
    expect(f.avatar.position.z).toBeCloseTo(LOWER + STAND, 5)
    expect(f.avatar.info & AGENT_IN_AIR).toBe(0)
  })

  // rezless falls at 9.8 m/s², reaching 11.8 m/s, and lands "Soft Landing". In-world avatars fell
  // at about 9.0 m/s² here, landing at about 11.2 m/s.
  it.fails('lands it "Landing"', async () => {
    const f = await fixture('stopped', deleted)
    const states = new Set<string>()
    for (let t = 0; t < 5000; t += 22) { f.world.advanceTime(22); states.add(state(f.world, f.avatar)) }
    expect(states).toContain('Landing')
    expect(states).not.toContain('Soft Landing')
  })
})

const changes: Array<[string, string, number, Options?]> = [
  ['made phantom', 'llSetStatus(STATUS_PHANTOM, TRUE);', LOWER],
  ['made 0.1 m thin', 'llSetScale(<40, 40, 0.1>);', TOP - 0.2],
  ['lowered 0.5 m as a child prim', 'llSetLinkPrimitiveParamsFast(2, [PRIM_POS_LOCAL, <0, -30, -0.5>]);', TOP - 0.5, { child: true }],
]

describe('a floor that stops holding up an avatar', () => {
  it.each((['still', 'stopped', 'turning', 'walking', 'crouching'] as const).flatMap(gait => changes.map(([what, action, to, opts]) => [gait, what, action, to, opts] as const)))(
    'drops a %s avatar onto what is under it when it is %s', async (gait, _what, action, to, opts) => {
      const f = await fixture(gait, at(action), opts)
      f.world.advanceTime(4000)
      expect(f.avatar.position.z).toBeCloseTo(to + STAND, 5)
    })
})

describe('a sinking floor, however the clock is stepped', () => {
  it.each(steppings)('carries an avatar down and back up past a fixed floor with KFM_PING_PONG, in steps of %i ms', async (by) => {
    const f = await fixture('still', keyframed('<0, 0, -2>', 1, 'KFM_MODE, KFM_PING_PONG, '), { noLower: true })
    await box(f.world, 100, TOP - 1.375, 60)
    advance(f.world, 4100, by || 4100)
    expect(f.floor.regionPosition().z + 0.25).toBeGreaterThan(TOP - 1.375)
    expect(f.avatar.position.z).toBeCloseTo(f.floor.regionPosition().z + 0.25 + STAND, 3)
  })

  it.each(steppings)('carries an avatar across on a small box keyframed sideways, in steps of %i ms', async (by) => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'stander', position: v(100, 100, TOP + STAND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: [{ name: 'change', source: { source: keyframed('<10, 0, -3>', 3) } }] }],
    })
    linkset.prims[0]!.params.size = v(2, 2, 0.5)
    scripts.change!.start()
    advance(world, CHANGE_MS + 2000, by || CHANGE_MS + 2000)
    expect(avatar.position.x).toBeCloseTo(linkset.prims[0]!.regionPosition().x, 3)
    expect(avatar.position.z).toBeCloseTo(linkset.prims[0]!.regionPosition().z + 0.25 + STAND, 3)
  })

  it.each(steppings)('lets a walker step from it onto a fixed box, in steps of %i ms', async (by) => {
    const f = await fixture('still', keyframed('<0, 0, -0.5>', 5))
    await box(f.world, 125, TOP, 10)
    f.avatar.position = v(119, 100, f.avatar.position.z)
    advance(f.world, 1000, by || 1000)
    f.world.holdKeys(f.avatar, ['forward'])
    advance(f.world, 2000, by || 2000)
    expect(f.avatar.position.x).toBeCloseTo(125.2, 1)
    expect(f.avatar.position.z).toBeCloseTo(TOP + STAND, 3)
  })

  it('drops an avatar the same in one long clock advance as in many short ones', async () => {
    const long = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    long.world.advanceTime(4000)
    const short = await fixture('still', at('llSetRegionPos(llGetPos() - <0, 0, 5>);'))
    advance(short.world, 4000, 7)
    expect(short.avatar.position).toEqual(long.avatar.position)
    expect(state(short.world, short.avatar)).toBe(state(long.world, long.avatar))
  })

  it('drops an avatar the same in one long clock advance as in many short ones when the object is removed', async () => {
    const long = await fixture('still', at(''))
    long.linkset.remove()
    long.world.advanceTime(4000)
    const short = await fixture('still', at(''))
    short.linkset.remove()
    advance(short.world, 4000, 50)
    expect(short.avatar.position).toEqual(long.avatar.position)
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

  it.each([['down', '<0, 0, -3>'], ['up', '<0, 0, 3>']] as const)(
    'keeps the height of an avatar moved off a floor keyframed %s into the air', async (_way, move) => {
      const f = await fixture('still', keyframed(move, 3))
      f.world.advanceTime(500)
      f.avatar.position = v(150, 150, 40)
      f.world.advanceTime(4000)
      expect(f.avatar.position.z).toBe(40)
    })

  it('leaves a seated avatar on its seat', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND, water: 20 })
    const floor = await box(world, 100, TOP, 40)
    const { linkset: seat } = await loadLinkset({ world, region: 'home', position: v(100, 100, TOP + 0.5), prims: [{}] })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'sitter', position: v(100, 99, TOP + STAND) })
    world.advanceTime(500)
    expect(world.sitAvatar(avatar, seat.prims[0]!)).toBe(true)
    world.advanceTime(2000)
    const sitting = avatar.position
    floor.remove()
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
