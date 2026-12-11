import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

const AVATAR = 'abcdefab-1234-1234-1234-abcdefabcdef'
const SIT = '1a5fe8ac-a804-8a5d-7cbd-56bd83184568'
const SIT_GROUND = '1a2bd58e-87ff-0df8-0b4c-53e047b0bb6e'
const STAND = '2408fe9e-df1d-1d7d-f4ff-1384fa7b350f'

const PROBE = `
key A = "${AVATAR}";
vector local; vector pos; list anims; string state_name;
read() {
  integer link = llGetNumberOfPrims();
  local = llList2Vector(llGetLinkPrimitiveParams(link, [PRIM_POS_LOCAL]), 0);
  pos = llList2Vector(llGetObjectDetails(A, [OBJECT_POS]), 0);
  anims = llGetAnimationList(A);
  state_name = llGetAnimation(A);
}
default {
  state_entry() { llRequestPermissions(A, PERMISSION_TRIGGER_ANIMATION); }
  touch_start(integer n) { read(); }
  touch_end(integer n) { llStopAnimation(llGetObjectDesc()); read(); }
  link_message(integer sender, integer n, string str, key id) {
    llSetLinkPrimitiveParamsFast(llGetNumberOfPrims(), [PRIM_POS_LOCAL, (vector)str]);
    read();
  }
}`

async function fixture(height = 1.653822) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const avatar = world.addAvatar({ region: 'home', key: AVATAR, name: 'Test Resident', username: 'test',
    position: { x: 116, y: 48, z: 1999 }, size: { x: 0.45, y: 0.6, z: height } })
  const { scripts, linkset } = await loadLinkset({ world, region: 'home', owner: AVATAR,
    position: { x: 118, y: 48, z: 1997.399 },
    prims: [{ scripts: [{ name: 'probe', source: { source: PROBE } }] }, {}] })
  const script = scripts.probe!
  script.start()
  script.grantPermissions(0x10)
  const root = linkset.prims[0]!
  root.params.size = { x: 0.5, y: 0.5, z: 0.5 }
  linkset.prims[1]!.params.position = { x: 0, y: 1, z: 0 }
  const read = () => { script.fire('touch_start', { num_detected: 1 }); return script }
  return { world, avatar, script, linkset, root, read }
}

function euler(x: number, y: number, z: number) {
  const [cx, sx, cy, sy, cz, sz] = [x, y, z].flatMap(d => [Math.cos(d * Math.PI / 360), Math.sin(d * Math.PI / 360)]) as number[]
  return {
    x: sx! * cy! * cz! - cx! * sy! * sz!, y: cx! * sy! * cz! + sx! * cy! * sz!,
    z: cx! * cy! * sz! - sx! * sy! * cz!, s: cx! * cy! * cz! + sx! * sy! * sz!,
  }
}

function near(actual: unknown, expected: { x: number; y: number; z: number }) {
  const v = actual as { x: number; y: number; z: number }
  // Region positions near z 1998 are floats with a step of about 0.0001.
  for (const k of ['x', 'y', 'z'] as const) expect(v[k]).toBeCloseTo(expected[k], 3)
}

// https://wiki.secondlife.com/wiki/LlSitTarget
// https://wiki.secondlife.com/wiki/LlSetLinkPrimitiveParams#Caveats
// In-world: a 0.5 m box at <118, 48, 1997.399> with llSitTarget(offset, rot); the
// avatar (agent size <0.45, 0.6, 1.65382>) sat and the box read the avatar link's
// PRIM_POS_LOCAL and OBJECT_POS. Each local position is the offset plus <0, 0, 0.4>,
// less 0.05 m along <0, 0, 1> turned by the target rotation with its z part negated
// (Aditi, SLua Tideland, 2026-12-11).
describe('a sitter on a sit target', () => {
  it.each([
    [{ x: 0, y: 0, z: 0.35 }, [0, 0, 0], { x: 0, y: 0, z: 0.69995 }],
    [{ x: 0, y: 0, z: 1 }, [0, 0, 0], { x: 0, y: 0, z: 1.34998 }],
    [{ x: 0, y: 0, z: 0.35 }, [90, 0, 0], { x: 0, y: 0.05, z: 0.75 }],
    [{ x: 0.3, y: 0.2, z: 0.35 }, [0, 0, 45], { x: 0.3, y: 0.2, z: 0.69995 }],
    [{ x: 0.3, y: 0.2, z: 0.35 }, [30, 20, 45], { x: 0.2829, y: 0.22349, z: 0.70935 }],
    [{ x: 0, y: 0, z: 0.35 }, [0, 90, 0], { x: -0.05, y: 0, z: 0.75 }],
    [{ x: 0, y: 0, z: 0.35 }, [45, 0, 0], { x: 0, y: 0.03535, z: 0.7146 }],
    [{ x: 0, y: 0, z: 0.35 }, [0, 45, 0], { x: -0.03535, y: 0, z: 0.7146 }],
    [{ x: 0, y: 0, z: 0.35 }, [90, 0, 90], { x: 0, y: 0.05, z: 0.75 }],
    [{ x: 0, y: 0, z: 0.35 }, [0, 30, 60], { x: -0.025, y: 0, z: 0.70667 }],
    [{ x: 0, y: 0, z: 0.35 }, [180, 0, 0], { x: 0, y: 0, z: 0.80005 }],
    [{ x: 0, y: 0, z: 0.35 }, [0, 0, 90], { x: 0, y: 0, z: 0.69995 }],
  ] as const)('offset %o turned %o sits at %o', async (offset, turn, local) => {
    const f = await fixture()
    f.root.params.sitTarget = { enabled: true, offset: { ...offset }, rotation: euler(...turn) }
    expect(f.world.userSitAvatar(f.avatar, f.root)).toBe(true)
    f.read()
    near(f.script.global('local'), local)
    near(f.script.global('pos'), { x: 118 + local.x, y: 48 + local.y, z: 1997.399 + local.z })
  })
})

// In-world: the same probe with the second avatar (agent size <0.45, 0.6,
// 1.70672>) on a box at <118, 50, 1997.448>: llSitTarget(<0, 0, 0.35>,
// ZERO_ROTATION) read PRIM_POS_LOCAL <0, 0, 0.69995>, as for the shorter avatar.
// With the box turned 90 degrees about X it read <0, 0, 0.7> and OBJECT_POS 0.7 m
// along region -Y: the shift is in the seat's frame. Linked as link 2 at <0, -1,
// -0.04761>, turned 90 degrees about Y, a child with llLinkSitTarget(2, <0, 0,
// 0.35>, r) read <0.7, -1, -0.04761> with r = ZERO_ROTATION and <0.75, -0.95,
// -0.04761> with r turned 90 degrees about X: the child's position plus the spot
// turned by the child (Aditi, SLua Tideland, 2026-12-11).
// In-world, reported on the issue (https://github.com/i-doll/rezless/issues/800#issuecomment-7181619046),
// one avatar of agent size <0.45, 0.6, 1.587574> on an unturned box: <0, 0, 0.5> -> <0, 0, 0.849998>,
// turned <0, 0, 90> -> <0, 0, 0.849998>, turned <0, 90, 0> -> <-0.050003, 0, 0.900002>;
// <0.3, 0.2, 0.5> -> <0.300003, 0.199997, 0.849998>; <0, 0, -0.35> -> <0, 0, 0>. The
// last was measured again here: OBJECT_POS read the box's own position (Aditi, SLua
// Tideland, 2026-12-11).
describe('the reporter\'s seats', () => {
  it.each([
    [{ x: 0, y: 0, z: 0.5 }, [0, 0, 0], { x: 0, y: 0, z: 0.849998 }],
    [{ x: 0, y: 0, z: 0.5 }, [0, 0, 90], { x: 0, y: 0, z: 0.849998 }],
    [{ x: 0, y: 0, z: 0.5 }, [0, 90, 0], { x: -0.050003, y: 0, z: 0.900002 }],
    [{ x: 0.3, y: 0.2, z: 0.5 }, [0, 0, 0], { x: 0.300003, y: 0.199997, z: 0.849998 }],
    [{ x: 0, y: 0, z: -0.35 }, [0, 0, 0], { x: 0, y: 0, z: 0 }],
  ] as const)('offset %o turned %o sits at %o', async (offset, turn, local) => {
    const f = await fixture(1.587574)
    f.root.params.sitTarget = { enabled: true, offset: { ...offset }, rotation: euler(...turn) }
    f.world.userSitAvatar(f.avatar, f.root)
    near(f.read().global('local'), local)
  })
})

// https://wiki.secondlife.com/wiki/LlDetectedPos
// In-world: seated on llSitTarget(<0, 0, -0.35>, ZERO_ROTATION) and on <0, 0, 0.35>
// turned <0, 30, 60>, llSensor from the seat and from another box, and touches of
// both, gave llDetectedPos equal to OBJECT_POS: the box's position, then the box's
// plus <-0.025, 0, 0.707> (Aditi, SLua Tideland, 2026-12-11).
describe('a seated avatar seen by other scripts', () => {
  it.each([
    [{ x: 0, y: 0, z: -0.35 }, [0, 0, 0], { x: 0, y: 0, z: 0 }],
    [{ x: 0, y: 0, z: 0.35 }, [0, 30, 60], { x: -0.025, y: 0, z: 0.70667 }],
  ] as const)('senses and detects a sitter on %o turned %o at its seated position', async (offset, turn, local) => {
    const f = await fixture()
    f.root.params.sitTarget = { enabled: true, offset: { ...offset }, rotation: euler(...turn) }
    const { scripts, linkset } = await loadLinkset({ world: f.world, region: 'home', owner: AVATAR, position: { x: 118, y: 50, z: 1998 },
      prims: [{ scripts: [{ name: 'eye', source: { source: `list seen; list touched;
        default {
          state_entry() { llSensor("", "${AVATAR}", AGENT, 20.0, PI); }
          sensor(integer n) { seen = [llDetectedPos(0)]; }
          touch_start(integer n) { touched = [llDetectedPos(0)]; }
        }` } }] }] })
    f.world.userSitAvatar(f.avatar, f.root)
    const eye = scripts.eye!
    eye.start()
    linkset.advanceTime(500)
    expect(f.world.attemptAvatarTouch(f.avatar, linkset.prims[0]!).status).toBe('touched')
    const expected = { x: 118 + local.x, y: 48 + local.y, z: 1997.399 + local.z }
    near((eye.global('seen') as unknown[])[0], expected)
    near((eye.global('touched') as unknown[])[0], expected)
  })
})

describe('a sitter on a sit target, other seats', () => {
  it('sits the same height above the target for a taller avatar', async () => {
    const f = await fixture(1.70672)
    f.root.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.35 }, rotation: euler(0, 0, 0) }
    f.world.userSitAvatar(f.avatar, f.root)
    near(f.read().global('local'), { x: 0, y: 0, z: 0.69995 })
  })

  it('shifts the sitter in the frame of a turned root', async () => {
    const f = await fixture()
    f.root.params.rotation = euler(90, 0, 0)
    f.root.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.35 }, rotation: euler(0, 0, 0) }
    f.world.userSitAvatar(f.avatar, f.root)
    f.read()
    near(f.script.global('local'), { x: 0, y: 0, z: 0.7 })
    near(f.script.global('pos'), { x: 118, y: 47.3, z: 1997.399 })
  })

  it.each([
    [[0, 0, 0], { x: 0.7, y: -1, z: -0.04761 }],
    [[90, 0, 0], { x: 0.75, y: -0.95, z: -0.04761 }],
  ] as const)('places a sitter on a turned child\'s target turned %o at %o', async (turn, local) => {
    const f = await fixture()
    const child = f.linkset.prims[1]!
    child.params.position = { x: 0, y: -1, z: -0.04761 }
    child.params.rotation = euler(0, 90, 0)
    child.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.35 }, rotation: euler(...turn) }
    f.world.userSitAvatar(f.avatar, child)
    near(f.read().global('local'), local)
  })

  // https://wiki.secondlife.com/wiki/LlSetLinkPrimitiveParams#Caveats
  // In-world: seated on the <0, 0, 0.35> target, llSetLinkPrimitiveParamsFast(avatar
  // link, [PRIM_POS_LOCAL, <0.2, 0.1, 1>]) read back PRIM_POS_LOCAL <0.2, 0.1, 1>
  // and OBJECT_POS the box's position plus <0.2, 0.1, 1>: no shift is added.
  it('takes PRIM_POS_LOCAL on the avatar link as it is', async () => {
    const f = await fixture(1.70672)
    f.root.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.35 }, rotation: euler(0, 0, 0) }
    f.world.userSitAvatar(f.avatar, f.root)
    f.script.fire('link_message', { sender_num: 1, num: 0, str: '<0.2, 0.1, 1>', id: AVATAR })
    near(f.script.global('local'), { x: 0.2, y: 0.1, z: 1 })
    near(f.script.global('pos'), { x: 118.2, y: 48.1, z: 1998.399 })
  })
})

// In-world: llSitTarget and llSetLinkPrimitiveParamsFast PRIM_SIT_TARGET with
// <0, 0, 0, 2> and <0, 0, 0, 0> read back ZERO_ROTATION, and with <1, 0, 0, 1>
// and <0.5, 0, 0, 0.5> read back <0.707107, 0, 0, 0.707107>. A sitter on
// <0, 0, 0.35> with <0, 0, 0, 2> or <0, 0, 0, 0> read PRIM_POS_LOCAL <0, 0,
// 0.69995> and with <1, 0, 0, 1> or <0.5, 0, 0, 0.5> <0, 0.05, 0.75>, as for
// the unit rotations (Aditi, SLua Tideland, 2026-12-11).
describe('a sit target rotation that is not unit length', () => {
  it.each([
    ['<0, 0, 0, 2>', { x: 0, y: 0, z: 0, s: 1 }, { x: 0, y: 0, z: 0.69995 }],
    ['<0, 0, 0, 0>', { x: 0, y: 0, z: 0, s: 1 }, { x: 0, y: 0, z: 0.69995 }],
    ['<1, 0, 0, 1>', { x: Math.SQRT1_2, y: 0, z: 0, s: Math.SQRT1_2 }, { x: 0, y: 0.05, z: 0.75 }],
    ['<0.5, 0, 0, 0.5>', { x: Math.SQRT1_2, y: 0, z: 0, s: Math.SQRT1_2 }, { x: 0, y: 0.05, z: 0.75 }],
  ])('normalizes %s', async (literal, stored, local) => {
    for (const set of [`llSitTarget(<0, 0, 0.35>, ${literal})`, `llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_SIT_TARGET, TRUE, <0, 0, 0.35>, ${literal}])`]) {
      const f = await fixture()
      const { scripts } = await loadLinkset({ world: f.world, region: 'home', owner: AVATAR, position: { x: 120, y: 48, z: 1997.399 },
        prims: [{ scripts: [{ name: 'set', source: { source: `list got; default { state_entry() { ${set}; got = llGetLinkPrimitiveParams(LINK_THIS, [PRIM_SIT_TARGET]); } }` } }] }] })
      const setter = scripts.set!
      setter.start()
      const rotation = (setter.global('got') as unknown[])[2] as Record<string, number>
      for (const k of ['x', 'y', 'z', 's']) expect(rotation[k]).toBeCloseTo(stored[k as keyof typeof stored], 5)
      f.root.params.sitTarget = { ...setter.host.params.sitTarget }
      f.world.userSitAvatar(f.avatar, f.root)
      near(f.read().global('local'), local)
    }
  })
})

// https://wiki.secondlife.com/wiki/LlGetAnimationList
// In-world: seated on the box, with and without a sit target, llGetAnimationList
// held sit in place of stand and llGetAnimation said Sitting. A ground sit played
// sit_ground_constrained with Sitting on Ground. llStopAnimation of either removed
// it from the list and left llGetAnimation unchanged (Aditi, SLua Tideland, 2026-12-11).
describe('seated animations', () => {
  it.each([true, false])('plays sit on a seat (sit target %s)', async target => {
    const f = await fixture()
    if (target) f.root.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.35 }, rotation: { x: 0, y: 0, z: 0, s: 1 } }
    expect(f.world.userSitAvatar(f.avatar, f.root)).toBe(true)
    f.read()
    expect(f.script.global('anims')).toEqual([SIT])
    expect(f.script.global('state_name')).toBe('Sitting')
  })

  it.each([
    ['sit', 'Sitting', SIT],
    ['sit_ground_constrained', 'Sitting on Ground', SIT_GROUND],
  ])('llStopAnimation("%s") stops it and keeps the %s state', async (name, state, key) => {
    const f = await fixture()
    f.root.description = name
    if (name === 'sit') f.world.userSitAvatar(f.avatar, f.root)
    else f.world.userSitAvatarOnGround(f.avatar)
    f.linkset.advanceTime(1000)
    f.read()
    expect(f.script.global('anims')).toEqual([key])
    expect(f.script.global('state_name')).toBe(state)
    f.script.fire('touch_end', { num_detected: 1 })
    expect(f.script.global('anims')).toEqual([])
    expect(f.script.global('state_name')).toBe(state)
    f.world.userStandAvatar(f.avatar)
    f.linkset.advanceTime(1000)
    f.read()
    expect(f.script.global('anims')).toEqual([STAND])
  })
})
