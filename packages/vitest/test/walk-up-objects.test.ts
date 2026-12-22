import { describe, expect, it } from 'vitest'
import { NULL_KEY, loadLinkset, World } from '../src/index.js'
import type { Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetVel
// https://wiki.secondlife.com/wiki/LlGetAnimation
// In-world: SLua Tideland on the Aditi beta grid (2026-12-22). A prim the avatar owned logged
// llGetObjectDetails(avatar, [OBJECT_POS, OBJECT_VELOCITY]) and llGetAnimation every 0.05 s while the
// viewer held forward, walking or with always-run on, from level floor into a 3 m wide box ramp
// rising 3 m to the east, or into a 3 × 3 m box. Speeds are the median over the ramp's middle.

const OWNER = '00000000-0000-4000-8000-000000001000'
const FLOOR = 30.25
const STAND = 0.975
const FOOT = 104
const v = (x: number, y: number, z: number) => ({ x, y, z })

const READER = `
list snap;
default {
  link_message(integer s, integer n, string m, key id) {
    key o = llGetOwner();
    snap = [llGetAnimation(o), llGetPos(), llGetVel()];
  }
}
`

async function box(world: World, position: Vector, size: Vector) {
  const { linkset } = await loadLinkset({ world, region: 'home', position, prims: [{}] })
  const prim = linkset.prims[0]!
  prim.params.size = size
  return prim
}

interface Sample { anim: string, pos: Vector, vel: Vector }

/** An avatar on a 40 × 40 m floor box, facing east, 4 m west of whatever stands at FOOT. */
async function fixture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: v(FOOT - 4, 100, FLOOR + STAND) })
  await box(world, v(110, 100, FLOOR - 0.25), v(40, 40, 0.5))
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(100, 101, 23),
    prims: [{ scripts: [{ name: 'reader', source: { source: READER } }] }],
  })
  linkset.attachToAvatar(OWNER, 1)
  const script = scripts.reader!
  script.start()
  linkset.advanceTime(100)
  const read = (): Sample => {
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
    linkset.settle([script])
    const [anim, pos, vel] = script.global('snap') as [string, Vector, Vector]
    return { anim, pos, vel }
  }
  const trace = (ms: number) => {
    const samples: Sample[] = []
    for (let t = 0; t < ms; t += 22) {
      world.advanceTime(22)
      samples.push(read())
    }
    return samples
  }
  const go = (gait: 'walk' | 'run' | 'crouch' = 'walk') => {
    if (gait === 'run') world.attemptAvatarMovement(avatar, 'alwaysrun')
    world.holdKeys(avatar, gait === 'crouch' ? ['forward', 'down'] : ['forward'])
  }
  return { world, avatar, trace, go }
}

/**
 * A box ramp `degrees` steep rising 3 m east from FOOT, its low end sunk into the floor, onto a 3 m
 * high box.
 */
async function ramp(degrees: number, width = 3) {
  const f = await fixture()
  const a = degrees * Math.PI / 180
  const length = 3 / Math.sin(a) + 0.5
  const middle = -0.5 + length / 2
  const prim = await box(f.world, v(FOOT + middle * Math.cos(a) + 0.25 * Math.sin(a), 100, FLOOR + middle * Math.sin(a) - 0.25 * Math.cos(a)), v(length, width, 0.5))
  prim.params.rotation = { x: 0, y: -Math.sin(a / 2), z: 0, s: Math.cos(a / 2) }
  await box(f.world, v(FOOT + 3 / Math.tan(a) + 1.5, 100, FLOOR + 1.5), v(3, width, 3))
  const surface = (x: number) => FLOOR + Math.min(3, Math.max(0, (x - FOOT) * Math.tan(a)))
  const top = FOOT + 3 / Math.tan(a)
  /** Samples on the ramp's middle, between 0.4 and 2.4 m up. */
  const climbing = (samples: Sample[]) => samples.filter(s => s.pos.x < top && s.pos.z > FLOOR + STAND + 0.4 && s.pos.z < FLOOR + STAND + 2.4)
  return { ...f, prim, surface, climbing }
}

const highest = (samples: Sample[]) => Math.max(...samples.map(s => s.pos.z))

const rad = (degrees: number) => degrees * Math.PI / 180

describe('walking up an object ramp', () => {
  // In-world, walking (m/s across, up): 10° 3.12, 0.54; 20° 2.89, 1.05; 30° 2.50, 1.44; 44° 1.78
  // (#1007); 55° 1.17 (#1007); 60° 0.92, 1.60; 65° 0.70, 1.51; 70° 0.51 (#1007); 75° 0.34, 1.32.
  // Up the surface that is 3.17, 3.07, 2.89, 2.47, 2.06, 1.85, 1.66, 1.51 and 1.36 m/s. Steeper than
  // 75° the climb came in surges with no steady speed, reading "Striding" at times; rezless keeps
  // 75°'s speed up to the steepest climb.
  const walking: [number, number][] = [[10, 3.12], [20, 2.89], [30, 2.5], [44, 1.78], [55, 1.17], [60, 0.92], [65, 0.7], [70, 0.51], [75, 0.34]]
  it.each(walking)('climbs a %d° ramp at %f m/s across', async (degrees, across) => {
    const f = await ramp(degrees)
    f.go()
    const up = f.climbing(f.trace(8000))
    expect(up.length).toBeGreaterThan(3)
    for (const s of up) {
      expect(s.anim).toBe('Walking')
      expect(s.pos.z).toBeCloseTo(f.surface(s.pos.x) + STAND, 2)
      expect(s.vel.x).toBeCloseTo(across, 1)
      expect(s.vel.z).toBeCloseTo(across * Math.tan(rad(degrees)), 1)
    }
  })

  // In-world, running (m/s across, up): 10° 5.00, 0.88; 20° 4.60, 1.67; 30° 3.94, 2.28; 35° 3.53,
  // 2.47; 40° 3.09, 2.60; 44° 2.72, 2.64; 55° 1.73, 2.49; 65° 0.99, 2.15; 70° 0.70, 1.97; 75° 0.47,
  // 1.80. It read "Running" up to 35° and "Walking" from 40°.
  const running: [number, number, string][] = [[10, 5.0, 'Running'], [20, 4.6, 'Running'], [30, 3.94, 'Running'], [35, 3.53, 'Running'],
    [40, 3.09, 'Walking'], [44, 2.72, 'Walking'], [55, 1.73, 'Walking'], [65, 0.99, 'Walking'], [70, 0.7, 'Walking'], [75, 0.47, 'Walking']]
  it.each(running)('runs up a %d° ramp at %f m/s across reading %s', async (degrees, across, anim) => {
    const f = await ramp(degrees)
    f.go('run')
    const up = f.climbing(f.trace(6000))
    expect(up.length).toBeGreaterThan(3)
    for (const s of up) {
      expect(s.anim).toBe(anim)
      expect(s.pos.z).toBeCloseTo(f.surface(s.pos.x) + STAND, 2)
      expect(s.vel.x).toBeCloseTo(across, 1)
    }
  })

  // In-world, crouch-walking (m/s across, up): 44° 1.15, 1.11; 60° 0.63, 1.09; 70° 0.35, 0.98.
  it.each([[44, 1.15], [60, 0.63], [70, 0.35]])('crouch-walks up a %d° ramp at %f m/s across', async (degrees, across) => {
    const f = await ramp(degrees)
    f.go('crouch')
    const samples = f.trace(9000)
    const up = f.climbing(samples)
    expect(up.length).toBeGreaterThan(3)
    for (const s of up) {
      expect(s.anim).toBe('CrouchWalking')
      expect(s.vel.x).toBeCloseTo(across, 1)
    }
    expect(highest(samples)).toBeCloseTo(FLOOR + 3 + STAND, 3)
  })

  // In-world: walking 25° off the fall line of a 60° ramp -> 0.90 m/s east (1.0 m/s along its
  // heading) and 1.57 m/s up: the path rises at 57°, and the walker keeps 60°'s 1.85 m/s along it.
  it('slows by the surface\'s slope and rises by the path\'s walking across the fall line', async () => {
    const f = await ramp(60, 8)
    const heading = rad(25.3)
    f.avatar.rotation = { x: 0, y: 0, z: Math.sin(heading / 2), s: Math.cos(heading / 2) }
    f.go()
    const up = f.climbing(f.trace(6000))
    expect(up.length).toBeGreaterThan(3)
    for (const s of up) {
      expect(s.vel.x).toBeCloseTo(0.9, 1)
      expect(s.vel.z).toBeCloseTo(1.57, 1)
    }
  })

  // In-world: walking, an 80° ramp was climbed to the top twice (and once, for #1007, 2 m before
  // sliding back off); 81°, 82° and 84° ramps were climbed 1 to 2 m and slid back off. Running, 82°,
  // 83° and 84° ramps were climbed to the top; 85° and 86° ones 1.3 to 1.9 m before sliding back.
  // Crouch-walking climbed 70° and not 75° or 80°. Sliding back off a steeper ramp isn't modelled:
  // the avatar walks on at the floor's height.
  it.each([[80, 'walk', true], [81, 'walk', false], [84, 'run', true], [85, 'run', false], [70, 'crouch', true], [75, 'crouch', false]] as const)(
    'climbs a %d° ramp (%s): %s, however long the frames', async (degrees, gait, climbs) => {
      for (const ms of [5, 22, 100]) {
        const f = await ramp(degrees)
        f.go(gait)
        let top = 0
        for (let t = 0; t < 9000; t += ms) {
          f.world.advanceTime(ms)
          top = Math.max(top, f.avatar.position.z)
        }
        expect(top).toBeCloseTo(FLOOR + (climbs ? 3 : 0) + STAND, 3)
      }
    })

  // In-world: up tapped while walking up a 70° ramp -> "PreJumping" while it went on climbing, then
  // "Jumping" at 0.45 m/s across and 10 m/s up, picking up speed across in the air.
  it('jumps off a ramp at the climb\'s pace', async () => {
    const f = await ramp(70)
    f.go()
    f.trace(2000)
    f.world.holdKeys(f.avatar, ['up'])
    f.world.advanceTime(22)
    f.world.releaseKeys(f.avatar, ['up'])
    const samples = f.trace(1000)
    const jump = samples.find(s => s.anim === 'Jumping')!
    expect(samples.filter(s => s.anim === 'PreJumping').every(s => s.vel.z > 0)).toBe(true)
    expect(jump.vel.x).toBeLessThan(1)
  })

  it('keeps its climbing pace up a ramp that rises slowly under it', async () => {
    const f = await ramp(20)
    f.go()
    f.trace(1400)
    const start = f.prim.params.position
    for (let i = 1; i <= 20; i++) {
      f.prim.params.position = { ...start, z: start.z + 0.002 * i }
      expect(f.trace(22)[0]!.vel.x).toBeCloseTo(2.89, 1)
    }
  })

  it('stays put getting ready to jump on a ramp that rises under it', async () => {
    const f = await ramp(20)
    f.avatar.position = v(FOOT + 2, 100, f.surface(FOOT + 2) + STAND)
    f.world.holdKeys(f.avatar, ['up'])
    const start = f.prim.params.position
    let last = f.avatar.position.z
    for (let i = 1; i <= 5; i++) {
      f.prim.params.position = { ...start, z: start.z + 0.02 * i }
      f.world.advanceTime(22)
      expect(f.avatar.position.x).toBe(FOOT + 2)
      // It rises behind the ramp, as a floor stepped up under it pushes it out (rising-floor.test.ts).
      expect(f.avatar.position.z).toBeGreaterThan(last)
      expect(f.avatar.position.z).toBeLessThan(f.surface(FOOT + 2) + 0.02 * i + STAND)
      last = f.avatar.position.z
    }
  })

  it('walks a walkAvatar to a goal just past the top of a ramp', async () => {
    for (const degrees of [44, 60]) {
      const f = await ramp(degrees)
      const goal = v(FOOT + 3 / Math.tan(rad(degrees)) + 0.3, 100, 0)
      const walk = f.world.walkAvatar(f.avatar, goal)
      f.world.advanceTime(9000)
      await walk
      // It lets go of forward between frames of the slow climb, so it can stop a little past.
      expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
    }
  })

  it('walks a walkAvatar up a ramp under a ceiling', async () => {
    const f = await ramp(44)
    await box(f.world, v(FOOT + 2, 100, 38.25), v(12, 12, 0.5))
    const goal = v(FOOT + 2, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(8000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('ends a walkAvatar when a script holds the avatar\'s forward key', async () => {
    const f = await fixture()
    const { linkset, scripts } = await loadLinkset({
      world: f.world, region: 'home', owner: OWNER, position: v(100, 101, 23),
      prims: [{ scripts: [{ name: 'taker', source: { source: `default {
        state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TAKE_CONTROLS); }
        run_time_permissions(integer p) { if (p & PERMISSION_TAKE_CONTROLS) llTakeControls(CONTROL_FWD, TRUE, FALSE); }
      }` } }] }],
    })
    linkset.attachToAvatar(OWNER, 2)
    scripts.taker!.start()
    linkset.advanceTime(100)
    let done = false
    const walk = f.world.walkAvatar(f.avatar, v(FOOT, 100, 0)).then(() => { done = true })
    f.world.advanceTime(5000)
    await walk
    expect(done).toBe(true)
    expect(f.avatar.position.x).toBe(FOOT - 4)
  })

  it('walks a walkAvatar above a ramp it isn\'t standing on', async () => {
    const f = await ramp(44)
    f.avatar.position = v(FOOT - 4, 100, 40)
    const goal = v(FOOT + 2, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(8000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
    expect(f.avatar.position.z).toBe(40)
  })

  it('walks a walkAvatar off a platform to a goal over a ramp below', async () => {
    const f = await ramp(60)
    await box(f.world, v(FOOT - 3, 100, FLOOR + 1), v(6, 3, 2))
    f.avatar.position = v(FOOT - 2, 100, FLOOR + 2 + STAND)
    const goal = v(FOOT + 0.3, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(6000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('walks a walkAvatar off a low platform onto a ramp to a goal up it', async () => {
    const f = await ramp(60)
    await box(f.world, v(FOOT - 3, 100, FLOOR + 0.1), v(6, 3, 0.2))
    f.avatar.position = v(FOOT - 2, 100, FLOOR + 0.2 + STAND)
    const goal = v(FOOT + 0.6, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(6000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('runs a walkAvatar to a goal just up a steep ramp', async () => {
    const f = await ramp(70)
    const goal = v(FOOT + 0.25, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal, { run: true })
    f.world.advanceTime(6000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('runs a walkAvatar to a goal up the steepest ramp it can run up', async () => {
    const f = await ramp(84)
    const goal = v(FOOT + 0.2, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal, { run: true })
    f.world.advanceTime(9000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('walks a walkAvatar up rising terrain', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: (x: number) => 22 + 0.2 * (x - 100) })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: v(100, 100, 22 + STAND) })
    const goal = v(106, 100, 0)
    const walk = world.walkAvatar(avatar, goal)
    world.advanceTime(6000)
    await walk
    expect(Math.abs(avatar.position.x - goal.x)).toBeLessThan(0.1)
  })

  it('walks a walkAvatar to a goal up a ramp', async () => {
    const f = await ramp(44)
    const goal = v(FOOT + 2, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(8000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
    expect(f.avatar.position.z).toBeCloseTo(f.surface(f.avatar.position.x) + STAND, 2)
  })
})

describe('stepping onto a box', () => {
  // In-world: walking and running into 3 × 3 m boxes 0.6, 0.7 and 0.75 m high -> the avatar went up
  // onto each one and on across it (0.2, 0.35 and 0.5 m too, for #1007); into 0.78 and 0.8 m boxes
  // it stopped against the side, reading "Standing" with forward held. Going up it rose at about
  // 1.3 to 3.3 m/s, moving across at under 1 m/s, reading "Walking" even when running, then walked
  // on at full speed.
  it.each([[0.2, 'walk'], [0.5, 'walk'], [0.75, 'walk'], [0.35, 'run'], [0.75, 'run']] as const)(
    'steps up onto a %f m box (%s)', async (height, gait) => {
      const f = await fixture()
      await box(f.world, v(FOOT + 1.5, 100, FLOOR + height / 2), v(3, 3, height))
      f.go(gait)
      const samples = f.trace(2000)
      const on = samples.filter(s => s.pos.x > FOOT + 0.3 && s.pos.x < FOOT + 2.7)
      expect(on.length).toBeGreaterThan(3)
      for (const s of on) expect(s.pos.z).toBeCloseTo(FLOOR + height + STAND, 5)
      const rising = samples.filter(s => s.vel.z > 0)
      expect(rising.length).toBeGreaterThan(height > 0.2 ? 3 : 0)
      for (const s of rising) {
        expect(s.vel.z).toBeLessThan(3.3)
        expect(s.vel.x).toBeLessThan(1)
        expect(s.anim).toBe('Walking')
      }
    })

  // In-world: a floor stepped up faster than about 1 m/s left the avatar behind, and it fell through
  // once the floor's top passed its centre (rising-floor.test.ts).
  it('drops a walker through a floor rising 0.15 m a frame under it', async () => {
    const f = await fixture()
    const lift = await box(f.world, v(FOOT - 4, 100, FLOOR - 0.25), v(6, 6, 0.5))
    f.go()
    let last = f.avatar.position.z
    for (let i = 1; i <= 10; i++) {
      lift.params.position = v(FOOT - 4, 100, FLOOR - 0.25 + 0.15 * i)
      f.world.advanceTime(22)
      expect(f.avatar.position.z - last).toBeLessThan(0.022 + 1e-9)
      last = f.avatar.position.z
    }
    expect(f.avatar.position.z).toBeLessThan(FLOOR + 1.5)
    f.world.advanceTime(1000)
    expect(f.avatar.position.z).toBeCloseTo(FLOOR + STAND, 3)
  })

  // In-world: crouch-walking into 0.3, 0.6 and 0.75 m boxes -> it went up onto each; into a 0.78 m
  // box it stopped against the side.
  it.each([0.6, 0.75])('crouch-walks up onto a %f m box', async height => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + height / 2), v(3, 3, height))
    f.go('crouch')
    const samples = f.trace(3500)
    expect(samples.filter(s => s.pos.x > FOOT + 0.3 && s.pos.x < FOOT + 2.7).every(s => Math.abs(s.pos.z - (FLOOR + height + STAND)) < 1e-4)).toBe(true)
    expect(highest(samples)).toBeCloseTo(FLOOR + height + STAND, 4)
  })

  // In-world: forward let go while rising onto a 0.75 m box -> once it stood on the box's edge 0.61 m
  // up; once it slid back down to the floor; with the rise done, it coasted onto the box. rezless
  // drops back to the floor.
  it('falls back to the floor when forward comes up partway up a step', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + 0.375), v(3, 3, 0.75))
    f.go()
    const samples = f.trace(1500)
    const rising = samples.findIndex(s => s.vel.z > 0)
    expect(rising).toBeGreaterThan(0)
    f.world.releaseKeys(f.avatar)
    const after = f.trace(3000)
    expect(after.at(-1)!.pos.z).toBeCloseTo(FLOOR + STAND, 5)
    expect(after.at(-1)!.anim).toBe('Standing')
  })

  it('walks a walkAvatar onto a box to a goal past its edge', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + 0.375), v(3, 3, 0.75))
    const goal = v(FOOT + 0.5, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(6000)
    await walk
    // Letting go partway up would drop it back, so it holds forward until it is up and then coasts.
    expect(f.avatar.position.z).toBeCloseTo(FLOOR + 0.75 + STAND, 5)
    expect(f.avatar.position.x).toBeGreaterThan(goal.x)
    expect(f.avatar.position.x - goal.x).toBeLessThan(3.2 * 0.42 / 4)
  })

  // In-world: forward let go 0.2 to 0.5 m short of a 0.4 m wide box 0.08 or 0.15 m high -> each of
  // four coasts stopped against its side and stood there; with forward still held at the box it
  // stepped up and went on across at full speed.
  it('stops a walkAvatar at the foot of a low narrow box when a coast up it would go further past the goal', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 0.2, 100, FLOOR + 0.04), v(0.4, 3, 0.08))
    const goal = v(FOOT + 0.3, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(6000)
    await walk
    expect(f.avatar.position.z).toBeCloseTo(FLOOR + STAND, 5)
    expect(f.avatar.position.x).toBeLessThanOrEqual(FOOT)
    expect(goal.x - f.avatar.position.x).toBeLessThan(3.2 * 0.42 / 4)
  })

  it('walks a walkAvatar through a box too high to step onto, to a goal past its edge', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + 0.3775), v(3, 3, 0.755))
    const goal = v(FOOT + 0.3, 100, 0)
    const walk = f.world.walkAvatar(f.avatar, goal)
    f.world.advanceTime(6000)
    await walk
    expect(Math.abs(f.avatar.position.x - goal.x)).toBeLessThan(0.1)
    expect(f.avatar.position.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  it('doesn\'t carry a step partway up across a teleport', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + 0.375), v(3, 3, 0.75))
    await box(f.world, v(FOOT + 1.5, 110, FLOOR + 0.475), v(3, 3, 0.95))
    f.go()
    for (let t = 0; t < 1500 && f.avatar.position.z < FLOOR + STAND + 0.2; t += 22) f.world.advanceTime(22)
    expect(f.avatar.position.z).toBeLessThan(FLOOR + STAND + 0.75)
    f.world.relocateAvatar(f.avatar, 'home', v(FOOT - 0.03, 110, FLOOR + STAND))
    for (const s of f.trace(2000)) expect(s.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })

  it('rises in place onto a box from along a steep ramp', async () => {
    const f = await ramp(80)
    const surface = f.surface(FOOT + 0.1)
    await box(f.world, v(FOOT, 100.75, (FLOOR + surface + 0.35) / 2), v(1, 1.5, surface + 0.35 - FLOOR))
    f.avatar.position = v(FOOT + 0.1, 99, surface + STAND)
    f.world.holdKeys(f.avatar, ['left'])
    const samples = f.trace(1500)
    expect(highest(samples)).toBeCloseTo(surface + 0.35 + STAND, 4)
    for (const s of samples) expect(s.vel.z).toBeLessThan(3.3)
  })

  it('keeps stepping up when another key comes down partway up', async () => {
    const f = await fixture()
    await box(f.world, v(FOOT + 0.2, 100, FLOOR + 0.375), v(0.4, 3, 0.75))
    f.go()
    for (let t = 0; t < 1500 && f.avatar.position.z < FLOOR + STAND + 0.1; t += 22) f.world.advanceTime(22)
    expect(f.avatar.position.z).toBeLessThan(FLOOR + STAND + 0.75)
    f.world.holdKeys(f.avatar, ['turnLeft'])
    f.world.releaseKeys(f.avatar, ['turnLeft'])
    expect(highest(f.trace(500))).toBeCloseTo(FLOOR + 0.75 + STAND, 5)
  })

  it('lands on a floor after a jump from partway up a step', async () => {
    for (let wait = 0; wait <= 330; wait += 22) {
      const f = await fixture()
      await box(f.world, v(FOOT + 1.5, 100, FLOOR + 0.375), v(3, 3, 0.75))
      f.avatar.position = v(FOOT - 1.5, 100, FLOOR + STAND)
      f.go()
      f.world.advanceTime(wait)
      f.world.holdKeys(f.avatar, ['up'])
      f.world.advanceTime(22)
      f.world.releaseKeys(f.avatar, ['up'])
      for (let t = 0; t < 1500 && f.trace(22)[0]!.anim !== 'Jumping'; t += 22);
      f.world.releaseKeys(f.avatar, ['forward'])
      const z = f.trace(4000).at(-1)!.pos.z
      expect([FLOOR + STAND, FLOOR + 0.75 + STAND].some(floor => Math.abs(z - floor) < 1e-4)).toBe(true)
    }
  })

  // Being stopped by the side isn't modelled: the avatar walks on through the box.
  it.each([[0.78, 'walk'], [0.8, 'run']] as const)('does not step onto a %f m box (%s)', async (height, gait) => {
    const f = await fixture()
    await box(f.world, v(FOOT + 1.5, 100, FLOOR + height / 2), v(3, 3, height))
    f.go(gait)
    const samples = f.trace(2000)
    for (const s of samples) expect(s.pos.z).toBeCloseTo(FLOOR + STAND, 5)
  })
})
