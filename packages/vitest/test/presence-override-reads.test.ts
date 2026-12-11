import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetObjectDetails
// https://wiki.secondlife.com/wiki/LlKey2Name
// https://wiki.secondlife.com/wiki/LlGetObjectLinkKey
//
// A test's presence override marks an avatar as out of the region. It then reads as an avatar the
// region never saw. In-world (Aditi, SLua Tideland, 2026-11-23, see departed-avatar-reads.test.ts):
// once an avatar was gone, llKey2Name read "" and llGetObjectDetails [].
const AV = 'aaaaaaaa-0000-4000-8000-000000000001'
const OBJECT_NAME = 1, OBJECT_POS = 3

async function fixture(avatarRegion = 'R') {
  const world = new World()
  world.addRegion('R', { x: 0, y: 0 })
  world.addRegion('far', { x: 25600, y: 25600 })
  world.addAvatar({ region: avatarRegion, key: AV, name: 'a Resident', username: 'a.resident', position: { x: 10, y: 10, z: 20 } })
  const { scripts } = await loadLinkset({ world, region: 'R', prims: [{ scripts: [{ name: 's', source: { filename: 's.lsl', source: `
    list out;
    default { link_message(integer s, integer n, string str, key id) {
      out = [llGetListLength(llGetObjectDetails("${AV}", [OBJECT_POS])), llList2String(llGetObjectDetails("${AV}", [OBJECT_NAME]), 0),
        llKey2Name("${AV}"), llGetObjectLinkKey("${AV}", 0)];
    } }` } }] }] })
  const s = scripts['s']!
  s.start()
  const read = () => { s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' }); return s.global('out') }
  return { s, read }
}

describe('an avatar a test marks out of the region', () => {
  it('reads no details, no name and no link key', async () => {
    const { s, read } = await fixture()
    expect(read()).toEqual([1, 'a Resident', 'a Resident', AV])
    s.setAgentInRegion(AV.toUpperCase(), false)
    expect(read()).toEqual([0, '', '', '00000000-0000-0000-0000-000000000000'])
    s.setAgentInRegion(AV, true)
    expect(read()).toEqual([1, 'a Resident', 'a Resident', AV])
  })

  it('reads an empty list from SLua', async () => {
    const world = new World()
    world.addRegion('R', { x: 0, y: 0 })
    world.addAvatar({ region: 'R', key: AV, username: 'a.resident', position: { x: 10, y: 10, z: 20 } })
    const l = await loadLinkset({ world, region: 'R', prims: [{ scripts: [{ name: 's', source: {
      filename: 's.luau',
      source: `LLEvents:on("touch_start", function() print(#ll.GetObjectDetails(uuid("${AV}"), {OBJECT_POS})) end)`,
    } }] }] })
    const s = l.scripts['s']!
    s.start()
    s.setAgentInRegion(AV, false)
    s.fire('touch_start', { num_detected: 1, detected: [{ key: AV, name: 'a' }] })
    expect(s.printed).toEqual(['0'])
  })
})

describe('an avatar in another region that a test marks present', () => {
  it('reads as an avatar in the region', async () => {
    const { s, read } = await fixture('far')
    expect(read()).toEqual([0, '', '', '00000000-0000-0000-0000-000000000000'])
    s.setAgentInRegion(AV, true)
    expect(read()).toEqual([1, 'a Resident', 'a Resident', AV])
  })
})
