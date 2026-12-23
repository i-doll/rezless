import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadLinkset, loadScript, World } from '../src/index.js'
import { SluaEngine, savedStarts } from '../../vm/src/slua/engine.js'
import type { SluaHost } from '../../vm/src/slua/engine.js'

// The second and later starts of an SLua source with the same settings begin from
// the VM's memory as it stood after the first one compiled it.

const slua = (source: string, options: Record<string, unknown> = {}) =>
  loadScript({ source, language: 'slua', filename: 'test.luau', coverage: false, ...options })

const texts = (s: { chat: ReadonlyArray<{ text: string }> }) => s.chat.map((c) => c.text)

const budget = savedStarts.maxBytes
beforeEach(() => savedStarts.clear())
afterEach(() => {
  savedStarts.maxBytes = budget
  vi.restoreAllMocks()
})

describe('saved SLua starts', () => {
  it('compiles a source once for worlds that start at 0 and once for worlds that start later', async () => {
    const source = 'll.OwnerSay("hi " .. ll.GetScriptName())'
    const a = await slua(source, { filename: 'a.luau' })
    const b = await slua(source, { filename: 'b.luau' })
    expect(savedStarts.compiles).toBe(1)
    for (const startUnixTime of [1_000_000_000, 1_700_000_000]) {
      const world = new World({ startUnixTime })
      world.addRegion('r', { x: 0, y: 0 })
      const o = await loadLinkset({
        world, region: 'r', position: { x: 10, y: 10, z: 30 },
        prims: [{ scripts: [{ name: 'c', language: 'slua', source: { source } }] }],
      })
      o.scripts['c']!.start()
      expect(texts(o.scripts['c']!)).toEqual(['hi c'])
    }
    a.start()
    b.start()
    expect([...texts(a), ...texts(b)]).toEqual(['hi a', 'hi b'])
    // SLua paces its first garbage collection differently when the VM starts in a clock's first millisecond.
    expect(savedStarts.compiles).toBe(2)
  })

  it('keeps a saved copy for each source, coverage, rule-list and memory-limit setting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rez = `ll.RezObjectWithParams("payload", {REZ_POS, ll.GetPos(), false, true, REZ_VEL, vector(10, 0, 0), REZ_FLAGS, 1})`
    const big = 'local t = {}\nfor i = 1, 4000 do t[i] = string.rep("x", 40) .. i end\nll.OwnerSay("done")'
    // Each setting's first script compiles; its second starts from the copy that setting saved.
    for (let round = 0; round < 2; round++) {
      const compiles = savedStarts.compiles
      const plain = await slua('ll.OwnerSay("one")')
      const other = await slua('ll.OwnerSay("two")')
      const covered = await slua('ll.OwnerSay("one")', { coverage: true })
      const warnings = () => vi.mocked(console.warn).mock.calls.map((c) => String(c[0]))
      const before = warnings().length
      await slua(rez, { swallowedRules: 'allow' })
      expect(warnings().length).toBe(before)
      await slua(rez)
      const unlimited = await slua(big)
      const limited = await slua(big, { memoryLimit: true })
      expect(savedStarts.compiles - compiles).toBe(round === 0 ? 7 : 0)

      plain.start()
      other.start()
      expect([...texts(plain), ...texts(other)]).toEqual(['one', 'two'])
      expect(plain.coverage).toBeNull()
      covered.start()
      expect(covered.coverage!.statements.map((s) => s.hits)).toEqual([1])
      expect(warnings().slice(before)).toEqual([
        'test.luau:1: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      ])
      unlimited.start()
      expect(texts(unlimited)).toEqual(['done'])
      expect(() => limited.start()).toThrow('not enough memory')
    }
  })

  it('gives scripts started from one copy their own globals, tables, handlers, timers, random state, memory and coverage', async () => {
    const source = `count = 0
shared = {}
local function report(what)
  ll.OwnerSay(what .. " " .. count .. " " .. #shared .. " " .. ll.GetUsedMemory() .. " " .. math.random(1, 1000000))
end
LLEvents:on("link_message", function(_, _, str)
  if str == "grow" then
    count += 1
    table.insert(shared, string.rep("x", 1000))
    LLEvents:on("touch_start", function() ll.OwnerSay("touched") end)
    LLTimers:every(1, function() ll.OwnerSay("tick") end)
  end
  report(str)
end)`
    const a = await slua(source, { coverage: true, randomSeed: 5 })
    const b = await slua(source, { coverage: true, randomSeed: 5 })
    expect(savedStarts.compiles).toBe(1)
    const message = (s: typeof a, str: string) => s.fire('link_message', { sender_num: 1, num: 0, str, id: '' })
    a.start()
    message(a, 'report')
    message(a, 'grow')
    message(a, 'grow')
    a.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'A' }] })
    a.advanceTime(1000)
    b.start()
    message(b, 'report')
    b.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'A' }] })
    b.advanceTime(1000)
    expect(texts(a)).toContain('touched')
    expect(texts(a)).toContain('tick')
    expect(texts(b)).toEqual([texts(a)[0]])
    const grows = (s: typeof a) => s.coverage!.statements.filter((st) => st.line === 9).map((st) => st.hits)
    expect(grows(a)).toEqual([2])
    expect(grows(b)).toEqual([0])
  })

  it('reads the clock, date, random numbers and memory as a fresh compile does, in worlds that start at other times', async () => {
    const source = `local weak = setmetatable({}, {__mode = "v"})
local keep = {}
local function churn(n)
  for i = 1, n do
    local t = {i, tostring(i)}
    weak[i] = t
    if i % 7 == 0 then keep[#keep + 1] = t end
  end
end
local function report(what)
  local alive = 0
  for _ in weak do alive += 1 end
  ll.OwnerSay(table.concat({what, os.time(), os.date("!%Y-%m-%d %H:%M:%S"), ll.GetUnixTime(), ll.GetTimestamp(),
    ll.GetTime(), os.clock(), math.random(), ll.GetUsedMemory(), gcinfo(), alive}, " "))
end
churn(3000)
report("start")
LLTimers:once(2.5, function() churn(20000) report("later") end)`
    const run = async (startUnixTime: number, delay: number) => {
      const s = await slua(source, { startUnixTime, randomSeed: 9 })
      s.advanceTime(delay)
      s.start()
      s.advanceTime(3000)
      return texts(s)
    }
    // ll.GetUsedMemory, gcinfo and the tables left in the weak table, as a script compiled for itself read them
    // before saved copies: they follow the garbage collector, which paces itself by the clock.
    const memory = (said: string[]) => said.map((t) => t.split(' ').slice(-3).join(' '))
    const before = {
      zero: ['218289 213.1728515625 1668', '942069 919.9892578125 7009'],
      later: ['218289 213.1728515625 1668', '950399 928.1240234375 7107'],
      delayed: ['140337 137.0478515625 740', '1550328 1513.9921875 13418'],
      // The VM reads a time before 1970 as a time far in the future.
      beforeEpoch: ['218289 213.1728515625 1668', '986335 963.2177734375 7530'],
      justBeforeEpoch: ['218289 213.1728515625 1668', '914340 892.91015625 6682'],
    }
    for (const [startUnixTime, delay, expected] of [
      [0, 0, before.zero], [1_000_000_000, 0, before.later], [1_766_000_000, 0, before.later],
      [0, 1500, before.delayed], [1_766_000_000, 1500, before.delayed],
      [-100, 0, before.beforeEpoch], [-0.0005, 0, before.justBeforeEpoch],
    ] as const) {
      // The copy comes from a world that started at another time, on the same side of its first millisecond.
      savedStarts.clear()
      await run(startUnixTime === 0 ? 0.0005 : 1_234_567_890.75, 300)
      const copied = await run(startUnixTime, delay)
      expect(savedStarts.compiles).toBe(1)
      savedStarts.clear()
      const fresh = await run(startUnixTime, delay)
      expect(copied).toEqual(fresh)
      expect(memory(fresh)).toEqual(expected)
    }
    expect((await run(1_766_000_000, 0))[0]).toMatch(/^start 1766000000 2025-12-17 19:33:20 1766000000 2025-12-17T19:33:20.000000Z 0 0 /)
  })

  it('leaves no time from the world that compiled a copy in the VM memory of a script started from it', () => {
    const host = (unixTime: number) => ({ unixTime: () => unixTime, clock: () => 0 }) as unknown as SluaHost
    const memory = (e: SluaEngine) => new Uint8Array((e as unknown as { x: { memory: { buffer: ArrayBuffer } } }).x.memory.buffer)
    const small = 'local t = {}\nfor i = 1, 100 do t[i] = tostring(i) end'
    // Compiling this one grows the VM's memory.
    const large = Array.from({ length: 1500 }, (_, i) => `local function f${i}(a) local t = {a, ${i}} return a * ${i} + #t end`)
      .map((f, i) => (i % 150 === 0 ? 'do\n' : '') + f + (i % 150 === 149 ? '\nend' : '')).join('\n')
    for (const [source, compiled, started] of [[small, 1_000_000_000.25, 1_766_000_000.5], [small, 0.0004, 0], [large, 5, 1_766_000_000]] as const) {
      savedStarts.clear()
      new SluaEngine(host(compiled), 'a', source, true)
      const copied = new SluaEngine(host(started), 'a', source, true)
      savedStarts.clear()
      const fresh = new SluaEngine(host(started), 'a', source, true)
      expect(memory(fresh).byteLength > 4 * 2 ** 20).toBe(source === large)
      // math.random's state is seeded from the time when the VM starts, and the script seeds it again before any code runs.
      copied.seedRandom(3)
      fresh.seedRandom(3)
      expect(Buffer.from(memory(copied)).equals(Buffer.from(memory(fresh)))).toBe(true)
    }
  })

  it('reports the same compile error each time, naming the script that failed', async () => {
    const source = 'll.OwnerSay("fine")\nlocal x = = 1'
    const failure = async (filename: string) => {
      try {
        await slua(source, { filename })
      } catch (e) {
        return e
      }
      throw new Error('compiled')
    }
    const first = await failure('a.luau')
    const second = await failure('b.luau')
    const third = await failure('a.luau')
    expect(savedStarts.compiles).toBe(1)
    savedStarts.clear()
    const fresh = await failure('b.luau')
    expect(String(first)).toMatch(/^SluaCompileError: a\.luau:2: /)
    expect(String(second)).toBe(String(fresh))
    expect(String(second)).toBe(String(first).replace('a.luau', 'b.luau'))
    expect(String(third)).toBe(String(first))
  })

  it('keeps saved copies within a memory budget, dropping the least recently started', async () => {
    await slua('x = 1')
    const one = savedStarts.bytes
    await slua('x = 2')
    const each = savedStarts.bytes - one
    expect(each).toBeGreaterThan(0)
    // Room for the VM set-up and two sources.
    savedStarts.maxBytes = one + each * 1.5
    await slua('x = 1')
    await slua('x = 3')
    expect(savedStarts.compiles).toBe(3)
    expect(savedStarts.bytes).toBeLessThanOrEqual(savedStarts.maxBytes)
    // x = 2 went least recently, so only it compiles again.
    await slua('x = 1')
    await slua('x = 3')
    expect(savedStarts.compiles).toBe(3)
    await slua('x = 2')
    expect(savedStarts.compiles).toBe(4)
  })

  it('counts the sources it keeps against the budget, those that failed to compile included', async () => {
    const failing = (n: number) => `${'-- padding\n'.repeat(20_000)}local x${n} = = 1`
    await expect(slua(failing(0))).rejects.toThrow()
    const one = savedStarts.bytes
    await expect(slua(failing(1))).rejects.toThrow()
    const each = savedStarts.bytes - one
    expect(each).toBeGreaterThan(failing(1).length * 2)
    // Room for the VM set-up and three sources.
    savedStarts.maxBytes = one + each * 2.5
    for (let n = 2; n < 10; n++) await expect(slua(failing(n))).rejects.toThrow()
    expect(savedStarts.compiles).toBe(10)
    expect(savedStarts.bytes).toBeLessThanOrEqual(savedStarts.maxBytes)
    await expect(slua(failing(0))).rejects.toThrow()
    expect(savedStarts.compiles).toBe(11)
  })

  it('restarts a script from the top on reset, from the saved copy', async () => {
    const s = await slua(`n = (n or 0) + 1
ll.OwnerSay("start " .. n)
LLEvents:on("touch_start", function() ll.ResetScript() end)`)
    s.start()
    s.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'A' }] })
    s.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'A' }] })
    expect(texts(s)).toEqual(['start 1', 'start 1', 'start 1'])
    // A reset doesn't look for rule lists again, so it saves a copy of its own once.
    expect(savedStarts.compiles).toBe(2)
  })
})
