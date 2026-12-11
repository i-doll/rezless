import { describe, expect, it } from 'vitest'
import { CHANGED_REGION, CHANGED_REGION_START, CHANGED_TELEPORT } from '@rezless/vm'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LSL_http_server#URL_Lifetime_Limitations
// URLs are lost when the object is rezzed or changes region, or the region restarts; the
// script has to request a new one.
//
// In-world (Aditi, SLua Tideland and SLua Tombolo, one avatar, 2026-12-11): a probe took a URL in
// state_entry, logged every event with llGetFreeURLs, and answered requests with 200 "alive".
// - Taken and rezzed again: the old URL answered 404 "cap not found" right after the take; the
//   rezzed copy got on_rez with llGetFreeURLs back at 20000 and no http_request.
// - Worn from the ground (attach from world): the URL still answered 200.
// - Teleported within SLua Tideland while worn: changed(CHANGED_TELEPORT), the URL still answered.
// - Teleported to SLua Tombolo while worn: changed(CHANGED_TELEPORT | CHANGED_REGION), the old URL
//   answered 404 at once on arrival, llGetFreeURLs went up by one, and no http_request came.
//   The same held for a URL taken in SLua Tombolo after teleporting back to SLua Tideland.
// - Detached to inventory: the URL answered 404 four seconds later. Worn again: on_rez, then
//   attach, with the URL gone and no http_request. A quick attach(NULL_KEY) ran before the object
//   left and still counted the URL in llGetFreeURLs. One that ran a 6 s busy loop let the object
//   go to inventory at once: the URL answered 404 one second after the detach, and the handler only
//   ran after the next wear, following on_rez, with the URL already free.
// - Dropped to the ground while worn: the URL still answered 200.

const OWNER = '00000000-0000-0000-0000-00000000a001'

const PROBE = `
  string url;
  list log;
  default {
    state_entry() { llRequestURL(); }
    on_rez(integer p) { log += "on_rez " + (string)llGetFreeURLs(); }
    attach(key id) { log += "attach " + (string)(id != NULL_KEY); }
    changed(integer c) { log += "changed " + (string)c; }
    http_request(key id, string m, string b) {
      if (m == URL_REQUEST_GRANTED) { url = b; log += "granted"; }
      else if (m == URL_REQUEST_DENIED) log += "denied";
      else llHTTPResponse(id, 200, "alive");
    }
    link_message(integer s, integer n, string m, key k) { log += "free " + (string)llGetFreeURLs(); }
  }
`

async function fixture() {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addRegion('north', { x: 0, y: 256 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident', position: { x: 118, y: 48, z: 30 } })
  const load = async (region = 'home') => {
    const loaded = await loadLinkset({ world, region, owner: OWNER, prims: [{ scripts: [{ name: 'probe', source: { source: PROBE } }] }] })
    const script = loaded.scripts['probe']!
    script.start()
    loaded.linkset.advanceTime(0)
    return { linkset: loaded.linkset, script }
  }
  const { linkset, script } = await load()
  const url = script.urls[0]!
  const advance = (ms: number) => linkset.advanceTime(ms)
  const teleport = (region: 'home' | 'north', x = 118) => {
    const corner = world.corner(region)
    expect(world.teleportAvatar(avatar, { x: corner.x + x, y: corner.y + 48, z: 30 })).toBe(true)
  }
  const log = (s = script) => s.global('log') as string[]
  const free = (s = script) => {
    s.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    return log(s).at(-1)
  }
  const status = (s = script, at = url) => s.sendHttpRequest(at + '/x').response?.status
  return { world, avatar, linkset, script, url, advance, teleport, log, free, status, load }
}

describe('URLs on rez', () => {
  it('a rezzed copy holds no URL, gets on_rez with every URL free, and the old URL gets a 404', async () => {
    const f = await fixture()
    const copy = f.linkset.copy({ world: f.world, region: 'home', owner: OWNER })
    f.linkset.remove()
    for (const script of copy.allScripts()) script.queueRez()
    copy.advanceTime(100)
    const rezzed = copy.allScripts()[0]!
    expect(rezzed.urls).toEqual([])
    expect(f.log(rezzed)).toEqual(['granted', 'on_rez 20000'])
    expect(f.status(rezzed)).toBe(404)
  })
})

describe('URLs of a worn object', () => {
  it('keeps the URL when worn from the ground', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    expect(f.script.urls).toEqual([f.url])
    expect(f.status()).toBe(200)
  })

  it('keeps the URL when dropped to the ground', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.dropFromAvatar()
    f.advance(100)
    expect(f.script.urls).toEqual([f.url])
    expect(f.status()).toBe(200)
  })

  it('releases the URL on detach, and the script hears nothing of it when worn again', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.linkset.detachFromAvatar()
    f.advance(100)
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    expect(f.log()).toEqual(['granted', 'attach 1', 'attach 0', 'on_rez 38', 'attach 1'])
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
  })

  // In-world: a quick attach(NULL_KEY) read llGetFreeURLs one lower than after the next wear, from
  // the wearer's pool of 38 (see url-pool.test.ts).
  it.each([
    ['LSL', `list log; default {
      state_entry() { llRequestURL(); }
      attach(key id) { log += [id != NULL_KEY, llGetFreeURLs()]; } }`, undefined],
    ['SLua', `log = {}
      ll.RequestURL()
      LLEvents:on("attach", function(id) table.insert(log, id ~= NULL_KEY); table.insert(log, ll.GetFreeURLs()) end)`, 'slua' as const],
  ])('%s: a quick attach(NULL_KEY) still counts the URL as held, and it is gone once the object is in inventory', async (_, source, language) => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER,
      prims: [{ scripts: [{ name: 'probe', source: { source }, ...(language ? { language } : {}) }] }] })
    const script = scripts['probe']!
    script.start()
    linkset.advanceTime(100)
    const url = script.urls[0]!
    linkset.attachToAvatar(OWNER, 5)
    linkset.advanceTime(100)
    linkset.detachFromAvatar()
    linkset.advanceTime(100)
    const log = script.global('log')
    expect(Array.isArray(log) ? log : Object.values(log as Record<string, unknown>)).toEqual([1, 37, 0, 37])
    expect(script.urls).toEqual([])
    expect(script.sendHttpRequest(url + '/x').response?.status).toBe(404)
  })

  it('a quick attach(NULL_KEY) paced into the next frame still counts the URL as held', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{ name: 'probe', source: { source: `list log; default {
      state_entry() { llRequestURL(); }
      link_message(integer s, integer n, string m, key k) { log += "lm"; }
      attach(key id) { log += [id != NULL_KEY, llGetFreeURLs()]; } }` } }] }] })
    const script = scripts['probe']!
    script.start()
    linkset.attachToAvatar(OWNER, 5)
    linkset.advanceTime(100)
    script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    linkset.detachFromAvatar()
    linkset.advanceTime(100)
    expect(script.global('log')).toEqual([1, 37, 'lm', 0, 37])
    expect(script.urls).toEqual([])
  })

  // In-world (Aditi, SLua Tideland, 2026-12-11, two runs): a quick attach(NULL_KEY) that called
  // llRequestURL saw llGetFreeURLs, read from the wearer's pool, drop by one, but no http_request
  // (granted or denied) ever arrived, before or after the next wear, and the object came back
  // holding no URL. When the handler only ran after the next wear, its request was granted as usual.
  it.each([
    ['LSL', `list log; integer chain;
      default {
        attach(key id) {
          if (id != NULL_KEY) return;
          log += llGetFreeURLs(); llRequestURL(); log += llGetFreeURLs();
        }
        http_request(key id, string m, string b) {
          log += m;
          if (m == URL_REQUEST_GRANTED && ++chain < 3) llRequestURL();
        }
      }`, undefined],
    ['SLua', `log = {}
      local chain = 0
      LLEvents:on("attach", function(id)
        if id ~= NULL_KEY then return end
        table.insert(log, ll.GetFreeURLs()); ll.RequestURL(); table.insert(log, ll.GetFreeURLs())
      end)
      LLEvents:on("http_request", function(id, m, b)
        table.insert(log, m)
        chain += 1
        if m == URL_REQUEST_GRANTED and chain < 3 then ll.RequestURL() end
      end)`, 'slua' as const],
  ])('%s: a URL a quick attach(NULL_KEY) requests is never granted, and no chain of requests follows', async (_, source, language) => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER,
      prims: [{ scripts: [{ name: 'probe', source: { source }, ...(language ? { language } : {}) }] }] })
    const script = scripts['probe']!
    script.start()
    linkset.attachToAvatar(OWNER, 5)
    linkset.advanceTime(100)
    linkset.detachFromAvatar()
    linkset.advanceTime(4000)
    const log = () => { const l = script.global('log'); return Array.isArray(l) ? l : Object.values(l as Record<string, unknown>) }
    expect(log()).toEqual([38, 37])
    expect(script.urls).toEqual([])
    linkset.attachToAvatar(OWNER, 5)
    linkset.advanceTime(4000)
    expect(log()).toEqual([38, 37])
    expect(script.urls).toEqual([])
  })

  it('keeps a URL taken after a quick wear again before the detach notification ran', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.linkset.detachFromAvatar()
    f.linkset.attachToAvatar(OWNER, 5)
    f.script.fire('state_entry')
    f.advance(100)
    expect(f.script.urls).toHaveLength(1)
    expect(f.script.urls[0]).not.toBe(f.url)
    expect(f.status()).toBe(404)
  })

  // In-world: with attach(NULL_KEY) busy for 6 s, the URL answered 404 one second after the detach.
  it('releases the URL at once when the script is busy in a handler at the detach', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.script.mock('llGetFreeURLs', () => { f.linkset.detachFromAvatar(); return 0 })
    f.script.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
  })

  // In-world (Aditi, SLua Tideland, two avatars, 2026-12-11): fivebot wore a URL holder and logged
  // off while i doll's object and an outside client requested the URL every second. It answered 200
  // until the logout and 404 within about a second of it. Logged on again, the holder got on_rez
  // and attach with the URL gone, and the old URL still answered 404.
  it('releases the URL at once when the wearer logs off, and it stays gone after the log on', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    expect(f.world.logOffAvatar(f.avatar)).toBe(true)
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
    expect(f.world.logOnAvatar(f.avatar)).toBe(true)
    f.advance(2500)
    expect(f.log()).toEqual(['granted', 'attach 1', 'on_rez 38', 'attach 1'])
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
  })

  it('keeps the URL over a teleport within the region', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.teleport('home', 100)
    f.advance(1000)
    expect(f.log().at(-1)).toBe(`changed ${CHANGED_TELEPORT}`)
    expect(f.script.urls).toEqual([f.url])
    expect(f.status()).toBe(200)
  })

  it('releases the URL on a teleport to another region, before changed and without an http_request', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.teleport('north')
    expect(f.script.urls).toEqual([])
    expect(f.status()).toBe(404)
    f.advance(1000)
    expect(f.log()).toEqual(['granted', 'attach 1', `changed ${CHANGED_TELEPORT | CHANGED_REGION}`])
  })

  it('releases a URL taken in the new region on the way back', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.teleport('north')
    f.advance(1000)
    f.script.fire('state_entry')
    f.advance(100)
    const second = f.script.urls[0]!
    expect(second).toBeDefined()
    f.teleport('home')
    f.advance(1000)
    expect(f.script.urls).toEqual([])
    expect(f.status(f.script, second)).toBe(404)
  })

  it('leaves the URLs of objects that stay behind', async () => {
    const f = await fixture()
    f.teleport('north')
    f.advance(1000)
    expect(f.script.urls).toEqual([f.url])
    expect(f.status()).toBe(200)
  })
})

describe('World.restartRegion', () => {
  // Not measured: restarting a region needs estate rights the probe avatars don't have. This
  // follows the wiki: https://wiki.secondlife.com/wiki/Changed (CHANGED_REGION_START, "The region
  // this object is in has just come online") and the URL lifetime limits above.
  it('releases every URL in the region and fires changed(CHANGED_REGION_START), keeping script state', async () => {
    const f = await fixture()
    const other = await f.load()
    f.world.restartRegion('home')
    expect(f.script.urls).toEqual([])
    expect(other.script.urls).toEqual([])
    expect(f.status()).toBe(404)
    f.advance(100)
    expect(f.log()).toEqual(['granted', `changed ${CHANGED_REGION_START}`])
    expect(f.log(other.script)).toEqual(['granted', `changed ${CHANGED_REGION_START}`])
    expect(f.free()).toBe('free 20000')
  })

  it('releases a stopped script\'s URLs without an event', async () => {
    const f = await fixture()
    f.script.running = false
    f.world.restartRegion('home')
    f.advance(100)
    expect(f.script.urls).toEqual([])
    expect(f.log()).toEqual(['granted'])
  })

  it('throws for a region the world does not have', async () => {
    const f = await fixture()
    expect(() => f.world.restartRegion('nowhere')).toThrow("no region named 'nowhere'")
  })

  it('leaves other regions alone', async () => {
    const f = await fixture()
    const away = await f.load('north')
    const url = away.script.urls[0]!
    f.world.restartRegion('home')
    f.advance(100)
    expect(away.script.urls).toEqual([url])
    expect(f.status(away.script, url)).toBe(200)
    expect(f.log(away.script)).toEqual(['granted'])
  })

  it('releases the URLs of objects worn in the region', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.advance(100)
    f.world.restartRegion('home')
    f.advance(100)
    expect(f.script.urls).toEqual([])
    expect(f.log().at(-1)).toBe(`changed ${CHANGED_REGION_START}`)
  })
})

describe('firing events by hand', () => {
  it('on_rez and changed leave the URLs as they were', async () => {
    const f = await fixture()
    f.script.fire('on_rez', { start_param: 0 })
    f.script.fire('changed', { changes: CHANGED_REGION | CHANGED_TELEPORT })
    f.script.fire('changed', { changes: CHANGED_REGION_START })
    expect(f.script.urls).toEqual([f.url])
    expect(f.status()).toBe(200)
  })
})
