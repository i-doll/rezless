import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlRequestURL
// Second Life throttles URL requests: an object that made 4 requests in the last 3 seconds has
// its next one denied.
//
// In-world (Aditi, SLua Tideland, i doll, 2026-12-11): probe scripts made llRequestURL and
// llRequestSecureURL calls in turn and logged each request's script time with its answer.
// - A burst of 8 from one script got 4 grants. After a burst of 4: one request 0.8 s or 1.6 s
//   later was denied, a burst of 4 at 2.2 s got none, at 3.0 s two of four (the window's edge),
//   and at 4.0, 4.5, 6.5 and 9.0 s all four.
// - Denied requests count. A burst of 4, then 4 denied 1.0 s later, then 4 at 4.0 s: all four
//   granted. With the denied 4 at 2.0 s instead, the 4 at 4.0 s were all denied. After a burst
//   of 4, 24 requests 0.25 s apart, over 6.4 s, were all denied. 12 requests 0.5 s apart got 4
//   grants and then 8 denials; 12 requests 0.8 s apart were all granted.
// - With the wearer's URLs used up, a worn probe's burst of 4 was denied for want of URLs. A URL
//   released, a request 1.2 s after that burst was still denied; 5 s later a release and a
//   request at once was granted. Requests denied for want of URLs count too.
// - Two scripts in one prim, 8 requests each on one chat command: 2 + 2 grants, then 4 + 0.
//   Two prims rezzed apart, bursting together, got 4 each; linked, the four scripts in the two
//   prims got 4 in all.
// - Two prims that had made 2 and 3 requests, linked at once: the root's script got 2 of 4 more.
//   The object keeps the root's requests and drops the child's. A linked object whose root had
//   just used its 4, unlinked at once: the old child got 4 of 4.
// - A three-prim object whose root had just used its 4: with the root prim unlinked, the root
//   alone got 0 of 4 at once and the two prims still linked got 4 of 4. The root prim keeps the
//   count.
// - A worn probe that used its 4, then detached itself and was worn again as fast as the viewer
//   could, got 4 of 4 on wearing, but each time 3.4 to 3.5 s after the burst: past the window.
//   Whether a re-worn object keeps its count is not settled; rezless keeps it.

const OWNER = '00000000-0000-0000-0000-00000000a001'

const PROBE = `
  list log;
  list urls;
  default {
    link_message(integer s, integer n, string m, key k) {
      if (m == "free") { log += llGetFreeURLs(); return; }
      if (m == "release") { llReleaseURL(llList2String(urls, 0)); urls = llDeleteSubList(urls, 0, 0); return; }
      integer i;
      for (i = 0; i < n; ++i) {
        if (m == "mixed" && i % 2) llRequestSecureURL(); else llRequestURL();
      }
    }
    http_request(key id, string m, string b) {
      if (m == URL_REQUEST_GRANTED) { log += "granted"; urls += b; }
      else if (m == URL_REQUEST_DENIED) log += "denied";
    }
  }
`

async function fixture(prims: string[][] = [['probe']]) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident' })
  const load = async () => {
    const loaded = await loadLinkset({
      world,
      region: 'home',
      owner: OWNER,
      prims: prims.map(names => ({ scripts: names.map(name => ({ name, source: { source: PROBE } })) })),
    })
    for (const s of Object.values(loaded.scripts)) s.start()
    loaded.linkset.advanceTime(0)
    const log = (name = 'probe') => loaded.scripts[name]!.global('log') as unknown[]
    const send = (str: string, n = 0, name = 'probe') => {
      loaded.scripts[name]!.fire('link_message', { sender_num: 1, num: n, str, id: '' })
    }
    const request = (n: number, how = 'plain', name = 'probe') => send(how, n, name)
    const settle = (ms = 0) => loaded.linkset.advanceTime(ms)
    return { loaded, linkset: loaded.linkset, log, send, request, settle }
  }
  return { world, load }
}

const count = (log: unknown[], what: string) => log.filter(e => e === what).length
const G = 'granted'
const D = 'denied'

describe('URL request throttle', () => {
  it('grants 4 requests made at one instant and denies the 5th', async () => {
    const o = await (await fixture()).load()
    o.request(5)
    o.settle()
    expect(o.log()).toEqual([G, G, G, G, D])
  })

  it('denies every request within 3 seconds of 4, and grants 4 again after that', async () => {
    const o = await (await fixture()).load()
    o.request(4)
    o.settle(2200)
    o.request(4)
    o.settle(1800)
    o.request(4)
    o.settle()
    expect(o.log()).toEqual([G, G, G, G, D, D, D, D, D, D, D, D])
    o.settle(3500)
    o.request(5)
    o.settle()
    expect(o.log().slice(12)).toEqual([G, G, G, G, D])
  })

  it('lets through requests 0.8 s apart, and none 0.5 s apart after the first 4', async () => {
    const o = await (await fixture()).load()
    for (let i = 0; i < 12; ++i) {
      o.request(1)
      o.settle(800)
    }
    expect(o.log()).toEqual(Array(12).fill(G))
    o.settle(3000)
    for (let i = 0; i < 12; ++i) {
      o.request(1)
      o.settle(500)
    }
    expect(o.log().slice(12)).toEqual([G, G, G, G, ...Array(8).fill(D)])
  })

  it('counts denied requests', async () => {
    const o = await (await fixture()).load()
    o.request(4)
    o.settle(1000)
    o.request(4)
    o.settle(3100)
    o.request(4)
    o.settle(3100)
    o.request(4)
    o.settle(2000)
    o.request(4)
    o.settle(2000)
    o.request(4)
    o.settle()
    expect(o.log().slice(8, 12)).toEqual([G, G, G, G])
    expect(o.log().slice(12)).toEqual([G, G, G, G, D, D, D, D, D, D, D, D])
  })

  it('leaves llGetFreeURLs unchanged on a throttled request', async () => {
    const o = await (await fixture()).load()
    o.request(4)
    o.settle()
    o.send('free')
    o.request(1)
    o.settle()
    o.send('free')
    const log = o.log()
    expect(log.at(-2)).toBe(D)
    expect(log.at(-1)).toBe(log.at(-3))
  })

  it('counts llRequestURL and llRequestSecureURL together', async () => {
    const o = await (await fixture()).load()
    o.request(6, 'mixed')
    o.settle()
    expect(o.log()).toEqual([G, G, G, G, D, D])
  })

  it('throttles a worn attachment the same way', async () => {
    const o = await (await fixture()).load()
    o.linkset.attachToAvatar(OWNER, 5)
    o.request(5)
    o.settle(2200)
    o.request(1)
    o.settle(3100)
    o.request(1)
    o.settle()
    expect(o.log()).toEqual([G, G, G, G, D, D, G])
  })

  it('counts requests denied for want of URLs', async () => {
    const o = await (await fixture()).load()
    o.linkset.attachToAvatar(OWNER, 5)
    for (let i = 0; i < 38; ++i) {
      o.request(1)
      o.settle(800)
    }
    expect(o.log()).toEqual(Array(38).fill(G))
    o.settle(3000)
    o.request(4)
    o.settle(1000)
    o.send('release')
    o.request(1)
    o.settle(5000)
    o.send('release')
    o.request(1)
    o.settle(100)
    expect(o.log().slice(38)).toEqual([D, D, D, D, D, G])
  })

  it('shares one allowance between the scripts of an object, across its prims', async () => {
    const o = await (await fixture([['a', 'b'], ['c']])).load()
    o.request(8, 'mixed', 'a')
    o.request(8, 'mixed', 'b')
    o.request(8, 'mixed', 'c')
    o.settle()
    expect(count(o.log('a'), G) + count(o.log('b'), G) + count(o.log('c'), G)).toBe(4)
  })

  it('gives each object its own allowance', async () => {
    const f = await fixture()
    const one = await f.load()
    const two = await f.load()
    one.request(8)
    two.request(8)
    one.settle()
    two.settle()
    expect([count(one.log(), G), count(two.log(), G)]).toEqual([4, 4])
  })

  it('keeps the root\'s requests when objects are linked, and drops the child\'s', async () => {
    const f = await fixture()
    const root = await f.load()
    const child = await f.load()
    root.request(2)
    child.request(3)
    root.settle()
    child.settle()
    root.linkset.absorb(child.linkset)
    root.request(4)
    root.settle(100)
    expect(root.log().slice(2)).toEqual([G, G, D, D])
  })

  it('gives a prim unlinked from the object a fresh allowance', async () => {
    const f = await fixture()
    const root = await f.load()
    const child = await f.load()
    root.linkset.absorb(child.linkset)
    root.request(4)
    root.settle(100)
    root.linkset.breakOff(root.linkset.prims[1]!)
    child.request(4)
    root.settle(100)
    expect([root.log(), child.log()]).toEqual([[G, G, G, G], [G, G, G, G]])
  })

  it('keeps the count on the root prim when the root is unlinked, and the rest start fresh', async () => {
    const o = await (await fixture([['root'], ['child'], []])).load()
    o.request(4, 'plain', 'root')
    o.settle(100)
    o.linkset.breakOff(o.linkset.prims[0]!)
    o.request(4, 'plain', 'root')
    o.request(4, 'plain', 'child')
    o.settle(100)
    expect([o.log('root'), o.log('child')]).toEqual([[G, G, G, G, D, D, D, D], [G, G, G, G]])
  })
})
