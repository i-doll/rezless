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
//   llSetLinkPrimitiveParamsFast call, but only four of nine llSetRegionPos calls: the other five
//   returned after the crossing, and a second llSetRegionPos in the same handler then took
//   Mesa's coordinates. rezless crosses 50 ms after either call. Right after llSetPos, whose call takes 0.2 s, it read Mesa.
// - llGetTime stood still for the crossing itself, about 90 ms of wall time.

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
  const load = async (position = { x: 3, y: 40, z: 25 }) => {
    const { linkset, scripts } = await loadLinkset({ world, region: 'SLua Tideland', owner: OWNER, position,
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

  async function run(source: string, language: 'slua' | undefined, from = { x: 3, y: 40, z: 25 }) {
    const f = await fixture(source, language)
    const { linkset, script } = await f.load(from)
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

  it.each(move('r = llSetRegionPos(<-5, 40, 25>);', 'll.SetRegionPos(vector(-5, 40, 25))'))('%s: llSetRegionPos crosses from further in', async (_, source, language) => {
    const { linkset } = await run(source, language, { x: 14, y: 40, z: 25 })
    expect(linkset.region).toBe('SLua Mesa')
    expect(linkset.prims[0]!.regionPosition()).toEqual({ x: 251, y: 40, z: 25 })
  })

  // In-world (Tideland's east edge, with no region beyond): llSetPos, llSetRegionPos and
  // llSetLinkPrimitiveParamsFast to x = 258 sent the object off-world. The region returned it to
  // its owner's Lost and Found ("because it went off-world") and its scripts said nothing more.
  // llSetRegionPos(<268, y, z>) returned FALSE and the object stayed.
  it.each([
    ['llSetPos(<258, 40, 25>);', 'll.SetPos(vector(258, 40, 25))'],
    ['llSetRegionPos(<258, 40, 25>);', 'll.SetRegionPos(vector(258, 40, 25))'],
    ['llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_POSITION, <258, 40, 25>]);', 'll.SetLinkPrimitiveParamsFast(LINK_THIS, {PRIM_POSITION, vector(258, 40, 25)})'],
  ].flatMap(([lsl, slua]) => move(lsl!, slua!).map(([language, source, kind]) => [`${language}: ${lsl}`, source, kind] as const)))('%s into no region sends the object off-world', async (_, source, language) => {
    const { linkset, log } = await run(source, language, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(true)
    expect(log).not.toContain('changed')
  })

  it('llSetRegionPos more than 10 m past an edge with no region is refused', async () => {
    const { linkset, log } = await run(move('r = llSetRegionPos(<268, 40, 25>);', '')[0][1], undefined, { x: 253, y: 40, z: 25 })
    expect(linkset.dead).toBe(false)
    expect(log).toEqual([0, 'SLua Tideland', { x: 253, y: 40, z: 25 }])
  })
})
