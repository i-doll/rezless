import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetObjectDetails
// OBJECT_CREATION_TIME is when a prim was made, and OBJECT_REZ_TIME when it was last rezzed.

const READ = `string times(key k) {
    return llDumpList2String(llGetObjectDetails(k, [OBJECT_CREATION_TIME, OBJECT_REZ_TIME]), " ");
  }`

const START = 1_800_000_000

async function rezzer() {
  const world = new World({ startUnixTime: START })
  world.addRegion('rez region', { x: 0, y: 0 })
  const stored = (await loadLinkset({ startUnixTime: START, prims: [{ name: 'prop' }, { name: 'part' }] })).linkset
  const item = Object.assign(makeInventoryItem({ name: 'prop', type: InventoryType.OBJECT }), { object: stored })
  world.clock.advance(60_000)
  const { linkset, scripts } = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source: `${READ}
      list read; key last; string called;
      default {
        touch_start(integer n) { called = llGetTimestamp(); llRezObject("prop", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0); }
        link_message(integer s, integer n, string m, key id) { llDerezObject(last, DEREZ_TO_INVENTORY); }
        object_rez(key id) {
          last = id;
          read += [times(id), times(llList2Key(llGetObjectDetails(id, [OBJECT_ROOT]), 0)), called];
        }
      }` } }],
  }] })
  const script = scripts['rezzer']!
  script.start()
  const rez = () => { script.fire('touch_start', { num_detected: 1 }); linkset.advanceTime(5000) }
  const take = () => { script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' }); linkset.advanceTime(5000) }
  const reads = () => script.global('read') as string[]
  const prop = () => world.linksets.find(l => l.prims[0]!.name === 'prop')!
  return { world, linkset, script, rez, take, reads, prop }
}

const times = (read: string) => read.split(' ') as [string, string]
const stamp = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.(\d+)Z$/, (_, ms: string) => `.${ms.padEnd(6, '0')}Z`)

// In-world: object.create of a box, then its own llGetObjectDetails -> OBJECT_CREATION_TIME and
// OBJECT_REZ_TIME were the same moment, the create (Aditi, SLua Tideland, 2026-12-12).
it('reads a new object\'s rez time as its creation time', async () => {
  const world = new World({ startUnixTime: START })
  world.addRegion('rez region', { x: 0, y: 0 })
  world.clock.advance(2500)
  const { scripts } = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'box', scripts: [{ name: 'box', source: { source: `${READ}
    string read; default { state_entry() { read = times(llGetKey()); } }` } }] }] })
  scripts['box']!.start()
  expect(scripts['box']!.global('read')).toBe(`${stamp(START + 2.5)} ${stamp(START + 2.5)}`)
})

// In-world: llRezObject of a two-prim object made 70 s earlier, then llGetObjectDetails in the
// rezzer's object_rez and in the object's on_rez, three times -> OBJECT_CREATION_TIME stayed when
// each prim was made, and OBJECT_REZ_TIME was the rez call's frame, the same for both prims
// (Aditi, SLua Tideland, 2026-12-12).
it('keeps the creation time of each prim and reads the rez call as the rez time', async () => {
  const f = await rezzer()
  f.rez()
  const [root, ofRoot, called] = f.reads()
  const [created, rezzed] = times(root!)
  expect(created).toBe(stamp(START))
  expect(rezzed).toBe(called)
  expect(ofRoot).toBe(root)
  const [made, part] = f.prop().prims
  expect(part!.createdAt).toBe(made!.createdAt)
  expect(part!.rezzedAt).toBe(made!.rezzedAt)
})

// In-world: two copies rezzed from one inventory item 5 s apart -> the same OBJECT_CREATION_TIME,
// and OBJECT_REZ_TIME 5.7 s apart, each its own rez (Aditi, SLua Tideland, 2026-12-12).
it('gives copies from one item the same creation time and their own rez times', async () => {
  const f = await rezzer()
  f.rez()
  f.rez()
  const [first, , , second] = f.reads()
  expect(times(first!)[0]).toBe(times(second!)[0])
  expect(times(second!)[1] > times(first!)[1]).toBe(true)
})

// In-world: an object made at 00:22:04 and taken into inventory, then rezzed again at 00:22:38 ->
// OBJECT_CREATION_TIME 00:22:04 and OBJECT_REZ_TIME 00:22:38 (Aditi, SLua Tideland, 2026-12-12).
it('keeps the creation time and takes a new rez time through a take and re-rez', async () => {
  const f = await rezzer()
  f.rez()
  f.take()
  f.rez()
  const [first, , , again] = f.reads()
  expect(times(again!)[0]).toBe(times(first!)[0])
  expect(times(again!)[1] > times(first!)[1]).toBe(true)
})

// In-world: a shift-copy of a rezzed object -> OBJECT_CREATION_TIME of the original and a new
// OBJECT_REZ_TIME, the moment of the copy, on every prim (Aditi, SLua Tideland, 2026-12-12).
it('keeps the creation time on a duplicate and gives it a new rez time', async () => {
  const f = await rezzer()
  f.rez()
  const original = f.prop()
  f.linkset.advanceTime(3000)
  const copy = original.duplicate({ x: 0, y: 0, z: 1 })
  copy.prims.forEach((prim, i) => {
    expect(prim.createdAt).toBe(original.prims[i]!.createdAt)
    expect(prim.rezzedAt).toBe(f.world.clock.now)
  })
})

// In-world: a box linked as child to one made 8 s earlier -> each prim kept its own creation
// and rez time until the object was taken and rezzed again, when both read one rez time
// (Aditi, SLua Tideland, 2026-12-12).
it('keeps each prim\'s own rez time across a link', async () => {
  const world = new World({ startUnixTime: START })
  world.addRegion('rez region', { x: 0, y: 0 })
  const { linkset: root } = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'root' }] })
  world.clock.advance(8000)
  const { linkset: child } = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'child' }] })
  const [made, linked] = [root.prims[0]!, child.prims[0]!]
  const { scripts } = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'reader', scripts: [{ name: 'reader', source: { source: `${READ}
    list read; default { touch_start(integer n) { read = [times("${made.key}"), times("${linked.key}")]; } }` } }] }] })
  root.absorb(child)
  scripts['reader']!.start()
  scripts['reader']!.fire('touch_start', { num_detected: 1 })
  expect(scripts['reader']!.global('read')).toEqual([`${stamp(START)} ${stamp(START)}`, `${stamp(START + 8)} ${stamp(START + 8)}`])
})
