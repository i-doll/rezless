import { describe, expect, it } from 'vitest'
import { loadLinkset, ScriptError, SluaRuntimeError, World } from '../src/index.js'
import type { CallContext, LslValue, Vector } from '../src/index.js'

type Language = 'lsl' | 'slua'

// Each script reads the region's time dilation once when it starts, and again at each reset.
const READ: Record<Language, string> = {
  lsl: `float td; float before; float after;
    default { state_entry() { before = llGetTime(); td = llGetRegionTimeDilation(); after = llGetTime(); } }`,
  slua: `before = ll.GetTime()
    local ok, v = pcall(ll.GetRegionTimeDilation)
    after = ll.GetTime()
    td = if ok then v else -1`,
}

async function reader(language: Language) {
  const world = new World()
  world.addRegion('Laggy', { x: 256000, y: 256000 }, { timeDilation: 0.5 })
  const { scripts } = await loadLinkset({
    world,
    region: 'Laggy',
    prims: [{ scripts: [{ name: 's', language, source: { source: READ[language] } }] }],
  })
  return scripts.s!
}

const returned = (s: Awaited<ReturnType<typeof reader>>) => s.callsOf('llGetRegionTimeDilation').map((c) => c.returned)

describe.each(['lsl', 'slua'] as const)('restoring a mock (%s)', (language) => {
  it('raises an error once and then answers with the region\'s time dilation', async () => {
    const s = await reader(language)
    let failed = false
    s.mock('llGetRegionTimeDilation', (ctx) => {
      if (failed) return ctx.callOriginal()
      failed = true
      throw new ScriptError('stalled')
    })
    s.start()
    if (language === 'lsl') {
      expect(s.crashed).toBe(true)
      s.reset()
    } else {
      expect(s.global('td')).toBe(-1)
      s.reset()
    }
    expect(s.global('td')).toBe(0.5)
    expect(returned(s)).toEqual([0.5])
  })

  it('holds the script busy in a mock and returns the real value', async () => {
    const s = await reader(language)
    s.mock('llGetRegionTimeDilation', (ctx) => {
      ctx.busy(5000)
      return ctx.callOriginal()
    })
    s.start()
    expect(s.global('td')).toBe(0.5)
    expect((s.global('after') as number) - (s.global('before') as number)).toBeCloseTo(5, 1)
  })

  it('reaches the real builtin again after unmock', async () => {
    const s = await reader(language)
    s.mock('llGetRegionTimeDilation', () => 0.25)
    s.start()
    s.unmock('llGetRegionTimeDilation')
    s.reset()
    expect(s.global('td')).toBe(0.5)
    expect(returned(s)).toEqual([0.25, 0.5])
  })

  it('reaches the real builtin again after the restore function runs', async () => {
    const s = await reader(language)
    const restore = s.mock('llGetRegionTimeDilation', () => 0.25)
    s.start()
    restore()
    s.reset()
    expect(returned(s)).toEqual([0.25, 0.5])
  })

  it('keeps a newer mock when an older mock\'s restore function runs', async () => {
    const s = await reader(language)
    const restore = s.mock('llGetRegionTimeDilation', () => 0.25)
    s.mock('llGetRegionTimeDilation', () => 0.75)
    restore()
    s.start()
    expect(returned(s)).toEqual([0.75])
  })

  it('keeps a newer mock of the same function when an older restore function runs', async () => {
    const s = await reader(language)
    const impl = () => 0.25
    const restore = s.mock('llGetRegionTimeDilation', impl)
    s.mock('llGetRegionTimeDilation', impl)
    restore()
    s.start()
    expect(returned(s)).toEqual([0.25])
  })

  it('does nothing when unmocking a function that has no mock', async () => {
    const s = await reader(language)
    s.unmock('llGetRegionTimeDilation')
    s.start()
    expect(returned(s)).toEqual([0.5])
  })
})

describe('callOriginal', () => {
  it('passes the arguments it is given instead of the call\'s', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 'a', source: { source: 'integer n; default { state_entry() { n = llAbs(3); } }' } }] }],
    })
    scripts.a!.mock('llAbs', (ctx) => ctx.callOriginal(-7))
    scripts.a!.start()
    expect(scripts.a!.global('n')).toBe(7)
    expect(scripts.a!.callsOf('llAbs')).toEqual([{ name: 'llAbs', args: [3], returned: 7 }])
  })

  it.each(['lsl', 'slua'] as const)('sleeps as the original does (%s)', async (language) => {
    const source = language === 'lsl'
      ? 'float t; default { state_entry() { llSleep(2.0); t = llGetTime(); } }'
      : 'll.Sleep(2) t = ll.GetTime()'
    const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language, source: { source } }] }] })
    scripts.s!.mock('llSleep', (ctx) => ctx.callOriginal())
    scripts.s!.start()
    expect(scripts.s!.global('t')).toBeCloseTo(2, 1)
  })

  it('runs the stub a mock replaced', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', source: { source: 'integer n = 5; default { state_entry() { n = llGetEnv("x") == ""; } }' } }] }],
    })
    scripts.s!.mock('llGetEnv', (ctx) => ctx.callOriginal())
    scripts.s!.start()
    expect(scripts.s!.global('n')).toBe(1)
  })

  it('raises the run-time error the original raises', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', source: { source: 'integer n; default { state_entry() { while (n < 70) { llListen(n, "", NULL_KEY, ""); ++n; } } }' } }] }],
    })
    scripts.s!.mock('llListen', (ctx) => ctx.callOriginal())
    expect(() => scripts.s!.start()).toThrow(/Too Many Listens/)
    expect(scripts.s!.global('n')).toBe(65)
  })

  // SLua answers ll.GetTime and the memory functions itself; callOriginal reaches SLua's answer.
  it('reads SLua\'s own clock, to the microsecond, for llGetTime', async () => {
    const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'll.Sleep(0.5) t = ll.GetTime()' } }] }] })
    scripts.s!.mock('llGetTime', (ctx) => ctx.callOriginal())
    scripts.s!.start()
    // The sleep ends on the 23rd frame, at 23/45 s.
    expect(scripts.s!.global('t')).toBe(0.511111)
  })

  it('reaches SLua\'s own memory functions with the arguments it is given', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'set = llcompat.SetMemoryLimit(64000) limit = ll.GetMemoryLimit() used = ll.GetUsedMemory()' } }] }],
    })
    // SLua takes a limit up to 128 KiB, where LSL stops at 64 KiB.
    scripts.s!.mock('llSetMemoryLimit', (ctx) => ctx.callOriginal(100000))
    scripts.s!.mock('llGetUsedMemory', (ctx) => ctx.callOriginal())
    scripts.s!.start()
    expect([scripts.s!.global('set'), scripts.s!.global('limit')]).toEqual([1, 100000])
    expect(scripts.s!.global('used')).toBeGreaterThan(0)
  })

  it('raises an error when a mock calls SLua\'s own function after its call has ended', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'n = ll.GetListLength({1, 2}) ll.OwnerSay("x")' } }] }],
    })
    let saved: CallContext | undefined
    scripts.s!.mock('llGetListLength', (ctx) => {
      saved = ctx
      return 0
    })
    scripts.s!.mock('llOwnerSay', () => saved!.callOriginal())
    expect(() => scripts.s!.start()).toThrow(/only run SLua's own function while its mock answers the call/)
  })
})

// SLua answers its list functions itself, and reads numbers in a list differently from
// rezless's versions: a whole number stays a float and a fraction keeps its 64 bits. Each
// input gives a different answer from rezless's version, except where noted.
const LIST_CALLS = [
  // How many elements a list has doesn't depend on how they are read.
  'll.GetListLength({2, 2.5})',
  'll.DumpList2String({2, 2.5}, ",")',
  'll.List2String({2, 2.5}, 1)',
  'll.List2Integer({-0.5}, 1)',
  'll.List2Float({2.1}, 1)',
  'll.List2Key({"2"}, 1)',
  // A vector or quaternion keeps its 32-bit components either way.
  'll.List2Vector({vector(2.1, 0, 0)}, 1)',
  'll.List2Rot({quaternion(0, 0, 2.1, 1)}, 1)',
  'll.GetListEntryType({2, 2.5}, 1)',
  'll.List2List({ll.GetListEntryType({2}, 1)}, 1, 1)',
  'll.List2List({2.1, 3}, 1, 2)',
  'll.DeleteSubList({2.1, 3}, 2, 2)',
  'll.ListInsertList({2.1}, {3}, 1)',
  'll.ListReplaceList({2.1}, {3}, 2, 2)',
  'llcompat.DumpList2String({2, 2.5}, ",")',
  'llcompat.List2String({2, 2.5}, 0)',
  'llcompat.GetListEntryType({2, 2.5}, 0)',
  'llcompat.List2List({2.1, 3}, 0, 1)',
]

/** What a value is, as the script sees it: its type and text, for each element of a table. */
const SHOW = `local function show(v)
  if type(v) == "table" then
    local parts = {}
    for i, e in v do parts[i] = typeof(e) .. ":" .. tostring(e) end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return typeof(v) .. ":" .. tostring(v)
end
`

async function listCall(call: string) {
  const { scripts } = await loadLinkset({
    prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: `${SHOW}out = show(${call})` } }] }],
  })
  return scripts.s!
}

const fnName = (call: string) => `ll${call.slice(call.indexOf('.') + 1, call.indexOf('('))}`

describe('callOriginal for SLua\'s own list functions', () => {
  it.each(LIST_CALLS)('answers %s as SLua does', async (call) => {
    const direct = await listCall(call)
    direct.start()
    const mocked = await listCall(call)
    mocked.mock(fnName(call), (ctx) => ctx.callOriginal())
    mocked.start()
    expect(mocked.global('out')).toBe(direct.global('out'))
    expect(mocked.callsOf(fnName(call))).toHaveLength(1)
  })

  it('reads a whole number in a list as a float, where the mock is given an integer', async () => {
    const s = await listCall('ll.DumpList2String({2, 2.5}, ",")')
    let given: unknown
    s.mock('llDumpList2String', (ctx, args) => {
      given = args[0]
      return ctx.callOriginal()
    })
    s.start()
    expect(given).toEqual([2, 2.5])
    expect(s.global('out')).toBe('string:2.000000,2.500000')
  })

  it('passes the arguments it is given as a script would, with LSL\'s 0-based index', async () => {
    const s = await listCall('ll.List2String({"a"}, 1)')
    s.mock('llList2String', (ctx) => ctx.callOriginal([2, 2.5], 0))
    s.start()
    expect(s.global('out')).toBe('string:2.000000')
    expect(s.callsOf('llList2String')).toEqual([{ name: 'llList2String', args: [['a'], 1], returned: '2.000000' }])
  })

  it('passes a negative index unchanged', async () => {
    const s = await listCall('ll.List2String({"a"}, 1)')
    s.mock('llList2String', (ctx) => ctx.callOriginal([2, 2.5], -1))
    s.start()
    expect(s.global('out')).toBe('string:2.500000')
  })

  it('passes an llcompat index as it is', async () => {
    const s = await listCall('llcompat.List2String({"a"}, 0)')
    s.mock('llList2String', (ctx) => ctx.callOriginal([2, 2.5], 1))
    s.start()
    expect(s.global('out')).toBe('string:2.500000')
  })

  it('answers a mock that changes SLua\'s answer with the mock\'s', async () => {
    const s = await listCall('ll.GetListEntryType({2, 2.5}, 1)')
    s.mock('llGetListEntryType', (ctx) => (ctx.callOriginal() as number) + 1)
    s.start()
    expect(s.global('out')).toBe('number:3')
  })

  it('answers with SLua\'s answer as the mock changed it', async () => {
    const list = await listCall('ll.List2List({2.1, 3}, 1, 2)')
    list.mock('llList2List', (ctx) => {
      const answer = ctx.callOriginal() as LslValue[]
      answer.push('x')
      return answer
    })
    list.start()
    expect(list.global('out')).toBe('{number:2.1,number:3,string:x}')
    const vector = await listCall('ll.List2Vector({vector(1, 2, 3)}, 1)')
    vector.mock('llList2Vector', (ctx) => {
      const answer = ctx.callOriginal() as Vector
      answer.x = 9
      return answer
    })
    vector.start()
    expect(vector.global('out')).toBe('vector:<9, 2, 3>')
  })

  it('answers with an earlier answer of SLua\'s as SLua gave it', async () => {
    const s = await listCall('ll.List2Float({0}, 1)')
    s.mock('llList2Float', (ctx) => {
      const first = ctx.callOriginal([2.1], 0)
      ctx.callOriginal([3.1], 0)
      return first
    })
    s.start()
    expect(s.global('out')).toBe('number:2.1')
  })

  it('raises an error when a mock runs another call\'s original', async () => {
    const s = await listCall('ll.List2String({"a"}, ll.GetListLength({1}))')
    let saved: CallContext | undefined
    s.mock('llGetListLength', (ctx) => {
      saved = ctx
      return 1
    })
    s.mock('llList2String', () => saved!.callOriginal())
    expect(() => s.start()).toThrow(/only run SLua's own function while its mock answers the call/)
  })

  it('raises the error SLua\'s own function raises, which the script can catch', async () => {
    const source = `local ok, e = pcall(function()
  return ll.DumpList2String({1, true}, ",")
end) out = e`
    const run = async (mock: boolean) => {
      const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language: 'slua', source: { source } }] }] })
      if (mock) scripts.s!.mock('llDumpList2String', (ctx) => ctx.callOriginal())
      scripts.s!.start()
      return scripts.s!.global('out')
    }
    expect(await run(true)).toBe('lua_script:2: non-LSL value in list')
    expect(await run(false)).toBe('lua_script:2: non-LSL value in list')
  })

  it('stops the script with SLua\'s own error when nothing catches it', async () => {
    const run = async (mock: boolean) => {
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'out = ll.DumpList2String({1, true}, ",")' } }] }],
      })
      if (mock) scripts.s!.mock('llDumpList2String', (ctx) => ctx.callOriginal())
      let error: unknown
      try {
        scripts.s!.start()
      } catch (e) {
        error = e
      }
      return { error, crashed: scripts.s!.crashed }
    }
    const mocked = await run(true)
    expect(mocked.error).toBeInstanceOf(SluaRuntimeError)
    expect((mocked.error as Error).message).toBe('lua_script:1: non-LSL value in list')
    expect((mocked.error as Error).cause).toBeUndefined()
    expect(mocked).toEqual(await run(false))
  })

  it('lets a mock catch SLua\'s own error and answer instead', async () => {
    const s = await listCall('ll.DumpList2String({1, true}, ",")')
    s.mock('llDumpList2String', (ctx) => {
      try {
        return ctx.callOriginal()
      } catch {
        return ctx.callOriginal([1], ',')
      }
    })
    s.start()
    expect(s.global('out')).toBe('string:1.000000')
  })

  it('raises an earlier error of SLua\'s again as SLua raised it', async () => {
    const source = `local ok, e = pcall(function()
  return ll.DumpList2String({1, true}, ",")
end) out = e`
    const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language: 'slua', source: { source } }] }] })
    scripts.s!.mock('llDumpList2String', (ctx) => {
      let first: unknown
      try {
        ctx.callOriginal()
      } catch (e) {
        first = e
      }
      ctx.callOriginal([1], ',')
      throw first
    })
    scripts.s!.start()
    expect(scripts.s!.global('out')).toBe('lua_script:2: non-LSL value in list')
  })

  it('runs out of memory while passing a mock\'s arguments as SLua does', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'out = ll.GetListLength({1})' }, memoryLimit: true }] }],
    })
    scripts.s!.mock('llGetListLength', (ctx) => ctx.callOriginal(Array(20000).fill('x'.repeat(40))))
    let error: unknown
    try {
      scripts.s!.start()
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(SluaRuntimeError)
    expect(error).toMatchObject({ message: 'not enough memory', outOfMemory: true })
    expect(scripts.s!.crashed).toBe(true)
  })

  it('runs out of memory as SLua\'s own function does', async () => {
    const source = 'local r = {1} for i = 1, 30 do r = ll.ListInsertList(r, r, 1) end'
    const run = async (mock: boolean) => {
      const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language: 'slua', source: { source }, memoryLimit: true }] }] })
      if (mock) scripts.s!.mock('llListInsertList', (ctx) => ctx.callOriginal())
      try {
        scripts.s!.start()
      } catch (e) {
        return e
      }
      return undefined
    }
    const mocked = await run(true)
    expect(mocked).toBeInstanceOf(SluaRuntimeError)
    expect(mocked).toMatchObject({ message: 'not enough memory', outOfMemory: true })
    expect(mocked).toEqual(await run(false))
  })

  it('takes a call with more arguments than the function reads', async () => {
    const extra = Array.from({ length: 200 }, (_, i) => i).join(', ')
    const s = await listCall(`ll.List2String({1, 2, 3}, 1, ${extra})`)
    s.mock('llList2String', (ctx) => {
      for (let i = 0; i < 100; i++) ctx.callOriginal()
      return ctx.callOriginal()
    })
    s.start()
    expect(s.global('out')).toBe('string:1.000000')
  })

  it.each([
    ['ll.List2List', [1, 2], '{number:2.5,number:3}'],
    ['ll.List2List', [-2, -1], '{number:2.5,number:3}'],
    ['ll.DeleteSubList', [0, -2], '{number:3}'],
    ['ll.ListReplaceList', [1, -1], '{number:2,number:7}'],
  ] as const)('passes both indexes it is given to %s(%j)', async (fn, [a, b], expected) => {
    const call = fn === 'll.ListReplaceList' ? `${fn}({0}, {7}, 1, 1)` : `${fn}({0}, 1, 1)`
    const s = await listCall(call)
    s.mock(fnName(call), (ctx) =>
      fn === 'll.ListReplaceList' ? ctx.callOriginal([2, 2.5, 3], [7], a, b) : ctx.callOriginal([2, 2.5, 3], a, b),
    )
    s.start()
    const direct = await listCall(
      fn === 'll.ListReplaceList'
        ? `${fn}({2, 2.5, 3}, {7}, ${a >= 0 ? a + 1 : a}, ${b >= 0 ? b + 1 : b})`
        : `${fn}({2, 2.5, 3}, ${a >= 0 ? a + 1 : a}, ${b >= 0 ? b + 1 : b})`,
    )
    direct.start()
    expect(s.global('out')).toBe(expected)
    expect(direct.global('out')).toBe(expected)
  })
})
