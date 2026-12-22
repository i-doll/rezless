import { describe, expect, it } from 'vitest'
import { AGENT_CROUCHING, AGENT_IN_AIR, AGENT_WALKING, NULL_KEY, STATUS_PHANTOM, loadLinkset, World } from '../src/index.js'
import type { MovementKey, Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetAnimation
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
// https://wiki.secondlife.com/wiki/LlGetVel
// In-world: SLua Tideland on the Aditi beta grid (2026-12-22). The avatar wore a box on the chest
// whose LSL (Mono) script logged llGetAnimation, llGetAgentInfo, llGetPos and llGetVel on a 0.02 s
// timer while the viewer held the keys. It walked east off 3 × 3 m boxes standing on a 40 × 40 m
// floor box, with drops of 0.05, 0.1, 0.25, 0.4, 0.55, 0.7, 1, 2, 4, 10 and 45 m, off a natural
// terrain cliff (about 18 m down), down natural terrain slopes of about 31°, 42°, 50°, 54°, 63°
// and 68°, and down 30°, 40° and 44° box ramps, walking and running.

const OWNER = '00000000-0000-4000-8000-000000001000'
const FLOOR = 30.25
const STAND = 0.975
const EDGE = 101.5
const v = (x: number, y: number, z: number) => ({ x, y, z })

const READER = `
list snap;
default {
  link_message(integer s, integer n, string m, key id) {
    key o = llGetOwner();
    snap = [llGetAnimation(o), llGetAgentInfo(o), llGetPos(), llGetVel(),
      llList2Vector(llGetObjectDetails(o, [OBJECT_VELOCITY]), 0)];
  }
}
`

async function box(world: World, position: Vector, size: Vector) {
  const { linkset } = await loadLinkset({ world, region: 'home', position, prims: [{}] })
  const prim = linkset.prims[0]!
  prim.params.size = size
  return prim
}

interface Sample { t: number, anim: string, info: number, pos: Vector, vel: Vector, ownerVel: Vector }

/**
 * An avatar standing on a 3 × 3 m box whose top is `drop` above a 40 × 40 m floor box (top 30.25 m
 * above 22 m terrain), facing east with the box's edge 1.5 m ahead.
 */
async function fixture(opts: { drop?: number, ground?: number | ((x: number, y: number) => number), position?: Vector, phantomFloor?: boolean, noBoxes?: boolean } = {}) {
  const drop = opts.drop ?? 4
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: opts.ground ?? 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: opts.position ?? v(100, 100, FLOOR + drop + STAND) })
  if (!opts.noBoxes) {
    const floor = await box(world, v(110, 100, FLOOR - 0.25), v(40, 40, 0.5))
    if (opts.phantomFloor) floor.statusFlags |= STATUS_PHANTOM
    if (drop > 0) await box(world, v(100, 100, FLOOR + drop / 2), v(3, 3, drop))
  }
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(100, 101, 23),
    prims: [{ scripts: [{ name: 'reader', source: { source: READER } }] }],
  })
  linkset.attachToAvatar(OWNER, 1)
  const script = scripts.reader!
  script.start()
  linkset.advanceTime(100)
  const start = world.clock.now
  const read = (): Sample => {
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
    linkset.settle([script])
    const [anim, info, pos, vel, ownerVel] = script.global('snap') as [string, number, Vector, Vector, Vector]
    return { t: world.clock.now - start, anim, info, pos, vel, ownerVel }
  }
  const at = (ms: number) => world.advanceTime(start + ms - world.clock.now)
  /** Read every 22 ms until `ms` after the start. */
  const trace = (ms: number) => {
    const samples: Sample[] = []
    while (world.clock.now - start < ms) {
      world.advanceTime(22)
      samples.push(read())
    }
    return samples
  }
  const hold = (...keys: MovementKey[]) => world.holdKeys(avatar, keys)
  const release = (...keys: MovementKey[]) => world.releaseKeys(avatar, keys.length ? keys : undefined)
  return { world, avatar, linkset, read, at, trace, hold, release }
}

/** The states the samples read, each run of the same state once. */
function states(samples: Sample[]): string[] {
  return samples.map(s => s.anim).filter((anim, i, all) => i === 0 || all[i - 1] !== anim)
}

const airborne = (s: Sample) => !!(s.info & AGENT_IN_AIR)

describe('walking off the edge of a solid object', () => {
  // In-world: forward held off a 4 m drop (two runs) -> "Walking" at 3.2 m/s until the avatar's
  // centre was about 0.1 m past the edge, then falling at 9.8 m/s² (llGetVel z -1.09, -2.37 ...).
  // 0.22-0.24 s into the fall it read "Striding" with AGENT_IN_AIR and without AGENT_WALKING
  // (flickering back to "Walking" every other frame), keeping 3.2 m/s across; "Falling Down" with
  // AGENT_IN_AIR from 0.55-0.6 s, when the speed across began to rise (3.55, 3.94, 4.19). It landed at
  // 8.6 m/s reading "Landing" for 0.05-0.09 s, then "Walking" at 3.2 m/s.
  it('falls under gravity, keeps its pace, and walks on after a short landing', async () => {
    const f = await fixture()
    f.hold('forward')
    const samples = f.trace(2600)
    expect(states(samples)).toEqual(['Walking', 'Striding', 'Falling Down', 'Landing', 'Walking'])
    const leaving = samples.findIndex(s => s.vel.z < 0)
    expect(samples[leaving]!.pos.x).toBeGreaterThan(EDGE)
    expect(samples[leaving]!.pos.x).toBeLessThan(EDGE + 0.2)
    for (const s of samples.slice(leaving)) {
      if (s.anim === 'Walking' && s.vel.z < 0) expect(s.info & (AGENT_WALKING | AGENT_IN_AIR)).toBe(AGENT_WALKING)
      if (s.anim === 'Striding') {
        expect(s.info & (AGENT_WALKING | AGENT_IN_AIR)).toBe(AGENT_IN_AIR)
        expect(s.vel.x).toBeCloseTo(3.2, 5)
      }
      if (s.anim === 'Falling Down') expect(airborne(s)).toBe(true)
      expect(s.ownerVel).toEqual(s.vel)
    }
    const falling = samples.filter(s => s.anim === 'Falling Down')
    expect(falling.at(-1)!.vel.x).toBeGreaterThan(3.5)
    expect(falling.at(-1)!.vel.x).toBeLessThan(5)
    // Gravity from the edge: the vertical speed grows by 9.8 m/s each second.
    const [a, b] = [samples[leaving + 2]!, samples[leaving + 12]!]
    expect((a.vel.z - b.vel.z) / ((b.t - a.t) / 1000)).toBeCloseTo(9.8, 0)
    const landing = samples.find(s => s.anim === 'Landing')!
    expect(landing.info & (AGENT_IN_AIR | AGENT_WALKING)).toBe(0)
    expect(landing.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    const after = samples.at(-1)!
    expect(after.info & AGENT_WALKING).toBe(AGENT_WALKING)
    expect(after.vel.x).toBeCloseTo(3.2, 5)
    expect(after.vel.z).toBe(0)
    expect(after.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  // In-world: forward held off a 45 m drop -> "Falling Down" from 0.55 s, then the speed across rose
  // 3.59, 3.98, 4.35 ... 8.56, 8.77 m/s over 2.5 s, toward about 14.4 m/s, landing "Standing Up".
  // Running, it read 5.10 m/s at "Falling Down" and 9.69 m/s at the landing 2.5 s later.
  it('picks up speed across toward 14.4 m/s with a direction key held after "Falling Down"', async () => {
    for (const [run, start] of [[false, 3.2], [true, 5.13]] as const) {
      const f = await fixture({ drop: 40 })
      if (run) f.world.attemptAvatarMovement(f.avatar, 'alwaysrun')
      f.hold('forward')
      const falling = f.trace(3500).filter(s => s.anim === 'Falling Down')
      const speeds = falling.map(s => s.vel.x)
      for (let i = 1; i < speeds.length; i++) expect(speeds[i]).toBeGreaterThan(speeds[i - 1]!)
      expect(speeds[0]).toBeLessThan(start + 0.2)
      expect(speeds.at(-1)).toBeGreaterThan(start + 4)
      expect(speeds.at(-1)).toBeLessThan(14.4)
    }
  })

  // In-world: forward released while "Striding" off the 4 m drop -> the speed across fell from 3.2
  // to 2.04 m/s as on the ground, then held at 2.04 m/s from "Falling Down" to the landing;
  // "Landing", then "Walking" with AGENT_WALKING at rest for about 0.1 s, then "Standing".
  it('slows as on the ground until it reads "Falling Down", then keeps its speed', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(470 + 400)
    f.release()
    const samples = f.trace(2600)
    expect(states(samples)).toEqual(['Striding', 'Falling Down', 'Landing', 'Walking', 'Standing'])
    const falling = samples.filter(s => s.anim === 'Falling Down')
    expect(falling[0]!.vel.x).toBeLessThan(3.2)
    expect(falling[0]!.vel.x).toBeGreaterThan(0.5)
    for (const s of falling) expect(s.vel.x).toBe(falling[0]!.vel.x)
    const rest = samples.find(s => s.anim === 'Walking')!
    expect(rest.info & AGENT_WALKING).toBe(AGENT_WALKING)
    expect(rest.vel).toEqual(v(0, 0, 0))
    const end = samples.at(-1)!
    expect(end.info & (AGENT_WALKING | AGENT_IN_AIR)).toBe(0)
    expect(end.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  // In-world: forward held off a 10 m drop (two runs) -> "Soft Landing" at 13.7 m/s for 1.38-1.46 s,
  // without moving though forward was still held for part of it.
  it('lands "Soft Landing" from a high drop and stands still through it', async () => {
    const f = await fixture({ drop: 10 })
    f.hold('forward')
    const samples = f.trace(2600)
    expect(states(samples)).toEqual(['Walking', 'Striding', 'Falling Down', 'Soft Landing'])
    const landed = samples.filter(s => s.anim === 'Soft Landing')
    expect(landed.at(-1)!.pos).toEqual(landed[0]!.pos)
    expect(landed[0]!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    f.release()
    f.at(2600 + 1400)
    expect(f.read().anim).toBe('Standing')
  })

  // In-world: drops of 0.1 m, 0.25 m and 0.4 m (three runs at 0.4 m) went down under gravity
  // reading "Walking" with AGENT_WALKING and no AGENT_IN_AIR all the way; 0.55 m (three runs),
  // 0.7 m and 1 m read "Striding" with AGENT_IN_AIR for a frame or more before "Walking"
  // again. None stepped down without a downward llGetVel. Of two runs off 0.05 m, one stepped
  // straight down and one fell for a single frame. Second Life showed "Striding" 0.22-0.24 s into
  // a fall off the higher drops, but not 0.24 s into the 0.4 m one, 0.09 m above its floor; rezless
  // shows it from 0.3 s, which gives every sequence measured here.
  it('reads "Walking" all the way down a small drop, and "Striding" from about half a metre', async () => {
    for (const drop of [0.1, 0.25, 0.4]) {
      const f = await fixture({ drop })
      f.hold('forward')
      const samples = f.trace(1500)
      expect(states(samples)).toEqual(['Walking'])
      expect(samples.some(airborne)).toBe(false)
      expect(samples.some(s => s.vel.z < -0.5)).toBe(true)
      expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    }
    for (const drop of [0.55, 0.7, 1]) {
      const f = await fixture({ drop })
      f.hold('forward')
      const samples = f.trace(1500)
      expect(states(samples)).toEqual(['Walking', 'Striding', 'Walking'])
      expect(samples.at(-1)!.info & (AGENT_WALKING | AGENT_IN_AIR)).toBe(AGENT_WALKING)
      expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    }
  })

  // In-world: forward released 0.3 s after setting off, 1.5 m from the edge -> slowed to rest
  // 0.09 m short of it and stayed up; released 0.1 s later -> crossed it at 1.7 m/s, fell, the speed
  // across still falling off until "Falling Down", and landed below.
  it('stays up when it stops short of the edge and falls when it slows over it', async () => {
    const short = await fixture()
    short.hold('forward')
    short.at(240)
    short.release()
    short.at(1500)
    let r = short.read()
    expect(r.anim).toBe('Standing')
    expect(r.pos.x).toBeLessThan(EDGE)
    expect(r.pos.z).toBeCloseTo(FLOOR + 4 + STAND, 5)
    const over = await fixture()
    over.hold('forward')
    over.at(400)
    over.release()
    const samples = over.trace(2500)
    expect(states(samples)).toEqual(['Walking', 'Striding', 'Falling Down', 'Landing', 'Walking', 'Standing'])
    r = samples.at(-1)!
    expect(r.pos.x).toBeGreaterThan(EDGE)
    expect(r.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  // In-world: forward held for 0.32, 0.36, 0.40, 0.44, 0.48 and 0.52 s, 1.5 m from the edge of a 1 m
  // drop -> each run coasted over, read "Walking", then "Striding" ("Walking" between frames) as it
  // came to rest across, and "Standing" as it touched down on the floor below; never "Standing" in
  // the air.
  it('reads "Walking" until it lands when it comes to rest over a small drop', async () => {
    for (let ms = 300; ms <= 480; ms += 20) {
      const f = await fixture({ drop: 1 })
      f.hold('forward')
      f.at(ms)
      f.release()
      const samples = f.trace(ms + 1500)
      expect(states(samples)).toEqual(['Walking', 'Striding', 'Standing'])
      const standing = samples.find(s => s.anim === 'Standing')!
      expect(standing.pos.z).toBeCloseTo(FLOOR + STAND, 5)
      expect(standing.info & (AGENT_WALKING | AGENT_IN_AIR)).toBe(0)
    }
  })

  // In-world: with always-run on -> "Running" at 5.13 m/s to the edge, 5.1-5.13 m/s across while
  // "Striding" (which flickered with "Walking", never "Running"), "Falling Down" with the speed
  // across rising past 5.13 m/s (to 5.91), "Landing", then "Walking" and "Running" again. Running
  // off a 0.1 m drop fell under gravity in both runs, as walking does.
  it('keeps running speed off the edge and runs on after landing', async () => {
    const f = await fixture()
    f.world.attemptAvatarMovement(f.avatar, 'alwaysrun')
    f.hold('forward')
    const samples = f.trace(2200)
    expect(states(samples)).toEqual(['Walking', 'Running', 'Striding', 'Falling Down', 'Landing', 'Walking', 'Running'])
    for (const s of samples.filter(s => s.anim === 'Striding')) expect(s.vel.x).toBeCloseTo(5.13, 5)
    expect(samples.filter(s => s.anim === 'Falling Down').at(-1)!.vel.x).toBeGreaterThan(5.13)
    const low = await fixture({ drop: 0.1 })
    low.world.attemptAvatarMovement(low.avatar, 'alwaysrun')
    low.hold('forward')
    expect(low.trace(1500).some(s => s.vel.z < -0.5)).toBe(true)
  })

  // In-world: down and forward held off the 4 m drop -> "CrouchWalking" at 2 m/s over the edge;
  // once it read "Striding" it lost AGENT_CROUCHING and went on at 3.2 m/s, "Walking" between the
  // "Striding" frames; after landing it walked at 3.2 m/s reading "Walking" with down still held.
  it('stops crouching in the air and walks after landing with down still held', async () => {
    const f = await fixture()
    f.hold('down', 'forward')
    const samples = f.trace(4000)
    expect(states(samples)).toEqual(['Crouching', 'CrouchWalking', 'Striding', 'Falling Down', 'Landing', 'Walking'])
    const striding = samples.filter(s => s.anim === 'Striding')
    for (const s of striding) {
      expect(s.info & AGENT_CROUCHING).toBe(0)
      expect(s.vel.x).toBeCloseTo(3.2, 5)
    }
    const end = samples.at(-1)!
    expect(end.info & (AGENT_CROUCHING | AGENT_WALKING)).toBe(AGENT_WALKING)
    expect(end.vel.x).toBeCloseTo(3.2, 5)
    f.release('down')
    f.at(4100)
    f.hold('down')
    f.at(4200)
    const r = f.read()
    expect(r.anim).toBe('Crouching')
    expect(r.info & AGENT_CROUCHING).toBe(AGENT_CROUCHING)
  })

  // In-world: down and forward held off the 4 m drop, forward released while "Falling Down" -> it
  // landed "Landing", "Walking" at rest, then "Standing" without AGENT_CROUCHING though down was still
  // held; down released and pressed again -> "Crouching".
  it('stands after landing with only down held, and crouches when down is pressed again', async () => {
    const f = await fixture()
    f.hold('down', 'forward')
    f.trace(1500)
    f.release('forward')
    const samples = f.trace(3500)
    expect(states(samples).slice(-3)).toEqual(['Landing', 'Walking', 'Standing'])
    expect(samples.at(-1)!.info & AGENT_CROUCHING).toBe(0)
    f.release('down')
    f.at(3600)
    f.hold('down')
    f.at(3700)
    const r = f.read()
    expect(r.anim).toBe('Crouching')
    expect(r.info & AGENT_CROUCHING).toBe(AGENT_CROUCHING)
  })

  // In-world: forward held off a 6 m drop, then forward released and down first pressed while it
  // read "Falling Down" (two runs) -> "Landing" or a frame of "CrouchWalking", then "Crouching" with
  // AGENT_CROUCHING. A third run whose press may have come at the landing didn't crouch.
  it('crouches after landing when down was first pressed while it read "Falling Down"', async () => {
    const f = await fixture()
    f.hold('forward')
    f.trace(1300)
    f.release('forward')
    f.hold('down')
    const samples = f.trace(3000)
    expect(states(samples)).toEqual(['Falling Down', 'Landing', 'Crouching'])
    const end = samples.at(-1)!
    expect(end.anim).toBe('Crouching')
    expect(end.info & AGENT_CROUCHING).toBe(AGENT_CROUCHING)
  })

  // In-world: crouch-walking off a 6.5 m drop with down and forward held, both released during
  // "Falling Down" (or the last frame of "Striding") and down pressed again 0.27-0.49 s later, still
  // in "Falling Down" (three runs, the key changes logged by a worn script's control events) -> it
  // landed "Landing", "Walking" at rest, then "Standing", and didn't crouch though down stayed held
  // for another 2.2-2.5 s.
  it('stands after landing when down comes up and goes down again during the fall', async () => {
    const f = await fixture()
    f.hold('down', 'forward')
    f.trace(2000)
    expect(f.read().anim).toBe('Falling Down')
    f.release()
    f.at(2050)
    f.hold('down')
    const samples = f.trace(3500)
    expect(states(samples).slice(-3)).toEqual(['Landing', 'Walking', 'Standing'])
    expect(samples.at(-1)!.info & AGENT_CROUCHING).toBe(0)
  })

  it('falls onto the terrain past the edge of the object below', async () => {
    const f = await fixture({ drop: 2, noBoxes: false })
    f.avatar.rotation = { x: 0, y: 0, z: 1, s: 0 }
    f.hold('forward')
    // West off the 3 m box onto the 40 m floor box, and on past its edge at x = 90 to the terrain.
    f.at(6500)
    f.release()
    f.at(10000)
    const r = f.read()
    expect(r.pos.x).toBeLessThan(90)
    expect(r.pos.z).toBeCloseTo(22 + STAND, 5)
    expect(r.anim).toBe('Standing')
  })

  it('falls through a phantom object to the terrain', async () => {
    const f = await fixture({ phantomFloor: true })
    f.hold('forward')
    f.at(1000)
    f.release()
    f.at(6000)
    const r = f.read()
    expect(r.pos.z).toBeCloseTo(22 + STAND, 5)
    expect(r.anim).toBe('Standing')
  })

  it('keeps the height of an avatar with no known floor under it', async () => {
    const f = await fixture({ position: v(100, 100, FLOOR + 4 + STAND + 3) })
    f.hold('forward')
    f.at(2000)
    const r = f.read()
    expect(r.pos.x).toBeGreaterThan(EDGE + 2)
    expect(r.pos.z).toBeCloseTo(FLOOR + 4 + STAND + 3, 5)
    expect(f.avatar.position.z).toBe(FLOOR + 4 + STAND + 3)
    expect(r.anim).toBe('Walking')
  })
})

describe('walking down the terrain', () => {
  // In-world: walking east down natural slopes of about 31° and 42° read "Walking" with AGENT_WALKING
  // and no AGENT_IN_AIR all the way, at 3.2-3.6 m/s across and llGetVel z -2 to -3.5 m/s. rezless
  // keeps the 3.2 m/s of level ground across.
  it('keeps to a slope it walks down at up to 3.6 m/s downward, reading "Walking"', async () => {
    for (const slope of [0.6, 0.9]) {
      const ground = (x: number) => x < 102 ? 40 : Math.max(22, 40 - (x - 102) * slope)
      const f = await fixture({ ground, noBoxes: true, position: v(100, 100, 40 + STAND) })
      f.hold('forward')
      const samples = f.trace(2500)
      expect(states(samples)).toEqual(['Walking'])
      expect(samples.some(airborne)).toBe(false)
      const down = samples.filter(s => s.pos.x > 103 && s.pos.x < 104)
      for (const s of down) {
        expect(s.pos.z).toBeCloseTo(40 - (s.pos.x - 102) * slope + STAND, 5)
        expect(s.vel.z).toBeCloseTo(-3.2 * slope, 5)
      }
    }
  })

  // In-world: slopes of about 50°, 54°, 63° and 68° dropped the avatar as an edge does: "Striding"
  // with AGENT_IN_AIR, then "Falling Down", landing far down the slope.
  it('falls down a steeper slope', async () => {
    const ground = (x: number) => x < 102 ? 40 : Math.max(22, 40 - (x - 102) * 1.2)
    const f = await fixture({ ground, noBoxes: true, position: v(100, 100, 40 + STAND) })
    f.hold('forward')
    const samples = f.trace(2000)
    expect(states(samples).slice(0, 3)).toEqual(['Walking', 'Striding', 'Falling Down'])
  })

  // In-world: walking off a natural terrain cliff about 18 m high -> the same "Walking", "Striding",
  // "Falling Down" and a landing at 17.9 m/s reading "Standing Up".
  it('falls off a terrain cliff instead of following the ground down', async () => {
    const ground = (x: number) => x <= 102 ? 40 : 22
    const f = await fixture({ ground, noBoxes: true, position: v(100, 100, 40 + STAND) })
    f.hold('forward')
    const samples = f.trace(2600)
    expect(states(samples)).toEqual(['Walking', 'Striding', 'Falling Down', 'Standing Up'])
    const leaving = samples.findIndex(s => s.vel.z < 0)
    expect(samples[leaving]!.pos.z).toBeGreaterThan(40)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(22 + STAND, 5)
  })

  it('reads no vertical speed once it stops on a slope', async () => {
    const ground = (x: number) => 40 - x * 0.3
    const f = await fixture({ ground, noBoxes: true, position: v(100, 100, 10 + STAND) })
    f.hold('forward')
    f.at(1000)
    f.release()
    const standing = f.trace(2000).filter(s => s.anim === 'Standing')
    expect(standing.length).toBeGreaterThan(0)
    for (const s of standing) expect(s.vel).toEqual(v(0, 0, 0))
  })

  it('settles onto the floor just under it when it sets off, without falling', async () => {
    const f = await fixture({ noBoxes: true, position: v(100, 100, 22 + STAND + 0.03) })
    f.hold('forward')
    const samples = f.trace(500)
    expect(samples.every(s => s.vel.z === 0)).toBe(true)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(22 + STAND, 5)
  })

  it('keeps to the terrain walking up it and down gentle ground', async () => {
    for (const [slope, turn] of [[0.1, false], [0.1, true], [2, false]] as const) {
      const ground = (x: number) => 22 + x * slope
      const f = await fixture({ ground, noBoxes: true, position: v(100, 100, 22 + 100 * slope + STAND) })
      if (turn) f.avatar.rotation = { x: 0, y: 0, z: 1, s: 0 }
      f.hold('forward')
      const samples = f.trace(1000)
      expect(states(samples)).toEqual(['Walking'])
      const r = samples.at(-1)!
      expect(r.pos.z).toBeCloseTo(22 + r.pos.x * slope + STAND, 4)
      expect(r.vel.z).toBeCloseTo((turn ? -3.2 : 3.2) * slope, 4)
    }
  })
})

/**
 * A box ramp `degrees` steep going down east from the edge of a 3 m high box, reaching into the
 * floor box below, with the avatar on the high box.
 */
async function ramp(degrees: number) {
  const f = await fixture({ drop: 3 })
  const a = degrees * Math.PI / 180
  const length = 3 / Math.sin(a) + 1
  const top = v(EDGE + length / 2 * Math.cos(a), 100, FLOOR + 3 - length / 2 * Math.sin(a))
  const prim = await box(f.world, v(top.x - 0.25 * Math.sin(a), 100, top.z - 0.25 * Math.cos(a)), v(length, 3, 0.5))
  prim.params.rotation = { x: 0, y: Math.sin(a / 2), z: 0, s: Math.cos(a / 2) }
  const surface = (x: number) => Math.max(FLOOR, FLOOR + 3 - (x - EDGE) * Math.tan(a))
  return { ...f, surface }
}

describe('walking down an object ramp', () => {
  // In-world: walking down 30°, 40° and 44° box ramps -> "Walking" with AGENT_WALKING and no
  // AGENT_IN_AIR down the slope, llGetVel z -1.92, -2.82 and -3.27 m/s, 3.3-3.6 m/s across (rezless
  // keeps the 3.2 m/s of level ground). Running down the 30° ramp kept to it at z -3.0 m/s; running
  // down the 40° and 44° ramps fell as off an edge ("Striding", "Falling Down"). On the terrain a
  // 42° slope was followed at up to 3.46 m/s down and a 50° one (3.8 m/s down at walking speed)
  // fell, so rezless keeps the avatar to a floor that drops away at up to 3.6 m/s.
  it('keeps to a ramp walking down it at up to 44°', async () => {
    for (const degrees of [30, 44]) {
      const f = await ramp(degrees)
      f.hold('forward')
      const samples = f.trace(2500)
      expect(states(samples)).toEqual(['Walking'])
      expect(samples.some(airborne)).toBe(false)
      const down = samples.filter(s => s.pos.x > EDGE + 0.5 && s.pos.z > FLOOR + STAND + 0.5)
      expect(down.length).toBeGreaterThan(3)
      for (const s of down) {
        expect(s.pos.z).toBeCloseTo(f.surface(s.pos.x) + STAND, 3)
        expect(s.vel.z).toBeCloseTo(-3.2 * Math.tan(degrees * Math.PI / 180), 3)
      }
      expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    }
  })

  it('keeps to a 30° ramp running down it and falls running down a 40° one', async () => {
    for (const [degrees, falls] of [[30, false], [40, true]] as const) {
      const f = await ramp(degrees)
      f.world.attemptAvatarMovement(f.avatar, 'alwaysrun')
      f.hold('forward')
      const samples = f.trace(2000)
      expect(samples.some(airborne)).toBe(falls)
      if (falls) expect(states(samples)).toContain('Striding')
      expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    }
  })

  // In-world: walking up 30°, 44°, 55° and 70° box ramps -> "Walking" up the surface at 2.89, 2.47,
  // 2.06 and 1.51 m/s along it (2.5, 1.78, 1.17 and 0.51 m/s across), two runs each at 30°, 44° and
  // 55°; an 80° ramp it climbed 2 m and slid back off. It also stepped straight up onto boxes 0.2,
  // 0.35 and 0.5 m high. rezless walks up a rise of up to 45° at the 3.2 m/s across of level ground;
  // steeper rises and steps count as walking into the object's side, which it doesn't model.
  it('walks up a ramp on its surface', async () => {
    const f = await ramp(30)
    f.world.relocateAvatar(f.avatar, 'home', v(EDGE + 6.5, 100, FLOOR + STAND))
    f.avatar.rotation = { x: 0, y: 0, z: 1, s: 0 }
    f.hold('forward')
    const samples = f.trace(2600)
    expect(states(samples)).toEqual(['Walking'])
    const up = samples.filter(s => s.pos.x > EDGE + 0.5 && s.pos.x < EDGE + 4.5)
    expect(up.length).toBeGreaterThan(3)
    for (const s of up) expect(s.pos.z).toBeCloseTo(f.surface(s.pos.x) + STAND, 3)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + 3 + STAND, 3)
  })
})

describe('moves by goal over an edge', () => {
  it('settles a walkAvatar that crosses an edge once the avatar stands below', async () => {
    const f = await fixture()
    const walk = f.world.walkAvatar(f.avatar, v(106, 100, 0))
    f.world.advanceTime(5000)
    await walk
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    expect(r.pos.x).toBeGreaterThan(EDGE)
  })
})

describe('other moves during a drop', () => {
  // In-world: up pressed briefly while walking toward the 4 m drop, so that it crossed the edge while
  // getting ready to jump (two runs) -> it fell under gravity reading "PreJumping" without
  // AGENT_IN_AIR (llGetVel z -0.22 ... -5.38); "Jumping" then added about 8.8 m/s upward to the fall
  // (-6.23 -> +1.52 m/s), and it landed on the floor below and walked on. Both runs, like two walking
  // jumps on level ground, read "Landing" for 0.04-0.05 s before "Walking"; rezless walks on at once
  // after any jump with a direction key held.
  it('falls while getting ready to jump over an edge and jumps from the fall', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(150)
    f.hold('up')
    f.at(200)
    f.release('up')
    const samples = f.trace(2500)
    const getting = samples.filter(s => s.anim === 'PreJumping')
    expect(getting.some(s => s.vel.z < -2)).toBe(true)
    expect(getting.some(airborne)).toBe(false)
    const i = samples.findIndex(s => s.anim === 'Jumping')
    expect(samples[i]!.vel.z - samples[i - 1]!.vel.z).toBeGreaterThan(8.82 - 9.8 * 0.044 - 1e-6)
    expect(states(samples)).toEqual(['PreJumping', 'Jumping', 'Walking'])
    expect(samples.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  it('neither jumps nor takes off from the ground while it drops', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(600)
    f.hold('up')
    f.at(650)
    expect(f.read().anim).not.toBe('PreJumping')
    f.release()
    f.at(800)
    f.world.setFlying(f.avatar, true)
    f.at(850)
    const r = f.read()
    expect(r.anim).toBe('Hovering')
    expect(r.pos.z).toBeLessThan(FLOOR + 4 + STAND)
  })

  it('stops the drop when the avatar teleports', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(700)
    f.release()
    f.world.relocateAvatar(f.avatar, 'home', v(50, 50, 22 + STAND))
    f.at(3000)
    expect(f.read().pos.z).toBeCloseTo(22 + STAND, 5)
  })
})
