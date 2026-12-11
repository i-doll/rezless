import { describe, it, expect } from 'vitest'
import { addScript, InventoryType, loadLinkset, loadScript, makeInventoryItem, World } from '../src/index.js'

const LSL = `float r; default { state_entry() { r = llFrand(1.0); } }`
const SLUA = `ll.OwnerSay(tostring(ll.Frand(1)))`

async function seatPair(source: string, language: 'lsl' | 'slua' = 'lsl', randomSeed?: number) {
  const script = { source: { source }, name: 'seat', language, ...(randomSeed === undefined ? {} : { randomSeed }) }
  const { prims } = await loadLinkset({ prims: [{ key: '11111111-1111-1111-1111-111111111111', scripts: [script] }, { key: '22222222-2222-2222-2222-222222222222' }] })
  prims[0]!.scripts[0]!.start()
  await addScript(prims[1]!, script)
  return prims.map((p) => p.scripts[0]!)
}

async function rezTwice(randomSeed?: number) {
  const world = new World()
  world.addRegion('r', { x: 0, y: 0 })
  const payload = { name: 'payload', source: { source: `float r; default { on_rez(integer p) { r = llFrand(1.0); } }` }, ...(randomSeed === undefined ? {} : { randomSeed }) }
  const object = (await loadLinkset({ prims: [{ name: 'payload', scripts: [payload] }] })).linkset
  const rezzer = await loadLinkset({
    world, region: 'r', owner: '44444444-4444-4444-4444-444444444444', position: { x: 100, y: 100, z: 30 },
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
  return rezzed.map((l) => l.prims[0]!.scripts[0]!.global('r'))
}

const draws = (scripts: Awaited<ReturnType<typeof seatPair>>) =>
  scripts.map((s) => (s.language === 'slua' ? s.chat.map((c) => c.text)[0] : s.global('r')))

describe('default random seed', () => {
  it('gives copies of one LSL script in different prims different llFrand values', async () => {
    const [a, b] = draws(await seatPair(LSL))
    expect(a).not.toBe(b)
  })

  it('gives copies of one SLua script in different prims different ll.Frand values', async () => {
    const [a, b] = draws(await seatPair(SLUA, 'slua'))
    expect(a).not.toBe(b)
  })

  it('seeds from the inventory name a script has at its first draw', async () => {
    const { prims } = await loadLinkset({ prims: [{ key: '66666666-6666-6666-6666-666666666666', scripts: [{ name: 'seat', source: { source: LSL } }] }] })
    prims[0]!.renameInventory('seat', 'seat 2')
    await addScript(prims[0]!, { name: 'seat', source: { source: LSL } })
    prims[0]!.scripts[0]!.start()
    const [a, b] = prims[0]!.scripts.map((s) => s.global('r'))
    expect(a).not.toBe(b)
  })

  it('draws the same values on every run of the same setup', async () => {
    expect(draws(await seatPair(LSL))).toEqual(draws(await seatPair(LSL)))
    expect(draws(await seatPair(SLUA, 'slua'))).toEqual(draws(await seatPair(SLUA, 'slua')))
    const one = await loadScript({ source: LSL })
    one.start()
    const again = await loadScript({ source: LSL })
    again.start()
    expect(again.global('r')).toBe(one.global('r'))
  })

  it('keeps an explicit randomSeed: scripts given the same seed draw the same values', async () => {
    const [a, b] = draws(await seatPair(LSL, 'lsl', 42))
    expect(a).toBe(b)
    const [c, d] = draws(await seatPair(SLUA, 'slua', 42))
    expect(c).toBe(d)
    const s = await loadScript({ source: LSL, randomSeed: 42 })
    s.start()
    expect(s.global('r')).toBe(a)
  })

  it('gives objects rezzed from one inventory item different llFrand values', async () => {
    const [a, b] = await rezTwice()
    expect(a).not.toBe(b)
    expect(await rezTwice()).toEqual([a, b])
  })

  it('keeps an explicit randomSeed across rez: rezzed copies draw the same values', async () => {
    const [a, b] = await rezTwice(42)
    expect(a).toBe(b)
  })
})
