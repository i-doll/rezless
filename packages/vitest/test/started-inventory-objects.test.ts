import { describe, expect, it } from 'vitest'
import { InventoryType, loadLinkset, makeInventoryItem, World, type Linkset, type ObjectInput } from '../src/index.js'

const OWNER = 'a0000000-0000-4000-8000-000000000001'

const SLUA_PAYLOAD = `
  print("top")
  count = 0
  count += 1
  LLEvents:on("on_rez", function(p) count += 1; print("on_rez") end)
`

const LSL_PAYLOAD = `
  integer setup;
  integer rezzes;
  default {
    state_entry() { setup = 7; llOwnerSay("state_entry"); }
    on_rez(integer p) { ++rezzes; llOwnerSay("on_rez " + (string)setup); }
  }
`

async function rez(payload: ObjectInput | Linkset) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const rezzer = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 128, y: 128, z: 30 }, prims: [{
    ...('allScripts' in payload
      ? { inventory: [makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT, object: payload })] }
      : { objects: { payload } }),
    scripts: [{ name: 'rezzer', source: { source:
      'default { state_entry() { llRezObject("payload", llGetPos() + <0,0,1>, ZERO_VECTOR, ZERO_ROTATION, 3); } }' } }],
  }] })
  rezzer.scripts['rezzer']!.start()
  const rezzed = world.linksets.filter(object => object !== rezzer.linkset)
  expect(rezzed).toHaveLength(1)
  return rezzed[0]!.allScripts()[0]!
}

function slua(started?: boolean): ObjectInput {
  return { ...(started === undefined ? {} : { started }),
    prims: [{ scripts: [{ name: 'child', language: 'slua', source: { source: SLUA_PAYLOAD, filename: 'child.luau' } }] }] }
}

function lsl(source: string, started = true): ObjectInput {
  return { started, prims: [{ scripts: [{ name: 'child', source: { source } }] }] }
}

// https://wiki.secondlife.com/wiki/On_rez
// https://wiki.secondlife.com/wiki/State_entry
//
// In-world (Aditi, SLua Tideland, 2026-12-11): a box got an LSL script and an SLua script
// dropped in from inventory. The LSL one set globals in state_entry, opened a listen, set a
// timer and changed state; the SLua one printed at top level and counted a global. Taken and
// rezzed from inventory, the box printed only on_rez: the LSL script ran on_rez in the state
// it had changed to, with every global kept, and still heard chat on its listen; the SLua
// script kept its globals and the locals its handler captured. A 12 s timer set in
// state_entry fired 7.5 s after the rez.
describe('inventory objects defined with started: true', () => {
  it('runs only on_rez in a rezzed SLua copy and keeps its globals', async () => {
    const child = await rez(slua(true))
    expect(child.printed).toEqual(['on_rez'])
    expect(child.global('count')).toBe(2)
  })

  it('runs the top level and then on_rez in an object without started', async () => {
    expect((await rez(slua())).printed).toEqual(['top', 'on_rez'])
    expect((await rez(slua(false))).printed).toEqual(['top', 'on_rez'])
  })

  it('runs state_entry and then on_rez in an LSL object without started', async () => {
    const child = await rez(lsl(LSL_PAYLOAD, false))
    expect(child.chat.map(c => c.text)).toEqual(['state_entry', 'on_rez 7'])
  })

  it('runs the first run under the owner who saved it', async () => {
    const child = await rez(lsl(`
      key owner; key creator;
      default { state_entry() { owner = llGetOwner(); creator = llGetCreator(); } }
    `))
    expect(child.global('owner')).toBe(OWNER)
    expect(child.global('creator')).toBe(OWNER)
  })

  it('runs on_rez without state_entry in an LSL copy and keeps the globals state_entry set', async () => {
    const child = await rez(lsl(LSL_PAYLOAD))
    expect(child.chat.map(c => c.text)).toEqual(['on_rez 7'])
    expect(child.global('setup')).toBe(7)
    expect(child.global('rezzes')).toBe(1)
  })

  it('rezzes an LSL script in the state its state_entry changed to', async () => {
    const child = await rez(lsl(`
      default { state_entry() { state ready; } on_rez(integer p) { llOwnerSay("default"); } }
      state ready { state_entry() { llOwnerSay("ready entry"); } on_rez(integer p) { llOwnerSay("ready on_rez"); } }
    `))
    expect(child.currentState).toBe('ready')
    expect(child.chat.map(c => c.text)).toEqual(['ready on_rez'])
  })

  it('keeps the listens and timers the first run set', async () => {
    const child = await rez(lsl(`
      integer ticks; string heard;
      default {
        state_entry() { llListen(5, "", NULL_KEY, ""); llSetTimerEvent(1); }
        timer() { ++ticks; }
        listen(integer c, string n, key k, string m) { heard = m; }
      }
    `))
    expect(child.callsOf('llListen')).toEqual([])
    child.advanceTime(1500)
    expect(child.global('ticks')).toBe(1)
    child.linkset.deliverChat({ channel: 5, name: 'A', key: OWNER, message: 'hi' })
    expect(child.global('heard')).toBe('hi')
  })

  // In-world (Aditi, SLua Tideland, 2026-12-11): the same two scripts dropped in not running,
  // so they never ran, then the box taken and rezzed: both stayed not running and printed
  // nothing. Set running, each ran its state_entry or top level, with no on_rez.
  it('rezzes a saved script that never ran as not running, and starts it from the top when set running', async () => {
    const loaded = await loadLinkset({ prims: [{ scripts: [{ name: 'child', source: { source: LSL_PAYLOAD } }] }] })
    loaded.scripts['child']!.running = false
    const child = await rez(loaded.linkset.copy())
    expect(child.running).toBe(false)
    expect(child.chat).toEqual([])
    child.running = true
    child.advanceTime(100)
    expect(child.chat.map(c => c.text)).toEqual(['state_entry'])
    expect(child.global('rezzes')).toBe(0)
  })

  // In-world (Aditi, SLua Tideland, 2026-12-11): the same two scripts dropped in running, so
  // they ran, then stopped and the box taken and rezzed: both stayed not running with no
  // on_rez. Set running, each started from the top with its globals back at their initial
  // values.
  it('rezzes a script stopped after its first run as not running, and starts it over when set running', async () => {
    const loaded = await loadLinkset({ prims: [{ scripts: [{ name: 'child', source: { source: `
      integer entries; integer rezzes;
      default { state_entry() { ++entries; llOwnerSay("state_entry"); } on_rez(integer p) { ++rezzes; } }
    ` } }] }] })
    loaded.linkset.startAll()
    loaded.scripts['child']!.running = false
    const child = await rez(loaded.linkset.copy())
    expect(child.running).toBe(false)
    expect(child.chat).toEqual([])
    child.running = true
    child.advanceTime(100)
    expect(child.chat.map(c => c.text)).toEqual(['state_entry'])
    expect(child.global('rezzes')).toBe(0)
    expect(child.global('entries')).toBe(1)
  })

  it('gives each rez its own copy of the started object', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const rezzer = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{
      objects: { payload: lsl(LSL_PAYLOAD) },
      scripts: [{ name: 'rezzer', source: { source: `default { state_entry() {
        llRezObject("payload", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0);
        llRezObject("payload", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0);
      } }` } }],
    }] })
    rezzer.scripts['rezzer']!.start()
    const copies = world.linksets.filter(object => object !== rezzer.linkset).map(object => object.allScripts()[0]!)
    expect(copies.map(s => [s.global('setup'), s.global('rezzes')])).toEqual([[7, 1], [7, 1]])
  })
})
