import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlDetectedPos, LlDetectedRot, LlDetectedVel: in a touch they
// read the avatar who clicked.
// In-world (Aditi, SLua Tideland, 2026-12-22, LSL and SLua): each event's values were compared
// with llGetObjectDetails(llDetectedKey(0), [OBJECT_POS, OBJECT_ROT, OBJECT_VELOCITY]) read in
// the same event. Standing still they matched. While the button was held and the avatar turned
// or walked, touch_start and every repeated touch kept the values from the click, and touch_end
// read the avatar as it was at the release.

const OWNER = '11111111-2222-3333-4444-555555555555'
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

const lsl = `list got;
add(string e) { got += [e, llDetectedPos(0), llDetectedRot(0), llDetectedVel(0)]; }
default {
  touch_start(integer n) { add("start"); }
  touch(integer n) { if (llList2String(got, -4) == "touch") got = llDeleteSubList(got, -4, -1); add("touch"); }
  touch_end(integer n) { add("end"); }
}`
const slua = `got = {}
local function add(e, d)
  table.insert(got, e) table.insert(got, d:getPos()) table.insert(got, d:getRot()) table.insert(got, d:getVel())
end
LLEvents:on("touch_start", function(d) add("start", d[1]) end)
LLEvents:on("touch", function(d)
  if got[#got - 3] == "touch" then for _ = 1, 4 do table.remove(got) end end
  add("touch", d[1])
end)
LLEvents:on("touch_end", function(d) add("end", d[1]) end)`

type Language = 'LSL' | 'SLua'
const read = (s: { global(name: string): unknown }) => s.global('got') as unknown[]

async function fixture(language: Language, opts: { region?: string; world?: boolean } = {}) {
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  const owner = world.addAvatar({ key: OWNER, username: 'owner', region: 'SLua Tideland', position: { x: 116, y: 48, z: 1997.25 } })
  owner.rotation = { x: 0.5, y: 0.5, z: 0.5, s: 0.5 }
  owner.velocity = { x: 3.25, y: 0, z: 0 }
  const { linkset, scripts } = await loadLinkset({ ...(opts.world !== false && { world }), owner: OWNER, region: opts.region ?? 'SLua Tideland',
    position: { x: 116, y: 51, z: 1997.5 },
    prims: [{ scripts: [{ name: 'probe', source: { source: language === 'LSL' ? lsl : slua }, ...(language === 'SLua' ? { language: 'slua' as const } : {}) }] }] })
  const script = scripts['probe']!
  script.start()
  return { world, owner, linkset, script }
}

const ZERO = { x: 0, y: 0, z: 0 }
const ZERO_ROT = { x: 0, y: 0, z: 0, s: 1 }
// Scripts hold single-precision floats.
const single = <T extends object>(v: T) => Object.fromEntries(Object.entries(v).map(([k, n]) => [k, Math.fround(n as number)])) as T

describe.each(['LSL', 'SLua'] as const)('%s touch toucher values', (language) => {
  it('reads the clicking avatar at the click, and at the release in touch_end', async () => {
    const { linkset, owner, script } = await fixture(language)
    const click = { pos: { ...owner.position }, rot: owner.rotation, vel: owner.velocity }
    linkset.press(0)
    linkset.advanceTime(200)
    owner.position = { x: 118, y: 48, z: 1997.25 }
    owner.rotation = { x: 0, y: 0, z: 1, s: 0 }
    owner.velocity = { x: 0, y: 1, z: 0 }
    linkset.advanceTime(200)
    linkset.release()
    linkset.advanceTime(100)
    expect(read(script)).toEqual([
      'start', click.pos, click.rot, click.vel,
      'touch', click.pos, click.rot, click.vel,
      'end', { x: 118, y: 48, z: 1997.25 }, { x: 0, y: 0, z: 1, s: 0 }, { x: 0, y: 1, z: 0 },
    ])
  })

  it('reads the owner when the click names no avatar, and a named avatar in any letter case', async () => {
    const { linkset, world, owner, script } = await fixture(language)
    linkset.touch(0)
    expect(read(script).slice(1, 4)).toEqual([owner.position, owner.rotation, owner.velocity])
    const other = world.addAvatar({ key: OTHER, username: 'other', region: 'SLua Tideland', position: { x: 120, y: 50, z: 1997.25 } })
    other.velocity = { x: 0, y: -1, z: 0 }
    linkset.touch(0, { avatar: { key: OTHER.toUpperCase(), name: 'other' } })
    expect(read(script).slice(13, 16)).toEqual([other.position, other.rotation, other.velocity])
  })

  it('keeps each value the test gives for the whole click and fills the others from the avatar', async () => {
    const { linkset, owner, script } = await fixture(language)
    const pos = { x: 1, y: 2, z: 3 }
    linkset.press(0, { avatar: { key: OWNER, name: 'owner', pos } })
    linkset.advanceTime(100)
    owner.position = { x: 118, y: 48, z: 1997.25 }
    owner.velocity = { x: 0, y: 1, z: 0 }
    linkset.release()
    linkset.advanceTime(100)
    const got = read(script)
    expect(got.slice(1, 4)).toEqual([pos, { x: 0.5, y: 0.5, z: 0.5, s: 0.5 }, { x: 3.25, y: 0, z: 0 }])
    expect(got.slice(9, 12)).toEqual([pos, { x: 0.5, y: 0.5, z: 0.5, s: 0.5 }, { x: 0, y: 1, z: 0 }])
  })

  it('reports an avatar in another region relative to the object region', async () => {
    const { linkset, owner, script } = await fixture(language, { region: 'SLua Mesa' })
    linkset.touch(0)
    expect(read(script)[1]).toEqual({ x: 116 + 256, y: 48, z: 1997.25 })
    expect(read(script).slice(2, 4)).toEqual([owner.rotation, owner.velocity])
  })

  it('reads zero values for a toucher who is not in the world, and without a world', async () => {
    const { linkset, script } = await fixture(language)
    linkset.touch(0, { avatar: { key: OTHER, name: 'nobody' } })
    expect(read(script).slice(1, 4)).toEqual([ZERO, ZERO_ROT, ZERO])
    const alone = await fixture(language, { world: false })
    alone.linkset.touch(0)
    expect(read(alone.script).slice(1, 4)).toEqual([ZERO, ZERO_ROT, ZERO])
  })
})

// In-world (Aditi, SLua Tideland, 2026-12-22): seated on another prim and on the touched prim,
// and wearing the touched object on the chest and as a HUD, the toucher read its region position
// and rotation and zero velocity, as llGetObjectDetails did in the same event. The velocity here is
// the avatar's own, which these fixtures leave at zero.
describe('touches by a seated or wearing avatar', () => {
  const record = `vector pos; rotation rot; vector vel = <9, 9, 9>;
default { touch_start(integer n) { pos = llDetectedPos(0); rot = llDetectedRot(0); vel = llDetectedVel(0); } }`
  async function touched(setup: (world: World, avatar: ReturnType<World['addAvatar']>, linkset: Awaited<ReturnType<typeof loadLinkset>>['linkset']) => Promise<void> | void) {
    const world = new World()
    world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
    const avatar = world.addAvatar({ key: OWNER, username: 'owner', region: 'SLua Tideland', position: { x: 10, y: 10, z: 22 } })
    const { linkset, scripts } = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 12, y: 10, z: 22 },
      prims: [{ scripts: [{ name: 'probe', source: { source: record } }] }] })
    scripts['probe']!.start()
    await setup(world, avatar, linkset)
    expect(avatar.position).not.toEqual({ x: 10, y: 10, z: 22 })
    linkset.touch(0)
    const s = scripts['probe']!
    return { avatar, got: [s.global('pos'), s.global('rot'), s.global('vel')] }
  }

  it('reads an avatar seated on another object', async () => {
    const { avatar, got } = await touched(async (world, avatar) => {
      const seat = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 8, y: 12, z: 22 }, prims: [{}] })
      expect(world.userSitAvatar(avatar, seat.linkset.prims[0]!)).toBe(true)
    })
    expect(got).toEqual([single(avatar.position), single(avatar.rotation), ZERO])
  })

  it('reads the seated avatar on the touched object', async () => {
    const { avatar, got } = await touched((world, avatar, linkset) => { expect(world.userSitAvatar(avatar, linkset.prims[0]!)).toBe(true) })
    expect(got).toEqual([single(avatar.position), single(avatar.rotation), ZERO])
  })

  it('reads the wearer of a worn object and of a HUD', async () => {
    for (const point of [5, 31]) {
      const { avatar, got } = await touched((_, avatar, linkset) => {
        avatar.position = { x: 20, y: 30, z: 40 }
        linkset.attachToAvatar(avatar.key, point)
      })
      expect(got).toEqual([{ x: 20, y: 30, z: 40 }, avatar.rotation, ZERO])
    }
  })
})

it('keeps the click values in the touch_end a link break raises, and reads the release in the later one', async () => {
  // In-world (Aditi, SLua Tideland, 2026-12-22): the root of two prims broke its link while the
  // avatar walked with the button held. The touch_end the break raised read where the avatar
  // clicked; the touch_end at the release read where it was then.
  const { world, owner } = await fixture('LSL')
  const { linkset, scripts } = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 116, y: 51, z: 1997.5 },
    prims: [{ scripts: [{ name: 'root', source: { source: `list ends;
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); }
  touch(integer n) { if (llGetNumberOfPrims() > 1) llBreakLink(2); }
  touch_end(integer n) { ends += [llDetectedPos(0)]; }
}` } }] }, {}] })
  scripts['root']!.start()
  scripts['root']!.grantPermissions(128)
  const click = { ...owner.position }
  linkset.press(1)
  owner.position = { x: 118, y: 48, z: 1997.25 }
  linkset.advanceTime(200)
  owner.position = { x: 120, y: 48, z: 1997.25 }
  linkset.release()
  linkset.advanceTime(100)
  expect(scripts['root']!.global('ends')).toEqual([click, { x: 120, y: 48, z: 1997.25 }])
})

it('keeps the click values in the touch events of an SLua click left stuck by a dropped touch_end', async () => {
  // In-world (Aditi, SLua Tideland, 2026-12-22): a quick click ran touch_start, which slept 5 s.
  // A second click, held 1 s while the avatar walked, was let go in the sleep; on waking the
  // handler removed the touch_end handler and added it again. The stuck click's touch events
  // read where the avatar was at the second click's press.
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  const owner = world.addAvatar({ key: OWNER, username: 'owner', region: 'SLua Tideland', position: { x: 116, y: 48, z: 1997.25 } })
  const { linkset, scripts } = await loadLinkset({ world, owner: OWNER, region: 'SLua Tideland', position: { x: 114, y: 51, z: 1997.5 },
    prims: [{ scripts: [{ name: 'probe', language: 'slua' as const, source: { source: `ts, tt = 0, 0
last = nil
local function hEnd(d) end
LLEvents:on("touch_end", hEnd)
LLEvents:on("touch", function(d) tt += 1 last = d[1]:getPos() end)
LLEvents:on("touch_start", function(d)
  ts += 1
  if ts == 1 then ll.Sleep(5) LLEvents:off("touch_end", hEnd) LLEvents:on("touch_end", hEnd) end
end)` } }] }] })
  const s = scripts['probe']!
  s.start()
  linkset.press(0)
  linkset.release()
  linkset.advanceTime(300)
  owner.position = { x: 117.25, y: 48, z: 1997.25 }
  linkset.press(0)
  linkset.advanceTime(500)
  owner.position = { x: 120.5, y: 48, z: 1997.25 }
  linkset.advanceTime(500)
  linkset.release()
  linkset.advanceTime(5_000)
  const before = s.global('tt') as number
  linkset.advanceTime(1_000)
  expect(s.global('tt')).toBeGreaterThan(before)
  expect(s.global('last')).toEqual({ x: 117.25, y: 48, z: 1997.25 })
})

it('gives avatar touches made through World the avatar rotation and velocity', async () => {
  const { world, owner, linkset, script } = await fixture('LSL')
  expect(world.attemptAvatarTouch(owner, linkset.prims[0]!).status).toBe('touched')
  expect(read(script).slice(1, 4)).toEqual([owner.position, owner.rotation, owner.velocity])
})
