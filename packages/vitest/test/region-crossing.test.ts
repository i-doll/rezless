import { describe, expect, it } from 'vitest'
import { CHANGED_REGION, PRIM_POSITION } from '@rezless/vm'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LSL_http_server#URL_Lifetime_Limitations
// URLs are lost when the object changes region; the script has to request a new one.
//
// In-world (Aditi, SLua Tideland and its western neighbour SLua Mesa, 2026-12-12, LSL and SLua,
// two runs each): probes rezzed 3 m from Tideland's west edge took a URL, ran a 1 s (or 0.1 s)
// timer, a listen and a 2 s llSensorRepeat, then on a command queued two link messages, set a
// global, and moved to x = -2 with llSetPos, llSetRegionPos or llSetLinkPrimitiveParamsFast.
// - Every one of the three crossed into SLua Mesa at x = 254. Each script got changed(256),
//   CHANGED_REGION alone, once, and read SLua Mesa from llGetRegionName.
// - Its old URL answered 404 "cap not found" from Mesa, and no http_request came. An object that
//   stayed in Tideland read llGetFreeURLs one higher for each object that left.
// - The global kept its new value, the timer kept its tick count and went on firing, the listen
//   heard the avatar in Tideland, and the sensor went on sweeping every 2 s. Link messages queued before
//   the crossing ran in Mesa, ahead of changed().
// - Right after llSetRegionPos or llSetLinkPrimitiveParamsFast the script still read Tideland and
//   x = -2; the crossing came 30-70 ms of script time later. That held for every
//   llSetLinkPrimitiveParamsFast call. llSetRegionPos returned before the crossing in 96 of 192
//   hops and after it in the other 96, whether the hop was 3, 6 or 9.5 m, west or east, LSL or
//   SLua, and at any point of the simulator frame: a coin toss. rezless crosses 50 ms after either
//   call, so a script reads the region it left, as it always does after llSetLinkPrimitiveParamsFast.
//   Right after llSetPos, whose call takes 0.2 s, it read Mesa.
// - The crossing paused the object's scripts. llGetTime fell behind the clock and stayed behind:
//   by about 75 ms in 15 of 28 crossings, about 98 ms in 8, 89 ms in one, 119 ms in one and
//   131-134 ms in three, in LSL and SLua,
//   idle, asleep or busy. Timer ticks, a 0.5 s llSensorRepeat and a 1 s llSleep kept to script
//   time, so they came that much later, and no event ran in the gap. rezless pauses scripts for
//   75 ms.

const OWNER = '00000000-0000-0000-0000-00000000a001'

const LSL = `
  string url;
  integer g = 1;
  integer ticks;
  integer sweeps;
  list log;
  default {
    state_entry() {
      llRequestURL();
      llSetTimerEvent(1.0);
      llListen(5, "", NULL_KEY, "");
      llSensorRepeat("", NULL_KEY, AGENT, 40.0, PI, 2.0);
    }
    timer() { ++ticks; }
    sensor(integer n) { ++sweeps; }
    no_sensor() { ++sweeps; }
    listen(integer c, string n, key id, string m) { log += "heard " + m + " " + llGetRegionName(); }
    link_message(integer s, integer n, string m, key k) {
      if (m == "move") {
        llMessageLinked(LINK_THIS, 0, "q1", "");
        llMessageLinked(LINK_THIS, 0, "q2", "");
        g = 7;
        llSleep(1.0);
      } else log += m + " " + llGetRegionName() + " " + (string)llGetFreeURLs();
    }
    changed(integer c) { log += "changed " + (string)c + " " + llGetRegionName() + " " + (string)llGetFreeURLs(); }
    http_request(key id, string m, string b) {
      if (m == URL_REQUEST_GRANTED) url = b;
      else log += "request";
    }
  }
`

const SLUA = `
  url = ""
  g = 1
  ticks = 0
  sweeps = 0
  log = {}
  ll.RequestURL()
  LLTimers:every(1.0, function() ticks += 1 end)
  ll.Listen(5, "", NULL_KEY, "")
  ll.SensorRepeat("", NULL_KEY, AGENT, 40.0, PI, 2.0)
  LLEvents:on("sensor", function(n) sweeps += 1 end)
  LLEvents:on("no_sensor", function() sweeps += 1 end)
  LLEvents:on("listen", function(c, n, id, m) table.insert(log, "heard " .. m .. " " .. ll.GetRegionName()) end)
  LLEvents:on("link_message", function(s, n, m, k)
    if m == "move" then
      ll.MessageLinked(LINK_THIS, 0, "q1", "")
      ll.MessageLinked(LINK_THIS, 0, "q2", "")
      g = 7
      ll.Sleep(1.0)
    else table.insert(log, m .. " " .. ll.GetRegionName() .. " " .. ll.GetFreeURLs()) end
  end)
  LLEvents:on("changed", function(c) table.insert(log, "changed " .. c .. " " .. ll.GetRegionName() .. " " .. ll.GetFreeURLs()) end)
  LLEvents:on("http_request", function(id, m, b)
    if m == URL_REQUEST_GRANTED then url = b else table.insert(log, "request") end
  end)
`

const LANGUAGES = [['LSL', LSL, undefined], ['SLua', SLUA, 'slua' as const]] as const

const list = (value: unknown) => (Array.isArray(value) ? value : Object.values(value as Record<string, unknown>))

async function fixture(source: string, language?: 'slua') {
  const world = new World()
  // The SLua estate on Aditi: Tideland, with Mesa to its west and Tombolo to its north.
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  world.addRegion('SLua Tombolo', { x: 40960, y: 23552 })
  const avatar = world.addAvatar({ region: 'SLua Tideland', key: OWNER, username: 'owner.resident', position: { x: 6, y: 48, z: 23 } })
  const load = async (position = { x: 3, y: 40, z: 25 }, region = 'SLua Tideland') => {
    const { linkset, scripts } = await loadLinkset({ world, region, owner: OWNER, position,
      prims: [{ scripts: [{ name: 'probe', source: { source }, ...(language ? { language } : {}) }] }] })
    const script = scripts['probe']!
    script.start()
    linkset.advanceTime(100)
    return { linkset, script }
  }
  const { linkset, script } = await load()
  const url = script.urls[0]!
  return { world, avatar, linkset, script, url, load, log: () => list(script.global('log')) }
}

describe('linkset.moveToRegion', () => {
  it.each(LANGUAGES)('%s: releases the URLs and fires changed(CHANGED_REGION) in the new region', async (_, source, language) => {
    const f = await fixture(source, language)
    const stays = await f.load({ x: 128, y: 128, z: 25 })
    stays.script.fire('link_message', { sender_num: 1, num: 0, str: 'free', id: '' })
    expect(list(stays.script.global('log'))).toEqual(['free SLua Tideland 19998'])
    f.linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
    f.linkset.advanceTime(100)
    expect(f.linkset.region).toBe('SLua Mesa')
    expect(f.linkset.prims[0]!.regionPosition()).toEqual({ x: 254, y: 40, z: 25 })
    expect(f.script.urls).toEqual([])
    expect(f.script.sendHttpRequest(f.url + '/x').response?.status).toBe(404)
    expect(f.log()).toEqual([`changed ${CHANGED_REGION} SLua Mesa 20000`])
    // The URL went back to SLua Tideland's pool, where the object that stayed holds the only one.
    stays.script.fire('link_message', { sender_num: 1, num: 0, str: 'free', id: '' })
    expect(list(stays.script.global('log')).at(-1)).toBe('free SLua Tideland 19999')
  })

  it.each(LANGUAGES)('%s: the script carries its globals, timer, listen and sensor over, and runs queued events first', async (_, source, language) => {
    const f = await fixture(source, language)
    f.linkset.advanceTime(5000)
    const ticks = f.script.global('ticks') as number
    const sweeps = f.script.global('sweeps') as number
    expect(sweeps).toBe(2)
    // In-world, the handler slept 3 s and the object crossed during the sleep.
    f.world.clock.schedule(f.script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: 'move', id: '' })
    f.linkset.advanceTime(500)
    f.linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
    f.linkset.advanceTime(600)
    f.world.sendAvatarChat(f.avatar, 5, 'ping')
    f.linkset.advanceTime(2900)
    expect(f.script.global('g')).toBe(7)
    // No tick is lost to the crossing.
    expect(f.script.global('ticks')).toBe(Math.floor(f.world.clock.now / 1000))
    expect(f.script.global('ticks')).toBeGreaterThan(ticks)
    expect(f.script.global('sweeps')).toBe(Math.floor(f.world.clock.now / 2000))
    expect(f.script.global('sweeps')).toBeGreaterThan(sweeps)
    expect(f.log()).toEqual(['q1 SLua Mesa 20000', 'q2 SLua Mesa 20000', `changed ${CHANGED_REGION} SLua Mesa 20000`, 'heard ping SLua Mesa'])
  })

  // In-world, 30-70 ms of script time after the call.
  it('crosses 50 ms after llSetLinkPrimitiveParamsFast', async () => {
    const f = await fixture(LSL)
    f.linkset.prims[0]!.setPrimParam(PRIM_POSITION, [{ x: -2, y: 40, z: 25 }], 0)
    f.linkset.advanceTime(49)
    expect(f.linkset.region).toBe('SLua Tideland')
    f.linkset.advanceTime(1)
    expect(f.linkset.region).toBe('SLua Mesa')
  })

  it('starts the 50 ms again when the root goes back inside and out again', async () => {
    const f = await fixture(LSL)
    const place = (x: number) => f.linkset.prims[0]!.setPrimParam(PRIM_POSITION, [{ x, y: 40, z: 25 }], 0)
    place(-2)
    f.linkset.advanceTime(30)
    place(3)
    f.linkset.advanceTime(10)
    place(-2)
    f.linkset.advanceTime(49)
    expect(f.linkset.region).toBe('SLua Tideland')
    f.linkset.advanceTime(1)
    expect(f.linkset.region).toBe('SLua Mesa')
    f.linkset.advanceTime(100)
    expect(f.log()).toEqual([`changed ${CHANGED_REGION} SLua Mesa 20000`])
  })

  // In-world (two runs each, LSL and SLua): a script that placed the root past the edge again every
  // 22 ms crossed 24-49 ms after its first placing.
  it('counts the 50 ms from the first placing past the edge', async () => {
    const f = await fixture(LSL)
    const place = (x: number) => f.linkset.prims[0]!.setPrimParam(PRIM_POSITION, [{ x, y: 40, z: 25 }], 0)
    place(-2)
    f.linkset.advanceTime(30)
    place(-3)
    f.linkset.advanceTime(19)
    expect(f.linkset.region).toBe('SLua Tideland')
    f.linkset.advanceTime(1)
    expect(f.linkset.region).toBe('SLua Mesa')
  })

  it('replaces a crossing the script set off and has not finished', async () => {
    const f = await fixture(LSL)
    f.linkset.prims[0]!.setPrimParam(PRIM_POSITION, [{ x: -2, y: 40, z: 25 }], 0)
    f.linkset.moveToRegion('SLua Tombolo', { x: 3, y: 4, z: 25 })
    f.linkset.advanceTime(1000)
    expect(f.linkset.region).toBe('SLua Tombolo')
    expect(f.log()).toEqual([`changed ${CHANGED_REGION} SLua Tombolo 20000`])
  })

  it('refuses an object playing keyframed motion', async () => {
    const f = await fixture(LSL)
    const { linkset, scripts } = await loadLinkset({ world: f.world, region: 'SLua Tideland', owner: OWNER, position: { x: 128, y: 128, z: 25 },
      prims: [{ scripts: [{ name: 'kfm', source: { source: `default { state_entry() {
        llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
        llSetKeyframedMotion([<5, 0, 0>, ZERO_ROTATION, 5.0], []); } }` } }] }] })
    scripts['kfm']!.start()
    linkset.advanceTime(100)
    expect(() => linkset.moveToRegion('SLua Mesa', { x: 128, y: 128, z: 25 })).toThrow(/keyframed/)
  })

  it('drops a crossing when keyframed motion brings the root back before it happens', async () => {
    const f = await fixture(`list log; default {
      link_message(integer s, integer n, string m, key k) {
        llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX, PRIM_POSITION, <-2, 40, 25>]);
        llSetKeyframedMotion([<5, 0, 0>, ZERO_ROTATION, 0.2], []);
      }
      changed(integer c) { log += c; } }`)
    const { linkset, script } = await f.load()
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(1000)
    expect(linkset.region).toBe('SLua Tideland')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(3, 4)
    expect(list(script.global('log'))).not.toContain(CHANGED_REGION)
  })

  it('drops a crossing when the object is linked into another before it happens', async () => {
    const f = await fixture(LSL)
    const parent = await f.load({ x: 5, y: 40, z: 25 })
    f.linkset.prims[0]!.setPrimParam(PRIM_POSITION, [{ x: -2, y: 40, z: 25 }], 0)
    parent.linkset.absorb(f.linkset)
    parent.linkset.advanceTime(100)
    expect(parent.linkset.region).toBe('SLua Tideland')
    expect(f.log()).toEqual(['changed 32 SLua Tideland 19998'])
  })

  it('refuses a worn object, a removed one, and a region the world does not have', async () => {
    const f = await fixture(LSL)
    expect(() => f.linkset.moveToRegion('Nowhere', { x: 1, y: 1, z: 1 })).toThrow(/Nowhere/)
    expect(() => f.linkset.moveToRegion('SLua Tideland', { x: 1, y: 1, z: 1 })).toThrow(/already/)
    expect(() => f.linkset.moveToRegion('SLua Mesa', { x: 256, y: 1, z: 1 })).toThrow(/inside/)
    expect(() => f.linkset.moveToRegion('SLua Mesa', { x: 1, y: -0.5, z: 1 })).toThrow(/inside/)
    f.linkset.attachToAvatar(OWNER, 5)
    expect(() => f.linkset.moveToRegion('SLua Mesa', { x: 1, y: 1, z: 1 })).toThrow(/worn/)
    f.linkset.detachFromAvatar()
    expect(() => f.linkset.moveToRegion('SLua Mesa', { x: 1, y: 1, z: 1 })).toThrow(/not rezzed/)
    const other = await f.load()
    other.linkset.remove()
    expect(() => other.linkset.moveToRegion('SLua Mesa', { x: 1, y: 1, z: 1 })).toThrow(/removed/)
  })
})

describe('the pause while crossing', () => {
  const PAUSE = [
    ['LSL', `list log; float t0;
      float since() { return llGetTime() - t0; }
      default {
        state_entry() { llListen(5, "", NULL_KEY, ""); }
        link_message(integer s, integer n, string m, key k) {
          t0 = llGetTime();
          if (m == "timer") llSetTimerEvent(1.0);
          llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]);
          if (m == "sleep") { llSleep(1.0); log += ["slept in " + llGetRegionName(), since()]; }
        }
        timer() { log += ["tick", since()]; llSetTimerEvent(0); }
        listen(integer c, string n, key id, string m) { log += ["heard", since()]; }
        changed(integer c) { log += ["changed", since()]; } }`, undefined],
    ['SLua', `log = {}
      local t0 = 0
      local function since() return ll.GetTime() - t0 end
      ll.Listen(5, "", NULL_KEY, "")
      local timer
      LLEvents:on("link_message", function(s, n, m, k)
        t0 = ll.GetTime()
        if m == "timer" then timer = LLTimers:every(1.0, function() table.insert(log, "tick"); table.insert(log, since()); LLTimers:off(timer) end) end
        ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)})
        if m == "sleep" then ll.Sleep(1.0); table.insert(log, "slept in " .. ll.GetRegionName()); table.insert(log, since()) end
      end)
      LLEvents:on("listen", function(c, n, id, m) table.insert(log, "heard"); table.insert(log, since()) end)
      LLEvents:on("changed", function(c) table.insert(log, "changed"); table.insert(log, since()) end)`, 'slua' as const],
  ] as const

  async function go(source: string, language: 'slua' | undefined, command: string) {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    f.world.clock.schedule(script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: command, id: '' })
    return { ...f, linkset, script, log: () => list(script.global('log')) }
  }

  // In-world: llGetTime read about 75 ms less than the clock had moved, from the crossing on.
  it.each(PAUSE)('%s: llGetTime stands still for 75 ms', async (_, source, language) => {
    const f = await go(source, language, 'time')
    const time = f.script.clockView.elapsedSeconds()
    f.linkset.advanceTime(1000)
    expect(f.linkset.region).toBe('SLua Mesa')
    expect(f.script.clockView.elapsedSeconds() - time).toBeCloseTo(0.925, 6)
  })

  // In-world: a handler asleep in a 1 s llSleep across the crossing woke after 1.0-1.022 s of
  // script time, 75-98 ms more of the clock, in Mesa.
  it.each(PAUSE)('%s: a sleep across the crossing ends 75 ms later', async (_, source, language) => {
    const f = await go(source, language, 'sleep')
    f.linkset.advanceTime(1060)
    expect(f.log()).toEqual([])
    f.linkset.advanceTime(100)
    expect(f.log().slice(0, 2)).toEqual(['slept in SLua Mesa', expect.closeTo(1, 1)])
  })

  // In-world: a 0.05 s timer's ticks kept their spacing in script time across the crossing, every
  // one of them later on the clock by the pause.
  it.each(PAUSE)('%s: the timer ticks 75 ms later', async (_, source, language) => {
    const f = await go(source, language, 'timer')
    f.linkset.advanceTime(1060)
    expect(f.log()).toEqual(['changed', expect.closeTo(0.05, 1)])
    f.linkset.advanceTime(100)
    expect(f.log().slice(2)).toEqual(['tick', expect.closeTo(1, 1)])
  })

  it('a tick a restarted timer owes, and the ticks after it, come 75 ms later', async () => {
    const f = await fixture('list log; default { state_entry() { llSetTimerEvent(1.0); } timer() { log += llGetTime(); } }')
    const { linkset, script } = await f.load()
    linkset.advanceTime(500)
    script.running = false
    linkset.advanceTime(550)
    script.running = true
    linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
    linkset.advanceTime(1100)
    // The owed tick runs once the pause ends; the next keeps the timer's schedule in script time.
    expect(list(script.global('log'))).toEqual([expect.closeTo(1.15, 2), expect.closeTo(2, 2)])
  })

  it('a tick held for a new llSetTimerEvent keeps its lag through the pause', async () => {
    const source = `list log;
      default {
        link_message(integer s, integer n, string m, key k) { llSetTimerEvent(0.3); llSleep(0.35); llSetTimerEvent(1.0); llSleep(0.2); }
        timer() { log += llGetTime(); if (llGetListLength(log) == 1) llSetTimerEvent(1.0); } }`
    const ticks = async (cross: boolean) => {
      const f = await fixture(source)
      const { linkset, script } = await f.load()
      const t0 = script.clockView.elapsedSeconds()
      f.world.clock.schedule(script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: '', id: '' })
      linkset.advanceTime(450)
      if (cross) linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
      linkset.advanceTime(4000)
      return (list(script.global('log')) as number[]).map(t => Math.round((t - t0) * 1000))
    }
    expect(await ticks(true)).toEqual(await ticks(false))
  })

  // In-world (two runs each, LSL and SLua): a 0.5 s llSensorRepeat's first sweep after the crossing
  // came 511 ms of script time after its last sweep before it, as every other sweep did.
  it.each([
    ['LSL', `list log; default { state_entry() { llSensorRepeat("", NULL_KEY, AGENT, 60.0, PI, 0.5); }
      sensor(integer n) { log += llGetTime(); } no_sensor() { log += llGetTime(); } }`, undefined],
    ['SLua', `log = {}
      ll.SensorRepeat("", NULL_KEY, AGENT, 60.0, PI, 0.5)
      LLEvents:on("sensor", function(n) table.insert(log, ll.GetTime()) end)
      LLEvents:on("no_sensor", function() table.insert(log, ll.GetTime()) end)`, 'slua' as const],
  ] as const)('%s: a repeating sensor keeps its schedule in script time', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    linkset.advanceTime(1200)
    linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
    linkset.advanceTime(1500)
    const sweeps = list(script.global('log')) as number[]
    const gaps = sweeps.slice(1).map((t, i) => t - sweeps[i]!)
    expect(gaps.length).toBeGreaterThanOrEqual(4)
    for (const gap of gaps) expect(gap).toBeCloseTo(0.5, 1)
  })

  // In-world (two runs each, LSL and SLua): with llMinEventDelay(1.0) set, changed came 25-89 ms
  // after the call that moved the root past the edge.
  it.each([
    ['LSL', `list log; float t0; default { state_entry() { llMinEventDelay(1.0); }
      link_message(integer s, integer n, string m, key k) { t0 = llGetTime(); llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]); }
      changed(integer c) { log += llGetTime() - t0; } }`, undefined],
    ['SLua', `log = {}
      local t0 = 0
      ll.MinEventDelay(1.0)
      LLEvents:on("link_message", function() t0 = ll.GetTime(); ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)}) end)
      LLEvents:on("changed", function(c) table.insert(log, ll.GetTime() - t0) end)`, 'slua' as const],
  ] as const)('%s: llMinEventDelay does not hold changed back', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    linkset.advanceTime(2000)
    f.world.clock.schedule(script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(2000)
    expect(list(script.global('log'))).toEqual([expect.closeTo(0.05, 1)])
  })

  // In-world (LSL once, SLua twice): llSetRegionPos crossed into Mesa inside the call and a second
  // call sent the root straight back; llGetTime lost 175-199 ms over the two crossings, and a link
  // message queued before them ran after both, ahead of the two changed events.
  it.each(PAUSE)('%s: a crossing during another\'s pause adds its own pause', async (_, source, language) => {
    const f = await go(source, language, 'time')
    const time = f.script.clockView.elapsedSeconds()
    f.linkset.advanceTime(60)
    f.linkset.moveToRegion('SLua Tideland', { x: 3, y: 40, z: 25 })
    f.linkset.advanceTime(940)
    expect(f.script.clockView.elapsedSeconds() - time).toBeCloseTo(0.85, 6)
    expect(f.log()).toEqual(['changed', expect.closeTo(0.06, 1), 'changed', expect.closeTo(0.06, 1)])
  })

  // In-world (two runs each, LSL and SLua): a script that crossed back from its changed handler lost
  // 177-221 ms of llGetTime over the two crossings, a pause for each.
  it.each([
    ['LSL', `list log; integer n; default {
      link_message(integer s, integer x, string m, key k) { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]); }
      changed(integer c) { if (++n == 1) llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <258, 40, 25>]); log += llGetRegionName(); } }`, undefined],
    ['SLua', `log = {}
      local n = 0
      LLEvents:on("link_message", function() ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)}) end)
      LLEvents:on("changed", function(c) n += 1; if n == 1 then ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(258, 40, 25)}) end; table.insert(log, ll.GetRegionName()) end)`, 'slua' as const],
  ] as const)('%s: crossing straight back pauses twice', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    const time = script.clockView.elapsedSeconds()
    f.world.clock.schedule(script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(1000)
    expect(list(script.global('log'))).toEqual(['SLua Mesa', 'SLua Tideland'])
    expect(script.clockView.elapsedSeconds() - time).toBeCloseTo(0.85, 6)
  })

  // In-world (two runs each, LSL and SLua): with llMinEventDelay(0.5) holding a 0.1 s timer or
  // sensor, the held event ran as soon as the pause ended, 266-489 ms of script time after the one
  // before against 511 for every other pair, and ahead of changed; the next came a hold after it.
  it.each([
    ['LSL timer', `list log; default { state_entry() { llMinEventDelay(0.5); llSetTimerEvent(0.1); }
      timer() { log += llGetTime(); } changed(integer c) { log += "changed"; } }`, undefined],
    ['SLua timer', `log = {}
      ll.MinEventDelay(0.5)
      LLTimers:every(0.1, function() table.insert(log, ll.GetTime()) end)
      LLEvents:on("changed", function() table.insert(log, "changed") end)`, 'slua' as const],
    ['LSL sensor', `list log; default { state_entry() { llMinEventDelay(0.5); llSensorRepeat("", NULL_KEY, AGENT, 60.0, PI, 0.1); }
      sensor(integer n) { log += llGetTime(); } no_sensor() { log += llGetTime(); } changed(integer c) { log += "changed"; } }`, undefined],
    ['SLua sensor', `log = {}
      ll.MinEventDelay(0.5)
      ll.SensorRepeat("", NULL_KEY, AGENT, 60.0, PI, 0.1)
      LLEvents:on("sensor", function() table.insert(log, ll.GetTime()) end)
      LLEvents:on("no_sensor", function() table.insert(log, ll.GetTime()) end)
      LLEvents:on("changed", function() table.insert(log, "changed") end)`, 'slua' as const],
  ] as const)('%s: a crossing ends the llMinEventDelay hold', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    linkset.advanceTime(2240)
    const crossedAt = script.clockView.elapsedSeconds()
    linkset.moveToRegion('SLua Mesa', { x: 254, y: 40, z: 25 })
    linkset.advanceTime(1500)
    const log = list(script.global('log'))
    const at = log.indexOf('changed')
    const [before, held, , next] = log.slice(at - 2) as number[]
    expect(held! - crossedAt).toBeLessThan(0.05)
    expect(held! - before!).toBeLessThan(0.45)
    expect(Math.round((next! - held!) * 1000)).toBe(511)
  })

  // In-world (two runs each, LSL and SLua): a 1 m llTarget at x = -2, where the root stood just
  // before it crossed, gave not_at_target in Mesa from the crossing on: the target stayed in
  // Tideland's coordinates.
  it.each([
    ['LSL', `list log; string last; default { state_entry() { llTarget(<-2, 40, 25>, 1.0); }
      link_message(integer s, integer n, string m, key k) { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]); }
      at_target(integer t, vector tp, vector op) { if (last != "at") log += "at " + llGetRegionName(); last = "at"; }
      not_at_target() { if (last != "not") log += "not " + llGetRegionName(); last = "not"; } }`, undefined],
    ['SLua', `log = {}
      local last = ""
      ll.Target(vector(-2, 40, 25), 1.0)
      LLEvents:on("link_message", function() ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)}) end)
      LLEvents:on("at_target", function() if last ~= "at" then table.insert(log, "at " .. ll.GetRegionName()) end; last = "at" end)
      LLEvents:on("not_at_target", function() if last ~= "not" then table.insert(log, "not " .. ll.GetRegionName()) end; last = "not" end)`, 'slua' as const],
  ] as const)('%s: a position target stays in the old region\'s coordinates', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load()
    f.world.clock.schedule(script, f.world.clock.now, 'link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(1000)
    expect(linkset.region).toBe('SLua Mesa')
    expect(list(script.global('log')).at(-1)).toBe('not SLua Mesa')
  })

  // In-world: no event ran between the crossing and the end of the pause.
  it.each(PAUSE)('%s: an event that comes during the pause waits for its end', async (_, source, language) => {
    const f = await go(source, language, 'time')
    f.linkset.advanceTime(60)
    expect(f.linkset.region).toBe('SLua Mesa')
    f.world.clock.schedule(f.script, f.world.clock.now, 'listen', { channel: 5, name: 'owner', id: OWNER, message: 'ping' })
    f.linkset.advanceTime(50)
    expect(f.log()).toEqual([])
    f.linkset.advanceTime(100)
    expect(f.log()).toEqual(['changed', expect.closeTo(0.05, 1), 'heard', expect.closeTo(0.05, 1)])
  })
})

describe('a position past the region edge', () => {
  const move = (body: string, slua: string) => [
    ['LSL', `integer r = -1; list log;
      default {
        link_message(integer s, integer n, string m, key k) { ${body} log += [r, llGetRegionName(), llGetPos()]; }
        changed(integer c) { log += ["changed", c, llGetRegionName(), llGetPos()]; } }`, undefined],
    ['SLua', `r = -1; log = {}
      LLEvents:on("link_message", function(s, n, m, k) ${slua} table.insert(log, r); table.insert(log, ll.GetRegionName()); table.insert(log, ll.GetPos()) end)
      LLEvents:on("changed", function(c) table.insert(log, "changed"); table.insert(log, c); table.insert(log, ll.GetRegionName()); table.insert(log, ll.GetPos()) end)`, 'slua' as const],
  ] as const

  async function run(source: string, language: 'slua' | undefined, from = { x: 3, y: 40, z: 25 }, region?: string) {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load(from, region)
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(1000)
    const log = list(script.global('log')).map(v => (typeof v === 'object' && v ? { ...(v as object) } : v))
    return { linkset, script, log }
  }

  // In-world: changed(CHANGED_REGION) in SLua Mesa at x = 254, read after the call returned.
  it.each(move('r = llSetRegionPos(<-2, 40, 25>);', 'll.SetRegionPos(vector(-2, 40, 25))'))('%s: llSetRegionPos crosses into the neighbour', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Mesa')
    expect(log).toEqual([language ? -1 : 1, 'SLua Tideland', { x: -2, y: 40, z: 25 }, 'changed', CHANGED_REGION, 'SLua Mesa', { x: 254, y: 40, z: 25 }])
  })

  it.each(move('llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]);', 'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)})'))('%s: llSetLinkPrimitiveParamsFast crosses into the neighbour', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Mesa')
    expect(log).toEqual([-1, 'SLua Tideland', { x: -2, y: 40, z: 25 }, 'changed', CHANGED_REGION, 'SLua Mesa', { x: 254, y: 40, z: 25 }])
  })

  // In-world (two runs each, LSL and SLua): llSetLinkPrimitiveParamsFast to x = -2 and straight back
  // to x = 3 in the same handler left the object in Tideland with no changed().
  it.each(move('llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>, PRIM_POSITION, <3, 40, 25>]);',
    'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25), PRIM_POSITION, vector(3, 40, 25)})'))('%s: a root moved past the edge and back at once stays', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Tideland')
    expect(log).toEqual([-1, 'SLua Tideland', { x: 3, y: 40, z: 25 }])
  })

  // In-world: llSetPos returned with the object already in Mesa.
  it.each(move('llSetPos(<-2, 40, 25>);', 'll.SetPos(vector(-2, 40, 25))'))('%s: llSetPos crosses into the neighbour during its delay', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Mesa')
    expect(log).toEqual([-1, 'SLua Mesa', { x: 254, y: 40, z: 25 }, 'changed', CHANGED_REGION, 'SLua Mesa', { x: 254, y: 40, z: 25 }])
  })

  // In-world (two runs each, LSL and SLua): llSetPrimitiveParams and llSetLinkPrimitiveParams to
  // x = -2 returned 0.2-0.27 s of script time later with the object in Mesa at x = 254. A root
  // PRIM_POS_LOCAL through llSetLinkPrimitiveParamsFast returned at once, still in Tideland at -2,
  // and crossed after.
  it.each([
    ['llSetPrimitiveParams([PRIM_POSITION, <-2, 40, 25>]);', 'll.SetPrimitiveParams({PRIM_POSITION, vector(-2, 40, 25)})', 'SLua Mesa', 254],
    ['llSetLinkPrimitiveParams(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]);', 'll.SetLinkPrimitiveParams(LINK_THIS, {PRIM_POSITION, vector(-2, 40, 25)})', 'SLua Mesa', 254],
    ['llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POS_LOCAL, <-2, 40, 25>]);', 'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POS_LOCAL, vector(-2, 40, 25)})', 'SLua Tideland', -2],
  ].flatMap(([lsl, slua, region, x]) => move(lsl as string, slua as string).map(([language, source, kind]) => [`${language}: ${lsl}`, source, kind, region, x] as const)))(
    '%s crosses into the neighbour', async (_, source, language, region, x) => {
      const { linkset, log } = await run(source, language)
      expect(linkset.region).toBe('SLua Mesa')
      expect(log).toEqual([-1, region, { x, y: 40, z: 25 }, 'changed', CHANGED_REGION, 'SLua Mesa', { x: 254, y: 40, z: 25 }])
    })

  // In-world: llSetPos(<-15, y, z>) from x = 3 stopped 10 m on, at x = 249 in Mesa.
  it.each(move('llSetPos(<-15, 40, 25>);', 'll.SetPos(vector(-15, 40, 25))'))('%s: llSetPos moves 10 m and crosses', async (_, source, language) => {
    const { linkset } = await run(source, language)
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition()).toEqual({ x: 249, y: 40, z: 25 })
  })

  // In-world: llSetRegionPos(<-12, y, z>) returned FALSE and the object stayed put. From x = 14,
  // llSetRegionPos(<-5, y, z>) went the 19 m and crossed to x = 251.
  it.each(move('r = llSetRegionPos(<-12, 40, 25>);', 'll.SetRegionPos(vector(-12, 40, 25))'))('%s: llSetRegionPos more than 10 m past the edge is refused', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Tideland')
    expect(log).toEqual([language ? -1 : 0, 'SLua Tideland', { x: 3, y: 40, z: 25 }])
  })

  // In-world, SLua: ll.SetRegionPos(vector(-2, y, z)) returned true and crossed, and
  // ll.SetRegionPos(vector(-12, y, z)) returned false (two runs each).
  it.each([[-2, 'true', 'SLua Mesa'], [-12, 'false', 'SLua Tideland']])('SLua: ll.SetRegionPos(vector(%d, 40, 25)) returns %s', async (x, result, region) => {
    const { linkset, script } = await run(`log = {}; r = "" LLEvents:on("link_message", function() r = tostring(ll.SetRegionPos(vector(${x}, 40, 25))) end)`, 'slua')
    expect(script.global('r')).toBe(result)
    expect(linkset.region).toBe(region)
  })

  it.each(move('r = llSetRegionPos(<-5, 40, 25>);', 'll.SetRegionPos(vector(-5, 40, 25))'))('%s: llSetRegionPos crosses from further in', async (_, source, language) => {
    const { linkset } = await run(source, language, { x: 14, y: 40, z: 25 })
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition()).toEqual({ x: 251, y: 40, z: 25 })
  })

  // In-world (Tideland's east edge, with no region beyond): llSetPos, llSetRegionPos,
  // llSetPrimitiveParams, llSetLinkPrimitiveParams, and llSetLinkPrimitiveParamsFast with
  // PRIM_POSITION or PRIM_POS_LOCAL, to x = 258 sent the object off-world, alone in the list or
  // between other rules (two runs each, LSL and SLua). The region returned it to its owner's Lost
  // and Found ("because it went off-world") and its scripts said nothing more.
  // llSetRegionPos(<268, y, z>) returned FALSE and the object stayed.
  it.each([
    ['llSetPos(<258, 40, 25>);', 'll.SetPos(vector(258, 40, 25))'],
    ['llSetRegionPos(<258, 40, 25>);', 'll.SetRegionPos(vector(258, 40, 25))'],
    ['llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <258, 40, 25>]);', 'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(258, 40, 25)})'],
    ['llSetPrimitiveParams([PRIM_POSITION, <258, 40, 25>]);', 'll.SetPrimitiveParams({PRIM_POSITION, vector(258, 40, 25)})'],
    ['llSetLinkPrimitiveParams(LINK_THIS, [PRIM_TEXT, "a", <1, 1, 1>, 1.0, PRIM_POSITION, <258, 40, 25>]);', 'll.SetLinkPrimitiveParams(LINK_THIS, {PRIM_TEXT, "a", vector(1, 1, 1), 1.0, PRIM_POSITION, vector(258, 40, 25)})'],
    ['llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POS_LOCAL, <258, 40, 25>]);', 'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POS_LOCAL, vector(258, 40, 25)})'],
  ].flatMap(([lsl, slua]) => move(lsl!, slua!).map(([language, source, kind]) => [`${language}: ${lsl}`, source, kind] as const)))('%s into no region sends the object off-world', async (_, source, language) => {
    const { linkset, log } = await run(source, language, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(true)
    expect(log).not.toContain('changed')
  })

  // In-world (two runs each, LSL and SLua, llSetLinkPrimitiveParamsFast from 4 m inside): a root
  // at x = -1.0, or y = 257.0 by Tombolo, stayed in Tideland, where it read that position. At -1.01,
  // -1.05, -1.1, -1.25 and further it crossed into Mesa, and at y = 257.01 into Tombolo at
  // y = 1.01. A 2 m prim kept to the same line. By the east edge, with no region beyond, 257.0
  // stayed and 257.01 went off-world.
  const fast = (x: number, y: number) => move(`llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <${x}, ${y}, 25>]);`,
    `ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(${x}, ${y}, 25)})`)
  it.each(fast(-1, 40))('%s: a root 1 m past the edge stays in its region', async (_, source, language) => {
    const { linkset, log } = await run(source, language)
    expect(linkset.region).toBe('SLua Tideland')
    expect(log).toEqual([-1, 'SLua Tideland', { x: -1, y: 40, z: 25 }])
  })

  it.each(fast(-1.01, 40))('%s: a root more than 1 m past the edge crosses', async (_, source, language) => {
    const { linkset } = await run(source, language)
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(254.99, 4)
  })

  it.each(fast(100, 257.01))('%s: a root more than 1 m past the north edge crosses into the region there', async (_, source, language) => {
    const { linkset } = await run(source, language, { x: 100, y: 253, z: 25 })
    expect(linkset.region).toBe('SLua Tombolo')
    expect(linkset.prims[0]!.regionPosition().y).toBeCloseTo(1.01, 4)
  })

  it.each([...fast(257, 40), ...fast(257.01, 40)])('%s: by an edge with no region, a root goes off-world only past the 1 m', async (_, source, language) => {
    const { linkset } = await run(source, language, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(source.includes('257.01'))
  })

  // In-world (two runs each, LSL and SLua): llSetPrimitiveParams to x = 257.0 by the east edge
  // returned 0.2 s later with the object at 257, still in Tideland.
  it.each(move('llSetPrimitiveParams([PRIM_POSITION, <257, 40, 25>]);', 'll.SetPrimitiveParams({PRIM_POSITION, vector(257, 40, 25)})'))('%s: llSetPrimitiveParams to 1 m past an edge with no region stays', async (_, source, language) => {
    const { linkset, log } = await run(source, language, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(false)
    expect(log).toEqual([-1, 'SLua Tideland', { x: 257, y: 40, z: 25 }])
  })

  // In-world (15 hops a run, two runs each, LSL and SLua): llSetRegionPos to 0.5 m past Mesa's
  // east edge, with Tideland beyond, returned TRUE and left the object in Mesa.
  it.each(move('r = llSetRegionPos(<256.5, 40, 25>);', 'r = ll.SetRegionPos(vector(256.5, 40, 25))'))('%s: llSetRegionPos half a metre past the edge stays', async (_, source, language) => {
    const { linkset, log } = await run(source, language, { x: 253, y: 40, z: 25 }, 'SLua Mesa')
    expect(linkset.region).toBe('SLua Mesa')
    expect(log).toEqual([1, 'SLua Mesa', { x: 256.5, y: 40, z: 25 }])
  })

  it('llSetRegionPos more than 10 m past an edge with no region is refused', async () => {
    const { linkset, log } = await run(move('r = llSetRegionPos(<268, 40, 25>);', '')[0][1], undefined, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(false)
    expect(log).toEqual([0, 'SLua Tideland', { x: 253, y: 40, z: 25 }])
  })
})

// In-world (Aditi, SLua Tideland with SLua Mesa to its west and no region to its east, 2026-12-14,
// LSL and SLua, two runs each, with a control run inside the region): a convex prim holding a URL
// played llSetKeyframedMotion([<-6, 0, 0>, 3.0, <0, 4, 0>, 2.0], [KFM_DATA, KFM_TRANSLATION]) from
// x = 3, reporting its region and position every 0.5 s.
// - It crossed into Mesa while the first frame played, once the root was more than 1 m past the
//   edge: changed(256), CHANGED_REGION alone, came at x = 254.9 in Mesa, between moving_start in
//   Tideland and moving_end in Mesa. No other moving_start or moving_end came.
// - Its old URL answered 404 "cap not found" from Mesa.
// - The motion went on in Mesa: the first frame ended at x = 253 and the second frame carried the
//   object 4 m north, where moving_end came.
// - From x = 253 toward the east edge, with no region beyond, it read x = 256.9 and then went
//   off-world: its scripts said nothing more, no moving_end came, and the region returned it to
//   its owner's Lost and Found.
// - The control from x = 20 stayed in Tideland and got no changed().
describe('keyframed motion past the region edge', () => {
  const KFM = [
    ['LSL', `string url; list log;
      string at() { vector p = llGetPos(); return llGetRegionName() + " " + (string)llRound(p.x) + " " + (string)llRound(p.y); }
      default {
        state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); llRequestURL(); }
        http_request(key id, string m, string b) { if (m == URL_REQUEST_GRANTED) url = b; else log += "request"; }
        link_message(integer s, integer n, string m, key k) {
          llSetKeyframedMotion([<(float)m, 0, 0>, 3.0, <0, 4, 0>, 2.0], [KFM_DATA, KFM_TRANSLATION]);
        }
        moving_start() { log += "moving_start " + at(); }
        moving_end() { log += "moving_end " + at(); }
        changed(integer c) { log += "changed " + (string)c + " " + at(); } }`, undefined],
    ['SLua', `url = ""; log = {}
      local function at() local p = ll.GetPos() return ll.GetRegionName() .. " " .. ll.Round(p.x) .. " " .. ll.Round(p.y) end
      ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX})
      ll.RequestURL()
      LLEvents:on("http_request", function(id, m, b) if m == URL_REQUEST_GRANTED then url = b else table.insert(log, "request") end end)
      LLEvents:on("link_message", function(s, n, m, k)
        ll.SetKeyframedMotion({vector(tonumber(m), 0, 0), 3.0, vector(0, 4, 0), 2.0}, {KFM_DATA, KFM_TRANSLATION})
      end)
      LLEvents:on("moving_start", function() table.insert(log, "moving_start " .. at()) end)
      LLEvents:on("moving_end", function() table.insert(log, "moving_end " .. at()) end)
      LLEvents:on("changed", function(c) table.insert(log, "changed " .. c .. " " .. at()) end)`, 'slua' as const],
  ] as const

  const KFM_LOOP = [
    ['LSL', `list log; default {
      state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); }
      link_message(integer s, integer n, string m, key k) {
        llSetKeyframedMotion([<-6, 0, 0>, 3.0], [KFM_DATA, KFM_TRANSLATION, KFM_MODE, KFM_LOOP]);
      }
      changed(integer c) { log += c; } }`, undefined],
    ['SLua', `log = {}
      ll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX})
      LLEvents:on("link_message", function(s, n, m, k)
        ll.SetKeyframedMotion({vector(-6, 0, 0), 3.0}, {KFM_DATA, KFM_TRANSLATION, KFM_MODE, KFM_LOOP})
      end)
      LLEvents:on("changed", function(c) table.insert(log, c) end)`, 'slua' as const],
  ] as const

  async function play(source: string, language: 'slua' | undefined, x: number, dx: number) {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load({ x, y: 40, z: 25 })
    const url = script.urls[0]!
    script.fire('link_message', { sender_num: 1, num: 0, str: String(dx), id: '' })
    linkset.advanceTime(6000)
    return { linkset, script, url, log: list(script.global('log')) }
  }

  it.each(KFM)('%s: crosses into the neighbour mid-motion and plays on there', async (_, source, language) => {
    const { linkset, script, url, log } = await play(source, language, 3, -6)
    expect(log).toEqual(['moving_start SLua Tideland 3 40', `changed ${CHANGED_REGION} SLua Mesa 255 40`, 'moving_end SLua Mesa 253 44'])
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(253, 4)
    expect(linkset.prims[0]!.regionPosition().y).toBeCloseTo(44, 4)
    expect(script.urls).toEqual([])
    expect(script.sendHttpRequest(url + '/x').response?.status).toBe(404)
  })

  it.each(KFM)('%s: goes off-world toward an edge with no region', async (_, source, language) => {
    const { linkset, log } = await play(source, language, 253, 6)
    expect(linkset.dead).toBe(true)
    expect(log).toEqual(['moving_start SLua Tideland 253 40'])
  })

  it('a paused motion moved across plays the rest of its path in the new region', async () => {
    const f = await fixture(`default {
      state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); }
      link_message(integer s, integer n, string m, key k) {
        if (m == "go") llSetKeyframedMotion([<-6, 0, 0>, 3.0], [KFM_DATA, KFM_TRANSLATION]);
        else if (m == "pause") llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_PAUSE]);
        else if (m == "move") llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <-2, 40, 25>]);
        else llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_PLAY]); } }`)
    const { linkset, script } = await f.load({ x: 3, y: 40, z: 25 })
    const send = (str: string, ms: number) => { script.fire('link_message', { sender_num: 1, num: 0, str, id: '' }); linkset.advanceTime(ms) }
    send('go', 1000)
    send('pause', 100)
    send('move', 100)
    expect(linkset.region).toBe('SLua Mesa')
    send('play', 3000)
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(250, 4)
  })

  it('a duplicate of a moving object, moved to another region, plays its motion from the start there', async () => {
    const f = await fixture(`default {
      state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); }
      link_message(integer s, integer n, string m, key k) {
        if (m == "go") llSetKeyframedMotion([<-6, 0, 0>, 3.0], [KFM_DATA, KFM_TRANSLATION]);
        else llSetKeyframedMotion([], [KFM_COMMAND, KFM_CMD_PLAY]); } }`)
    const { linkset, script } = await f.load({ x: 3, y: 40, z: 25 })
    script.fire('link_message', { sender_num: 1, num: 0, str: 'go', id: '' })
    linkset.advanceTime(1000)
    const copy = linkset.duplicate()
    copy.advanceTime(100)
    copy.moveToRegion('SLua Mesa', { x: 250, y: 40, z: 25 })
    copy.allScripts()[0]!.fire('link_message', { sender_num: 1, num: 0, str: 'play', id: '' })
    copy.advanceTime(5000)
    expect(copy.region).toBe('SLua Mesa')
    expect(copy.prims[0]!.regionPosition().x).toBeCloseTo(244, 4)
  })

  it('a path that comes back within the 50 ms and goes past again later crosses then', async () => {
    const f = await fixture(`list log; default {
      state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); }
      link_message(integer s, integer n, string m, key k) {
        llSetKeyframedMotion([<-4.05, 0, 0>, 0.5, <1, 0, 0>, 0.2, <0, 0, 0>, 0.5, <-1, 0, 0>, 0.5], [KFM_DATA, KFM_TRANSLATION]);
      }
      changed(integer c) { log += [c, llGetRegionName()]; } }`)
    const { linkset, script } = await f.load({ x: 3, y: 40, z: 25 })
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(1250)
    expect(linkset.region).toBe('SLua Tideland')
    linkset.advanceTime(1000)
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(254.95, 4)
    expect(list(script.global('log'))).toEqual([CHANGED_REGION, 'SLua Mesa'])
  })

  async function frame(x: number, y: number, region: string, frame: string, ms: number) {
    const f = await fixture(`default {
      state_entry() { llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]); }
      link_message(integer s, integer n, string m, key k) { llSetKeyframedMotion([${frame}], [KFM_DATA, KFM_TRANSLATION]); } }`)
    const { linkset, script } = await f.load({ x, y, z: 25 }, region)
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(ms)
    return linkset
  }

  it('one frame that runs on past the next region goes off-world there', async () => {
    const linkset = await frame(200, 40, 'SLua Tideland', '<-500, 0, 0>, 10.0', 11000)
    expect(linkset.dead).toBe(true)
  })

  it('one frame past two edges crosses each in turn', async () => {
    const linkset = await frame(250, 240, 'SLua Mesa', '<20, 40, 0>, 2.0', 3000)
    expect(linkset.region).toBe('SLua Tombolo')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(14, 4)
    expect(linkset.prims[0]!.regionPosition().y).toBeCloseTo(24, 4)
  })

  it('a frame that starts past one edge, comes back, and leaves by another crosses there', async () => {
    const linkset = await frame(3, 250, 'SLua Tideland', '<-4.05, 0, 0>, 0.5, <4.05, 20, 0>, 2.0', 1500)
    expect(linkset.region).toBe('SLua Tombolo')
    linkset.advanceTime(1500)
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(3, 4)
    expect(linkset.prims[0]!.regionPosition().y).toBeCloseTo(14, 4)
  })

  it('a frame that reaches the edge on a whole millisecond crosses', async () => {
    const linkset = await frame(4.75, 40, 'SLua Tideland', '<-10, 0, 0>, 3.0, <0, 0, 0>, 1.0, <10, 0, 0>, 3.0', 3500)
    expect(linkset.region).toBe('SLua Mesa')
  })

  // In-world (Aditi, 2026-12-14, three LSL and two SLua runs): KFM_LOOP of <-6, 0, 0> over 3 s from
  // x = 3 crossed into Mesa in its first cycle, which ended at x = 253 there. The second cycle went
  // on from there to x = 247, and each cycle after it jumped back to x = 253. A control loop inside
  // Tideland jumped back to its start, x = 20, every cycle.
  it.each(KFM_LOOP)('%s: a loop that crosses goes on from where its cycle ended', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load({ x: 3, y: 40, z: 25 })
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(4500)
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(250, 4)
    linkset.advanceTime(1750)
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(252.5, 4)
    linkset.advanceTime(10000)
    expect(linkset.region).toBe('SLua Mesa')
    expect(list(script.global('log'))).toEqual([CHANGED_REGION])
  })

  it.each(KFM_LOOP)('%s: a loop inside the region jumps back to its start every cycle', async (_, source, language) => {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load({ x: 20, y: 40, z: 25 })
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(6750)
    expect(linkset.prims[0]!.regionPosition().x).toBeCloseTo(18.5, 4)
  })

  it('a path that comes back within the 50 ms and leaves by another edge crosses 50 ms after that', async () => {
    const linkset = await frame(3, 256, 'SLua Tideland', '<-4.01, 0, 0>, 0.5, <4, 5, 0>, 0.112', 560)
    expect(linkset.region).toBe('SLua Tideland')
    linkset.advanceTime(500)
    expect(linkset.region).toBe('SLua Tombolo')
    expect(linkset.prims[0]!.regionPosition().y).toBeCloseTo(5, 4)
  })

  it('a motion that ends just past an edge with no region goes off-world', async () => {
    const linkset = await frame(249, 40, 'SLua Tideland', '<8.0005, 0, 0>, 1.0', 2000)
    expect(linkset.dead).toBe(true)
  })

  it.each(KFM)('%s: motion inside the region does not cross', async (_, source, language) => {
    const { linkset, log } = await play(source, language, 20, -6)
    expect(log).toEqual(['moving_start SLua Tideland 20 40', 'moving_end SLua Tideland 14 44'])
    expect(linkset.region).toBe('SLua Tideland')
  })
})

describe('an avatar seated on a crossing object', () => {
  // In-world (Aditi, SLua Tideland and SLua Mesa, 2026-12-14, two runs, LSL and SLua attachments):
  // an avatar sat on a scripted box 3 m from Tideland's west edge, wearing two attachments, one
  // with an LSL and one with an SLua script, each holding a URL that answered 200 "alive". The box
  // went to x = -2 with llSetRegionPos and carried the avatar into Mesa at x = 254, then back to
  // Tideland at x = 2 with URLs taken in Mesa.
  // - Each attachment script got changed(256), CHANGED_REGION alone, once, reading the new region.
  // - The old URL of each attachment answered 404 "cap not found", as the box's did, and no
  //   http_request came. llGetFreeURLs in the attachments, which counts the avatar's 38, went back
  //   up by the URLs they had held.
  // - In both runs the box's changed came first and the attachments' after it.
  const SEAT = `list log;
    default {
      state_entry() { llSitTarget(<0, 0, 0.6>, ZERO_ROTATION); llRequestURL(); }
      changed(integer c) { log += "changed " + (string)c + " " + llGetRegionName(); llRegionSay(9, "seat " + (string)c); }
    }`
  // A second script in each attachment, and a listener in each region, record which changed ran first.
  const TELL = `default { changed(integer c) { llRegionSay(9, "worn " + (string)c); } }`
  const HEAR = `list heard; default { state_entry() { llListen(9, "", NULL_KEY, ""); } listen(integer ch, string n, key id, string m) { heard += m; } }`

  async function seated(source: string, language?: 'slua') {
    const f = await fixture(source, language)
    const seat = await loadLinkset({ world: f.world, region: 'SLua Tideland', owner: OWNER, position: { x: 3, y: 40, z: 25 },
      prims: [{ scripts: [{ name: 'seat', source: { source: SEAT } }] }] })
    const seatScript = seat.scripts['seat']!
    seatScript.start()
    seat.linkset.advanceTime(100)
    f.linkset.remove()
    const loaded = await loadLinkset({ world: f.world, region: 'SLua Tideland', owner: OWNER, position: { x: 6, y: 48, z: 23 },
      prims: [{ scripts: [{ name: 'probe', source: { source }, ...(language ? { language } : {}) }, { name: 'tell', source: { source: TELL } }] }] })
    const worn = { linkset: loaded.linkset, script: loaded.scripts['probe']! }
    for (const script of Object.values(loaded.scripts)) script.start()
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.linkset.advanceTime(100)
    const hear = async (region: string) => {
      const { scripts } = await loadLinkset({ world: f.world, region, owner: OWNER, position: { x: 128, y: 40, z: 25 },
        prims: [{ scripts: [{ name: 'hear', source: { source: HEAR } }] }] })
      scripts['hear']!.start()
      return () => list(scripts['hear']!.global('heard'))
    }
    const heard = { 'SLua Mesa': await hear('SLua Mesa'), 'SLua Tideland': await hear('SLua Tideland') }
    expect(f.world.sitAvatar(f.avatar, seat.linkset.prims[0]!)).toBe(true)
    seat.linkset.advanceTime(100)
    return { ...f, seat: seat.linkset, worn: worn.linkset, script: worn.script,
      log: () => list(worn.script.global('log')), heard }
  }

  const cross = (seat: { prims: { setPrimParam(rule: number, value: unknown[], link: number): void }[] }, x: number) =>
    seat.prims[0]!.setPrimParam(PRIM_POSITION, [{ x, y: 40, z: 25 }], 0)

  it.each(LANGUAGES)('%s: the attachments lose their URLs and get changed(CHANGED_REGION), after the seat', async (_, source, language) => {
    const f = await seated(source, language)
    const url = f.script.urls[0]!
    expect(url).toBeDefined()
    const before = f.log().length
    cross(f.seat, -2)
    f.seat.advanceTime(2000)
    expect(f.seat.region).toBe('SLua Mesa')
    expect(f.avatar.region).toBe('SLua Mesa')
    expect(f.script.urls).toEqual([])
    expect(f.script.sendHttpRequest(url + '/x').response?.status).toBe(404)
    expect(f.log().slice(before)).toEqual([`changed ${CHANGED_REGION} SLua Mesa 38`])
    expect(f.heard['SLua Mesa']()).toEqual([`seat ${CHANGED_REGION}`, `worn ${CHANGED_REGION}`])
  })

  it.each(LANGUAGES)('%s: a URL taken in the new region goes on the way back', async (_, source, language) => {
    const f = await seated(source, language)
    cross(f.seat, -2)
    f.seat.advanceTime(1000)
    f.script.reset()
    f.seat.advanceTime(100)
    const second = f.script.urls[0]!
    expect(second).toBeDefined()
    const before = f.log().length
    cross(f.seat, 258)
    f.seat.advanceTime(1000)
    expect(f.seat.region).toBe('SLua Tideland')
    expect(f.script.urls).toEqual([])
    expect(f.script.sendHttpRequest(second + '/x').response?.status).toBe(404)
    expect(f.log().slice(before)).toEqual([`changed ${CHANGED_REGION} SLua Tideland 38`])
    expect(f.heard['SLua Tideland']().slice(-2)).toEqual([`seat ${CHANGED_REGION}`, `worn ${CHANGED_REGION}`])
  })

  it('leaves a standing avatar\'s attachments alone', async () => {
    const f = await seated(LSL)
    f.world.standAvatar(f.avatar)
    f.seat.advanceTime(1000)
    const url = f.script.urls[0]!
    const before = f.log().length
    cross(f.seat, -2)
    f.seat.advanceTime(1000)
    expect(f.seat.region).toBe('SLua Mesa')
    expect(f.avatar.region).toBe('SLua Tideland')
    expect(f.script.urls).toEqual([url])
    expect(f.log().slice(before)).toEqual([])
  })
})
