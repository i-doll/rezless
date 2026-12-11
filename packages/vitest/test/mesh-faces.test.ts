import { describe, expect, it } from 'vitest'
import { loadLinkset, Prim, PRIM_SCULPT_TYPE_MESH, PRIM_TYPE_BOX, PRIM_TYPE_SCULPT } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetNumberOfSides
// https://wiki.secondlife.com/wiki/PRIM_TYPE
// https://wiki.secondlife.com/wiki/PRIM_SCULPT_TYPE_MESH
//
// Mesh reads and PRIM_TYPE on a mesh are not measured: no mesh in the Library or the probe
// avatar's inventory could be modified, so no script could go into one, and a probe would have
// needed a mesh upload.

const OWNER = '00000000-0000-0000-0000-00000000000a'
const BOX = 'PRIM_TYPE, PRIM_TYPE_BOX, PRIM_HOLE_DEFAULT, <0,1,0>, 0.0, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR'

const source = (body: string) => ({ source: `list out; default { state_entry() { ${body} } }`, filename: 'probe.lsl' })

async function scene(prims: Array<{ mesh?: { faces: number }; body?: string }>) {
  const { scripts, prims: built } = await loadLinkset({
    owner: OWNER,
    prims: prims.map((p, i) => ({ ...(p.mesh && { mesh: p.mesh }), scripts: p.body ? [{ name: `s${i}`, source: source(p.body) }] : [] })),
  })
  for (const s of Object.values(scripts)) s.start()
  return { out: (i = 0) => scripts[`s${i}`]!.global('out') as unknown[], prims: built }
}

const mesh = async (body: string, faces = 8) => (await scene([{ mesh: { faces }, body }])).out()

describe('mesh prims', () => {
  it('reports its face count and keeps faces 6 and 7', async () => {
    const out = await mesh(`llSetPrimitiveParams([PRIM_COLOR, 6, <1,0,0>, 0.5, PRIM_COLOR, 7, <0,1,0>, 0.25]);
      out = [llGetNumberOfSides()] + llGetPrimitiveParams([PRIM_COLOR, 6, PRIM_COLOR, 7]);`)
    expect(out).toEqual([8, { x: 1, y: 0, z: 0 }, 0.5, { x: 0, y: 1, z: 0 }, 0.25])
  })

  it('reads as a mesh sculpt', async () => {
    const { out, prims } = await scene([{ mesh: { faces: 3 }, body: 'out = llGetPrimitiveParams([PRIM_TYPE]);' }])
    const shape = prims[0]!.params.shape
    expect(out()).toEqual([PRIM_TYPE_SCULPT, 'map' in shape && shape.map, PRIM_SCULPT_TYPE_MESH])
  })

  it('reads every face for ALL_SIDES', async () => {
    const out = await mesh(`llSetAlpha(0.5, ALL_SIDES);
      out = [llGetListLength(llGetPrimitiveParams([PRIM_COLOR, ALL_SIDES])), llGetAlpha(ALL_SIDES)];`, 3)
    expect(out).toEqual([6, 1.5])
  })

  // In-world: on a 1-face sphere and a 3-face cylinder, PRIM_COLOR at a face past the count read an
  // empty list, PRIM_TEXTURE at it added nothing, llGetColor at it read <1, 1, 1>, llGetAlpha 1.0 and
  // llGetTexture NULL_KEY; llGetAlpha(ALL_SIDES) read the sum over the faces (Aditi, SLua Tideland,
  // 2026-12-11, Mono). A mesh face index is read and written the same way.
  it('reads and writes nothing past the face count', async () => {
    const out = await mesh(`llSetPrimitiveParams([PRIM_COLOR, 3, <1,0,0>, 0.5]); llSetColor(<0,1,0>, 4);
      out = llGetPrimitiveParams([PRIM_COLOR, 3, PRIM_TEXTURE, 3])
        + [llGetColor(3), llGetAlpha(3), llGetTexture(3), llGetNumberOfSides()]
        + llGetPrimitiveParams([PRIM_COLOR, ALL_SIDES]);`, 3)
    const white = { x: 1, y: 1, z: 1 }
    expect(out).toEqual([white, 1, '00000000-0000-0000-0000-000000000000', 3, white, 1, white, 1, white, 1])
  })

  // The PRIM_TYPE caveat on the wiki: PRIM_TYPE silently fails when run by a script inside a mesh,
  // whichever prim it targets.
  it.each(['llSetPrimitiveParams', 'llSetLinkPrimitiveParamsFast(2,'])('ignores PRIM_TYPE from a script in a mesh: %s', async (call) => {
    const set = call.endsWith(',') ? `${call} [${BOX.replace('PRIM_TYPE_BOX', 'PRIM_TYPE_CYLINDER')}, PRIM_COLOR, 0, <1,0,0>, 1.0]);` : `${call}([${BOX}, PRIM_COLOR, 0, <1,0,0>, 1.0]);`
    const { out } = await scene([
      { mesh: { faces: 8 }, body: `${set} out = [llGetNumberOfSides(), llList2Integer(llGetPrimitiveParams([PRIM_TYPE]), 0)]
        + llGetLinkPrimitiveParams(2, [PRIM_TYPE]) + llGetLinkPrimitiveParams(${call.endsWith(',') ? 2 : 1}, [PRIM_COLOR, 0]);` },
      {},
    ])
    expect(out()).toEqual([8, PRIM_TYPE_SCULPT, PRIM_TYPE_BOX, 0, { x: 0, y: 1, z: 0 }, 0, { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 1])
  })

  it('turns into the new shape when a script in another prim sets PRIM_TYPE on it', async () => {
    const { out } = await scene([
      { body: `llSetLinkPrimitiveParamsFast(2, [PRIM_COLOR, 7, <1,0,0>, 1.0, ${BOX}]);
        out = [llGetLinkNumberOfSides(2), llList2Integer(llGetLinkPrimitiveParams(2, [PRIM_TYPE]), 0)];` },
      { mesh: { faces: 8 } },
    ])
    expect(out()).toEqual([6, PRIM_TYPE_BOX])
  })

  it('raises no changed event for a PRIM_TYPE it ignores', async () => {
    const { scripts } = await loadLinkset({
      owner: OWNER,
      prims: [{ mesh: { faces: 8 }, scripts: [{ name: 's', source: { source: `integer changes; default {
        state_entry() { llSetPrimitiveParams([${BOX}]); }
        changed(integer c) { changes = c; } }`, filename: 's.lsl' } }] }],
    })
    const s = scripts['s']!
    s.start()
    s.linkset.advanceTime(1_000)
    expect(s.global('changes')).toBe(0)
  })

  it.each([1, 8])('accepts a mesh of %s faces', (faces) => {
    expect(new Prim({ mesh: { faces } }).params.faces).toHaveLength(faces)
  })

  it.each([0, 9, 2.5])('refuses a mesh of %s faces', (faces) => {
    expect(() => new Prim({ mesh: { faces } })).toThrow(RangeError)
  })
})
