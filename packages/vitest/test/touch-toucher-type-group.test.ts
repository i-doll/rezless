import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlDetectedType and LlDetectedGroup: in a touch they read the
// avatar who clicked. Type is a mask of AGENT 1, ACTIVE 2 and PASSIVE 4.
// In-world (Aditi, SLua Tideland, 2026-12-22, LSL and SLua): an avatar standing, walking, hovering,
// flying or sitting on the ground read type 3, and one seated on an object read 5. Group read 1
// when the toucher's active group was the object's group and when neither had a group, and 0 when
// only one side had one, as llSameGroup did in the same event. An object being worn took its
// wearer's active group, also after the wearer changed it, so the wearer read group 1.
// While the button was held, touch_start and every touch kept the type and group of the click,
// and touch_end read them at the release.

const OWNER = '11111111-2222-3333-4444-555555555555'
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const GROUP = 'd01f8f6d-f32a-0f66-e530-7fd5a040baf0'
const SECOND = '0b6c4b54-1c6e-4f4b-8e0c-2d6f7f6a1c11'
const NULL_KEY = '00000000-0000-0000-0000-000000000000'

const lsl = `list got; integer touches;
add(string e) { got += [e, llDetectedType(0), llDetectedGroup(0)]; }
default {
  touch_start(integer n) { add("start"); }
  touch(integer n) { ++touches; if (llList2String(got, -3) == "touch") got = llDeleteSubList(got, -3, -1); add("touch"); }
  touch_end(integer n) { add("end"); }
}`
const slua = `got = {}
touches = 0
local function add(e, d)
  table.insert(got, e) table.insert(got, d:getType()) table.insert(got, if d:getGroup() then 1 else 0)
end
LLEvents:on("touch_start", function(d) add("start", d[1]) end)
LLEvents:on("touch", function(d)
  touches += 1
  if got[#got - 2] == "touch" then for _ = 1, 3 do table.remove(got) end end
  add("touch", d[1])
end)
LLEvents:on("touch_end", function(d) add("end", d[1]) end)`

type Language = 'LSL' | 'SLua'
const read = (s: { global(name: string): unknown }) => s.global('got') as unknown[]

async function fixture(language: Language, opts: { group?: string; world?: boolean } = {}) {
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  const owner = world.addAvatar({ key: OWNER, username: 'owner', region: 'SLua Tideland', position: { x: 116, y: 48, z: 1997.25 } })
  const { linkset, scripts } = await loadLinkset({ ...(opts.world !== false && { world }), owner: OWNER, region: 'SLua Tideland',
    position: { x: 116, y: 51, z: 1997.5 },
    prims: [{ scripts: [{ name: 'probe', source: { source: language === 'LSL' ? lsl : slua }, ...(language === 'SLua' ? { language: 'slua' as const } : {}) }] }] })
  if (opts.group !== undefined) world.sensorProperties.set(linkset, { group: opts.group })
  const script = scripts['probe']!
  script.start()
  return { world, owner, linkset, script }
}

describe.each(['LSL', 'SLua'] as const)('%s touch toucher type and group', (language) => {
  it('reads type 3 for an avatar on its feet, in the air or sitting on the ground, and 5 seated on an object', async () => {
    const { world, owner, linkset, script } = await fixture(language)
    linkset.touch(0)
    // llGetAgentInfo read 134 walking and 263 flying in-world.
    for (const info of [134, 263]) {
      owner.info = info
      linkset.touch(0)
    }
    owner.info = 0
    expect(world.userSitAvatarOnGround(owner)).toBe(true)
    linkset.advanceTime(1_000)
    linkset.touch(0)
    world.standAvatar(owner)
    const seat = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 117, y: 49, z: 1997.5 }, prims: [{}] })
    expect(world.userSitAvatar(owner, seat.linkset.prims[0]!)).toBe(true)
    linkset.touch(0)
    expect(read(script).filter((_, i) => i % 9 === 1)).toEqual([3, 3, 3, 3, 5])
  })

  it.each([
    ['the same group', GROUP, GROUP, 1],
    ['a group the toucher does not have active', GROUP, NULL_KEY, 0],
    ['no group, with the toucher in one', NULL_KEY, GROUP, 0],
    ['no group on either side', NULL_KEY, NULL_KEY, 1],
    ['another group', GROUP, SECOND, 0],
  ])('reads group by the object and toucher groups: %s', async (_, object, active, expected) => {
    const { owner, linkset, script } = await fixture(language, { group: object })
    owner.group = active
    linkset.touch(0)
    expect(read(script)).toEqual(['start', 3, expected, 'touch', 3, expected, 'end', 3, expected])
  })

  it.each([[GROUP, SECOND], [SECOND, GROUP]])('reads group 0 for another avatar with a different group active', async (object, active) => {
    // In-world (Aditi, SLua Tideland, 2026-12-22, LSL and SLua): two avatars, each with its own
    // group active, touched each other's objects, with each object set to its owner's group.
    // Type read 3 and group 0 in touch_start, touch and touch_end both ways, and
    // llSameGroup(toucher) read 0.
    const { world, owner, linkset, script } = await fixture(language, { group: object })
    owner.group = object
    const other = world.addAvatar({ key: OTHER, username: 'other', region: 'SLua Tideland', position: { x: 118, y: 48, z: 1997.25 } })
    other.group = active
    linkset.touch(0, { avatar: { key: OTHER, name: 'other' } })
    expect(read(script)).toEqual(['start', 3, 0, 'touch', 3, 0, 'end', 3, 0])
  })

  it('compares the toucher with the active group of the avatar wearing the object', async () => {
    // In-world: a second avatar with no group touching the worn object read 0 while the wearer
    // had a group active, and 1 once the wearer had none.
    const { world, owner, linkset, script } = await fixture(language, { group: SECOND })
    world.addAvatar({ key: OTHER, username: 'other', region: 'SLua Tideland', position: { x: 118, y: 48, z: 1997.25 } })
    linkset.attachToAvatar(OWNER, 5)
    for (const group of [GROUP, NULL_KEY]) {
      owner.group = group
      linkset.touch(0)
      linkset.touch(0, { avatar: { key: OTHER, name: 'other' } })
    }
    expect(read(script).filter((_, i) => i % 9 === 2)).toEqual([1, 0, 1, 1])
  })

  it('compares with the object group when the wearer is not in the world', async () => {
    const { owner, linkset, script } = await fixture(language, { group: GROUP })
    owner.group = GROUP
    linkset.attachToAvatar(OTHER, 5)
    linkset.touch(0)
    expect(read(script).slice(0, 3)).toEqual(['start', 3, 1])
  })

  it('reads the click in touch_start and touch, and the release in touch_end', async () => {
    const { world, owner, linkset, script } = await fixture(language, { group: GROUP })
    const seat = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 117, y: 49, z: 1997.5 }, prims: [{}] })
    owner.group = GROUP
    expect(world.userSitAvatar(owner, seat.linkset.prims[0]!)).toBe(true)
    linkset.press(0)
    linkset.advanceTime(200)
    world.standAvatar(owner)
    owner.group = NULL_KEY
    linkset.advanceTime(200)
    linkset.release()
    linkset.advanceTime(100)
    expect(read(script)).toEqual(['start', 5, 1, 'touch', 5, 1, 'end', 3, 0])
  })

  it('reads a sit during the hold only in touch_end', async () => {
    const { world, owner, linkset, script } = await fixture(language)
    const seat = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 117, y: 49, z: 1997.5 }, prims: [{}] })
    linkset.press(0)
    linkset.advanceTime(200)
    expect(world.userSitAvatar(owner, seat.linkset.prims[0]!)).toBe(true)
    linkset.advanceTime(200)
    linkset.release()
    linkset.advanceTime(100)
    expect(read(script)).toEqual(['start', 3, 1, 'touch', 3, 1, 'end', 5, 1])
  })

  it('keeps the type and group the test gives for the whole click', async () => {
    const { owner, linkset, script } = await fixture(language, { group: GROUP })
    linkset.press(0, { avatar: { key: OWNER, name: 'owner', type: 1, group: 1 } })
    linkset.advanceTime(200)
    owner.group = SECOND
    linkset.release()
    linkset.advanceTime(100)
    expect(read(script)).toEqual(['start', 1, 1, 'touch', 1, 1, 'end', 1, 1])
  })

  it('fills type and group from the avatar when the test gives its own rot and vel', async () => {
    const { owner, linkset, script } = await fixture(language, { group: GROUP })
    owner.group = GROUP
    linkset.press(0, { avatar: { key: OWNER, name: 'owner', rot: { x: 0, y: 0, z: 1, s: 0 }, vel: { x: 1, y: 2, z: 3 } } })
    linkset.advanceTime(200)
    owner.group = NULL_KEY
    linkset.release()
    linkset.advanceTime(100)
    expect(read(script)).toEqual(['start', 3, 1, 'touch', 3, 1, 'end', 3, 0])
  })

  it('reads zero for a toucher who is not in the world, and without a world', async () => {
    const { linkset, script } = await fixture(language)
    linkset.touch(0, { avatar: { key: OTHER, name: 'nobody' } })
    expect(read(script).slice(0, 3)).toEqual(['start', 0, 0])
    const alone = await fixture(language, { world: false })
    alone.linkset.touch(0)
    expect(read(alone.script).slice(0, 3)).toEqual(['start', 0, 0])
  })

  it('raises no touch_end when the toucher logs off holding the click, and ends it at their next click', async () => {
    // In-world (Aditi, SLua Tideland, 2026-12-22): a second avatar held a click and logged off.
    // No touch_end came, and touch kept repeating with the values of the click for over two
    // minutes, also after the avatar logged back on. That avatar's next click raised no touch_start,
    // and its release raised touch_end with the avatar as it was then.
    const { world, linkset, script } = await fixture(language, { group: GROUP })
    const other = world.addAvatar({ key: OTHER, username: 'other', region: 'SLua Tideland', position: { x: 118, y: 48, z: 1997.25 } })
    linkset.press(0, { avatar: { key: OTHER, name: 'other' } })
    linkset.advanceTime(200)
    expect(world.logOffAvatar(other)).toBe(true)
    linkset.release({ key: OTHER })
    linkset.advanceTime(5_000)
    expect(read(script)).toEqual(['start', 3, 0, 'touch', 3, 0])
    expect(world.logOnAvatar(other)).toBe(true)
    const touches = script.global('touches') as number
    linkset.advanceTime(3_000)
    expect(script.global('touches')).toBeGreaterThan(touches)
    other.group = GROUP
    linkset.touch(0, { avatar: { key: OTHER, name: 'other' } })
    expect(read(script).filter((e) => e === 'start')).toHaveLength(1)
    expect(read(script).slice(-3)).toEqual(['end', 3, 1])
  })
})

it('gives avatar touches made through World the avatar type and group', async () => {
  const { world, owner, linkset, script } = await fixture('LSL', { group: GROUP })
  owner.group = GROUP
  expect(world.attemptAvatarTouch(owner, linkset.prims[0]!).status).toBe('touched')
  expect(read(script)).toEqual(['start', 3, 1, 'touch', 3, 1, 'end', 3, 1])
})
