import { describe, expect, it } from 'vitest'
import {
  AGENT_ALWAYS_RUN, AGENT_CROUCHING, AGENT_FLYING, AGENT_IN_AIR, AGENT_WALKING, CONTROL_BACK, CONTROL_DOWN, CONTROL_FWD,
  CONTROL_LEFT, CONTROL_RIGHT, CONTROL_ROT_LEFT, CONTROL_ROT_RIGHT, CONTROL_UP, NULL_KEY, STATUS_PHANTOM, loadLinkset, loadRlvPair, World,
} from '../src/index.js'
import type { MovementKey, Script, Vector } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetAnimation
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
// https://wiki.secondlife.com/wiki/LlGetVel
// https://wiki.secondlife.com/wiki/LlGetAccel
// https://wiki.secondlife.com/wiki/LlTakeControls
// https://wiki.secondlife.com/wiki/Control
// In-world: SLua Tideland on the Aditi beta grid (2026-12-21), on flat ground 22.06 m high with
// water at 20 m. The avatar (llGetAgentSize <0.45, 0.6, 1.65>) wore a box on the chest whose
// script, in LSL (Mono) and in SLua, logged llGetAnimation, llGetAgentInfo, llGetPos, llGetVel,
// llGetRot and llGetAccel against the avatar's OBJECT_POS, OBJECT_VELOCITY and OBJECT_ROT on a
// 0.01 s timer, and took every movement control with accept and pass_on TRUE to log each
// control edge. The viewer held the keys; flying was switched on and off with RLV's fly command.
// Each sequence ran twice, in LSL and SLua, unless a test says otherwise.

const OWNER = '00000000-0000-4000-8000-000000000972'
const GROUND = 22.975
const v = (x: number, y: number, z: number) => ({ x, y, z })

const READER = `
list snap;
list got;
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TAKE_CONTROLS); }
  run_time_permissions(integer p) {
    if (p & PERMISSION_TAKE_CONTROLS) llTakeControls(${CONTROL_FWD | CONTROL_BACK | CONTROL_LEFT | CONTROL_RIGHT | CONTROL_ROT_LEFT | CONTROL_ROT_RIGHT | CONTROL_UP | CONTROL_DOWN}, TRUE, PASS);
  }
  link_message(integer s, integer n, string m, key id) {
    if (m == "release") { llReleaseControls(); return; }
    key o = llGetOwner();
    snap = [llGetAnimation(o), llGetAgentInfo(o), llGetPos(), llGetVel(), llGetAccel(),
      llList2Vector(llGetObjectDetails(o, [OBJECT_VELOCITY]), 0)];
  }
  control(key id, integer level, integer edge) { got += [level, edge]; }
  moving_start() { got += ["ms " + (string)llGetTime()]; }
  moving_end() { got += ["me " + (string)llGetTime()]; }
}
`

async function fixture(opts: { passOn?: boolean, ground?: number | ((x: number, y: number) => number), water?: number, position?: Vector } = {}) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: opts.ground ?? 22, water: opts.water ?? 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: opts.position ?? v(100, 100, GROUND) })
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(100, 101, GROUND),
    prims: [{ scripts: [{ name: 'reader', source: { source: READER.replace('PASS', opts.passOn === false ? 'FALSE' : 'TRUE') } }] }],
  })
  linkset.attachToAvatar(OWNER, 1)
  const script = scripts.reader!
  script.start()
  linkset.advanceTime(100)
  script.setGlobal('got', [])
  const start = world.clock.now
  /** Advance to `ms` after the fixture was ready. */
  const at = (ms: number) => linkset.advanceTime(start + ms - world.clock.now)
  const after = (ms: number) => linkset.advanceTime(ms)
  const tell = (str: string) => { script.fire('link_message', { sender_num: 1, num: 0, str, id: NULL_KEY }); linkset.settle([script]) }
  const read = () => {
    script.fire('link_message', { sender_num: 1, num: 0, str: 'read', id: NULL_KEY })
    linkset.settle([script])
    const [anim, info, pos, vel, accel, ownerVel] = script.global('snap') as [string, number, Vector, Vector, Vector, Vector]
    return { anim, info, pos, vel, accel, ownerVel }
  }
  const hold = (...keys: MovementKey[]) => world.holdKeys(avatar, keys)
  const release = (...keys: MovementKey[]) => world.releaseKeys(avatar, keys.length ? keys : undefined)
  return { world, avatar, linkset, script, at, after, read, tell, hold, release, start }
}

const got = (script: Script) => script.global('got') as unknown[]
const controls = (script: Script) => got(script).filter(x => typeof x === 'number') as number[]

describe('walking by held keys', () => {
  // In-world: forward held 3 s -> "Walking" with AGENT_WALKING and llGetVel -3.20 (the avatar faced
  // west) one frame after the key went down, a steady 3.2 m/s; on release the speed fell
  // (-2.16 at 0.11 s) and the avatar read "Standing", at rest, 0.38-0.47 s later, about 0.67 m on.
  it('walks forward at 3.2 m/s and stops 0.42 s after the key comes up', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(25)
    let r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.info & AGENT_WALKING).toBe(AGENT_WALKING)
    expect(r.vel.x).toBeCloseTo(3.2, 5)
    f.at(1000)
    expect(f.read().pos.x).toBeCloseTo(103.2, 1)
    f.release()
    f.at(1110)
    r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.vel.x).toBeGreaterThan(1.5)
    expect(r.vel.x).toBeLessThan(3.2)
    f.at(1450)
    r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & AGENT_WALKING).toBe(0)
    expect(r.vel).toEqual(v(0, 0, 0))
    expect(r.pos.x).toBeCloseTo(103.2 + 0.67, 1)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
  })

  // In-world: back held 2 s and left and right held 1.5 s each -> "Walking" at 3.2 m/s behind the
  // avatar and to its left and right, and "Standing" 0.40-0.46 s after release.
  it('walks back and sideways at the same speed, relative to where the avatar faces', async () => {
    const f = await fixture()
    // Facing north: forward is +y, left is -x.
    f.avatar.rotation = { x: 0, y: 0, z: Math.SQRT1_2, s: Math.SQRT1_2 }
    for (const [key, x, y] of [['back', 0, -3.2], ['left', -3.2, 0], ['right', 3.2, 0]] as const) {
      f.hold(key)
      f.after(50)
      const r = f.read()
      expect(r.anim).toBe('Walking')
      expect(r.vel.x).toBeCloseTo(x, 4)
      expect(r.vel.y).toBeCloseTo(y, 4)
      f.release()
      f.after(445)
      expect(f.read().anim).toBe('Standing')
    }
  })

  // In-world: the stop reads "Walking" with AGENT_WALKING until it rests, and llGetVel in the
  // attachment always equalled the avatar's OBJECT_VELOCITY; llGetAccel read zero throughout.
  // In-world: forward and left held 2 s -> llGetVel <-2.26, -2.26, 0> facing west, 3.2 m/s in all;
  // back and right the opposite.
  it('walks diagonally at the same speed', async () => {
    const f = await fixture()
    f.hold('forward', 'left')
    f.at(50)
    const r = f.read()
    expect(r.vel.x).toBeCloseTo(2.263, 3)
    expect(r.vel.y).toBeCloseTo(2.263, 3)
  })

  it('gives a worn object its wearer\'s velocity and no acceleration', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(30)
    let r = f.read()
    expect(r.vel).toEqual(r.ownerVel)
    expect(r.accel).toEqual(v(0, 0, 0))
    f.release()
    f.at(200)
    r = f.read()
    expect(r.vel.x).toBeGreaterThan(0)
    expect(r.vel).toEqual(r.ownerVel)
    expect(r.accel).toEqual(v(0, 0, 0))
  })

  // In-world: always run on -> AGENT_ALWAYS_RUN at once; forward held 2 s -> "Walking" with
  // AGENT_WALKING at 5.13 m/s, "Running" 0.24-0.26 s after the press; on release "Walking" while
  // it slowed and "Standing" 0.40-0.42 s later.
  it('runs at 5.13 m/s with always-run on', async () => {
    const f = await fixture()
    expect(f.world.attemptAvatarMovement(f.avatar, 'alwaysrun').allowed).toBe(true)
    f.hold('forward')
    f.at(100)
    let r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.info & (AGENT_WALKING | AGENT_ALWAYS_RUN)).toBe(AGENT_WALKING | AGENT_ALWAYS_RUN)
    expect(r.vel.x).toBeCloseTo(5.13, 4)
    f.at(300)
    expect(f.read().anim).toBe('Running')
    f.at(2000)
    f.release()
    f.after(100)
    expect(f.read().anim).toBe('Walking')
    f.after(400)
    expect(f.read().anim).toBe('Standing')
  })

  // In-world: turn left held 2 s -> the avatar's rotation began to change 0.6-0.65 s after the
  // press, at about 90°/s, and stopped 0.5 s after the release, 170-171° on; "Turning Left" from
  // 0.66-0.89 s after the press to 0.20-0.22 s after the release. Turn right held 1 s -> 80° the
  // other way, "Turning Right" from 0.86-0.89 s to 0.24-0.27 s after the release.
  it('turns at 90°/s, as scripts see it a little late', async () => {
    const f = await fixture()
    const heading = () => {
      const q = f.avatar.rotation
      return Math.atan2(2 * (q.s * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z)) * 180 / Math.PI
    }
    f.hold('turnLeft')
    f.at(550)
    expect(heading()).toBe(0)
    expect(f.read().anim).toBe('Standing')
    f.at(800)
    expect(f.read().anim).toBe('Turning Left')
    f.at(2000)
    f.release()
    f.at(2150)
    expect(f.read().anim).toBe('Turning Left')
    f.at(2300)
    expect(f.read().anim).toBe('Standing')
    f.at(3000)
    expect(heading()).toBeCloseTo(171, 0)
    f.hold('turnRight')
    f.at(4000)
    f.release()
    f.at(5000)
    expect(heading()).toBeCloseTo(171 - 81, 0)
    expect(f.read().anim).toBe('Standing')
  })

  it('walks the way it has turned', async () => {
    const f = await fixture()
    f.hold('turnLeft')
    f.at(1100)
    f.release()
    f.at(2000)
    f.hold('forward')
    f.after(500)
    const r = f.read()
    expect(r.vel.x).toBeCloseTo(0, 1)
    expect(r.vel.y).toBeCloseTo(3.2, 1)
  })

  it('gives a worn object a still wearer\'s zero velocity, whatever its own physics says', async () => {
    const f = await fixture()
    f.linkset.prims[0]!.physics.velocity = v(1, 2, 3)
    expect(f.read().vel).toEqual(v(0, 0, 0))
  })

  it('follows the ground it walks over', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: (x: number) => 22 + x / 10 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: v(100, 100, 32.975) })
    world.holdKeys(avatar, ['forward'])
    const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{}] })
    linkset.advanceTime(1000)
    expect(avatar.position.x).toBeCloseTo(103.2, 1)
    expect(avatar.position.z).toBeCloseTo(22 + avatar.position.x / 10 + 0.975, 3)
  })

  it('keeps the height of an avatar standing above the ground', async () => {
    const f = await fixture({ position: v(100, 100, 1999) })
    f.hold('forward')
    f.at(1000)
    expect(f.read().pos.z).toBe(1999)
  })

  // In-world: a fall that ended on the sea floor, 0.92 m above ground about 19 m under the water,
  // read "Standing"; an avatar there walks as on land.
  it('walks under water like on land', async () => {
    const f = await fixture({ ground: 0, water: 20, position: v(100, 100, 0.975) })
    f.hold('forward')
    f.at(500)
    const r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.pos.z).toBeCloseTo(0.975, 5)
  })
})

describe('settling after a walk back or sideways', () => {
  const TURNLEFT = '56e0ba0d-4a9f-7f27-6117-32f2ebbf6135'
  const heading = (avatar: { rotation: { x: number, y: number, z: number, s: number } }) => {
    const q = avatar.rotation
    return Math.atan2(2 * (q.s * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z)) * 180 / Math.PI
  }

  // In-world (2026-12-21, LSL and SLua loggers worn together, no AO, logging every frame): back
  // held 2 s, 17 runs -> on release "Walking" while it slowed and "Standing" 0.42-0.49 s after
  // the release; then "Turning Left" or "Turning Right" with turnleft or turnright playing in place
  // of the stand, from 0.60-0.62 s after the release for 0.75-0.80 s, then "Standing". The flags
  // read no AGENT_WALKING through it and the avatar stayed put, its heading moving 1.9-3.7° in the
  // first 0.1-0.2 s of the window. Of 17 back runs over two sessions ten read Left, five Right and
  // two both, one after the other, with nothing logged telling them apart; the
  // issue's runs read Left. rezless always shows "Turning Left" and keeps the heading.
  it('reads "Turning Left" for 0.8 s once a back-walk has stopped', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2500)
    const { anim, pos } = f.read()
    expect(anim).toBe('Standing')
    expect(heading(f.avatar)).toBe(0)
    f.at(2650)
    let r = f.read()
    expect(r.anim).toBe('Turning Left')
    expect(r.info & AGENT_WALKING).toBe(0)
    expect(r.vel).toEqual(v(0, 0, 0))
    expect(f.script.getPlayingAnimations(OWNER)).toContain(TURNLEFT)
    expect(heading(f.avatar)).toBe(0)
    f.at(3350)
    r = f.read()
    expect(r.anim).toBe('Turning Left')
    expect(r.pos).toEqual(pos)
    f.at(3450)
    expect(f.read().anim).toBe('Standing')
    expect(f.script.getPlayingAnimations(OWNER)).not.toContain(TURNLEFT)
    expect(heading(f.avatar)).toBe(0)
  })

  // In-world: a side key turns the other way, every time. Left held 2 s (four runs), and forward
  // and left (two runs), read "Turning Right" and turned 0.9-2.8° clockwise; right (three runs)
  // and forward and right (two) read "Turning Left", right turning 1.9-3.2° anticlockwise and
  // forward and right keeping its heading in both runs. The
  // window began as the slow-down ended, after "Standing" for 0-2 frames, and lasted 0.58-0.67 s
  // after a side walk and 0.36-0.44 s after a forward diagonal. Back and left (one run) read
  // "Turning Right" and back and right (one run) "Turning Left" straight after the slow-down, for
  // 0.84-0.85 s. Back with always-run on and down and back (one run each) settled as back alone
  // does, always-run keeping AGENT_ALWAYS_RUN. Forward alone (three runs) showed no window.
  // rezless keeps the heading through every window.
  it('settles by the keys the walk used', async () => {
    for (const [keys, state, from, until] of [
      [['left'], 'Turning Right', 520, 1100],
      [['right'], 'Turning Left', 520, 1100],
      [['forward', 'left'], 'Turning Right', 520, 850],
      [['forward', 'right'], 'Turning Left', 520, 850],
      [['back', 'left'], 'Turning Right', 450, 1250],
      [['back', 'right'], 'Turning Left', 450, 1250],
      [['down', 'back'], 'Turning Left', 650, 1350],
    ] as [MovementKey[], 'Turning Left' | 'Turning Right', number, number][]) {
      const f = await fixture()
      f.hold(...keys)
      f.at(2000)
      f.release()
      f.at(2400)
      expect(f.read().anim, keys.join('+')).not.toMatch(/^Turning/)
      f.at(2000 + from)
      expect(f.read().anim, keys.join('+')).toBe(state)
      expect(heading(f.avatar), keys.join('+')).toBe(0)
      f.at(2000 + until)
      expect(f.read().anim, keys.join('+')).toBe(state)
      f.at(2000 + until + 200)
      expect(f.read().anim, keys.join('+')).toBe('Standing')
    }
    const f = await fixture()
    expect(f.world.attemptAvatarMovement(f.avatar, 'alwaysrun').allowed).toBe(true)
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2800)
    const r = f.read()
    expect(r.anim).toBe('Turning Left')
    expect(r.info & AGENT_ALWAYS_RUN).toBe(AGENT_ALWAYS_RUN)
  })

  it('does not settle after a forward walk or a flight', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(2000)
    f.release()
    for (const ms of [2500, 2800, 3200]) {
      f.at(ms)
      expect(f.read().anim).toBe('Standing')
    }
    expect(heading(f.avatar)).toBe(0)
    f.world.setFlying(f.avatar, true)
    f.at(5000)
    f.hold('back')
    f.at(7000)
    f.release()
    f.at(12000)
    expect(f.read().anim).toBe('Hovering')
    expect(heading(f.avatar)).toBe(0)
  })

  // In-world: with every movement control taken (accept and pass_on TRUE), two runs -> the back
  // press and release edges only; no control event during the window.
  it('sends no control event during the window', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(1000)
    f.release()
    f.at(1100)
    const before = controls(f.script).length
    f.at(1800)
    expect(f.read().anim).toBe('Turning Left')
    f.at(3000)
    expect(controls(f.script).length).toBe(before)
  })

  // In-world: back pressed again 0.2 s into the window -> "Walking" at once; the window that
  // followed that walk ended as any other.
  it('ends the window when a key goes down', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2800)
    expect(f.read().anim).toBe('Turning Left')
    f.hold('back')
    f.at(2850)
    expect(f.read().anim).toBe('Walking')
    f.release()
    f.at(3500)
    expect(f.read().anim).toBe('Turning Left')
    f.at(4400)
    expect(f.read().anim).toBe('Standing')
    expect(heading(f.avatar)).toBe(0)
    f.hold('back')
    f.at(5000)
    f.release()
    f.at(5500)
    f.hold('turnLeft')
    f.at(5650)
    expect(f.read().anim).toBe('Standing')
    expect(heading(f.avatar)).toBe(0)
  })

  it('gives way to a flight, a held turning key and a teleport', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2800)
    expect(f.read().anim).toBe('Turning Left')
    f.world.setFlying(f.avatar, true)
    f.after(100)
    expect(f.read().anim).toBe('Hovering Up')
    f.after(2000)
    expect(f.read().anim).toBe('Hovering')

    const g = await fixture()
    g.hold('back', 'turnRight')
    g.at(1000)
    g.release('back')
    g.at(1800)
    expect(g.read().anim).toBe('Turning Right')
    expect(heading(g.avatar)).toBeCloseTo(-109.26, 1)

    const h = await fixture()
    h.hold('back')
    h.at(2000)
    h.release()
    h.at(2300)
    h.world.relocateAvatar(h.avatar, 'home', v(120, 100, GROUND))
    h.after(1500)
    expect(h.read().anim).toBe('Standing')
    expect(heading(h.avatar)).toBe(0)
  })

  it('settles by the keys of the walk that just ended, a jump\'s landing included', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(1000)
    f.release()
    f.at(4000)
    f.hold('forward', 'up')
    f.at(4100)
    f.release('up')
    while (f.read().anim !== 'Walking' || f.world.clock.now < 5000) f.after(1)
    f.release()
    f.after(700)
    for (const ms of [700, 1000, 1300]) {
      expect(f.read().anim, String(ms)).toBe('Standing')
      f.after(300)
    }
  })

  // In-world (two runs): with forward taken by a script with accept TRUE and pass_on FALSE,
  // forward pressed 0.3 s into the window -> the window ran its full 0.78 s and the avatar didn't move.
  it('keeps settling when a key a script took without passing it on goes down', async () => {
    const f = await fixture()
    const { linkset, scripts } = await loadLinkset({
      world: f.world, region: 'home', owner: OWNER, position: v(100, 101, GROUND),
      prims: [{ scripts: [{ name: 'taker', source: { source: `default {
        state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TAKE_CONTROLS); }
        run_time_permissions(integer p) { llTakeControls(CONTROL_FWD, TRUE, FALSE); }
      }` } }] }],
    })
    linkset.attachToAvatar(OWNER, 2)
    scripts.taker!.start()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2800)
    expect(f.read().anim).toBe('Turning Left')
    f.hold('forward')
    f.at(2900)
    expect(f.read().anim).toBe('Turning Left')
  })

  it('lets the window play out before flyAvatar takes off', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2450)
    void f.world.flyAvatar(f.avatar, v(100, 100, 40))
    f.at(3000)
    expect(f.read().anim).toBe('Turning Left')
    f.at(3500)
    expect(f.read().info & AGENT_FLYING).toBe(AGENT_FLYING)
    expect(heading(f.avatar)).toBe(0)
  })

  // In-world (four runs): forward pressed 0.45 s after a back-walk's release, before its window
  // showed -> "Walking" forward with no window first, the heading turning 1.9-2.5° anticlockwise as
  // it set off; after that walk's release "Turning Left" from as it came to rest for 0.20-0.25 s,
  // then "Standing" while the heading drifted back about 2°. rezless keeps the heading throughout.
  it('carries a walk back\'s settling into a forward walk started before it shows', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2450)
    f.hold('forward')
    f.at(2500)
    expect(f.read().anim).toBe('Walking')
    expect(heading(f.avatar)).toBe(0)
    f.at(3100)
    f.release()
    f.at(3480)
    expect(f.read().anim).toBe('Walking')
    f.at(3600)
    expect(f.read().anim).toBe('Turning Left')
    f.at(3900)
    expect(f.read().anim).toBe('Standing')
    expect(heading(f.avatar)).toBe(0)
    // The next forward walk doesn't settle.
    f.hold('forward')
    f.at(4500)
    f.release()
    for (const ms of [4950, 5100, 5300]) {
      f.at(ms)
      expect(f.read().anim).toBe('Standing')
    }
  })

  it('keeps settling when up goes down under an RLV jump restriction', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    const { rlva: fx } = await loadRlvPair({ source })
    const { world, avatar, script } = fx
    script.start()
    script.fire('link_message', { sender_num: 1, num: 0, str: '@jump=n', id: NULL_KEY })
    world.holdKeys(avatar, ['back'])
    script.linkset.advanceTime(2000)
    world.releaseKeys(avatar)
    script.linkset.advanceTime(450)
    world.holdKeys(avatar, ['up'])
    script.linkset.advanceTime(100)
    world.releaseKeys(avatar)
    script.linkset.advanceTime(200)
    expect(world.locomotion(avatar)).toBe('Turning Left')
    expect(heading(avatar)).toBe(0)
    world.holdKeys(avatar, ['up'])
    script.linkset.advanceTime(100)
    world.releaseKeys(avatar)
    expect(world.locomotion(avatar)).toBe('Turning Left')
    script.linkset.advanceTime(1000)
    expect(world.locomotion(avatar)).toBe('Standing')
  })

  it('lets the window play out before a move by goal starts', async () => {
    const f = await fixture()
    f.hold('back')
    f.at(2000)
    f.release()
    f.at(2450)
    expect(f.read().anim).toBe('Standing')
    void f.world.jumpAvatar(f.avatar)
    f.at(3000)
    expect(f.read().anim).toBe('Turning Left')
    f.at(3500)
    expect(f.read().anim).toBe('PreJumping')
  })
})

describe('crouching', () => {
  // In-world: down held 2 s on the ground -> "Crouching" with AGENT_CROUCHING at once, "Standing"
  // at once on release, the avatar never moving.
  it('crouches while down is held', async () => {
    const f = await fixture()
    f.hold('down')
    f.at(20)
    let r = f.read()
    expect(r.anim).toBe('Crouching')
    expect(r.info & AGENT_CROUCHING).toBe(AGENT_CROUCHING)
    expect(r.vel).toEqual(v(0, 0, 0))
    f.release()
    f.at(40)
    r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & AGENT_CROUCHING).toBe(0)
  })

  // In-world (LSL, three runs): down and forward held 2 s -> "Crouching", creeping up to 0.57 m/s,
  // then "CrouchWalking" with AGENT_CROUCHING and AGENT_WALKING at 2.0 m/s 0.69-0.73 s after the
  // keys went down; on release "Walking" without AGENT_CROUCHING, slowing, and "Standing" 0.38-0.42 s later.
  it('creeps, then crouch-walks at 2 m/s', async () => {
    const f = await fixture()
    f.hold('down', 'forward')
    f.at(500)
    let r = f.read()
    expect(r.anim).toBe('Crouching')
    expect(r.vel.x).toBeGreaterThan(0.2)
    expect(r.vel.x).toBeLessThan(0.6)
    f.at(800)
    r = f.read()
    expect(r.anim).toBe('CrouchWalking')
    expect(r.info & (AGENT_CROUCHING | AGENT_WALKING)).toBe(AGENT_CROUCHING | AGENT_WALKING)
    expect(r.vel.x).toBeCloseTo(2, 5)
    f.release()
    f.at(830)
    r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.info & (AGENT_CROUCHING | AGENT_WALKING)).toBe(AGENT_WALKING)
    f.at(1300)
    expect(f.read().anim).toBe('Standing')
  })
})

describe('crouch-walking', () => {
  it('slows to a stop reading "Walking" when down and the direction key come up', async () => {
    const f = await fixture()
    f.hold('down', 'forward')
    f.after(1000)
    expect(f.read().anim).toBe('CrouchWalking')
    f.release()
    f.after(50)
    let r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.info & AGENT_CROUCHING).toBe(0)
    f.after(500)
    r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.vel).toEqual(v(0, 0, 0))
  })
})

describe('jumping', () => {
  // In-world: up tapped on the ground -> "PreJumping" for 0.58-0.78 s, held still; then "Jumping" with AGENT_IN_AIR, rising at 8.85 m/s to 3.93 m above
  // where it stood and landing 1.78-1.80 s later at -8.59 m/s; "Landing" for 0.64-0.69 s; "Standing".
  it('plays the pre-jump, the jump and the landing', async () => {
    const f = await fixture()
    f.hold('up')
    f.at(20)
    expect(f.read().anim).toBe('PreJumping')
    f.release()
    f.at(600)
    let r = f.read()
    expect(r.anim).toBe('PreJumping')
    expect(r.info & AGENT_IN_AIR).toBe(0)
    f.at(700)
    r = f.read()
    expect(r.anim).toBe('Jumping')
    expect(r.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
    expect(r.vel.z).toBeGreaterThan(8)
    f.at(650 + 900)
    expect(f.read().pos.z).toBeCloseTo(GROUND + 3.97, 1)
    f.at(650 + 1760)
    expect(f.read().anim).toBe('Jumping')
    f.at(650 + 1850)
    r = f.read()
    expect(r.anim).toBe('Landing')
    expect(r.info & AGENT_IN_AIR).toBe(0)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
    f.at(650 + 1850 + 600)
    expect(f.read().anim).toBe('Landing')
    f.at(650 + 1850 + 700)
    expect(f.read().anim).toBe('Standing')
  })

  // In-world: up pressed with forward held while walking -> "PreJumping", walking on at 3.2 m/s,
  // then "Jumping" with forward held, the speed rising toward 5 m/s (4.94-4.95 at landing), and
  // "Walking" again within a frame of landing. With no key held during "PreJumping" the avatar
  // kept the 3.2 m/s it had.
  it('jumps while walking and walks on after landing', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(500)
    f.hold('up')
    f.at(520)
    let r = f.read()
    expect(r.anim).toBe('PreJumping')
    expect(r.vel.x).toBeCloseTo(3.2, 5)
    f.release('up')
    f.at(1300)
    r = f.read()
    expect(r.anim).toBe('Jumping')
    f.at(500 + 650 + 1700)
    r = f.read()
    expect(r.anim).toBe('Jumping')
    expect(r.vel.x).toBeGreaterThan(4.8)
    expect(r.vel.x).toBeLessThan(5)
    f.at(500 + 650 + 1850)
    r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.vel.x).toBeCloseTo(3.2, 5)
  })

  it('keeps its speed getting ready to jump with no key held', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(500)
    f.release()
    f.hold('up')
    f.at(600)
    const r = f.read()
    expect(r.anim).toBe('PreJumping')
    expect(r.vel.x).toBeCloseTo(3.2, 5)
  })

  // In-world: up held 2.5 s on the ground -> "PreJumping", AGENT_FLYING 0.51-0.53 s after the
  // press, "Hovering Up" with AGENT_IN_AIR a frame later, climbing to 16 m/s until the release.
  it('flies when up stays held', async () => {
    const f = await fixture()
    f.hold('up')
    f.at(480)
    let r = f.read()
    expect(r.anim).toBe('PreJumping')
    expect(r.info & AGENT_FLYING).toBe(0)
    f.at(560)
    r = f.read()
    expect(r.anim).toBe('Hovering Up')
    expect(r.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(AGENT_FLYING | AGENT_IN_AIR)
    f.at(2500)
    r = f.read()
    expect(r.vel.z).toBeCloseTo(16, 1)
    expect(r.pos.z).toBeGreaterThan(GROUND + 25)
    f.release()
    f.at(3000)
    expect(f.read().anim).toBe('Hovering')
  })
})

describe('flying', () => {
  // In-world: RLV fly on the ground -> AGENT_FLYING, then "Hovering Up" with AGENT_IN_AIR for
  // 0.35-0.40 s, rising, then "Hovering", settling 2.63-2.66 m above where the avatar stood after
  // about 1 s.
  it('takes off from the ground and hovers', async () => {
    const f = await fixture()
    expect(f.world.setFlying(f.avatar, true).allowed).toBe(true)
    f.at(20)
    let r = f.read()
    expect(r.anim).toBe('Hovering Up')
    expect(r.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(AGENT_FLYING | AGENT_IN_AIR)
    f.at(400)
    r = f.read()
    expect(r.anim).toBe('Hovering')
    expect(r.vel.z).toBeGreaterThan(0)
    f.at(1500)
    r = f.read()
    expect(r.pos.z).toBeCloseTo(GROUND + 2.65, 2)
    expect(r.vel).toEqual(v(0, 0, 0))
  })

  // In-world: up held 2 s while hovering -> "Hovering Up" at once, climbing to 16.0 m/s; on release
  // "Hovering", slowing to rest within about 1 s. Down held 1 s -> "Hovering Down", sinking to
  // 22.7 m/s; on release "Hovering", at rest about 1.3 s later.
  it('climbs and sinks while up or down is held', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(2000)
    f.hold('up')
    f.at(2020)
    expect(f.read().anim).toBe('Hovering Up')
    f.at(4000)
    let r = f.read()
    expect(r.vel.z).toBeCloseTo(16, 1)
    f.release()
    f.at(4030)
    expect(f.read().anim).toBe('Hovering')
    f.at(5200)
    r = f.read()
    expect(r.vel).toEqual(v(0, 0, 0))
    const top = r.pos.z
    expect(top).toBeGreaterThan(GROUND + 30)
    f.hold('down')
    f.at(5220)
    expect(f.read().anim).toBe('Hovering Down')
    f.at(6200)
    expect(f.read().vel.z).toBeCloseTo(-23, 0)
    f.release()
    f.at(7600)
    r = f.read()
    expect(r.anim).toBe('Hovering')
    expect(r.vel).toEqual(v(0, 0, 0))
  })

  // In-world: down held while hovering 2.65 m up -> "Hovering Down", at the ground 0.38 s later,
  // then "Landing" without AGENT_FLYING 0.62-0.80 s after the press, for 0.69-0.80 s; "Standing".
  it('lands when down is held at the ground', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('down')
    f.at(1560)
    expect(f.read().anim).toBe('Hovering Down')
    f.at(2300)
    let r = f.read()
    expect(r.anim).toBe('Landing')
    expect(r.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(0)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
    f.at(3000)
    r = f.read()
    expect(r.anim).toBe('Crouching')
    f.release()
    f.after(50)
    expect(f.read().anim).toBe('Standing')
  })

  it('keeps flying at the ground while it flies fast with down held', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('forward')
    f.at(3000)
    f.hold('down')
    f.at(5000)
    const r = f.read()
    expect(r.anim).toBe('Flying')
    expect(r.info & AGENT_FLYING).toBe(AGENT_FLYING)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
  })

  // In-world: forward held 3 s while hovering -> "FlyingSlow", then "Flying" within 0.2 s as the
  // speed passed 9 m/s, reaching 16.0 m/s; back and the side keys the same. On release "Flying"
  // until below about 4 m/s, "FlyingSlow" until below about 2 m/s, then "Hovering".
  it('flies forward at 16 m/s', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('forward')
    f.at(1520)
    expect(f.read().anim).toBe('FlyingSlow')
    f.at(1800)
    expect(f.read().anim).toBe('Flying')
    f.at(4500)
    let r = f.read()
    expect(r.vel.x).toBeCloseTo(16, 1)
    expect(r.info & AGENT_WALKING).toBe(0)
    f.release()
    f.at(4700)
    expect(f.read().anim).toBe('Flying')
    f.at(5050)
    expect(f.read().anim).toBe('FlyingSlow')
    f.at(5300)
    r = f.read()
    expect(r.anim).toBe('Hovering')
    f.at(5600)
    expect(f.read().vel).toEqual(v(0, 0, 0))
  })

  // In-world: RLV fly off while hovering 16.7 m and 40.4 m up -> "Falling Down" with AGENT_IN_AIR
  // and without AGENT_FLYING, falling at about 9.8 m/s per second; at the ground "Standing Up" for
  // 2.67-2.87 s, then "Standing". A jump's 8.6 m/s landing reads "Landing" instead.
  it('falls when flying stops in the air', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('up')
    f.at(2500)
    f.release()
    f.at(4000)
    const height = f.read().pos.z - GROUND
    expect(f.world.setFlying(f.avatar, false).allowed).toBe(true)
    f.at(4020)
    let r = f.read()
    expect(r.anim).toBe('Falling Down')
    expect(r.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(AGENT_IN_AIR)
    const fall = Math.sqrt(2 * height / 9.8) * 1000
    f.at(4000 + fall - 50)
    expect(f.read().anim).toBe('Falling Down')
    f.at(4000 + fall + 50)
    r = f.read()
    expect(r.anim).toBe('Standing Up')
    expect(r.info & AGENT_IN_AIR).toBe(0)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
    f.at(4000 + fall + 2700)
    expect(f.read().anim).toBe('Standing Up')
    f.at(4000 + fall + 2900)
    expect(f.read().anim).toBe('Standing')
  })

  // In-world: a jump's 8.6 m/s landing read "Landing" for 0.64-0.69 s; the 2.65 m fall from a
  // fresh take-off lands slower still.
  it('lands softly from a low fall', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.world.setFlying(f.avatar, false)
    f.at(2300)
    expect(f.read().anim).toBe('Landing')
    f.at(3100)
    expect(f.read().anim).toBe('Standing')
  })

  // In-world: RLV fly off after climbing from the hover -> falls of 2.64 m and 5.55 m (about 7 and
  // 10 m/s at the ground) read "Landing" for 0.64-0.69 s; 8.4-11.1 m (13-15 m/s) read
  // "Soft Landing" for 1.35-1.53 s; 13.7 m (16.4 m/s) read "Soft Landing" once and "Standing Up"
  // once; 18.4-18.8 m (19 m/s) read "Standing Up" for 2.66-2.73 s.
  it('lands "Landing", "Soft Landing" or "Standing Up" by its speed', async () => {
    for (const [height, state, ms] of [[5.5, 'Landing', 650], [10, 'Soft Landing', 1400], [18.5, 'Standing Up', 2800]] as const) {
      // Taking off rises 2.65 m.
      const f = await fixture({ position: v(100, 100, GROUND + height - 2.65) })
      f.world.setFlying(f.avatar, true)
      f.after(2000)
      expect(f.avatar.position.z).toBeCloseTo(GROUND + height, 2)
      f.world.setFlying(f.avatar, false)
      const fall = Math.sqrt(2 * height / 9.8) * 1000
      f.after(fall + 50)
      expect(f.read().anim).toBe(state)
      f.after(ms - 100)
      expect(f.read().anim).toBe(state)
      f.after(150)
      expect(f.read().anim).toBe('Standing')
    }
  })

  // In-world: the falls above, and flight stopped 9 m above a solid box, fell under gravity and
  // landed by their speed. An avatar a test adds already flying has hovered without moving, and
  // falls the same way when flight stops.
  it('falls from where it hovers when it was added flying and flight stops', async () => {
    for (const info of [AGENT_FLYING, AGENT_FLYING | AGENT_IN_AIR]) {
      const world = new World()
      world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
      const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'flyer', position: v(100, 100, GROUND + 10), info })
      const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, position: v(100, 101, GROUND), prims: [{}] })
      world.setFlying(avatar, false)
      linkset.advanceTime(50)
      expect(world.locomotion(avatar)).toBe('Falling Down')
      expect(avatar.info & AGENT_IN_AIR).toBe(AGENT_IN_AIR)
      linkset.advanceTime(Math.sqrt(2 * 10 / 9.8) * 1000)
      expect(world.locomotion(avatar)).toBe('Soft Landing')
      expect(avatar.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(0)
      expect(avatar.position.z).toBeCloseTo(GROUND, 5)
      linkset.advanceTime(1400)
      expect(world.locomotion(avatar)).toBe('Standing')
    }
  })

  it('walks again once it has landed', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.world.setFlying(f.avatar, false)
    f.hold('forward')
    f.at(6000)
    expect(f.read().anim).toBe('Walking')
  })
})

describe('control events from held keys', () => {
  // In-world: each held key gave the taken controls' level and edge: forward 1/1 then 0/1, back
  // 2, left 4, right 8, up 16, down 32, turn left 256 and turn right 512; the existing seat probes
  // counted one 1/0 per agent update while a key stayed down (35 in 1.5 s).
  it('sends the press, one event per agent update, and the release', async () => {
    const f = await fixture()
    f.hold('forward')
    f.at(1500)
    f.release()
    f.at(1600)
    const events = controls(f.script)
    expect(events.slice(0, 2)).toEqual([CONTROL_FWD, CONTROL_FWD])
    expect(events.slice(-2)).toEqual([0, CONTROL_FWD])
    const holds = (events.length - 4) / 2
    expect(holds).toBeGreaterThanOrEqual(34)
    expect(holds).toBeLessThanOrEqual(36)
  })

  it('reports every key by its control bit', async () => {
    const f = await fixture()
    const bits: Array<[MovementKey, number]> = [['forward', CONTROL_FWD], ['back', CONTROL_BACK], ['left', CONTROL_LEFT],
      ['right', CONTROL_RIGHT], ['up', CONTROL_UP], ['down', CONTROL_DOWN], ['turnLeft', CONTROL_ROT_LEFT], ['turnRight', CONTROL_ROT_RIGHT]]
    for (const [key, bit] of bits) {
      f.script.setGlobal('got', [])
      f.hold(key)
      f.after(10)
      f.release()
      f.after(4000)
      expect(controls(f.script)).toEqual([bit, bit, 0, bit])
    }
  })

  it('keeps sendControl for tests that drive controls directly', async () => {
    const f = await fixture()
    f.script.sendControl(CONTROL_BACK)
    f.script.sendControl(0)
    expect(controls(f.script)).toEqual([CONTROL_BACK, CONTROL_BACK, 0, CONTROL_BACK])
    expect(f.avatar.position.x).toBe(100)
  })

  // https://wiki.secondlife.com/wiki/LlTakeControls: with pass_on FALSE the taken controls don't
  // do their normal job.
  it('does not move the avatar on keys a script took without passing them on', async () => {
    const f = await fixture({ passOn: false })
    f.hold('forward')
    f.at(1000)
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.pos.x).toBe(100)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
    expect(controls(f.script).slice(0, 2)).toEqual([CONTROL_FWD, CONTROL_FWD])
  })
})

describe('held keys and the rest of the avatar', () => {
  // In-world (2026-11-24, worn-motion-events): walking forward for 1 s gave moving_start 0.22 s
  // after the key went down and moving_end 0.54 s after it came up.
  it('tells worn objects when the walk starts and ends', async () => {
    const f = await fixture()
    const base = f.script.global('got')
    expect(base).toEqual([])
    f.hold('forward')
    f.at(1000)
    f.release()
    f.at(2000)
    const marks = got(f.script).filter(x => typeof x === 'string') as string[]
    expect(marks.map(m => m.split(' ')[0])).toEqual(['ms', 'me'])
  })

  it('stops walking when the avatar sits down', async () => {
    const f = await fixture()
    const { linkset: seat } = await loadLinkset({ world: f.world, region: 'home', position: v(110, 100, 22.5), prims: [{}] })
    f.hold('forward')
    f.at(300)
    expect(f.world.sitAvatar(f.avatar, seat.prims[0]!)).toBe(true)
    f.at(400)
    const r = f.read()
    expect(r.anim).toBe('Sitting')
    expect(r.info & AGENT_WALKING).toBe(0)
    expect(f.avatar.velocity).toEqual(v(0, 0, 0))
    expect(controls(f.script).length).toBeGreaterThan(4)
  })

  it('leaves setAnimationState to tests that set the state by hand', async () => {
    const f = await fixture()
    f.script.setAnimationState(OWNER, 'Turning Left')
    expect(f.read().anim).toBe('Turning Left')
  })

  it('lists the keys held and rejects unknown ones', async () => {
    const f = await fixture()
    f.hold('forward', 'left')
    expect(f.world.heldKeys(f.avatar)).toEqual(['forward', 'left'])
    f.release('left')
    expect(f.world.heldKeys(f.avatar)).toEqual(['forward'])
    expect(() => f.world.holdKeys(f.avatar, ['jump' as MovementKey])).toThrow(/Unknown movement key/)
  })
})

describe('held keys through sits, teleports and logons', () => {
  it('lands after a flying teleport when flying stops', async () => {
    const f = await fixture()
    f.world.attemptAvatarMovement(f.avatar, 'fly')
    f.world.relocateAvatar(f.avatar, 'home', v(50, 50, 40))
    f.after(100)
    expect(f.read().anim).toBe('Hovering')
    expect(f.world.setFlying(f.avatar, false).allowed).toBe(true)
    f.after(3000)
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(0)
  })

  it('flies by keys after a flying teleport, and falls from there', async () => {
    const f = await fixture()
    f.world.attemptAvatarMovement(f.avatar, 'fly')
    f.world.relocateAvatar(f.avatar, 'home', v(50, 50, 40))
    f.after(100)
    f.hold('forward')
    f.after(1000)
    expect(f.read().anim).toBe('Flying')
    expect(f.avatar.position.x).toBeGreaterThan(55)
    f.release()
    f.after(1500)
    f.world.setFlying(f.avatar, false)
    f.after(20)
    expect(f.read().anim).toBe('Falling Down')
    f.after(5000)
    expect(f.avatar.position.z).toBeCloseTo(GROUND, 5)
  })

  it('falls when flying ends by other means while it flies by keys', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('up')
    f.at(2000)
    f.release()
    f.at(3500)
    expect(f.world.attemptAvatarMovement(f.avatar, 'land').allowed).toBe(true)
    f.after(20)
    expect(f.read().anim).toBe('Falling Down')
    f.after(6000)
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & AGENT_IN_AIR).toBe(0)
    expect(r.pos.z).toBeCloseTo(GROUND, 5)
  })

  it('falls when an RLV restriction stops the flight, and refuses to fly again', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    for (const { world, avatar, script } of Object.values(await loadRlvPair({ source }))) {
      script.start()
      const linkset = script.linkset
      world.setFlying(avatar, true)
      world.holdKeys(avatar, ['up'])
      linkset.advanceTime(1000)
      world.releaseKeys(avatar)
      linkset.advanceTime(1500)
      const top = avatar.position.z
      script.fire('link_message', { sender_num: 1, num: 0, str: '@fly=n', id: NULL_KEY })
      linkset.advanceTime(200)
      expect(avatar.position.z).toBeLessThan(top)
      expect(avatar.info & AGENT_FLYING).toBe(0)
      const refused = world.setFlying(avatar, true)
      expect(refused.allowed).toBe(false)
      expect(refused.reason).toBe('restriction')
      linkset.advanceTime(100)
      expect(avatar.info & AGENT_FLYING).toBe(0)
      expect(avatar.position.z).toBeLessThan(top)
    }
  })

  it('stands the avatar on its feet when it walks out of a teleport landing', async () => {
    const f = await fixture()
    f.world.relocateAvatar(f.avatar, 'home', v(120, 100, GROUND))
    f.after(100)
    f.hold('forward')
    f.after(300)
    f.release()
    f.after(2000)
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & (AGENT_IN_AIR | AGENT_WALKING)).toBe(0)
  })

  it('stops crouching at a teleport', async () => {
    const f = await fixture()
    f.hold('down')
    f.after(300)
    f.world.relocateAvatar(f.avatar, 'home', v(120, 100, GROUND))
    f.release('down')
    f.after(3000)
    const r = f.read()
    expect(r.anim).toBe('Standing')
    expect(r.info & AGENT_CROUCHING).toBe(0)
  })

  it('walks on when the avatar stands with a key held', async () => {
    const f = await fixture()
    f.world.sitAvatarOnGround(f.avatar)
    f.hold('forward')
    f.after(500)
    expect(f.avatar.position.x).toBe(100)
    f.world.standAvatar(f.avatar)
    f.after(1000)
    const r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.pos.x).toBeGreaterThan(102)
  })

  it('walks on after a teleport with a key held', async () => {
    const f = await fixture()
    f.hold('forward')
    f.after(300)
    f.world.relocateAvatar(f.avatar, 'home', v(50, 100, GROUND))
    f.after(1000)
    expect(f.read().anim).toBe('Walking')
    expect(f.avatar.position.x).toBeGreaterThan(52)
  })

  it('lets go of every key when the avatar logs off', async () => {
    const f = await fixture()
    f.hold('forward')
    f.after(300)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    expect(f.world.heldKeys(f.avatar)).toEqual([])
    f.hold('left')
    expect(f.world.heldKeys(f.avatar)).toEqual([])
    f.after(30000)
    const { x, y } = f.avatar.position
    expect(f.world.logOnAvatar(f.avatar)).toBe(true)
    f.hold('left')
    f.after(100)
    expect(Math.hypot(f.avatar.position.x - x, f.avatar.position.y - y)).toBeLessThan(0.5)
    expect(f.world.locomotion(f.avatar)).toBe('Walking')
  })

  it('jumps from sloped ground and lands on the ground', async () => {
    const f = await fixture({ ground: (x: number) => 22 + x / 10, position: v(100, 100, 32.975) })
    f.hold('forward')
    f.after(100)
    f.hold('up')
    f.after(100)
    f.release('up')
    f.after(2900)
    const r = f.read()
    expect(r.anim).toBe('Walking')
    expect(r.pos.z).toBeCloseTo(22 + r.pos.x / 10 + 0.975, 2)
    f.after(1000)
    expect(f.avatar.position.z).toBeCloseTo(22 + f.avatar.position.x / 10 + 0.975, 2)
  })

  it('stops at the region edge', async () => {
    const f = await fixture({ position: v(254, 100, GROUND) })
    f.hold('forward')
    f.after(2000)
    const r = f.read()
    expect(r.pos.x).toBeCloseTo(256, 1)
    expect(r.vel).toEqual(v(0, 0, 0))
  })
})

describe('held keys and other inputs', () => {
  it('leaves a walk where it is when a key already held is held again', () => {
    const walk = () => {
      const world = new World()
      world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
      const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: v(100, 100, GROUND) })
      world.holdKeys(avatar, ['forward'])
      world.advanceTime(1000)
      return { world, avatar }
    }
    const again = walk(), alone = walk()
    const at = again.avatar.position
    again.world.holdKeys(again.avatar, ['forward'])
    expect(again.avatar.position).toEqual(at)
    again.world.releaseKeys(again.avatar, ['back'])
    expect(again.avatar.position).toEqual(at)
    for (const { world } of [again, alone]) world.advanceTime(1000)
    expect(again.avatar.position).toEqual(alone.avatar.position)
  })

  it('tries to fly once for each press of up', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    for (const fx of Object.values(await loadRlvPair({ source }))) {
      const { world, avatar, script } = fx
      script.start()
      script.fire('link_message', { sender_num: 1, num: 0, str: '@fly=n', id: NULL_KEY })
      const before = fx.movementActions.length
      world.holdKeys(avatar, ['up'])
      script.linkset.advanceTime(1000)
      world.releaseKeys(avatar)
      script.linkset.advanceTime(3000)
      expect(fx.movementActions.slice(before).map(t => [t.action, t.allowed])).toEqual([['jump', true], ['fly', false]])
      expect(avatar.info & AGENT_FLYING).toBe(0)
    }
  })

  it('does not jump under an RLV jump restriction', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    const { rlva: fx } = await loadRlvPair({ source })
    const { world, avatar, script } = fx
    script.start()
    script.fire('link_message', { sender_num: 1, num: 0, str: '@jump=n', id: NULL_KEY })
    const z = avatar.position.z
    world.holdKeys(avatar, ['up'])
    script.linkset.advanceTime(100)
    world.releaseKeys(avatar)
    script.linkset.advanceTime(2000)
    expect(avatar.position.z).toBe(z)
    expect(fx.movementActions.at(-1)).toMatchObject({ action: 'jump', allowed: false })
  })

  it('does not finish a turn let go of while seated once the avatar stands', async () => {
    const f = await fixture()
    f.hold('turnLeft')
    f.at(300)
    f.world.sitAvatarOnGround(f.avatar)
    f.at(500)
    f.release()
    f.at(2000)
    f.world.standAvatar(f.avatar)
    f.hold('forward')
    f.after(1500)
    expect(f.avatar.rotation).toEqual({ x: 0, y: 0, z: 0, s: 1 })
  })

  // In-world (worn-motion-events): turning in place gave moving_start and moving_end in every worn prim.
  it('tells worn objects when a turn in place starts and ends', async () => {
    const f = await fixture()
    f.hold('turnLeft')
    f.at(1500)
    f.release()
    f.at(3000)
    const marks = got(f.script).filter(x => typeof x === 'string') as string[]
    expect(marks.map(m => m.split(' ')[0])).toEqual(['ms', 'me'])
  })

  it('flies when up stays held through a sit', async () => {
    const f = await fixture()
    f.hold('up')
    f.at(300)
    f.world.sitAvatarOnGround(f.avatar)
    f.at(1300)
    f.world.standAvatar(f.avatar)
    f.at(4000)
    expect(f.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
  })

  it('flies when up stays held through a teleport', async () => {
    const f = await fixture()
    f.hold('up')
    f.at(300)
    f.world.relocateAvatar(f.avatar, 'home', v(120, 100, GROUND))
    f.at(3000)
    expect(f.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
  })

  it('gets ready to jump once a script lets go of the up key it took', async () => {
    const f = await fixture({ passOn: false })
    f.hold('up')
    f.at(1000)
    expect(f.read().anim).toBe('Standing')
    f.tell('release')
    f.at(1100)
    expect(f.read().anim).toBe('PreJumping')
  })

  // In-world (control-input): with accept FALSE and pass_on FALSE the controls left out of
  // llTakeControls stopped moving the avatar and the ones named in it still moved it.
  it('blocks the controls a script left out when it takes them with accept FALSE and pass_on FALSE', async () => {
    const f = await fixture()
    const take = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, position: v(100, 101, GROUND), prims: [{ scripts: [{ name: 'take', source: { source: `default { state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TAKE_CONTROLS); } run_time_permissions(integer p) { llTakeControls(${CONTROL_FWD}, FALSE, FALSE); } }` } }] }] })
    take.linkset.attachToAvatar(OWNER, 2)
    take.scripts.take!.start()
    take.linkset.advanceTime(100)
    f.hold('back')
    f.after(500)
    expect(f.avatar.position.x).toBe(100)
    f.release()
    f.hold('forward')
    f.after(500)
    expect(f.avatar.position.x).toBeGreaterThan(101)
  })

  it('keeps a flyer above the terrain it flies over', async () => {
    const f = await fixture({ ground: (x: number) => 22 + x / 2, position: v(100, 100, 72.975) })
    f.world.setFlying(f.avatar, true)
    f.after(1500)
    f.hold('forward', 'down')
    for (let i = 0; i < 20; ++i) {
      f.after(50)
      expect(f.avatar.position.z).toBeGreaterThanOrEqual(22 + f.avatar.position.x / 2 + 0.975 - 1e-6)
    }
  })

  it('turns once a script lets go of the turning keys it took', async () => {
    const f = await fixture({ passOn: false })
    f.hold('turnLeft')
    f.at(1500)
    expect(f.avatar.rotation).toEqual({ x: 0, y: 0, z: 0, s: 1 })
    f.tell('release')
    f.at(3000)
    expect(f.avatar.rotation.z).toBeGreaterThan(0.5)
  })

  it('comes back still after a logoff while walking', async () => {
    const f = await fixture()
    f.hold('forward')
    f.after(500)
    f.world.logOffAvatar(f.avatar)
    f.after(1000)
    f.world.logOnAvatar(f.avatar)
    f.after(5000)
    expect(f.avatar.velocity).toEqual(v(0, 0, 0))
    expect(f.avatar.info & AGENT_WALKING).toBe(0)
  })

  it('stops a turn at a teleport', async () => {
    const f = await fixture()
    f.hold('turnLeft')
    f.at(1500)
    f.release()
    f.world.relocateAvatar(f.avatar, 'home', v(120, 100, GROUND))
    f.avatar.rotation = { x: 0, y: 0, z: 0, s: 1 }
    f.after(1000)
    expect(f.avatar.rotation).toEqual({ x: 0, y: 0, z: 0, s: 1 })
  })

  it('lets a teleport landing play out before it shows a turn', async () => {
    const f = await fixture()
    f.world.relocateAvatar(f.avatar, 'home', v(120, 100, GROUND))
    f.hold('turnLeft')
    f.after(800)
    expect(f.read().anim).toBe('Landing')
    f.after(200)
    expect(f.read().anim).toBe('Turning Left')
  })

  it('keeps running speed getting ready to jump', async () => {
    const f = await fixture()
    f.world.attemptAvatarMovement(f.avatar, 'alwaysrun')
    f.hold('forward')
    f.at(1000)
    f.hold('up')
    f.at(1100)
    f.release('up')
    const r = f.read()
    expect(r.anim).toBe('PreJumping')
    expect(r.vel.x).toBeCloseTo(5.13, 4)
  })

  it('lands 0.3 s after reaching the ground on each flight', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.at(1500)
    f.hold('down')
    f.at(2000)
    f.world.setFlying(f.avatar, false)
    f.release()
    f.at(5000)
    f.hold('down')
    f.world.setFlying(f.avatar, true)
    f.after(100)
    expect(f.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
  })
})

describe('landing on objects', () => {
  // In-world: a 10 × 10 × 0.5 m box with its top 13 m above the terrain, a 1 cm thick one and
  // one near 1994 m. The avatar stood 0.92-0.95 m above each top, as above the terrain. A jump
  // landed back on the top; flight stopped 9 m above it fell to it reading "Soft Landing"; down
  // held while hovering over it landed on it 0.62 s after the press ("Landing"). The same box
  // made phantom let the avatar fall through to the terrain ("Standing Up" after 15 m).
  const TOP = 35.25
  const ON = TOP + 0.975
  async function onBox(opts: { phantom?: boolean, volumeDetect?: boolean, height?: number } = {}) {
    const f = await fixture({ position: v(100, 100, ON + (opts.height ?? 0)) })
    const { linkset } = await loadLinkset({ world: f.world, region: 'home', position: v(100, 100, 35), prims: [{ size: v(10, 10, 0.5) }] })
    if (opts.phantom) linkset.prims[0]!.statusFlags |= STATUS_PHANTOM
    if (opts.volumeDetect) linkset.prims[0]!.volumeDetect = true
    return f
  }

  it('lands a jump on the object it jumped from', async () => {
    const f = await onBox()
    f.hold('up')
    f.after(100)
    f.release()
    f.after(2600)
    const r = f.read()
    expect(r.anim).toBe('Landing')
    expect(r.pos.z).toBeCloseTo(ON, 5)
  })

  it('falls onto a solid object when flight stops above it', async () => {
    const f = await onBox({ height: 10 - 2.65 })
    f.world.setFlying(f.avatar, true)
    f.after(2000)
    f.world.setFlying(f.avatar, false)
    f.after(Math.sqrt(2 * 10 / 9.8) * 1000 + 50)
    const r = f.read()
    expect(r.anim).toBe('Soft Landing')
    expect(r.pos.z).toBeCloseTo(ON, 5)
  })

  it('lands on a solid object when down is held over it', async () => {
    const f = await onBox()
    f.world.setFlying(f.avatar, true)
    f.after(1500)
    f.hold('down')
    f.after(800)
    const r = f.read()
    expect(r.anim).toBe('Landing')
    expect(r.info & AGENT_FLYING).toBe(0)
    expect(r.pos.z).toBeCloseTo(ON, 5)
  })

  it('falls through a phantom or volume detect object to the terrain', async () => {
    for (const opts of [{ phantom: true }, { volumeDetect: true }]) {
      const f = await onBox({ ...opts, height: 3 })
      f.world.attemptAvatarMovement(f.avatar, 'fly')
      f.hold('forward')
      f.release()
      f.world.setFlying(f.avatar, false)
      f.after(3000)
      const r = f.read()
      expect(r.anim).toBe('Standing Up')
      expect(r.pos.z).toBeCloseTo(GROUND, 5)
    }
  })
})

describe('held keys in SLua', () => {
  // In-world: the SLua logger read the same states, flags and velocities as the LSL one.
  it('reads the walk from SLua', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'walker', position: v(100, 100, GROUND) })
    const { linkset, scripts } = await loadLinkset({
      world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'reader', language: 'slua', source: { source: `
        snap = {}
        LLEvents:on("link_message", function(s, n, m, id)
          local o = ll.GetOwner()
          snap = { ll.GetAnimation(o), ll.GetAgentInfo(o), ll.GetVel() }
        end)` } }] }],
    })
    linkset.attachToAvatar(OWNER, 1)
    const script = scripts.reader!
    script.start()
    world.holdKeys(avatar, ['forward'])
    linkset.advanceTime(100)
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
    linkset.settle([script])
    const [anim, info, vel] = script.global('snap') as [string, number, Vector]
    expect(anim).toBe('Walking')
    expect(info & AGENT_WALKING).toBe(AGENT_WALKING)
    expect(vel.x).toBeCloseTo(3.2, 5)
  })
})
