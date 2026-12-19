import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType, seedRlvInventory, type Linkset, type Script } from '../src/index.js'
import * as C from '@rezless/vm'

// https://wiki.secondlife.com/wiki/llRezObjectWithParams
// https://wiki.secondlife.com/wiki/STATUS_DIE_ON_NO_REZZER
// In-world probes of the collision flags: Aditi, SLua Tideland, server Luau 2026-11-10.42914476267, Mono, 2026-11-23.
// A rezzer object rezzed probe children with the flags below and polled
// llGetObjectDetails(child, [OBJECT_POS]) every 0.1 s to see when each child was deleted.

const OWNER = '11111111-1111-1111-1111-111111111111'
const STRANGER = '33333333-3333-3333-3333-333333333333'
const CHILD = `list seen; integer die = -1;
  default {
    state_entry() { die = llGetStatus(STATUS_DIE_ON_NO_REZZER); }
    on_rez(integer p) { die = llGetStatus(STATUS_DIE_ON_NO_REZZER); }
    link_message(integer s, integer n, string m, key id) {
      if (n == 1) llSetStatus(STATUS_DIE_ON_NO_REZZER, (integer)m);
      if (n == 2) llResetScript();
      die = llGetStatus(STATUS_DIE_ON_NO_REZZER);
    }
    collision_start(integer n) { seen += ["start", llDetectedKey(0)]; }
    collision(integer n) { seen += ["collision", llDetectedKey(0)]; }
    collision_end(integer n) { seen += ["end", llDetectedKey(0)]; }
    land_collision_start(vector v) { seen += ["land", v]; }
  }`

const DIES = 'default { state_entry() { REZ } link_message(integer s, integer n, string m, key id) { llDie(); } }'
const die = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.rezzer.scripts['rezzer']!.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })

async function fixture(rezzes: number[], rezzerSource = DIES, wear = false, noCopy = false) {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  world.addRegion('north region', { x: 0, y: 256 })
  const avatar = world.addAvatar({ key: OWNER, username: 'owner', region: 'rez region', position: { x: 100, y: 100, z: 30 } })
  const payload = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'child', source: { source: CHILD } }] }] })).linkset
  const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
  Object.assign(item, { object: payload })
  if (noCopy) item.permMask.owner &= ~C.PERM_COPY
  const calls = rezzes.map(flags => `llRezObjectWithParams("payload", [REZ_FLAGS, ${flags}]);`).join(' ')
  const rezzer = await loadLinkset({ owner: OWNER, world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source: rezzerSource.replace('REZ', calls) } }],
  }] })
  if (wear) rezzer.linkset.attachToAvatar(OWNER, C.ATTACH_CHEST)
  rezzer.scripts['rezzer']!.start()
  const children = world.linksets.filter(l => l !== rezzer.linkset)
  return { world, avatar, rezzer, children, scripts: children.map(c => c.allScripts()[0]!) }
}

function objectEntry(key: string, owner = OWNER) {
  return { key, name: 'other', owner, type: C.ACTIVE | C.SCRIPTED }
}
function hit(script: Script, ...entries: ReturnType<typeof objectEntry>[]) {
  script.fire('collision_start', { num_detected: entries.length, detected: entries })
}
const alive = (world: World, script: Script) => world.linksets.includes(script.linkset)

it('defines the die-on-no-rezzer constants from the LSL definitions', () => {
  expect(C.REZ_FLAG_DIE_ON_NO_REZZER).toBe(0x100)
  expect(C.STATUS_DIE_ON_NO_REZZER).toBe(0x1000)
})

// In-world (main grid): BlueSteel Sandbox 1, Second Life RC BlueSteel, server 2026-11-24.45447161591,
// LSL Mono, 2026-12-14, each case twice. A rezzer rezzed probe children with llRezObjectWithParams
// and each child reported llGetStatus(STATUS_DIE_ON_NO_REZZER) and OBJECT_REZZER_KEY to its owner.
// The names compiled; the region refused to compile SLua.
const set = (s: Script, on: number) => s.fire('link_message', { sender_num: 1, num: 1, str: String(on), id: '' })
const reset = (s: Script) => s.fire('link_message', { sender_num: 1, num: 2, str: '', id: '' })

// In-world: a child rezzed with REZ_FLAG_DIE_ON_NO_REZZER read 1 in on_rez and an unflagged one 0.
// llSetStatus(STATUS_DIE_ON_NO_REZZER, TRUE) then read 1 and FALSE read 0, in a child and in a
// prim rezzed by its owner, which stayed in-world while its owner was there.
it('reads the die-on-no-rezzer status a child was rezzed with, and llSetStatus sets and clears it', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, 0])
  expect(f.scripts.map(s => s.global('die'))).toEqual([1, 0])
  set(f.scripts[1]!, 1)
  set(f.scripts[0]!, 0)
  expect(f.scripts.map(s => s.global('die'))).toEqual([0, 1])
  const saved = (await loadLinkset({ owner: OWNER, prims: [{ name: 'prim', scripts: [{ name: 's', source: { source: `
    integer before; integer after; integer cleared;
    default { on_rez(integer p) { before = llGetStatus(STATUS_DIE_ON_NO_REZZER);
      llSetStatus(STATUS_DIE_ON_NO_REZZER, TRUE); after = llGetStatus(STATUS_DIE_ON_NO_REZZER);
      llSetStatus(STATUS_DIE_ON_NO_REZZER, FALSE); cleared = llGetStatus(STATUS_DIE_ON_NO_REZZER);
      llSetStatus(STATUS_DIE_ON_NO_REZZER, TRUE); } }` } }] }] })).linkset
  seedRlvInventory(f.avatar, { sharedRootId: null, entries: [{ id: 'prim', kind: 'item', parentId: null, name: 'prim', object: saved.copy(), assetType: 'object' }] })
  const prim = f.world.attemptAvatarRez(f.avatar, 'prim', { x: 101, y: 100, z: 30 }).object!
  prim.advanceTime(60000)
  const s = prim.allScripts()[0]!
  expect([s.global('before'), s.global('after'), s.global('cleared')]).toEqual([0, 1, 0])
  expect(prim.dead).toBe(false)
})

// In-world: llGetStatus(0x1000 | g) read the die-on-no-rezzer bit for every other single bit g:
// 1 with only 0x1000 set and 0 with only g set. llSetStatus(0x1001, TRUE) set both bits.
it('reads the die-on-no-rezzer bit ahead of every other flag in a mask', async () => {
  const s = (await loadLinkset({ prims: [{ name: 'prim', scripts: [{ name: 's', source: { source: `
    list read;
    default { state_entry() {
      llSetStatus(0xFFF, FALSE); llSetStatus(0x1000, TRUE);
      read += [llGetStatus(0x1001), llGetStatus(0x1800), llGetStatus(-1)];
      llSetStatus(0x1000, FALSE); llSetStatus(0x801, TRUE);
      read += [llGetStatus(0x1001), llGetStatus(0x1800), llGetStatus(-1)];
      llSetStatus(0xFFF, FALSE); llSetStatus(0x1001, TRUE);
      read += [llGetStatus(0x1000), llGetStatus(1)]; } }` } }] }] })).scripts['s']!
  s.start()
  expect(s.global('read')).toEqual([1, 1, 1, 0, 0, 0, 1, 1])
})

// In-world: the rezzer rezzed five children: two with the flag, two without and one more with it.
// One unflagged child then set the status, one flagged child cleared it, and the last flagged
// child reset its script, after which it still read 1. When the rezzer called llDie, and when its
// owner took it, the children with the status were gone and the other two stayed.
it.each([
  ['dies', die],
  ['is taken', (f: Awaited<ReturnType<typeof fixture>>) => {
    expect(f.world.attemptAvatarTake(f.avatar, f.rezzer.linkset.prims[0]!).status).toBe('taken')
  }],
])('deletes the children with the die-on-no-rezzer status when their rezzer %s', async (_, leave) => {
  const flag = C.REZ_FLAG_DIE_ON_NO_REZZER
  const f = await fixture([flag, 0, 0, flag, flag])
  const [flagged, plain, setLater, clearedLater, wasReset] = f.scripts as [Script, Script, Script, Script, Script]
  set(setLater, 1)
  set(clearedLater, 0)
  reset(wasReset)
  expect(wasReset.global('die')).toBe(1)
  leave(f)
  expect(f.rezzer.linkset.dead).toBe(true)
  expect([flagged, plain, setLater, clearedLater, wasReset].map(s => alive(f.world, s))).toEqual([false, true, false, true, false])
})

// In-world: a child rezzed with REZ_FLAG_TEMP | REZ_FLAG_DIE_ON_NO_REZZER read PRIM_TEMP_ON_REZ 1 and
// the status 1, and was gone when its rezzer called llDie; one rezzed with only REZ_FLAG_TEMP stayed.
it('deletes a temporary die-on-no-rezzer child with its rezzer, before its temporary time runs out', async () => {
  const f = await fixture([C.REZ_FLAG_TEMP | C.REZ_FLAG_DIE_ON_NO_REZZER, C.REZ_FLAG_TEMP])
  expect(f.children.map(c => c.prims[0]!.params.tempOnRez)).toEqual([true, true])
  expect(f.scripts.map(s => s.global('die'))).toEqual([1, 0])
  die(f)
  expect(f.scripts.map(s => alive(f.world, s))).toEqual([false, true])
})

// In-world: a rezzer worn on the chest rezzed a flagged and an unflagged child, and its OBJECT_REZZER_KEY
// was the worn object. When the rezzer detached itself, the flagged child was gone and the other stayed.
it('deletes a die-on-no-rezzer child when its worn rezzer is detached', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, 0], undefined, true)
  expect(f.children.map(c => c.rez?.rezzerKey)).toEqual([f.rezzer.linkset.prims[0]!.key, f.rezzer.linkset.prims[0]!.key])
  f.rezzer.linkset.detachFromAvatar()
  expect(f.scripts.map(s => alive(f.world, s))).toEqual([false, true])
})

// In-world: a flagged child taken into its owner's inventory and rezzed again read 0 in on_rez,
// with its owner as OBJECT_REZZER_KEY.
it('clears the die-on-no-rezzer status when the object is taken and rezzed again', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER])
  const taken = f.world.attemptAvatarTake(f.avatar, f.children[0]!.prims[0]!)
  seedRlvInventory(f.avatar, { sharedRootId: null, entries: [{ id: 'item', kind: 'item', parentId: null, name: 'payload', object: taken.object!, assetType: 'object' }] })
  const again = f.world.attemptAvatarRez(f.avatar, 'item', { x: 101, y: 100, z: 30 }).object!
  again.advanceTime(100)
  expect(again.allScripts()[0]!.global('die')).toBe(0)
  die(f)
  expect(again.dead).toBe(false)
})

// In-world: a flagged child attached from the ground read 0 once worn, still read 0 after
// llSetStatus(STATUS_DIE_ON_NO_REZZER, TRUE), and stayed worn when its rezzer called llDie; its
// flagged sibling on the ground was gone.
it('clears and ignores the die-on-no-rezzer status in a worn object', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, C.REZ_FLAG_DIE_ON_NO_REZZER])
  const [worn, ground] = f.scripts as [Script, Script]
  worn.linkset.attachToAvatar(OWNER, C.ATTACH_LHAND)
  set(worn, 1)
  expect(worn.global('die')).toBe(0)
  die(f)
  expect([alive(f.world, worn), alive(f.world, ground)]).toEqual([true, false])
})

// In-world (Aditi, SLua Tideland, server 2026-12-10.48634407012, 2026-12-19, two runs each with an
// LSL and an SLua rezzer): an object holding a no-copy notecard from another avatar was taken into a
// no-copy item and put in a rezzer, which rezzed it with REZ_FLAG_DIE_ON_NO_REZZER, leaving no
// object in its contents. The child read the status 1. When the rezzer called llDie the child left
// the region and came back as an item in its owner's Lost And Found folder, with the message that
// the object had been returned there.
it('returns a no-copy die-on-no-rezzer child to its owner when its rezzer dies', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER], DIES, false, true)
  const child = f.children[0]!
  die(f)
  expect(alive(f.world, f.scripts[0]!)).toBe(false)
  expect(f.world.removedLinksets).not.toContain(child)
  expect(f.world.returnedLinksets.map(l => [l.owner, l.prims[0]!.name, l.dead])).toEqual([[OWNER, 'payload', false]])
})

// In-world: a flagged child duplicated by its owner left a copy that read 0 in state_entry, with its
// owner as OBJECT_REZZER_KEY. When the rezzer called llDie the original was gone and the copy stayed.
it('clears the die-on-no-rezzer status in a duplicate', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER])
  const copy = f.children[0]!.duplicate({ x: 0, y: 0, z: 0.5 })
  copy.advanceTime(100)
  expect(copy.allScripts()[0]!.global('die')).toBe(0)
  die(f)
  expect([f.children[0]!.dead, copy.dead]).toEqual([true, false])
})

// In-world (Aditi, SLua Tideland, server 2026-12-10.48634407012, 2026-12-19, two runs each with an
// LSL and an SLua rezzer): a rezzer worn on the chest rezzed a flagged and an unflagged child, and
// its wearer logged out. An object of another avatar polling llGetObjectDetails saw the flagged
// child go and the other stay. The rezzer was still worn at the next login.
it('deletes die-on-no-rezzer children when the wearer of their rezzer logs off', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, 0], undefined, true)
  f.rezzer.linkset.detachFromAvatar(true)
  expect(f.scripts.map(s => alive(f.world, s))).toEqual([false, true])
})

// In-world (Aditi, SLua Tideland, server 2026-12-10.48634407012, 2026-12-19, two runs each with an
// LSL and an SLua rezzer): a rezzer worn on the chest rezzed a flagged and an unflagged child, and
// its wearer teleported to SLua Tombolo and back. An object in SLua Tideland polling
// llGetObjectDetails saw the flagged child go while the wearer was away; the other stayed.
it('deletes die-on-no-rezzer children when the wearer of their rezzer teleports to another region', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, 0], undefined, true)
  expect(f.world.teleportAvatar(f.avatar, { x: 100, y: 266, z: 30 })).toBe(true)
  expect(f.rezzer.linkset.region).toBe('north region')
  expect(f.scripts.map(s => alive(f.world, s))).toEqual([false, true])
})

// The wearer's region is the one a worn rezzer leaves when it is detached or its wearer logs off.
it.each([['the worn rezzer is detached', false], ['the wearer logs off', true]])('deletes die-on-no-rezzer children in the region the wearer moved to when %s', async (_, loggingOff) => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER], 'default { link_message(integer s, integer n, string m, key id) { REZ } }', true)
  f.world.relocateAvatar(f.avatar, 'north region', { x: 100, y: 100, z: 30 })
  f.rezzer.scripts['rezzer']!.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
  const child = f.world.linksets.find(l => l !== f.rezzer.linkset)!
  expect(child.region).toBe('north region')
  if (loggingOff) f.world.logOffAvatar(f.avatar)
  else f.rezzer.linkset.detachFromAvatar()
  expect(child.dead).toBe(true)
})

it('deletes the die-on-no-rezzer children of every worn rezzer when their wearer teleports', async () => {
  const onCommand = 'default { link_message(integer s, integer n, string m, key id) { REZ } }'
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER], onCommand, true)
  const rez = (l: Linkset) => l.allScripts()[0]!.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
  const first = f.rezzer.linkset
  rez(first)
  const early = f.world.linksets.at(-1)!
  const second = (await loadLinkset({ owner: OWNER, world: f.world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'second', inventory: [first.prims[0]!.inventory.find(i => i.name === 'payload')!],
    scripts: [{ name: 'rezzer', source: { source: onCommand.replace('REZ', `llRezObjectWithParams("payload", [REZ_FLAGS, ${C.REZ_FLAG_DIE_ON_NO_REZZER}]);`) } }],
  }] })).linkset
  second.attachToAvatar(OWNER, C.ATTACH_LHAND)
  early.moveToRegion('north region', { x: 100, y: 2, z: 30 })
  for (const worn of [first, second]) {
    worn.detachFromAvatar()
    worn.attachToAvatar(OWNER, C.ATTACH_CHEST)
  }
  rez(second)
  const late = f.world.linksets.at(-1)!
  early.moveToRegion('rez region', { x: 100, y: 254, z: 30 })
  expect(f.world.linksets.indexOf(early)).toBeLessThan(f.world.linksets.indexOf(first))
  expect(f.world.teleportAvatar(f.avatar, { x: 100, y: 266, z: 30 })).toBe(true)
  expect([early.dead, late.dead]).toEqual([true, true])
})

// The rezzer goes with its wearer, so a seat it rezzed that carries the wearer into another region stays.
it('keeps a die-on-no-rezzer seat that carries the wearer of its rezzer into another region', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, C.REZ_FLAG_DIE_ON_NO_REZZER], undefined, true)
  const [seat, left] = f.children as [Linkset, Linkset]
  f.world.sitAvatar(f.avatar, seat.prims[0]!)
  seat.moveToRegion('north region', { x: 100, y: 2, z: 30 })
  expect([seat.dead, left.dead]).toEqual([false, true])
  expect([f.avatar.region, f.rezzer.linkset.region]).toEqual(['north region', 'north region'])
})

// In-world (Aditi, SLua Tideland and SLua Tombolo to its north, server 2026-12-10.48634407012,
// 2026-12-19, two runs each with an LSL and an SLua rezzer and child): a rezzer rezzed two flagged
// children and an unflagged one, then moved itself into SLua Tombolo with llSetRegionPos. An object
// in SLua Tideland polling llGetObjectDetails saw both flagged children go as the rezzer left; the
// unflagged one stayed. The rezzer came back with llSetRegionPos.
it('deletes die-on-no-rezzer children left behind when their rezzer crosses into another region', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER, 0, C.REZ_FLAG_DIE_ON_NO_REZZER],
    'default { state_entry() { REZ } link_message(integer s, integer n, string m, key id) { llSetRegionPos(<100, 258, 30>); } }')
  f.rezzer.scripts['rezzer']!.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
  f.rezzer.linkset.advanceTime(1000)
  expect(f.rezzer.linkset.region).toBe('north region')
  expect(f.scripts.map(s => alive(f.world, s))).toEqual([false, true, false])
})

// In-world (same regions and runs): a flagged child moved itself into SLua Tombolo with
// llSetRegionPos and back. It still read the status 1 there and back home, with the same
// OBJECT_REZZER_KEY, and was gone when its rezzer then called llDie.
it('keeps a die-on-no-rezzer child that crosses into another region and back', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER])
  const child = f.children[0]!
  child.moveToRegion('north region', { x: 100, y: 2, z: 30 })
  expect(alive(f.world, f.scripts[0]!)).toBe(true)
  child.moveToRegion('rez region', { x: 100, y: 254, z: 30 })
  expect(child.prims[0]!.statusFlags & C.STATUS_DIE_ON_NO_REZZER).toBe(C.STATUS_DIE_ON_NO_REZZER)
  die(f)
  expect(alive(f.world, f.scripts[0]!)).toBe(false)
})

// In-world (same regions and runs): a flagged child moved itself into SLua Tombolo, and its rezzer
// called llDie in SLua Tideland while the child was away. The child came back, still read the status
// 1 with the dead rezzer's OBJECT_REZZER_KEY, and stayed.
it('keeps a die-on-no-rezzer child that is in another region when its rezzer dies', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_NO_REZZER])
  const child = f.children[0]!
  child.moveToRegion('north region', { x: 100, y: 2, z: 30 })
  die(f)
  expect(alive(f.world, f.scripts[0]!)).toBe(true)
  child.moveToRegion('rez region', { x: 100, y: 254, z: 30 })
  expect(child.prims[0]!.statusFlags & C.STATUS_DIE_ON_NO_REZZER).toBe(C.STATUS_DIE_ON_NO_REZZER)
  expect(alive(f.world, f.scripts[0]!)).toBe(true)
})

// In-world: a script in the child prim of a two-prim object rezzed a flagged child, whose
// OBJECT_REZZER_KEY was that prim's key. With the prim unlinked, the old root's llDie left the child;
// the unlinked prim's llDie deleted it.
it('follows the prim that rezzed a die-on-no-rezzer child when it is unlinked', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const payload = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'child', source: { source: CHILD } }] }] })).linkset
  const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
  Object.assign(item, { object: payload })
  const loaded = await loadLinkset({ owner: OWNER, world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [
    { name: 'root' },
    { name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source:
      `default { state_entry() { llRezObjectWithParams("payload", [REZ_FLAGS, ${C.REZ_FLAG_DIE_ON_NO_REZZER}]); } }` } }] },
  ] })
  const object = loaded.linkset
  const rezzing = object.prims[1]!
  loaded.scripts['rezzer']!.start()
  const child = world.linksets.find(l => l !== object)!
  object.breakOff(rezzing)
  object.remove()
  expect(child.dead).toBe(false)
  rezzing.linkset!.remove()
  expect(child.dead).toBe(true)
})

// A rez held back by a lagging region and let through after its rezzer has gone leaves no
// die-on-no-rezzer object behind.
it('deletes a held die-on-no-rezzer child at once when its rezzer has gone', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const payload = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'child', source: { source: CHILD } }] }] })).linkset
  const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
  Object.assign(item, { object: payload })
  const rezzer = await loadLinkset({ owner: OWNER, world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source:
      `default { state_entry() { llRezObjectWithParams("payload", [REZ_FLAGS, ${C.REZ_FLAG_DIE_ON_NO_REZZER}]); llRezObjectWithParams("payload", []); } }` } }] }] })
  const hold = rezzer.linkset.holdRezzes()
  rezzer.scripts['rezzer']!.start()
  rezzer.linkset.remove()
  hold.release()
  const left = world.linksets.filter(l => l !== rezzer.linkset)
  expect(left.map(l => l.prims[0]!.statusFlags & C.STATUS_DIE_ON_NO_REZZER)).toEqual([0])
})

// In-world (Aditi, SLua Tideland, server Luau 2026-11-10.42914476267, 2026-11-23): that server
// predates the flag. Its compiler rejected the names, a child rezzed with 0x101 or 0x100 read
// llGetStatus(0x1000) = 0 and outlived its rezzer's llDie, and llSetStatus(0x1000, TRUE) still read 0.
it.fails('keeps a die-on-no-rezzer child after its rezzer dies, as the Aditi server without the flag did', async () => {
  const f = await fixture([0x100])
  const child = f.scripts[0]!
  expect(alive(f.world, child)).toBe(true)
  die(f)
  expect(alive(f.world, child)).toBe(true)
})

// In-world: a physical child rezzed with REZ_FLAG_DIE_ON_COLLIDE was deleted on its first collision:
// with the build platform (0.29 s after the rez), with its owner's avatar (0.42 s) and with the
// ground (0.69 s). A non-physical flagged child was deleted when an unflagged physical one fell on it.
// None of them ran collision_start or land_collision_start first: a child whose collision_start
// gave its owner a copy of its script gave nothing with the flag, and gave one without it.
it.each([
  ['an object', (s: Script) => hit(s, objectEntry('44444444-4444-4444-4444-444444444444', STRANGER))],
  ['its owner', (s: Script) => hit(s, { key: OWNER, name: 'owner', owner: OWNER, type: C.AGENT })],
  ['the ground', (s: Script) => s.fire('land_collision_start', { pos: { x: 100, y: 100, z: 22 } })],
])('deletes a die-on-collide object at its first collision with %s, before its handler runs', async (_, collide) => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_COLLIDE])
  collide(f.scripts[0]!)
  expect(alive(f.world, f.scripts[0]!)).toBe(false)
  expect(f.scripts[0]!.global('seen')).toEqual([])
})

// In-world: an unflagged physical child ran collision_start and collision_end with the platform.
it('runs collision handlers in an object rezzed without collision flags', async () => {
  const f = await fixture([C.REZ_FLAG_PHYSICAL])
  hit(f.scripts[0]!, objectEntry('44444444-4444-4444-4444-444444444444', STRANGER))
  expect(alive(f.world, f.scripts[0]!)).toBe(true)
  expect(f.scripts[0]!.global('seen')).toEqual(['start', '44444444-4444-4444-4444-444444444444'])
})

// In-world: a child rezzed with REZ_FLAG_NO_COLLIDE_OWNER and dropped on its owner raised no
// collision with the avatar, then collided with the build platform. With
// REZ_FLAG_DIE_ON_COLLIDE as well it was deleted 1.38 s after the rez, on the platform,
// where a die-on-collide child without NO_COLLIDE_OWNER was deleted on the avatar after 0.42 s.
it('hides collisions with the owner from a no-collide-owner object', async () => {
  const f = await fixture([C.REZ_FLAG_NO_COLLIDE_OWNER, C.REZ_FLAG_NO_COLLIDE_OWNER | C.REZ_FLAG_DIE_ON_COLLIDE])
  const owner = { key: OWNER, name: 'owner', owner: OWNER, type: C.AGENT }
  const platform = objectEntry('44444444-4444-4444-4444-444444444444', STRANGER)
  for (const event of ['collision_start', 'collision', 'collision_end']) f.scripts[0]!.fire(event, { num_detected: 1, detected: [owner] })
  hit(f.scripts[1]!, owner)
  expect(f.scripts[0]!.global('seen')).toEqual([])
  expect(alive(f.world, f.scripts[1]!)).toBe(true)
  hit(f.scripts[0]!, owner, platform)
  expect(f.scripts[0]!.global('seen')).toEqual(['start', platform.key])
  hit(f.scripts[1]!, platform)
  expect(alive(f.world, f.scripts[1]!)).toBe(false)
})

// In-world: a physical child fell on a non-physical one from the same rezzer. With
// REZ_FLAG_NO_COLLIDE_FAMILY on both, on the falling one only or on the resting one only, it
// came to rest on the other and neither script raised a collision event; without the flag both did.
it.each([
  ['both', C.REZ_FLAG_NO_COLLIDE_FAMILY, C.REZ_FLAG_NO_COLLIDE_FAMILY],
  ['the falling one', 0, C.REZ_FLAG_NO_COLLIDE_FAMILY],
  ['the resting one', C.REZ_FLAG_NO_COLLIDE_FAMILY, 0],
])('hides collisions between objects of one rezzer when %s has the no-collide-family flag', async (_, a, b) => {
  const f = await fixture([a, b])
  const [one, two] = f.scripts as [Script, Script]
  hit(one, objectEntry(two.linkset.prims[0]!.key))
  hit(two, objectEntry(one.linkset.prims[0]!.key))
  expect([one.global('seen'), two.global('seen')]).toEqual([[], []])
})

it('keeps collisions between objects of one rezzer without the no-collide-family flag', async () => {
  const f = await fixture([0, 0])
  const [one, two] = f.scripts as [Script, Script]
  hit(one, objectEntry(two.linkset.prims[0]!.key))
  expect(one.global('seen')).toEqual(['start', two.linkset.prims[0]!.key])
})

// In-world: a no-collide-family child dropped on its rezzer raised no collision event; an
// unflagged one did. Dropped on the build platform, a flagged child still raised collision_start.
// A die-on-collide child with the family flag came to rest on a sibling and was not deleted.
it('treats the rezzer as family but not other objects', async () => {
  const f = await fixture([C.REZ_FLAG_NO_COLLIDE_FAMILY, C.REZ_FLAG_NO_COLLIDE_FAMILY | C.REZ_FLAG_DIE_ON_COLLIDE, 0])
  const [flagged, dying, sibling] = f.scripts as [Script, Script, Script]
  hit(flagged, objectEntry(f.rezzer.linkset.prims[0]!.key))
  expect(flagged.global('seen')).toEqual([])
  hit(dying, objectEntry(sibling.linkset.prims[0]!.key))
  expect(alive(f.world, dying)).toBe(true)
  const platform = objectEntry('44444444-4444-4444-4444-444444444444', STRANGER)
  hit(flagged, platform)
  expect(flagged.global('seen')).toEqual(['start', platform.key])
  hit(dying, platform)
  expect(alive(f.world, dying)).toBe(false)
})

it('matches owner and family keys in any letter case', async () => {
  const f = await fixture([C.REZ_FLAG_NO_COLLIDE_OWNER | C.REZ_FLAG_NO_COLLIDE_FAMILY, 0])
  const [flagged, sibling] = f.scripts as [Script, Script]
  hit(flagged, { key: OWNER.toUpperCase(), name: 'owner', owner: OWNER, type: C.AGENT })
  hit(flagged, objectEntry(sibling.linkset.prims[0]!.key.toUpperCase()))
  expect(flagged.global('seen')).toEqual([])
})

it('runs land collision handlers in an object rezzed without the die-on-collide flag', async () => {
  const f = await fixture([C.REZ_FLAG_PHYSICAL | C.REZ_FLAG_NO_COLLIDE_OWNER | C.REZ_FLAG_NO_COLLIDE_FAMILY])
  f.scripts[0]!.fire('land_collision_start', { pos: { x: 100, y: 100, z: 22 } })
  expect(f.scripts[0]!.global('seen')).toEqual(['land', { x: 100, y: 100, z: 22 }])
})

// In-world: a physical die-on-collide child that called llCollisionFilter("nothing by this name",
// NULL_KEY, TRUE) was still deleted on the build platform, 0.33 s after the rez.
it('deletes a die-on-collide object whatever its collision filter', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_COLLIDE])
  f.scripts[0]!.linkset.prims[0]!.collisionFilter = { name: 'nothing by this name', key: '00000000-0000-0000-0000-000000000000', accept: true }
  hit(f.scripts[0]!, objectEntry('44444444-4444-4444-4444-444444444444', STRANGER))
  expect(alive(f.world, f.scripts[0]!)).toBe(false)
})

// In-world: a non-physical die-on-collide child with llVolumeDetect(TRUE) let a physical sibling
// fall through it to the platform, ran collision_start for it and stayed.
it('keeps a die-on-collide object that detects volume', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_COLLIDE, 0])
  const [target, ball] = f.scripts as [Script, Script]
  target.linkset.prims[0]!.volumeDetect = true
  hit(target, objectEntry(ball.linkset.prims[0]!.key))
  expect(alive(f.world, target)).toBe(true)
  expect(target.global('seen')).toEqual(['start', ball.linkset.prims[0]!.key])
})

// In-world: physical children with llVolumeDetect(TRUE), with and without REZ_FLAG_DIE_ON_COLLIDE,
// fell through the ground with no land_collision_start and were gone together about 2.2 s after
// the rez; a die-on-collide child without volume detect was deleted on the ground after 0.6 s.
it('does not delete a die-on-collide object that detects volume at a land collision', async () => {
  const f = await fixture([C.REZ_FLAG_DIE_ON_COLLIDE | C.REZ_FLAG_PHYSICAL])
  f.scripts[0]!.linkset.prims[0]!.volumeDetect = true
  f.scripts[0]!.fire('land_collision_start', { pos: { x: 100, y: 100, z: 22 } })
  expect(alive(f.world, f.scripts[0]!)).toBe(true)
})

// In-world: the rezzer's collision_start ran when an unflagged child came to rest on it, and did
// not run for a no-collide-family child.
it('hides a no-collide-family child from its rezzer', async () => {
  const rezzer = `list seen; default { state_entry() { REZ }
    collision_start(integer n) { seen += [llDetectedKey(0)]; } }`
  const f = await fixture([C.REZ_FLAG_NO_COLLIDE_FAMILY, 0], rezzer)
  const script = f.rezzer.scripts['rezzer']!
  const [flagged, plain] = f.children.map(c => c.prims[0]!.key) as [string, string]
  hit(script, objectEntry(flagged))
  hit(script, objectEntry(plain))
  expect(script.global('seen')).toEqual([plain])
})

// In-world: a rezzer that was itself rezzed with REZ_FLAG_NO_COLLIDE_FAMILY rezzed an unflagged
// physical child above itself; the child came to rest on it and neither raised a collision event.
// Rezzed without the flag, both did.
it('hides an object from what it rezzes when it was rezzed with the no-collide-family flag', async () => {
  const f = await fixture([C.REZ_FLAG_NO_COLLIDE_FAMILY])
  const middle = f.children[0]!
  const grandchild = await loadLinkset({ owner: OWNER, world: f.world, region: 'rez region', prims: [{ name: 'grandchild', scripts: [{ name: 'g', source: { source: CHILD } }] }] })
  grandchild.linkset.rez = { ...middle.rez!, rezzer: middle.prims[0]!, rezzerKey: middle.prims[0]!.key, rezzerRootKey: middle.prims[0]!.key, flags: 0 }
  const g = grandchild.scripts['g']!
  hit(g, objectEntry(middle.prims[0]!.key))
  hit(f.scripts[0]!, objectEntry(grandchild.linkset.prims[0]!.key))
  expect([g.global('seen'), f.scripts[0]!.global('seen')]).toEqual([[], []])
})

it('finds family among objects rezzed outside a world', async () => {
  const payload = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'child', source: { source: CHILD } }] }] })).linkset
  const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
  Object.assign(item, { object: payload })
  const flags = C.REZ_FLAG_NO_COLLIDE_FAMILY | C.REZ_FLAG_DIE_ON_COLLIDE
  const rezzer = await loadLinkset({ owner: OWNER, prims: [{ name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source:
    `default { state_entry() { llRezObjectWithParams("payload", [REZ_FLAGS, ${flags}]); llRezObjectWithParams("payload", []); } }` } }] }] })
  rezzer.scripts['rezzer']!.start()
  const [one, two] = rezzer.linkset.peers.filter(l => l !== rezzer.linkset) as [Linkset, Linkset]
  hit(one.allScripts()[0]!, objectEntry(two.prims[0]!.key))
  hit(one.allScripts()[0]!, objectEntry(rezzer.linkset.prims[0]!.key))
  expect(one.dead).toBe(false)
  expect(one.allScripts()[0]!.global('seen')).toEqual([])
})
