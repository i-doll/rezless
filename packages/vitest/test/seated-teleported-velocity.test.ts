import { describe, expect, it } from 'vitest'
import { AGENT_SITTING, Experience, loadLinkset, loadRlvPair, NULL_KEY } from '../src/index.js'
import type { Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetObjectDetails (OBJECT_VELOCITY), LlDetectedVel, LlGetVel
// In-world (Aditi, SLua Tideland, 2026-12-22, LSL Mono): a box worn on the chest logged
// llGetObjectDetails(owner, [OBJECT_VELOCITY]) and llGetVel every 0.1 s. Walking at 3.2 m/s with
// forward held, the avatar was sat on a box by "@sit:<key>=force" and on the ground by
// "@sitground=force". Both read <0, 0, 0> from the first sample seated on, while forward was still
// held. Seated on a box, a toucher also read zero in llDetectedVel (see
// touch-toucher-values.test.ts).

const ZERO = { x: 0, y: 0, z: 0 }
const MOVING = { x: 3, y: 0, z: 0 }

const READER = `
vector vel = <9, 9, 9>;
vector touched = <9, 9, 9>;
default {
  link_message(integer s, integer n, string m, key id) {
    if (m == "read") vel = llList2Vector(llGetObjectDetails(llGetOwner(), [OBJECT_VELOCITY]), 0);
    else llOwnerSay(m);
  }
  touch_start(integer n) { touched = llDetectedVel(0); }
}
`

async function fixture() {
  const { rlva } = await loadRlvPair({ source: READER })
  const { world, avatar, script } = rlva
  script.start()
  avatar.position = { x: 128, y: 128, z: 22 }
  const seat = await loadLinkset({ world, region: avatar.region, owner: avatar.key, position: { x: 129, y: 128, z: 22 }, prims: [{}] })
  const linkset = script.host.linkset!
  const read = (): Vector => {
    script.fire('link_message', { sender_num: 1, num: 0, str: 'read', id: NULL_KEY })
    linkset.settle([script])
    return script.global('vel') as Vector
  }
  const say = (command: string) => {
    script.fire('link_message', { sender_num: 1, num: 0, str: command, id: NULL_KEY })
    linkset.advanceTime(350)
  }
  return { ...rlva, seat: seat.linkset.prims[0]!, read, say, linkset }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

const sits: [string, (f: Fixture) => Promise<void> | void][] = [
  ['a viewer sit on an object', f => { expect(f.world.userSitAvatar(f.avatar, f.seat)).toBe(true) }],
  ['a simulator sit on an object', f => { expect(f.world.sitAvatar(f.avatar, f.seat)).toBe(true) }],
  ['llSitOnLink', async f => {
    const { scripts } = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key, position: { x: 127, y: 128, z: 22 },
      prims: [{ scripts: [{ name: 'xp', experience: new Experience({ agents: [f.avatar.key] }), source: { source:
        'integer result; default { state_entry() { llSitTarget(<0, 0, 0.5>, ZERO_ROTATION); result = llSitOnLink(llGetOwner(), 1); } }' } }] }] })
    scripts.xp!.start()
    expect(scripts.xp!.global('result')).toBe(1)
  }],
  ['"@sit:<key>=force"', f => { f.say(`@sit:${f.seat.key}=force`) }],
  ['a viewer ground sit', f => { expect(f.world.userSitAvatarOnGround(f.avatar)).toBe(true) }],
  ['a simulator ground sit', f => { f.world.sitAvatarOnGround(f.avatar) }],
  // rezless has no "@sitground=force"; RLVa runs "@sit:<null key>=force" through the same handler.
  ['"@sit:<null key>=force"', f => { f.say(`@sit:${NULL_KEY}=force`) }],
]

describe('a seated avatar reads zero velocity', () => {
  it.each(sits)('after %s, with a velocity the test set', async (_, sit) => {
    const f = await fixture()
    f.avatar.velocity = { ...MOVING }
    await sit(f)
    expect(f.avatar.info & AGENT_SITTING).toBe(AGENT_SITTING)
    expect(f.read()).toEqual(ZERO)
    f.linkset.advanceTime(2000)
    expect(f.read()).toEqual(ZERO)
    f.linkset.touch(0)
    expect(f.script.global('touched')).toEqual(ZERO)
  })

  it.each(sits)('after %s while walking with forward held', async (_, sit) => {
    const f = await fixture()
    f.world.holdKeys(f.avatar, ['forward'])
    f.linkset.advanceTime(1000)
    expect(f.read()).not.toEqual(ZERO)
    await sit(f)
    expect(f.read()).toEqual(ZERO)
    f.linkset.advanceTime(1000)
    expect(f.read()).toEqual(ZERO)
  })
})

// In-world (Aditi, 2026-12-22, LSL Mono): the worn box logged OBJECT_VELOCITY and llGetVel in
// changed(CHANGED_TELEPORT) and every 0.1 s after. Walking at 3.2 m/s, "@tpto" to a spot within
// SLua Tideland read <0, 0, 0> in changed; so did a viewer teleport made while falling at 16 m/s.
// Each arrival 1.6 m above the platform then fell from rest under gravity (z -1.09, -1.95, -3.03 ...)
// and landed, then walked on with forward still held. A teleport to SLua Mesa made while falling
// at 20 m/s arrived at a landing point about 1 m above the ground: the first sample there read
// -4.3 m/s down, a fall from rest rather than the speed it left with, and changed(CHANGED_TELEPORT),
// arriving with the handoff as it landed, read under 0.02 m/s.
// rezless reads zero on arrival and through the "Falling Down" reads after it; it plays the fall
// after a teleport out on fixed timings, without a velocity.
const ATTACHED = `
list seen;
default {
  changed(integer c) { if (c & CHANGED_TELEPORT) seen += [llGetVel(), llList2Vector(llGetObjectDetails(llGetOwner(), [OBJECT_VELOCITY]), 0)]; }
}
`

describe('a teleported avatar reads zero velocity on arrival', () => {
  async function teleporter() {
    const f = await fixture()
    f.world.addRegion('next door', { x: 256, y: 0 })
    const worn = await loadLinkset({ world: f.world, region: f.avatar.region, owner: f.avatar.key, position: f.avatar.position,
      prims: [{ scripts: [{ name: 'worn', source: { source: ATTACHED } }] }] })
    worn.linkset.attachToAvatar(f.avatar.key, 1)
    const script = worn.scripts.worn!
    script.start()
    return { ...f, seen: () => script.global('seen') as Vector[] }
  }

  for (const [where, to] of [['within the region', { x: 100, y: 100, z: 22 }], ['to another region', { x: 356, y: 100, z: 22 }]] as const) {
    it(`${where}, with a velocity the test set`, async () => {
      const f = await teleporter()
      f.avatar.velocity = { ...MOVING }
      expect(f.world.teleportAvatar(f.avatar, to)).toBe(true)
      f.world.advanceTime(1000)
      expect(f.seen()).toEqual([ZERO, ZERO])
    })

    // Across regions the keys come up first: changed comes with the handoff, and in rezless keys
    // still held would have walked the avatar on by then.
    it(`${where}, ${to.x > 256 ? 'just after walking' : 'while walking with forward held'}`, async () => {
      const f = await teleporter()
      f.world.holdKeys(f.avatar, ['forward'])
      f.world.advanceTime(1000)
      expect(f.avatar.velocity).not.toEqual(ZERO)
      if (to.x > 256) f.world.releaseKeys(f.avatar)
      expect(f.world.teleportAvatar(f.avatar, to)).toBe(true)
      f.world.advanceTime(1000)
      expect(f.seen()).toEqual([ZERO, ZERO])
    })
  }
})
