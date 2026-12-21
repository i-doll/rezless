import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Linkset, WorldAvatar } from '../src/index.js'

const KEY = '00000000-0000-4000-8000-000000000997'
const GROUND = 22.975
const v = (x: number, y: number, z: number) => ({ x, y, z })

function emptyWorld() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: KEY, username: 'stepper', position: v(100, 100, GROUND) })
  return { world, avatar }
}

async function worldWithPrim() {
  const { world, avatar } = emptyWorld()
  const { linkset } = await loadLinkset({ world, region: 'home', position: v(50, 50, 30), prims: [{}] })
  return { world, avatar, linkset }
}

const snap = (world: World, avatar: WorldAvatar) => ({
  pos: { ...avatar.position }, vel: { ...avatar.velocity }, anim: world.locomotion(avatar), info: avatar.info,
})

/** Hold forward for 2 s, let go, and wait 1 s, sampling every 50 ms. */
function walkTrace(world: World, avatar: WorldAvatar, step: (ms: number) => void) {
  const trace = [snap(world, avatar)]
  world.holdKeys(avatar, ['forward'])
  for (let t = 0; t < 2000; t += 50) { step(50); trace.push(snap(world, avatar)) }
  world.releaseKeys(avatar)
  trace.push(snap(world, avatar))
  for (let t = 0; t < 1000; t += 50) { step(50); trace.push(snap(world, avatar)) }
  return trace
}

describe('world.advanceTime', () => {
  it('walks an avatar at walking speed in a world with no linksets, and it comes to rest without a jump', () => {
    const { world, avatar } = emptyWorld()
    const trace = walkTrace(world, avatar, ms => world.advanceTime(ms))
    const held = trace[40]!
    expect(held.anim).toBe('Walking')
    expect(Math.hypot(held.vel.x, held.vel.y)).toBeCloseTo(3.2, 5)
    const before = trace[20]!.pos
    expect(Math.hypot(held.pos.x - before.x, held.pos.y - before.y)).toBeCloseTo(3.2, 1)
    const released = trace[41]!
    expect(Math.hypot(released.pos.x - held.pos.x, released.pos.y - held.pos.y)).toBeLessThan(3.2 * 0.05)
    const rest = trace.at(-1)!
    expect(rest.anim).toBe('Standing')
    expect(rest.vel).toEqual(v(0, 0, 0))
    expect(Math.hypot(rest.pos.x - held.pos.x, rest.pos.y - held.pos.y)).toBeLessThan(1)
  })

  it('gives the same positions, velocities and states as linkset.advanceTime in a world with one empty prim', async () => {
    const bare = emptyWorld()
    const withPrim = await worldWithPrim()
    const stepped = walkTrace(bare.world, bare.avatar, ms => bare.world.advanceTime(ms))
    const byLinkset = walkTrace(withPrim.world, withPrim.avatar, ms => withPrim.linkset.advanceTime(ms))
    expect(stepped).toEqual(byLinkset)
  })

  it('gives the same jump and flight as linkset.advanceTime in a world with one empty prim', async () => {
    async function trace(world: World, avatar: WorldAvatar, step: (ms: number) => void) {
      const samples = []
      const play = async (move: Promise<void>, ms: number) => {
        for (let t = 0; t < ms; t += 50) { step(50); samples.push(snap(world, avatar)) }
        await move
      }
      await play(world.jumpAvatar(avatar), 5000)
      await play(world.flyAvatar(avatar, v(105, 105, 40)), 20_000)
      return samples
    }
    const bare = emptyWorld()
    const withPrim = await worldWithPrim()
    const stepped = await trace(bare.world, bare.avatar, ms => bare.world.advanceTime(ms))
    expect(stepped).toEqual(await trace(withPrim.world, withPrim.avatar, ms => withPrim.linkset.advanceTime(ms)))
  })

  it('plays out walkAvatar, flyAvatar and jumpAvatar in a world with no linksets', async () => {
    const { world, avatar } = emptyWorld()
    const walked = world.walkAvatar(avatar, v(105, 100, 0))
    world.advanceTime(10_000)
    await walked
    expect(Math.hypot(avatar.position.x - 105, avatar.position.y - 100)).toBeLessThan(0.01)

    const jumped = world.jumpAvatar(avatar)
    world.advanceTime(10_000)
    await jumped
    expect(world.locomotion(avatar)).toBe('Standing')

    const flown = world.flyAvatar(avatar, v(105, 105, 40))
    world.advanceTime(20_000)
    await flown
    expect(world.locomotion(avatar)).toBe('Hovering')
    expect(Math.abs(avatar.position.z - 40)).toBeLessThan(0.5)
  })

  it('fires timers and queued events in several linksets as linkset.advanceTime does', async () => {
    const TIMER = (name: string, period: number) => `
      default {
        state_entry() { llSetTimerEvent(${period}); }
        timer() { llRegionSay(7, "${name} " + (string)llGetTime()); }
      }`
    const LISTENER = `
      list heard;
      default {
        state_entry() { llListen(7, "", NULL_KEY, ""); }
        listen(integer c, string n, key id, string m) { heard += [m]; }
      }`
    async function run(step: (world: World, first: Linkset) => (ms: number) => void) {
      const world = new World()
      world.addRegion('home', { x: 0, y: 0 })
      const load = (name: string, source: string, x: number) => loadLinkset({
        world, region: 'home', position: v(x, 100, 30), prims: [{ scripts: [{ name, source: { source } }] }],
      })
      const a = await load('a', TIMER('a', 0.3), 100)
      const b = await load('b', TIMER('b', 0.5), 102)
      const ear = await load('ear', LISTENER, 104)
      for (const l of [a, b, ear]) l.linkset.startAll()
      step(world, a.linkset)(2000)
      return { heard: ear.scripts.ear!.global('heard'), now: world.clock.now }
    }
    const byWorld = await run(world => ms => world.advanceTime(ms))
    const byLinkset = await run((_, first) => ms => first.advanceTime(ms))
    expect((byWorld.heard as string[]).length).toBeGreaterThan(5)
    expect(byWorld).toEqual(byLinkset)
  })

  it('removes a temporary object when its minute is up, as linkset.advanceTime does', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const { linkset } = await loadLinkset({ world, region: 'home', position: v(100, 100, 30), prims: [{}] })
    linkset.prims[0]!.params.tempOnRez = true
    world.advanceTime(59_999)
    expect(world.linksets).toContain(linkset)
    world.advanceTime(1)
    expect(world.linksets).not.toContain(linkset)
    expect(linkset.dead).toBe(true)
  })

  it('still steps the world after its last linkset is removed', async () => {
    const { world, avatar, linkset } = await worldWithPrim()
    linkset.remove()
    expect(world.linksets).toEqual([])
    const trace = walkTrace(world, avatar, ms => world.advanceTime(ms))
    expect(trace[40]!.anim).toBe('Walking')
    expect(Math.hypot(trace[40]!.pos.x - 100, trace[40]!.pos.y - 100)).toBeGreaterThan(5)
    expect(trace.at(-1)!.anim).toBe('Standing')
  })

  it('ends the clock exactly ms later', () => {
    const { world } = emptyWorld()
    const start = world.clock.now
    world.advanceTime(1234)
    expect(world.clock.now).toBe(start + 1234)
    world.advanceTime(0)
    expect(world.clock.now).toBe(start + 1234)
  })

  it('throws for a negative ms as linkset.advanceTime does', async () => {
    const { world, linkset } = await worldWithPrim()
    expect(() => linkset.advanceTime(-1)).toThrow('cannot advance time backwards')
    expect(() => world.advanceTime(-1)).toThrow('cannot advance time backwards')
  })
})
