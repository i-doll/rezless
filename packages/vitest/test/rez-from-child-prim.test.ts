import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType, type Linkset, type Script } from '../src/index.js'
import * as C from '@rezless/vm'

// https://wiki.secondlife.com/wiki/llGetObjectDetails
// https://wiki.secondlife.com/wiki/llDerezObject
// https://wiki.secondlife.com/wiki/llRezObjectWithParams
// In-world probes: Aditi, SLua Tideland, 2026-12-14, two runs, the rezzing scripts first in LSL
// Mono and then in SLua, with the same results. A two-prim rezzer held the payload and a script
// in each prim.

const OWNER = '11111111-1111-1111-1111-111111111111'
const REZZER = `key rezzed; key rezzer; integer derezzed = -1;
  default {
    link_message(integer sender, integer flags, string str, key id) {
      if (str == "rez") rezzed = llRezObjectWithParams("payload", [REZ_FLAGS, flags]);
      else if (str == "read") rezzer = llList2Key(llGetObjectDetails(id, [OBJECT_REZZER_KEY]), 0);
      else derezzed = llDerezObject(id, DEREZ_DIE);
    }
  }`
const PAYLOAD = `list seen;
  default { collision_start(integer n) { seen += [llDetectedKey(0)]; } }`

async function fixture() {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const payload = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'payload', source: { source: PAYLOAD } }] }] })).linkset
  const item = () => Object.assign(makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT }), { object: payload })
  const loaded = await loadLinkset({ owner: OWNER, world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [
    { name: 'root', inventory: [item()], scripts: [{ name: 'root', source: { source: REZZER } }] },
    { name: 'child', position: { x: 1.5, y: 0, z: 0 }, inventory: [item()], scripts: [{ name: 'child', source: { source: REZZER } }] },
  ] })
  const root = loaded.scripts['root']!, child = loaded.scripts['child']!
  root.start(); child.start()
  const send = (script: Script, str: string, num = 0, id = '') => script.fire('link_message', { sender_num: 1, num, str, id })
  const rez = (script: Script, flags = 0) => {
    send(script, 'rez', flags)
    const key = script.global('rezzed') as string
    return world.linksets.find(l => l.prims[0]!.key === key)!
  }
  const rezzerOf = (script: Script, target: Linkset) => {
    send(script, 'read', 0, target.prims[0]!.key)
    return script.global('rezzer')
  }
  const derez = (script: Script, target: Linkset) => {
    send(script, 'derez', 0, target.prims[0]!.key)
    return script.global('derezzed')
  }
  const [rootPrim, childPrim] = loaded.linkset.prims as [typeof loaded.linkset.prims[0], typeof loaded.linkset.prims[0]]
  return { world, rezzer: loaded.linkset, rootPrim, childPrim, root, child, rez, rezzerOf, derez }
}

const seen = (l: Linkset) => l.allScripts()[0]!.global('seen')
function hit(l: Linkset, key: string) {
  l.allScripts()[0]!.fire('collision_start', { num_detected: 1, detected: [{ key, name: 'other', owner: OWNER, type: C.ACTIVE | C.SCRIPTED }] })
}
const FAMILY = C.REZ_FLAG_NO_COLLIDE_FAMILY | C.REZ_FLAG_PHYSICAL

// In-world: an object rezzed by the child prim's script read the child prim's key as
// OBJECT_REZZER_KEY, from both prims' scripts; one rezzed by the root's script read the root's
// key. The main grid gave the child prim's key too (BlueSteel Sandbox 1, 2026-11-24, LSL Mono).
it('reports the rezzing prim as OBJECT_REZZER_KEY', async () => {
  const f = await fixture()
  const fromChild = f.rez(f.child), fromRoot = f.rez(f.root)
  expect([f.rezzerOf(f.child, fromChild), f.rezzerOf(f.root, fromChild)]).toEqual([f.childPrim.key, f.childPrim.key])
  expect(f.rezzerOf(f.root, fromRoot)).toBe(f.rootPrim.key)
})

// In-world: llDerezObject(id, DEREZ_DIE) returned 1 from the prim that rezzed the object. It
// returned 0 from the other prim of the same linkset, either way round, and the object stayed.
it('lets only the rezzing prim derez an object', async () => {
  const f = await fixture()
  const [childsOwn, childsOther] = [f.rez(f.child), f.rez(f.child)]
  const [rootsOwn, rootsOther] = [f.rez(f.root), f.rez(f.root)]
  expect([f.derez(f.child, childsOwn), f.derez(f.root, childsOther)]).toEqual([1, 0])
  expect([f.derez(f.child, rootsOther), f.derez(f.root, rootsOwn)]).toEqual([0, 1])
  expect([childsOwn, childsOther, rootsOwn, rootsOther].map(l => l.dead)).toEqual([true, false, true, false])
})

// In-world: a physical no-collide-family object rezzed by the child prim fell on a non-physical
// one rezzed by the root, came to rest on it, and neither raised a collision event, the same as
// two objects rezzed by the root. Without the flag both raised collision_start.
it('treats objects rezzed by different prims of one linkset as family', async () => {
  const f = await fixture()
  const resting = f.rez(f.root, C.REZ_FLAG_NO_COLLIDE_FAMILY), falling = f.rez(f.child, FAMILY)
  hit(falling, resting.prims[0]!.key)
  hit(resting, falling.prims[0]!.key)
  expect([seen(falling), seen(resting)]).toEqual([[], []])
  const plain = f.rez(f.root), dropped = f.rez(f.child, C.REZ_FLAG_PHYSICAL)
  hit(dropped, plain.prims[0]!.key)
  hit(plain, dropped.prims[0]!.key)
  expect([seen(dropped), seen(plain)]).toEqual([[plain.prims[0]!.key], [dropped.prims[0]!.key]])
})

// In-world: no-collide-family objects rezzed by the child prim came to rest on the root prim and on
// the child prim without a collision event in either; one rezzed by the root came to rest on the
// child prim the same way. An unflagged object rezzed by the child prim raised collision_start on
// landing on the root prim.
it('treats the whole rezzing linkset as family', async () => {
  const f = await fixture()
  const fromChild = f.rez(f.child, FAMILY), fromRoot = f.rez(f.root, FAMILY), plain = f.rez(f.child, C.REZ_FLAG_PHYSICAL)
  hit(fromChild, f.rootPrim.key)
  hit(fromChild, f.childPrim.key)
  hit(fromRoot, f.childPrim.key)
  hit(plain, f.rootPrim.key)
  expect([seen(fromChild), seen(fromRoot), seen(plain)]).toEqual([[], [], [f.rootPrim.key]])
})

// In-world: no-collide-family objects were rezzed non-physical, one by the root and three by the
// child prim, and the child prim was unlinked before they were made physical. The child prim's
// object came to rest on the root's, and the others on the old root and on the unlinked prim, all
// without a collision event; unflagged objects rezzed the same way raised collision_start. After
// the unlink, llDerezObject returned 1 from the unlinked prim for its object and 0 from the old
// root, and 1 from the old root for the root's object and 0 from the unlinked prim (two runs,
// LSL Mono and SLua). OBJECT_REZZER_KEY read the unlinked prim's key after the unlink in one SLua
// run only; the wiki's llGetObjectDetails caveats cover delinked prims on servers before
// 17.11.11.510664 only and don't say what an object's rezzer key reads after its rezzing prim is
// unlinked.
it('keeps family and the rezzing prim after the rezzing prim is unlinked', async () => {
  const f = await fixture()
  const fromRoot = f.rez(f.root, C.REZ_FLAG_NO_COLLIDE_FAMILY)
  const [sibling, onRoot, onChild, kept] = [f.rez(f.child, FAMILY), f.rez(f.child, FAMILY), f.rez(f.child, FAMILY), f.rez(f.child)]
  const rootsKept = f.rez(f.root)
  const plainRest = f.rez(f.root), plainDrop = f.rez(f.child, C.REZ_FLAG_PHYSICAL)
  f.rezzer.breakOff(f.childPrim)
  expect(f.childPrim.linkset).not.toBe(f.rezzer)
  hit(sibling, fromRoot.prims[0]!.key)
  hit(onRoot, f.rootPrim.key)
  hit(onChild, f.childPrim.key)
  hit(plainDrop, plainRest.prims[0]!.key)
  expect([seen(sibling), seen(onRoot), seen(onChild), seen(plainDrop)]).toEqual([[], [], [], [plainRest.prims[0]!.key]])
  expect(f.rezzerOf(f.root, kept)).toBe(f.childPrim.key)
  expect([f.derez(f.root, kept), f.derez(f.child, kept)]).toEqual([0, 1])
  expect([f.derez(f.child, rootsKept), f.derez(f.root, rootsKept)]).toEqual([0, 1])
})
