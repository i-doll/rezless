import { describe, it, expect } from 'vitest'
import { addScript, loadLinkset, loadScript } from '../src/index.js'

const LSL = `float r; default { state_entry() { r = llFrand(1.0); } }`
const SLUA = `ll.OwnerSay(tostring(ll.Frand(1)))`

async function seatPair(source: string, language: 'lsl' | 'slua' = 'lsl', randomSeed?: number) {
  const script = { source: { source }, name: 'seat', language, ...(randomSeed === undefined ? {} : { randomSeed }) }
  const { prims } = await loadLinkset({ prims: [{ key: '11111111-1111-1111-1111-111111111111', scripts: [script] }, { key: '22222222-2222-2222-2222-222222222222' }] })
  prims[0]!.scripts[0]!.start()
  await addScript(prims[1]!, script)
  return prims.map((p) => p.scripts[0]!)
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
})
