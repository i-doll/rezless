import { describe, expect, it } from 'vitest'
import {
  AGENT_ALWAYS_RUN, AGENT_FLYING, AGENT_IN_AIR, CONTROL_BACK, CONTROL_DOWN, CONTROL_FWD, CONTROL_LEFT, CONTROL_RIGHT, CONTROL_ROT_LEFT,
  CONTROL_ROT_RIGHT, CONTROL_UP, NULL_KEY, loadLinkset, loadRlvPair, World,
} from '../src/index.js'
import type { Vector } from '../src/index.js'

// The helpers press the movement keys world.holdKeys models, so every state, flag, speed and
// timing here comes from the held-key model and its in-world measurements; these tests check the
// helpers press keys a person could, and that the result equals pressing the same keys by hand.
// https://wiki.secondlife.com/wiki/LlGetAnimation
// https://wiki.secondlife.com/wiki/LlGetAgentInfo
// https://wiki.secondlife.com/wiki/Control

const OWNER = '00000000-0000-4000-8000-000000000973'
const GROUND = 22.975
const v = (x: number, y: number, z: number) => ({ x, y, z })
/** Facing north. */
const NORTH = { x: 0, y: 0, z: Math.SQRT1_2, s: Math.SQRT1_2 }

const READER = `
list snap;
list got;
default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TAKE_CONTROLS); }
  run_time_permissions(integer p) {
    if (p & PERMISSION_TAKE_CONTROLS) llTakeControls(${CONTROL_FWD | CONTROL_BACK | CONTROL_LEFT | CONTROL_RIGHT | CONTROL_ROT_LEFT | CONTROL_ROT_RIGHT | CONTROL_UP | CONTROL_DOWN}, TRUE, TRUE);
  }
  link_message(integer s, integer n, string m, key id) {
    key o = llGetOwner();
    snap = [llGetAnimation(o), llGetAgentInfo(o), llGetPos(), llGetRot(), llGetVel()];
  }
  control(key id, integer level, integer edge) { got += [llGetTime(), level, edge]; }
}
`

type Call = { at: number, method: 'holdKeys' | 'releaseKeys' | 'setFlying' | 'attemptAvatarMovement', args: unknown[] }
const DRIVEN = ['holdKeys', 'releaseKeys', 'setFlying', 'attemptAvatarMovement'] as const

async function fixture(opts: { rotation?: typeof NORTH } = {}) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'mover', position: v(100, 100, GROUND) })
  if (opts.rotation) avatar.rotation = opts.rotation
  const { linkset, scripts } = await loadLinkset({
    world, region: 'home', owner: OWNER, position: v(100, 101, GROUND),
    prims: [{ scripts: [{ name: 'reader', source: { source: READER } }] }],
  })
  linkset.attachToAvatar(OWNER, 1)
  const script = scripts.reader!
  script.start()
  linkset.advanceTime(100)
  script.setGlobal('got', [])
  const read = () => {
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: NULL_KEY })
    linkset.settle([script])
    return script.global('snap')
  }
  /** Every key press, release and button the test or a helper gives the avatar's viewer, with its time. */
  const calls: Call[] = []
  let depth = 0
  for (const method of DRIVEN) {
    const original = (world[method] as (...args: unknown[]) => unknown).bind(world)
    ;(world as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      // Only the viewer's own inputs: the model's own checks happen inside them.
      if (!depth) calls.push({ at: world.clock.now, method, args: args.slice(1) })
      depth++
      try { return original(...args) } finally { depth-- }
    }
  }
  /**
   * Read the avatar every 50 ms for `ms`, calling `until(t)` to move the clock to each read. The
   * reads come straight from the world, so they don't move the clock; the script logs the
   * `control` events with their times.
   */
  const trace = (ms: number, until = (t: number) => linkset.advanceTime(t - world.clock.now)) => {
    const out: unknown[] = []
    const from = world.clock.now
    for (let t = 50; t <= ms; t += 50) {
      until(from + t)
      out.push([world.clock.now, world.locomotion(avatar), avatar.info, { ...avatar.position }, { ...avatar.rotation }, { ...avatar.velocity }])
    }
    return { samples: out, controls: script.global('got') }
  }
  return { world, avatar, linkset, script, read, calls, trace }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

/**
 * Play a move with a helper and read the avatar through it, then press the same keys at the same
 * times by hand in a fresh world and check every read and `control` event is the same. `drive`
 * may play earlier moves first; it returns the move to trace.
 */
async function sameAsByHand(drive: (f: Fixture) => Promise<{ move: Promise<void> }> | { move: Promise<void> }, ms: number, opts: { rotation?: typeof NORTH } = {}) {
  const helper = await fixture(opts)
  let ended: number | undefined
  const { move } = await drive(helper)
  void move.then(() => { ended = helper.world.clock.now })
  const from = helper.world.clock.now
  const played = helper.trace(ms)
  await Promise.resolve()
  expect(ended).toBeDefined()
  expect(helper.world.heldKeys(helper.avatar)).toEqual([])

  // By hand: advance the clock to each press or release, then make it.
  const hand = await fixture(opts)
  expect(hand.world.clock.now).toBe(helper.calls[0]!.at)
  const world = hand.world as unknown as Record<string, (...args: unknown[]) => unknown>
  const calls = [...helper.calls]
  const until = (t: number) => {
    while (calls.length && calls[0]!.at <= t) {
      const call = calls.shift()!
      hand.linkset.advanceTime(call.at - hand.world.clock.now)
      world[call.method]!(hand.avatar, ...call.args)
    }
    hand.linkset.advanceTime(t - hand.world.clock.now)
  }
  until(from)
  expect(hand.trace(ms, until)).toEqual(played)
  return { helper, ended: ended!, played }
}

const flat = (a: Vector, b: Vector) => Math.hypot(a.x - b.x, a.y - b.y)
const keysPressed = (calls: Call[]) => calls.filter(c => c.method === 'holdKeys').flatMap(c => c.args[0] as string[])

describe('world.walkAvatar', () => {
  it('turns to face the target, walks there and stops, as the same keys by hand do', async () => {
    const to = v(108, 104, 0)
    const { helper, played } = await sameAsByHand(f => ({ move: f.world.walkAvatar(f.avatar, to) }), 6000, { rotation: NORTH })
    const { avatar, calls } = helper
    expect(keysPressed(calls)).toEqual(['turnRight', 'forward'])
    expect(flat(avatar.position, to)).toBeLessThan(0.02)
    expect(avatar.position.z).toBeCloseTo(GROUND, 5)
    expect(Math.atan2(2 * avatar.rotation.z * avatar.rotation.s, 1 - 2 * avatar.rotation.z ** 2)).toBeCloseTo(Math.atan2(4, 8), 3)
    const states = new Set(played.samples.map(s => (s as unknown[])[1]))
    expect([...states]).toEqual([undefined, 'Turning Right', 'Standing', 'Walking'])
    const controls = played.controls as number[]
    expect(controls.filter((_, i) => i % 3 === 1).some(level => level === CONTROL_FWD)).toBe(true)
    expect(controls.filter((_, i) => i % 3 === 1).some(level => level === CONTROL_ROT_RIGHT)).toBe(true)
  })

  it('turns left when the target is to its left', async () => {
    const f = await fixture({ rotation: NORTH })
    const done = f.world.walkAvatar(f.avatar, v(95, 103, 0))
    f.linkset.advanceTime(8000)
    await done
    expect(keysPressed(f.calls)).toEqual(['turnLeft', 'forward'])
    expect(flat(f.avatar.position, v(95, 103, 0))).toBeLessThan(0.02)
  })

  it('runs with always-run on and turns it off again', async () => {
    const to = v(112, 100, 0)
    const { helper, played } = await sameAsByHand(f => ({ move: f.world.walkAvatar(f.avatar, to, { run: true }) }), 4000)
    expect(keysPressed(helper.calls)).toEqual(['forward'])
    expect(helper.calls.filter(c => c.method === 'attemptAvatarMovement').map(c => c.args[0])).toEqual(['alwaysrun', 'walk'])
    expect(played.samples.some(s => (s as unknown[])[1] === 'Running')).toBe(true)
    expect(flat(helper.avatar.position, to)).toBeLessThan(0.02)
    expect(helper.avatar.info & AGENT_ALWAYS_RUN).toBe(0)
  })

  it('runs to a target just past the distance a runner slows over', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(101.2, 100, 0), { run: true })
    f.linkset.advanceTime(2000)
    await done
    expect(flat(f.avatar.position, v(101.2, 100, 0))).toBeLessThan(0.02)
  })

  it('leaves a run target closer than a runner slows over alone', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(101, 100, 0), { run: true })
    f.linkset.advanceTime(50)
    await done
    expect(f.calls.map(c => c.method)).toEqual(['attemptAvatarMovement', 'attemptAvatarMovement'])
    expect(f.avatar.position.x).toBe(100)
    expect(f.avatar.info & AGENT_ALWAYS_RUN).toBe(0)
  })

  it('waits for a turn made by hand to play out before it plans its own', async () => {
    const f = await fixture()
    f.world.holdKeys(f.avatar, ['turnLeft'])
    f.linkset.advanceTime(1000)
    f.world.releaseKeys(f.avatar)
    f.linkset.advanceTime(250)
    const to = v(110, 104, 0)
    const done = f.world.walkAvatar(f.avatar, to)
    f.linkset.advanceTime(8000)
    await done
    expect(flat(f.avatar.position, to)).toBeLessThan(0.02)
  })

  it('leaves always-run on when it was on before', async () => {
    const f = await fixture()
    f.world.attemptAvatarMovement(f.avatar, 'alwaysrun')
    const done = f.world.walkAvatar(f.avatar, v(110, 100, 0), { run: true })
    f.linkset.advanceTime(4000)
    await done
    expect(f.avatar.info & AGENT_ALWAYS_RUN).toBe(AGENT_ALWAYS_RUN)
  })

  it('presses nothing for a target closer than the walk would coast', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(100.3, 100, 0))
    f.linkset.advanceTime(50)
    await done
    expect(f.calls).toEqual([])
  })

  it('stops flying first and walks once it has landed', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.linkset.advanceTime(2000)
    const done = f.world.walkAvatar(f.avatar, v(106, 100, 0))
    f.linkset.advanceTime(8000)
    await done
    expect(f.avatar.info & AGENT_FLYING).toBe(0)
    expect(flat(f.avatar.position, v(106, 100, 0))).toBeLessThan(0.02)
  })

  it('lands an avatar added flying in the air, then walks from the ground', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'flyer', position: v(100, 100, GROUND + 10), info: AGENT_FLYING | AGENT_IN_AIR })
    const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, position: v(100, 101, GROUND), prims: [{}] })
    const to = v(108, 100, 0)
    const done = world.walkAvatar(avatar, to)
    // A 10 m fall takes about 1.43 s.
    linkset.advanceTime(1500)
    expect(world.locomotion(avatar)).toBe('Soft Landing')
    expect(avatar.position.z).toBeCloseTo(GROUND, 5)
    linkset.advanceTime(8000)
    await done
    expect(avatar.info & (AGENT_FLYING | AGENT_IN_AIR)).toBe(0)
    expect(flat(avatar.position, to)).toBeLessThan(0.02)
    expect(avatar.position.z).toBeCloseTo(GROUND, 5)
  })

  it('resolves only once the clock has played the walk out', async () => {
    const f = await fixture()
    let ended = false
    void f.world.walkAvatar(f.avatar, v(110, 100, 0)).then(() => { ended = true })
    f.linkset.advanceTime(1000)
    await Promise.resolve()
    expect(ended).toBe(false)
    f.linkset.advanceTime(4000)
    await Promise.resolve()
    expect(ended).toBe(true)
  })
})

describe('world.flyAvatar', () => {
  it('takes off, flies to the target and hovers there, as the same keys by hand do', async () => {
    const to = v(100, 130, 40)
    const { helper, played } = await sameAsByHand(f => ({ move: f.world.flyAvatar(f.avatar, to) }), 7000)
    const { avatar, calls } = helper
    expect(calls[0]).toMatchObject({ method: 'setFlying', args: [true] })
    expect(keysPressed(calls)).toEqual(['turnLeft', 'forward', 'up'])
    expect(flat(avatar.position, to)).toBeLessThan(0.25)
    expect(Math.abs(avatar.position.z - to.z)).toBeLessThan(0.25)
    expect(avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
    expect(helper.read()[0]).toBe('Hovering')
    const states = new Set(played.samples.map(s => (s as unknown[])[1]))
    expect(states).toContain('Flying')
  })

  it('flies down without landing when the target is above the ground', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.world.holdKeys(f.avatar, ['up'])
    f.linkset.advanceTime(2000)
    f.world.releaseKeys(f.avatar)
    f.linkset.advanceTime(2000)
    const to = v(100, 100, 30)
    const done = f.world.flyAvatar(f.avatar, to)
    f.linkset.advanceTime(6000)
    await done
    expect(keysPressed(f.calls).slice(-1)).toEqual(['down'])
    expect(Math.abs(f.avatar.position.z - 30)).toBeLessThan(0.25)
    expect(f.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
  })

  it('plays out a descent by hand the same way', async () => {
    const to = v(90, 100, 26)
    const { helper } = await sameAsByHand(async f => {
      const up = f.world.flyAvatar(f.avatar, v(100, 100, 60))
      f.linkset.advanceTime(6000)
      await up
      return { move: f.world.flyAvatar(f.avatar, to) }
    }, 6000)
    expect(keysPressed(helper.calls).slice(-3)).toEqual(['turnLeft', 'forward', 'down'])
    expect(flat(helper.avatar.position, to)).toBeLessThan(0.25)
    expect(Math.abs(helper.avatar.position.z - to.z)).toBeLessThan(0.25)
    expect(helper.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
  })

  it('stops near a target a short way off sideways and down', async () => {
    const to = v(101.5, 99, 26)
    const { helper } = await sameAsByHand(async f => {
      const up = f.world.flyAvatar(f.avatar, v(100, 100, 27))
      f.linkset.advanceTime(5000)
      await up
      return { move: f.world.flyAvatar(f.avatar, to) }
    }, 5000)
    expect(keysPressed(helper.calls).slice(-3)).toEqual(['turnRight', 'forward', 'down'])
    expect(flat(helper.avatar.position, to)).toBeLessThan(0.25)
    expect(Math.abs(helper.avatar.position.z - to.z)).toBeLessThan(0.4)
  })

  it('lets go of forward and down together when their holds end in the same frame', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.linkset.advanceTime(2000)
    const to = v(100.8747, 99.2095, 23.4677)
    const done = f.world.flyAvatar(f.avatar, to)
    f.linkset.advanceTime(5000)
    await done
    expect(f.calls.filter(c => c.method === 'releaseKeys').at(-1)!.args).toEqual([['down', 'forward']])
    expect(flat(f.avatar.position, to)).toBeLessThan(0.25)
    expect(Math.abs(f.avatar.position.z - to.z)).toBeLessThan(0.4)
  })

  it('aims no lower than the ground under the target', async () => {
    const f = await fixture()
    const up = f.world.flyAvatar(f.avatar, v(100, 100, 30))
    f.linkset.advanceTime(5000)
    await up
    const done = f.world.flyAvatar(f.avatar, v(100, 100, 5))
    f.linkset.advanceTime(5000)
    await done
    expect(Math.abs(f.avatar.position.z - GROUND)).toBeLessThan(0.4)
    expect(f.avatar.info & AGENT_FLYING).toBe(AGENT_FLYING)
    expect(f.read()[0]).toBe('Hovering')
  })

  it('flies an avatar that was added already flying', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 }, { ground: 22, water: 20 })
    const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'flyer', position: v(100, 100, 40), info: AGENT_FLYING })
    const { linkset } = await loadLinkset({ world, region: 'home', owner: OWNER, position: v(100, 101, GROUND), prims: [{}] })
    const to = v(110, 100, 50)
    const done = world.flyAvatar(avatar, to)
    linkset.advanceTime(8000)
    await done
    expect(flat(avatar.position, to)).toBeLessThan(0.25)
    expect(Math.abs(avatar.position.z - to.z)).toBeLessThan(0.4)
  })

  it('presses nothing when it already hovers at the target', async () => {
    const f = await fixture()
    const up = f.world.flyAvatar(f.avatar, v(100, 100, 40))
    f.linkset.advanceTime(5000)
    await up
    const pressed = f.calls.length
    const done = f.world.flyAvatar(f.avatar, { ...f.avatar.position })
    f.linkset.advanceTime(50)
    await done
    expect(f.calls.length).toBe(pressed)
  })

  it('refuses under an RLV fly restriction', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    const { rlva: { world, avatar, script } } = await loadRlvPair({ source })
    script.start()
    script.fire('link_message', { sender_num: 1, num: 0, str: '@fly=n', id: NULL_KEY })
    await expect(world.flyAvatar(avatar, v(100, 100, 60))).rejects.toThrow(/cannot fly/)
    expect(world.heldKeys(avatar)).toEqual([])
  })
})

describe('world.jumpAvatar', () => {
  it('jumps once and lands, as a tap of up by hand does', async () => {
    const { helper, played } = await sameAsByHand(f => ({ move: f.world.jumpAvatar(f.avatar) }), 3500)
    expect(keysPressed(helper.calls)).toEqual(['up'])
    const states = played.samples.map(s => (s as unknown[])[1])
    expect([...new Set(states)]).toEqual(['PreJumping', 'Jumping', 'Landing', 'Standing'])
    expect(helper.avatar.position).toEqual(v(100, 100, GROUND))
    expect(helper.avatar.info & AGENT_FLYING).toBe(0)
    const controls = played.controls as number[]
    expect(controls.filter((_, i) => i % 3 === 1)).toContain(CONTROL_UP)
  })

  it('waits for the avatar to come to rest before it jumps', async () => {
    const f = await fixture()
    f.world.holdKeys(f.avatar, ['forward'])
    f.linkset.advanceTime(1000)
    f.world.releaseKeys(f.avatar)
    const done = f.world.jumpAvatar(f.avatar)
    expect(f.world.heldKeys(f.avatar)).toEqual([])
    f.linkset.advanceTime(400)
    expect(f.read()[0]).toBe('Walking')
    f.linkset.advanceTime(100)
    expect(f.read()[0]).toBe('PreJumping')
    f.linkset.advanceTime(3500)
    await done
    expect(f.read()[0]).toBe('Standing')
  })

  it('refuses under an RLV jump restriction', async () => {
    const source = 'default { link_message(integer s, integer n, string m, key id) { llOwnerSay(m); } }'
    const { rlva: { world, avatar, script } } = await loadRlvPair({ source })
    script.start()
    script.fire('link_message', { sender_num: 1, num: 0, str: '@jump=n', id: NULL_KEY })
    await expect(world.jumpAvatar(avatar)).rejects.toThrow(/cannot jump/)
    expect(world.heldKeys(avatar)).toEqual([])
  })

  it('refuses while flying', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    await expect(f.world.jumpAvatar(f.avatar)).rejects.toThrow(/flying/)
  })
})

describe('move helpers and the avatar', () => {
  it('refuse while keys are held or the avatar sits', async () => {
    const f = await fixture()
    f.world.holdKeys(f.avatar, ['left'])
    expect(() => f.world.walkAvatar(f.avatar, v(110, 100, 0))).toThrow(/release the held keys first \(left\)/)
    f.world.releaseKeys(f.avatar)
    f.world.sitAvatarOnGround(f.avatar)
    expect(() => f.world.jumpAvatar(f.avatar)).toThrow(/sitting/)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    expect(() => f.world.flyAvatar(f.avatar, v(100, 100, 40))).toThrow(/not in the world/)
  })

  it('refuse a second move while one is going on', async () => {
    const f = await fixture()
    f.world.setFlying(f.avatar, true)
    f.linkset.advanceTime(10)
    const walked = f.world.walkAvatar(f.avatar, v(110, 100, 0))
    expect(() => f.world.flyAvatar(f.avatar, v(100, 120, 50))).toThrow(/already on a move/)
    f.linkset.advanceTime(10_000)
    await walked
    const flown = f.world.flyAvatar(f.avatar, v(110, 110, 30))
    f.linkset.advanceTime(10_000)
    await flown
  })

  it('reject and let go of their keys when the avatar sits during the move', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(120, 100, 0))
    f.linkset.advanceTime(1000)
    f.world.sitAvatarOnGround(f.avatar)
    f.linkset.advanceTime(50)
    await expect(done).rejects.toThrow(/sat down/)
    expect(f.world.heldKeys(f.avatar)).toEqual([])
  })

  it('reject and let go of their keys when the avatar is teleported during the move', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(140, 100, 0), { run: true })
    f.linkset.advanceTime(1000)
    expect(f.world.teleportAvatar(f.avatar, v(50, 50, GROUND))).toBe(true)
    await expect(done).rejects.toThrow(/was teleported/)
    expect(f.world.heldKeys(f.avatar)).toEqual([])
    expect(f.avatar.info & AGENT_ALWAYS_RUN).toBe(0)
  })

  it('reject and turn always-run off again when the avatar logs off during the move', async () => {
    const f = await fixture()
    const done = f.world.walkAvatar(f.avatar, v(120, 100, 0), { run: true })
    f.linkset.advanceTime(1000)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    await expect(done).rejects.toThrow(/logged off/)
    expect(f.avatar.info & AGENT_ALWAYS_RUN).toBe(0)
    expect(f.world.logOnAvatar(f.avatar)).toBeTruthy()
    const walked = f.world.walkAvatar(f.avatar, v(f.avatar.position.x + 5, f.avatar.position.y, 0))
    f.linkset.advanceTime(10)
    expect(f.world.locomotion(f.avatar)).not.toBe('Running')
    f.linkset.advanceTime(5000)
    await walked
  })

  it('reject when flying stops during a flight', async () => {
    const f = await fixture()
    const done = f.world.flyAvatar(f.avatar, v(100, 140, 60))
    f.linkset.advanceTime(2500)
    f.world.setFlying(f.avatar, false)
    f.linkset.advanceTime(50)
    await expect(done).rejects.toThrow(/stopped flying/)
    expect(f.world.heldKeys(f.avatar)).toEqual([])
    f.linkset.advanceTime(10_000)
    const walked = f.world.walkAvatar(f.avatar, v(100, 110, 0))
    f.linkset.advanceTime(10_000)
    await walked
  })

  it('reject when the avatar takes off during a walk or a jump', async () => {
    const f = await fixture()
    const walked = f.world.walkAvatar(f.avatar, v(120, 100, 0))
    f.linkset.advanceTime(1000)
    f.world.setFlying(f.avatar, true)
    f.linkset.advanceTime(50)
    await expect(walked).rejects.toThrow(/took off/)
    f.world.setFlying(f.avatar, false)
    f.linkset.advanceTime(10_000)
    const jumped = f.world.jumpAvatar(f.avatar)
    f.linkset.advanceTime(300)
    f.world.setFlying(f.avatar, true)
    f.linkset.advanceTime(50)
    await expect(jumped).rejects.toThrow(/took off/)
  })
})
