import { describe, expect, it } from 'vitest'
import { loadLinkset, loadScript, ScriptError, World } from '../src/index.js'

// A ScriptError from a mock takes the paths Second Life's own errors take.
// In-world: an ll call that rejects its arguments raised a Lua error at the
// call site that pcall caught (slua-arguments.test.ts), and uncaught it
// crashed the script with "Script run-time error" then "runtime error" on
// DEBUG_CHANNEL (run-time-errors.test.ts) (Aditi, SLua Tideland, 2026-11-13).

const DEBUG_CHANNEL = 2147483647

const slua = (source: string) => loadScript({ source, filename: 'm.luau', language: 'slua' })
const debug = (s: Awaited<ReturnType<typeof loadScript>>) => s.chat.filter((c) => c.channel === DEBUG_CHANNEL).map((c) => c.text)

describe('ScriptError thrown by a mock', () => {
  it('is a Lua error that pcall catches at the call site', async () => {
    const s = await slua('print(pcall(function() return ll.GetTime() end))\nll.OwnerSay("after")')
    s.mock('llGetTime', () => {
      throw new ScriptError('boom')
    })
    s.start()
    expect(s.printed).toEqual(['false\tlua_script:1: boom'])
    expect(s).toHaveSaid(0, 'after')
    expect(s.crashed).toBe(false)
  })

  it("runs xpcall's handler with the message", async () => {
    const s = await slua('xpcall(function() ll.OwnerSay(ll.GetRegionName()) end, function(e) print("handled " .. e) end)')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('no region')
    })
    s.start()
    expect(s.printed).toEqual(['handled lua_script:1: no region'])
  })

  it('raises the same error from llcompat', async () => {
    const s = await slua('print(pcall(function() return llcompat.GetRegionName() end))')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('compat boom')
    })
    s.start()
    expect(s.printed).toEqual(['false\tlua_script:1: compat boom'])
  })

  it('crashes an SLua script when nothing catches it, and later events do not run', async () => {
    const s = await slua(`
      LLEvents:on("touch_start", function() ll.OwnerSay(ll.GetRegionName()) end)
      LLEvents:on("link_message", function() ll.OwnerSay("link") end)
    `)
    s.mock('llGetRegionName', () => {
      throw new ScriptError('uncaught boom')
    })
    s.start()
    s.fire('touch_start', { num_detected: 1 })
    expect(debug(s)[0]).toBe('Object [script:m] Script run-time error')
    expect(debug(s)[1]).toMatch(/^lua_script:2: uncaught boom\n/)
    expect(s.crashed).toBe(true)
    s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    expect(s.chat.filter((c) => c.text === 'link')).toEqual([])
  })

  it('crashes an LSL script with a run-time error that says the message', async () => {
    const s = await loadScript({
      source: `default {
        touch_start(integer n) { llOwnerSay(llGetRegionName()); llOwnerSay("after"); }
        link_message(integer s, integer n, string m, key k) { llOwnerSay("link"); }
      }`,
      filename: 'm.lsl',
    })
    s.mock('llGetRegionName', () => {
      throw new ScriptError('lsl boom')
    })
    s.start()
    s.fire('touch_start', { num_detected: 1 })
    expect(debug(s)).toEqual(['Object [script:m] Script run-time error', 'lsl boom'])
    expect(s.crashed).toBe(true)
    expect(s.chat.filter((c) => c.text === 'after' || c.text === 'link')).toEqual([])
    s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    expect(s.chat.filter((c) => c.text === 'link')).toEqual([])
  })

  it('crashes an SLua script from start() without throwing', async () => {
    const s = await slua('ll.OwnerSay("before")\nll.GetRegionName()\nll.OwnerSay("after")')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('top boom')
    })
    s.start()
    expect(s.chat.filter((c) => c.channel === 0).map((c) => c.text)).toEqual(['before'])
    expect(debug(s)[0]).toBe('Object [script:m] Script run-time error')
    expect(debug(s)[1]).toMatch(/^lua_script:2: top boom\n/)
    expect(s.crashed).toBe(true)
  })

  it('crashes an SLua script that catches the error and raises it again', async () => {
    const s = await slua('local ok, e = pcall(ll.GetRegionName)\nerror(e)')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('again')
    })
    s.start()
    expect(debug(s)[1]).toMatch(/again\n/)
    expect(s.crashed).toBe(true)
  })

  it('crashes an SLua script that raises an earlier caught error again after a later one', async () => {
    const s = await slua('local ok, e = pcall(ll.GetRegionName)\npcall(ll.GetTime)\nerror(e)')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('first')
    })
    s.mock('llGetTime', () => {
      throw new ScriptError('second')
    })
    s.start()
    expect(debug(s)[1]).toMatch(/first\n/)
    expect(s.crashed).toBe(true)
  })

  it('crashes an SLua script that raises a caught error again in a later event', async () => {
    const s = await slua('local _, saved = pcall(ll.GetRegionName)\nLLEvents:on("touch_start", function() error(saved) end)')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('boom')
    })
    s.start()
    s.fire('touch_start', { num_detected: 1 })
    expect(debug(s)[1]).toMatch(/boom\n/)
    expect(s.crashed).toBe(true)
  })

  it('crashes a copy of an SLua script that raises a caught error again', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', prims: [{ scripts: [{ name: 'a', language: 'slua', source: { source: 'local _, saved = pcall(ll.GetRegionName)\nLLEvents:on("touch_start", function() error(saved) end)' } }] }] })
    const a = scripts['a']!
    a.mock('llGetRegionName', () => {
      throw new ScriptError('boom')
    })
    a.start()
    const copy = linkset.copy({ world, region: 'home' }).allScripts()[0]!
    copy.fire('touch_start', { num_detected: 1 })
    expect(debug(copy)[1]).toMatch(/boom\n/)
    expect(copy.crashed).toBe(true)
  })

  it('crashes an SLua script on a message holding a NUL', async () => {
    const s = await slua('ll.GetRegionName()')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('a\0b')
    })
    s.start()
    expect(s.crashed).toBe(true)
    expect(debug(s)).toEqual(['Object [script:m] Script run-time error', 'lua_script:1: a\0b\n[C] function GetRegionName\nlua_script:1\n'])
  })

  it('still throws for an SLua error of its own whose text ends in a caught one', async () => {
    const s = await slua('pcall(ll.GetRegionName)\nerror("independent: boom")')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('boom')
    })
    expect(() => s.start()).toThrow(/independent: boom/)
    expect(s.crashed).toBe(true)
  })

  it('still throws for the same text raised by the script on another line', async () => {
    const s = await slua('pcall(function() return ll.GetRegionName() end)\nerror("boom")')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('boom')
    })
    expect(() => s.start()).toThrow(/lua_script:2: boom/)
  })

  it('still throws for an SLua error of its own after one it caught', async () => {
    const s = await slua('pcall(ll.GetRegionName)\nerror("its own")')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('caught')
    })
    expect(() => s.start()).toThrow(/its own/)
    expect(s.crashed).toBe(true)
  })

  it('crashes an LSL script from start() without throwing', async () => {
    const s = await loadScript({ source: 'default { state_entry() { llOwnerSay("before"); llGetRegionName(); llOwnerSay("after"); } }', filename: 'm.lsl' })
    s.mock('llGetRegionName', () => {
      throw new ScriptError('entry boom')
    })
    s.start()
    expect(s.chat.filter((c) => c.channel === 0).map((c) => c.text)).toEqual(['before'])
    expect(debug(s)).toEqual(['Object [script:m] Script run-time error', 'entry boom'])
    expect(s.crashed).toBe(true)
  })

  it('crashes the script again when the same instance is thrown after a reset', async () => {
    const s = await loadScript({ source: 'default { touch_start(integer n) { llGetRegionName(); } }', filename: 'm.lsl' })
    const fault = new ScriptError('again')
    s.mock('llGetRegionName', () => {
      throw fault
    })
    s.start()
    s.fire('touch_start', { num_detected: 1 })
    s.reset()
    s.fire('touch_start', { num_detected: 1 })
    expect(debug(s)).toEqual(['Object [script:m] Script run-time error', 'again', 'Object [script:m] Script run-time error', 'again'])
    expect(s.crashed).toBe(true)
  })

  it('does not keep a script running past llDie', async () => {
    const s = await slua('ll.Die()\nprint(pcall(function() return ll.GetRegionName() end))\nprint("still running")')
    s.mock('llGetRegionName', () => {
      throw new ScriptError('dying')
    })
    s.start()
    expect(s.dead).toBe(true)
    expect(s.printed).toEqual([])
    const lsl = await loadScript({ source: 'default { state_entry() { llDie(); llGetRegionName(); llOwnerSay("after"); } }', filename: 'm.lsl' })
    lsl.mock('llGetRegionName', () => {
      throw new ScriptError('dying')
    })
    lsl.start()
    expect(lsl.dead).toBe(true)
    expect(lsl.crashed).toBe(false)
    expect(debug(lsl)).toEqual([])
  })

  it('leaves any other exception escaping into the test', async () => {
    const s = await loadScript({ source: 'default { state_entry() { llGetRegionName(); } }', filename: 'm.lsl' })
    s.mock('llGetRegionName', () => {
      throw new Error('plain')
    })
    expect(() => s.start()).toThrow('plain')
    expect(s.crashed).toBe(false)
    expect(debug(s)).toEqual([])
  })
})
