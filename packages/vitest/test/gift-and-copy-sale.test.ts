import { describe, expect, it } from 'vitest'
import { InventoryType, loadLinkset, loadRlvPair, makeInventoryItem, respondRlvInventoryOffer, seedRlvInventory, World } from '../src/index.js'
import type { InventoryItem, Linkset, Script, WorldAvatar } from '../src/index.js'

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
const PERM_MODIFY = 0x4000
const PERM_TRANSFER = 0x2000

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

/** An LSL and an SLua reader of llGetObjectPermMask, each category with and without MASK_COMBINED. */
const reader = (name: string) => [
  { name: `${name}-lsl`, source: { source: `list read;
    default { link_message(integer s, integer n, string m, key id) {
      read = []; integer c;
      for (c = 0; c <= 4; ++c) read += [llGetObjectPermMask(c), llGetObjectPermMask(c | MASK_COMBINED)];
    } }` } },
  { name: `${name}-slua`, language: 'slua' as const, source: { source: `LLEvents:on("link_message", function()
      local o = {}
      for c = 0, 4 do
        table.insert(o, ll.GetObjectPermMask(c))
        table.insert(o, ll.GetObjectPermMask(bit32.bor(c, MASK_COMBINED)))
      end
      ll.OwnerSay(table.concat(o, ","))
    end)` } },
]
const readAll = (scripts: readonly Script[]) => scripts.map(script => {
  script.fire('link_message', { sender_num: 0, num: 0, str: '', id: NULL_KEY })
  script.linkset.advanceTime(1)
  return script.language === 'slua' ? script.chat.at(-1)!.text.split(',').map(Number) : script.global('read')
})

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
  // https://wiki.secondlife.com/wiki/Permission: a no-copy object can be rezzed, and leaves the
  // owner's inventory when it is.
  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each): a no-copy box item rezzed and was
  // gone from inventory, and a second rez of it found no item. A copyable two-prim linkset, taken
  // and rezzed twice, stayed in inventory. A linkset with a copyable root and a no-copy child
  // prim, and one whose copyable child held a no-copy notecard, were each taken into an item that
  // rezzed once and left inventory.
  const items = (avatar: WorldAvatar) => avatar.viewer.inventory.snapshot().map(entry => entry.id)

  async function twoPrims(f: Furniture) {
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: BUYER, prims: [{}, {}] })
    return f.world.attemptAvatarTake(f.buyer, linkset.prims[0]!).object!
  }

  function seed(avatar: WorldAvatar, saved: Linkset, content?: InventoryItem) {
    seedRlvInventory(avatar, { sharedRootId: null, entries: [
      { id: 'item', kind: 'item', parentId: null, name: 'furniture', object: saved, assetType: 'object', ...content ? { content } : {} },
    ] })
  }

  function rezOnce(f: Furniture, saved: Linkset) {
    const rez = f.world.attemptAvatarRez(f.buyer, 'item', { x: 10, y: 10, z: 20 })
    expect(rez.status).toBe('rezzed')
    expect(rez.object!.prims).toHaveLength(saved.prims.length)
    expect(items(f.buyer)).not.toContain('item')
    expect(f.world.attemptAvatarRez(f.buyer, 'item', { x: 12, y: 10, z: 20 })).toMatchObject({ status: 'unsupported', reason: 'item' })
    return rez.object!
  }

  it('rezzes an item seeded without content whose root prim has no PERM_COPY, and takes it out of inventory', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!)
    const root = take.object!.prims[0]!
    root.permMask = { ...root.permMask, owner: root.permMask.owner & ~PERM_COPY }
    seed(f.buyer, take.object!)
    rezOnce(f, take.object!)
  })

  it('rezzes an item whose content has no PERM_COPY, and takes it out of inventory', async () => {
    const f = await furniture()
    const take = f.world.attemptAvatarTake(f.owner, f.linkset.prims[0]!)
    seed(f.buyer, take.object!, makeInventoryItem({ name: 'furniture', type: InventoryType.OBJECT, object: take.object!,
      permMask: { ...take.object!.prims[0]!.permMask, owner: 0 } }))
    const rezzed = rezOnce(f, take.object!)
    // In-world: the box rezzed from the no-copy item read owner copy off, so it can't be duplicated.
    expect(rezzed.prims[0]!.permMask.owner & PERM_COPY).toBe(0)
    expect(f.world.attemptAvatarDuplicate(f.buyer, rezzed.prims[0]!)).toMatchObject({ status: 'unsupported', reason: 'no-copy' })
  })

  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each, LSL and SLua): i doll gave fivebot
  // two-prim linksets. Rezzed by fivebot, an LSL and an SLua script in each prim read the same
  // value for MASK_BASE, MASK_OWNER and MASK_NEXT, each with and without MASK_COMBINED, and 0 for
  // group and everyone: the next-owner mask the item arrived with.
  // - Next-owner copy off: 548864 (MASK_NEXT | MASK_COMBINED 532480, from the reader scripts'
  //   default next-owner mask). Each prim read the same after the child was unlinked.
  // - Full-permission control: 581632. Copyable gifts too: each prim read the same after unlinking.
  // - Next-owner modify off: 565248. fivebot could not unlink it: no modify permission.
  // - Next-owner transfer off: 573440. Each prim read the same after unlinking.
  it.each([
    ['next-owner copy off', 548864, 532480, true],
    ['full permissions', 581632, 581632, true],
    ['next-owner modify off', 565248, 565248, false],
    ['next-owner transfer off', 573440, 573440, true],
  ] as const)("gives every prim of a linkset rezzed from a gift with %s the item's base and owner masks", async (_, mask, combinedNext, unlinks) => {
    const f = await furniture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER,
      prims: [{ scripts: reader('root') }, { scripts: reader('child') }] })
    for (const prim of linkset.prims) {
      prim.permMask = { ...prim.permMask, next: mask }
      for (const item of prim.inventory) item.permMask = { ...item.permMask, next: combinedNext }
    }
    const saved = f.world.attemptAvatarTake(f.owner, linkset.prims[0]!).object!
    seed(f.buyer, saved, makeInventoryItem({ name: 'furniture', type: InventoryType.OBJECT, object: saved,
      permMask: { base: mask, owner: mask, group: 0, everyone: 0, next: mask } }))
    const rezzed = f.world.attemptAvatarRez(f.buyer, 'item', { x: 10, y: 10, z: 20 }).object!
    rezzed.advanceTime(100)
    const scripts = rezzed.allScripts().concat().sort((a, b) => a.scriptName.localeCompare(b.scriptName))
    const row = [mask, mask, mask, mask, 0, 0, 0, 0, mask, combinedNext]
    expect(readAll(scripts)).toEqual(Array(4).fill(row))
    if (!unlinks) return
    rezzed.breakOff(rezzed.prims[1]!)
    expect(readAll(scripts)).toEqual(Array(4).fill(row))
  })

  // In-world (Aditi, SLua Tideland, 2026-12-14, two runs, an LSL and an SLua reader in the box):
  // fivebot gave i doll a box with next-owner copy off. Worn from inventory, both readers read
  // 548864 for MASK_BASE, MASK_OWNER and MASK_NEXT on on_rez and attach. Detached and rezzed, they
  // read 548864 again, and the no-copy item left inventory. This test checks the prims' masks.
  it("gives a gift's prims the item's masks when it is worn, and keeps them through a detach and a rez", async () => {
    const { rlva: f } = await loadRlvPair({ source: 'default { touch_start(integer n) { llOwnerSay(llGetObjectDesc()); } }' })
    const mask = 548864
    const { linkset } = await loadLinkset({ world: f.world, region: f.avatar.region, owner: OWNER, prims: [{ name: 'Gift' }] })
    const saved = f.world.attemptAvatarTake(f.world.addAvatar({ region: f.avatar.region, key: OWNER, username: 'giver' }), linkset.prims[0]!).object!
    seedRlvInventory(f.avatar, { sharedRootId: 'root', entries: [
      { id: 'root', parentId: null, kind: 'folder', name: '#RLV' },
      { id: 'folder', parentId: 'root', kind: 'folder', name: 'gift' },
      { id: 'item', parentId: 'folder', kind: 'item', name: 'Gift (chest)', assetType: 'object', object: saved,
        content: makeInventoryItem({ name: 'Gift (chest)', type: InventoryType.OBJECT, object: saved,
          permMask: { base: mask, owner: mask, group: 0, everyone: 0, next: mask } }) },
    ] })
    f.script.start()
    f.script.host.description = '@attach:gift=force'
    f.script.fire('touch_start', { num_detected: 1 })
    f.script.advanceTime(100)
    const worn = f.world.linksets.find(l => l.attachment)!
    expect(worn.owner).toBe(f.avatar.key)
    expect(worn.prims[0]!.permMask).toMatchObject({ base: mask, owner: mask, next: mask })
    worn.detachFromAvatar()
    const rez = f.world.attemptAvatarRez(f.avatar, 'item', { x: 10, y: 10, z: 20 })
    expect(rez.status).toBe('rezzed')
    expect(rez.object!.prims[0]!.permMask).toMatchObject({ base: mask, owner: mask, next: mask })
    expect(f.avatar.viewer.inventory.snapshot().some(entry => entry.id === 'item')).toBe(false)
  })

  // In-world (Aditi, SLua Tideland, two runs each, an LSL and an SLua reader): on 2026-12-12 an
  // owner's box whose prim read next 532480 still read 532480 after it was taken and rezzed from an
  // item left as taken. On 2026-12-14 a box of fivebot's with prim next 532480, placed in a prim,
  // read llGetInventoryPermMask 2147483647, 2147483647, 532480 there. An object item's next-owner
  // mask starts as its root prim's.
  it("keeps a given object's next-owner mask when its item was never changed", async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const buyer = world.addAvatar({ region: 'home', key: BUYER, username: 'buyer', viewer: { profile: 'rlv' } })
    const { scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{
      objects: { Gift: { prims: [{ permMask: { next: 532480 } }] } },
      scripts: [{ name: 'give', source: { source: `default { state_entry() { llGiveInventoryList("${BUYER}", "Box", ["Gift"]); } }` } }],
    }] })
    scripts.give!.start()
    const result = respondRlvInventoryOffer(buyer, scripts.give!.inventoryOffers[0]!, { accept: true })
    const entry = buyer.viewer.inventory.snapshot().find(e => e.parentId === result.folderId)!
    const rezzed = world.attemptAvatarRez(buyer, entry.id, { x: 10, y: 10, z: 20 }).object!
    expect(rezzed.prims[0]!.permMask).toMatchObject({ base: 532480, owner: 532480, next: 532480 })
  })

  // In-world (Aditi, SLua Tideland, 2026-12-14, two runs, an LSL and an SLua reader in the box):
  // i doll built a box whose prim read next 532480, took it, and set the item to next-owner copy
  // off in inventory. Worn from inventory, both readers read 2147483647 for MASK_BASE and MASK_OWNER
  // and 548864 for MASK_NEXT on attach. A control box whose item was left as taken read 532480.
  // The third case, an unedited item whose next-owner mask is narrower than the root's, follows the
  // current model (unedited items give every prim the root's mask). It isn't measured, and neither
  // https://wiki.secondlife.com/wiki/Permission nor https://wiki.secondlife.com/wiki/LlGetObjectPermMask
  // says which mask the worn prims get.
  it.each([[548864, true, 548864], [undefined, false, 532480], [548864, false, 532480]] as const)(
    "keeps the owner's own prims' base and owner masks when worn, with item next-owner mask %s, edited %s, giving %s",
    async (itemNext, edited, next) => {
      const { rlva: f } = await loadRlvPair({ source: 'default { touch_start(integer n) { llOwnerSay(llGetObjectDesc()); } }' })
      const { linkset } = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key, prims: [{ name: 'Box' }] })
      linkset.prims[0]!.permMask = { ...linkset.prims[0]!.permMask, next: 532480 }
      const saved = f.world.attemptAvatarTake(f.avatar, linkset.prims[0]!).object!
      const content = makeInventoryItem({ name: 'Box (chest)', type: InventoryType.OBJECT, object: saved })
      if (itemNext) Object.assign(content, { permMask: { ...content.permMask, next: itemNext }, nextOwnerEdited: edited })
      seedRlvInventory(f.avatar, { sharedRootId: 'root', entries: [
        { id: 'root', parentId: null, kind: 'folder', name: '#RLV' },
        { id: 'folder', parentId: 'root', kind: 'folder', name: 'box' },
        { id: 'item', parentId: 'folder', kind: 'item', name: 'Box (chest)', assetType: 'object', object: saved, content },
      ] })
      f.script.start()
      f.script.host.description = '@attach:box=force'
      f.script.fire('touch_start', { num_detected: 1 })
      f.script.advanceTime(100)
      const worn = f.world.linksets.find(l => l.attachment)!
      expect(worn.prims[0]!.permMask).toMatchObject({ base: 0x7fffffff, owner: 0x7fffffff, next })
    })

  // In-world (Aditi, SLua Tideland, 2026-12-14, two runs): fivebot's prim held fivebot's box,
  // whose prim read next 532480, and read the item as 2147483647, 2147483647, 532480 (base, owner,
  // next). It gave the box with llGiveInventory to a prim of i doll's that allowed drops. That prim
  // read 532480, 532480, 532480, and llRezObject took the no-copy item out of its contents.
  it('gives a prim of another owner a no-copy object item that llRezObject uses up', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const receiver = await loadLinkset({ world, region: 'home', owner: BUYER, prims: [{ scripts: [{ name: 'receiver', source: { source: `
      string G = "Gift";
      string m() { return (string)llGetInventoryPermMask(G, MASK_BASE) + "," + (string)llGetInventoryPermMask(G, MASK_OWNER) + "," + (string)llGetInventoryPermMask(G, MASK_NEXT); }
      list log;
      default {
        state_entry() { llAllowInventoryDrop(TRUE); }
        touch_start(integer n) {
          log += m(); llRezObject(G, llGetPos() + <0, 0, 0.6>, ZERO_VECTOR, ZERO_ROTATION, 0); log += llGetInventoryType(G); }
      }` } }] }] })
    receiver.scripts.receiver!.start()
    const giver = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{
      objects: { Gift: { prims: [{ permMask: { next: 532480 } }] } },
      scripts: [{ name: 'giver', source: { source: `list log; default { state_entry() {
        log += (string)llGetInventoryPermMask("Gift", MASK_BASE) + "," + (string)llGetInventoryPermMask("Gift", MASK_OWNER) + "," + (string)llGetInventoryPermMask("Gift", MASK_NEXT);
        llGiveInventory("${receiver.linkset.prims[0]!.key}", "Gift"); } }` } }],
    }] })
    giver.scripts.giver!.start()
    giver.linkset.advanceTime(5)
    receiver.scripts.receiver!.fire('touch_start', { num_detected: 1 })
    receiver.linkset.advanceTime(5)
    expect(giver.scripts.giver!.global('log')).toEqual(['2147483647,2147483647,532480'])
    expect(receiver.scripts.receiver!.global('log')).toEqual(['532480,532480,532480', -1])
  })

  // In-world (Aditi, SLua Tideland, 2026-12-14, two runs, an LSL and an SLua reader in each prim):
  // i doll linked a root whose prim read next 532480 to a child that read 557056, took the
  // linkset and rezzed it. Both prims read 532480 for MASK_NEXT, and base and owner stayed full.
  it("gives every prim of the owner's own linkset the root's next-owner mask on rez", async () => {
    const f = await furniture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, prims: [{}, {}] })
    linkset.prims[0]!.permMask = { ...linkset.prims[0]!.permMask, next: 532480 }
    linkset.prims[1]!.permMask = { ...linkset.prims[1]!.permMask, next: 557056 }
    const saved = f.world.attemptAvatarTake(f.owner, linkset.prims[0]!).object!
    seedRlvInventory(f.owner, { sharedRootId: null, entries: [{ id: 'item', kind: 'item', parentId: null, name: 'linkset', object: saved,
      assetType: 'object', content: makeInventoryItem({ name: 'linkset', type: InventoryType.OBJECT, object: saved }) }] })
    const rezzed = f.world.attemptAvatarRez(f.owner, 'item', { x: 10, y: 10, z: 20 }).object!
    for (const prim of rezzed.prims) expect(prim.permMask).toMatchObject({ base: 0x7fffffff, owner: 0x7fffffff, next: 532480 })
  })

  it('takes a linkset with a no-copy child prim out of inventory when it is rezzed', async () => {
    const f = await furniture()
    const saved = await twoPrims(f)
    const child = saved.prims[1]!
    child.permMask = { ...child.permMask, owner: child.permMask.owner & ~PERM_COPY }
    seed(f.buyer, saved)
    rezOnce(f, saved)
  })

  it('takes a linkset whose child holds a no-copy notecard out of inventory when it is rezzed', async () => {
    const f = await furniture()
    const saved = await twoPrims(f)
    saved.prims[1]!.inventory.push(makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD, permMask: { owner: PERM_MODIFY | PERM_TRANSFER } }))
    seed(f.buyer, saved)
    const rezzed = rezOnce(f, saved)
    // In-world (two runs, LSL and SLua): both prims of the rezzed linkset still read MASK_OWNER
    // 2147483647, and only MASK_OWNER | MASK_COMBINED lacked copy.
    expect(rezzed.prims.map(prim => [prim.permMask.base & PERM_COPY, prim.permMask.owner & PERM_COPY])).toEqual([[PERM_COPY, PERM_COPY], [PERM_COPY, PERM_COPY]])
  })

  it('keeps a copyable linkset in inventory and rezzes it again', async () => {
    const f = await furniture()
    const saved = await twoPrims(f)
    seed(f.buyer, saved)
    const a = f.world.attemptAvatarRez(f.buyer, 'item', { x: 10, y: 10, z: 20 })
    const b = f.world.attemptAvatarRez(f.buyer, 'item', { x: 12, y: 10, z: 20 })
    expect([a.status, b.status]).toEqual(['rezzed', 'rezzed'])
    expect(b.object!.prims[0]!.key).not.toBe(a.object!.prims[0]!.key)
    expect(items(f.buyer)).toContain('item')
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

describe('taking a copy of a no-copy object', () => {
  // https://wiki.secondlife.com/wiki/Permission: an object the owner can't copy can be taken, not copied.
  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each, one avatar gave the other a box
  // and a notecard with next-owner copy off): the viewer offered no Take Copy, with the object
  // read as no-copy, for the no-copy box, for a linkset with a copyable root and that box as a
  // child, and for a copyable box holding the no-copy notecard. Each try left the object in the
  // world and added no item. A plain Take of each took it. Take Copy of a copyable box (control)
  // made an item both times and left the box.
  async function twoPrimsInWorld(f: Furniture) {
    return (await loadLinkset({ world: f.world, region: 'home', owner: BUYER, prims: [{}, {}] })).linkset
  }
  const noCopy = (prim: Linkset['prims'][number]) => { prim.permMask = { ...prim.permMask, owner: prim.permMask.owner & ~PERM_COPY } }

  function refused(f: Furniture, object: Linkset) {
    const keys = object.prims.map(prim => prim.key)
    expect(f.world.attemptAvatarTake(f.buyer, object.prims[0]!, { copy: true })).toMatchObject({ status: 'unsupported', reason: 'no-copy' })
    expect(f.world.attemptAvatarTake(f.buyer, object.prims[0]!, { copy: true }).object).toBeUndefined()
    expect(object.dead).toBe(false)
    expect(object.prims.map(prim => prim.key)).toEqual(keys)
    expect(f.world.attemptAvatarTake(f.buyer, object.prims[0]!).status).toBe('taken')
    expect(object.dead).toBe(true)
  }

  it('refuses Take Copy of a no-copy object, and a plain Take still takes it', async () => {
    const f = await furniture()
    const object = await twoPrimsInWorld(f)
    for (const prim of object.prims) noCopy(prim)
    refused(f, object)
  })

  it('refuses Take Copy of a linkset with a copyable root and a no-copy child prim', async () => {
    const f = await furniture()
    const object = await twoPrimsInWorld(f)
    noCopy(object.prims[1]!)
    refused(f, object)
  })

  it('refuses Take Copy of an object holding a no-copy notecard', async () => {
    const f = await furniture()
    const object = await twoPrimsInWorld(f)
    object.prims[0]!.inventory.push(makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD, permMask: { owner: PERM_MODIFY | PERM_TRANSFER } }))
    refused(f, object)
  })

  // The viewer's Take Copy menu checks copy permission before anything about the seat.
  it('refuses Take Copy of a no-copy seat and leaves the avatar sitting', async () => {
    const f = await furniture()
    const object = await twoPrimsInWorld(f)
    noCopy(object.prims[1]!)
    f.buyer.sittingOn = object.prims[0]!
    expect(f.world.attemptAvatarTake(f.buyer, object.prims[0]!, { copy: true })).toMatchObject({ status: 'unsupported', reason: 'no-copy' })
    expect(f.buyer.sittingOn).toBe(object.prims[0])
  })

  it('still takes a copy of a copyable object and leaves the original', async () => {
    const f = await furniture()
    const object = await twoPrimsInWorld(f)
    const take = f.world.attemptAvatarTake(f.buyer, object.prims[0]!, { copy: true })
    expect(take.status).toBe('taken')
    expect(take.object!.prims).toHaveLength(2)
    expect(object.dead).toBe(false)
  })
})

describe("rezzing the owner's own item whose masks are narrower than its prims", () => {
  // https://wiki.secondlife.com/wiki/LlGetObjectPermMask
  // https://wiki.secondlife.com/wiki/Permission
  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each, an LSL and an SLua reader in every
  // prim): one probe avatar gave the other a box and a notecard with next-owner copy off, the same
  // with next-owner transfer off, and a notecard with next-owner modify off. The receiver built
  // objects of their own with them, took each, and rezzed it, took it and rezzed it again.
  // - Their own box holding the no-copy notecard was taken into a no-copy item: it left inventory
  //   when rezzed, and inventory refused to copy it. Holding the no-transfer notecard, the item's
  //   next-owner permissions could not be changed for want of transfer. The box still read
  //   MASK_BASE and MASK_OWNER 2147483647, group and everyone 0, before the take and after each
  //   rez, as did a control box and the box holding the no-modify notecard.
  // - Their own root linked with the no-copy box as its child read 548864 for base and owner in
  //   both prims while linked, before the take and after each rez. Unlinked after the rez, the
  //   root read 2147483647 and the child 548864.
  // - Setting the item's next-owner permissions in inventory gave every prim that MASK_NEXT on
  //   the rez, wider or narrower than the prims had: a box that read 532480 read 548864 after its
  //   item was set to next-owner copy off, and 557056 after it was set to modify and transfer off.
  const PERM_ALL = 0x7fffffff
  const MOVE_TRANSFER = 532480
  const masks = (scripts: readonly Script[]) => readAll(scripts.concat().sort((a, b) => a.scriptName.localeCompare(b.scriptName)))
    .map(row => [row[0], row[2], row[4], row[6], row[8]])

  function rezOwn(f: Furniture, saved: Linkset, permMask: Partial<InventoryItem['permMask']>, nextOwnerEdited = false) {
    seedRlvInventory(f.owner, { sharedRootId: null, entries: [{ id: 'item', kind: 'item', parentId: null, name: 'box', object: saved,
      assetType: 'object', content: makeInventoryItem({ name: 'box', type: InventoryType.OBJECT, object: saved,
        permMask: { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: 0, next: MOVE_TRANSFER, ...permMask },
        nextOwnerEdited }) }] })
    const rez = f.world.attemptAvatarRez(f.owner, 'item', { x: 10, y: 10, z: 20 })
    expect(rez.status).toBe('rezzed')
    rez.object!.advanceTime(100)
    return rez.object!
  }

  async function ownBox(f: Furniture) {
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, prims: [{ scripts: reader('box') }] })
    linkset.prims[0]!.permMask = { ...linkset.prims[0]!.permMask, next: MOVE_TRANSFER }
    return linkset
  }

  // The no-copy item's next-owner permissions were set in inventory. The no-transfer item's could
  // not be changed, so it is left as taken, its next-owner mask narrowed by the notecard, and every
  // prim gets the root's.
  it.each([
    ['no-copy', PERM_COPY, 548864, true, 548864],
    ['no-transfer', PERM_TRANSFER, MOVE_TRANSFER & ~PERM_TRANSFER, false, MOVE_TRANSFER],
  ] as const)("keeps the base and owner masks of a box holding a %s notecard, rezzed by its owner", async (_, bit, itemNext, edited, next) => {
    const f = await furniture()
    const box = await ownBox(f)
    box.prims[0]!.inventory.push(makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD,
      permMask: { base: PERM_ALL & ~bit, owner: PERM_ALL & ~bit, group: 0, everyone: 0, next: PERM_ALL & ~bit } }))
    const saved = f.world.attemptAvatarTake(f.owner, box.prims[0]!).object!
    const rezzed = rezOwn(f, saved, { owner: PERM_ALL & ~bit, next: itemNext }, edited)
    expect(masks(rezzed.allScripts())).toEqual(Array(2).fill([PERM_ALL, PERM_ALL, 0, 0, next]))
    // In-world: only the no-copy item left inventory when it was rezzed.
    expect(f.owner.viewer.inventory.snapshot().some(entry => entry.id === 'item')).toBe(bit !== PERM_COPY)
  })

  it('keeps the root of a linkset with a no-copy child at its own masks once unlinked', async () => {
    const f = await furniture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER,
      prims: [{ scripts: reader('a-root') }, { scripts: reader('b-child') }] })
    linkset.prims[0]!.permMask = { ...linkset.prims[0]!.permMask, next: MOVE_TRANSFER }
    linkset.prims[1]!.permMask = { ...linkset.prims[1]!.permMask, base: 548864, owner: 548864, next: MOVE_TRANSFER }
    const saved = f.world.attemptAvatarTake(f.owner, linkset.prims[0]!).object!
    const rezzed = rezOwn(f, saved, { base: 548864, owner: 548864 })
    const scripts = rezzed.allScripts().concat()
    expect(masks(scripts)).toEqual(Array(4).fill([548864, 548864, 0, 0, MOVE_TRANSFER]))
    rezzed.breakOff(rezzed.prims[1]!)
    expect(masks(scripts)).toEqual([
      [PERM_ALL, PERM_ALL, 0, 0, MOVE_TRANSFER], [PERM_ALL, PERM_ALL, 0, 0, MOVE_TRANSFER],
      [548864, 548864, 0, 0, MOVE_TRANSFER], [548864, 548864, 0, 0, MOVE_TRANSFER],
    ])
  })

  it.each([548864, 557056])("gives every prim the item's next-owner mask %i when its owner rezzes it", async (next) => {
    const f = await furniture()
    const box = await ownBox(f)
    const saved = f.world.attemptAvatarTake(f.owner, box.prims[0]!).object!
    expect(masks(rezOwn(f, saved, { next }, true).allScripts())).toEqual(Array(2).fill([PERM_ALL, PERM_ALL, 0, 0, next]))
  })
})

describe("rezzing a Take Copy of another owner's object whose item is narrower than its prims", () => {
  // https://wiki.secondlife.com/wiki/LlGetObjectPermMask
  // https://wiki.secondlife.com/wiki/LlGetInventoryPermMask
  // In-world (Aditi, SLua Tideland, 2026-12-14, two runs, an LSL and an SLua reader in both prims
  // of each two-prim linkset): fivebot built linksets that everyone could copy, prims and contents,
  // with full next-owner masks on the prims and readers. Into the child went a notecard with
  // next-owner transfer off (T), one with next-owner modify off (M), or, for D, the LSL readers had
  // next-owner copy off; C was the unchanged control. i doll's menu offered Take Copy of each. Put
  // in a prim, i doll's items read 581632 (C), 573440 (T), 565248 (M) and 548864 (D) for base,
  // owner and next, and everyone 32768 for C and M, 0 for T and D. Rezzed by i doll, every reader
  // read base, owner and next 581632, group 0 and everyone 32768 in every linkset. With
  // MASK_COMBINED they read the item's masks for base, owner and next, and everyone 32768 for C
  // and M, 0 for T and D. The D item left inventory when rezzed.
  // In-world (same setup, 2026-12-14, C, T and D, three runs with an LSL inspector and two with an
  // SLua one in each prim of i doll's rezzed copy): llGetInventoryPermMask read the copied T
  // notecard as 573440, 573440, 0, 0, 573440 (base, owner, group, everyone, next) and D's LSL
  // readers as 548864, 548864, 0, 0, 548864. Every other copied reader read 581632, 581632, 0,
  // 32768, 581632. In two more runs with C holding a full notecard and M, both inspectors read the
  // copied M notecard as 565248, 565248, 0, 32768, 565248 and C's as 581632, 581632, 0, 32768, 581632.
  const PERM_ALL = 0x7fffffff
  const FULL_NEXT = 581632
  const EVERYONE_COPY = PERM_COPY

  it.each([
    ['C (control)', 'none', FULL_NEXT, EVERYONE_COPY],
    ['T (notecard next-owner transfer off)', 'notecard', 573440, 0],
    ['M (notecard next-owner modify off)', 'notecard', 565248, EVERYONE_COPY],
    ['D (LSL readers next-owner copy off)', 'readers', 548864, 0],
  ] as const)("keeps every prim's own masks for %s", async (_, narrowed, item, everyoneCombined) => {
    const f = await furniture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER,
      prims: [{ scripts: reader('a-root') }, { scripts: reader('b-child') }] })
    for (const prim of linkset.prims) {
      prim.permMask = { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: EVERYONE_COPY, next: FULL_NEXT }
      for (const entry of prim.inventory) {
        const lslNoCopy = narrowed === 'readers' && entry.name.endsWith('-lsl')
        entry.permMask = { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: EVERYONE_COPY, next: lslNoCopy ? item : FULL_NEXT }
      }
    }
    if (narrowed === 'notecard') {
      linkset.prims[1]!.inventory.push(makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD,
        permMask: { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: EVERYONE_COPY, next: item } }))
    }
    const take = f.world.attemptAvatarTake(f.buyer, linkset.prims[0]!, { copy: true })
    expect(take.status).toBe('taken')
    const saved = take.object!
    seedRlvInventory(f.buyer, { sharedRootId: null, entries: [{ id: 'item', kind: 'item', parentId: null, name: 'copy', object: saved,
      assetType: 'object', content: makeInventoryItem({ name: 'copy', type: InventoryType.OBJECT, object: saved,
        permMask: { base: item, owner: item, group: 0, everyone: everyoneCombined, next: item } }) }] })
    const rez = f.world.attemptAvatarRez(f.buyer, 'item', { x: 10, y: 10, z: 20 })
    expect(rez.status).toBe('rezzed')
    rez.object!.advanceTime(100)
    const scripts = rez.object!.allScripts().concat().sort((a, b) => a.scriptName.localeCompare(b.scriptName))
    expect(readAll(scripts)).toEqual(Array(4).fill([FULL_NEXT, item, FULL_NEXT, item, 0, 0, EVERYONE_COPY, everyoneCombined, FULL_NEXT, item]))
    expect(rez.object!.prims.flatMap(prim => prim.inventory).map(entry => [entry.name, entry.permMask]).sort())
      .toEqual(saved.prims.flatMap(prim => prim.inventory).map(entry => [entry.name, entry.permMask]).sort())
    for (const entry of saved.prims.flatMap(prim => prim.inventory)) {
      const narrowedEntry = entry.name === 'card' || narrowed === 'readers' && entry.name.endsWith('-lsl')
      expect(entry.permMask).toEqual(narrowedEntry
        ? { base: item, owner: item, group: 0, everyone: everyoneCombined, next: item }
        : { base: FULL_NEXT, owner: FULL_NEXT, group: 0, everyone: EVERYONE_COPY, next: FULL_NEXT })
    }
    expect(f.buyer.viewer.inventory.snapshot().some(entry => entry.id === 'item')).toBe(narrowed !== 'readers')
  })

  // The item's next-owner mask applies only when the owner changed it in inventory (#948). The
  // edited case, set to the mask the contents had already narrowed it to, follows the current model.
  // It isn't measured, and https://wiki.secondlife.com/wiki/Permission and
  // https://wiki.secondlife.com/wiki/LlGetObjectPermMask don't say what an edit to the same value does.
  it.each([[false, FULL_NEXT], [true, 548864]] as const)(
    'gives every prim of the owner\'s own item, edited %s, next-owner mask %i', async (edited, next) => {
      const f = await furniture()
      const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, prims: [{}, {}] })
      for (const prim of linkset.prims) prim.permMask = { ...prim.permMask, next: FULL_NEXT }
      linkset.prims[1]!.inventory.push(makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD,
        permMask: { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: 0, next: 548864 } }))
      const saved = f.world.attemptAvatarTake(f.owner, linkset.prims[0]!).object!
      seedRlvInventory(f.owner, { sharedRootId: null, entries: [{ id: 'item', kind: 'item', parentId: null, name: 'box', object: saved,
        assetType: 'object', content: makeInventoryItem({ name: 'box', type: InventoryType.OBJECT, object: saved,
          permMask: { base: PERM_ALL, owner: PERM_ALL, group: 0, everyone: 0, next: 548864 }, nextOwnerEdited: edited }) }] })
      const rezzed = f.world.attemptAvatarRez(f.owner, 'item', { x: 10, y: 10, z: 20 }).object!
      for (const prim of rezzed.prims) expect(prim.permMask).toMatchObject({ base: PERM_ALL, owner: PERM_ALL, next })
    })
})
