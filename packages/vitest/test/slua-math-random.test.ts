import { describe, expect, it } from 'vitest'
import { InventoryType, loadLinkset, makeInventoryItem, World } from '../src/index.js'

// Measured on the Aditi beta grid (SLua Tideland, 2026-12-11) with an SLua script that
// says three math.random() values when it starts, on a "draw" command, after
// math.randomseed(42) or math.randomseed(0), and in on_rez. Two copies sat in one prim
// and one in a second prim.
//
// In-world: every copy started with a different sequence; math.randomseed(42) gave each
// copy different values, and calling it again in the same script gave new ones, so it
// makes nothing repeatable; each reset started a script on new values; an object taken
// into inventory and rezzed twice from that one item drew different values in each copy.

const SOURCE = `local function draw()
  local t = {}
  for i = 1, 3 do t[i] = string.format("%.17g", math.random()) end
  return table.concat(t, " ")
end
ll.OwnerSay("start " .. draw())
LLEvents:on("link_message", function(s, n, m, id)
  if m == "seed" then math.randomseed(42) end
  ll.OwnerSay(m .. " " .. draw())
end)
LLEvents:on("on_rez", function(p) ll.OwnerSay("rez " .. draw()) end)`

const NULL = '00000000-0000-0000-0000-000000000000'

type Seeded = { randomSeed?: number }

async function threeCopies(seed: Seeded = {}) {
  const script = (name: string) => ({ name, language: 'slua' as const, source: { source: SOURCE }, ...seed })
  const o = await loadLinkset({
    prims: [
      { key: '11111111-1111-1111-1111-111111111111', scripts: [script('a'), script('b')] },
      { key: '22222222-2222-2222-2222-222222222222', scripts: [script('c')] },
    ],
  })
  const scripts = [o.prims[0]!.scripts[0]!, o.prims[0]!.scripts[1]!, o.prims[1]!.scripts[0]!]
  for (const s of scripts) s.start()
  return scripts
}

const said = (s: { chat: ReadonlyArray<{ text: string }> }, what: string) =>
  s.chat.filter((c) => c.text.startsWith(`${what} `)).map((c) => c.text.slice(what.length + 1))

const command = (s: Awaited<ReturnType<typeof threeCopies>>[number], m: string) =>
  s.fire('link_message', { sender_num: 1, num: 0, str: m, id: NULL })

async function rezTwice(seed: Seeded = {}) {
  const world = new World()
  world.addRegion('r', { x: 0, y: 0 })
  const payload = { name: 'payload', language: 'slua' as const, source: { source: SOURCE }, ...seed }
  const object = (await loadLinkset({ prims: [{ name: 'payload', scripts: [payload] }] })).linkset
  const rezzer = await loadLinkset({
    world, region: 'r', position: { x: 100, y: 100, z: 30 },
    prims: [{
      key: '55555555-5555-5555-5555-555555555555',
      inventory: [makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT, object })],
      scripts: [{ name: 'rezzer', source: { source: `default { state_entry() {
        llRezObject("payload", llGetPos() + <1, 0, 0>, ZERO_VECTOR, ZERO_ROTATION, 1);
        llRezObject("payload", llGetPos() + <2, 0, 0>, ZERO_VECTOR, ZERO_ROTATION, 2); } }` } }],
    }],
  })
  rezzer.scripts['rezzer']!.start()
  rezzer.scripts['rezzer']!.advanceTime(1000)
  const rezzed = world.linksets.filter((l) => l !== rezzer.linkset)
  expect(rezzed).toHaveLength(2)
  const draws = rezzed.map((l) => said(l.prims[0]!.scripts[0]!, 'rez')[0])
  for (const d of draws) expect(d).toMatch(/^[\d.e-]+ [\d.e-]+ [\d.e-]+$/)
  return draws
}

describe('SLua math.random', () => {
  it('starts copies of a script, in one prim or two, on different sequences', async () => {
    const starts = (await threeCopies()).map((s) => said(s, 'start')[0])
    expect(new Set(starts).size).toBe(3)
  })

  it('ignores math.randomseed: seeding again gives new values, and copies still differ', async () => {
    const scripts = await threeCopies()
    for (const s of scripts) {
      command(s, 'seed')
      command(s, 'seed')
    }
    const seeded = scripts.map((s) => said(s, 'seed'))
    for (const [first, second] of seeded) expect(first).not.toBe(second)
    expect(new Set(seeded.map(([first]) => first)).size).toBe(3)
  })

  it('starts a reset script on a new sequence', async () => {
    const [s] = await threeCopies()
    s!.reset()
    s!.reset()
    const starts = said(s!, 'start')
    expect(starts).toHaveLength(3)
    expect(new Set(starts).size).toBe(3)
  })

  it('gives objects rezzed from one inventory item different sequences', async () => {
    const [a, b] = await rezTwice()
    expect(a).not.toBe(b)
  })

  it('draws the same values on every run of the same setup', async () => {
    const run = async () => (await threeCopies()).map((s) => said(s, 'start')[0])
    expect(await run()).toEqual(await run())
    expect(await rezTwice()).toEqual(await rezTwice())
  })

  it('starts scripts given the same randomSeed on the same sequence', async () => {
    const starts = (await threeCopies({ randomSeed: 42 })).map((s) => said(s, 'start')[0])
    expect(new Set(starts).size).toBe(1)
    const [a, b] = await rezTwice({ randomSeed: 42 })
    expect(a).toBe(b)
    const other = (await threeCopies({ randomSeed: 43 })).map((s) => said(s, 'start')[0])
    expect(other[0]).not.toBe(starts[0])
  })
})
