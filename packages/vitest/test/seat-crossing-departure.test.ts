import { describe, expect, it } from 'vitest'
import { AGENT_ON_OBJECT, AGENT_SITTING, PRIM_POSITION } from '@rezless/vm'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlName2Key
// https://wiki.secondlife.com/wiki/LlGetAgentList
// https://wiki.secondlife.com/wiki/LlGetObjectDetails
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
//
// In-world (Aditi, the SLua estate, 2026-12-14, LSL and SLua readers): a reader stayed in SLua
// Tideland and read the avatar every 0.1 s, noting each change. The avatar left three times on a
// seat moved with llSetRegionPos (into SLua Mesa to the west and on into SLua Yardang, the
// diagonal region; into SLua Tombolo to the north) and twice on foot over Mesa's border, then on
// into Yardang, flying the last stretch.
// - Seated or on foot, the reads matched. Over the border into Mesa or Tombolo the avatar left
//   llGetAgentList, llGetAgentInfo read 0 and llGetAgentSize ZERO_VECTOR, while llName2Key, the
//   names and OBJECT_POS (followed into the next region) went on.
// - On the seat, one sample right after the crossing still listed the avatar and read
//   llGetAgentInfo with AGENT_SITTING but without AGENT_ON_OBJECT, as a teleport's "Init" does.
// - After it moved on into Yardang, OBJECT_POS stopped following it; the names and OBJECT_POS went
//   about 50 s after that, as after a teleport, and llName2Key returned the key to the end of every
//   watch. Where OBJECT_POS stopped varied (in Yardang for the seat, once in Mesa on foot);
//   rezless stops it at the crossing into the region beyond the neighbours.
// rezless crosses 50 ms after a scripted move past the edge (region-crossing.test.ts).
const CROSSING_DELAY_MS = 50
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const LSL = `
  key o; list out; vector p; list more;
  default {
    state_entry() { o = llGetOwner(); }
    link_message(integer s, integer n, string m, key id) {
      list d = llGetObjectDetails(o, [OBJECT_POS]);
      out = [llName2Key("owner resident") == o, llListFindList(llGetAgentList(AGENT_LIST_REGION, []), [o]) != -1,
        llGetAgentInfo(o), llKey2Name(o) != "", llGetAgentSize(o) != ZERO_VECTOR, llGetListLength(d)];
      p = llList2Vector(d, 0);
      more = [llGetAnimation(o), llList2String(llGetAttachedList(o), 0), llGetAgentLanguage(o)];
    }
  }`

const SLUA = `
  o = ll.GetOwner()
  out = {}
  p = ZERO_VECTOR
  more = {}
  LLEvents:on("link_message", function(s, n, m, id)
    local d = ll.GetObjectDetails(o, {OBJECT_POS})
    local found = ll.ListFindList(ll.GetAgentList(AGENT_LIST_REGION, {}), {o})
    out = {ll.Name2Key("owner resident") == o and 1 or 0, (found ~= nil and found >= 0) and 1 or 0,
      ll.GetAgentInfo(o), ll.Key2Name(o) ~= "" and 1 or 0, ll.GetAgentSize(o) ~= ZERO_VECTOR and 1 or 0, #d}
    p = d[1] or ZERO_VECTOR
    more = {ll.GetAnimation(o), tostring(ll.GetAttachedList(o)[1]), ll.GetAgentLanguage(o)}
  end)`

const LANGUAGES = [['LSL', LSL, undefined], ['SLua', SLUA, 'slua' as const]] as const

const list = (value: unknown) => (Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)).map(Number)

async function fixture(source: string, language?: 'slua', readerRegion = 'SLua Tideland', readerAt = { x: 118, y: 52, z: 1998 }) {
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  world.addRegion('SLua Tombolo', { x: 40960, y: 23552 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  world.addRegion('SLua Yardang', { x: 40704, y: 23552 })
  const avatar = world.addAvatar({ region: 'SLua Tideland', key: OWNER, name: 'owner Resident', username: 'owner.resident',
    position: { x: 118, y: 48, z: 1997 }, size: { x: 0.45, y: 0.6, z: 1.65 } })
  const reader = await loadLinkset({ world, region: readerRegion, owner: OWNER, position: readerAt,
    prims: [{ scripts: [{ name: 'reader', source: { source }, ...(language ? { language } : {}) }] }] })
  const script = reader.scripts['reader']!
  script.start()
  const seat = await loadLinkset({ world, region: 'SLua Tideland', owner: OWNER, position: { x: 3, y: 46, z: 1998.5 },
    prims: [{ name: 'seat' }] })
  const advance = (ms: number) => reader.linkset.advanceTime(ms)
  advance(100)
  const read = () => {
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    advance(0)
    return list(script.global('out'))
  }
  const position = () => script.global('p') as { x: number, y: number, z: number }
  const more = () => Object.values(script.global('more') as Record<string, unknown>).map(String)
  const worn = await loadLinkset({ world, region: 'SLua Tideland', owner: OWNER, position: { x: 118, y: 48, z: 1997 }, prims: [{ name: 'worn' }] })
  worn.linkset.attachToAvatar(OWNER, 5)
  avatar.language = 'en'
  return { world, avatar, seat: seat.linkset, advance, read, position, more, worn: worn.linkset.prims[0]!.key }
}

describe('an avatar a seat carries out of the region', () => {
  const place = (seat: { prims: { setPrimParam(rule: number, value: unknown[], link: number): void }[] }, x: number, y: number) =>
    seat.prims[0]!.setPrimParam(PRIM_POSITION, [{ x, y, z: 1998.5 }], 0)

  it.each(LANGUAGES)('%s: reads as a teleport leaving for a moment, then as in the next region', async (_, source, language) => {
    const f = await fixture(source, language)
    expect(f.world.sitAvatar(f.avatar, f.seat.prims[0]!)).toBe(true)
    f.advance(1000)
    const seated = f.avatar.info
    expect(seated & (AGENT_SITTING | AGENT_ON_OBJECT)).toBe(AGENT_SITTING | AGENT_ON_OBJECT)
    place(f.seat, -2, 46)
    f.seat.advanceTime(CROSSING_DELAY_MS)
    expect(f.seat.region).toBe('SLua Mesa')
    expect(f.read()).toEqual([1, 1, seated & ~AGENT_ON_OBJECT, 1, 1, 1])
    expect(f.position().x).toBeCloseTo(-2)
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    place(f.seat, 248, 46)
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    expect(f.position().x).toBeCloseTo(-8)
  })

  it.each(LANGUAGES)('%s: on past the neighbours keeps the names, then only the key', async (_, source, language) => {
    const f = await fixture(source, language)
    expect(f.world.sitAvatar(f.avatar, f.seat.prims[0]!)).toBe(true)
    f.advance(1000)
    f.seat.moveToRegion('SLua Mesa', { x: 254, y: 46, z: 1998.5 })
    f.advance(25_000)
    f.seat.moveToRegion('SLua Yardang', { x: 254, y: 2, z: 1998.5 })
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    // In-world OBJECT_POS stopped following somewhere on the way; deep in Yardang it held still.
    for (let step = 1; step <= 28; step++) place(f.seat, 254 - step * 7, 2 + step * 7)
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    const held = f.position()
    place(f.seat, 50, 204)
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    expect(f.position()).toEqual(held)
    f.advance(60_000)
    expect(f.read()).toEqual([1, 0, 0, 0, 0, 0])
    f.advance(300_000)
    expect(f.read()).toEqual([1, 0, 0, 0, 0, 0])
  })

  // In-world (Aditi, 2026-12-14, two more runs, LSL): a reader in Tideland read in a loop bounded by
  // llGetTime while the seat crossed into Mesa. Through the moment it still listed the avatar,
  // llGetAnimation read "Sitting", llGetAttachedList the eight worn objects and llGetAgentLanguage
  // "en", as before; then "", "NOT ON REGION" and "".
  it.each(LANGUAGES)('%s: keeps its animation, attachments and language for that moment', async (_, source, language) => {
    const f = await fixture(source, language)
    expect(f.world.sitAvatar(f.avatar, f.seat.prims[0]!)).toBe(true)
    f.advance(1000)
    f.read()
    expect(f.more()).toEqual(['Sitting', f.worn, 'en'])
    f.seat.moveToRegion('SLua Mesa', { x: 254, y: 46, z: 1998.5 })
    f.read()
    expect(f.more()).toEqual(['Sitting', f.worn, 'en'])
    f.advance(1000)
    f.read()
    expect(f.more()).toEqual(['', 'NOT ON REGION', ''])
  })

  it('keeps its animation when the next crossing leaves the region it was carried into', async () => {
    const f = await fixture(LSL, undefined, 'SLua Mesa', { x: 250, y: 46, z: 1998 })
    expect(f.world.sitAvatar(f.avatar, f.seat.prims[0]!)).toBe(true)
    f.advance(1000)
    f.seat.moveToRegion('SLua Mesa', { x: 254, y: 46, z: 1998.5 })
    f.advance(1000)
    f.seat.moveToRegion('SLua Yardang', { x: 254, y: 2, z: 1998.5 })
    f.read()
    expect(f.more()).toEqual(['Sitting', f.worn, 'en'])
  })

  it('reads the same over the northern border', async () => {
    const f = await fixture(LSL)
    expect(f.world.sitAvatar(f.avatar, f.seat.prims[0]!)).toBe(true)
    f.advance(1000)
    const seated = f.avatar.info
    f.seat.moveToRegion('SLua Tombolo', { x: 3, y: 2, z: 1998.5 })
    expect(f.read()).toEqual([1, 1, seated & ~AGENT_ON_OBJECT, 1, 1, 1])
    f.advance(1000)
    expect(f.read()).toEqual([1, 0, 0, 1, 0, 1])
    expect(f.position().y).toBeCloseTo(258)
  })
})
