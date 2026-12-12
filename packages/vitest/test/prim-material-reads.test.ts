import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript, makeInventoryItem, InventoryType, DEBUG_CHANNEL, World } from '../src/index.js'
import type { PermMask } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetLinkNumberOfSides
// https://wiki.secondlife.com/wiki/LlGetObjectPermMask
// https://wiki.secondlife.com/wiki/LlIsLinkGLTFMaterial
// https://wiki.secondlife.com/wiki/LlSetLinkRenderMaterial
// In-world: SLua Tideland on Aditi, Mono (2026-10-31). The linkset probe was two 0.5 m boxes made
// with object.create and linked, with the script in the root. The lone probe was one unlinked box.
// Results went to the object description, and a third prim listened on DEBUG_CHANNEL.

const MAT = 'f35823e6-40dc-d992-f4cc-85a4cb5464c0'
const PERM_ALL = 2147483647

const HELPERS = `
string MAT = "${MAT}";
list out;
string sides(list links) {
    string o; integer i;
    for (i = 0; i < llGetListLength(links); ++i) o += (string)llGetLinkNumberOfSides(llList2Integer(links, i)) + ",";
    return o;
}
string gl(list pairs) {
    string o; integer i;
    for (i = 0; i < llGetListLength(pairs); i += 2) o += (string)llIsLinkGLTFMaterial(llList2Integer(pairs, i), llList2Integer(pairs, i + 1));
    return o;
}
string faces(integer link) { string o; integer i; for (i = 0; i < 6; ++i) o += (string)llIsLinkGLTFMaterial(link, i); return o; }
string rm(integer link, integer face) { return llList2String(llGetLinkPrimitiveParams(link, [PRIM_RENDER_MATERIAL, face]), 0); }
clr() { llSetLinkPrimitiveParamsFast(LINK_SET, [PRIM_RENDER_MATERIAL, ALL_SIDES, NULL_KEY]); }
`

async function inLinkset(body: string, inventory: ReturnType<typeof makeInventoryItem>[] = []) {
  const { scripts } = await loadLinkset({
    prims: [{ inventory, scripts: [{ name: 'probe', source: { source: `${HELPERS}\ndefault { state_entry() { ${body} } }` } }] }, {}],
  })
  const s = scripts.probe!
  s.start()
  return s
}

async function alone(body: string) {
  const s = await loadScript({ source: `${HELPERS}\ndefault { state_entry() { ${body} } }` })
  s.start()
  return s
}

const errors = (s: { chat: ReadonlyArray<{ channel: number; text: string }> }) =>
  s.chat.filter((c) => c.channel === DEBUG_CHANNEL).map((c) => c.text)

describe('llGetLinkNumberOfSides', () => {
  // In-world, linkset probe S1: links [-4, -3, -2, -1, 0, 1, 2, 3, 99, -5, -100, 2147483647,
  // -2147483648] -> 6,0,0,0,0,6,6,0,0,0,0,0,0. LINK_ALL_CHILDREN and LINK_ALL_OTHERS read 0 even
  // though each names only the child here.
  it('reads LINK_THIS and link numbers, and 0 for the multi-prim flags and missing links', async () => {
    const s = await inLinkset('out = [sides([-4, -3, -2, -1, 0, 1, 2, 3, 99, -5, -100, 2147483647, -2147483648])];')
    expect(s.global('out')).toEqual(['6,0,0,0,0,6,6,0,0,0,0,0,0,'])
  })

  // In-world, lone probe S: links [0, 1, -1, -2, -3, -4, 2] -> 6,0,0,0,0,6,0. An unlinked prim is
  // link 0, so LINK_ROOT finds nothing.
  it('reads link 0 and LINK_THIS in an unlinked prim, and 0 for LINK_ROOT', async () => {
    const s = await alone('out = [sides([0, 1, -1, -2, -3, -4, 2])];')
    expect(s.global('out')).toEqual(['6,0,0,0,0,6,0,'])
  })

  // In-world, linkset probe SH: the child set to each shape, read with llGetLinkNumberOfSides(2),
  // then llGetNumberOfSides in the root -> 7,9,5,4,1,3,1,6,8,6.
  it('counts the faces of the shape the child has', async () => {
    const s = await inLinkset(`
      list r;
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_BOX, 0, <0,1,0>, 0.5, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_BOX, 0, <0.2,0.8,0>, 0.5, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_BOX, 0, <0.3,0.45,0>, 0.0, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_CYLINDER, 0, <0,1,0>, 0.3, ZERO_VECTOR, <1,1,0>, ZERO_VECTOR]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_SPHERE, 0, <0,1,0>, 0.0, ZERO_VECTOR, <0,1,0>]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_SPHERE, 0, <0,1,0>, 0.0, ZERO_VECTOR, <0.2,0.8,0>]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_TORUS, 0, <0,1,0>, 0.0, ZERO_VECTOR, <1,0.25,0>, ZERO_VECTOR, <0,1,0>, ZERO_VECTOR, 1.0, 0.0, 0.0]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_TUBE, 0, <0,1,0>, 0.2, ZERO_VECTOR, <1,0.25,0>, ZERO_VECTOR, <0.1,0.6,0>, ZERO_VECTOR, 1.0, 0.0, 0.0]); r += llGetLinkNumberOfSides(2);
      llSetLinkPrimitiveParamsFast(2, [PRIM_TYPE, PRIM_TYPE_PRISM, 0, <0.1,0.9,0>, 0.4, ZERO_VECTOR, <0,0,0>, ZERO_VECTOR]); r += llGetLinkNumberOfSides(2);
      out = r + [llGetNumberOfSides()];
    `)
    expect(s.global('out')).toEqual([7, 9, 5, 4, 1, 3, 1, 6, 8, 6])
  })
})

describe('llGetObjectPermMask', () => {
  // In-world, linkset probe P1: MASK_BASE..MASK_NEXT -> 2147483647, 2147483647, 0, 0, 532480, the
  // masks the wiki lists for a new object. The script inside had next-owner copy and modify but
  // not transfer, and MASK_COMBINED with each mask -> 2147483647, 2147483647, 0, 0, 524288.
  it("reads the object's masks, and ANDs in the contents' masks with MASK_COMBINED", async () => {
    const noTransfer = makeInventoryItem({
      name: 'kept',
      type: InventoryType.NOTECARD,
      permMask: { base: 2147483647, owner: 2147483647, group: 0, everyone: 0, next: 0x7fffffff & ~0x2000 },
    })
    const s = await inLinkset(`
      integer c;
      for (c = 0; c <= 4; ++c) out += [llGetObjectPermMask(c), llGetObjectPermMask(c | MASK_COMBINED)];
    `, [noTransfer])
    expect(s.global('out')).toEqual([2147483647, 2147483647, 2147483647, 2147483647, 0, 0, 0, 0, 532480, 524288])
  })
  // In-world, linkset probes P1, P and Q, then probe p3 on an object whose next owner could only
  // copy, holding a script whose next owner could only transfer. p3 read every category from -64
  // to 95 and found the same 32 results in each block of 32: categories 0-4 and 16-20 read the
  // masks, every other one reads 0. P and Q: 32-36 match 0-4, 48 and 52 match 16 and 20, -16 ->
  // MASK_COMBINED|MASK_BASE, -12 -> MASK_COMBINED|MASK_NEXT, 0x40000004 and 0x80000004 ->
  // MASK_NEXT, and -1, 5, 8, 15, 21, 31 and 47 -> 0.
  it('reads only the low five bits of the category', async () => {
    const noTransfer = makeInventoryItem({
      name: 'kept',
      type: InventoryType.NOTECARD,
      permMask: { base: 2147483647, owner: 2147483647, group: 0, everyone: 0, next: 0x7fffffff & ~0x2000 },
    })
    const s = await inLinkset(`
      list cs = [32, 33, 34, 35, 36, 48, 52, 64, 132, 260, -16, -12, 0x40000004, 0x80000004, -1, 5, 8, 15, 21, 31, 47];
      integer i;
      for (i = 0; i < llGetListLength(cs); ++i) out += llGetObjectPermMask(llList2Integer(cs, i));
    `, [noTransfer])
    const ALL = 2147483647
    expect(s.global('out')).toEqual([
      ALL, ALL, 0, 0, 532480, ALL, 524288, ALL, 532480, 532480, ALL, 524288, 532480, 532480, 0, 0, 0, 0, 0, 0, 0,
    ])
  })
})

describe('llGetObjectPermMask in a linkset', () => {
  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each, LSL and SLua): fivebot was given a
  // box with next-owner copy off, so its base and owner masks lacked copy (548864), and linked it
  // with a new copyable box. An LSL and an SLua script in each prim read the five masks, with and
  // without MASK_COMBINED. While linked, every script in either prim read the AND of both prims'
  // base and owner masks, whichever prim was the root. After the child was unlinked, each prim
  // read its own masks again: the copyable box 2147483647, the given box 548864. Group and next
  // owner read the root's masks: a child linked under a root with group share read it, and after
  // unlinking it read its own group mask again. Linking also gave the child the root's next-owner
  // mask, and kept it after unlinking; the test after these pins that.
  // Not measured: the everyone mask. Every script read 0 for it after the viewer set everyone copy
  // on one prim, linked or not, and there is no other way to set it from this setup.
  const NO_COPY = 548864
  const GROUP = 573440
  const LSL_READ = `list read;
    default { link_message(integer s, integer n, string m, key id) {
      read = []; integer c;
      for (c = 0; c <= 4; ++c) read += [llGetObjectPermMask(c), llGetObjectPermMask(c | MASK_COMBINED)];
    } }`
  const SLUA_READ = `LLEvents:on("link_message", function(s, n, m, id)
      local o = {}
      for c = 0, 4 do
        table.insert(o, ll.GetObjectPermMask(c))
        table.insert(o, ll.GetObjectPermMask(bit32.bor(c, MASK_COMBINED)))
      end
      ll.OwnerSay(table.concat(o, ","))
    end)`
  const readers = (prim: string) => [
    { name: `${prim}-lsl`, source: { source: LSL_READ } },
    { name: `${prim}-slua`, language: 'slua' as const, source: { source: SLUA_READ } },
  ]

  async function linked(masks: [Partial<PermMask>, Partial<PermMask>], contents: ReturnType<typeof makeInventoryItem>[] = []) {
    const o = await loadLinkset({ prims: [{ scripts: readers('root') }, { scripts: readers('child'), inventory: contents }] })
    o.linkset.prims.forEach((prim, i) => { prim.permMask = { ...prim.permMask, ...masks[i] } })
    for (const script of Object.values(o.scripts)) script.start()
    const read = (name: string) => {
      const script = o.scripts[name]!
      script.fire('link_message', { sender_num: 0, num: 0, str: '', id: '' })
      script.linkset.advanceTime(1)
      return script.language === 'slua' ? script.chat.at(-1)!.text.split(',').map(Number) : script.global('read')
    }
    return { o, read: () => ['root-lsl', 'root-slua', 'child-lsl', 'child-slua'].map(read) }
  }
  // MASK_GROUP | MASK_COMBINED reads 0: the reader scripts have no group rights.
  const row = (base: number, owner: number, group = 0) => [base, base, owner, owner, group, 0, 0, 0, 532480, 532480]

  it.each([
    ['a copyable root linked to a no-copy child', 1],
    ['a no-copy root linked to a copyable child', 0],
  ])('reads the AND of every prim\'s base and owner masks from %s, and each prim\'s own after unlinking', async (_, noCopy) => {
    const masks: [Partial<PermMask>, Partial<PermMask>] = [{}, {}]
    masks[noCopy] = { base: NO_COPY, owner: NO_COPY }
    const { o, read } = await linked(masks)
    expect(read()).toEqual(Array(4).fill(row(NO_COPY, NO_COPY)))
    o.linkset.breakOff(o.linkset.prims[1]!)
    const own = [0, 1].map(i => (i === noCopy ? row(NO_COPY, NO_COPY) : row(PERM_ALL, PERM_ALL)))
    expect(read()).toEqual([own[0], own[0], own[1], own[1]])
  })

  it.each([
    ['a root with group share and a child without', [{ group: GROUP }, {}], GROUP, [GROUP, 0]],
    ['a root without group share and a child with it', [{}, { group: GROUP }], 0, [0, GROUP]],
  ] as const)("reads the root's group mask from %s, and each prim's own after unlinking", async (_, masks, linkedGroup, own) => {
    const { o, read } = await linked([masks[0], masks[1]])
    expect(read()).toEqual(Array(4).fill(row(PERM_ALL, PERM_ALL, linkedGroup)))
    o.linkset.breakOff(o.linkset.prims[1]!)
    expect(read()).toEqual([own[0], own[0], own[1], own[1]].map(g => row(PERM_ALL, PERM_ALL, g)))
  })

  // In-world (the same probes, for the wider case): linking gave the joining box the root's
  // next-owner mask, and it kept that mask after it was unlinked.
  // In-world (Aditi, SLua Tideland, 2026-12-12, two runs each, for both cases): the root called llCreateLink from
  // LSL and from SLua, then llBreakLink(2), with an LSL and an SLua reader in each prim. A child
  // with next-owner copy off (548864) under a root with full next-owner rights (581632) read
  // 581632 while linked and after unlinking; the viewer's Link gave the same. The control, a
  // child with full rights under a root with the default mask (532480), read 532480. Linking
  // copies the root's next-owner mask; it doesn't intersect the two.
  const NEXT_DEFAULT = 532480
  const NEXT_FULL = 581632
  const NEXT_NO_COPY = 548864
  it.each([
    ["a wider next-owner mask than the root", NEXT_DEFAULT, NEXT_FULL],
    ["a narrower next-owner mask than the root", NEXT_FULL, NEXT_NO_COPY],
  ])("gives a joining prim with %s the root's next-owner mask, which it keeps after unlinking", async (_, rootNext, childNext) => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const root = await loadLinkset({ world, region: 'home', prims: [{ scripts: readers('root') }] })
    const child = await loadLinkset({ world, region: 'home', prims: [{ scripts: readers('child') }] })
    root.linkset.prims[0]!.permMask = { ...root.linkset.prims[0]!.permMask, next: rootNext }
    child.linkset.prims[0]!.permMask = { ...child.linkset.prims[0]!.permMask, next: childNext }
    const scripts = { ...root.scripts, ...child.scripts }
    for (const script of Object.values(scripts)) script.start()
    const read = () => ['root-lsl', 'root-slua', 'child-lsl', 'child-slua'].map((name) => {
      const script = scripts[name]!
      script.fire('link_message', { sender_num: 0, num: 0, str: '', id: '' })
      script.linkset.advanceTime(1)
      return script.language === 'slua' ? script.chat.at(-1)!.text.split(',').map(Number) : script.global('read')
    })
    const withNext = (next: number) => [...row(PERM_ALL, PERM_ALL).slice(0, 8), next, next]
    expect(read()).toEqual([withNext(rootNext), withNext(rootNext), withNext(childNext), withNext(childNext)])
    root.linkset.absorb(child.linkset)
    expect(read()).toEqual(Array(4).fill(withNext(rootNext)))
    root.linkset.breakOff(root.linkset.prims[1]!)
    expect(read()).toEqual(Array(4).fill(withNext(rootNext)))
  })

  // In-world (LSL, two runs): llGetObjectDetails(llGetKey(), [OBJECT_PERMS]) in each prim read the
  // same AND of base and owner as llGetObjectPermMask, but its own group mask: under a root with
  // group share, a child without it read 0 there while llGetObjectPermMask(MASK_GROUP) read 573440.
  // OBJECT_PERMS_COMBINED in both prims of the no-copy linkset read 548864, 548864, 0, 0, 532480.
  it.each([
    ['a copyable root and a no-copy child', [{}, { base: NO_COPY, owner: NO_COPY }], [[NO_COPY, NO_COPY, 0], [NO_COPY, NO_COPY, 0]]],
    ['a root with group share and a child without', [{ group: GROUP }, {}], [[PERM_ALL, PERM_ALL, GROUP], [PERM_ALL, PERM_ALL, 0]]],
    ['a root without group share and a child with it', [{}, { group: GROUP }], [[PERM_ALL, PERM_ALL, 0], [PERM_ALL, PERM_ALL, GROUP]]],
  ] as const)("reads OBJECT_PERMS in each prim of %s with the linkset's base and owner and the prim's own group", async (_, masks, reads) => {
    const o = await loadLinkset({ prims: [{}, {}] })
    o.linkset.prims.forEach((prim, i) => { prim.permMask = { ...prim.permMask, ...masks[i] } })
    const perms = await Promise.all(o.linkset.prims.map(async (host, i) => {
      const s = await loadScript({ host, scriptName: `perms${i}`,
        source: 'list out; default { state_entry() { out = llGetObjectDetails(llGetKey(), [OBJECT_PERMS, OBJECT_PERMS_COMBINED]); } }' })
      s.start()
      return s.global('out')
    }))
    // The combined group mask reads 0 because the reading script has no group rights.
    expect(perms).toEqual(reads.map(([base, owner, group]) => [base, owner, group, 0, 532480, base, owner, 0, 0, 532480]))
  })

  // In-world: two copyable boxes linked, with a no-copy notecard in the child. Every script read
  // MASK_OWNER 2147483647 and MASK_OWNER | MASK_COMBINED 548864. After unlinking, the root read
  // 2147483647 for both and the child still read 548864 combined.
  it("ANDs in every prim's contents with MASK_COMBINED, and only the prim's own after unlinking", async () => {
    const card = makeInventoryItem({ name: 'card', type: InventoryType.NOTECARD,
      permMask: { base: NO_COPY, owner: NO_COPY, group: 0, everyone: 0, next: NO_COPY } })
    const { o, read } = await linked([{}, {}], [card])
    const linkedRow = [PERM_ALL, NO_COPY, PERM_ALL, NO_COPY, 0, 0, 0, 0, 532480, 532480]
    expect(read()).toEqual(Array(4).fill(linkedRow))
    o.linkset.breakOff(o.linkset.prims[1]!)
    expect(read()).toEqual([row(PERM_ALL, PERM_ALL), row(PERM_ALL, PERM_ALL), linkedRow, linkedRow])
  })
})

describe('llIsLinkGLTFMaterial', () => {
  // In-world, linkset probe G0/G1: no material anywhere -> 000. After llSetLinkRenderMaterial(2, MAT,
  // 0), pairs (2,0) (2,1) (2,-1) (2,99) (2,6) (2,-2) (1,0) (LINK_SET,0) (LINK_ALL_OTHERS,0)
  // (LINK_ALL_CHILDREN,0) (LINK_THIS,0) (0,0) (3,0) -> 1000000000000.
  it('is TRUE only for a face with a material on the one prim the link names', async () => {
    const s = await inLinkset(`
      out = [gl([2,0, 1,0, 2,-1])];
      llSetLinkRenderMaterial(2, MAT, 0);
      out += gl([2,0, 2,1, 2,-1, 2,99, 2,6, 2,-2, 1,0, -1,0, -2,0, -3,0, -4,0, 0,0, 3,0]);
    `)
    expect(s.global('out')).toEqual(['000', '1000000000000'])
  })

  // In-world, linkset probe G2: the child with MAT on every face, pairs (2,-1) (2,5)
  // (LINK_ALL_CHILDREN,0) (LINK_ALL_CHILDREN,-1) (2,-2) -> 11001. Lone and linkset probe F1: MAT on
  // face 0 only, faces -1, -2, -5, -100, -2147483648 and 0 of LINK_THIS -> 000001. F2: MAT on every
  // face but 3, faces -1, -2, -7 then 0..5 -> 000111011.
  it('reads every face for any negative face', async () => {
    const s = await inLinkset(`
      llSetLinkRenderMaterial(2, MAT, ALL_SIDES);
      out = [gl([2,-1, 2,5, -3,0, -3,-1, 2,-2])];
      clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, 0);
      out += gl([-4,-1, -4,-2, -4,-5, -4,-100, -4,-2147483648, -4,0]);
      clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, ALL_SIDES); llSetLinkRenderMaterial(LINK_THIS, NULL_KEY, 3);
      out += gl([-4,-1, -4,-2, -4,-7]) + faces(LINK_THIS);
    `)
    expect(s.global('out')).toEqual(['11001', '000001', '000111011'])
  })

  // In-world, linkset probe G: MAT on face 0 of the root, pairs (0,0) (1,0) (LINK_SET,0)
  // (LINK_ALL_OTHERS,0) (LINK_ALL_CHILDREN,0) (LINK_THIS,0) (2,0) -> 0100010. Lone probe G, the same
  // pairs -> 1100010: unlike llGetLinkNumberOfSides, an unlinked prim answers to LINK_ROOT.
  it('reads link 0 and LINK_ROOT as an unlinked prim', async () => {
    const body = 'clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, 0); out = [gl([0,0, 1,0, -1,0, -2,0, -3,0, -4,0, 2,0])];'
    expect((await inLinkset(body)).global('out')).toEqual(['0100010'])
    expect((await alone(body)).global('out')).toEqual(['1100010'])
  })

  // In-world, linkset probe G8: a face with only legacy normal and specular maps -> 0. G10: a key
  // that is not a material asset -> 1, and PRIM_RENDER_MATERIAL reads that key back.
  it('is FALSE for legacy maps and TRUE for any material key', async () => {
    const s = await inLinkset(`
      llSetLinkPrimitiveParamsFast(2, [PRIM_NORMAL, 4, TEXTURE_BLANK, <1,1,0>, ZERO_VECTOR, 0.0,
        PRIM_SPECULAR, 4, TEXTURE_BLANK, <1,1,0>, ZERO_VECTOR, 0.0, <1,1,1>, 51, 0]);
      out = [gl([2,4])];
      llSetLinkRenderMaterial(2, "00000000-0000-0000-0000-000000000123", 0);
      out += gl([2,0]) + rm(2, 0);
    `)
    expect(s.global('out')).toEqual(['0', '100000000-0000-0000-0000-000000000123'])
  })
})

describe('llSetLinkRenderMaterial', () => {
  // In-world, linkset probe T: llGetTime() after one call -> 0.222097.
  it('takes 0.2 seconds', async () => {
    const s = await inLinkset('llResetTime(); llSetLinkRenderMaterial(2, MAT, 0); out = [llGetTime()];')
    expect(s.global('out')).toEqual([expect.closeTo(0.2, 5)])
  })

  // In-world, linkset probe: root then LINK_ALL_OTHERS, LINK_ALL_CHILDREN, 99, link 5 and link 0
  // (G3, G5, G6, G6b) -> only the prims each flag names change, and a missing face or link is
  // skipped silently. Lone and linkset probes L0/L1/LS/LO/LC, MAT on face 0 through each link:
  // linkset (root reads) 000000 100000 100000 000000 000000, lone 100000 000000 100000 000000 000000.
  it('sets the face on each prim the link names', async () => {
    const s = await inLinkset(`
      llSetLinkRenderMaterial(LINK_THIS, MAT, 1);
      out = [gl([-4,1, 1,1, 0,1, 1,0, -4,-1])];
      llSetLinkRenderMaterial(LINK_ALL_OTHERS, MAT, 2);
      out += gl([1,2, 2,2, 2,1]);
      llSetLinkRenderMaterial(LINK_ALL_CHILDREN, MAT, 3);
      out += gl([2,3, 1,3]);
      llSetLinkRenderMaterial(2, MAT, 99);
      llSetLinkRenderMaterial(5, MAT, 0);
      llSetLinkRenderMaterial(0, MAT, 4);
      out += gl([2,4, 1,4]);
    `)
    expect(s.global('out')).toEqual(['11000', '010', '10', '00'])
    expect(errors(s)).toEqual([])
    const links = `
      clr(); llSetLinkRenderMaterial(0, MAT, 0); out = [faces(LINK_THIS)];
      clr(); llSetLinkRenderMaterial(1, MAT, 0); out += faces(LINK_THIS);
      clr(); llSetLinkRenderMaterial(LINK_SET, MAT, 0); out += faces(LINK_THIS);
      clr(); llSetLinkRenderMaterial(LINK_ALL_OTHERS, MAT, 0); out += faces(LINK_THIS);
      clr(); llSetLinkRenderMaterial(LINK_ALL_CHILDREN, MAT, 0); out += faces(LINK_THIS);
    `
    expect((await inLinkset(links)).global('out')).toEqual(['000000', '100000', '100000', '000000', '000000'])
    expect((await alone(links)).global('out')).toEqual(['100000', '000000', '100000', '000000', '000000'])
  })

  // In-world, probes F3/F4/F5: MAT on face -2 or -100 -> every face; on face 6 of a box -> none.
  it('sets every face for any negative face and skips a face past the last', async () => {
    const s = await alone(`
      clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, -2); out = [faces(LINK_THIS)];
      clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, -100); out += faces(LINK_THIS);
      clr(); llSetLinkRenderMaterial(LINK_THIS, MAT, 6); out += faces(LINK_THIS);
    `)
    expect(s.global('out')).toEqual(['111111', '111111', '000000'])
  })

  // In-world, linkset probe G12: a base colour override set on a face with a material reads ""
  // after llSetLinkRenderMaterial sets the material again. G7: NULL_KEY on ALL_SIDES clears the
  // child -> 000.
  it('clears the glTF overrides with a new material and the material with NULL_KEY', async () => {
    const s = await inLinkset(`
      llSetLinkRenderMaterial(2, MAT, ALL_SIDES);
      out = [gl([2,-1, 2,2, 2,3])];
      llSetLinkPrimitiveParamsFast(2, [PRIM_GLTF_BASE_COLOR, 1, "", "", "", "", <1,0,0>, "", "", "", ""]);
      out += llList2String(llGetLinkPrimitiveParams(2, [PRIM_GLTF_BASE_COLOR, 1]), 4);
      llSetLinkRenderMaterial(2, MAT, 1);
      out += llList2String(llGetLinkPrimitiveParams(2, [PRIM_GLTF_BASE_COLOR, 1]), 4);
      llSetLinkRenderMaterial(2, NULL_KEY, ALL_SIDES);
      out += gl([2,-1, 2,2, 2,3]);
    `)
    expect(s.global('out')).toEqual(['111', '<1.000000, 0.000000, 0.000000>', '', '000'])
  })

  // In-world, linkset probe G4, G9, E1, E3, E4 with the DEBUG_CHANNEL listener: "" on LINK_SET and
  // ALL_SIDES, "" on face 0, "nope" on face 0, "nope2" on missing link 5, "nope3" on LINK_SET face 0
  // and "nope4" on face 99 each left every face as it was, and each said
  // "Could not find render material '<name>'.".
  it('reports "" and an unknown name and leaves the faces alone', async () => {
    const s = await inLinkset(`
      llSetLinkRenderMaterial(LINK_THIS, MAT, 1);
      llSetLinkRenderMaterial(2, MAT, ALL_SIDES);
      llSetLinkRenderMaterial(LINK_SET, "", ALL_SIDES);
      out = [gl([1,1, 2,0, 2,-1, 1,-1])];
      llSetLinkRenderMaterial(2, "", 0);
      llSetLinkRenderMaterial(2, "nope", 0);
      llSetLinkRenderMaterial(5, "nope2", 0);
      llSetLinkRenderMaterial(LINK_SET, "nope3", 0);
      llSetLinkRenderMaterial(2, "nope4", 99);
      out += gl([2,-1, 1,0]) + rm(2, 0);
    `)
    expect(s.global('out')).toEqual(['1110', `10${MAT}`])
    expect(errors(s)).toEqual([
      "Could not find render material ''.",
      "Could not find render material ''.",
      "Could not find render material 'nope'.",
      "Could not find render material 'nope2'.",
      "Could not find render material 'nope3'.",
      "Could not find render material 'nope4'.",
    ])
  })

  // In-world, probe p3: "ornate metal" in the root's inventory, set on face 1 of the child and of
  // the root -> the child reads the material's key and the root reads "ornate metal".
  it('finds a material item in the inventory of the prim the script is in', async () => {
    const ornate = makeInventoryItem({ name: 'ornate metal', type: InventoryType.MATERIAL, key: MAT })
    const s = await inLinkset(`
      llSetLinkRenderMaterial(2, "ornate metal", 1);
      llSetLinkRenderMaterial(LINK_THIS, "ornate metal", 1);
      out = [rm(2, 1), rm(1, 1)];
    `, [ornate])
    expect(s.global('out')).toEqual([MAT, 'ornate metal'])
  })
})

describe('llSetRenderMaterial', () => {
  // In-world, probe p3 with the DEBUG_CHANNEL listener: MAT on every face, then "" on face 0, "nope6"
  // on face 1 and "" on face 99 -> faces 0 and 1 kept MAT, and each call said
  // "Could not find render material '<name>'.". NULL_KEY on face 0 then cleared it, silently.
  it('reports "" and an unknown name and leaves the face alone', async () => {
    const s = await alone(`
      llSetRenderMaterial(MAT, ALL_SIDES);
      llSetRenderMaterial("", 0);
      llSetRenderMaterial("nope6", 1);
      llSetRenderMaterial("", 99);
      out = [rm(LINK_THIS, 0), rm(LINK_THIS, 1)];
      llSetRenderMaterial(NULL_KEY, 0);
      out += rm(LINK_THIS, 0);
    `)
    expect(s.global('out')).toEqual([MAT, MAT, '00000000-0000-0000-0000-000000000000'])
    expect(errors(s)).toEqual([
      "Could not find render material ''.",
      "Could not find render material 'nope6'.",
      "Could not find render material ''.",
    ])
  })

  // In-world, lone probe R1 and R5: MAT on face -2 -> every face; on face 6 of a box -> none.
  it('sets every face for any negative face and skips a face past the last', async () => {
    const s = await alone(`
      clr(); llSetRenderMaterial(MAT, -2); out = [faces(LINK_THIS)];
      clr(); llSetRenderMaterial(MAT, 6); out += faces(LINK_THIS);
    `)
    expect(s.global('out')).toEqual(['111111', '000000'])
  })
})
