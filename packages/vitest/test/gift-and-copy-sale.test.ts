import { describe, expect, it } from 'vitest'
import { loadLinkset, seedRlvInventory, World } from '../src/index.js'
import type { Linkset, WorldAvatar } from '../src/index.js'

// A gift or a copy sale, through the public avatar route only: the owner takes the object (or a
// copy of it) into inventory, the saved object goes into the new owner's inventory, and the new
// owner rezzes it.
//
// https://wiki.secondlife.com/wiki/On_rez
// https://wiki.secondlife.com/wiki/Changed (CHANGED_OWNER)
// https://wiki.secondlife.com/wiki/LlRequestPermissions
//
// The behaviour checked here was measured on Aditi and is pinned, with its in-world notes, in
// permission-requests-and-copies.test.ts:
// In-world (Aditi, SLua Tideland, 2026-11-13): an object taken and rezzed by its owner kept the
//   permissions its scripts held; on_rez was the last event its scripts logged.
// In-world (Aditi, two avatars, 2026-11-14): an object given to a second avatar and rezzed by
//   them read no permissions and NULL_KEY in on_rez, then got changed(CHANGED_OWNER).
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BUYER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NULL_KEY = '00000000-0000-0000-0000-000000000000'
const ANIMATION = 16
const CHANGED_OWNER = 128
const PERM_COPY = 0x8000

const lsl = `
  list log;
  string where() { return (string)llGetPermissions() + " " + (string)llGetPermissionsKey() + " " + (string)llGetOwner(); }
  default {
    state_entry() { llRequestPermissions(llGetOwner(), ${ANIMATION}); }
    on_rez(integer p) { log += "rez " + where(); }
    changed(integer c) { log += "changed " + (string)c + " " + where(); }
  }`

async function furniture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const owner = world.addAvatar({ region: 'home', key: OWNER, username: 'owner' })
  const buyer = world.addAvatar({ region: 'home', key: BUYER, username: 'buyer' })
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER,
    prims: [{ scripts: [{ name: 'probe', source: { source: lsl } }] }] })
  scripts.probe!.start()
  scripts.probe!.grantPermissions()
  return { world, owner, buyer, linkset }
}
type Furniture = Awaited<ReturnType<typeof furniture>>

/** Put the saved object into the avatar's inventory and rez it from there. */
function rezFromInventory(f: Furniture, avatar: WorldAvatar, saved: Linkset) {
  seedRlvInventory(avatar, { sharedRootId: null, entries: [
    { id: 'furniture', kind: 'item', parentId: null, name: 'furniture', object: saved, assetType: 'object' },
  ] })
  const rez = f.world.attemptAvatarRez(avatar, 'furniture', { x: 10, y: 10, z: 20 })
  expect(rez.status).toBe('rezzed')
  rez.object!.advanceTime(100)
  return rez.object!
}

const log = (object: Linkset) => object.allScripts()[0]!.global('log') as string[]

describe('taking an object and rezzing it as another owner', () => {
  it('gives the object away: on_rez, then changed(CHANGED_OWNER), with no permissions', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!)
    expect(take.status).toBe('taken')
    expect(f.linkset.dead).toBe(true)
    const gift = rezFromInventory(f, f.buyer, take.object!)
    expect(gift.owner).toBe(BUYER)
    expect(log(gift)).toEqual([`rez 0 ${NULL_KEY} ${BUYER}`, `changed ${CHANGED_OWNER} 0 ${NULL_KEY} ${BUYER}`])
  })

  it('sells a copy: the buyer gets a copy of their own, the original stays as it was', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!, { copy: true })
    expect(take.status).toBe('taken')
    const sold = rezFromInventory(f, f.buyer, take.object!)
    expect(sold.owner).toBe(BUYER)
    expect(sold.prims[0]!.key).not.toBe(f.linkset.prims[0]!.key)
    expect(log(sold)).toEqual([`rez 0 ${NULL_KEY} ${BUYER}`, `changed ${CHANGED_OWNER} 0 ${NULL_KEY} ${BUYER}`])
    f.linkset.advanceTime(100)
    expect(f.linkset.dead).toBe(false)
    expect(f.linkset.owner).toBe(OWNER)
    expect(log(f.linkset)).toEqual([])
  })

  it('rezzed again by the same owner, keeps its permissions and gets no CHANGED_OWNER', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!)
    const again = rezFromInventory(f, f.owner, take.object!)
    expect(again.owner).toBe(OWNER)
    expect(log(again)).toEqual([`rez ${ANIMATION} ${OWNER} ${OWNER}`])
  })
})

describe('rezzing a no-copy object from inventory', () => {
  // https://wiki.secondlife.com/wiki/Permission: a no-copy object leaves inventory when rezzed,
  // so the avatar route refuses it rather than rezzing it more than once.
  it('refuses an item seeded without content when the saved root prim has no PERM_COPY', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!)
    const root = take.object!.prims[0]!
    root.permMask = { ...root.permMask, owner: root.permMask.owner & ~PERM_COPY }
    seedRlvInventory(f.buyer, { sharedRootId: null, entries: [
      { id: 'item', kind: 'item', parentId: null, name: 'furniture', object: take.object!, assetType: 'object' },
    ] })
    const rez = f.world.attemptAvatarRez(f.buyer, 'item', { x: 10, y: 10, z: 20 })
    expect(rez).toMatchObject({ status: 'unsupported', reason: 'no-copy-item' })
    expect(rez.object).toBeUndefined()
  })

  it('still rezzes a copyable item seeded without content more than once', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!, { copy: true })
    const a = rezFromInventory(f, f.buyer, take.object!)
    const b = f.world.attemptAvatarRez(f.buyer, 'furniture', { x: 12, y: 10, z: 20 })
    expect(b.status).toBe('rezzed')
    expect(b.object!.prims[0]!.key).not.toBe(a.prims[0]!.key)
  })
})
