import { describe, expect, it } from 'vitest'
import { addScript, InventoryType, loadLinkset, makeInventoryItem, World } from '../src/index.js'

// Scheduler ordering rules that no other test pinned. Each test records the order rezless gives
// today, so that the scheduler can be restructured without changing it.

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function build(sources: Record<string, string>) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const loaded = await loadLinkset({ world, region: 'home', owner: OWNER,
    prims: [{ scripts: Object.entries(sources).map(([name, source]) => ({ name, source: { source } })) }] })
  return { world, ...loaded }
}

const order = (l: { linksetData: Map<string, { value: string }> }) => l.linksetData.get('order')?.value ?? ''

describe('scripts that sleep', () => {
  // https://wiki.secondlife.com/wiki/LlSleep
  it('wakes the script listed first when two scripts wake at the same time', async () => {
    const sleeper = (tag: string) => `default { state_entry() { llSleep(1.0); llLinksetDataWrite("order", llLinksetDataRead("order") + "${tag}"); } }`
    const { linkset } = await build({ a: sleeper('a'), b: sleeper('b') })
    linkset.startAll()
    linkset.advanceTime(2_000)
    expect(order(linkset)).toBe('ab')
  })
})

describe('a tick that falls due while a busy handler spins', () => {
  const main = `list log;
    default {
      state_entry() { llSetTimerEvent(1.0); }
      link_message(integer from, integer n, string s, key id) {
        if (s == "spin") { log += "begin"; llOwnerSay("spin"); log += "end"; }
        else log += "link " + (string)n;
      }
      timer() { log += "timer"; }
    }`
  const pinger = `default { link_message(integer from, integer n, string s, key id) { if (s == "ping") llMessageLinked(LINK_THIS, 9, "pong", ""); } }`

  it('is queued ahead of a message another script sends at the same instant', async () => {
    const { world, linkset, scripts } = await build({ main, pinger })
    const script = scripts.main!
    script.mock('llOwnerSay', (ctx) => { ctx.busy(1_500); return undefined })
    linkset.startAll()
    linkset.advanceTime(200)
    world.clock.schedule(script, world.clock.now, 'link_message', { sender_num: 1, num: 0, str: 'spin', id: '' })
    linkset.advanceTime(0)
    // The timer was set at 0 s, so its first tick falls due at 1 s, inside the spin.
    world.clock.schedule(scripts.pinger!, 1_000, 'link_message', { sender_num: 1, num: 0, str: 'ping', id: '' })
    linkset.advanceTime(3_000)
    expect(script.global('log')).toEqual(['begin', 'end', 'timer', 'link 9', 'timer', 'timer'])
  })
})

describe('simulator tasks', () => {
  const logger = `list log; default { link_message(integer from, integer n, string s, key id) { log += s; } }`

  it('runs a task before the events due with it, or after them when it runs after events', async () => {
    const { world, linkset, scripts } = await build({ logger })
    const script = scripts.logger!
    linkset.startAll()
    linkset.advanceTime(200)
    const seen: string[] = []
    const mark = (name: string) => () => { seen.push(`${name} after ${(script.global('log') as string[]).join(',') || 'nothing'}`) }
    const at = world.clock.now + 100
    world.clock.scheduleTask(script, at, mark('after-events task'), true)
    world.clock.schedule(script, at, 'link_message', { sender_num: 1, num: 0, str: 'message', id: '' })
    world.clock.scheduleTask(script, at, mark('task'))
    linkset.advanceTime(500)
    expect(seen).toEqual(['task after nothing', 'after-events task after message'])
  })
})

describe('the tick that stands for the later ticks a busy handler held back', () => {
  const main = `list log;
    default {
      state_entry() { llSetTimerEvent(1.0); }
      link_message(integer from, integer n, string s, key id) { log += "begin"; llOwnerSay("spin"); log += "end"; }
      changed(integer c) { log += "changed"; }
      timer() { log += "timer"; }
    }`

  it('keeps the timer from ticking again while it waits behind other events', async () => {
    const { world, linkset, prims, scripts } = await build({ main })
    const script = scripts.main!
    script.mock('llOwnerSay', (ctx) => { ctx.busy(3_850); return undefined })
    linkset.startAll()
    linkset.advanceTime(100)
    world.clock.schedule(script, world.clock.now, 'link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.advanceTime(2_400)
    prims[0]!.addInventory(makeInventoryItem({ name: 'n1', type: InventoryType.NOTECARD, notecardLines: ['x'] }))
    linkset.advanceTime(200)
    prims[0]!.addInventory(makeInventoryItem({ name: 'n2', type: InventoryType.NOTECARD, notecardLines: ['x'] }))
    linkset.advanceTime(4_000)
    // The second changed waits two frames behind the first, long enough for the next tick to fall due.
    expect(script.global('log')).toEqual(['begin', 'end', 'timer', 'changed', 'changed', 'timer', 'timer', 'timer'])
  })
})

describe('a script told that its object moves', () => {
  const looper = `default {
    link_message(integer f, integer n, string m, key id) {
      if (m != "go") return;
      llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
      llSetKeyframedMotion([<0, 0, 0.3>, 1.0, <0, 0, -0.3>, 1.0], [KFM_MODE, KFM_LOOP, KFM_DATA, KFM_TRANSLATION]);
    }
  }`
  const watcher = `list log;
    default {
      state_entry() { log += "entry"; llMessageLinked(LINK_THIS, 0, "hello", ""); }
      link_message(integer f, integer n, string m, key id) { log += m; }
      moving_start() { log += "moving_start"; }
    }`

  it('is told once the state_entry of a script set running has run, after the events it raised', async () => {
    const { linkset, prims, scripts } = await build({ looper })
    prims[0]!.params.position = { x: 128, y: 128, z: 100 }
    linkset.startAll()
    scripts.looper!.fire('link_message', { sender_num: 0, num: 0, str: 'go', id: '' })
    linkset.advanceTime(500)
    const added = await addScript(prims[0]!, { name: 'added', source: { source: watcher } }, { running: false })
    linkset.advanceTime(500)
    added.running = true
    linkset.advanceTime(500)
    expect(added.global('log')).toEqual(['entry', 'hello', 'moving_start'])
  })
})
