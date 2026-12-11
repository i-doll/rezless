import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType, PERM_ALL, PERM_COPY, type Linkset } from '../src/index.js'

// rezLag is a test setting with no Second Life behaviour of its own: it stands in for a lagging
// region, where a rezzed object turns up, and its rezzer hears object_rez, some time after the
// rez call. Everything else about the rez is what a rez without lag gives.
// https://wiki.secondlife.com/wiki/Object_rez
// https://wiki.secondlife.com/wiki/On_rez
// https://wiki.secondlife.com/wiki/LlRezObjectWithParams

const PROP = `integer rezzes; string rezzedAt;
  default { on_rez(integer p) { ++rezzes; rezzedAt = llGetTimestamp(); llSay(6, "prop on_rez"); } }`

const WITH_PARAMS = 'returned = llRezObjectWithParams("prop", [REZ_POS, <1,0,0>, TRUE, FALSE]);'

async function fixture({ call = WITH_PARAMS, perms = PERM_ALL, prop }: { call?: string; perms?: number; prop?: Linkset } = {}) {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const object = prop ?? (await loadLinkset({ prims: [{ name: 'prop', scripts: [{ name: 'prop', source: { source: PROP } }] }] })).linkset
  const item = makeInventoryItem({ name: 'prop', type: InventoryType.OBJECT })
  Object.assign(item, { object, permMask: { ...item.permMask, owner: perms } })
  const loaded = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source: `
      key returned; key prop; integer rezzes; integer changes; string calledAt;
      default {
        touch_start(integer n) { calledAt = llGetTimestamp(); ${call} }
        object_rez(key id) { prop = id; ++rezzes; llSay(6, "object_rez"); }
        changed(integer c) { if (c & CHANGED_INVENTORY) ++changes; }
      }` } }],
  }] })
  const rezzer = loaded.scripts['rezzer']!
  rezzer.start()
  return { world, rezzer, linkset: loaded.linkset }
}

const propScript = (world: World) => world.linksets.find(l => l.prims[0]!.name === 'prop')!.allScripts()[0]!
const ms = (timestamp: unknown) => Date.parse((timestamp as string).slice(0, 23) + 'Z')

it('rezzes with no lag by default', async () => {
  const f = await fixture()
  expect(f.linkset.rezLag).toBe(0)
  f.rezzer.fire('touch_start', { num_detected: 1 })
  expect(f.world.linksets).toHaveLength(2)
  expect(f.rezzer.global('rezzes')).toBe(1)
  expect(propScript(f.world).global('rezzes')).toBe(1)
})

it('rezzes the object late, returning its key at once', async () => {
  const f = await fixture()
  f.linkset.rezLag = 500
  f.rezzer.fire('touch_start', { num_detected: 1 })
  const returned = f.rezzer.global('returned') as string
  expect(returned).toMatch(/^[0-9a-f-]{36}$/)
  f.linkset.advanceTime(300)
  // Not there yet: no object, no object_rez.
  expect(f.world.linksets).toHaveLength(1)
  expect(f.rezzer.global('rezzes')).toBe(0)
  f.linkset.advanceTime(300)
  expect(f.world.linksets).toHaveLength(2)
  expect(f.world.linksets[1]!.prims[0]!.key).toBe(returned)
  expect(f.rezzer.global('prop')).toBe(returned)
  expect(propScript(f.world).global('rezzes')).toBe(1)
})

it.each([1, 10, 1000])('brings on_rez %i ms later than a rez without lag', async lag => {
  const late = async (rezLag: number) => {
    const f = await fixture()
    f.linkset.rezLag = rezLag
    f.rezzer.fire('touch_start', { num_detected: 1 })
    f.linkset.advanceTime(rezLag + 500)
    return ms(propScript(f.world).global('rezzedAt')) - ms(f.rezzer.global('calledAt'))
  }
  expect(Math.abs(await late(lag) - await late(0) - lag)).toBeLessThanOrEqual(1)
})

it('delays llRezObject and llRezAtRoot too', async () => {
  for (const fn of ['llRezObject', 'llRezAtRoot']) {
    const f = await fixture({ call: `${fn}("prop", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0);` })
    f.linkset.rezLag = 500
    f.rezzer.fire('touch_start', { num_detected: 1 })
    expect(f.world.linksets).toHaveLength(1)
    f.linkset.advanceTime(600)
    expect(f.world.linksets).toHaveLength(2)
    expect(f.rezzer.global('rezzes')).toBe(1)
  }
})

it('keeps the order of on_rez and object_rez that a rez without lag gives', async () => {
  const order = async (lag: number) => {
    const f = await fixture()
    const { scripts } = await loadLinkset({ world: f.world, region: 'rez region', position: { x: 100, y: 102, z: 30 }, prims: [{
      name: 'listener', scripts: [{ name: 'listener', source: { source: `list heard;
        default { state_entry() { llListen(6, "", NULL_KEY, ""); } listen(integer c, string n, key id, string m) { heard += m; } }` } }],
    }] })
    scripts['listener']!.start()
    f.linkset.rezLag = lag
    f.rezzer.fire('touch_start', { num_detected: 1 })
    f.linkset.advanceTime(lag + 500)
    return scripts['listener']!.global('heard')
  }
  const prompt = await order(0)
  expect(prompt).toHaveLength(2)
  expect(await order(750)).toEqual(prompt)
})

it('rezzes each call of a rezzer that rezzes again during the lag', async () => {
  const f = await fixture()
  f.linkset.rezLag = 1000
  f.rezzer.fire('touch_start', { num_detected: 1 })
  f.linkset.advanceTime(500)
  f.rezzer.fire('touch_start', { num_detected: 1 })
  f.linkset.advanceTime(1000)
  expect(f.world.linksets).toHaveLength(3)
  expect(f.rezzer.global('rezzes')).toBe(2)
})

it('keeps the lag a rez was called with when rezLag changes', async () => {
  const f = await fixture()
  f.linkset.rezLag = 1000
  f.rezzer.fire('touch_start', { num_detected: 1 })
  f.linkset.rezLag = 0
  f.linkset.advanceTime(500)
  expect(f.world.linksets).toHaveLength(1)
  f.linkset.advanceTime(600)
  expect(f.world.linksets).toHaveLength(2)
})

it('takes a no-copy item out of inventory at the rez call, not when the object turns up', async () => {
  const f = await fixture({ perms: PERM_ALL & ~PERM_COPY })
  f.linkset.rezLag = 500
  f.rezzer.fire('touch_start', { num_detected: 1 })
  f.linkset.advanceTime(100)
  expect(f.linkset.prims[0]!.inventory.some(i => i.name === 'prop')).toBe(false)
  expect(f.rezzer.global('changes')).toBe(1)
  expect(f.rezzer.global('rezzes')).toBe(0)
  // A second rez before the first object turns up finds nothing to rez.
  f.rezzer.fire('touch_start', { num_detected: 1 })
  f.linkset.advanceTime(1000)
  expect(f.world.linksets).toHaveLength(2)
  expect(f.rezzer.global('rezzes')).toBe(1)
})

it('rezzes the object when the rezzer is gone before it turns up, as a rez without lag does', async () => {
  const f = await fixture()
  f.linkset.rezLag = 500
  f.rezzer.fire('touch_start', { num_detected: 1 })
  const { linkset: bystander } = await loadLinkset({ world: f.world, region: 'rez region', prims: [{ name: 'bystander' }] })
  f.linkset.remove()
  bystander.advanceTime(1000)
  expect(f.world.linksets.map(l => l.prims[0]!.name)).toEqual(['bystander', 'prop'])
  expect(propScript(f.world).global('rezzes')).toBe(1)
})
