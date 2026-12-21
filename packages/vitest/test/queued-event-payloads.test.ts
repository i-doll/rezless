import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Linkset } from '../src/index.js'

// A queued event's payload holds the event's own data: what a handler reads through its
// parameters and the llDetected* functions. The scheduler keeps its own record of each event apart
// from it, so nothing in a payload is there for the host alone.

const OWNER = 'abcdefab-1111-1111-1111-111111111111'
const BOB = 'bbbbbbbb-2222-4222-8222-222222222222'
const ground = { pos: { x: 124, y: 52, z: 22.31 } }
const SIM_FRAME_MS = 1000 / 45

const source = `list log;
  default {
    state_entry() { llSetTimerEvent(0.5); }
    link_message(integer f, integer n, string s, key id) {
      if (s == "lag") { llSleep(1.0); llSetTimerEvent(0.5); llSleep(3.0); }
      else if (s == "spin") { llOwnerSay("spin"); llSleep(1.0); }
      else if (s == "hit") { llDamage(llGetKey(), 12.0, 5); llSleep(3.0); }
      else llSleep(n / 1000.0);
      log += s;
    }
    timer() { log += "tick"; }
    touch_start(integer n) { log += "ts"; }
    touch(integer n) { log += "t"; }
    touch_end(integer n) { log += "te"; }
    land_collision_start(vector p) { log += "lcs"; }
    land_collision(vector p) { log += "lc"; }
    land_collision_end(vector p) { log += "lce"; }
    on_damage(integer n) { log += "damage"; }
    final_damage(integer n) { log += "final"; }
  }`

async function box() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  const bob = world.addAvatar({ region: 'home', key: BOB, username: 'bob.resident' })
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'main', source: { source } }] }] })
  linkset.damageEnabled = true
  const script = scripts.main!
  script.mock('llOwnerSay', (ctx) => { ctx.busy(3000); return undefined })
  script.start()
  linkset.advanceTime(0)
  const at = (event: string, payload: Record<string, unknown>) => linkset.clock.schedule(script, linkset.clock.now, event, payload)
  return {
    linkset, bob,
    at,
    link: (str: string, num = 0) => at('link_message', { sender_num: 0, num, str, id: '' }),
    log: () => script.global('log') as string[],
  }
}

/**
 * The payload keys starting with `__` in any queued event, seen frame by frame over `ms`, running
 * each of `steps` at its time (ms from now).
 */
function hostKeys(linkset: Linkset, ms: number, steps: Record<number, () => void> = {}): string[] {
  const seen = new Set<string>()
  const look = () => {
    for (const e of linkset.clock.pendingEvents()) for (const key of Object.keys(e.payload)) if (key.startsWith('__')) seen.add(`${e.event}.${key}`)
  }
  const due = Object.entries(steps).map(([at, step]) => [Number(at), step] as const).sort((a, b) => a[0] - b[0])
  look()
  for (let t = 0; t < ms; t += SIM_FRAME_MS) {
    while (due.length && due[0]![0] <= t) {
      due.shift()![1]()
      look()
    }
    linkset.advanceTime(SIM_FRAME_MS)
    look()
  }
  return [...seen]
}

const lslClicks = `list log; integer naps;
  default {
    link_message(integer f, integer n, string s, key id) { if (s == "spin") llOwnerSay("spin"); else llSleep(3.0); log += s; }
    touch_start(integer k) { log += "ts"; if (naps) { --naps; llSleep(3.0); llSleep(3.0); } }
    touch(integer k) { log += "t"; }
    touch_end(integer k) { log += "te"; }
  }`

const sluaClicks = `log = {}
  LLEvents:on("link_message", function(f, n, s, id) if s == "spin" then ll.OwnerSay("spin") else ll.Sleep(3) end table.insert(log, s) end)
  LLEvents:on("touch_start", function(d) table.insert(log, "ts") end)
  LLEvents:on("touch", function(d) table.insert(log, "t") end)
  LLEvents:on("touch_end", function(d) table.insert(log, "te") end)`

/** An object whose script naps or spins 3 s on a link message, for clicks from its owner and Bob. */
async function clickBox(language: 'lsl' | 'slua') {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  const bob = world.addAvatar({ region: 'home', key: BOB, username: 'bob.resident' })
  const source = language === 'slua' ? sluaClicks : lslClicks
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'main', source: { source }, language }] }] })
  const script = scripts.main!
  script.mock('llOwnerSay', (ctx) => { ctx.busy(3000); return undefined })
  script.start()
  linkset.advanceTime(100)
  const owner = { key: OWNER }
  return {
    linkset, script,
    link: (str: string) => () => linkset.clock.schedule(script, linkset.clock.now, 'link_message', { sender_num: 0, num: 0, str, id: '' }),
    press: (avatar: 'owner' | 'bob') => () => linkset.press(0, { avatar: avatar === 'bob' ? bob : owner }),
    release: (avatar: 'owner' | 'bob') => () => linkset.release(avatar === 'bob' ? bob : owner),
    click: (avatar: 'owner' | 'bob') => () => {
      linkset.press(0, { avatar: avatar === 'bob' ? bob : owner })
      linkset.release(avatar === 'bob' ? bob : owner)
    },
    log: () => script.global('log') as string[],
  }
}

describe('queued event payloads', () => {
  it('hold no host bookkeeping for a timer tick that a sleep made late', async () => {
    const f = await box()
    f.link('lag')
    expect(hostKeys(f.linkset, 6_000)).toEqual([])
    expect(f.log()).toContain('tick')
  })

  it('hold no host bookkeeping for the ticks a busy handler held back', async () => {
    const f = await box()
    f.link('spin')
    expect(hostKeys(f.linkset, 6_000)).toEqual([])
    expect(f.log()).toContain('tick')
  })

  it('hold no host bookkeeping for clicks merged in a sleep', async () => {
    const f = await box()
    f.link('nap', 3_000)
    f.linkset.advanceTime(100)
    f.linkset.press(0)
    f.linkset.press(0, { avatar: f.bob })
    f.linkset.advanceTime(100)
    f.linkset.release()
    f.linkset.advanceTime(100)
    f.linkset.press(0)
    f.linkset.advanceTime(500)
    f.linkset.release(f.bob)
    f.linkset.release()
    expect(hostKeys(f.linkset, 4_000)).toEqual([])
    expect(f.log()).toContain('ts')
  })

  it('hold no host bookkeeping for a click pressed while a touch_start runs for an ended click', async () => {
    const f = await clickBox('lsl')
    f.script.setGlobal('naps', 1)
    expect(hostKeys(f.linkset, 16_000, { 0: f.link('nap'), 1000: f.click('owner'), 4500: f.click('owner'), 7500: f.click('bob') })).toEqual([])
    expect(f.log()).toContain('te')
  })

  it('hold no host bookkeeping for a touch moved ahead of a touch_start, or a touch_start waiting behind a touch_end', async () => {
    const f = await clickBox('slua')
    expect(hostKeys(f.linkset, 8_000, { 0: f.press('owner'), 300: f.link('spin'), 1000: f.press('bob'), 1300: f.release('bob'), 2000: f.press('bob'), 2300: f.release('bob'), 4500: f.release('owner') })).toEqual([])
    expect(f.log()).toContain('te')
  })

  it('hold no host bookkeeping for land contacts held in a sleep', async () => {
    const f = await box()
    f.link('nap', 2_000)
    f.linkset.advanceTime(100)
    for (const event of ['land_collision_start', 'land_collision', 'land_collision', 'land_collision_end', 'land_collision_start', 'land_collision', 'land_collision']) {
      f.at(event, ground)
      f.linkset.advanceTime(44)
    }
    expect(hostKeys(f.linkset, 3_000)).toEqual([])
    expect(f.log()).toContain('lc')
  })

  it('hold no host bookkeeping for a damage event held in a sleep', async () => {
    const f = await box()
    f.link('hit')
    expect(hostKeys(f.linkset, 4_000)).toEqual([])
    expect(f.log()).toEqual(expect.arrayContaining(['damage', 'final']))
  })
})
