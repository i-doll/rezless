import { describe, expect, it } from 'vitest'
import { getRlvAttachmentReply, getRlvViewerState, loadLinkset, loadRlvPair, seedRlvInventory, setRlvAttachmentBridge, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetKey
// https://wiki.secondlife.com/wiki/LlGetLinkKey
// https://wiki.secondlife.com/wiki/LlGetAttachedList
// https://wiki.secondlife.com/wiki/LlAttachToAvatar
// https://wiki.secondlife.com/wiki/LlDetachFromAvatar
//
// Every "In-world" note below was measured on Aditi in SLua Tideland, 2026-12-11, with one avatar
// on Firestorm (RLVa 2.4.2). A scripted probe object was worn from inventory, and its script
// reported llGetKey, llGetLinkKey for each link and whether its key was in
// llGetAttachedList(llGetOwner()), from on_rez and attach.
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const source = `
  list seen;
  report() {
    list worn = llGetAttachedList(llGetOwner());
    seen += [llGetKey(), llGetLinkKey(1), llGetLinkKey(2), llListFindList(worn, [llGetKey()]) != -1];
  }
  default {
    state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_ATTACH); }
    on_rez(integer p) { report(); }
    attach(key id) { if (id) report(); }
    touch_start(integer n) { llDetachFromAvatar(); }
  }`

async function fixture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER,
    prims: [{ scripts: [{ name: 'probe', source: { source } }] }, {}] })
  const script = scripts['probe']!
  script.start()
  script.grantPermissions()
  linkset.attachToAvatar(OWNER, 6)
  linkset.advanceTime(100)
  const keys = () => linkset.prims.map(prim => prim.key)
  const seen = () => {
    const list = script.global('seen') as unknown[]
    script.setGlobal('seen', [])
    return list
  }
  seen()
  return { world, avatar, linkset, script, keys, seen }
}

describe('wearing an object again', () => {
  // In-world: a two-prim object attached from the ground kept both keys (root and child), and
  // reported them from on_rez and attach.
  it('keeps the keys of an object attached from the world', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{}, {}] })
    const before = linkset.prims.map(prim => prim.key)
    linkset.attachToAvatar(OWNER, 6)
    expect(linkset.prims.map(prim => prim.key)).toEqual(before)
  })

  // In-world: a one-prim probe got a new key at each wear from inventory after
  // llDetachFromAvatar, with no logoff between (f54015b9... then 1e6c78d5...). A two-prim probe
  // did the same for both its root and its child prim. Each wear reported the new keys from
  // on_rez and attach, and llGetAttachedList listed the new root key.
  it('gives every prim a new key after a detach, which the scripts read', async () => {
    const f = await fixture()
    const before = f.keys()
    f.linkset.touch(1)
    f.linkset.advanceTime(100)
    expect(f.linkset.attachment).toBeNull()
    expect(f.keys()).toEqual(before)
    f.linkset.attachToAvatar(OWNER, 6)
    f.linkset.advanceTime(100)
    const after = f.keys()
    expect(after[0]).not.toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    expect(new Set([...before, ...after]).size).toBe(4)
    const report = [after[0], after[0], after[1], 1]
    expect(f.seen()).toEqual([...report, ...report])
  })

  it('gives new keys again at each later wear', async () => {
    const f = await fixture()
    const seenKeys = new Set(f.keys())
    for (let round = 0; round < 3; round++) {
      f.linkset.detachFromAvatar()
      f.linkset.attachToAvatar(OWNER, 6)
      for (const key of f.keys()) seenKeys.add(key)
    }
    expect(seenKeys.size).toBe(8)
  })

  // In-world: after logging off and on while wearing the probe, its on_rez and attach reported a
  // new key (1e6c78d5... then 443b5195...), listed in llGetAttachedList.
  it('gives every prim a new key when the wearer logs back on', async () => {
    const f = await fixture()
    const before = f.keys()
    f.world.logOffAvatar(f.avatar)
    f.linkset.advanceTime(30_000)
    expect(f.keys()).toEqual(before)
    f.world.logOnAvatar(f.avatar)
    f.linkset.advanceTime(3000)
    const after = f.keys()
    expect(after[0]).not.toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    const report = [after[0], after[0], after[1], 1]
    expect(f.seen()).toEqual([...report, ...report])
  })
})

describe('scripts in an object worn again', () => {
  // https://wiki.secondlife.com/wiki/LlMoveToTarget
  // https://wiki.secondlife.com/wiki/LlStopMoveToTarget
  it('can still stop a move target they set before the detach', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident', position: { x: 128, y: 128, z: 25 } })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'mover',
      source: { source: `default { link_message(integer s, integer n, string m, key k) {
        if (m == "go") llMoveToTarget(<130.0, 128.0, 25.0>, 1.0); else llStopMoveToTarget(); } }` } }] }] })
    const script = scripts['mover']!
    script.start()
    linkset.attachToAvatar(OWNER, 6)
    const send = (str: string) => {
      script.fire('link_message', { sender_num: 1, num: 0, str, id: '' })
      linkset.advanceTime(100)
    }
    send('go')
    expect(linkset.prims[0]!.targetMotion.move).not.toBeNull()
    const key = linkset.prims[0]!.key
    linkset.detachFromAvatar()
    linkset.attachToAvatar(OWNER, 6)
    linkset.advanceTime(100)
    expect(linkset.prims[0]!.key).not.toBe(key)
    expect(linkset.prims[0]!.targetMotion.move?.owner.prim).toBe(linkset.prims[0]!.key)
    send('stop')
    expect(linkset.prims[0]!.targetMotion.move).toBeNull()
  })
})

describe('attachToAvatar', () => {
  it('throws for an avatar that is logged off', async () => {
    const f = await fixture()
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, prims: [{}] })
    f.world.logOffAvatar(f.avatar)
    expect(() => linkset.attachToAvatar(OWNER, 6)).toThrow(/logged off/)
    expect(linkset.attachment).toBeNull()
    f.world.logOnAvatar(f.avatar)
    linkset.attachToAvatar(OWNER, 6)
    expect(linkset.attachment?.avatar).toBe(OWNER)
  })

  it('does not wear a scripted attach for a permission holder that is logged off', async () => {
    const f = await fixture()
    f.linkset.detachFromAvatar()
    const rezzed = await loadLinkset({ world: f.world, region: 'home', owner: OWNER,
      prims: [{ scripts: [{ name: 'a', source: { source: 'default { state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_ATTACH); } link_message(integer s, integer n, string m, key k) { llAttachToAvatar(6); } }' } }] }] })
    const script = rezzed.scripts['a']!
    script.start()
    script.grantPermissions()
    f.world.logOffAvatar(f.avatar)
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    rezzed.linkset.advanceTime(100)
    expect(rezzed.linkset.attachment).toBeNull()
  })
})

describe('RLV inventory across a wear', () => {
  it('maps the inventory item to the new root key', async () => {
    const f = (await loadRlvPair({ source: 'default { state_entry() {} }' })).rlva
    const loaded = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key, prims: [{}, {}] })
    loaded.linkset.attachToAvatar(f.avatar.key, 5)
    seedRlvInventory(f.avatar, {
      sharedRootId: 'root',
      entries: [
        { id: 'root', parentId: null, kind: 'folder', name: '#RLV' },
        { id: 'b', parentId: 'root', kind: 'folder', name: 'B' },
        { id: 'saved', parentId: 'b', kind: 'item', name: 'Saved', assetType: 'object' },
      ],
      wornAttachments: [{ itemId: 'saved', rootKey: loaded.prims[0]!.key }],
    })
    const before = loaded.prims[0]!.key
    loaded.linkset.detachFromAvatar()
    loaded.linkset.attachToAvatar(f.avatar.key, 5)
    const after = loaded.prims[0]!.key
    expect(after).not.toBe(before)
    const inventory = f.avatar.viewer.inventory
    expect(inventory.attachmentItem(after)?.id).toBe('saved')
    expect(inventory.attachmentItem(before)).toBeUndefined()
    expect(inventory.attachmentObject('saved')).toBe(loaded.linkset)
  })
})

describe('RLV viewer state across a wear', () => {
  it('keeps the Firestorm bridge registered after a relog', async () => {
    const { script, world, avatar } = (await loadRlvPair({ source: 'default { state_entry() {} }' })).rlva
    const bridge = (await loadLinkset({ world, region: avatar.region, owner: avatar.key, prims: [{}] })).linkset
    bridge.attachToAvatar(avatar.key, 31)
    setRlvAttachmentBridge(avatar.viewer, bridge.prims[0]!.key)
    const centre2 = () => getRlvAttachmentReply(script.linkset, avatar.viewer, 'getattach', 'center 2')
    expect(centre2()).toBe('0')
    world.logOffAvatar(avatar)
    bridge.advanceTime(100)
    world.logOnAvatar(avatar)
    bridge.advanceTime(3000)
    expect(bridge.attachment?.point).toBe(31)
    expect(centre2()).toBe('0')
  })

  it('drops a cleared RLVa sittp limit when its object is worn again before the next command', async () => {
    const source = `default {
      state_entry() { llSitTarget(<0.0, 0.0, 0.5>, ZERO_ROTATION); }
      link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }`
    const f = (await loadRlvPair({ source })).rlva
    const worn = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key,
      prims: [{ scripts: [{ name: 'lock', source: { source } }] }] })
    const lock = worn.scripts['lock']!
    f.script.start()
    lock.start()
    worn.linkset.attachToAvatar(f.avatar.key, 6)
    const send = (s: typeof lock, str: string) => {
      s.fire('link_message', { sender_num: 1, num: 0, str, id: f.avatar.key })
      s.linkset.advanceTime(250)
    }
    f.avatar.position = { x: 2.5, y: 0, z: 0 }
    send(lock, '@sittp:1=n')
    expect(f.userSit(f.script.host)).toBe(false)
    worn.linkset.detachFromAvatar()
    worn.linkset.attachToAvatar(f.avatar.key, 6)
    worn.linkset.advanceTime(100)
    expect(f.avatar.viewer.restrictions.snapshot().filter(rule => rule.behaviour === 'sittp')).toEqual([])
    send(f.script, '@sittp:5=n')
    expect(f.userSit(f.script.host)).toBe(true)
  })

  it('keeps the order of the issuers when an object is worn again in the Kokua profile', async () => {
    const source = 'string command; default { touch_start(integer n) { llOwnerSay(command); } }'
    const f = (await loadRlvPair({ source })).rlv
    const a = f.script.linkset
    const b = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key,
      prims: [{ scripts: [{ name: 'b', source: { source } }] }] })
    const other = b.scripts['b']!
    f.script.start()
    other.start()
    a.attachToAvatar(f.avatar.key, 6)
    b.linkset.attachToAvatar(f.avatar.key, 7)
    const send = (s: typeof other, command: string) => {
      s.setGlobal('command', command)
      s.fire('touch_start', { num_detected: 1 })
      a.advanceTime(100)
    }
    send(f.script, '@detach=n,tploc=n')
    send(other, '@sendchat=n')
    const order = () => f.avatar.viewer.restrictions.snapshot().map(rule => rule.rule)
    expect(order()).toEqual(['detach', 'tploc', 'sendchat'])
    a.detachFromAvatar()
    a.attachToAvatar(f.avatar.key, 6)
    a.advanceTime(100)
    expect(order()).toEqual(['detach', 'tploc', 'sendchat'])
  })

  it('does not replay a moved rule as a new one in the Kokua profile', async () => {
    const source = 'string command; default { touch_start(integer n) { llOwnerSay(command); } }'
    const T1 = '11111111-1111-1111-1111-111111111111', T2 = '22222222-2222-2222-2222-222222222222'
    const f = (await loadRlvPair({ source })).rlv
    f.script.start()
    const a = f.script.linkset
    a.attachToAvatar(f.avatar.key, 6)
    a.advanceTime(100)
    const b = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key,
      prims: [{ scripts: [{ name: 'b', source: { source } }] }] })
    const other = b.scripts['b']!
    other.start()
    b.linkset.attachToAvatar(f.avatar.key, 7)
    const send = (s: typeof other, command: string) => {
      s.setGlobal('command', command)
      s.fire('touch_start', { num_detected: 1 })
      a.advanceTime(100)
    }
    send(f.script, `@detach=n,camtextures:${T1}=n`)
    send(other, `@camtextures:${T2}=n`)
    const texture = () => getRlvViewerState(f.avatar).find(e => e.behaviour === 'setcam_textures')?.parameters
    const before = texture()
    const key = a.prims[0]!.key
    a.detachFromAvatar()
    a.advanceTime(100)
    a.attachToAvatar(f.avatar.key, 6)
    a.advanceTime(100)
    expect(a.prims[0]!.key).not.toBe(key)
    expect(texture()).toEqual(before)
  })
})
