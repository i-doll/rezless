import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Script } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlStartAnimation
// https://wiki.secondlife.com/wiki/LlGetAnimationList
// https://wiki.secondlife.com/wiki/LlDetachFromAvatar
// In-world: a rezzed logger read llGetAnimationList(owner) every 0.05 s while worn or rezzed
// probes, one script each in LSL Mono and in SLua, started the looped built-in sleep or the
// one-shot dance1 on their owner, then detached with llDetachFromAvatar or with the viewer's
// detach (`@detachme=force`), or were deleted with llDie or taken. Each probe said what
// llGetAnimationList held in its attach(NULL_KEY). Two runs of each case (Aditi beta grid,
// SLua Tideland, Firestorm RLVa 2.4.2, 2026-12-21).

const OWNER = '00000000-0000-4000-8000-000000000981'
const OTHER = '00000000-0000-4000-8000-000000000982'
const SLEEP = 'f2bed5f9-9d44-39af-b0cd-257b2a17fe40'
const DANCE1 = 'b68a3d7c-de9e-fc87-eec8-543d787e5b0d'
const STAND = '2408fe9e-df1d-1d7d-f4ff-1384fa7b350f'
const WALK = '6ed24bd8-91aa-4b12-ccc7-c97c857ab4e0'

const LSL = `
list got;
string onDetach;
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TRIGGER_ANIMATION | PERMISSION_ATTACH * (llGetAttached() != 0)); }
  attach(key id) { if (id == NULL_KEY) { got = llGetAnimationList(llGetOwner()); if (onDetach != "") llStartAnimation(onDetach); } }
  link_message(integer s, integer n, string m, key id) {
    if (m == "detach") llDetachFromAvatar();
    else if (m == "rlv") llOwnerSay("@detachme=force");
    else if (m == "die") llDie();
    else if (m == "stop") llStopAnimation("sleep");
    else if (llGetSubString(m, 0, 4) == "other") llRequestPermissions((key)llGetSubString(m, 6, -1), PERMISSION_TRIGGER_ANIMATION);
    else llStartAnimation(m);
  }
}`

const SLUA = `
got = {}
ll.RequestPermissions(ll.GetOwner(), bit32.bor(PERMISSION_TRIGGER_ANIMATION, if ll.GetAttached() ~= 0 then PERMISSION_ATTACH else 0))
LLEvents:on("attach", function(id)
  if id == NULL_KEY then got = ll.GetAnimationList(ll.GetOwner()) end
end)
LLEvents:on("link_message", function(s, n, m, id)
  if m == "detach" then ll.DetachFromAvatar() else ll.StartAnimation(m) end
end)`

async function fixture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
  world.addRegion('north', { x: 0, y: 256 }, { ground: 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'wearer', position: { x: 100, y: 100, z: 23 } })
  const logger = (await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 101, y: 100, z: 23 },
    prims: [{ scripts: [{ name: 'logger', source: { source: 'default { state_entry() { } }' } }] }] })).scripts.logger!
  logger.start()
  /** An object with one animating script, worn at `point` or left rezzed. */
  const object = async (opts: { point?: number, slua?: boolean } = {}) => {
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 102, y: 100, z: 23 },
      prims: [{ scripts: [opts.slua ? { name: 'anim', language: 'slua', source: { source: SLUA } } : { name: 'anim', source: { source: LSL } }] }] })
    if (opts.point !== undefined) linkset.attachToAvatar(OWNER, opts.point)
    const script = scripts.anim!
    script.start()
    linkset.advanceTime(100)
    if (opts.point === undefined) script.grantPermissions()
    return { linkset, script }
  }
  const send = (script: Script, m: string) => script.fire('link_message', { sender_num: 0, num: 0, str: m, id: OWNER })
  const playing = () => logger.getPlayingAnimations(OWNER)
  const wait = (ms: number) => logger.linkset.advanceTime(ms)
  return { world, avatar, logger, object, send, playing, wait }
}

describe('animations a worn object started', () => {
  // In-world: sleep and dance1 left the list 0.2-0.3 s after the detach, dance1 about 2 s before
  // it would have ended by itself; the wearer's stand stayed (LSL and SLua, two runs each).
  it('stop after the object detaches with llDetachFromAvatar', async () => {
    const f = await fixture()
    const { script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.send(script, 'dance1')
    f.wait(100)
    expect(f.playing()).toEqual([STAND, DANCE1, SLEEP].sort())
    f.send(script, 'detach')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  it('stop after an SLua object detaches', async () => {
    const f = await fixture()
    const { script } = await f.object({ point: 6, slua: true })
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.playing()).toContain(SLEEP)
    f.send(script, 'detach')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  // In-world: the stop came 0.2-0.3 s after attach(NULL_KEY); pinned at 250 ms.
  it('still play for a moment after the detach', async () => {
    const f = await fixture()
    const { linkset, script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.wait(100)
    linkset.detachFromAvatar()
    f.wait(200)
    expect(f.playing()).toContain(SLEEP)
    f.wait(100)
    expect(f.playing()).not.toContain(SLEEP)
  })

  it('keep an animation the object starts again when it is worn back before they stop', async () => {
    const f = await fixture()
    const { linkset, script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.send(script, 'dance1')
    f.wait(100)
    linkset.detachFromAvatar()
    f.wait(50)
    linkset.attachToAvatar(OWNER, 6)
    f.wait(50)
    f.send(script, 'sleep')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND, SLEEP].sort())
  })

  // In-world: a worn probe whose attach(NULL_KEY) started sleep detached with nothing playing; sleep
  // started then and was still playing 18 s later. When the probe had started sleep before the
  // detach, the same handler didn't keep it: it left the list about 0.3 s later (LSL twice, SLua once
  // each).
  it('leave an animation the detaching script starts in its attach(NULL_KEY)', async () => {
    const f = await fixture()
    const { script } = await f.object({ point: 6 })
    script.setGlobal('onDetach', 'sleep')
    f.send(script, 'detach')
    f.wait(1000)
    expect(f.playing()).toContain(SLEEP)
  })

  it('stop an animation the detaching script starts again in its attach(NULL_KEY)', async () => {
    const f = await fixture()
    const { script } = await f.object({ point: 6 })
    script.setGlobal('onDetach', 'sleep')
    f.send(script, 'sleep')
    f.wait(100)
    f.send(script, 'detach')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  // In-world: every probe's attach(NULL_KEY) still read the animation it had started (LSL and SLua).
  it('are still listed in the detaching script\'s attach(NULL_KEY)', async () => {
    for (const slua of [false, true]) {
      const f = await fixture()
      const { script } = await f.object({ point: 6, slua })
      f.send(script, 'sleep')
      f.wait(100)
      f.send(script, 'detach')
      f.wait(1000)
      expect(script.global('got')).toContain(SLEEP)
    }
  })

  // In-world: `@detachme=force` and llDetachFromAvatar stopped the animations the same way.
  it('stop after the viewer detaches the object', async () => {
    const f = await fixture()
    const { linkset, script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.wait(100)
    linkset.detachFromAvatar()
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  // In-world: two worn probes both started sleep. Whichever detached, the one that started it
  // first or last, sleep left the list 0.3 s later, though the other probe was still worn.
  it('stop when either of two objects that started the same animation detaches', async () => {
    for (const first of [0, 1]) {
      const f = await fixture()
      const objects = [await f.object({ point: 5 }), await f.object({ point: 6 })]
      f.send(objects[first]!.script, 'sleep')
      f.send(objects[1 - first]!.script, 'sleep')
      f.wait(100)
      objects[0]!.linkset.detachFromAvatar()
      f.wait(1000)
      expect(f.playing()).toEqual([STAND])
    }
  })

  it('leave the animations other objects started', async () => {
    const f = await fixture()
    const a = await f.object({ point: 5 })
    const b = await f.object({ point: 6 })
    f.send(a.script, 'sleep')
    f.send(b.script, 'dance1')
    f.wait(100)
    a.linkset.detachFromAvatar()
    f.wait(500)
    expect(f.playing()).toEqual([STAND, DANCE1].sort())
  })

  it('leave an animation the object stopped and another object started again', async () => {
    const f = await fixture()
    const a = await f.object({ point: 5 })
    const b = await f.object({ point: 6 })
    f.send(a.script, 'sleep')
    f.send(a.script, 'stop')
    f.send(b.script, 'sleep')
    f.wait(100)
    a.linkset.detachFromAvatar()
    f.wait(1000)
    expect(f.playing()).toContain(SLEEP)
  })

  it('leave an animation that stopped by itself and another object started again', async () => {
    const f = await fixture()
    const a = await f.object({ point: 5 })
    const b = await f.object({ point: 6 })
    f.send(a.script, 'stand')
    f.logger.setAnimationState(OWNER, 'Walking')
    f.send(b.script, 'stand')
    f.wait(100)
    a.linkset.detachFromAvatar()
    f.wait(1000)
    expect(f.playing()).toEqual([STAND, WALK].sort())
  })

  it('stop 250 ms after the last of two quick detaches when the object started it again in between', async () => {
    const f = await fixture()
    const { linkset, script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.wait(100)
    linkset.detachFromAvatar()
    f.wait(50)
    linkset.attachToAvatar(OWNER, 6)
    f.wait(50)
    f.send(script, 'sleep')
    linkset.detachFromAvatar()
    f.wait(200)
    expect(f.playing()).toContain(SLEEP)
    f.wait(100)
    expect(f.playing()).not.toContain(SLEEP)
  })

  it('leave an animation another object stopped and started again before they stop', async () => {
    const f = await fixture()
    const a = await f.object({ point: 5 })
    const b = await f.object({ point: 6 })
    f.send(a.script, 'sleep')
    f.wait(100)
    a.linkset.detachFromAvatar()
    f.wait(50)
    f.send(b.script, 'stop')
    f.send(b.script, 'sleep')
    f.wait(1000)
    expect(f.playing()).toContain(SLEEP)
  })

  it('leave a one-shot that ended by itself and another object started again', async () => {
    const f = await fixture()
    const a = await f.object({ point: 5 })
    const b = await f.object({ point: 6 })
    f.send(a.script, 'dance1')
    f.wait(30_000)
    f.send(b.script, 'dance1')
    a.linkset.detachFromAvatar()
    f.wait(1000)
    expect(f.playing()).toContain(DANCE1)
  })

  // In-world: fivebot wore a probe that took PERMISSION_TRIGGER_ANIMATION from i doll and started
  // sleep on i doll; a logger of i doll's read i doll's list. Detached with `@detachme=force`, sleep left
  // i doll's list about 0.26 s after the probe's attach(NULL_KEY), as on the wearer (LSL and SLua).
  it('stop on another avatar the object animated when it detaches', async () => {
    const f = await fixture()
    f.world.addAvatar({ region: 'home', key: OTHER, username: 'other', position: { x: 103, y: 100, z: 23 } })
    const { linkset, script } = await f.object({ point: 6 })
    f.send(script, `other ${OTHER}`)
    script.grantPermissions()
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.logger.getPlayingAnimations(OTHER)).toContain(SLEEP)
    linkset.detachFromAvatar()
    f.wait(1000)
    expect(f.logger.getPlayingAnimations(OTHER)).not.toContain(SLEEP)
  })

  // In-world: the same probe started sleep on i doll, then fivebot's viewer quit. Sleep left i doll's
  // list once fivebot had logged off (LSL and SLua). The logoff's own length isn't modelled.
  it('stop on another avatar when the wearer logs off', async () => {
    const f = await fixture()
    f.world.addAvatar({ region: 'home', key: OTHER, username: 'other', position: { x: 103, y: 100, z: 23 } })
    const { script } = await f.object({ point: 6 })
    f.send(script, `other ${OTHER}`)
    script.grantPermissions()
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.logger.getPlayingAnimations(OTHER)).toContain(SLEEP)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    f.wait(1000)
    expect(f.logger.getPlayingAnimations(OTHER)).not.toContain(SLEEP)
  })

  // In-world: after a logout and login the worn probes attached again with their permissions,
  // and llGetAnimationList no longer held what they had started (LSL and SLua, two runs).
  it('are gone after the wearer logs off and on', async () => {
    const f = await fixture()
    const { script } = await f.object({ point: 6 })
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    expect(f.world.logOnAvatar(f.avatar)).toBe(true)
    f.wait(5000)
    expect(f.playing()).not.toContain(SLEEP)
  })
})

describe('animations a rezzed object started', () => {
  // In-world: a rezzed probe with permission from its owner started sleep or dance1, then died;
  // the animation left the list about 0.25 s later (LSL and SLua).
  it('stop after the object dies', async () => {
    const f = await fixture()
    const { script } = await f.object()
    f.send(script, 'sleep')
    f.wait(100)
    f.send(script, 'die')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  // In-world: taking the probe into inventory stopped sleep (LSL and SLua).
  it('stop after the owner takes the object', async () => {
    const f = await fixture()
    const { linkset, script } = await f.object()
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.world.attemptAvatarTake(f.avatar, linkset.prims[0]!).status).toBe('taken')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  it('stop when the object it was linked into dies', async () => {
    const f = await fixture()
    const a = await f.object()
    const b = await f.object()
    f.send(a.script, 'sleep')
    f.wait(100)
    b.linkset.absorb(a.linkset)
    f.send(b.script, 'die')
    f.wait(1000)
    expect(f.playing()).toEqual([STAND])
  })

  it('keep playing when the root it was unlinked from dies', async () => {
    const f = await fixture()
    const a = await f.object()
    const b = await f.object()
    f.send(a.script, 'sleep')
    f.wait(100)
    b.linkset.absorb(a.linkset)
    b.linkset.breakOff(a.script.host)
    f.send(b.script, 'die')
    f.wait(1000)
    expect(f.playing()).toContain(SLEEP)
  })

  // In-world: the owner teleported about 1970 m away inside the region and back; sleep stayed
  // in the list throughout, and the probe still listed it (LSL and SLua).
  // In-world: with sleep from a rezzed probe, the owner teleported into the neighbouring region and
  // back, three runs (LSL twice, SLua once). The owner's worn reader listed sleep there in two runs, and the
  // probe listed it after the return in two; one run lost it after about 80 s away, another listed
  // nothing in the neighbour and sleep again at home. With no stop seen on leaving, the animation
  // goes along with the avatar, as before.
  it('keep playing after the avatar leaves the region and comes back', async () => {
    const f = await fixture()
    const { script } = await f.object()
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.world.teleportAvatar(f.avatar, { x: 128, y: 384, z: 30 })).toBe(true)
    f.wait(5000)
    expect(f.world.teleportAvatar(f.avatar, { x: 100, y: 100, z: 23 })).toBe(true)
    f.wait(5000)
    expect(f.playing()).toContain(SLEEP)
  })

  it('keep playing while the avatar is far from the object in the region', async () => {
    const f = await fixture()
    const { script } = await f.object()
    f.send(script, 'sleep')
    f.wait(100)
    expect(f.world.teleportAvatar(f.avatar, { x: 10, y: 200, z: 2000 })).toBe(true)
    f.wait(5000)
    expect(f.playing()).toContain(SLEEP)
  })
})
