import { expect, it } from 'vitest'
import { loadLinkset, World, makeInventoryItem, InventoryType, type Linkset } from '../src/index.js'

async function rezzer(call: string, payloadSource = 'default { state_entry() {} }', payload?: Linkset) {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const object = payload ?? (await loadLinkset({ prims: [{ name: 'payload', scripts: [{
    name: 'child', source: { source: payloadSource },
  }] }] })).linkset
  const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
  Object.assign(item, { object })
  const loaded = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
    name: 'rezzer', inventory: [item], scripts: [{ name: 'parent', source: { source: `
      key result;
      default { state_entry() { ${call} } }
    ` } }],
  }] })
  return { world, ...loaded, parent: loaded.scripts['parent']! }
}

it('starts with no removed linksets', () => {
  expect(new World().removedLinksets).toEqual([])
})

// https://wiki.secondlife.com/wiki/llDie
it('keeps a rezzed object that chatted and called llDie, with its chat', async () => {
  const f = await rezzer('llRezObjectWithParams("payload", []);',
    'default { on_rez(integer p) { llSay(0, "last words"); llDie(); } }')
  f.parent.start()
  expect(f.world.linksets).toEqual([f.linkset])
  expect(f.world.removedLinksets).toHaveLength(1)
  const died = f.world.removedLinksets[0]!
  expect(died.dead).toBe(true)
  expect(died.prims[0]!.name).toBe('payload')
  expect(died.allScripts()[0]!.chat.map(c => c.text)).toEqual(['last words'])
})

// https://wiki.secondlife.com/wiki/llDerezObject
it('keeps an object removed by llDerezObject', async () => {
  const f = await rezzer('result=llRezObjectWithParams("payload", []); llDerezObject(result, DEREZ_DIE);')
  f.parent.start()
  expect(f.world.linksets).toEqual([f.linkset])
  expect(f.world.removedLinksets.map(l => l.prims[0]!.key)).toEqual([f.parent.global('result')])
  expect(f.world.removedLinksets[0]!.dead).toBe(true)
})

it('keeps an object saved back to inventory by llDerezObject', async () => {
  const f = await rezzer('result=llRezObjectWithParams("payload", []); llDerezObject(result, DEREZ_TO_INVENTORY);')
  f.parent.start()
  expect(f.world.linksets).toEqual([f.linkset])
  expect(f.world.removedLinksets.map(l => l.prims[0]!.key)).toEqual([f.parent.global('result')])
})

it('keeps a temporary object once it expires', async () => {
  const payload = await loadLinkset({ prims: [{ name: 'temporary payload' }] })
  const f = await rezzer('result=llRezObjectWithParams("payload", [REZ_FLAGS, REZ_FLAG_TEMP]);', undefined, payload.linkset)
  f.parent.start()
  expect(f.world.removedLinksets).toEqual([])
  f.linkset.advanceTime(60000)
  expect(f.world.linksets).toEqual([f.linkset])
  expect(f.world.removedLinksets.map(l => l.prims[0]!.name)).toEqual(['temporary payload'])
  expect(f.world.removedLinksets[0]!.dead).toBe(true)
})

it('lists objects in the order they were removed', async () => {
  const f = await rezzer(`
    key a = llRezObjectWithParams("payload", [REZ_PARAM, 1]);
    key b = llRezObjectWithParams("payload", [REZ_PARAM, 2]);
    key c = llRezObjectWithParams("payload", [REZ_PARAM, 3]);
    llDerezObject(b, DEREZ_DIE); llDerezObject(c, DEREZ_DIE); llDerezObject(a, DEREZ_DIE);`,
  'integer param; default { on_rez(integer p) { param = p; } }')
  f.parent.start()
  expect(f.world.removedLinksets.map(l => l.allScripts()[0]!.global('param'))).toEqual([2, 3, 1])
})

it('never lists a linkset that is still in the world', async () => {
  const f = await rezzer(`
    key a = llRezObjectWithParams("payload", [REZ_PARAM, 1]);
    key b = llRezObjectWithParams("payload", [REZ_PARAM, 2]);
    llDerezObject(a, DEREZ_DIE);`)
  f.parent.start()
  expect(f.world.linksets).toHaveLength(2)
  expect(f.world.removedLinksets).toHaveLength(1)
  for (const linkset of f.world.linksets) expect(f.world.removedLinksets).not.toContain(linkset)
})

it('lists a linkset once when it is removed twice', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const { linkset } = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'box' }] })
  linkset.remove()
  linkset.remove()
  expect(world.removedLinksets).toEqual([linkset])
})

it('does not list a linkset linked into another', async () => {
  const world = new World()
  world.addRegion('rez region', { x: 0, y: 0 })
  const root = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'root' }] })
  const child = await loadLinkset({ world, region: 'rez region', prims: [{ name: 'child' }] })
  root.linkset.absorb(child.linkset)
  expect(world.linksets).toEqual([root.linkset])
  expect(world.removedLinksets).toEqual([])
})

it('keeps a die-on-collide object deleted by a collision', async () => {
  const f = await rezzer('result=llRezObjectWithParams("payload", [REZ_FLAGS, REZ_FLAG_DIE_ON_COLLIDE]);',
    'default { land_collision_start(vector p) {} }')
  f.parent.start()
  const child = f.world.linksets[1]!
  child.allScripts()[0]!.fire('land_collision_start', { pos: { x: 100, y: 100, z: 22 } })
  expect(f.world.linksets).toEqual([f.linkset])
  expect(f.world.removedLinksets).toEqual([child])
})

it('keeps an object its owner takes', async () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const avatar = world.addAvatar({ region: 'home', key: owner, username: 'owner', position: { x: 118, y: 48, z: 20 } })
  const { linkset } = await loadLinkset({ world, region: 'home', owner, position: { x: 117, y: 49.5, z: 20 }, prims: [{ name: 'box' }] })
  expect(world.attemptAvatarTake(avatar, linkset.prims[0]!).status).toBe('taken')
  expect(world.linksets).toEqual([])
  expect(world.removedLinksets).toEqual([linkset])
})

it('keeps a temporary attachment once it is detached, but not a detached ordinary one', async () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: owner, username: 'owner' })
  const temporary = (await loadLinkset({ world, region: 'home', owner, prims: [{ name: 'temporary' }] })).linkset
  const ordinary = (await loadLinkset({ world, region: 'home', owner, prims: [{ name: 'ordinary' }] })).linkset
  temporary.attachToAvatar(owner, 6, true)
  ordinary.attachToAvatar(owner, 5)
  temporary.detachFromAvatar()
  ordinary.detachFromAvatar()
  temporary.advanceTime(100)
  expect(world.linksets).toEqual([])
  expect(world.removedLinksets).toEqual([temporary])
})
