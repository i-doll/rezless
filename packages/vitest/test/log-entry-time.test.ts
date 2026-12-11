import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript, World } from '../src/index.js'

const OWNER = '00000000-0000-0000-0000-00000000000a'
const DEBUG_CHANNEL = 2147483647

describe('time on log entries', () => {
  it('stamps each chat entry with the virtual time it was said', async () => {
    const s = await loadScript({
      source: `default { touch_start(integer n) { llSay(0, "tick"); } }`,
      owner: OWNER,
    })
    s.start()
    const start = s.now
    s.linkset.touch(0)
    s.advanceTime(1000)
    s.linkset.touch(0)
    expect(s.chat.map(e => e.text)).toEqual(['tick', 'tick'])
    expect(s.chat[0]!.time).toBe(start)
    expect(s.chat[1]!.time - s.chat[0]!.time).toBe(1000)
  })

  it('shows a sleep as a gap between chat entries', async () => {
    const s = await loadScript({
      source: `default { state_entry() { llSay(0, "a"); llSleep(2.0); llSay(0, "b"); llOwnerSay("c"); } }`,
      owner: OWNER,
    })
    s.start()
    s.advanceTime(3000)
    const [a, b, c] = s.chat
    expect(b!.time - a!.time).toBe(2000)
    expect(c!.time).toBe(b!.time)
  })

  it('stamps SLua chat and print at the time they were said', async () => {
    const s = await loadScript({
      source: `ll.Say(0, "a")\nll.Sleep(2.0)\nll.Say(0, "b")\nprint("c")\n`,
      language: 'slua',
      filename: 'p.luau',
      owner: OWNER,
    })
    s.start()
    s.advanceTime(3000)
    const [a, b, c] = s.chat
    expect([a!.text, b!.text, c!.text]).toEqual(['a', 'b', 'c'])
    expect(b!.time - a!.time).toBe(2000)
    expect(c!.time).toBe(b!.time)
  })

  it('stamps dialog entries', async () => {
    const s = await loadScript({
      source: `default { touch_start(integer n) { llDialog(llGetOwner(), "Pick", ["A"], -5); llTextBox(llGetOwner(), "Say", -6); } }`,
      owner: OWNER,
    })
    s.start()
    s.advanceTime(500)
    const at = s.now
    s.linkset.touch(0)
    // https://wiki.secondlife.com/wiki/LlDialog: the call sleeps the script 1.0 s, so the text box comes a second later.
    expect(s.dialogs.map(d => d.time)).toEqual([at, at + 1000])
  })

  it('stamps linked-message entries per script and linkset-wide', async () => {
    const { scripts, linkset } = await loadLinkset({
      prims: [
        {
          name: 'root',
          scripts: [{ name: 'tx', source: { source: `default { touch_start(integer n) { llMessageLinked(LINK_SET, 7, "hi", ""); } }` } }],
        },
      ],
    })
    scripts['tx']!.start()
    linkset.advanceTime(250)
    const at = linkset.clock.now
    linkset.touch(0)
    expect(scripts['tx']!.linkedMessages).toEqual([{ target: -1, num: 7, str: 'hi', id: '', time: at }])
    expect(linkset.linkedMessages).toEqual([{ target: -1, num: 7, str: 'hi', id: '', time: at }])
  })

  it('orders chat from linksets of one world by time', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const load = async (name: string) => {
      const { scripts } = await loadLinkset({
        world,
        region: 'home',
        prims: [{ name, scripts: [{ name, source: { source: `default { touch_start(integer n) { llSay(0, "${name}"); } }` } }] }],
      })
      scripts[name]!.start()
      return scripts[name]!
    }
    const first = await load('first')
    const second = await load('second')
    second.linkset.touch(0)
    second.advanceTime(400)
    first.linkset.touch(0)
    const merged = [...first.chat, ...second.chat].sort((x, y) => x.time - y.time)
    expect(merged.map(e => e.text)).toEqual(['second', 'first'])
    expect(first.chat[0]!.time - second.chat[0]!.time).toBe(400)
  })

  it('stamps DEBUG_CHANNEL errors', async () => {
    const s = await loadScript({
      source: `default { touch_start(integer n) { llDialog(llGetOwner(), "", [], -5); } }`,
      owner: OWNER,
    })
    s.start()
    s.advanceTime(700)
    const at = s.now
    s.linkset.touch(0)
    const debug = s.chat.filter(e => e.channel === DEBUG_CHANNEL)
    expect(debug).toHaveLength(1)
    expect(debug[0]!.time).toBe(at)
  })

  it('stamps run-time error chat', async () => {
    const s = await loadScript({
      source: `default { touch_start(integer n) { integer z; llOwnerSay((string)(1 / z)); } }`,
      owner: OWNER,
    })
    s.start()
    s.advanceTime(900)
    expect(() => s.fire('touch_start', { num_detected: 1 })).toThrow('Math Error')
    const debug = s.chat.filter(e => e.channel === DEBUG_CHANNEL)
    expect(debug).toHaveLength(2)
    for (const e of debug) expect(e.time).toBe(s.now)
  })
})
