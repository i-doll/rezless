import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetUsername
// https://wiki.secondlife.com/wiki/LlGetDisplayName
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
// https://wiki.secondlife.com/wiki/LlGetAgentLanguage
// https://wiki.secondlife.com/wiki/LlGetAgentSize
// https://wiki.secondlife.com/wiki/LlGetAgentList
// https://wiki.secondlife.com/wiki/LlGetVisualParams
//
// A test's presence override marks an avatar as out of the region. It then reads as an avatar the
// region never saw. In-world (Aditi, SLua Tideland, 2026-11-23, see departed-avatar-reads.test.ts):
// once an avatar was gone, the names and llGetAgentLanguage read "", llGetAgentInfo 0,
// llGetAgentSize ZERO_VECTOR, and llGetAgentList left it out. llGetVisualParams shares the name
// lookup, so it reads [] like the names.
const AV = 'aaaaaaaa-0000-4000-8000-000000000001'
const SIZE = { x: 0.45, y: 0.6, z: 1.9 }
const PRESENT = ['a.resident', 'A', 4, 'en', 1, 1, 1]
const ABSENT = ['', '', 0, '', 0, 0, 0]

async function fixture(avatarRegion = 'R') {
  const world = new World()
  world.addRegion('R', { x: 0, y: 0 })
  world.addRegion('north', { x: 0, y: 256 })
  world.addRegion('far', { x: 25600, y: 25600 })
  const avatar = world.addAvatar({ region: avatarRegion, key: AV, name: 'a Resident', username: 'a.resident', displayName: 'A',
    position: { x: 10, y: 10, z: 20 }, size: SIZE, language: 'en', info: 4 })
  const { linkset, scripts } = await loadLinkset({ world, region: 'R', prims: [{ scripts: [{ name: 's', source: { filename: 's.lsl', source: `
    list out; list agents;
    default { link_message(integer s, integer n, string str, key id) {
      key a = "${AV}";
      agents = llGetAgentList(AGENT_LIST_REGION, []);
      out = [llGetUsername(a), llGetDisplayName(a), llGetAgentInfo(a), llGetAgentLanguage(a),
        llGetAgentSize(a) != ZERO_VECTOR, llListFindList(llGetAgentList(AGENT_LIST_REGION, []), [a]) != -1,
        llGetListLength(llGetVisualParams(a, ["height"]))];
    } }` } }] }] })
  const s = scripts['s']!
  s.start()
  const read = () => { s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' }); return s.global('out') }
  return { world, avatar, linkset, s, read }
}

describe('an avatar a test marks out of the region', () => {
  it('reads no names, info, language, size or list entry', async () => {
    const { s, read } = await fixture()
    expect(read()).toEqual(PRESENT)
    s.setAgentInRegion(AV.toUpperCase(), false)
    expect(read()).toEqual(ABSENT)
    s.setAgentInRegion(AV, true)
    expect(read()).toEqual(PRESENT)
  })

  it('reads as gone while it would still read "Init" after a teleport', async () => {
    const { world, avatar, linkset, s, read } = await fixture()
    linkset.advanceTime(100)
    expect(world.teleportAvatar(avatar, { x: 118, y: 256 + 48, z: 30 })).toBe(true)
    expect(read()).toEqual(PRESENT)
    s.setAgentInRegion(AV, false)
    expect(read()).toEqual(ABSENT)
  })

  it('reads as gone in the next region, where its names would linger', async () => {
    const { s, read } = await fixture('north')
    expect(read()).toEqual(['a.resident', 'A', 0, '', 0, 0, 1])
    s.setAgentInRegion(AV, false)
    expect(read()).toEqual(ABSENT)
  })
})

describe('an avatar in another region that a test marks present', () => {
  it('reads as an avatar in the region', async () => {
    const { s, read } = await fixture('far')
    expect(read()).toEqual(ABSENT)
    s.setAgentInRegion(AV, true)
    expect(read()).toEqual(PRESENT)
  })

  it('lists an avatar marked present once while it would still read "Init"', async () => {
    const { world, avatar, linkset, s } = await fixture()
    linkset.advanceTime(100)
    expect(world.teleportAvatar(avatar, { x: 118, y: 256 + 48, z: 30 })).toBe(true)
    s.setAgentInRegion(AV, true)
    s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    expect(s.global('agents')).toEqual([AV])
  })
})

describe('a teleport out of the region without an override', () => {
  // In-world (departed-avatar-reads.test.ts): through "Init" every read but motion stayed, then
  // llGetAgentInfo read 0 and the names lingered for about 50 s.
  it('keeps its measured departure timing', async () => {
    const { world, avatar, linkset, read } = await fixture()
    linkset.advanceTime(100)
    expect(world.teleportAvatar(avatar, { x: 25600 + 118, y: 25600 + 48, z: 30 })).toBe(true)
    expect(read()).toEqual(PRESENT)
    linkset.advanceTime(1000)
    expect(read()).toEqual(['a.resident', 'A', 0, '', 0, 0, 1])
  })
})
