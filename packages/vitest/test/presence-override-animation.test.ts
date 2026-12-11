import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetAnimation
//
// A test's presence override marks an avatar as out of the region. It then reads as an avatar the
// region never saw. In-world (Aditi, SLua Tideland, 2026-11-23, see departed-avatar-reads.test.ts):
// once an avatar was gone, llGetAnimation read "".
const AV = 'aaaaaaaa-0000-4000-8000-000000000001'
const AGENT_FLYING = 1

async function fixture(avatarRegion: string | undefined, lua: boolean) {
  const world = new World()
  world.addRegion('R', { x: 0, y: 0 })
  world.addRegion('north', { x: 0, y: 256 })
  world.addRegion('far', { x: 25600, y: 25600 })
  const avatar = avatarRegion === undefined ? undefined : world.addAvatar({ region: avatarRegion, key: AV, username: 'a.resident', position: { x: 10, y: 10, z: 20 }, info: AGENT_FLYING })
  const source = lua
    ? { filename: 's.luau', source: `LLEvents:on("touch_start", function() print(ll.GetAnimation(uuid("${AV}"))) end)` }
    : { filename: 's.lsl', source: `string out; default { touch_start(integer n) { out = llGetAnimation("${AV}"); } }` }
  const { linkset, scripts } = await loadLinkset({ world, region: 'R', prims: [{ scripts: [{ name: 's', source }] }] })
  const s = scripts['s']!
  s.start()
  const read = () => {
    s.fire('touch_start', { num_detected: 1, detected: [{ key: AV, name: 'a' }] })
    return lua ? s.printed.at(-1) : s.global('out')
  }
  return { world, avatar, linkset, s, read }
}

describe.each([['LSL', false], ['SLua', true]] as const)('llGetAnimation with a presence override (%s)', (_, lua) => {
  it('reads "" for an avatar marked out of the region, and its state again once marked back', async () => {
    const { s, read } = await fixture('R', lua)
    expect(read()).toBe('Hovering')
    s.setAgentInRegion(AV.toUpperCase(), false)
    expect(read()).toBe('')
    s.setAgentInRegion(AV, true)
    expect(read()).toBe('Hovering')
  })

  it('reads "" instead of "Init" for an avatar marked out while it departs', async () => {
    const { world, avatar, linkset, s, read } = await fixture('R', lua)
    linkset.advanceTime(100)
    expect(world.teleportAvatar(avatar!, { x: 118, y: 256 + 48, z: 30 })).toBe(true)
    expect(read()).toBe('Init')
    s.setAgentInRegion(AV, false)
    expect(read()).toBe('')
  })

  it('reads the state of an avatar in another region that a test marks present', async () => {
    const { s, read } = await fixture('far', lua)
    expect(read()).toBe('')
    s.setAgentInRegion(AV, true)
    expect(read()).toBe('Hovering')
  })

  it('reads the live state of an avatar marked present after it teleports elsewhere', async () => {
    const { world, avatar, linkset, s, read } = await fixture('R', lua)
    avatar!.info = 0
    linkset.advanceTime(100)
    expect(world.teleportAvatar(avatar!, { x: 25600 + 118, y: 25600 + 48, z: 30 })).toBe(true)
    const there = await loadLinkset({ world, region: 'far', prims: [{ scripts: [{ name: 't', source: { filename: 't.lsl',
      source: `string out; default { touch_start(integer n) { out = llGetAnimation("${AV}"); } }` } }] }] })
    const t = there.scripts['t']!
    t.start()
    t.fire('touch_start', { num_detected: 1, detected: [{ key: AV, name: 'a' }] })
    expect(t.global('out')).not.toBe('Standing')
    s.setAgentInRegion(AV, true)
    expect(read()).toBe(t.global('out'))
  })

  it('reads a state a test set for an avatar the world does not know, unless marked out', async () => {
    const { s, read } = await fixture(undefined, lua)
    s.setAnimationState(AV, 'Walking')
    expect(read()).toBe('Walking')
    s.setAgentInRegion(AV, false)
    expect(read()).toBe('')
    s.setAgentInRegion(AV, true)
    expect(read()).toBe('Walking')
  })
})
