import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlSameGroup, LlGetObjectDetails (OBJECT_GROUP) and LlDetectedGroup.
// In-world (Aditi, SLua Tideland, 2026-12-22): an avatar wore an object it had rezzed with its
// group G active, next to an object rezzed with G active and one rezzed with no group active. In the
// worn object OBJECT_GROUP, llSameGroup and the llDetectedGroup of a sensor followed the wearer's
// active group: with G active it read OBJECT_GROUP G, llSameGroup(owner) 1, llSameGroup(G) 1 and
// llSameGroup(NULL_KEY) 0, and with no group active OBJECT_GROUP NULL_KEY, llSameGroup(owner) 1,
// llSameGroup(G) 0 and llSameGroup(NULL_KEY) 1, again after the wearer took G back. The rezzed
// objects, and an object of a second avatar with no group, read the worn object's OBJECT_GROUP
// and llSameGroup the same way, while their own groups stayed put. llSameGroup(llGetKey()) read 1
// in every object. The sensors matched an avatar or object of the same group, also when neither
// had one, and found no attachment.

const OWNER = '11111111-2222-3333-4444-555555555555'
const OTHER = 'bbbbbbbb-2222-3333-4444-555555555555'
const GROUP = 'd01f8f6d-f32a-0f66-e530-7fd5a040baf0'
const NULL_KEY = '00000000-0000-0000-0000-000000000000'

const lsl = (other: string) => `list got; integer agents;
next() { if (agents) { agents = FALSE; llSensor("", NULL_KEY, ACTIVE | PASSIVE, 20, PI); } }
default {
  touch_start(integer n) {
    got = [llList2String(llGetObjectDetails(llGetKey(), [OBJECT_GROUP]), 0), llSameGroup(llGetOwner()),
      llSameGroup("${GROUP}"), llSameGroup(NULL_KEY), llSameGroup(llGetKey()),
      llList2String(llGetObjectDetails("${other}", [OBJECT_GROUP]), 0), llSameGroup("${other}")];
    agents = TRUE;
    llSensor("", NULL_KEY, AGENT, 20, PI);
  }
  sensor(integer n) { integer i; for (; i < n; ++i) got += [llDetectedName(i), llDetectedGroup(i)]; next(); }
  no_sensor() { next(); }
}`
const slua = (other: string) => `got = {}
local b = function(v) return if v then 1 else 0 end
local agents = true
LLEvents:on("touch_start", function(d)
  got = { tostring(ll.GetObjectDetails(ll.GetKey(), {OBJECT_GROUP})[1]), b(ll.SameGroup(ll.GetOwner())),
    b(ll.SameGroup("${GROUP}")), b(ll.SameGroup(NULL_KEY)), b(ll.SameGroup(ll.GetKey())),
    tostring(ll.GetObjectDetails("${other}", {OBJECT_GROUP})[1]), b(ll.SameGroup("${other}")) }
  agents = true
  ll.Sensor("", NULL_KEY, AGENT, 20, PI)
end)
LLEvents:on("sensor", function(detected)
  for _, d in detected do table.insert(got, d:getName()) table.insert(got, if d:getGroup() then 1 else 0) end
  if agents then agents = false ll.Sensor("", NULL_KEY, bit32.bor(ACTIVE, PASSIVE), 20, PI) end
end)
LLEvents:on("no_sensor", function()
  if agents then agents = false ll.Sensor("", NULL_KEY, bit32.bor(ACTIVE, PASSIVE), 20, PI) end
end)`

type Language = 'LSL' | 'SLua'

async function fixture(language: Language) {
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  const owner = world.addAvatar({ key: OWNER, username: 'owner', name: 'owner', region: 'SLua Tideland', position: { x: 116, y: 48, z: 1997.25 } })
  owner.group = GROUP
  const keys = { worn: 'aaaaaaaa-0000-0000-0000-000000000001', rezG: 'aaaaaaaa-0000-0000-0000-000000000002',
    rezN: 'aaaaaaaa-0000-0000-0000-000000000003', theirs: 'aaaaaaaa-0000-0000-0000-000000000004' }
  const load = async (name: keyof typeof keys, x: number, other: string, group: string, by = OWNER) => {
    const { linkset, scripts } = await loadLinkset({ world, owner: by, region: 'SLua Tideland', position: { x, y: 50, z: 1997.5 },
      prims: [{ key: keys[name], name, scripts: [{ name: 'probe', source: { source: language === 'LSL' ? lsl(other) : slua(other) },
        ...(language === 'SLua' ? { language: 'slua' as const } : {}) }] }] })
    world.sensorProperties.set(linkset, { group })
    scripts['probe']!.start()
    return { linkset, script: scripts['probe']! }
  }
  const worn = await load('worn', 115, keys.rezG, GROUP)
  const rezG = await load('rezG', 116, keys.worn, GROUP)
  const rezN = await load('rezN', 117, keys.worn, NULL_KEY)
  worn.linkset.attachToAvatar(OWNER, 1)
  const read = (o: typeof worn) => {
    o.linkset.touch(0)
    o.linkset.advanceTime(1_000)
    return o.script.global('got') as unknown[]
  }
  return { owner, worn, rezG, rezN, read, load, keys }
}

describe.each(['LSL', 'SLua'] as const)('%s object groups', (language) => {
  it('gives a rezzed object the group it was set to', async () => {
    const { rezG, rezN, read } = await fixture(language)
    expect(read(rezG).slice(0, 5)).toEqual([GROUP, 1, 1, 0, 1])
    expect(read(rezN).slice(0, 5)).toEqual([NULL_KEY, 0, 0, 1, 1])
  })

  it('puts a worn object in its wearer\'s active group, also after the wearer changes it', async () => {
    const { owner, worn, read } = await fixture(language)
    expect(read(worn)).toEqual([GROUP, 1, 1, 0, 1, GROUP, 1, 'rezG', 1, 'rezN', 0])
    owner.group = NULL_KEY
    expect(read(worn)).toEqual([NULL_KEY, 1, 0, 1, 1, GROUP, 0, 'rezG', 0, 'rezN', 1])
    owner.group = GROUP
    expect(read(worn)).toEqual([GROUP, 1, 1, 0, 1, GROUP, 1, 'rezG', 1, 'rezN', 0])
  })

  it('lets another object read a worn object in its wearer\'s active group', async () => {
    const { owner, rezG, rezN, read } = await fixture(language)
    expect(read(rezG).slice(5)).toEqual([GROUP, 1, 'owner', 1, 'rezN', 0])
    expect(read(rezN).slice(5)).toEqual([GROUP, 0, 'owner', 0, 'rezG', 0])
    owner.group = NULL_KEY
    expect(read(rezG).slice(5)).toEqual([NULL_KEY, 0, 'owner', 0, 'rezN', 0])
    expect(read(rezN).slice(5)).toEqual([NULL_KEY, 1, 'owner', 1, 'rezG', 0])
  })

  it('lets another avatar\'s object read a worn object in its wearer\'s active group', async () => {
    const { owner, read, load, keys } = await fixture(language)
    const theirs = await load('theirs', 118, keys.worn, NULL_KEY, OTHER)
    expect(read(theirs).slice(5, 7)).toEqual([GROUP, 0])
    owner.group = NULL_KEY
    expect(read(theirs).slice(5, 7)).toEqual([NULL_KEY, 1])
  })
})
