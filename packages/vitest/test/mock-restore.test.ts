import { describe, expect, it } from 'vitest'
import { loadLinkset, ScriptError, World } from '../src/index.js'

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

  // SLua answers ll.GetTime and the memory functions itself; callOriginal reaches SLua's answer.
  it('reads SLua\'s own clock for llGetTime', async () => {
    const { scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'll.Sleep(1) t = ll.GetTime()' } }] }] })
    scripts.s!.mock('llGetTime', (ctx) => (ctx.callOriginal() as number) + 100)
    scripts.s!.start()
    expect(scripts.s!.global('t')).toBeCloseTo(101, 1)
  })

  it('reaches SLua\'s own memory functions with the arguments it is given', async () => {
    const { scripts } = await loadLinkset({
      prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'set = llcompat.SetMemoryLimit(64000) limit = ll.GetMemoryLimit() used = ll.GetUsedMemory()' } }] }],
    })
    scripts.s!.mock('llSetMemoryLimit', (ctx) => ctx.callOriginal(32000))
    scripts.s!.mock('llGetUsedMemory', (ctx) => ctx.callOriginal())
    scripts.s!.start()
    expect([scripts.s!.global('set'), scripts.s!.global('limit')]).toEqual([1, 32000])
    expect(scripts.s!.global('used')).toBeGreaterThan(0)
  })
})
