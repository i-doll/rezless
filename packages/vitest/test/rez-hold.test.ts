import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType, PERM_ALL, PERM_COPY, NULL_KEY } from '../src/index.js'

// A rez hold is a test setting with no Second Life behaviour of its own: it stands in for a
// lagging region, where a rezzed object turns up, and its rezzer hears object_rez, some time
// after the rez call. Everything else about the rez is what a rez that wasn't held gives.
// https://wiki.secondlife.com/wiki/Object_rez
// https://wiki.secondlife.com/wiki/On_rez
// https://wiki.secondlife.com/wiki/LlRezObjectWithParams

const PROP = `integer rezzes; integer starts;
  default {
    state_entry() { ++starts; llSay(6, "prop state_entry"); llSay(5, "ready"); }
    on_rez(integer p) { ++rezzes; llSay(6, "prop on_rez"); }
    touch_start(integer n) { llSay(6, "prop touched"); }
  }`

const WITH_PARAMS = (item: string) => `returned = llRezObjectWithParams("${item}", [REZ_POS, <1,0,0>, TRUE, FALSE]);`

async function prop(name: string, perms = PERM_ALL, started = false) {
  const { linkset: object, scripts } = await loadLinkset({ prims: [{ name, scripts: [{ name, source: { source: PROP } }] }] })
  if (started) object.startAll([scripts[name]!])
  const item = makeInventoryItem({ name, type: InventoryType.OBJECT })
  return Object.assign(item, { object, permMask: { ...item.permMask, owner: perms } })
}

async function fixture({ call = WITH_PARAMS('prop'), perms = PERM_ALL, started = false } = {}) {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const loaded = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [await prop('prop', perms, started), await prop('other')], scripts: [{ name: 'rezzer', source: { source: `
      key returned; integer rezzes; integer changes; list rezTimes;
      default {
        state_entry() { llListen(5, "", NULL_KEY, ""); }
        touch_start(integer n) { ${call} }
        listen(integer c, string n, key id, string m) { llSay(6, "rezzer heard " + m); }
        link_message(integer s, integer n, string m, key id) { ${WITH_PARAMS('other')} }
        object_rez(key id) { ++rezzes; rezTimes += llGetObjectDetails(id, [OBJECT_REZ_TIME]); llSay(6, "object_rez"); }
        changed(integer c) { if (c & CHANGED_INVENTORY) ++changes; }
      }` } }, { name: 'watcher', source: { source: `
      default { object_rez(key id) { llSay(6, "watcher object_rez"); } }` } }],
  }] })
  loaded.scripts['watcher']!.start()
  const listener = (await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 102, z: 30 }, prims: [{
    name: 'listener', scripts: [{ name: 'listener', source: { source: `list heard; list from;
      default { state_entry() { llListen(6, "", NULL_KEY, ""); } listen(integer c, string n, key id, string m) { heard += m; from += id; } }` } }],
  }] })).scripts['listener']!
  listener.start()
  const rezzer = loaded.scripts['rezzer']!
  rezzer.start()
  const touch = () => rezzer.fire('touch_start', { num_detected: 1 })
  const names = () => world.linksets.map(l => l.prims[0]!.name)
  return { world, rezzer, listener, touch, names, linkset: loaded.linkset }
}

it('rezzes at once without a hold', async () => {
  const f = await fixture()
  f.touch()
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  f.linkset.advanceTime(1000)
  expect(f.rezzer.global('rezzes')).toBe(1)
})

it('holds the object, object_rez, state_entry and on_rez until release', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes()
  f.touch()
  expect(f.rezzer.global('returned')).toMatch(/^[0-9a-f-]{36}$/)
  f.linkset.advanceTime(10_000)
  expect(hold.held).toBe(1)
  expect(f.names()).toEqual(['rezzer', 'listener'])
  expect(f.rezzer.global('rezzes')).toBe(0)
  expect(f.listener.global('heard')).toEqual([])
  hold.release()
  expect(hold.held).toBe(0)
  f.linkset.advanceTime(1000)
  const prop = f.world.linksets[2]!
  expect(prop.prims[0]!.key).toBe(f.rezzer.global('returned'))
  expect(prop.allScripts()[0]!.global('starts')).toBe(1)
  expect(prop.allScripts()[0]!.global('rezzes')).toBe(1)
  expect(f.rezzer.global('rezzes')).toBe(1)
})

// Without a hold, the calling script sleeps through the rez call's forced delay, so it takes
// object_rez after the object's on_rez. At a release that delay is long over: every script in
// the rezzer takes object_rez where a script that isn't asleep, like the watcher, takes it
// without a hold. The prop's script has never run, so it takes state_entry ahead of on_rez,
// which a rez in Second Life can't give; the measured order is pinned below.
it('runs a released rez in the order a rezzer that is not asleep sees without a hold', async () => {
  const order = async (held: boolean) => {
    const f = await fixture()
    const hold = held ? f.linkset.holdRezzes() : undefined
    f.touch()
    f.linkset.advanceTime(1000)
    hold?.release()
    f.linkset.advanceTime(1000)
    return f.listener.global('heard')
  }
  const unheld = await order(false)
  expect(unheld).toEqual(['prop state_entry', 'watcher object_rez', 'prop on_rez', 'object_rez', 'rezzer heard ready'])
  const held = await order(true)
  expect(held).toEqual(['prop state_entry', 'object_rez', 'watcher object_rez', 'prop on_rez', 'rezzer heard ready'])
  const without = (list: unknown, drop: string) => (list as string[]).filter(m => m !== drop)
  expect(without(held, 'object_rez')).toEqual(without(unheld, 'object_rez'))
})

// In-world: llRezObject and llRezObjectWithParams, three times each in turn, from a prim with a
// second, watching script, of an object whose script had run -> the object's on_rez, the
// watcher's object_rez, the rez call returning about 0.18 s after it was made, then the caller's
// object_rez, every time (Aditi, SLua Tideland, 2026-12-12). A rezzed object whose scripts start
// late could not be made on demand there, so a scripts-only hold keeps this order and only moves
// the object's own start.
it.each([
  ['llRezObject', `llRezObject("prop", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0);`],
  ['llRezObjectWithParams', WITH_PARAMS('prop')],
])('keeps the order of an unheld %s that was measured in-world', async (_, call) => {
  const f = await fixture({ started: true, call: `${call} llSay(6, "returned");` })
  f.touch()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['prop on_rez', 'watcher object_rez', 'returned', 'object_rez'])
})

it('rezzes the object at once and holds only its scripts with scriptsOnly', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes('prop', { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(10_000)
  expect(hold.held).toBe(1)
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  expect(f.world.linksets[2]!.prims[0]!.key).toBe(f.rezzer.global('returned'))
  expect(f.rezzer.global('rezzes')).toBe(1)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
  const prop = f.world.linksets[2]!.allScripts()[0]!
  expect(prop.global('starts')).toBe(0)
  expect(prop.global('rezzes')).toBe(0)
  hold.release()
  expect(hold.held).toBe(0)
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez', 'prop state_entry', 'prop on_rez', 'rezzer heard ready'])
  expect(prop.global('starts')).toBe(1)
  expect(prop.global('rezzes')).toBe(1)
})

// A rezzed object's scripts have already run state_entry, so only on_rez starts them.
// In-world: a prim taken and rezzed again, and one rezzed by llRezObject -> on_rez, and no
// state_entry (Aditi, SLua Tideland, 2026-12-12).
it('keeps events that reach a held object\'s scripts until after its on_rez', async () => {
  const f = await fixture({ started: true })
  const hold = f.linkset.holdRezzes('prop', { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  f.world.linksets[2]!.touch(1)
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez', 'prop on_rez', 'prop touched'])
})

it('keeps an event fired at a held script until after its on_rez', async () => {
  const f = await fixture({ started: true })
  const hold = f.linkset.holdRezzes('prop', { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  f.world.linksets[2]!.allScripts()[0]!.fire('touch_start', { num_detected: 1 })
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez', 'prop on_rez', 'prop touched'])
})

it('runs a held script\'s timer from the release, after its on_rez', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const stored = await loadLinkset({ prims: [{ name: 'ticker', scripts: [{ name: 'ticker', source: { source: `
    default {
      state_entry() { llSetTimerEvent(2.0); }
      on_rez(integer p) { llSay(6, "on_rez"); }
      timer() { llSay(6, "timer"); }
    }` } }] }] })
  stored.linkset.startAll()
  const item = Object.assign(makeInventoryItem({ name: 'ticker', type: InventoryType.OBJECT }), { object: stored.linkset })
  const { linkset, scripts } = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source: `
      default { touch_start(integer n) { llRezObject("ticker", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0); } }` } }],
  }] })
  const listener = (await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 102, z: 30 }, prims: [{
    name: 'listener', scripts: [{ name: 'listener', source: { source: `list heard;
      default { state_entry() { llListen(6, "", NULL_KEY, ""); } listen(integer c, string n, key id, string m) { heard += m; } }` } }],
  }] })).scripts['listener']!
  listener.start()
  scripts['rezzer']!.start()
  const hold = linkset.holdRezzes(undefined, { scriptsOnly: true })
  scripts['rezzer']!.fire('touch_start', { num_detected: 1 })
  linkset.advanceTime(10_000)
  expect(listener.global('heard')).toEqual([])
  hold.release()
  linkset.advanceTime(1000)
  expect(listener.global('heard')).toEqual(['on_rez'])
  linkset.advanceTime(1500)
  expect(listener.global('heard')).toEqual(['on_rez', 'timer'])
})

it('leaves a held script asleep through a touch, and wakes it at the release', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const stored = await loadLinkset({ prims: [{ name: 'prop', scripts: [{ name: 'prop', source: { source: `list log;
    default {
      state_entry() { log += "state_entry"; llSetTimerEvent(0.5); }
      on_rez(integer p) { log += "on_rez"; }
      timer() { llSetTimerEvent(0); log += "timer"; llSleep(5); log += "woke"; }
      touch_start(integer n) { log += "touch"; }
    }` } }] }] })
  stored.scripts['prop']!.start()
  stored.linkset.advanceTime(1000)
  const item = Object.assign(makeInventoryItem({ name: 'prop', type: InventoryType.OBJECT }), { object: stored.linkset })
  const { linkset, scripts } = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source: `
      default { touch_start(integer n) { llRezObject("prop", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0); } }` } }],
  }] })
  scripts['rezzer']!.start()
  const hold = linkset.holdRezzes(undefined, { scriptsOnly: true })
  scripts['rezzer']!.fire('touch_start', { num_detected: 1 })
  linkset.advanceTime(1000)
  const prop = world.linksets[1]!
  prop.touch(1)
  expect(prop.allScripts()[0]!.global('log')).toEqual(['state_entry', 'timer'])
  hold.release()
  linkset.advanceTime(8000)
  expect(prop.allScripts()[0]!.global('log')).toEqual(['state_entry', 'timer', 'woke', 'on_rez', 'touch'])
}, 10_000)

it('does not start a held script from start()', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes('prop', { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  const prop = f.world.linksets[2]!.allScripts()[0]!
  prop.start()
  expect(prop.global('starts')).toBe(0)
  hold.release()
  f.linkset.advanceTime(1000)
  expect(prop.global('starts')).toBe(1)
  expect(prop.global('rezzes')).toBe(1)
})

it('starts nothing in an object whose scripts are never released', async () => {
  const f = await fixture()
  f.linkset.holdRezzes(undefined, { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(120_000)
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
})

it('starts nothing in a held object that is gone by the release', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes(undefined, { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  expect(hold.held).toBe(1)
  f.world.linksets[2]!.remove()
  expect(hold.held).toBe(0)
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
})

it('stops counting a held object linked into an object that is then deleted', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes(undefined, { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  const receiver = (await loadLinkset({ world: f.world, region: 'rez region', position: { x: 101, y: 100, z: 30 }, prims: [{ name: 'receiver' }] })).linkset
  receiver.absorb(f.world.linksets[2]!)
  expect(f.names()).toEqual(['rezzer', 'listener', 'receiver'])
  expect(hold.held).toBe(1)
  receiver.remove()
  expect(hold.held).toBe(0)
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['watcher object_rez', 'object_rez'])
})

it('keeps counting a held object unlinked again before the object it joined is deleted', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes(undefined, { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  const prop = f.world.linksets[2]!
  const receiver = (await loadLinkset({ world: f.world, region: 'rez region', position: { x: 101, y: 100, z: 30 }, prims: [{ name: 'receiver' }] })).linkset
  receiver.absorb(prop)
  receiver.breakAll()
  receiver.remove()
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  expect(hold.held).toBe(1)
})

// The case from LuaSitter's plugins: two copies of a prop each say they are there, and the
// one rezzed first, with the earlier OBJECT_REZ_TIME, speaks last.
it('lets a copy rezzed first start after a copy rezzed later', async () => {
  const f = await fixture()
  let first = true
  const hold = f.linkset.holdRezzes(() => { const take = first; first = false; return take }, { scriptsOnly: true })
  f.touch()
  f.linkset.advanceTime(1000)
  f.touch()
  f.linkset.advanceTime(1000)
  hold.release()
  f.linkset.advanceTime(1000)
  const [early, late] = f.world.linksets.slice(2).map(l => l.prims[0]!.key)
  const [earlyRez, lateRez] = f.rezzer.global('rezTimes') as string[]
  expect(earlyRez! < lateRez!).toBe(true)
  const heard = f.listener.global('heard') as string[]
  const from = f.listener.global('from') as string[]
  const spoke = heard.flatMap((m, i) => m === 'prop on_rez' ? [from[i]] : [])
  expect(spoke).toEqual([late, early])
})

it.each(['llRezObject', 'llRezAtRoot'])('holds %s too', async fn => {
  const f = await fixture({ call: `${fn}("prop", llGetPos() + <1,0,0>, ZERO_VECTOR, ZERO_ROTATION, 0);` })
  const hold = f.linkset.holdRezzes()
  f.touch()
  f.linkset.advanceTime(1000)
  expect(f.names()).toEqual(['rezzer', 'listener'])
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  expect(f.rezzer.global('rezzes')).toBe(1)
})

it('fires nothing for a rez that is never released', async () => {
  const f = await fixture()
  f.linkset.holdRezzes()
  f.touch()
  f.linkset.advanceTime(120_000)
  expect(f.names()).toEqual(['rezzer', 'listener'])
  expect(f.listener.global('heard')).toEqual([])
})

it.each([
  ['an item name', 'prop'],
  ['a test on the item name', (item: string) => item.startsWith('pr')],
])('holds only the rezzes its filter takes, given %s', async (_, filter) => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes(filter)
  f.touch()
  f.rezzer.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
  f.linkset.advanceTime(1000)
  expect(f.names()).toEqual(['rezzer', 'listener', 'other'])
  expect(hold.held).toBe(1)
  hold.release()
  expect(f.names()).toEqual(['rezzer', 'listener', 'other', 'prop'])
})

it('releases every held rez in call order and then holds no more', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes()
  f.touch()
  f.rezzer.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
  expect(hold.held).toBe(2)
  hold.release()
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop', 'other'])
  f.touch()
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop', 'other', 'prop'])
  f.linkset.advanceTime(1000)
  expect(f.rezzer.global('rezzes')).toBe(3)
})

it('takes a no-copy item out of inventory at the rez call, not at release', async () => {
  const f = await fixture({ perms: PERM_ALL & ~PERM_COPY })
  const hold = f.linkset.holdRezzes()
  f.touch()
  f.linkset.advanceTime(100)
  expect(f.linkset.prims[0]!.inventory.some(i => i.name === 'prop')).toBe(false)
  expect(f.rezzer.global('changes')).toBe(1)
  // A second rez while the first is held finds nothing to rez.
  f.touch()
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.names()).toEqual(['rezzer', 'listener', 'prop'])
  expect(f.rezzer.global('rezzes')).toBe(1)
})

it('rezzes a held object whose rezzer is gone by the release, as a rez that was not held does', async () => {
  const f = await fixture()
  const hold = f.linkset.holdRezzes()
  f.touch()
  f.linkset.remove()
  hold.release()
  f.listener.linkset.advanceTime(1000)
  expect(f.names()).toEqual(['listener', 'prop'])
  expect(f.world.linksets[1]!.allScripts()[0]!.global('rezzes')).toBe(1)
})

// The "late prop" case: a seat rezzes a prop for the current pose and sends it the pose from
// object_rez. While the rez is held, the pose changes by link message and the sitter stands.
const SEAT = `key sitter; string pose = "A";
  default {
    state_entry() { llSitTarget(<0,0,0.5>, ZERO_ROTATION); }
    changed(integer c) { if (c & CHANGED_LINK) { sitter = llAvatarOnSitTarget(); llSay(6, "sitter " + (string)(sitter != NULL_KEY)); } }
    link_message(integer s, integer n, string m, key id) {
      pose = m; llSay(6, "pose " + m);
      if (n) llRezObjectWithParams("prop", [REZ_POS, <1,0,0>, TRUE, FALSE]);
    }
    object_rez(key id) {
      llSay(6, "object_rez");
      if (sitter == NULL_KEY) llDerezObject(id, DEREZ_DIE);
      else llRegionSayTo(id, 7, pose);
    }
  }`

const LATE_PROP = `string pose;
  default {
    on_rez(integer p) { llListen(7, "", NULL_KEY, ""); llSay(6, "prop on_rez"); }
    listen(integer c, string n, key id, string m) { pose = m; llSay(6, "prop pose " + m); }
  }`

async function seat() {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const stored = (await loadLinkset({ prims: [{ name: 'prop', scripts: [{ name: 'prop', source: { source: LATE_PROP } }] }] })).linkset
  const item = Object.assign(makeInventoryItem({ name: 'prop', type: InventoryType.OBJECT }), { object: stored })
  const { linkset, scripts } = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'seat', inventory: [item], scripts: [{ name: 'seat', source: { source: SEAT } }],
  }] })
  const listener = (await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 102, z: 30 }, prims: [{
    name: 'listener', scripts: [{ name: 'listener', source: { source: `list heard;
      default { state_entry() { llListen(6, "", NULL_KEY, ""); } listen(integer c, string n, key id, string m) { heard += m; } }` } }],
  }] })).scripts['listener']!
  listener.start()
  const script = scripts['seat']!
  script.start()
  const avatar = world.addAvatar({ username: 'sitter', region: 'rez region', position: { x: 100, y: 101, z: 30 } })
  expect(world.sitAvatar(avatar, linkset.prims[0]!)).toBe(true)
  linkset.advanceTime(100)
  const pose = (name: string, rez = 0) => script.fire('link_message', { sender_num: 1, num: rez, str: name, id: NULL_KEY })
  return { world, linkset, listener, avatar, pose }
}

it('lets a late prop see a pose change made while its rez was held', async () => {
  const f = await seat()
  const hold = f.linkset.holdRezzes('prop')
  f.pose('A', 1)
  f.pose('B')
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['sitter 1', 'pose A', 'pose B', 'prop on_rez', 'object_rez', 'prop pose B'])
  expect(f.world.linksets.find(l => l.prims[0]!.name === 'prop')!.allScripts()[0]!.global('pose')).toBe('B')
})

it('lets a late prop find its sitter gone when the stand came while its rez was held', async () => {
  const f = await seat()
  const hold = f.linkset.holdRezzes('prop')
  f.pose('A', 1)
  f.world.standAvatar(f.avatar)
  f.linkset.advanceTime(100)
  hold.release()
  f.linkset.advanceTime(1000)
  expect(f.listener.global('heard')).toEqual(['sitter 1', 'pose A', 'sitter 0', 'prop on_rez', 'object_rez'])
  expect(f.world.linksets.some(l => l.prims[0]!.name === 'prop')).toBe(false)
})
