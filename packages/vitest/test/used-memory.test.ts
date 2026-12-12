import { describe, it, expect } from 'vitest'
import { loadScript } from '../src/index.js'
import { Script } from '@rezless/vm'

// script.usedMemory reads the same count llGetUsedMemory returns at that moment.
// https://wiki.secondlife.com/wiki/LlGetUsedMemory

const slua = (source: string) => loadScript({ source, language: 'slua', filename: 'test.luau' })
const last = (s: { chat: ReadonlyArray<{ text: string }> }) => s.chat.at(-1)!.text
const touch = (s: { fire(event: string, payload: object): unknown }) =>
  s.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'A' }] })

describe('script.usedMemory', () => {
  it('matches llGetUsedMemory in an LSL script', async () => {
    const s = await loadScript({
      source: 'default { state_entry() { integer a = llGetUsedMemory(); llGetTime(); integer b = llGetUsedMemory(); llOwnerSay((string)a + " " + (string)b); } }',
    })
    let seen = -1
    s.mock('llGetTime', () => {
      seen = s.usedMemory
      return 0
    })
    s.start()
    const [a, b] = last(s).split(' ').map(Number)
    expect(a).toBe(b)
    expect(seen).toBe(a)
  })

  it('matches ll.GetUsedMemory in an SLua script', async () => {
    const s = await slua(`
      local a = ll.GetUsedMemory()
      ll.GetTime()
      local b = ll.GetUsedMemory()
      ll.OwnerSay(a .. " " .. b)
    `)
    let seen = -1
    s.mock('llGetTime', () => {
      seen = s.usedMemory
      return 0
    })
    s.start()
    const [a, b] = last(s).split(' ').map(Number)
    expect(a).toBe(b)
    expect(seen).toBe(a)
  })

  it('can be read right after loading, before any event runs', async () => {
    const lsl = await loadScript({ source: 'default { state_entry() { llOwnerSay((string)llGetUsedMemory()); } }' })
    const before = lsl.usedMemory
    expect(before).toBeGreaterThan(0)
    lsl.start()
    expect(last(lsl)).toBe(String(before))

    const s = Script.fromSlua('local x = 1', { filename: 'a.luau' })
    expect(s.usedMemory).toBeGreaterThan(0)
    expect(s.calls).toEqual([])
  })

  it('grows when an SLua script builds a large table', async () => {
    const s = await slua(`
      big = {}
      LLEvents:on("touch_start", function()
        for i = 1, 5000 do big[i] = "entry " .. i end
      end)
    `)
    s.start()
    const before = s.usedMemory
    touch(s)
    expect(s.usedMemory).toBeGreaterThan(before + 50000)
  })

  it.each([
    ['LSL', () => loadScript({
      source: 'default { state_entry() { llScriptProfiler(PROFILE_SCRIPT_MEMORY); } touch_start(integer n) { llOwnerSay((string)llGetSPMaxMemory()); } }',
    })],
    ['SLua', () => slua(`
      ll.ScriptProfiler(PROFILE_SCRIPT_MEMORY)
      LLEvents:on("touch_start", function() ll.OwnerSay(tostring(ll.GetSPMaxMemory())) end)
    `)],
  ])('leaves the call log and the profiler peak of an %s script unchanged', async (_, load) => {
    const [read, untouched] = [await load(), await load()]
    for (const s of [read, untouched]) s.start()
    const calls = read.calls.length
    for (let i = 0; i < 5; i++) void read.usedMemory
    expect(read.calls.length).toBe(calls)
    for (const s of [read, untouched]) touch(s)
    expect(last(read)).toBe(last(untouched))
  })
})
