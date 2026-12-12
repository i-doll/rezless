import { describe, expect, it } from 'vitest'
import { loadLinkset, makeInventoryItem, InventoryType, World, PERM_ALL, PERM_MODIFY } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlCreateLink
// https://wiki.secondlife.com/wiki/LlBreakLink
// https://wiki.secondlife.com/wiki/LlGiveInventory
// https://wiki.secondlife.com/wiki/LlRemoteLoadScriptPin
// https://wiki.secondlife.com/wiki/LlGetObjectPermMask
//
// Measured on the Aditi beta grid, SLua Tideland, 2026-12-12, with two avatars. A prim and a
// two-prim linkset were made no-modify for their owner by the other avatar setting next-owner
// modify off and giving them. Each prim held an LSL and an SLua script driven by chat.
const OWNER = '00000000-0000-0000-0000-00000000000a'
const DEBUG = 2147483647
const NO_MODIFY = PERM_ALL & ~PERM_MODIFY
const masks = (owner: number) => ({ base: owner, owner, group: 0, everyone: 0, next: owner })

type Language = 'lsl' | 'slua'
const LINKER: Record<Language, string> = {
  lsl: `integer prims;
    default { state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); }
      link_message(integer s, integer parent, string target, key k) { llCreateLink((key)target, parent); prims = llGetNumberOfPrims(); } }`,
  slua: `prims = 0
    ll.RequestPermissions(ll.GetOwner(), PERMISSION_CHANGE_LINKS)
    LLEvents:on("link_message", function(s, parent, target, k) ll.CreateLink(touuid(target), parent); prims = ll.GetNumberOfPrims() end)`,
}

async function linkCase(language: Language, opts: { caller: number[], target: number[] }) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  const target = await loadLinkset({ world, region: 'home', owner: OWNER, prims: opts.target.map((_, i) => ({ name: `T${i + 1}` })) })
  opts.target.forEach((m, i) => { target.prims[i]!.permMask = masks(m) })
  const caller = await loadLinkset({ world, region: 'home', owner: OWNER, prims: opts.caller.map((_, i) => ({
    name: `C${i + 1}`, ...(i === 0 && { scripts: [{ name: 'c', language, source: { source: LINKER[language] } }] }),
  })) })
  opts.caller.forEach((m, i) => { caller.prims[i]!.permMask = masks(m) })
  const c = caller.scripts.c!
  c.start(); c.grantPermissions()
  const link = (prim: number, parent: number) => {
    c.fire('link_message', { sender_num: 1, num: parent, str: target.prims[prim]!.key, id: '' })
    caller.linkset.advanceTime(1000)
  }
  return { c, caller, target, link }
}

describe.each(['lsl', 'slua'] as const)('llCreateLink with a no-modify prim (%s)', (language) => {
  // In-world: a modifiable prim linking the owner's no-modify prim, with TRUE and with FALSE ->
  // both stayed one prim, no changed, nothing on DEBUG_CHANNEL (2 runs in LSL, 2 in SLua). The
  // same grant then linked a modifiable prim of the owner.
  it('leaves a no-modify target alone, as root or child', async () => {
    const { c, caller, target, link } = await linkCase(language, { caller: [PERM_ALL], target: [NO_MODIFY] })
    link(0, 1); link(0, 0)
    expect(c.global('prims')).toBe(1)
    expect([caller.linkset.prims.length, target.linkset.prims.length]).toEqual([1, 1])
    expect(c.chat.filter(m => m.channel === DEBUG)).toEqual([])
  })

  // In-world: a modifiable two-prim linkset linking a no-modify two-prim linkset, through its
  // root's key and its child's key -> both stayed two prims, no error (2 runs).
  it('leaves a no-modify linkset alone, through its root or its child', async () => {
    const { c, caller, target, link } = await linkCase(language, { caller: [PERM_ALL, PERM_ALL], target: [NO_MODIFY, NO_MODIFY] })
    link(0, 1); link(1, 1); link(1, 0)
    expect(c.global('prims')).toBe(2)
    expect([caller.linkset.prims.length, target.linkset.prims.length]).toEqual([2, 2])
    expect(c.chat.filter(m => m.channel === DEBUG)).toEqual([])
  })

  // In-world: the root of a no-modify two-prim linkset linking a modifiable prim, with TRUE and
  // with FALSE -> still two prims, no error (2 runs).
  it('links nothing from a no-modify linkset', async () => {
    const { c, target, link } = await linkCase(language, { caller: [NO_MODIFY, NO_MODIFY], target: [PERM_ALL] })
    link(0, 1); link(0, 0)
    expect(c.global('prims')).toBe(2)
    expect(target.linkset.prims).toHaveLength(1)
    expect(c.chat.filter(m => m.channel === DEBUG)).toEqual([])
  })

  it('links a modifiable prim with the same grant', async () => {
    const { c, link } = await linkCase(language, { caller: [PERM_ALL], target: [PERM_ALL] })
    link(0, 1)
    expect(c.global('prims')).toBe(2)
  })
})

// A linkset whose prims differ in modify can't be built in-world: the region refuses every link
// with a no-modify prim on either side (above), the viewer refuses to link one, and next-owner
// permissions set on a linkset apply to all of its prims. A test can still load one. The VM then
// treats the linkset as no-modify when any prim is, as llGetObjectPermMask's owner mask reads the
// AND over every prim.
describe.each([
  ['a modifiable root and a no-modify child', [PERM_ALL, NO_MODIFY]],
  ['a no-modify root and a modifiable child', [NO_MODIFY, PERM_ALL]],
] as const)('a loaded linkset with %s', (_label, perms) => {
  async function mixed(body: string) {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const other = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ name: 'Other' }] })
    const loaded = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [
      { name: 'Root', inventory: [makeInventoryItem({ name: 'gift', type: InventoryType.NOTECARD, notecardLines: ['x'] })], scripts: [
        { name: 'payload', source: { source: 'default { state_entry() {} }' } },
        { name: 'root', source: { source: `integer mask;
          default { state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); }
            touch_start(integer n) { key other = "${other.prims[0]!.key}"; key child = llGetLinkKey(2); ${body} } }` } }] },
      { name: 'Child', scripts: [{ name: 'child', source: { source: 'default { state_entry() { llSetRemoteScriptAccessPin(45); } }' } }] },
    ] })
    perms.forEach((m, i) => { loaded.prims[i]!.permMask = masks(m) })
    loaded.scripts.child!.start()
    const root = loaded.scripts.root!
    root.start(); root.grantPermissions()
    loaded.linkset.touch(1)
    loaded.linkset.advanceTime(4000)
    return { ...loaded, root, other, errors: root.chat.filter(c => c.channel === DEBUG).map(c => c.text) }
  }

  it('reads as no-modify', async () => {
    const { root } = await mixed('mask = llGetObjectPermMask(MASK_OWNER);')
    expect(root.global('mask')).toBe(NO_MODIFY)
  })

  it('links nothing', async () => {
    const { linkset, other, errors } = await mixed('llCreateLink(other, TRUE); llCreateLink(other, FALSE);')
    expect(linkset.prims).toHaveLength(2)
    expect(other.linkset.prims).toHaveLength(1)
    expect(errors).toEqual([])
  })

  it('cannot be linked to', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const target = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ name: 'T1' }, { name: 'T2' }] })
    perms.forEach((m, i) => { target.prims[i]!.permMask = masks(m) })
    const caller = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ name: 'C', scripts: [{ name: 'c', source: { source: `
      default { state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_CHANGE_LINKS); }
        touch_start(integer n) { llCreateLink("${target.prims[0]!.key}", TRUE); llCreateLink("${target.prims[1]!.key}", FALSE); } }` } }] }] })
    const c = caller.scripts.c!
    c.start(); c.grantPermissions()
    caller.linkset.touch(0)
    caller.linkset.advanceTime(2000)
    expect([caller.linkset.prims.length, target.linkset.prims.length]).toEqual([1, 2])
  })

  it('cannot break its links', async () => {
    const { linkset, errors } = await mixed('llBreakLink(2); llBreakAllLinks();')
    expect(linkset.prims).toHaveLength(2)
    expect(errors).toEqual(['Unlink failed: no edit permissions.', 'Unlink failed: no edit permissions.'])
  })

  it('blocks gifts and remote loads to its own child', async () => {
    const { prims, errors } = await mixed('llGiveInventory(child, "gift"); llRemoteLoadScriptPin(child, "payload", 45, TRUE, 0);')
    expect(errors).toEqual([
      "Unable to give inventory: 'Blocked by permissions'.",
      "Task 'Root' trying to illegally load script onto task 'Child'!",
    ])
    expect(prims[1]!.inventory.map(i => i.name)).toEqual(['child'])
  })
})
