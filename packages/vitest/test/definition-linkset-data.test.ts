import { describe, expect, it } from 'vitest'
import { loadLinkset, World, type ObjectInput } from '../src/index.js'

const OWNER = 'a0000000-0000-4000-8000-000000000001'

async function rezTwice(payload: ObjectInput) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  const rezzer = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 128, y: 128, z: 30 }, prims: [{
    objects: { payload },
    scripts: [{ name: 'rezzer', source: { source: `default { state_entry() {
      llRezObject("payload", llGetPos() + <0,0,1>, ZERO_VECTOR, ZERO_ROTATION, 1);
      llRezObject("payload", llGetPos() + <0,0,2>, ZERO_VECTOR, ZERO_ROTATION, 2);
    } }` } }],
  }] })
  rezzer.scripts['rezzer']!.start()
  return world.linksets.filter(object => object !== rezzer.linkset).map(object => object.allScripts()[0]!)
}

// https://wiki.secondlife.com/wiki/LlLinksetDataRead
// https://wiki.secondlife.com/wiki/LlLinksetDataWrite
describe('linksetData on a linkset or object definition', () => {
  it('is in the store when state_entry runs', async () => {
    const { scripts } = await loadLinkset({ linksetData: { pos: '<1, 2, 3>' }, prims: [{ scripts: [{ name: 's', source: { source:
      'string pos; default { state_entry() { pos = llLinksetDataRead("pos"); } }' } }] }] })
    scripts['s']!.start()
    expect(scripts['s']!.global('pos')).toBe('<1, 2, 3>')
  })

  it('is read by the first run of a started SLua object at the top level', async () => {
    const [child] = await rezTwice({ started: true, linksetData: { pos: 'saved' }, prims: [{ scripts: [{ name: 'child', language: 'slua',
      source: { source: 'pos = ll.LinksetDataRead("pos")', filename: 'child.luau' } }] }] })
    expect(child!.global('pos')).toBe('saved')
  })

  it('is read by the state_entry of a started LSL object', async () => {
    const [child] = await rezTwice({ started: true, linksetData: { pos: 'saved' }, prims: [{ scripts: [{ name: 'child', source: { source:
      'string pos; default { state_entry() { pos = llLinksetDataRead("pos"); } }' } }] }] })
    expect(child!.global('pos')).toBe('saved')
  })

  it('stores a protected entry that reads back only with its password', async () => {
    const { scripts } = await loadLinkset({ linksetData: { secret: { value: 'v', password: 'pw' }, open: { value: 'o' } },
      prims: [{ scripts: [{ name: 's', source: { source: `string right; string wrong; string bare; string open;
        default { state_entry() {
          right = llLinksetDataReadProtected("secret", "pw");
          wrong = llLinksetDataReadProtected("secret", "nope");
          bare = llLinksetDataRead("secret");
          open = llLinksetDataRead("open");
        } }` } }] }] })
    const s = scripts['s']!
    s.start()
    expect(s.global('right')).toBe('v')
    expect(s.global('wrong')).toBe('')
    expect(s.global('bare')).toBe('')
    expect(s.global('open')).toBe('o')
    expect(s.linksetData.get('open')).toEqual({ value: 'o', password: '' })
  })

  it('raises no linkset_data event', async () => {
    const { scripts } = await loadLinkset({ linksetData: { k: 'v' }, prims: [{ scripts: [{ name: 's', source: { source:
      `integer events; string k;
      default { state_entry() { k = llLinksetDataRead("k"); } linkset_data(integer a, string k, string v) { ++events; } }` } }] }] })
    const s = scripts['s']!
    s.start()
    expect(s.global('k')).toBe('v')
    expect(s.global('events')).toBe(0)
  })

  it('starts every copy rezzed from a saved object with the data, kept apart from the others', async () => {
    const copies = await rezTwice({ started: true, linksetData: { k: 'saved' }, prims: [{ scripts: [{ name: 'child', source: { source: `
      string seen;
      default { on_rez(integer p) { seen = llLinksetDataRead("k"); llLinksetDataWrite("k", "copy " + (string)p); } }` } }] }] })
    expect(copies).toHaveLength(2)
    expect(copies.map(c => c.global('seen'))).toEqual(['saved', 'saved'])
    expect(copies.map(c => c.linksetData.get('k')?.value)).toEqual(['copy 1', 'copy 2'])
  })

  it('keeps the data in an object that was not started', async () => {
    const [child] = await rezTwice({ linksetData: { k: 'saved' }, prims: [{ scripts: [{ name: 'child', source: { source:
      'string seen; default { state_entry() { seen = llLinksetDataRead("k"); } }' } }] }] })
    expect(child!.global('seen')).toBe('saved')
  })

  // The store holds 131072 bytes: each pair costs its UTF-8 key and value bytes, plus 32 when
  // protected (pinned in linksetdata.test.ts). There is no separate limit on a key or a value.
  it('accepts entries that fill the store exactly', async () => {
    const { linkset } = await loadLinkset({ linksetData: { a: 'x'.repeat(65535), b: { value: 'x'.repeat(65503), password: 'pw' } }, prims: [{}] })
    expect(linkset.linksetData.size).toBe(2)
  })

  it('throws when the entries overflow the store, naming the key that does not fit', async () => {
    await expect(loadLinkset({ linksetData: { a: 'x'.repeat(65535), big: 'x'.repeat(65535) }, prims: [{}] }))
      .rejects.toThrow(/'big'.*131072/)
    await expect(loadLinkset({ linksetData: { a: 'x'.repeat(65535), big: { value: 'x'.repeat(65504), password: 'pw' } }, prims: [{}] }))
      .rejects.toThrow(/'big'/)
  })

  it('throws for an oversized entry in an inventory object definition', async () => {
    await expect(loadLinkset({ prims: [{ objects: { payload: { started: true, linksetData: { huge: 'é'.repeat(65536) }, prims: [{}] } } }] }))
      .rejects.toThrow(/'huge'/)
  })

  it('throws for an empty key or an empty value', async () => {
    await expect(loadLinkset({ linksetData: { '': 'v' }, prims: [{}] })).rejects.toThrow(/empty key/)
    await expect(loadLinkset({ linksetData: { k: '' }, prims: [{}] })).rejects.toThrow(/'k'.*empty value/)
    await expect(loadLinkset({ linksetData: { k: { value: '', password: 'pw' } }, prims: [{}] })).rejects.toThrow(/'k'.*empty value/)
  })
})
