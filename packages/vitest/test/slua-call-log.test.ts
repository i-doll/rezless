import { describe, it, expect } from 'vitest'
import { BUILTIN_SPECS, type BuiltinSpec, type LslValue } from '@rezless/vm'
import { loadScript, makeInventoryItem, InventoryType } from '../src/index.js'

const NOTECARD = makeInventoryItem({ name: 'n', type: InventoryType.NOTECARD, key: '11111111-0000-4000-8000-000000000001', notecardLines: ['one', 'two'] })

async function slua(source: string) {
  const s = await loadScript({ source, filename: 'a.luau', language: 'slua' })
  s.host.addInventory(NOTECARD)
  return s
}

describe('SLua: the call log holds the arguments the script passed', () => {
  it('logs a 1-based ll index as written, while a mock gets the 0-based LSL index', async () => {
    const s = await slua('ll.GetNotecardLine("n", 1)')
    const seen: LslValue[] = []
    s.mock('llGetNotecardLine', (_ctx, args) => {
      seen.push(args[1]!)
      return '00000000-0000-0000-0000-000000000000'
    })
    s.start()
    expect(seen).toEqual([0])
    expect(s.callsOf('llGetNotecardLine').map((c) => c.args)).toEqual([['n', 1]])
  })

  it('logs the 1-based indexes when the real builtin answers', async () => {
    const s = await slua('ll.Say(1, ll.GetSubString("abcdef", 2, 4))')
    s.start()
    expect(s.chat.map((c) => c.text)).toEqual(['bcd'])
    expect(s.callsOf('llGetSubString').map((c) => c.args)).toEqual([['abcdef', 2, 4]])
  })

  it('logs a negative index unchanged', async () => {
    const s = await slua('ll.Say(1, ll.GetSubString("abcdef", -3, -1))')
    s.start()
    expect(s.chat.map((c) => c.text)).toEqual(['def'])
    expect(s.callsOf('llGetSubString').map((c) => c.args)).toEqual([['abcdef', -3, -1]])
  })

  it('logs a list function index as written', async () => {
    const s = await slua('ll.Say(1, ll.DumpList2String(ll.List2ListSlice({"a", "b", "c", "d"}, 2, 3, 1, 1), ","))')
    s.start()
    expect(s.chat.map((c) => c.text)).toEqual(['b,c'])
    expect(s.callsOf('llList2ListSlice').map((c) => c.args)).toEqual([[['a', 'b', 'c', 'd'], 2, 3, 1, 1]])
  })

  it('logs an ll.Detected* index as written', async () => {
    const s = await slua(`LLEvents:on("touch_start", function()
      ll.Say(1, ll.DetectedName(2))
    end)`)
    s.start()
    s.fire('touch_start', { num_detected: 2, detected: [{ key: 'k1', name: 'Alice' }, { key: 'k2', name: 'Bob' }] })
    expect(s.chat.map((c) => c.text)).toEqual(['Bob'])
    expect(s.callsOf('llDetectedName').map((c) => c.args)).toEqual([[2]])
  })

  it('logs llcompat indexes as LSL takes them', async () => {
    const s = await slua('ll.Say(1, llcompat.GetSubString("abcdef", 1, 3))\nllcompat.GetNotecardLine("n", 0)')
    s.start()
    expect(s.chat.map((c) => c.text)).toEqual(['bcd'])
    expect(s.callsOf('llGetSubString').map((c) => c.args)).toEqual([['abcdef', 1, 3]])
    expect(s.callsOf('llGetNotecardLine').map((c) => c.args)).toEqual([['n', 0]])
  })
})

const LUA_ARG: Record<string, string> = {
  integer: '0',
  float: '0',
  string: '""',
  key: '""',
  list: '{}',
  vector: 'vector(0, 0, 0)',
  rotation: 'quaternion(0, 0, 0, 1)',
}

const INDEXED = (Object.values(BUILTIN_SPECS) as BuiltinSpec[]).filter((spec) => spec.slua?.indexParams?.length && !spec.slua.removed)

describe('SLua: every function with a 1-based index', () => {
  it.each(INDEXED.map((spec) => [spec.name, spec] as const))('%s logs the index as written and mocks get it 0-based', async (name, spec) => {
    const indexes = new Set(spec.slua!.indexParams)
    const args = spec.params.map((p, i) => (indexes.has(i) ? String(i + 2) : LUA_ARG[p.type]!))
    const s = await slua(`ll.${name.slice(2)}(${args.join(', ')})`)
    const seen: LslValue[][] = []
    s.mock(name, (_ctx, a) => {
      seen.push([...a])
      return undefined
    })
    s.start()
    const logged = s.callsOf(name).map((c) => [...spec.slua!.indexParams!].map((i) => c.args[i]))
    const mocked = seen.map((a) => [...spec.slua!.indexParams!].map((i) => a[i]))
    // SLua answers its own ll functions (the list family among them) without the host, so those log nothing.
    expect(logged).toEqual(mocked.map((m) => m.map((v) => (v as number) + 1)))
    expect(mocked).toEqual(logged.length ? [[...spec.slua!.indexParams!].map((i) => i + 1)] : [])
  })
})

describe('LSL: the call log', () => {
  it('logs the 0-based notecard index the script passed', async () => {
    const s = await loadScript({ source: 'default { state_entry() { llGetNotecardLine("n", 0); } }' })
    s.host.addInventory(NOTECARD)
    s.start()
    expect(s.callsOf('llGetNotecardLine').map((c) => c.args)).toEqual([['n', 0]])
  })
})
