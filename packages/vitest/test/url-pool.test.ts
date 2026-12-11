import { describe, expect, it } from 'vitest'
import { attemptViewerAttach, loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlGetFreeURLs
// https://wiki.secondlife.com/wiki/LSL_http_server#Resource_Limitations
// Attachments take their URLs from the wearer's own pool of 38, rezzed objects from the region's.
//
// In-world (Aditi, SLua Tideland, i doll, 2026-12-11): probe objects took URLs on command and said
// llGetFreeURLs after each step. The viewer's own scripted attachment held one URL throughout.
// - Worn, a probe read 37 while rezzed probes read 20000. A request from a rezzed probe lowered
//   the region's count to 19999 and left the worn one at 37; a request from a worn probe lowered
//   the worn count by one and left the region's alone. A HUD attachment read the same count.
// - Worn from the ground, a probe holding one URL took it from the region's pool to the wearer's.
//   Dropped to the ground, it took it back, and its attach(NULL_KEY) already read 19999. Detached,
//   its attach(NULL_KEY) still read the wearer's pool with its own URLs counted. Three worn probes
//   holding 0, 4 and 1 URLs, detached by one chat command, all read 32 in attach(NULL_KEY): each
//   still counted the others' URLs too.
// - With the wearer's pool used up (37 more URLs taken), every further llRequestURL and
//   llRequestSecureURL got URL_REQUEST_DENIED with an empty body, no error, and the region's count
//   stayed where it was.
// - With the pool used up, wearing a probe that held one URL from the ground failed with "Not
//   enough script resources available to attach object!" and it stayed rezzed with its URL; with one
//   URL free, one holding four failed the same way. A prim with no scripts still attached. Once URLs
//   were released, the same objects attached and brought their URLs along. Worn with "replace"
//   onto the point of the probe holding the 37 URLs, a one-URL holder failed the same way and the
//   occupant stayed on.
// - The probe's own llAttachToAvatar with the pool used up left it rezzed and said "Not enough
//   script resources available for object to attach itself!" on DEBUG_CHANNEL; after a release, the
//   same call attached it.
// - Two avatars: with fivebot's pool used up, i doll's probe holding one URL called
//   llAttachToAvatarTemp with fivebot's PERMISSION_ATTACH. It said the same error, stayed rezzed and
//   kept i doll as its owner and its URL. Once fivebot released URLs, the same call attached it to
//   fivebot, which became its owner, with the URL counted in fivebot's pool.

const OWNER = '00000000-0000-0000-0000-00000000a001'
const OTHER = '00000000-0000-0000-0000-00000000b002'

const PROBE = `
  list log;
  list urls;
  default {
    state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_ATTACH); }
    attach(key id) { log += ["attach", llGetFreeURLs()]; }
    link_message(integer s, integer n, string m, key k) {
      if (m == "free") log += llGetFreeURLs();
      else if (m == "attach") llAttachToAvatar(n);
      else if (m == "release") { for (; n > 0; --n) { llReleaseURL(llList2String(urls, 0)); urls = llDeleteSubList(urls, 0, 0); } }
      else { integer i; for (i = 0; i < n; ++i) llRequestURL(); }
    }
    http_request(key id, string m, string b) {
      if (m == URL_REQUEST_GRANTED) urls += b;
      else if (m == URL_REQUEST_DENIED) log += ["denied", b];
    }
  }
`

async function fixture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  world.addAvatar({ region: 'home', key: OTHER, username: 'other.resident' })
  const load = async (owner = OWNER) => {
    const loaded = await loadLinkset({ world, region: 'home', owner, prims: [{ scripts: [{ name: 'probe', source: { source: PROBE } }] }] })
    const script = loaded.scripts['probe']!
    script.start()
    loaded.linkset.advanceTime(0)
    const send = (str: string, num = 0) => {
      script.fire('link_message', { sender_num: 1, num, str, id: '' })
      loaded.linkset.advanceTime(100)
    }
    const free = () => {
      send('free')
      return (script.global('log') as unknown[]).at(-1)
    }
    const take = (n: number) => {
      for (let i = 0; i < n; ++i) {
        send('take', 1)
        loaded.linkset.advanceTime(1400)
      }
    }
    const log = () => script.global('log') as unknown[]
    return { linkset: loaded.linkset, script, send, free, take, log }
  }
  return { world, load }
}

describe('URL pools', () => {
  // In-world (Aditi, 2026-12-11): fivebot's only worn object was the Firestorm LSL bridge, a HUD
  // that takes a URL at login, and a worn probe read 37 with nothing else worn. A reading with no
  // URL-holding attachment at all was not taken: RLVa exempts the bridge from @remattach, and the
  // other ways to remove it (turning the bridge off in the viewer's settings, or dropping it, which
  // deletes it) take the viewer's scripted chat down with it.
  it('a worn object reads its wearer\'s pool, and its URLs leave the region\'s alone', async () => {
    const { load } = await fixture()
    const worn = await load()
    const rezzed = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    expect(worn.free()).toBe(38)
    expect(rezzed.free()).toBe(20000)
    worn.take(1)
    expect(worn.free()).toBe(37)
    expect(rezzed.free()).toBe(20000)
    rezzed.take(1)
    expect(worn.free()).toBe(37)
    expect(rezzed.free()).toBe(19999)
  })

  it('every attachment of one wearer shares the pool, HUDs too, and other wearers have their own', async () => {
    const { load } = await fixture()
    const hand = await load()
    const hud = await load()
    const other = await load(OTHER)
    hand.linkset.attachToAvatar(OWNER, 5)
    hud.linkset.attachToAvatar(OWNER, 31)
    other.linkset.attachToAvatar(OTHER, 5)
    hand.take(2)
    hud.take(1)
    expect(hand.free()).toBe(35)
    expect(hud.free()).toBe(35)
    expect(other.free()).toBe(38)
  })

  it('denies a request once the pool is used up, with an empty body, and the region does not stand in', async () => {
    const { load } = await fixture()
    const worn = await load()
    const rezzed = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.take(40)
    worn.linkset.advanceTime(1000)
    expect(worn.script.urls).toHaveLength(38)
    expect(worn.log()).toEqual(['attach', 38, 'denied', '', 'denied', ''])
    expect(worn.free()).toBe(0)
    expect(rezzed.free()).toBe(20000)
  })

  it('wearing a URL holder from the ground moves its URLs to the wearer\'s pool, and dropping it moves them back', async () => {
    const { load } = await fixture()
    const holder = await load()
    const worn = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    holder.take(1)
    expect(holder.free()).toBe(19999)
    holder.linkset.attachToAvatar(OWNER, 6)
    expect(worn.free()).toBe(37)
    expect(holder.free()).toBe(37)
    expect(holder.script.urls).toHaveLength(1)
    holder.linkset.dropFromAvatar()
    holder.linkset.advanceTime(100)
    expect(holder.log().slice(-2)).toEqual(['attach', 19999])
    expect(holder.free()).toBe(19999)
    expect(worn.free()).toBe(38)
  })

  it('a detached object\'s attach(NULL_KEY) still reads the wearer\'s pool with its own URLs', async () => {
    const { load } = await fixture()
    const holder = await load()
    const sibling = await load()
    holder.linkset.attachToAvatar(OWNER, 5)
    sibling.linkset.attachToAvatar(OWNER, 6)
    holder.take(1)
    sibling.take(2)
    holder.linkset.detachFromAvatar()
    holder.linkset.advanceTime(100)
    expect(holder.log().slice(-2)).toEqual(['attach', 35])
    expect(holder.script.urls).toEqual([])
    expect(sibling.free()).toBe(36)
  })

  it('objects detached together each count the others\' URLs in attach(NULL_KEY)', async () => {
    const { load } = await fixture()
    const objects = [await load(), await load(), await load()]
    objects.forEach((o, i) => o.linkset.attachToAvatar(OWNER, 5 + i))
    objects[1]!.take(4)
    objects[2]!.take(1)
    for (const o of objects) o.linkset.detachFromAvatar()
    objects[0]!.linkset.advanceTime(100)
    expect(objects.map(o => o.log().slice(-2))).toEqual([['attach', 33], ['attach', 33], ['attach', 33]])
    expect(objects.flatMap(o => o.script.urls)).toEqual([])
    objects[0]!.linkset.attachToAvatar(OWNER, 5)
    expect(objects[0]!.free()).toBe(38)
  })

  it('an object worn again and dropped reads the region\'s pool', async () => {
    const { load } = await fixture()
    const holder = await load()
    holder.linkset.attachToAvatar(OWNER, 5)
    holder.linkset.detachFromAvatar()
    holder.linkset.advanceTime(100)
    holder.linkset.attachToAvatar(OWNER, 5)
    holder.linkset.dropFromAvatar()
    holder.take(1)
    expect(holder.free()).toBe(19999)
  })

  it('matches the wearer\'s key in any case, worn and detaching', async () => {
    const { load } = await fixture()
    const upper = await load()
    const lower = await load()
    upper.linkset.attachToAvatar(OWNER.toUpperCase(), 5)
    lower.linkset.attachToAvatar(OWNER, 6)
    upper.take(1)
    lower.take(1)
    expect(lower.free()).toBe(36)
    upper.linkset.detachFromAvatar()
    upper.linkset.advanceTime(100)
    expect(upper.log().slice(-2)).toEqual(['attach', 36])
  })
})

describe('wearing an object whose URLs do not fit', () => {
  it('leaves it rezzed with its URLs, and wears it once they fit', async () => {
    const { load } = await fixture()
    const worn = await load()
    const holder = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.take(37)
    holder.take(4)
    holder.linkset.attachToAvatar(OWNER, 6)
    expect(holder.linkset.attachment).toBeNull()
    expect(holder.script.urls).toHaveLength(4)
    expect(holder.free()).toBe(19996)
    worn.send('release', 3)
    holder.linkset.attachToAvatar(OWNER, 6)
    expect(holder.linkset.attachment?.point).toBe(6)
    expect(holder.free()).toBe(0)
  })

  it('wears an object that holds no URLs with the pool used up', async () => {
    const { load } = await fixture()
    const worn = await load()
    const empty = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.take(38)
    empty.linkset.attachToAvatar(OWNER, 6)
    expect(empty.linkset.attachment?.point).toBe(6)
  })

  it('llAttachToAvatar says so on DEBUG_CHANNEL and leaves the object rezzed', async () => {
    const { load } = await fixture()
    const worn = await load()
    const holder = await load()
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.take(38)
    holder.script.grantPermissions()
    holder.take(1)
    holder.send('attach', 6)
    expect(holder.linkset.attachment).toBeNull()
    expect(holder.script.chat.filter(c => c.channel === 2147483647).map(c => c.text))
      .toEqual(['Not enough script resources available for object to attach itself!'])
    worn.send('release', 1)
    holder.send('attach', 6)
    expect(holder.linkset.attachment?.point).toBe(6)
  })

  it('llAttachToAvatarTemp onto another avatar whose pool is used up keeps the object, its owner and its URL', async () => {
    const { world, load } = await fixture()
    const full = await load(OTHER)
    full.linkset.attachToAvatar(OTHER, 5)
    full.take(38)
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'probe', source: { source: `
      default {
        state_entry() { llRequestURL(); llRequestPermissions("${OTHER}", PERMISSION_ATTACH); }
        link_message(integer s, integer n, string m, key k) { llAttachToAvatarTemp(6); }
      }` } }] }] })
    const holder = scripts['probe']!
    holder.start()
    holder.grantPermissions()
    linkset.advanceTime(100)
    const attachTemp = () => { holder.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' }); linkset.advanceTime(100) }
    attachTemp()
    expect(linkset.attachment).toBeNull()
    expect(linkset.owner).toBe(OWNER)
    expect(holder.urls).toHaveLength(1)
    expect(holder.chat.filter(c => c.channel === 2147483647).map(c => c.text))
      .toEqual(['Not enough script resources available for object to attach itself!'])
    full.send('release', 1)
    attachTemp()
    expect(linkset.attachment?.avatar).toBe(OTHER)
    expect(linkset.owner).toBe(OTHER)
    expect(full.free()).toBe(0)
  })

  it('a viewer wear is blocked, and with replace the occupant\'s URLs still count and it stays on', async () => {
    const { world, load } = await fixture()
    const worn = await load()
    const holder = await load()
    const avatar = world.avatars[0]!
    worn.linkset.attachToAvatar(OWNER, 5)
    worn.take(38)
    holder.take(1)
    expect(attemptViewerAttach(avatar, holder.linkset, 6)).toBe('blocked')
    expect(attemptViewerAttach(avatar, holder.linkset, 5, true)).toBe('blocked')
    expect(worn.linkset.attachment?.point).toBe(5)
    expect(holder.linkset.attachment).toBeNull()
    worn.send('release', 1)
    expect(attemptViewerAttach(avatar, holder.linkset, 5, true)).toBe('allowed')
    expect(holder.linkset.attachment?.point).toBe(5)
    expect(worn.linkset.attachment).toBeNull()
  })

  it('a viewer wear from inventory is not held back by the URLs it is about to lose', async () => {
    const { world, load } = await fixture()
    const holder = await load()
    const sibling = await load()
    const avatar = world.avatars[0]!
    holder.linkset.attachToAvatar(OWNER, 5)
    sibling.linkset.attachToAvatar(OWNER, 6)
    holder.take(20)
    sibling.take(10)
    holder.linkset.detachFromAvatar()
    expect(attemptViewerAttach(avatar, holder.linkset, 5)).toBe('allowed')
    holder.linkset.advanceTime(100)
    expect(holder.script.urls).toEqual([])
    expect(sibling.free()).toBe(28)
  })

  it('stops counting a detached object once its URLs are gone', async () => {
    const { load } = await fixture()
    const holder = await load()
    const sibling = await load()
    holder.linkset.attachToAvatar(OWNER, 5)
    sibling.linkset.attachToAvatar(OWNER, 6)
    holder.take(3)
    holder.linkset.detachFromAvatar()
    expect(sibling.free()).toBe(35)
    holder.linkset.advanceTime(100)
    expect(sibling.free()).toBe(38)
    holder.linkset.remove()
    expect(sibling.free()).toBe(38)
  })

  it('a pending attach(NULL_KEY) still reads the wearer\'s pool after a stopped sibling script lets go', async () => {
    const { world } = await fixture()
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [
      { name: 'stopped', source: { source: 'default { state_entry() { } }' } },
      { name: 'reader', source: { source: 'list log; default { attach(key id) { log += llGetFreeURLs(); } }' } },
    ] }] })
    for (const script of Object.values(scripts)) script.start()
    linkset.attachToAvatar(OWNER, 5)
    linkset.advanceTime(100)
    scripts['stopped']!.running = false
    linkset.detachFromAvatar()
    linkset.advanceTime(100)
    expect(scripts['reader']!.global('log')).toEqual([38, 38])
  })

  it('tracks a detaching object only while it has scripts to finish', async () => {
    const { detachingFrom } = await import('../../vm/src/builtins/http.js')
    const { world, load } = await fixture()
    const scripted = await load()
    const { linkset: plain } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{}] })
    scripted.linkset.attachToAvatar(OWNER, 5)
    plain.attachToAvatar(OWNER, 6)
    scripted.linkset.detachFromAvatar()
    plain.detachFromAvatar()
    expect(detachingFrom(scripted.linkset)).toBe(OWNER)
    expect(detachingFrom(plain)).toBeUndefined()
    scripted.linkset.advanceTime(100)
    expect(detachingFrom(scripted.linkset)).toBeUndefined()
  })
})
