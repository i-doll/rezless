import { describe, expect, it } from 'vitest'
import { AGENT_FLYING, AGENT_IN_AIR, AGENT_SITTING, loadLinkset, World } from '../src/index.js'
import type { Vector, WorldAvatar } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlMoveToTarget
// https://wiki.secondlife.com/wiki/LlStopMoveToTarget
// In-world: i doll, a normal avatar account, stood on a 10 m box 0.5 m thick in SLua Tideland on
// the Aditi beta grid (2026-12-23), with a 30 m box 3 m lower under it. A worn object called
// llMoveToTarget(llGetPos() + offset, 0.2) and a worn script sampled llGetPos, llGetAnimation
// and llGetAgentInfo every 0.05 s, and in the later runs llGetRot. Times are from the call that
// set the target. Heights are how far the avatar rose; it hung about 0.044 m short of its target.
// - Lifted 1, 2, 3 or 8 m it read "Walking" and "Striding" in turn on the way up, then "Falling
//   Down" with AGENT_IN_AIR for as long as it was held. Lifted 0.56 or 0.71 m it read "Walking"
//   and "Striding" in turn the whole time, with AGENT_IN_AIR on and off; rezless reads "Falling
//   Down" there too. Let go, it fell back to the box in every case.
// - Let go by llStopMoveToTarget, a reset of the script that set the target, that script set not
//   running, or a detach of its object, it fell from where it hung and read "Landing" (up to 3 m,
//   and 5.7 m after the early release below) or "Soft Landing" (8 m), then "Standing" on the box.
//   From less than about 0.6 m it didn't always read "Landing".
//   Set running again after it had landed, the script's target lifted it again. Set running again
//   0.20 s or 0.6 s into the fall, it caught the avatar at once, 0.17 m or 1.6 m below where it hung,
//   and took it back up there, reading "Falling Down" throughout; the worn objects heard nothing as
//   it caught the avatar, and moving_end once it hung still again.
// - Let go by llStopMoveToTarget 0.29 s into a 5 m lift, it rose on another 2.2 m before it fell.
//   The worn objects heard moving_start as the lift began and moving_end only once it landed. A
//   new target with a tau of 0.01 s, which cancels the target, let go the same way: 0.22 s into a
//   5 m lift it rose on another 3.7 m, and the worn objects heard moving_end only once it landed;
//   held 3 m up, it fell and read "Landing".
// - Lifted 0.07 m (a 0.1 m target) it kept reading "Standing" with no flags, and was back on the
//   box once let go; the worn objects heard moving_start 0.07 s after the stop and moving_end
//   0.11 s later. Lifted 0.16 m (three runs) or 0.26 m (two runs) it read "Standing" with no
//   flags, the 0.26 m runs now and then "Walking", and stayed there standing once let go. Lifted
//   on from 0.16 m to 0.41 m it did the same, and lifted on from there to 1.12 m it read "Falling
//   Down" and fell all the way to the box once let go. Lifted 0.46 m it stood and stayed in two of
//   five runs, and in the other three it read "Walking" and "Striding" and fell.
// - Held 3 m up, then given a new target about 0.31 m or 0.06 m above the box, it came down to
//   hang 0.26 m or 0.01 m above it and still read "Falling Down" with AGENT_IN_AIR, and once let go
//   it dropped and read "Landing".
// - While it hung 3 m up, forward, back or a sideways key moved it no more than 0.02 m, down held
//   for 1 s did nothing, a turning key turned it with no change of state, and up for 0.6 s started
//   a flight, which stayed up once the target let go. Up tapped for 0.1 s or 0.3 s didn't fly it,
//   and it fell once let go. Forward held while it fell carried it forward, and a turning key
//   turned it as it fell.
// - Sat on the ground while it hung 3 m up, it read "Sitting on Ground" with AGENT_SITTING where
//   it was. Stood up again, it was held as before, reading "Walking" and "Striding" in turn with
//   AGENT_IN_AIR on and off, where rezless reads "Falling Down", and fell once let go.
// - Pulled 3 m along the box it stayed on it, reading "Standing" now and then "Walking" while
//   the target held it there, and "Standing" once let go.
// - Pulled 8 m sideways off the edge, it hung at the box's height reading "Walking" and
//   "Striding" in turn, and let go it fell 3 m to the lower box. Pulled off the edge and 1 m up,
//   it read "Falling Down".
// - With two worn objects pulling to the same target, stopping one left the other holding the
//   avatar up, both once it hung there and on the way up; stopping the other let it fall.
// - Flying, it read "Hovering" with AGENT_FLYING all the way up, rising 2.82 m for a 3 m target,
//   and stayed up once let go. Set not flying while it hung there, it read "Falling Down" with
//   AGENT_IN_AIR and stayed held, rising another 0.14 m, and fell to the box once let go.
// - The worn objects heard moving_start as the lift began, moving_end once it hung still,
//   moving_start as it fell and moving_end as it landed. The lift's moving_end came when the
//   avatar was about 2 mm from where it hung, by the 0.2 s tau: 0.56 s after moving_start for a
//   0.07 m lift, 1.24 s for 0.96 m, 1.42 s for 2.96 m and 1.62 s for 7.96 m. Pulled 3 m along the
//   box it heard no moving_end before the release at 3 s. After landing they heard more pairs for
//   about 3 s, which rezless doesn't model.
// Also not modelled: stopping one of two targets once the avatar hung still gave the worn objects
// a moving_start and a moving_end 0.6 s apart with the avatar still held, and a movement key
// pressed and let go while it hung gave a pair; rezless sends none.

const KEY = '00000000-0000-4000-8000-000000001038'
const GROUND = 22
const STAND = 0.975
const ON_GROUND = GROUND + STAND
const v = (x: number, y: number, z: number) => ({ x, y, z })
const STOP = 'llStopMoveToTarget();'
const BAD_TAU = 'llMoveToTarget(llGetPos(), 0.01);'

const mover = (offset: Vector, hold: number, release: string) => ({ source: `list seen;
  default {
    state_entry() {
      if (llGetObjectDesc() != "set") {
        llSetObjectDesc("set");
        llMoveToTarget(llGetPos() + <${offset.x}, ${offset.y}, ${offset.z}>, 0.2);
      }
      if (${hold} > 0) llSetTimerEvent(${hold});
    }
    timer() { llSetTimerEvent(0); ${release} }
    moving_start() { seen += ["ms"]; }
    moving_end() { seen += ["me"]; }
  }` })

/** A script in the worn object that only listens, as the in-world logger did. */
const EARS = { source: 'list seen; default { moving_start() { seen += ["ms"]; } moving_end() { seen += ["me"]; } }' }

interface Options { readonly at?: Vector, readonly info?: number, readonly placedAvatarsFall?: boolean }

function scene(opts: Options = {}) {
  const world = new World({ placedAvatarsFall: opts.placedAvatarsFall ?? false })
  world.addRegion('home', { x: 0, y: 0 }, { ground: GROUND })
  const avatar = world.addAvatar({ region: 'home', key: KEY, username: 'lifted', position: opts.at ?? v(100, 100, ON_GROUND), info: opts.info ?? 0 })
  return { world, avatar }
}

/** Wear an object whose script pulls the wearer by `offset` and lets go with `release` after `hold` seconds, or never. */
async function wear(world: World, offset: Vector, hold = 0, release = STOP) {
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: KEY, position: v(100, 102, ON_GROUND),
    prims: [{ name: 'worn', scripts: [{ name: 'mover', source: mover(offset, hold, release) }, { name: 'ears', source: EARS }] }],
  })
  linkset.attachToAvatar(KEY, 1)
  scripts.mover!.start()
  scripts.ears!.start()
  return { linkset, script: scripts.mover!, ears: scripts.ears! }
}

async function lifted(offset: Vector, hold = 0, opts: Options = {}, release = STOP) {
  const s = scene(opts)
  return { ...s, ...await wear(s.world, offset, hold, release) }
}

/** A 10 m box 0.5 m thick with its top at `top`, centred at `x`. */
async function box(world: World, top: number, x = 100, params = '') {
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: KEY, position: v(x, 100, top - 0.25),
    prims: [{ scripts: [{ name: 'set', source: { source: `default { state_entry() { ${params} } }` } }] }],
  })
  linkset.prims[0]!.params.size = v(10, 10, 0.5)
  scripts.set!.start()
  return linkset
}

type Worn = Awaited<ReturnType<typeof wear>>['linkset']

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

describe('a wearer a worn move target lifts off its floor', () => {
  it('ends the reporter\'s example back at 22.975, "Falling Down" while held, then "Soft Landing"', async () => {
    const { world, avatar } = await lifted(v(0, 0, 8), 3)
    world.advanceTime(2000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 8, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    expect(states(world, avatar, 5000)).toEqual(['Falling Down', 'Soft Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(avatar.info).toBe(0)
  })

  it.each([['a stop', STOP], ['a target with too short a tau', BAD_TAU]])('lands from 3 m with "Landing" after %s', async (_how, release) => {
    const { world, avatar } = await lifted(v(0, 0, 3), 2, {}, release)
    world.advanceTime(1000)
    expect(states(world, avatar, 4000)).toEqual(['Falling Down', 'Landing', 'Standing'])
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it.each([
    ['a reset of its script', (f: Awaited<ReturnType<typeof lifted>>) => { f.script.reset() }],
    ['its script set not running', (f: Awaited<ReturnType<typeof lifted>>) => { f.script.running = false }],
    ['a detach of its object', (f: Awaited<ReturnType<typeof lifted>>) => { f.linkset.detachFromAvatar() }],
  ] as const)('lets it fall on %s', async (_how, release) => {
    const f = await lifted(v(0, 0, 3))
    f.world.advanceTime(2000)
    expect(state(f.world, f.avatar)).toBe('Falling Down')
    release(f)
    expect(states(f.world, f.avatar, 4000)).toEqual(['Falling Down', 'Landing', 'Standing'])
    expect(f.avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(f.avatar.info).toBe(0)
  })

  it('lifts it again when its script runs again', async () => {
    const f = await lifted(v(0, 0, 3))
    f.world.advanceTime(2000)
    f.script.running = false
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    f.script.running = true
    f.world.advanceTime(2000)
    expect(f.avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(f.world, f.avatar)).toBe('Falling Down')
  })

  it.each([['a stop', STOP], ['a target with too short a tau', BAD_TAU]])('keeps rising for a moment when %s lets go on the way up', async (_how, release) => {
    const { world, avatar, script } = await lifted(v(0, 0, 5), 0.25, {}, release)
    world.advanceTime(250)
    const from = avatar.position.z
    let top = from
    for (let t = 0; t < 1500; t += 22) {
      world.advanceTime(22)
      top = Math.max(top, avatar.position.z)
    }
    expect(top - from).toBeGreaterThan(1)
    expect(top - from).toBeLessThan(4)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
    expect(script.global('seen')).toEqual(['ms', 'me'])
  })

  it('keeps a wearer lifted 0.1 m standing and puts it back on its floor once let go', async () => {
    const { world, avatar } = await lifted(v(0, 0, 0.1), 2)
    world.advanceTime(1500)
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
    world.advanceTime(1000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('tells worn objects a wearer lifted 0.1 m set off and came to rest again once let go', async () => {
    const { world, ears } = await lifted(v(0, 0, 0.1), 2)
    world.advanceTime(4000)
    expect(ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('keeps a wearer lifted 0.3 m standing there, before and after it is let go', async () => {
    const { world, avatar } = await lifted(v(0, 0, 0.3), 2)
    world.advanceTime(1500)
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 0.3, 2)
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
  })

  it('drops a wearer lifted 0.75 m once let go', async () => {
    const { world, avatar } = await lifted(v(0, 0, 0.75), 2)
    world.advanceTime(1500)
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    world.advanceTime(2500)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it.each([0.3, 0.05])('keeps a wearer held up while a new target brings it down to %s m, and drops it once let go', async (height) => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 3), 2)
    world.advanceTime(1500)
    await wear(world, v(0, 0, height - 3), 4)
    world.advanceTime(2500)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + height, 2)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('lifts a wearer in steps from 0.3 m on and drops it as from one lift', async () => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 0.3), 1)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 0.3, 2)
    await wear(world, v(0, 0, 3), 1)
    world.advanceTime(1000)
    expect(state(world, avatar)).toBe('Falling Down')
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it('turns it but doesn\'t walk it while it hangs, and carries it forward as it falls', async () => {
    const { world, avatar } = await lifted(v(0, 0, 8), 3)
    world.advanceTime(1500)
    const facing = { ...avatar.rotation }
    world.holdKeys(avatar, ['forward', 'turnLeft'])
    world.advanceTime(1000)
    expect(avatar.position).toEqual(expect.objectContaining({ x: 100, y: 100 }))
    expect(avatar.rotation).not.toEqual(facing)
    expect(state(world, avatar)).toBe('Falling Down')
    world.releaseKeys(avatar, ['turnLeft'])
    world.advanceTime(1000)
    expect(avatar.position.x).not.toBe(100)
    world.releaseKeys(avatar)
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it('flies a wearer that holds up while it hangs, and keeps it up once let go', async () => {
    const { world, avatar } = await lifted(v(0, 0, 3), 3)
    world.advanceTime(2000)
    world.holdKeys(avatar, ['up'])
    world.advanceTime(600)
    world.releaseKeys(avatar)
    expect(avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeGreaterThan(ON_GROUND + 2.5)
    expect(state(world, avatar)).toBe('Hovering')
  })

  it.each([100, 300])('doesn\'t fly a wearer that taps up for %i ms while it hangs', async (ms) => {
    const { world, avatar } = await lifted(v(0, 0, 3), 4)
    world.advanceTime(2000)
    world.holdKeys(avatar, ['up'])
    world.advanceTime(ms)
    world.releaseKeys(avatar)
    world.advanceTime(1000)
    expect(avatar.info & AGENT_FLYING).toBe(0)
    expect(state(world, avatar)).toBe('Falling Down')
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it('doesn\'t move a wearer that holds down while it hangs', async () => {
    const { world, avatar } = await lifted(v(0, 0, 3), 4)
    world.advanceTime(2000)
    const at = { ...avatar.position }
    world.holdKeys(avatar, ['down'])
    world.advanceTime(1000)
    world.releaseKeys(avatar)
    expect(avatar.position).toEqual({ x: at.x, y: at.y, z: expect.closeTo(at.z, 3) })
    expect(state(world, avatar)).toBe('Falling Down')
  })

  it('flies a wearer set flying while it hangs, from where it hangs', async () => {
    const { world, avatar } = await lifted(v(0, 0, 3), 3)
    world.advanceTime(2000)
    world.setFlying(avatar, true)
    world.advanceTime(500)
    expect(state(world, avatar)).toBe('Hovering')
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(world, avatar)).toBe('Hovering')
  })

  it('still holds a wearer up after it sits and stands while the target holds it', async () => {
    const { world, avatar } = await lifted(v(0, 0, 3))
    world.advanceTime(2000)
    world.sitAvatarOnGround(avatar)
    world.advanceTime(500)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(avatar.info & AGENT_SITTING).toBe(AGENT_SITTING)
    world.standAvatar(avatar)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
  })

  it('lets it fall when the object holding it is removed', async () => {
    const f = await lifted(v(0, 0, 3))
    f.world.advanceTime(2000)
    f.linkset.remove()
    f.world.advanceTime(3000)
    expect(f.avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(f.world, f.avatar)).toBe('Standing')
  })

  it('keeps the other worn target acting when a worn object with none detaches', async () => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 0))
    const { linkset } = await loadLinkset({ world, region: 'home', owner: KEY, position: v(100, 102, ON_GROUND), prims: [{ name: 'plain' }] })
    linkset.attachToAvatar(KEY, 5)
    world.advanceTime(2000)
    linkset.detachFromAvatar()
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(1500)
    world.releaseKeys(avatar)
    world.advanceTime(5000)
    expect(avatar.position.x).toBeCloseTo(100, 2)
  })

  it('leaves a wearer pulled along its floor standing on it, as before', async () => {
    const { world, avatar } = await lifted(v(3, 0, 0), 3)
    world.advanceTime(6000)
    expect(avatar.position).toEqual({ x: 103, y: 100, z: expect.closeTo(ON_GROUND, 6) })
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
  })

  it('drops a wearer pulled sideways off the edge of a box once let go', async () => {
    const { world, avatar } = scene({ at: v(100, 100, 25 + STAND) })
    await box(world, 25)
    await wear(world, v(8, 0, 0), 3)
    world.advanceTime(2500)
    expect(avatar.position).toEqual(expect.objectContaining({ x: expect.closeTo(108, 3), z: expect.closeTo(25 + STAND, 6) }))
    expect(state(world, avatar)).toBe('Falling Down')
    world.advanceTime(3500)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('lands on a solid box below and falls through phantom and volume detect ones', async () => {
    const landsOn = async (params: string) => {
      const { world, avatar } = scene({ at: v(100, 100, 30 + STAND) })
      await box(world, 30)
      await box(world, 26, 110, params)
      await wear(world, v(10, 0, 0), 3)
      world.advanceTime(6000)
      return avatar.position.z
    }
    expect(await landsOn('')).toBeCloseTo(26 + STAND, 6)
    expect(await landsOn('llSetStatus(STATUS_PHANTOM, TRUE);')).toBeCloseTo(ON_GROUND, 6)
    expect(await landsOn('llVolumeDetect(TRUE);')).toBeCloseTo(ON_GROUND, 6)
  })

  it('tells worn objects of the lift, the stop in the air, the fall and the landing', async () => {
    const { world, script } = await lifted(v(0, 0, 3), 3)
    world.advanceTime(8000)
    expect(script.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('ends in the same place however the clock is stepped', async () => {
    const track = async (step: number) => {
      const { world, avatar } = await lifted(v(0, 0, 5), 1)
      const seen: unknown[] = []
      for (let t = 0; t < 6000; t += step) {
        world.advanceTime(step)
        if ((t + step) % 1000 === 0) seen.push([Math.round(avatar.position.z * 1e4) / 1e4, avatar.info])
      }
      return { seen, at: avatar.position, state: state(world, avatar) }
    }
    const long = await track(1000)
    expect(long.at.z).toBeCloseTo(ON_GROUND, 6)
    expect(await track(10)).toEqual(long)
  })
})

describe('two worn move targets holding a wearer up', () => {
  it('keep it up while either still holds it', async () => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 3), 2.5)
    await wear(world, v(0, 0, 3), 5)
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it('carry it on up when one stops on the way', async () => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 3), 0.3)
    await wear(world, v(0, 0, 3), 4)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    world.advanceTime(4000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  const going = [
    ['detached', (linkset: Worn) => { linkset.detachFromAvatar() }],
    ['removed', (linkset: Worn) => { linkset.remove() }],
    ['left without its script', (linkset: Worn) => { linkset.prims[0]!.removeInventory('mover') }],
  ] as const
  const wearers = [['standing', {}], ['flying', { info: AGENT_FLYING }], ['in the air', { at: v(100, 100, 40) }]] as const
  it.each(going.flatMap(([how, go]) => wearers.map(([where, opts]) => [how, where, go, opts] as const)))(
    'leave the other target pulling once the wearer rests and one object is %s, %s', async (_how, _where, go, opts) => {
      const { world, avatar } = scene(opts)
      const first = await wear(world, v(3, 0, 0))
      const other = await wear(world, v(5, 0, 0))
      world.advanceTime(2500)
      expect(avatar.position.x).toBeCloseTo(104, 3)
      go(first.linkset)
      world.advanceTime(5000)
      expect(avatar.position.x).toBeCloseTo(105, 3)
      expect(other.ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
    })
})

describe('a wearer a worn move target can\'t drop', () => {
  it('keeps a flying wearer up, reading "Hovering"', async () => {
    const { world, avatar } = scene()
    world.setFlying(avatar, true)
    world.advanceTime(3000)
    const from = avatar.position.z
    await wear(world, v(0, 0, 3), 2)
    world.advanceTime(1500)
    expect(state(world, avatar)).toBe('Hovering')
    world.advanceTime(3000)
    // Second Life hung 2.82 m up, short of the target.
    expect(avatar.position.z).toBeGreaterThan(from + 2.5)
    expect(state(world, avatar)).toBe('Hovering')
    expect(avatar.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(AGENT_FLYING | AGENT_IN_AIR)
  })

  it('holds a wearer that stops flying under the target where it hangs, and drops it once let go', async () => {
    const { world, avatar } = scene()
    world.setFlying(avatar, true)
    world.advanceTime(3000)
    const from = avatar.position.z
    await wear(world, v(0, 0, 3), 6)
    world.advanceTime(2000)
    world.setFlying(avatar, false)
    let low = avatar.position.z
    for (let t = 0; t < 2000; t += 22) {
      world.advanceTime(22)
      low = Math.min(low, avatar.position.z)
    }
    expect(low).toBeGreaterThan(from + 2.5)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    const held = avatar.position.z
    let top = held
    for (let t = 0; t < 5000; t += 22) {
      world.advanceTime(22)
      top = Math.max(top, avatar.position.z)
    }
    expect(top).toBeLessThan(held + 0.5)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('leaves a wearer moved into the air after a low lift where the next target lets go of it', async () => {
    const { world, avatar } = scene()
    await wear(world, v(0, 0, 0.3), 1)
    world.advanceTime(4000)
    avatar.position = v(120, 120, 40)
    world.advanceTime(1000)
    await wear(world, v(0, 0, 3), 2)
    world.advanceTime(6000)
    expect(avatar.position.z).toBeCloseTo(43, 3)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('leaves a ground-sitting wearer where it sits', async () => {
    const { world, avatar } = scene()
    world.sitAvatarOnGround(avatar)
    world.advanceTime(1000)
    const before = { ...avatar.position }
    await wear(world, v(0, 0, 3), 2)
    world.advanceTime(5000)
    expect(avatar.position).toEqual(before)
    expect(avatar.info & AGENT_SITTING).toBe(AGENT_SITTING)
  })

  it('leaves a wearer a test placed in the air where the target let go of it', async () => {
    const { world, avatar } = await lifted(v(0, 0, 3), 2, { at: v(100, 100, 40) })
    world.advanceTime(6000)
    expect(avatar.position.z).toBeCloseTo(43, 3)
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info).toBe(0)
  })

  it.each([6000, 10])('keeps a wearer placed 0.3 m up standing where a target set at once holds it in a world with placedAvatarsFall, stepping %i ms', async step => {
    const { world, avatar, ears } = await lifted(v(0, 0, 0), 3, { at: v(100, 100, 23.275), placedAvatarsFall: true })
    const seen = new Set<string>()
    for (let t = 0; t < 6000; t += step) {
      world.advanceTime(step)
      seen.add(state(world, avatar))
    }
    expect([...seen]).toEqual(['Standing'])
    expect(avatar.position.z).toBeCloseTo(23.275, 3)
    expect(ears.global('seen')).toEqual([])
  })

  it('tells worn objects of one lift and one fall from 1 m in a world with placedAvatarsFall', async () => {
    const { world, ears } = await lifted(v(0, 0, 1), 3, { placedAvatarsFall: true })
    world.advanceTime(8000)
    expect(ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('drops a wearer placed in the air once let go in a world with placedAvatarsFall', async () => {
    const { world, avatar } = await lifted(v(0, 0, 0), 2, { at: v(100, 100, 30), placedAvatarsFall: true })
    world.advanceTime(1000)
    expect(avatar.position.z).toBeCloseTo(30, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    world.advanceTime(5000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })
})

describe('a worn move target holding a wearer, however the clock steps and whatever else moves it', () => {
  /** Run `ms` in steps of `step`, frame by frame or at once. */
  const run = (world: World, ms: number, step: number) => { for (let t = 0; t < ms; t += step) world.advanceTime(Math.min(step, ms - t)) }

  it('tells worn objects the lift ended once the wearer hangs still, before the reporter\'s stop', async () => {
    const { world, script } = await lifted(v(0, 0, 8), 3)
    world.advanceTime(2000)
    expect(script.global('seen')).toEqual(['ms', 'me'])
    world.advanceTime(5000)
    expect(script.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it.each([6000, 10])('lands on a lower box past a gap the same way when the clock steps %i ms at a time', async (step) => {
    const { world, avatar } = scene({ at: v(100, 100, 25 + STAND) })
    await box(world, 25)
    await box(world, 24.7, 120)
    await wear(world, v(20, 0, 0), 4)
    run(world, 6000, step)
    run(world, 4000, 22)
    expect(avatar.position.z).toBeCloseTo(24.7 + STAND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it.each([6000, 10])('drops a placed wearer pulled across a box and off it the same way when the clock steps %i ms at a time', async (step) => {
    const { world, avatar } = scene({ at: v(90, 100, 25 + STAND) })
    await box(world, 25, 100)
    await wear(world, v(20, 0, 0), 5)
    run(world, 6000, step)
    run(world, 4000, 22)
    expect(avatar.position.x).toBeCloseTo(110, 3)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
  })

  it('tells worn objects a wearer carried off an edge hangs still at the same time however the clock steps', async () => {
    const track = async (step: number) => {
      const { world } = scene({ at: v(100, 100, 25 + STAND) })
      await box(world, 25)
      const { ears } = await wear(world, v(20, 0, 0))
      const heard: unknown[] = []
      for (let t = 0; t < 6000; t += step) {
        world.advanceTime(step)
        heard.push((ears.global('seen') as string[]).length)
      }
      return heard.filter((_, i) => ((i + 1) * step) % 6000 === 0 || ((i + 1) * step) % 1000 === 0)
    }
    expect(await track(10)).toEqual(await track(1000))
  })

  it.each([22, 130])('ends a pull along the floor over ground at %i m at the same time however the clock steps', async (ground) => {
    const track = async (step: number) => {
      const world = new World({ placedAvatarsFall: false })
      world.addRegion('home', { x: 0, y: 0 }, { ground })
      world.addAvatar({ region: 'home', key: KEY, username: 'lifted', position: v(100, 100, ground + STAND), info: 0 })
      const { ears } = await wear(world, v(3, 0, 0))
      const heard: number[] = []
      for (let t = 0; t < 4000; t += step) {
        world.advanceTime(step)
        if ((t + step) % 100 === 0) heard.push((ears.global('seen') as string[]).length)
      }
      return heard
    }
    expect(await track(10)).toEqual(await track(100))
  })

  it('tells worn objects of one fall and one rest when a target acts again just above the floor', async () => {
    const { world, avatar, script, ears } = await lifted(v(0, 0, 3))
    world.advanceTime(2000)
    script.running = false
    while (avatar.position.z > ON_GROUND + 0.05) world.advanceTime(22)
    script.running = true
    world.advanceTime(4000)
    expect(ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('drops a wearer let go before the first frame of its lift', async () => {
    const { world, avatar, script } = await lifted(v(0, 0, 8))
    world.advanceTime(20)
    script.running = false
    // Second Life lifted avatars 8 m up at up to 34-40 m/s at first, and one let go then flies on high.
    world.advanceTime(15000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it('tells worn objects a walking wearer it lifts came to rest only once it hangs still', async () => {
    const { world, avatar } = scene()
    world.holdKeys(avatar, ['forward'])
    world.advanceTime(1000)
    const { ears } = await wear(world, v(0, 0, 3))
    world.advanceTime(3000)
    world.releaseKeys(avatar)
    world.advanceTime(1000)
    const seen = ears.global('seen') as string[]
    expect(seen.filter(e => e === 'me')).toEqual(['me'])
    expect(seen.at(-1)).toBe('me')
  })

  it('stands a wearer caught low as it falls, then lifts it back up', async () => {
    const { world, avatar, script, ears } = await lifted(v(0, 0, 3))
    world.advanceTime(2000)
    script.running = false
    while (avatar.position.z > ON_GROUND + 0.45) world.advanceTime(1)
    const caught = avatar.position.z
    expect(caught).toBeGreaterThan(ON_GROUND + 0.1)
    script.running = true
    expect(state(world, avatar)).toBe('Standing')
    expect(avatar.info & AGENT_IN_AIR).toBe(0)
    expect(avatar.position.z).toBe(caught)
    world.advanceTime(3000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('catches a falling wearer again when its script runs again', async () => {
    const { world, avatar, script, ears } = await lifted(v(0, 0, 3))
    world.advanceTime(2000)
    script.running = false
    world.advanceTime(200)
    script.running = true
    let low = avatar.position.z
    for (let t = 0; t < 3000; t += 22) {
      world.advanceTime(22)
      low = Math.min(low, avatar.position.z)
    }
    expect(low).toBeGreaterThan(ON_GROUND + 2)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND + 3, 3)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(ears.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it('drops a wearer that flew from the hold, lost its target and landed', async () => {
    const { world, avatar, linkset } = await lifted(v(0, 0, 3))
    world.advanceTime(2000)
    world.attemptAvatarMovement(avatar, 'fly')
    world.advanceTime(500)
    linkset.detachFromAvatar()
    world.attemptAvatarMovement(avatar, 'land')
    world.advanceTime(10000)
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })

  it.each([
    ['a teleport into another region', (world: World, avatar: WorldAvatar) => { world.teleportAvatar(avatar, v(356, 100, ON_GROUND)) }],
    ['a sit and a stand', (world: World, avatar: WorldAvatar) => { world.sitAvatarOnGround(avatar); world.advanceTime(500); world.standAvatar(avatar) }],
    ['a stand from an object', async (world: World, avatar: WorldAvatar) => {
      const seat = await box(world, 24, 104)
      world.sitAvatar(avatar, seat.prims[0]!)
      world.advanceTime(500)
      world.standAvatar(avatar)
    }],
  ] as const)('reads "Falling Down" in the air when let go 100 ms after %s', async (_how, move) => {
    const { world, avatar, script } = await lifted(v(0, 0, 3))
    world.addRegion('next', { x: 256, y: 0 }, { ground: GROUND })
    world.advanceTime(2000)
    await move(world, avatar)
    world.advanceTime(100)
    script.running = false
    for (let t = 0; t < 4000; t += 22) {
      world.advanceTime(22)
      if (avatar.position.z > ON_GROUND + 0.5) {
        expect(state(world, avatar)).toBe('Falling Down')
        expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
      }
    }
    expect(avatar.position.z).toBeCloseTo(ON_GROUND, 6)
    expect(state(world, avatar)).toBe('Standing')
  })
})

describe('a worn move target going, however the clock steps', () => {
  const outside = {
    'a reset': (worn: Awaited<ReturnType<typeof wear>>) => { worn.script.reset() },
    'not running': (worn: Awaited<ReturnType<typeof wear>>) => { worn.script.running = false },
    'a detach': (worn: Awaited<ReturnType<typeof wear>>) => { worn.linkset.detachFromAvatar() },
    'a removal': (worn: Awaited<ReturnType<typeof wear>>) => { worn.linkset.remove() },
  }
  const ways = ['a stop', 'an ignored target', ...Object.keys(outside)] as const
  const cases = ways.flatMap(way => [1, 2].flatMap(targets => [2500, 300].flatMap(at => [false, true].map(fall => [way, targets, at, fall] as const))))

  it.each(cases)('ends the same after %s with %i targets at %i ms, placedAvatarsFall %s', async (way, targets, at, fall) => {
    const run = async (step: number) => {
      const { world, avatar } = scene({ placedAvatarsFall: fall })
      const release = way === 'a stop' ? STOP : way === 'an ignored target' ? BAD_TAU : ''
      const first = await wear(world, v(0, 0, 3), release ? at / 1000 : 0, release)
      const other = targets === 2 ? await wear(world, v(0, 0, 2)) : undefined
      const advance = (ms: number) => { for (let t = 0; t < ms; t += step) world.advanceTime(Math.min(step, ms - t)) }
      advance(at)
      if (!release) outside[way as keyof typeof outside](first)
      advance(6000)
      const z = Math.round(avatar.position.z * 1e4) / 1e4
      return { z, state: state(world, avatar), info: avatar.info, seen: [first.ears.global('seen'), other?.ears.global('seen')] }
    }
    const long = await run(10000)
    expect(await run(10)).toEqual(long)
  })
})

describe('a wearer a worn move target lifted 0.1 m or less, settling back once let go', () => {
  const lsl = (lift: number, release: string, again = '', delay = 0) => ({ source: `integer let;
  default {
    state_entry() { llMoveToTarget(llGetPos() + <0, 0, ${lift}>, 0.2); llSetTimerEvent(2.0); }
    timer() {
      llSetTimerEvent(0);
      if (let) { ${again} return; }
      ${release}
      let = TRUE;
      if (${delay} > 0) llSetTimerEvent(${delay});
    }
    moving_start() { llOwnerSay("S"); }
    moving_end() { llOwnerSay("E"); }
  }` })
  const slua = (lift: number) => ({ source: `ll.MoveToTarget(ll.GetPos() + vector(0, 0, ${lift}), 0.2)
LLTimers:once(2, function() ll.StopMoveToTarget() end)
LLEvents:on("moving_start", function() ll.OwnerSay("S") end)
LLEvents:on("moving_end", function() ll.OwnerSay("E") end)` })

  async function settled(source: { source: string }, step: number, language: 'lsl' | 'slua' = 'lsl', then?: (linkset: Worn) => void) {
    const { world } = scene()
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: KEY, position: v(100, 102, ON_GROUND),
      prims: [{ name: 'worn', scripts: [{ name: 'mover', source, language }] }],
    })
    linkset.attachToAvatar(KEY, 1)
    scripts.mover!.start()
    const other = await wear(world, v(0, 0, 0))
    other.script.running = false
    const heard = () => scripts.mover!.chat.map(line => line.text).join('')
    const advance = (ms: number) => { for (let t = 0; t < ms; t += step) world.advanceTime(Math.min(step, ms - t)) }
    advance(2000)
    then?.(linkset)
    advance(4000)
    return { mover: heard(), other: other.ears.global('seen') as string[] }
  }

  // In-world: lifted 0.07 m and let go by llStopMoveToTarget, the worn objects heard moving_start
  // 0.07 s after the stop and moving_end 0.11 s after that (Aditi, SLua Tideland, 2026-12-23).
  it.each([0.07, 0.1].flatMap(lift => [6000, 10].flatMap(step => (['lsl', 'slua'] as const).map(language => [lift, step, language] as const))))(
    'tells the script that stopped a %f m lift it set off and came to rest again, stepping %i ms, in %s', async (lift, step, language) => {
      const { mover, other } = await settled(language === 'lsl' ? lsl(lift, STOP) : slua(lift), step, language)
      expect(mover).toBe('SESE')
      expect(other).toEqual(['ms', 'me', 'ms', 'me'])
    })

  it.each([6000, 10])('tells the same after a target it ignores lets go, stepping %i ms', async step => {
    expect((await settled(lsl(0.1, BAD_TAU), step)).mover).toBe('SESE')
  })

  it.each([6000, 10])('tells another worn object the same after a detach, stepping %i ms', async step => {
    expect((await settled(lsl(0.1, ''), step, 'lsl', linkset => { linkset.detachFromAvatar() })).other).toEqual(['ms', 'me', 'ms', 'me'])
  })

  it.each([[0.03, 6000], [0.03, 10], [0.1, 10]])('tells one more set off and rest when a new pull starts %f s into the settle, stepping %i ms', async (delay, step) => {
    const { mover, other } = await settled(lsl(0.1, STOP, 'llMoveToTarget(llGetPos() + <0, 0, 0.3>, 0.2);', delay), step)
    expect(mover).toBe('SESE')
    expect(other).toEqual(['ms', 'me', 'ms', 'me'])
  })
})

describe('a falling wearer caught by a worn target where it is', () => {
  const source = { source: `integer let;
  list seen;
  default {
    state_entry() { llMoveToTarget(llGetPos() + <0, 0, 3>, 0.2); llSetTimerEvent(2.0); }
    timer() {
      if (let) { llSetTimerEvent(0); llMoveToTarget(llGetPos(), 0.2); return; }
      llStopMoveToTarget();
      let = TRUE;
      llSetTimerEvent(0.2);
    }
    moving_start() { seen += ["ms"]; }
    moving_end() { seen += ["me"]; }
  }` }

  it.each([6000, 10])('tells worn objects it came to rest, stepping %i ms', async step => {
    const { world, avatar } = scene()
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: KEY, position: v(100, 102, ON_GROUND),
      prims: [{ name: 'worn', scripts: [{ name: 'mover', source }, { name: 'ears', source: EARS }] }],
    })
    linkset.attachToAvatar(KEY, 1)
    scripts.mover!.start()
    scripts.ears!.start()
    for (let t = 0; t < 6000; t += step) world.advanceTime(step)
    expect(avatar.position.z).toBeGreaterThan(ON_GROUND + 2)
    expect(state(world, avatar)).toBe('Falling Down')
    expect(scripts.ears!.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
    expect(scripts.mover!.global('seen')).toEqual(['ms', 'me', 'ms', 'me'])
  })
})

