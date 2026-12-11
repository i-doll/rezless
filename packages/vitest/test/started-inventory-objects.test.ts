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

function lsl(source: string, started = true, objects?: Record<string, ObjectInput>): ObjectInput {
  return { started, prims: [{ scripts: [{ name: 'child', source: { source } }], ...(objects ? { objects } : {}) }] }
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

describe('the first run of a started object', () => {
  async function load(payload: ObjectInput) {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const ear = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 128, y: 128, z: 30 }, prims: [{
      scripts: [{ name: 'ear', source: { source: `list heard;
        default { state_entry() { llListen(0, "", NULL_KEY, ""); }
          listen(integer c, string n, key k, string m) { heard += m; } }` } }],
    }] })
    ear.scripts['ear']!.start()
    const before = world.clock.now
    const rezzer = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 128, y: 128, z: 30 }, prims: [{
      objects: { payload },
      scripts: [{ name: 'rezzer', source: { source:
        'default { state_entry() { llRezObject("payload", llGetPos() + <0,0,1>, ZERO_VECTOR, ZERO_ROTATION, 3); } }' } }],
    }] })
    return { world, ear: ear.scripts['ear']!, rezzer, before }
  }

  async function rezzed(payload: ObjectInput) {
    const loaded = await load(payload)
    const known = new Set(loaded.world.linksets)
    loaded.rezzer.scripts['rezzer']!.start()
    const copies = loaded.world.linksets.filter(object => !known.has(object))
    expect(copies).toHaveLength(1)
    return { ...loaded, child: copies[0]!.allScripts()[0]! }
  }

  // https://wiki.secondlife.com/wiki/LlGetRegionName
  // In-world (Aditi, SLua Tideland, 2026-12-11): a box saved llGetRegionName() in state_entry
  // ("SLua Tideland"), was taken and rezzed nearby, and on_rez reported saved=SLua Tideland
  // now=SLua Tideland, with state_entry not run again.
  it("reads the rezzer's region in state_entry", async () => {
    const { child } = await rezzed(lsl(`string region;
      default { state_entry() { region = llGetRegionName(); } on_rez(integer p) { llOwnerSay(region + " " + llGetRegionName()); } }`))
    expect(child.global('region')).toBe('home')
    expect(child.chat.map(c => c.text)).toEqual(['home home'])
  })

  it("reads the rezzer's region at the SLua top level", async () => {
    const { child } = await rezzed({ started: true, prims: [{ scripts: [{ name: 'child', language: 'slua',
      source: { source: 'region = ll.GetRegionName()', filename: 'child.luau' } }] }] })
    expect(child.global('region')).toBe('home')
  })

  // https://wiki.secondlife.com/wiki/LlRezObject
  it("leaves what the first run rezzed in the region and out of the rezzed copy's log", async () => {
    const { world, rezzer, child } = await rezzed(lsl(`integer helpers;
      default {
        state_entry() { llRezObject("helper", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0); }
        object_rez(key id) { ++helpers; }
      }`, true, { helper: { prims: [{ name: 'helper' }] } }))
    const helpers = world.linksets.filter(object => object.prims[0]!.name === 'helper')
    expect(helpers).toHaveLength(1)
    expect(world.linksets).not.toContain(undefined)
    expect(child.global('helpers')).toBe(1)
    expect(child.callsOf('llRezObject')).toEqual([])
    expect(world.linksets.filter(object => object !== rezzer.linkset && object.allScripts()[0]?.scriptName === 'child')).toEqual([child.linkset])
  })

  it("sends its chat to the region and leaves it out of the rezzed copy's log", async () => {
    const { ear, child } = await rezzed(lsl(`default { state_entry() { llSay(0, "first run"); } }`))
    expect(ear.global('heard')).toEqual(['first run'])
    expect(child.chat).toEqual([])
  })

  it('takes the first-run object out of the region before anything rezzes it', async () => {
    const { world, rezzer } = await load(lsl(LSL_PAYLOAD))
    expect(world.linksets.filter(object => object !== rezzer.linkset && object.allScripts()[0]?.scriptName === 'child')).toEqual([])
  })

  it("moves the region's clock on by the time the first run takes", async () => {
    const { world, before } = await load(lsl('default { state_entry() { llSleep(2); } }'))
    expect(world.clock.now - before).toBeGreaterThanOrEqual(2000)
  })

  it('runs beside a rezzer outside any world, leaving what it rezzed next to the rezzer', async () => {
    const rezzer = await loadLinkset({ prims: [{ objects: { payload: lsl(`string region;
      default { state_entry() { region = llGetRegionName(); llRezObject("helper", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0); } }`,
    true, { helper: { prims: [{ name: 'helper' }] } }) } }] })
    const [rezzerLinkset, helper] = rezzer.linkset.peers
    expect(rezzer.linkset.peers).toHaveLength(2)
    expect(rezzerLinkset).toBe(rezzer.linkset)
    expect(helper!.prims[0]!.name).toBe('helper')
    const payload = rezzer.prims[0]!.inventory.find(item => item.name === 'payload')!.object!
    expect(payload.allScripts()[0]!.global('region')).toBe('Rezless')
  })

  it("lists the taken first-run object among the region's removed objects", async () => {
    const { world } = await load(lsl(LSL_PAYLOAD))
    expect(world.removedLinksets).toHaveLength(1)
    expect(world.removedLinksets[0]!.dead).toBe(true)
    expect(world.removedLinksets[0]!.allScripts()[0]!.chat.map(c => c.text)).toEqual(['state_entry'])
  })

  it("runs in the rezzer's region when it sits inside an object that hasn't started", async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    await loadLinkset({ world, region: 'home', position: { x: 50, y: 60, z: 30 }, prims: [{ objects: { outer: { prims: [{ objects: {
      inner: lsl(`string region; vector pos;
        default { state_entry() { region = llGetRegionName(); pos = llGetPos(); llRezObject("helper", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0); } }`,
      true, { helper: { prims: [{ name: 'helper' }] } }),
    } }] } } }] })
    expect(world.linksets.map(object => object.prims[0]!.name)).toEqual(['Object', 'helper'])
    expect(world.removedLinksets[0]!.allScripts()[0]!.global('region')).toBe('home')
    expect(world.removedLinksets[0]!.allScripts()[0]!.global('pos')).toEqual({ x: 50, y: 60, z: 30 })
  })

  it('runs at the rezzer unless the definition gives its own position', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const where = 'vector pos; default { state_entry() { pos = llGetPos(); } }'
    await loadLinkset({ world, region: 'home', position: { x: 100, y: 100, z: 30 }, prims: [
      { objects: { here: lsl(where), placed: { ...lsl(where), position: { x: 10, y: 20, z: 40 } } } },
    ] })
    expect(world.removedLinksets.map(object => object.allScripts()[0]!.global('pos'))).toEqual([
      { x: 100, y: 100, z: 30 }, { x: 10, y: 20, z: 40 },
    ])
  })
})
