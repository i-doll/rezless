import { describe, expect, it } from 'vitest'
import { AGENT_CROUCHING, AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING, AGENT_WALKING, NULL_KEY, loadLinkset, World } from '../src/index.js'
import type { MovementKey, Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlPushObject
// https://wiki.secondlife.com/wiki/LlGetAnimation
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
// https://wiki.secondlife.com/wiki/LlGetVel
// In-world: SLua Tideland on the Aditi beta grid (2026-12-22 and 23), on a 64 × 64 × 0.5 m box. The
// avatar wore a box on the chest whose LSL (Mono) script pushed its wearer with
// llPushObject(llGetOwner(), change * llGetObjectMass(llGetOwner()), ZERO_VECTOR, FALSE) and logged
// the avatar's OBJECT_POS, OBJECT_VELOCITY, llGetAnimation and llGetAgentInfo on a 0.05 s timer (on
// a 0.022 s one where the script pushed when it saw a state), with moving_start and moving_end. The
// parcel and region allowed pushes.
// The tests pass the push's nominal change, not the speed the avatar first showed. A script reads
// the speed only after the push has acted for a frame or more, so the first reading has already
// faded: 4.02 m/s for a 5 m/s push across. The distances slid fit a start at 98, 95 and 88% of
// 2, 5 and 10 m/s under the fade the tests model, inside their 15%.

const OWNER = '00000000-0000-4000-8000-000000001000'
const FLOOR = 30.25
const STAND = 0.975
const START = { x: 100, y: 100, z: FLOOR + STAND }
const v = (x: number, y: number, z: number) => ({ x, y, z })

const READER = `
list snap;
list marks;
default {
  moving_start() { marks += ["ms", llGetTime()]; }
  moving_end() { marks += ["me", llGetTime()]; }
  link_message(integer s, integer n, string m, key id) {
    key o = llGetOwner();
    snap = [llGetAnimation(o), llGetAgentInfo(o), llGetPos(), llGetVel(),
      llList2Vector(llGetObjectDetails(o, [OBJECT_VELOCITY]), 0)];
  }
}
`

interface Sample { t: number, anim: string, info: number, pos: Vector, vel: Vector, ownerVel: Vector }

/** An avatar standing on a 64 × 64 m box whose top is 30.25 m up, over 22 m terrain, facing east. */
async function fixture(at: Vector = START) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'pushed', position: at })
  const { linkset: floor } = await loadLinkset({ world, region: 'home', position: v(110, 100, FLOOR - 0.25), prims: [{}] })
  floor.prims[0]!.params.size = v(64, 64, 0.5)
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
  /** Read every 22 ms until `ms` after the start. */
  const trace = (ms: number) => {
    const samples: Sample[] = []
    while (world.clock.now - start < ms) {
      world.advanceTime(22)
      samples.push(read())
    }
    return samples
  }
  const marks = () => {
    const got = script.global('marks') as Array<string | number>
    return Array.from({ length: got.length / 2 }, (_, i) => got[2 * i] as string)
  }
  const hold = (...keys: MovementKey[]) => world.holdKeys(avatar, keys)
  const push = (x: number, y: number, z: number) => world.pushAvatar(avatar, v(x, y, z))
  return { world, avatar, read, trace, marks, hold, push, start }
}

/** The states the samples read, each run of the same state once. */
function states(samples: Sample[]): string[] {
  return samples.map(s => s.anim).filter((anim, i, all) => i === 0 || all[i - 1] !== anim)
}

const near = (a: Vector, b: Vector) => {
  expect(a.x).toBeCloseTo(b.x, 5)
  expect(a.y).toBeCloseTo(b.y, 5)
  expect(a.z).toBeCloseTo(b.z, 5)
}

const peak = (samples: Sample[]) => Math.max(...samples.map(s => s.pos.z)) - START.z

/** Advance, up to one frame, until the avatar's next frame shows the push just made. */
function untilPushed(world: World, avatar: { readonly velocity: Vector }) {
  const was = avatar.velocity
  for (let ms = 0; ms < 22 && avatar.velocity === was; ms++) world.advanceTime(1)
}

describe('a push across an avatar standing on its floor', () => {
  // In-world: pushes of 2, 5 and 10 m/s sideways on a standing avatar. The first moving samples read
  // 1.92, 4.02 and 9.34 m/s, and the speed faded by about a sixth every 0.05 s (5 m/s: 4.02, 3.41,
  // 2.90, 2.48 ... m/s), reading "Standing" with no new flags, and stopped about 0.4 s after the
  // push, after 0.41, 0.99 and 1.84 m. From 0.36 to 0.4 s in until it stopped it read "Walking" with
  // AGENT_WALKING. Second Life then read "Turning Left" and
  // "Turning Right" for up to 0.6 s before "Standing"; rezless reads "Standing" at once.
  it('slides it across its floor, fading, and brings it to rest within 0.4 s', async () => {
    for (const [speed, slid] of [[2, 0.41], [5, 0.99], [10, 1.84]] as const) {
      const f = await fixture()
      f.push(0, speed, 0)
      const samples = f.trace(1500)
      expect(states(samples)).toEqual(['Standing', 'Walking', 'Standing'])
      const sliding = samples.filter(s => s.vel.y > 0)
      expect(sliding[0]!.vel.y).toBeLessThan(speed)
      expect(sliding[0]!.vel.y).toBeGreaterThan(speed * 0.8)
      for (let i = 1; i < sliding.length; i++) expect(sliding[i]!.vel.y).toBeLessThan(sliding[i - 1]!.vel.y)
      for (const s of sliding) {
        expect(s.info & AGENT_IN_AIR).toBe(0)
        expect(s.info & AGENT_WALKING).toBe(s.anim === 'Walking' ? AGENT_WALKING : 0)
      }
      expect(sliding.at(-1)!.anim).toBe('Walking')
      expect(sliding.at(-1)!.t).toBeLessThanOrEqual(400)
      expect(sliding.at(-1)!.t).toBeGreaterThan(300)
      const end = samples.at(-1)!
      expect(end.pos.y - START.y).toBeGreaterThan(slid * 0.85)
      expect(end.pos.y - START.y).toBeLessThan(slid * 1.15)
      expect(end.pos.z).toBeCloseTo(START.z, 5)
      expect(end.info & AGENT_WALKING).toBe(0)
      for (const s of samples) expect(s.ownerVel).toEqual(s.vel)
    }
  })

  // In-world: a 2 m/s push 0.13 s into a 5 m/s one added to what was left (3.41 m/s before it, 4.49
  // m/s 0.07 s after). It read "Standing", then "Walking" with AGENT_WALKING from 0.33 s after the
  // first push while it still slid, and stopped 0.4 s after the second, 1.53 m across in all.
  it('adds a second push to what is left of the first and fades on from there', async () => {
    const f = await fixture(), alone = await fixture()
    for (const g of [f, alone]) {
      g.push(0, 5, 0)
      g.world.advanceTime(132)
    }
    f.push(0, 2, 0)
    untilPushed(f.world, f.avatar)
    alone.world.advanceTime(f.world.clock.now - alone.world.clock.now)
    expect(f.avatar.velocity.y).toBeCloseTo(alone.avatar.velocity.y + 2, 5)
    const samples = f.trace(1500)
    expect(states(samples)).toEqual(['Standing', 'Walking', 'Standing'])
    const walking = samples.filter(s => s.anim === 'Walking')
    expect(walking[0]!.t).toBeLessThan(400)
    expect(walking.every(s => s.vel.y > 0 && s.info & AGENT_WALKING)).toBe(true)
    // The second push plays out from the frame after it.
    expect(walking.at(-1)!.t).toBeLessThanOrEqual(132 + 22 + 400)
    expect(samples.at(-1)!.pos.y - START.y).toBeGreaterThan(1.53 * 0.85)
    expect(samples.at(-1)!.pos.y - START.y).toBeLessThan(1.53 * 1.15)
  })

  // In-world: 3 m/s 0.44 s after a 5 m/s push, as its slide stopped and it read the turning that
  // follows one, slid it 0.61 m more (0.99 to 1.60 m). Second Life read "Walking" 0.11 s after it;
  // rezless starts the slide afresh from "Standing".
  it('slides an avatar again once a first push has stopped', async () => {
    const f = await fixture()
    f.push(0, 5, 0)
    f.world.advanceTime(444)
    const y = f.avatar.position.y
    expect(f.avatar.velocity).toEqual(v(0, 0, 0))
    f.push(0, 3, 0)
    const samples = f.trace(2000)
    expect(states(samples)).toEqual(['Standing', 'Walking', 'Standing'])
    expect(samples.at(-1)!.pos.y - y).toBeGreaterThan(0.61 * 0.85)
    expect(samples.at(-1)!.pos.y - y).toBeLessThan(0.61 * 1.15)
  })

  // In-world: 5 m/s sideways on an avatar slowing from a walk, still moving forward at 1.11 m/s,
  // faded the same way, on top of the walk's own slowing (0.98 m/s forward and 4.75 across 0.04 s
  // later), and both stopped about 0.4 s after the push. Second Life read "Running" for the first
  // 0.13 s of it, then "Walking" to the stop. Slowing from a run, with the push made by the script as
  // the speed fell below 4.7 m/s (two runs), it read 4.73 m/s across, both faded together and the
  // avatar slid 0.97 m across, reading "Running" and then "Walking" until it stopped. rezless reads
  // "Walking", then "Standing" once the walk's own slowing ends, and "Walking" again near the end.
  it('adds to an avatar slowing to a stop after a walk', async () => {
    const f = await fixture()
    f.hold('forward')
    f.world.advanceTime(1500)
    f.world.releaseKeys(f.avatar)
    f.world.advanceTime(300)
    const x = f.avatar.position.x
    f.push(0, 5, 0)
    const samples = f.trace(3000)
    expect(samples.find(s => s.vel.y > 0)!.vel.x).toBeGreaterThan(0)
    const end = samples.at(-1)!
    expect(end.pos.y - START.y).toBeGreaterThan(0.85)
    expect(end.pos.y - START.y).toBeLessThan(1.15)
    expect(end.pos.x).toBeGreaterThan(x)
    expect(end.anim).toBe('Standing')
    expect(end.vel).toEqual(v(0, 0, 0))
  })

  // rezless stops an avatar at the edge of its region, as it does a walker; walking or sliding into
  // the next region isn't modelled.
  it('stops at the region edge with no speed left that way', async () => {
    for (const [at, change, axis] of [[v(255.5, 100, 22 + STAND), v(5, 0, 0), 'x'], [v(100, 255.5, 22 + STAND), v(0, 5, 0), 'y']] as const) {
      const f = await fixture(at)
      f.push(change.x, change.y, 0)
      f.world.advanceTime(300)
      expect(f.avatar.position[axis]).toBe(255.999)
      expect(f.read().vel[axis]).toBe(0)
      f.world.advanceTime(1000)
      expect(f.avatar.position[axis]).toBe(255.999)
    }
  })

  it('leaves an avatar at rest when the push goes nowhere', async () => {
    const edge = await fixture(v(255.999, 100, 22 + STAND))
    edge.push(5, 0, 0)
    const cancelled = await fixture()
    cancelled.push(0, 5, 0)
    cancelled.push(0, -5, 0)
    for (const f of [edge, cancelled]) {
      const samples = f.trace(1500)
      expect(states(samples)).toEqual(['Standing'])
      expect(samples.every(s => !(s.info & AGENT_WALKING))).toBe(true)
      expect(f.marks()).toEqual([])
    }
  })

  // A slide ended early, by a push back or by the region edge, comes to rest as a slide that ran its
  // course does.
  it('reads its ground state again when a slide that reads "Walking" ends early', async () => {
    const edge = await fixture(v(254.999, 100, 22 + STAND))
    edge.push(5, 0, 0)
    const cancelled = await fixture()
    cancelled.push(0, 5, 0)
    cancelled.world.advanceTime(374)
    expect(cancelled.avatar.info & AGENT_WALKING).toBe(AGENT_WALKING)
    cancelled.world.pushAvatar(cancelled.avatar, v(-cancelled.avatar.velocity.x, -cancelled.avatar.velocity.y, 0))
    const samples = { edge: edge.trace(2500), cancelled: cancelled.trace(2500) }
    expect(states(samples.edge)).toContain('Walking')
    for (const trace of [samples.edge, samples.cancelled]) {
      const end = trace.at(-1)!
      expect(end.anim).toBe('Standing')
      expect(end.info & AGENT_WALKING).toBe(0)
      expect(end.vel).toEqual(v(0, 0, 0))
    }
  })
})

describe('a push across a walker or runner', () => {
  // In-world: with forward held, pushes of 5 m/s along a walk at 3.2 m/s, against it and across it,
  // and of 10 m/s across it. Along and against, the walker covered 0.27 and 0.15 m in the 67 ms over
  // the push where its pace alone covers 0.21 m. Across, OBJECT_VELOCITY read 2.48 and 4.88 m/s for
  // one sample (the 10 m/s one read "Running"), and the walk went on at 3.2 m/s along its heading,
  // 0.06 and 0.11 m to the side. With always-run on, the run at 5.13 m/s read 7.59 m/s for one
  // sample pushed 5 m/s along it and 2.63 pushed against it, then 5.13 again; across, it read 2.48
  // m/s for one sample and ran on 0.06 m to the side, and 0.11 m for 10 m/s. rezless gives the
  // walker or runner half the push for one frame.
  it('takes half the push for a frame, then goes on at its own pace', async () => {
    for (const run of [false, true]) {
      for (const change of [v(5, 0, 0), v(-5, 0, 0), v(0, 5, 0), v(0, 10, 0)]) {
        const pushed = await fixture(), alone = await fixture()
        const pace = run ? 5.13 : 3.2
        for (const f of [pushed, alone]) {
          if (run) expect(f.world.attemptAvatarMovement(f.avatar, 'alwaysrun').allowed).toBe(true)
          f.hold('forward')
          f.world.advanceTime(1000)
        }
        pushed.world.pushAvatar(pushed.avatar, change)
        untilPushed(pushed.world, pushed.avatar)
        near(pushed.avatar.velocity, v(pace + change.x / 2, change.y / 2, 0))
        alone.world.advanceTime(pushed.world.clock.now - alone.world.clock.now)
        const samples = pushed.trace(3000)
        alone.trace(3000)
        expect(states(samples)).toEqual([run ? 'Running' : 'Walking'])
        for (const s of samples) near(s.vel, v(pace, 0, 0))
        const a = pushed.avatar.position, b = alone.avatar.position
        near(v(a.x - b.x, a.y - b.y, a.z - b.z), v(change.x * 0.011, change.y * 0.011, 0))
      }
    }
  })

  it('keeps its frame of the push when its keys change during that frame', async () => {
    for (const after of [0, 1, 11, 21]) {
      const pushed = await fixture(), alone = await fixture()
      for (const f of [pushed, alone]) {
        f.hold('forward')
        f.world.advanceTime(1000)
      }
      pushed.push(0, 5, 0)
      untilPushed(pushed.world, pushed.avatar)
      alone.world.advanceTime(pushed.world.clock.now - alone.world.clock.now)
      for (const f of [pushed, alone]) {
        f.world.advanceTime(after)
        f.hold('forward', 'turnLeft')
        f.world.advanceTime(44)
      }
      expect(pushed.avatar.position.y - alone.avatar.position.y).toBeCloseTo(5 / 2 * 0.022, 2)
    }
  })
})

describe('a push up', () => {
  // In-world: 5 m/s up on a standing avatar. It read "Standing" without AGENT_IN_AIR as it rose
  // until 0.29 s, then "Walking" (AGENT_WALKING) and "Striding" (AGENT_IN_AIR) by turns, not every
  // sample (Walking at 0.33 and 0.40 s, Striding at 0.45, Walking at 0.49, Striding at 0.53, 0.60 and
  // 0.65), then "Falling Down" with AGENT_IN_AIR from 0.69 s. It rose 1.0 m, fell under
  // 9.8 m/s², and landed at 4.47 m/s on the box, reading "Landing" from 0.93 s and "Standing" from
  // 1.6 s. It never read "PreJumping". rezless reads "Striding" throughout the turn, "Falling Down"
  // from 0.55 s, and throws the avatar as high as 5 m/s takes it, about 1.28 m.
  it('throws a standing avatar off its floor without "PreJumping" and lands it back on it', async () => {
    const f = await fixture()
    f.push(0, 0, 5)
    untilPushed(f.world, f.avatar)
    expect(f.avatar.velocity.z).toBe(5)
    expect(f.avatar.position).toEqual(START)
    const samples = f.trace(2500)
    expect(states(samples)).toEqual(['Standing', 'Striding', 'Falling Down', 'Landing', 'Standing'])
    expect(samples.some(s => s.anim === 'PreJumping' || s.anim === 'Jumping')).toBe(false)
    for (const s of samples.filter(s => s.anim === 'Standing' && s.vel.z)) expect(s.info & AGENT_IN_AIR).toBe(0)
    for (const s of samples.filter(s => s.anim === 'Striding' || s.anim === 'Falling Down')) expect(s.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    expect(peak(samples)).toBeGreaterThan(1)
    expect(peak(samples)).toBeLessThan(1.3)
    const [a, b] = [samples[3]!, samples[13]!]
    expect((a.vel.z - b.vel.z) / ((b.t - a.t) / 1000)).toBeCloseTo(9.8, 0)
    const landing = samples.filter(s => s.anim === 'Landing')
    expect(landing[0]!.pos.z).toBeCloseTo(START.z, 5)
    expect(landing[0]!.info & (AGENT_IN_AIR | AGENT_WALKING)).toBe(0)
    expect(landing.at(-1)!.t - landing[0]!.t).toBeGreaterThan(550)
    expect(samples.at(-1)!.vel).toEqual(v(0, 0, 0))
  })

  // In-world: 2 m/s up lifted it 0.18 m and it landed within 0.36 s, reading "Standing" throughout.
  // rezless takes 0.41 s over it and reads "Striding" for the last 0.1 s.
  it('lands a small hop back on its feet without "Falling Down"', async () => {
    const f = await fixture()
    f.push(0, 0, 2)
    const samples = f.trace(1500)
    expect(states(samples)).toEqual(['Standing', 'Striding', 'Standing'])
    expect(peak(samples)).toBeGreaterThan(0.15)
    expect(peak(samples)).toBeLessThan(0.25)
    near(samples.at(-1)!.pos, START)
  })

  // In-world: 4 m/s across and 5 m/s up together. The speed across faded as on the floor and was
  // all but gone 0.5 s in, while it rose and fell as straight up; it landed 0.85 m to the side.
  // Second Life read "Landing" for one sample, then "Walking" and "Standing"; rezless reads
  // "Landing" for 0.65 s as after a push straight up.
  it('fades a push across that comes with it as on the floor', async () => {
    const f = await fixture()
    f.push(0, 4, 5)
    const samples = f.trace(2500)
    expect(states(samples)).toEqual(['Standing', 'Striding', 'Falling Down', 'Landing', 'Standing'])
    for (const s of samples.filter(s => s.t > 400)) expect(s.vel.y).toBe(0)
    expect(samples.at(-1)!.pos.y - START.y).toBeGreaterThan(0.72)
    expect(samples.at(-1)!.pos.y - START.y).toBeLessThan(0.98)
    expect(samples.at(-1)!.pos.z).toBeCloseTo(START.z, 5)
  })

  // In-world: 5 m/s across 0.4 s into a 6 m/s throw, while it read "Striding": the speed across
  // faded fast (3.28, 1.43, 0.63 m/s), and 0.28 m/s of it was left through the fall, 0.46 m across
  // in all. rezless fades it as on the floor until "Falling Down" and then drops what is left.
  it('fades a push across early in the throw and drops it once the avatar falls', async () => {
    const f = await fixture()
    f.push(0, 0, 6)
    f.world.advanceTime(400)
    expect(f.read().anim).toBe('Striding')
    f.push(0, 5, 0)
    const samples = f.trace(2500)
    for (const s of samples.filter(s => s.anim === 'Falling Down')) expect(s.vel.y).toBe(0)
    expect(samples.at(-1)!.pos.y - START.y).toBeGreaterThan(0.4)
    expect(samples.at(-1)!.pos.y - START.y).toBeLessThan(0.7)
  })

  // In-world: 5 m/s up with forward held. The walker kept walking at 3.2 m/s for the first 0.3 s as
  // it rose, reading "Walking", then flickered between "Walking" and "Striding" and all but stopped
  // across near the top, read "Falling Down" with AGENT_IN_AIR picking up speed across toward 4 m/s,
  // read "Landing" for one sample at the landing and walked on at 3.2 m/s. With always-run on, a
  // runner pushed 5 m/s up read "Running" as it rose 1.12 m, "Striding" and "Walking" by turns near
  // the top, and "Falling Down". It touched down at 5.08 m/s across, then read "Landing" for about
  // 0.2 s at under 0.4 m/s, moving 0.05 m, before it ran on. rezless keeps its pace up to the top
  // and goes on without "Landing".
  it('throws a walker, which walks on as it rises and after it lands', async () => {
    const f = await fixture()
    f.hold('forward')
    f.world.advanceTime(1000)
    f.push(0, 0, 5)
    const samples = f.trace(2500)
    expect(states(samples)).toEqual(['Walking', 'Striding', 'Falling Down', 'Walking'])
    for (const s of samples.filter(s => s.anim === 'Walking' && s.vel.z > 0)) expect(s.vel.x).toBeCloseTo(3.2, 5)
    expect(samples.filter(s => s.anim === 'Falling Down').at(-1)!.vel.x).toBeGreaterThan(3.5)
    expect(peak(samples)).toBeGreaterThan(1)
    const end = samples.at(-1)!
    near(end.vel, v(3.2, 0, 0))
    expect(end.pos.z).toBeCloseTo(START.z, 5)
    expect(end.info & AGENT_WALKING).toBe(AGENT_WALKING)
  })

  // In-world, on a 25° ramp: walking down it at -1.54 m/s up, 5 m/s up read 3.22 m/s up in the first
  // sample, where on the flat it read 4.73, so the push added to the descent. Walking up it at
  // 1.27 m/s up, 5 m/s up read 10.64 m/s up in the first sample and threw the walker 4.2 m (two runs
  // alike), and 2 m/s up read 5.03 m/s; a standing avatar on the ramp read 4.70 for 5 m/s, as on the
  // flat. rezless adds the push to the climb, which stays short of the extra throw up a slope.
  it('adds a push up to a walker\'s climb or descent along a slope', async () => {
    const slope = Math.tan(25 * Math.PI / 180)
    for (const sign of [1, -1]) {
      const world = new World()
      world.addRegion('home', { x: 0, y: 0 }, { ground: (x: number) => 60 + sign * (x - 100) * slope, water: 20 })
      const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'pushed', position: v(100, 100, 60 + STAND) })
      world.holdKeys(avatar, ['forward'])
      world.advanceTime(1000)
      const climb = avatar.velocity.z
      expect(Math.sign(climb)).toBe(sign)
      world.pushAvatar(avatar, v(0, 0, 5))
      untilPushed(world, avatar)
      expect(avatar.velocity.z).toBeCloseTo(climb + 5, 1)
    }
  })

  // Not measured: a push during this moment of "Walking". In-world, a 4 m fall off a ledge read
  // "Landing" for two samples and then "Walking" for two before "Standing"; the script's push on the
  // first state after "Falling Down" came during the "Landing" (see the landing tests).
  it('throws an avatar that reads "Walking" for a moment after landing a fall off an edge', async () => {
    const f = await fixture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', position: v(100, 100, FLOOR + 2), prims: [{}] })
    linkset.prims[0]!.params.size = v(3, 3, 4)
    f.avatar.position = v(100, 100, FLOOR + 4 + STAND)
    f.hold('forward')
    f.world.advanceTime(600)
    f.world.releaseKeys(f.avatar)
    let s = f.read()
    while (s.anim !== 'Walking' || s.pos.z > START.z + 1e-3) { f.world.advanceTime(22); s = f.read() }
    f.push(0, 0, 5)
    const samples = f.trace(s.t + 300)
    expect(samples.at(-1)!.pos.z).toBeGreaterThan(START.z + 0.5)
    expect(samples[0]!.anim).toBe('Standing')
  })
})

describe('a push in the air', () => {
  // In-world: 6 m/s up, then 4 m/s across 0.6 s later, as it turned "Falling Down". The push across
  // reached 3.81 m/s at once and held it through the fall (2.81 m/s at the sample that touched down,
  // then none), while the fall went on as before. 5 m/s up,
  // then 4 m/s up 0.8 s later while falling at 3.18 m/s, left it rising at 0.39 m/s. During a jump
  // ("Jumping", after a tap of up), 5 m/s across held at 5 m/s to the landing, and 4 m/s up took the
  // jump from 3.47 to 6.80 m/s up. rezless adds the whole change.
  it('adds to the velocity it already has', async () => {
    const f = await fixture()
    f.push(0, 0, 6)
    f.world.advanceTime(800)
    expect(f.read().anim).toBe('Falling Down')
    const before = f.avatar.velocity
    f.push(0, 4, 0)
    untilPushed(f.world, f.avatar)
    expect(f.avatar.velocity.y).toBe(4)
    expect(f.avatar.velocity.z).toBeCloseTo(before.z, 0)
    const falling = f.trace(1600).filter(s => s.anim === 'Falling Down')
    for (const s of falling) expect(s.vel.y).toBe(4)
    const g = await fixture()
    g.push(0, 0, 5)
    g.world.advanceTime(800)
    expect(g.read().anim).toBe('Falling Down')
    const z = g.avatar.velocity.z
    g.push(0, 0, 4)
    untilPushed(g.world, g.avatar)
    expect(g.avatar.velocity.z).toBeCloseTo(z + 4, 0)
    expect(g.avatar.velocity.z).toBeGreaterThan(0)
  })

  // In-world: Second Life landed the jump pushed 5 m/s across with one "Landing" sample and then
  // slid the avatar on about 1.07 m, fading, reading "Walking"; rezless lands it "Landing" where it
  // comes down.
  it('adds to a jump, across and up', async () => {
    for (const change of [v(0, 5, 0), v(0, 0, 4)]) {
      const pushed = await fixture(), alone = await fixture()
      for (const f of [pushed, alone]) {
        f.hold('up')
        f.world.advanceTime(100)
        f.world.releaseKeys(f.avatar)
        f.world.advanceTime(800)
        expect(f.read().anim).toBe('Jumping')
      }
      const before = pushed.avatar.velocity
      pushed.world.pushAvatar(pushed.avatar, change)
      untilPushed(pushed.world, pushed.avatar)
      expect(pushed.avatar.velocity.y).toBe(change.y)
      expect(pushed.avatar.velocity.z).toBeCloseTo(before.z + change.z, 0)
      const samples = pushed.trace(5000), alone_ = alone.trace(5000)
      if (change.y) for (const s of samples.filter(s => s.anim === 'Jumping')) expect(s.vel.y).toBe(5)
      else expect(peak(samples)).toBeGreaterThan(peak(alone_))
      expect(samples.at(-1)!.pos.z).toBeCloseTo(START.z, 5)
    }
  })
})

describe('a push on a flying avatar', () => {
  // In-world: 5 m/s across and, separately, 5 m/s up on a hovering avatar. It kept reading
  // "Hovering" with AGENT_FLYING, and the speed faded by about an eighth every 0.05 s (4.68, 4.11,
  // 3.37 ... m/s), stopping from about 1.2 m/s, after 1.28 m across and 1.22 m up, as a flight let go
  // coasts.
  it('coasts out the push as a flight let go does', async () => {
    for (const change of [v(0, 5, 0), v(0, 0, 5)]) {
      const f = await fixture()
      f.world.setFlying(f.avatar, true)
      f.world.advanceTime(3000)
      const from = f.avatar.position
      f.world.pushAvatar(f.avatar, change)
      const samples = f.trace(6000)
      expect(states(samples)).toEqual(['Hovering'])
      for (const s of samples) expect(s.info & AGENT_FLYING).toBe(AGENT_FLYING)
      const end = samples.at(-1)!
      const went = change.y ? end.pos.y - from.y : end.pos.z - from.z
      expect(went).toBeGreaterThan(1.1)
      expect(went).toBeLessThan(1.45)
      expect(end.vel).toEqual(v(0, 0, 0))
    }
  })
})

describe('a push during a take-off', () => {
  // In-world: 5 m/s up on a take-off from the ground, about 0.2 s after it first read "Hovering Up",
  // added to its climb (5.03 m/s at the push, 8.31 m/s 67 ms later), which then faded as a flight let
  // go coasts, 4.17 m above the floor. 5 m/s across at the same point faded the same way, 1.38 m
  // across, while the take-off rose 2.71 m. Second Life read "FlyingSlow" while it went across fast;
  // rezless reads the take-off's "Hovering Up" and "Hovering".
  it('adds a push up to the climb and coasts it out, and coasts out a push across', async () => {
    const plain = await fixture()
    plain.world.setFlying(plain.avatar, true)
    plain.world.advanceTime(4000)
    const risen = plain.avatar.position.z - START.z
    for (const change of [v(0, 0, 5), v(0, 5, 0)]) {
      const f = await fixture()
      f.world.setFlying(f.avatar, true)
      f.world.advanceTime(300)
      const before = f.avatar.velocity.z
      f.world.pushAvatar(f.avatar, change)
      untilPushed(f.world, f.avatar)
      expect(f.avatar.velocity.z).toBeCloseTo(before + change.z, 0)
      const samples = f.trace(5000)
      for (const s of samples) expect(s.info & AGENT_FLYING).toBe(AGENT_FLYING)
      const end = samples.at(-1)!
      expect(end.vel).toEqual(v(0, 0, 0))
      if (change.z) {
        expect(end.pos.z - START.z).toBeGreaterThan(3.6)
        expect(end.pos.z - START.z).toBeLessThan(4.8)
      } else {
        expect(end.pos.z - START.z).toBeCloseTo(risen, 3)
        expect(end.pos.y - START.y).toBeGreaterThan(1.38 * 0.85)
        expect(end.pos.y - START.y).toBeLessThan(1.38 * 1.15)
      }
    }
  })

  it('adds to the velocity a test gave a flying avatar', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'pushed', position: v(100, 100, 60), info: AGENT_FLYING, velocity: v(3, 0, 0) })
    world.pushAvatar(avatar, v(0, 4, 0))
    untilPushed(world, avatar)
    expect(avatar.velocity).toEqual(v(3, 4, 0))
  })
})

describe('a push the avatar takes no notice of', () => {
  // In-world: 5 m/s across and 5 m/s up on an avatar sitting on a box: nothing moved, it kept
  // reading "Sitting", and its worn object heard neither moving_start nor moving_end.
  it('leaves a seated avatar where it sits', async () => {
    const f = await fixture()
    const { linkset: seat } = await loadLinkset({ world: f.world, region: 'home', position: v(101, 100, FLOOR + 0.25), prims: [{}] })
    expect(f.world.sitAvatar(f.avatar, seat.prims[0]!)).toBe(true)
    f.world.advanceTime(1000)
    const at = f.avatar.position, before = f.marks()
    f.push(0, 5, 5)
    const samples = f.trace(2000)
    expect(samples.every(s => s.info & AGENT_SITTING)).toBe(true)
    expect(f.avatar.position).toEqual(at)
    expect(f.avatar.velocity).toEqual(v(0, 0, 0))
    expect(f.marks()).toEqual(before)
  })

  // In-world: 5 m/s across while "PreJumping" after a tap of up: no speed across, and the jump that
  // followed went up at 8.85 m/s as usual.
  it('leaves an avatar getting ready to jump to jump as usual', async () => {
    const pushed = await fixture(), alone = await fixture()
    for (const f of [pushed, alone]) {
      f.hold('up')
      f.world.advanceTime(100)
      f.world.releaseKeys(f.avatar)
    }
    expect(pushed.read().anim).toBe('PreJumping')
    pushed.push(0, 5, 0)
    pushed.trace(3000)
    alone.trace(3000)
    expect(pushed.avatar.position).toEqual(alone.avatar.position)
  })

  it('leaves the jump alone however late in "PreJumping" the push comes', async () => {
    const tap = async () => {
      const f = await fixture()
      f.hold('up')
      f.world.advanceTime(100)
      f.world.releaseKeys(f.avatar)
      return f
    }
    const probe = await tap()
    let last = 0
    while (probe.read().anim === 'PreJumping') { probe.world.advanceTime(1); last++ }
    last--
    for (const at of [last - 22, last - 11, last]) {
      const pushed = await tap(), alone = await tap()
      for (const f of [pushed, alone]) {
        for (let ms = 0; ms < at; ms++) { f.read(); f.world.advanceTime(1) }
      }
      expect(pushed.read().anim).toBe('PreJumping')
      pushed.push(0, 5, 0)
      pushed.trace(3000)
      alone.trace(3000)
      expect(pushed.avatar.position).toEqual(alone.avatar.position)
    }
  })

  // In-world: 5 m/s across at the first "Landing" sample of a 4 m fall off a ledge slid the avatar
  // 0.99 m, reading "Walking" and then turning and standing, as a standing avatar slides; 5 m/s up
  // there threw it about 1.0 m. 5 m/s across 0.24 s into a "Landing" after a throw slid it only
  // 0.25 m: the speed read 2.85, 0.89, then under 0.1 m/s, reading "Walking" and then "Standing". rezless
  // treats a landing avatar as a standing one, whenever in the landing the push comes.
  it('slides or throws a landing avatar as a standing one', async () => {
    for (const change of [v(0, 5, 0), v(0, 0, 5)]) {
      const f = await fixture()
      f.push(0, 0, 5)
      f.world.advanceTime(1250)
      expect(f.read().anim).toBe('Landing')
      const from = f.avatar.position
      f.world.pushAvatar(f.avatar, change)
      untilPushed(f.world, f.avatar)
      expect(f.read().anim).toBe('Standing')
      const samples = f.trace(4000)
      if (change.y) {
        expect(states(samples)).toEqual(['Standing', 'Walking', 'Standing'])
        expect(samples.at(-1)!.pos.y - from.y).toBeGreaterThan(0.99 * 0.85)
        expect(samples.at(-1)!.pos.y - from.y).toBeLessThan(0.99 * 1.15)
      } else {
        expect(states(samples)).toContain('Falling Down')
        expect(peak(samples)).toBeGreaterThan(0.5)
        expect(samples.at(-1)!.pos.z).toBeCloseTo(START.z, 5)
      }
    }
  })

  it('adds pushes made at one moment whatever key changes come between them', async () => {
    for (const walk of [false, true]) {
      const pushed = await fixture(), alone = await fixture()
      for (const f of [pushed, alone]) {
        if (walk) f.hold('forward')
        f.world.advanceTime(1011)
      }
      const before = pushed.avatar.velocity
      pushed.push(0, 5, 0)
      pushed.hold(...(walk ? ['forward', 'turnLeft'] as const : ['turnLeft'] as const))
      pushed.push(0, -5, 0)
      expect(pushed.avatar.velocity).toEqual(before)
      alone.hold(...(walk ? ['forward', 'turnLeft'] as const : ['turnLeft'] as const))
      pushed.trace(3000)
      alone.trace(3000)
      near(pushed.avatar.position, alone.avatar.position)
    }
  })

  it('leaves a landing avatar landing when two pushes at once cancel out', async () => {
    const pushed = await fixture(), alone = await fixture()
    for (const f of [pushed, alone]) {
      f.push(0, 0, 5)
      f.world.advanceTime(1250)
      expect(f.read().anim).toBe('Landing')
    }
    pushed.push(0, 5, 0)
    pushed.push(0, -5, 0)
    const samples = pushed.trace(3000)
    expect(states(samples)).toEqual(states(alone.trace(3000)))
    expect(pushed.avatar.position).toEqual(alone.avatar.position)
  })

  // A landing after a teleport is treated as the landings above.
  it('slides an avatar landing from a teleport as a standing one', async () => {
    const f = await fixture()
    expect(f.world.teleportAvatar(f.avatar, v(100, 100, START.z))).toBe(true)
    while (f.read().anim !== 'Landing') f.world.advanceTime(22)
    f.push(0, 5, 0)
    untilPushed(f.world, f.avatar)
    const samples = f.trace(f.read().t + 2000)
    expect(samples.some(s => s.anim === 'Landing')).toBe(false)
    expect(samples.at(-1)!.pos.y - START.y).toBeGreaterThan(0.99 * 0.85)
    expect(samples.at(-1)!.pos.y - START.y).toBeLessThan(0.99 * 1.15)
    expect(samples.at(-1)!.anim).toBe('Standing')
  })

  it('does nothing to an avatar that is not in the world', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.avatar)
    f.push(0, 5, 5)
    f.world.advanceTime(1000)
    expect(f.avatar.position).toEqual(START)
  })
})

describe('worn objects on a pushed avatar', () => {
  // In-world: a push across a standing avatar gave moving_start as it slid and moving_end after it
  // stopped; a push up gave moving_start as it rose and moving_end after it had landed. Second Life
  // sent moving_start sooner, from 0.05 to 0.07 s after a push on a standing avatar, and after some
  // pushes (10 m/s across, 5 and 2 m/s up) more moving_start and moving_end pairs while the avatar
  // settled, which rezless doesn't.
  it('hear moving_start as it sets off and moving_end once it comes to rest', async () => {
    for (const change of [v(0, 5, 0), v(0, 0, 5)]) {
      const f = await fixture()
      f.world.pushAvatar(f.avatar, change)
      f.world.advanceTime(300)
      expect(f.marks()).toEqual(['ms'])
      f.world.advanceTime(3000)
      expect(f.marks()).toEqual(['ms', 'me'])
    }
  })
})

describe('a pushed avatar, however the clock is stepped', () => {
  it.each([
    ['across a standing avatar', [] as MovementKey[], v(0, 5, 0)],
    ['up a standing avatar', [] as MovementKey[], v(0, 4, 5)],
    ['up a walker', ['forward'] as MovementKey[], v(0, 0, 5)],
  ])('puts it in the same place after a push %s', async (_what, keys, change) => {
    for (const at of [150, 400, 1000, 3000]) {
      const whole = await fixture(), steps = await fixture()
      for (const f of [whole, steps]) {
        if (keys.length) f.hold(...keys)
        f.world.advanceTime(500)
        f.world.pushAvatar(f.avatar, change)
      }
      whole.world.advanceTime(at)
      for (let t = 0; t < at; t += 10) steps.world.advanceTime(Math.min(10, at - t))
      expect(steps.avatar.position.x).toBeCloseTo(whole.avatar.position.x, 3)
      expect(steps.avatar.position.y).toBeCloseTo(whole.avatar.position.y, 3)
      expect(steps.avatar.position.z).toBeCloseTo(whole.avatar.position.z, 3)
      expect(steps.read().anim).toBe(whole.read().anim)
    }
  })
})

describe('a pushed crouching avatar', () => {
  // In-world: 5 m/s across a crouching avatar faded more slowly, reading "Crouching" for 0.3 s and
  // "CrouchWalking" with AGENT_WALKING from then, back to "Crouching" as it stopped, 0.71 s
  // after the push, 2 m across. rezless slides it as it slides a standing one.
  it('slides it while it keeps crouching', async () => {
    const f = await fixture()
    f.hold('down')
    f.world.advanceTime(1000)
    f.push(0, 5, 0)
    const samples = f.trace(1500)
    expect(states(samples)).toEqual(['Crouching'])
    for (const s of samples) expect(s.info & AGENT_CROUCHING).toBe(AGENT_CROUCHING)
    expect(samples.at(-1)!.pos.y - START.y).toBeGreaterThan(0.85)
  })
})

describe('a pushed avatar turning on the spot', () => {
  // In-world: 5 m/s across an avatar turning on the spot with the turn key held (two runs). It read
  // "Walking" with AGENT_WALKING from the first or second sample after the push, slid about 0.96
  // and 0.98 m, fading as a standing avatar does, and read "Turning Left" again 0.4 s after the push.
  it('reads "Walking" while it slides, and the turn again once it stops', async () => {
    const f = await fixture()
    f.hold('turnLeft')
    f.world.advanceTime(1000)
    expect(f.read().anim).toBe('Turning Left')
    f.push(0, 5, 0)
    untilPushed(f.world, f.avatar)
    const samples = f.trace(1600)
    expect(states(samples)).toEqual(['Walking', 'Turning Left'])
    for (const s of samples) expect(s.info & AGENT_WALKING).toBe(s.anim === 'Walking' ? AGENT_WALKING : 0)
    expect(samples.filter(s => s.anim === 'Walking').at(-1)!.t).toBeLessThanOrEqual(1100 + 400)
    const slid = Math.hypot(samples.at(-1)!.pos.x - START.x, samples.at(-1)!.pos.y - START.y)
    expect(slid).toBeGreaterThan(0.98 * 0.85)
    expect(slid).toBeLessThan(0.98 * 1.15)
  })
})
