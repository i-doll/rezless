import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript } from '../src/index.js'

// Measured on Aditi, SLua Tideland, 2026-12-11. Each probe was a box holding one script (LSL
// compiled to Mono, or SLua). Touching it ran the probe; a timer reported the counts a few
// seconds later. 100 events is more than a script's queue holds (64).
// https://wiki.secondlife.com/wiki/LlLinksetDataWrite, https://wiki.secondlife.com/wiki/LlMessageLinked,
// https://wiki.secondlife.com/wiki/State

type Lang = 'LSL' | 'SLua'

async function probe(lang: Lang, source: string, touches = 1) {
  const s = await loadScript({ source, ...(lang === 'SLua' && { language: 'slua' as const, filename: 'probe.luau' }) })
  s.start()
  s.advanceTime(500)
  for (let i = 0; i < touches; i++) {
    s.linkset.press(1)
    s.linkset.release()
    s.advanceTime(1200)
  }
  s.advanceTime(8000)
  return (name: string) => s.global(name)
}

const RAISE = {
  linkset_data: {
    LSL: 'integer i; for (i = 0; i < 100; ++i) llLinksetDataWrite("k" + (string)i, "v");',
    SLua: 'for i = 0, 99 do ll.LinksetDataWrite("k" .. i, "v") end',
    handler: { LSL: 'linkset_data(integer a, string k, string v) { got++; }', SLua: 'LLEvents:on("linkset_data", function(a, k, v) got += 1 end)' },
  },
  link_message: {
    LSL: 'integer i; for (i = 0; i < 100; ++i) llMessageLinked(LINK_THIS, i, "", NULL_KEY);',
    SLua: 'for i = 0, 99 do ll.MessageLinked(LINK_THIS, i, "", NULL_KEY) end',
    handler: { LSL: 'link_message(integer s, integer n, string m, key id) { got++; }', SLua: 'LLEvents:on("link_message", function(s, n, m, id) got += 1 end)' },
  },
} as const

function flood(lang: Lang, event: keyof typeof RAISE, handled: boolean) {
  const raise = RAISE[event]
  if (lang === 'LSL') return `integer got; integer changes;
default {
  touch_start(integer n) { ${raise.LSL} llSetScale(<0.6, 0.6, 0.6>); }
  ${handled ? raise.handler.LSL : ''}
  changed(integer c) { if (c & CHANGED_SCALE) changes++; }
}`
  return `got, changes = 0, 0
LLEvents:on("touch_start", function(d) ${raise.SLua} ll.SetScale(vector(0.6, 0.6, 0.6)) end)
${handled ? raise.handler.SLua : ''}
LLEvents:on("changed", function(c) if bit32.btest(c, CHANGED_SCALE) then changes += 1 end end)`
}

describe.each<Lang>(['LSL', 'SLua'])('%s events the script has no handler for', (lang) => {
  describe.each(['linkset_data', 'link_message'] as const)('%s', (event) => {
    it('take no queue slot, so an event raised after 100 of them still runs', async () => {
      // In-world: no handler, 100 raised, then llSetScale -> changed ran once (LSL and SLua).
      const got = await probe(lang, flood(lang, event, false))
      expect(got('changes')).toBe(1)
    })

    it('fill the queue when the script handles them', async () => {
      // In-world: with a handler, 100 raised, then llSetScale -> 64 ran and changed never did (LSL and SLua).
      const got = await probe(lang, flood(lang, event, true))
      expect([got('got'), got('changes')]).toEqual([64, 0])
    })
  })
})

describe('an LSL state change', () => {
  const states = (first: boolean, second: boolean) => `integer got; integer changes;
default {
  touch_start(integer n) { ${RAISE.linkset_data.LSL} state two; }
  ${first ? 'linkset_data(integer a, string k, string v) { got++; }' : ''}
}
state two {
  state_entry() { llSetScale(<0.6, 0.6, 0.6>); }
  ${second ? 'linkset_data(integer a, string k, string v) { got += 1000; }' : ''}
  changed(integer c) { if (c & CHANGED_SCALE) changes++; }
}`

  it('drops events queued in a state with a handler, even if the next state handles them too', async () => {
    // In-world: default handled linkset_data, wrote 100 keys, then changed state to one that also
    // handled it -> no linkset_data ran in either state, and the next state's changed ran.
    const got = await probe('LSL', states(true, true))
    expect([got('got'), got('changes')]).toEqual([0, 1])
  })

  it('drops events queued in a state with a handler when the next state has none', async () => {
    // In-world: the same into a state with no linkset_data handler -> changed ran.
    const got = await probe('LSL', states(true, false))
    expect([got('got'), got('changes')]).toEqual([0, 1])
  })

  it('does not deliver events raised in a state with no handler to the next state', async () => {
    // In-world: default had neither handler, wrote 5 keys and sent 5 link messages, then changed to
    // a state handling both -> none ran.
    const got = await probe('LSL', `integer data; integer messages;
default {
  touch_start(integer n) {
    integer i;
    for (i = 0; i < 5; ++i) { llLinksetDataWrite("k" + (string)i, "v"); llMessageLinked(LINK_THIS, i, "", NULL_KEY); }
    state two;
  }
}
state two {
  linkset_data(integer a, string k, string v) { data++; }
  link_message(integer s, integer n, string m, key id) { messages++; }
}`)
    expect([got('data'), got('messages')]).toEqual([0, 0])
  })
})

describe('SLua LLEvents handlers', () => {
  it('get no events raised before they were added', async () => {
    // In-world: 5 keys written and 5 link messages sent, then both handlers added in the same
    // handler -> none ran.
    const got = await probe('SLua', `data, messages = 0, 0
LLEvents:on("touch_start", function(d)
  for i = 0, 4 do ll.LinksetDataWrite("k" .. i, "v") ll.MessageLinked(LINK_THIS, i, "", NULL_KEY) end
  LLEvents:on("linkset_data", function(a, k, v) data += 1 end)
  LLEvents:on("link_message", function(s, n, m, id) messages += 1 end)
end)`)
    expect([got('data'), got('messages')]).toEqual([0, 0])
  })

  it('removed with LLEvents:off take their queued events with them, freeing the queue', async () => {
    // In-world: handler added, 100 keys written, handler removed, llSetScale, handler added again
    // -> no linkset_data ran and changed ran.
    const got = await probe('SLua', `got, changes = 0, 0
local h = function(a, k, v) got += 1 end
LLEvents:on("touch_start", function(d)
  LLEvents:on("linkset_data", h)
  ${RAISE.linkset_data.SLua}
  LLEvents:off("linkset_data", h)
  ll.SetScale(vector(0.6, 0.6, 0.6))
  LLEvents:on("linkset_data", h)
end)
LLEvents:on("changed", function(c) if bit32.btest(c, CHANGED_SCALE) then changes += 1 end end)`)
    expect([got('got'), got('changes')]).toEqual([0, 1])
  })

  it('removed with LLEvents:off drop queued link messages', async () => {
    // In-world: handler added, 3 link messages sent, handler removed and added again -> none ran.
    const got = await probe('SLua', `got = 0
local h = function(s, n, m, id) got += 1 end
LLEvents:on("touch_start", function(d)
  LLEvents:on("link_message", h)
  for i = 0, 2 do ll.MessageLinked(LINK_THIS, i, "", NULL_KEY) end
  LLEvents:off("link_message", h)
  LLEvents:on("link_message", h)
end)`)
    expect(got('got')).toBe(0)
  })

  it.each(['link_message', 'linkset_data'] as const)('added with LLEvents:once drop the rest of the queued %s when the handler fires, even if it adds itself again', async (event) => {
    // In-world: a once handler that added itself again with LLEvents:once, then 3 link messages
    // or 3 linkset data writes -> it ran once for each kind.
    const args = event === 'link_message' ? 's, n, m, id' : 'a, k, v'
    const raise = event === 'link_message'
      ? 'for i = 0, 2 do ll.MessageLinked(LINK_THIS, i, "", NULL_KEY) end'
      : 'for i = 0, 2 do ll.LinksetDataWrite("k" .. i, "v") end'
    const got = await probe('SLua', `got = 0
local h
h = function(${args}) got += 1 LLEvents:once("${event}", h) end
LLEvents:on("touch_start", function(d)
  LLEvents:once("${event}", h)
  ${raise}
end)`)
    expect(got('got')).toBe(1)
  })

  it('added with LLEvents:once leave nothing queued for a handler added later', async () => {
    // In-world: a once link_message handler, 3 link messages, then an LLEvents:on handler added
    // a second later -> one ran.
    const got = await probe('SLua', `got = 0
local h = function(s, n, m, id) got += 1 end
LLEvents:on("touch_start", function(d)
  LLEvents:once("link_message", h)
  for i = 0, 2 do ll.MessageLinked(LINK_THIS, i, "", NULL_KEY) end
  LLTimers:once(1, function() LLEvents:on("link_message", h) end)
end)`)
    expect(got('got')).toBe(1)
  })

  it('removed with LLEvents:off drop a touch held back by a sleep', async () => {
    // In-world: the first touch_start slept 3 s, a second touch came during the sleep, then the
    // handler was removed and added again -> touch_start ran once. LSL with no removal ran it twice.
    const got = await probe('SLua', `got = 0
local h
h = function(d)
  got += 1
  if got == 1 then
    ll.Sleep(3)
    LLEvents:off("touch_start", h)
    LLEvents:on("touch_start", h)
  end
end
LLEvents:on("touch_start", h)`, 2)
    expect(got('got')).toBe(1)
  })

  it('removed with LLEvents:off keep a changed raised before the removal', async () => {
    // In-world: changed handler added, llSetScale, handler removed and added again -> changed ran once.
    const got = await probe('SLua', `got = 0
local h = function(c) if bit32.btest(c, CHANGED_SCALE) then got += 1 end end
LLEvents:on("touch_start", function(d)
  LLEvents:on("changed", h)
  ll.SetScale(vector(0.6, 0.6, 0.6))
  LLEvents:off("changed", h)
  LLEvents:on("changed", h)
end)`)
    expect(got('got')).toBe(1)
  })
})

it('an LSL touch_start held back by a sleep still runs', async () => {
  // In-world: the first touch_start slept 3 s, a second touch came during the sleep -> it ran twice.
  const got = await probe('LSL', `integer got;
default { touch_start(integer n) { got++; if (got == 1) llSleep(3.0); } }`, 2)
  expect(got('got')).toBe(2)
})

describe('SLua touch and touch_end handlers removed while a click waits', () => {
  // In-world (Aditi, SLua Tideland, 2026-12-11): a quick click ran touch_start, which slept 5 s.
  // 0.1 s later a second click was held 1 s and let go, all during the sleep. On waking, the
  // handler removed one handler and added it again, then counted the events that ran.
  const source = (removed: 'touch' | 'touch_end' | '') => `ts, te, tt = 0, 0, 0
local function hEnd(d) te += 1 end
local function hTouch(d) tt += 1 end
LLEvents:on("touch_end", hEnd)
LLEvents:on("touch", hTouch)
LLEvents:on("touch_start", function(d)
  ts += 1
  if ts == 1 then
    ll.Sleep(5)
    ${removed === 'touch' ? 'LLEvents:off("touch", hTouch) LLEvents:on("touch", hTouch)' : ''}
    ${removed === 'touch_end' ? 'LLEvents:off("touch_end", hEnd) LLEvents:on("touch_end", hEnd)' : ''}
  end
end)`

  async function clicked(removed: 'touch' | 'touch_end' | '') {
    const s = await loadScript({ source: source(removed), language: 'slua', filename: 'probe.luau' })
    s.start()
    s.advanceTime(500)
    // The quick click's three events were all waiting before its touch_start began.
    const click = { num_detected: 1, detected: [{ key: s.linkset.owner, name: 'owner', touchFace: 0, linkNumber: 0 }] }
    for (const event of ['touch_start', 'touch', 'touch_end']) s.linkset.clock.schedule(s, s.linkset.clock.now, event, click)
    s.advanceTime(100)
    s.linkset.press(1)
    s.advanceTime(1100)
    s.linkset.release()
    const counts = () => [s.global('ts'), s.global('te'), s.global('tt')]
    return { s, counts }
  }

  it('run every event when no handler is removed', async () => {
    // In-world: touch_start, touch and touch_end each ran twice.
    const { s, counts } = await clicked('')
    s.advanceTime(10_000)
    expect(counts()).toEqual([2, 2, 2])
  })

  it('drop the waiting touch events when the touch handler is removed', async () => {
    // In-world: touch_start and touch_end ran twice, touch never.
    const { s, counts } = await clicked('touch')
    s.advanceTime(10_000)
    expect(counts()).toEqual([2, 2, 0])
  })

  it('drop the waiting touch_end and leave the click stuck when the touch_end handler is removed', async () => {
    // In-world: touch_end never ran, and touch kept running every frame after the wake: 178 in the
    // 4 s after it, 133 and 268 three and six seconds after it in another run. A third click 7.7 s
    // after the wake raised no touch_start and one touch_end, and touch stopped.
    const { s, counts } = await clicked('touch_end')
    s.advanceTime(6_822)
    const [, , first] = counts() as number[]
    expect(first).toBeGreaterThanOrEqual(131)
    expect(first).toBeLessThanOrEqual(135)
    s.advanceTime(3_000)
    const [, , second] = counts() as number[]
    expect(second).toBeGreaterThanOrEqual(266)
    expect(second).toBeLessThanOrEqual(270)
    expect(counts().slice(0, 2)).toEqual([2, 0])
    s.advanceTime(1_700)
    s.linkset.press(1)
    s.linkset.release()
    s.advanceTime(1_000)
    const after = counts()
    expect(after.slice(0, 2)).toEqual([2, 1])
    s.advanceTime(6_000)
    expect(counts()).toEqual(after)
  })

  // In-world (Aditi, SLua Tideland, 2026-12-11), further runs of the same probe.
  const FIVEBOT = { key: '00000000-0000-0000-0000-00000000000f', name: 'fivebot' }
  async function asleep(source: string, queuedClick = true) {
    const s = await loadScript({ source, language: 'slua', filename: 'probe.luau' })
    s.start()
    s.advanceTime(500)
    if (queuedClick) {
      const click = { num_detected: 1, detected: [{ key: s.linkset.owner, name: 'owner', touchFace: 0, linkNumber: 0 }] }
      for (const event of ['touch_start', 'touch', 'touch_end']) s.linkset.clock.schedule(s, s.linkset.clock.now, event, click)
      s.advanceTime(100)
    }
    return s
  }
  const sleeper = (after: string) => `ts, te, tt, SI, SF, TI, TF = 0, 0, 0, 0, 0, 0, 0
local function hEnd(d) te += 1 end
local function mine(i) return ll.DetectedKey(i) == ll.GetOwner() end
LLEvents:on("touch", function(d) tt += 1 for i = 1, #d do if mine(i) then TI += 1 else TF += 1 end end end)
LLEvents:on("touch_start", function(d)
  ts += 1
  for i = 1, #d do if mine(i) then SI += 1 else SF += 1 end end
  if ts == 1 then ll.Sleep(5) ${after} end
end)`
  const reAdd = 'LLEvents:off("touch_end", hEnd) LLEvents:on("touch_end", hEnd)'

  it('a LLEvents:once touch_end handler drops the touch_end waiting behind it, leaving that click stuck', async () => {
    // In-world: touch_end handled with LLEvents:once, the same two clicks, no removal -> touch_end
    // ran once and touch kept running: 133 and 267 three and six seconds after the wake. A third
    // click 7.6 s after the wake raised no touch_start, and touch stopped.
    const s = await asleep(`${sleeper('')}\nLLEvents:once("touch_end", hEnd)`)
    s.linkset.press(1)
    s.advanceTime(1100)
    s.linkset.release()
    s.advanceTime(6_822)
    expect(s.global('tt')).toBeGreaterThanOrEqual(131)
    s.advanceTime(4_700)
    s.linkset.press(1)
    s.linkset.release()
    s.advanceTime(1_000)
    const after = [s.global('ts'), s.global('te'), s.global('tt')]
    expect(after.slice(0, 2)).toEqual([2, 1])
    s.advanceTime(6_000)
    expect([s.global('ts'), s.global('te'), s.global('tt')]).toEqual(after)
  })

  it('a click still held at the removal ends normally with its own touch_end', async () => {
    // In-world: the quick click, then a click held 7 s, across the wake -> 89 touch events by 3 s
    // after the wake, the release ran touch_end once, and touch stopped at 93.
    const s = await asleep(`${sleeper(reAdd)}\nLLEvents:on("touch_end", hEnd)`)
    s.linkset.press(1)
    s.advanceTime(7_000)
    s.linkset.release()
    s.advanceTime(1_000)
    const after = [s.global('ts'), s.global('te'), s.global('tt')]
    expect(after.slice(0, 2)).toEqual([2, 1])
    s.advanceTime(6_000)
    expect([s.global('ts'), s.global('te'), s.global('tt')]).toEqual(after)
  })

  it('a click pressed before the handler began does not stick, even if let go during the sleep', async () => {
    // In-world: one click, held 1.5 s, ran touch_start and was let go during its sleep -> after
    // the removal one touch ran and no touch_end; a second click 10 s later ran touch_start,
    // touch and touch_end once each.
    const s = await asleep(`${sleeper(reAdd)}\nLLEvents:on("touch_end", hEnd)`, false)
    s.linkset.press(1)
    s.advanceTime(1_500)
    s.linkset.release()
    s.advanceTime(10_000)
    expect([s.global('ts'), s.global('te'), s.global('tt')]).toEqual([1, 0, 1])
    s.linkset.press(1)
    s.linkset.release()
    s.advanceTime(6_000)
    expect([s.global('ts'), s.global('te'), s.global('tt')]).toEqual([2, 1, 2])
  })

  it('only the click pressed during the sleep sticks when two avatars clicked', async () => {
    // In-world: i doll's quick click ran touch_start, fivebot clicked during the sleep -> after the
    // removal fivebot's click stuck (touch for fivebot 132 and 267 three and six seconds after the
    // wake) and i doll's did not (one touch). i doll's next click ran touch_start and touch_end;
    // fivebot's next click ran no touch_start and one touch_end, and touch stopped.
    const s = await asleep(`${sleeper(reAdd)}\nLLEvents:on("touch_end", hEnd)`)
    const got = (k: string) => s.global(k) as number
    s.linkset.press(1, { avatar: FIVEBOT })
    s.linkset.release(FIVEBOT)
    s.advanceTime(7_900)
    expect([got('SI'), got('SF'), got('TI'), te(s)]).toEqual([1, 1, 1, 0])
    expect(got('TF')).toBeGreaterThanOrEqual(130)
    s.advanceTime(4_700)
    s.linkset.press(1)
    s.linkset.release()
    s.advanceTime(2_500)
    s.linkset.press(1, { avatar: FIVEBOT })
    s.linkset.release(FIVEBOT)
    s.advanceTime(1_000)
    const tf = got('TF')
    expect([got('SI'), got('SF'), got('TI'), te(s)]).toEqual([2, 1, 2, 2])
    s.advanceTime(6_000)
    expect(got('TF')).toBe(tf)
  })
})

const te = (s: { global(name: string): unknown }) => s.global('te')

it("one script's sleep does not stick a click for another script that drops its touch_end", async () => {
  // Follows from the measured rule above: a click sticks only for a script whose handler was
  // running when it was pressed. Here the second click comes while a sibling script sleeps.
  const { linkset, scripts } = await loadLinkset({ prims: [{ scripts: [
    { name: 'sleeper', source: { source: 'n = 0\nLLEvents:on("touch_start", function(d) n += 1 if n == 1 then ll.Sleep(5) end end)', filename: 'sleeper.luau' } },
    { name: 'idle', source: { source: `ts, tt = 0, 0
local function hEnd(d) end
LLEvents:on("touch_end", hEnd)
LLEvents:on("touch", function(d) tt += 1 end)
LLEvents:on("touch_start", function(d)
  ts += 1
  if ts == 2 then LLEvents:off("touch_end", hEnd) LLEvents:on("touch_end", hEnd) end
end)`, filename: 'idle.luau' } },
  ] }] })
  linkset.startAll()
  linkset.advanceTime(500)
  linkset.press(1)
  linkset.release()
  linkset.advanceTime(1_000)
  linkset.touch(1)
  linkset.advanceTime(10_000)
  expect([scripts.idle!.global('ts'), scripts.idle!.global('tt')]).toEqual([2, 2])
})
