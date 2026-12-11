import { describe, expect, it } from 'vitest'
import { loadLinkset, Prim, PRIM_PHYSICS_SHAPE_CONVEX, PRIM_SCULPT_TYPE_MESH, PRIM_TYPE_CYLINDER, PRIM_TYPE_SCULPT } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetNumberOfSides
// https://wiki.secondlife.com/wiki/PRIM_TYPE
// https://wiki.secondlife.com/wiki/PRIM_SCULPT_TYPE_MESH
//
// In-world: Aditi beta grid, SLua Tideland, 2026-12-11, Mono. An eight-face mesh (an octagonal
// tube with one material per side) was uploaded, rezzed and probed by a script inside it, then
// linked as the child of a box that held the same probe script.

const OWNER = '00000000-0000-0000-0000-00000000000a'
const BOX = 'PRIM_TYPE_BOX, PRIM_HOLE_DEFAULT, <0,1,0>, 0.0, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR'
const CYLINDER = 'PRIM_TYPE_CYLINDER, PRIM_HOLE_DEFAULT, <0,1,0>, 0.0, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR'

const source = (body: string) => ({ source: `list out; integer changes; default { state_entry() { ${body} } changed(integer c) { changes = changes | c; } }`, filename: 'probe.lsl' })

async function scene(prims: Array<{ mesh?: { faces: number }; body?: string }>) {
  const { scripts, prims: built, linkset } = await loadLinkset({
    owner: OWNER,
    prims: prims.map((p, i) => ({ ...(p.mesh && { mesh: p.mesh }), scripts: [{ name: `s${i}`, source: source(p.body ?? '') }] })),
  })
  for (const s of Object.values(scripts)) s.start()
  linkset.advanceTime(1_000)
  return {
    out: (i = 0) => scripts[`s${i}`]!.global('out') as unknown[],
    changes: (i = 0) => scripts[`s${i}`]!.global('changes'),
    prims: built,
  }
}

const mesh = async (body: string, faces = 8) => (await scene([{ mesh: { faces }, body }])).out()

describe('mesh prims', () => {
  // In-world: llGetNumberOfSides -> 8; PRIM_COLOR set on faces 0 to 7 read back on each of them.
  it('reports its face count and keeps faces 6 and 7', async () => {
    const out = await mesh(`llSetPrimitiveParams([PRIM_COLOR, 6, <1,0,0>, 0.5, PRIM_COLOR, 7, <0,1,0>, 0.25]);
      out = [llGetNumberOfSides()] + llGetPrimitiveParams([PRIM_COLOR, 6, PRIM_COLOR, 7]);`)
    expect(out).toEqual([8, { x: 1, y: 0, z: 0 }, 0.5, { x: 0, y: 1, z: 0 }, 0.25])
  })

  // In-world: {PRIM_TYPE} -> [7, <the mesh asset key>, 5], from the mesh and from the other prim.
  it('reads as a mesh sculpt', async () => {
    const { out, prims } = await scene([{ mesh: { faces: 3 }, body: 'out = llGetPrimitiveParams([PRIM_TYPE]);' }])
    const shape = prims[0]!.params.shape
    expect(out()).toEqual([PRIM_TYPE_SCULPT, 'map' in shape && shape.map, PRIM_SCULPT_TYPE_MESH])
  })

  // In-world: {PRIM_PHYSICS_SHAPE_TYPE} on the mesh -> 2; on a new box -> 0.
  it('starts with a convex hull physics shape', async () => {
    expect(await mesh('out = llGetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE]);')).toEqual([PRIM_PHYSICS_SHAPE_CONVEX])
  })

  // In-world: {PRIM_COLOR, ALL_SIDES} -> 16 values, {PRIM_TEXTURE, ALL_SIDES} -> 32, and
  // llGetAlpha(ALL_SIDES) -> 8.0, the sum over the eight faces.
  it('reads every face for ALL_SIDES', async () => {
    const out = await mesh(`out = [llGetListLength(llGetPrimitiveParams([PRIM_COLOR, ALL_SIDES])),
      llGetListLength(llGetPrimitiveParams([PRIM_TEXTURE, ALL_SIDES])), llGetAlpha(ALL_SIDES)];`)
    expect(out).toEqual([16, 32, 8])
  })

  // In-world: PRIM_COLOR set on faces 0 to 9 changed faces 0 to 7 only. PRIM_COLOR at face 8 or 9
  // read an empty list, and PRIM_TEXTURE, PRIM_FULLBRIGHT and PRIM_GLOW at face 8 added nothing.
  // After llSetColor, llSetAlpha and llSetTexture on face 8, llGetColor(8) read <1, 1, 1>,
  // llGetAlpha(8) 1.0 and llGetTexture(8) NULL_KEY.
  it('reads and writes nothing past the face count', async () => {
    const out = await mesh(`llSetPrimitiveParams([PRIM_COLOR, 8, <1,0,0>, 0.5]);
      llSetColor(<0,1,0>, 8); llSetAlpha(0.25, 8); llSetTexture(TEXTURE_BLANK, 8);
      out = llGetPrimitiveParams([PRIM_COLOR, 8, PRIM_COLOR, 9, PRIM_TEXTURE, 8, PRIM_FULLBRIGHT, 8, PRIM_GLOW, 8])
        + [llGetColor(8), llGetAlpha(8), llGetTexture(8), llGetAlpha(ALL_SIDES)];`)
    expect(out).toEqual([{ x: 1, y: 1, z: 1 }, 1, '00000000-0000-0000-0000-000000000000', 8])
  })

  // In-world: a second upload, a three-face mesh (a triangular tube, one material per side), read
  // llGetNumberOfSides 3 and [7, <mesh asset key>, 5]. PRIM_COLOR set on faces 0 to 9 changed faces
  // 0 to 2 only; PRIM_COLOR at faces 3 to 9 read an empty list. After llSetColor, llSetAlpha and
  // llSetTexture on face 3, llGetColor(3) read <1, 1, 1>, llGetAlpha(3) 1.0, llGetTexture(3)
  // NULL_KEY and llGetAlpha(ALL_SIDES) 3.0.
  it('reads and writes nothing at the face just past a three-face count', async () => {
    const out = await mesh(`list r; integer i;
      for (i = 0; i <= 9; ++i) r += [PRIM_COLOR, i, <(i + 1) * 0.05, 0, 0>, 1.0];
      llSetPrimitiveParams(r);
      llSetColor(<0,1,0>, 3); llSetAlpha(0.25, 3); llSetTexture(TEXTURE_BLANK, 3);
      out = [llGetNumberOfSides(), llGetListLength(llGetPrimitiveParams([PRIM_COLOR, 3]))]
        + llGetPrimitiveParams([PRIM_COLOR, ALL_SIDES])
        + [llGetColor(3), llGetAlpha(3), llGetTexture(3), llGetAlpha(ALL_SIDES)];`, 3)
    expect(out).toEqual([
      3, 0,
      { x: Math.fround(0.05), y: 0, z: 0 }, 1, { x: Math.fround(0.1), y: 0, z: 0 }, 1, { x: Math.fround(0.15), y: 0, z: 0 }, 1,
      { x: 1, y: 1, z: 1 }, 1, '00000000-0000-0000-0000-000000000000', 3,
    ])
  })

  // In-world: on the three-face mesh, {PRIM_COLOR, ALL_SIDES, <0, 0, 1>, 0.5} set every face to
  // <0, 0, 1> and alpha 0.5, and faces 3 to 9 still read an empty list.
  it('writes every face for ALL_SIDES', async () => {
    const out = await mesh(`llSetPrimitiveParams([PRIM_COLOR, ALL_SIDES, <0,0,1>, 0.5]);
      out = llGetPrimitiveParams([PRIM_COLOR, ALL_SIDES, PRIM_COLOR, 3]);`, 3)
    const blue = { x: 0, y: 0, z: 1 }
    expect(out).toEqual([blue, 0.5, blue, 0.5, blue, 0.5])
  })

  // In-world: PRIM_TYPE box, then PRIM_COLOR on face 0, set by the script in the mesh: the mesh
  // still read [7, <mesh>, 5] with 8 faces, face 0 took the colour, and no shape change came.
  it('keeps its shape when a script inside it sets PRIM_TYPE on it', async () => {
    const { out, changes } = await scene([{ mesh: { faces: 8 }, body: `llSetPrimitiveParams([PRIM_TYPE, ${BOX}, PRIM_COLOR, 0, <0,1,1>, 1.0]);
      out = [llGetNumberOfSides(), llList2Integer(llGetPrimitiveParams([PRIM_TYPE]), 0)] + llGetPrimitiveParams([PRIM_COLOR, 0]);` }])
    expect(out()).toEqual([8, PRIM_TYPE_SCULPT, { x: 0, y: 1, z: 1 }, 1])
    expect((changes() as number) & 4).toBe(0)
  })

  // In-world: the box root set PRIM_TYPE on the mesh child, as a box, a sphere, a sculpt with
  // TEXTURE_BLANK and a sphere sculpt of the mesh's own key, each followed by PRIM_COLOR on face 0.
  // Each time the mesh kept [7, <mesh>, 5] and 8 faces, face 0 took the colour, and neither
  // script got a shape change.
  it.each([
    BOX,
    'PRIM_TYPE_SPHERE, PRIM_HOLE_DEFAULT, <0,1,0>, 0.0, ZERO_VECTOR, <0,1,0>',
    'PRIM_TYPE_SCULPT, TEXTURE_BLANK, PRIM_SCULPT_TYPE_SPHERE',
    'PRIM_TYPE_SCULPT, llList2Key(llGetLinkPrimitiveParams(2, [PRIM_TYPE]), 1), PRIM_SCULPT_TYPE_SPHERE',
  ])('keeps its shape when another prim sets PRIM_TYPE %s on it', async (shape) => {
    const { out, changes } = await scene([
      { body: `llSetLinkPrimitiveParamsFast(2, [PRIM_COLOR, 0, <0.05,0,0>, 1.0]);
        llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, ${shape}, PRIM_COLOR, 0, <0,1,1>, 1.0]);
        out = [llGetLinkNumberOfSides(2)] + llList2List(llGetLinkPrimitiveParams(2, [PRIM_TYPE]), 0, 0)
          + llList2List(llGetLinkPrimitiveParams(2, [PRIM_TYPE]), 2, 2) + llGetLinkPrimitiveParams(2, [PRIM_COLOR, 0]);` },
      { mesh: { faces: 8 } },
    ])
    expect(out()).toEqual([8, PRIM_TYPE_SCULPT, PRIM_SCULPT_TYPE_MESH, { x: 0, y: 1, z: 1 }, 1])
    expect((changes(0) as number) & 4).toBe(0)
    expect((changes(1) as number) & 4).toBe(0)
  })

  // In-world: the script in the mesh child set PRIM_TYPE cylinder on the box root, which became a
  // 3-face cylinder; the box's script got changed 6 (shape and colour).
  it('lets a script inside it set PRIM_TYPE on another prim', async () => {
    const { out } = await scene([
      {},
      { mesh: { faces: 8 }, body: `llSetLinkPrimitiveParamsFast(1, [PRIM_TYPE, ${CYLINDER}]);
        out = [llGetLinkNumberOfSides(1), llList2Integer(llGetLinkPrimitiveParams(1, [PRIM_TYPE]), 0)];` },
    ])
    expect(out(1)).toEqual([3, PRIM_TYPE_CYLINDER])
  })

  it.each([1, 8])('accepts a mesh of %s faces', (faces) => {
    expect(new Prim({ mesh: { faces } }).params.faces).toHaveLength(faces)
  })

  it.each([0, 9, 2.5])('refuses a mesh of %s faces', (faces) => {
    expect(() => new Prim({ mesh: { faces } })).toThrow(RangeError)
  })
})
