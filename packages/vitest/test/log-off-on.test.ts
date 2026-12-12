import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/Changed
// https://wiki.secondlife.com/wiki/Attach
// https://wiki.secondlife.com/wiki/On_rez
// https://wiki.secondlife.com/wiki/LlAvatarOnSitTarget
// https://wiki.secondlife.com/wiki/LlGetAgentSize
// https://wiki.secondlife.com/wiki/LlGetObjectDetails
//
// Every "In-world" note below was measured on Aditi in SLua Tideland, 2026-12-11, with two
// avatars on Firestorm (RLVa 2.4.2). One owned a seat with a sit target whose script logged its
// events and read the other avatar five times a second. The other avatar wore a scripted object
// that reported its events to the seat, sat on the seat (or stood beside it), logged off, and
// logged back on about 30 s later. Two seated runs and one standing run.
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CAPTIVE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CHANGED_LINK = 32, PERMISSION_ATTACH = 32, PERMISSION_TRIGGER_ANIMATION = 16
const NULL_KEY = '00000000-0000-0000-0000-000000000000'
const ZERO = { x: 0, y: 0, z: 0 }
const f32 = Math.fround
const SIZE = { x: f32(0.45), y: f32(0.6), z: f32(1.70672) }

const seatSource = `
  key o; list seen; list out;
  list rd() {
    return [llKey2Name(o), llGetUsername(o), llGetDisplayName(o), llGetAgentInfo(o), llGetAnimation(o),
      llGetAgentSize(o), llListFindList(llGetAgentList(AGENT_LIST_REGION, []), [o]) != -1,
      llList2String(llGetAttachedList(o), 0), llGetListLength(llGetObjectDetails(o, [OBJECT_NAME, OBJECT_ROT])),
      llGetListLength(llGetObjectDetails(o, [OBJECT_POS])), llGetAgentLanguage(o)];
  }
  default {
    state_entry() { o = "${CAPTIVE}"; llSitTarget(<0.0, 0.0, 0.6>, ZERO_ROTATION); }
    changed(integer c) {
      seen += ["changed", c, llAvatarOnSitTarget(), llGetNumberOfPrims(), llGetAgentSize(o)];
      key k = llAvatarOnSitTarget();
      if (k != NULL_KEY) { o = k; llRequestPermissions(k, PERMISSION_TRIGGER_ANIMATION); }
    }
    link_message(integer s, integer n, string str, key id) {
      if (str == "rd") out = rd();
      else if (str == "perms") out = [llGetPermissions(), llGetPermissionsKey()];
      else if (str == "scan") llSensor("", o, AGENT, 96.0, PI);
    }
    sensor(integer n) { seen += ["sensor", n]; }
    no_sensor() { seen += ["no_sensor"]; }
  }`

const wornSource = `
  list seen;
  default {
    state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_ATTACH); }
    on_rez(integer p) { seen += ["on_rez", p, llGetPermissions(), llGetAgentSize(llGetOwner())]; }
    attach(key id) { seen += ["attach", id]; }
    changed(integer c) { seen += ["changed", c]; }
  }`

async function fixture(opts: { temporary?: boolean } = {}) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addRegion('far', { x: 25600, y: 25600 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'owner.resident', position: { x: 116, y: 48, z: 1997.4 } })
  const captive = world.addAvatar({ region: 'home', key: CAPTIVE, name: 'captive Resident', username: 'captive.resident',
    displayName: 'Captive', language: 'en', position: { x: 118, y: 48, z: 1997.4 }, size: { x: 0.45, y: 0.6, z: 1.70672 } })
  const seat = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 117, y: 50, z: 1999.2 },
    prims: [{ scripts: [{ name: 'seat', source: { source: seatSource } }] }] })
  const worn = await loadLinkset({ world, region: 'home', owner: CAPTIVE, position: { x: 118, y: 48, z: 1998 },
    prims: [{ scripts: [{ name: 'worn', source: { source: wornSource } }] }] })
  worn.linkset.attachToAvatar(CAPTIVE, 1, opts.temporary)
  const seatScript = seat.scripts['seat']!, wornScript = worn.scripts['worn']!
  seatScript.start()
  wornScript.start()
  const advance = (ms: number) => seat.linkset.advanceTime(ms)
  advance(100)
  const send = (str: string) => {
    seatScript.fire('link_message', { sender_num: 1, num: 0, str, id: '' })
    advance(0)
    return seatScript.global('out') as unknown[]
  }
  const sit = () => {
    expect(world.sitAvatar(captive, seat.linkset.prims[0]!)).toBe(true)
    advance(100)
  }
  const seen = (script: typeof seatScript) => {
    const list = script.global('seen') as unknown[]
    script.setGlobal('seen', [])
    return list
  }
  wornScript.setGlobal('seen', [])
  return { world, captive, seat: seat.linkset, worn: worn.linkset, seatScript, wornScript, advance, send, sit,
    seatSeen: () => seen(seatScript), wornSeen: () => seen(wornScript) }
}

const NAMES = ['captive Resident', 'captive.resident', 'Captive']

describe('logging off a seated avatar', () => {
  // In-world: within a frame of the logoff the seat got changed(CHANGED_LINK), once, with
  // llAvatarOnSitTarget NULL_KEY, one prim left and the avatar already gone (zero size). Two runs.
  it('tells the seat with changed(CHANGED_LINK) and frees the sit target', async () => {
    const f = await fixture()
    f.sit()
    f.seatSeen()
    expect(f.world.logOffAvatar(f.captive)).toBe(true)
    f.advance(1000)
    expect(f.seatSeen()).toEqual(['changed', CHANGED_LINK, NULL_KEY, 1, ZERO])
    expect(f.world.avatarOnSitTarget(f.seat.prims[0]!)).toBeUndefined()
    expect(f.captive.sittingOn).toBeNull()
  })

  // In-world: the seat kept PERMISSION_TRIGGER_ANIMATION for the avatar while it was offline and
  // after it logged on again, with llGetPermissionsKey still its key.
  it('leaves the seat the permissions the avatar gave it', async () => {
    const f = await fixture()
    f.sit()
    expect(f.send('perms')).toEqual([PERMISSION_TRIGGER_ANIMATION, CAPTIVE])
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    expect(f.send('perms')).toEqual([PERMISSION_TRIGGER_ANIMATION, CAPTIVE])
    f.world.logOnAvatar(f.captive)
    f.advance(3000)
    expect(f.send('perms')).toEqual([PERMISSION_TRIGGER_ANIMATION, CAPTIVE])
  })

  // In-world: logging back on, the avatar stood where it had been placed and the seat got no
  // event: it did not sit again.
  it('does not sit the avatar again when it logs on', async () => {
    const f = await fixture()
    f.sit()
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    f.seatSeen()
    f.world.logOnAvatar(f.captive)
    f.advance(3000)
    expect(f.seatSeen()).toEqual([])
    expect(f.captive.sittingOn).toBeNull()
  })
})

describe('an avatar that is logged off', () => {
  // In-world: every read came back empty at once, seated or standing, and stayed so for the 30 s
  // the avatar was away: names "", llGetAgentInfo 0, llGetAnimation "", llGetAgentSize ZERO_VECTOR,
  // no llGetAgentList entry, llGetAttachedList "NOT FOUND", llGetObjectDetails [] with or without
  // OBJECT_POS, llGetAgentLanguage "", and a sensor for it raised no_sensor. Unlike a teleport to
  // a distant region, the names did not linger. Three runs.
  it('reads as no avatar at all', async () => {
    const f = await fixture()
    expect(f.send('rd').slice(0, 3)).toEqual(NAMES)
    f.world.logOffAvatar(f.captive)
    f.advance(30_000)
    expect(f.send('rd')).toEqual(['', '', '', 0, '', ZERO, 0, 'NOT FOUND', 0, 0, ''])
    f.send('scan')
    f.advance(100)
    expect(f.seatSeen()).toEqual(['no_sensor'])
  })

  // In-world: as soon as the avatar logged on it read as usual, falling onto the platform with
  // AGENT_IN_AIR, "Landing" about 0.8 s after it first read, then "Standing". The first read of
  // each run was "Hovering" (not flying), for less than 0.4 s; that is not modelled.
  it('reads as usual once it logs on', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    expect(f.world.logOnAvatar(f.captive)).toBe(true)
    f.advance(0)
    const o = f.send('rd')
    expect(o.slice(0, 3)).toEqual(NAMES)
    expect(o.slice(4, 7)).toEqual(['Falling Down', SIZE, 1])
    f.advance(2000)
    expect(f.send('rd')[4]).toBe('Standing')
  })

  // In-world: an avatar that logged off while flying (llGetAgentInfo 263, "Hovering") logged on
  // where it had been, still flying and "Hovering" (one avatar, one run).
  it('logs on flying when it logged off flying', async () => {
    const f = await fixture()
    f.captive.info |= 1
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive)
    f.advance(3000)
    expect(f.captive.info & 1).toBe(1)
    expect(f.send('rd')[4]).toBe('Hovering')
  })

  it('logs on where it logged off unless told otherwise', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive)
    expect(f.captive.region).toBe('home')
    expect(f.captive.position).toEqual({ x: 118, y: 48, z: 1997.4 })
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive, { region: 'far', position: { x: 10, y: 20, z: 30 } })
    expect(f.captive.region).toBe('far')
    expect(f.captive.position).toEqual({ x: 10, y: 20, z: 30 })
  })

  it('logs off and on only once each', async () => {
    const f = await fixture()
    expect(f.world.logOnAvatar(f.captive)).toBe(false)
    expect(f.world.logOffAvatar(f.captive)).toBe(true)
    expect(f.world.logOffAvatar(f.captive)).toBe(false)
    expect(f.world.logOnAvatar(f.captive)).toBe(true)
    expect(f.world.logOnAvatar(f.captive)).toBe(false)
  })
})

describe('what worn objects see', () => {
  // In-world: the worn object's attach handler did not run at logoff: a counter it kept there was
  // still 0 at the next on_rez, and nothing it said reached the seat. Two runs.
  it('raises no attach(NULL_KEY) at logoff', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.advance(30_000)
    expect(f.wornSeen()).toEqual([])
    expect(f.worn.attachment).toBeNull()
  })

  // In-world: about 2 s after the avatar first read as logged on (1.89 to 2.16 s, three runs) the
  // worn object got on_rez(0) and then attach(avatar key), with no changed event. PERMISSION_ATTACH
  // was still held in on_rez, and the script's globals had kept their values.
  it('raises on_rez and then attach about 2 s after logon, keeping permissions', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.advance(30_000)
    f.world.logOnAvatar(f.captive)
    f.advance(1900)
    expect(f.wornSeen()).toEqual([])
    expect(f.worn.attachment).toBeNull()
    f.advance(200)
    expect(f.wornSeen()).toEqual(['on_rez', 0, PERMISSION_ATTACH, SIZE, 'attach', CAPTIVE])
    expect(f.worn.attachment?.point).toBe(1)
    f.advance(5000)
    expect(f.wornSeen()).toEqual([])
  })

  // https://wiki.secondlife.com/wiki/LlAttachToAvatarTemp
  // In-world: an object worn with llAttachToAvatarTemp was gone after the avatar logged off and
  // on again: not worn, not in its inventory and not in the region. One run, one avatar.
  it('deletes a temporary attachment at logoff', async () => {
    const f = await fixture({ temporary: true })
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    expect(f.worn.dead).toBe(true)
    f.world.logOnAvatar(f.captive)
    f.advance(5000)
    expect(f.wornSeen()).toEqual([])
    expect(f.worn.attachment).toBeNull()
  })

  it('wears its objects once when it logs off again before they arrive', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive)
    f.advance(1000)
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    f.world.logOnAvatar(f.captive)
    f.advance(3000)
    expect(f.wornSeen()).toEqual(['on_rez', 0, PERMISSION_ATTACH, SIZE, 'attach', CAPTIVE])
  })
})

describe('the avatar fixture across a logoff', () => {
  it('gives an avatar added while another is logged off a key of its own', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const a = world.addAvatar({ region: 'home', username: 'a' })
    const b = world.addAvatar({ region: 'home', username: 'b' })
    world.logOffAvatar(a)
    const c = world.addAvatar({ region: 'home', username: 'c' })
    world.logOnAvatar(a)
    expect(new Set([a.key, b.key, c.key]).size).toBe(3)
  })

  it('numbers generated keys after an entity with a key of its own as before', () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    world.addAvatar({ region: 'home', username: 'a', key: CAPTIVE })
    const object = world.addObject({ region: 'home' })
    const other = new World()
    other.addRegion('home', { x: 0, y: 0 })
    other.addObject({ region: 'home' })
    expect(object.key).not.toBe(other.objects[0]!.key)
    expect(object.key).toBe(other.addObject({ region: 'home' }).key)
  })

  // A logoff ends the viewer session, as a relog does: restrictions go, and the viewer starts up
  // again at logon as its configuration says.
  it('ends the viewer session, so RLV restrictions do not survive it', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const avatar = world.addAvatar({ region: 'home', username: 'rlv', viewer: { profile: 'rlva' } })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: avatar.key,
      prims: [{ scripts: [{ name: 'relay', source: { source: 'default { state_entry() { llOwnerSay("@tploc=n"); } }' } }] }] })
    linkset.attachToAvatar(avatar.key, 1)
    scripts['relay']!.start()
    linkset.advanceTime(100)
    expect(avatar.viewer.restrictions.snapshot().map(rule => rule.rule)).toEqual(['tploc'])
    world.logOffAvatar(avatar)
    expect(avatar.viewer.restrictions.snapshot()).toEqual([])
    expect(avatar.viewer.session.ready).toBe(false)
    world.logOnAvatar(avatar)
    expect(avatar.viewer.session.ready).toBe(true)
  })
})

describe('logging off in the middle of other changes', () => {
  it('keeps AGENT_ATTACHMENTS and AGENT_SCRIPTED when it logs off right after a teleport', async () => {
    const f = await fixture()
    f.captive.info = 6
    expect(f.world.teleportAvatar(f.captive, { x: 25600 + 118, y: 25600 + 48, z: 30 })).toBe(true)
    f.advance(100)
    f.world.logOffAvatar(f.captive)
    f.advance(1000)
    f.world.logOnAvatar(f.captive)
    f.advance(5000)
    expect(f.captive.info & 6).toBe(6)
  })

  it('refuses a region it does not have and a position that is not finite, and stays logged off', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    expect(() => f.world.logOnAvatar(f.captive, { region: 'nowhere' })).toThrow(/no region named/)
    expect(() => f.world.logOnAvatar(f.captive, { position: { x: NaN, y: 0, z: 0 } })).toThrow(RangeError)
    expect(f.world.avatars).not.toContain(f.captive)
    expect(f.world.logOnAvatar(f.captive)).toBe(true)
  })

  it('wears its objects in the region it logs on to, with no changed event', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive, { region: 'far', position: { x: 10, y: 20, z: 30 } })
    f.advance(3000)
    expect(f.wornSeen()).toEqual(['on_rez', 0, PERMISSION_ATTACH, SIZE, 'attach', CAPTIVE])
    expect(f.worn.region).toBe('far')
  })

  it('does not wear an object that was deleted while it was offline', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.worn.remove()
    f.world.logOnAvatar(f.captive)
    f.advance(3000)
    expect(f.worn.attachment).toBeNull()
  })
})

describe('asking whether a logged-off avatar is online', () => {
  // https://wiki.secondlife.com/wiki/LlRequestAgentData
  // In-world: llRequestAgentData(avatar, DATA_ONLINE) from the seat answered "0" while the avatar
  // was logged off and "1" once it was back, 0.13 to 0.18 s after the call, in every read of the
  // three runs.
  const lsl = `list answers;
    default {
      link_message(integer s, integer n, string str, key id) { llRequestAgentData("${CAPTIVE}", DATA_ONLINE); }
      dataserver(key q, string data) { answers += [data]; }
    }`
  const slua = `answers = {}
    LLEvents:on("link_message", function() ll.RequestAgentData("${CAPTIVE}", DATA_ONLINE) end)
    LLEvents:on("dataserver", function(id, data) table.insert(answers, data) end)`

  for (const [language, source, filename] of [['LSL', lsl, 'ask.lsl'], ['SLua', slua, 'ask.luau']] as const) {
    it(`answers "0" while it is offline and "1" once it is back, in ${language}`, async () => {
      const f = await fixture()
      const { scripts } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, position: { x: 116, y: 50, z: 1999 },
        prims: [{ scripts: [{ name: 'ask', source: { filename, source } }] }] })
      const ask = scripts['ask']!
      ask.start()
      f.advance(100)
      let calledAt = 0
      const request = () => { calledAt = f.world.clock.now; ask.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' }); f.advance(0) }
      const until = (ms: number) => f.advance(calledAt + ms - f.world.clock.now)
      const answers = () => [...(ask.global('answers') as string[])]
      f.world.logOffAvatar(f.captive)
      request()
      until(130)
      expect(answers()).toEqual([])
      until(180)
      expect(answers()).toEqual(['0'])
      f.world.logOnAvatar(f.captive)
      request()
      f.advance(200)
      expect(answers()).toEqual(['0', '1'])
      expect(ask.dataserverRequests.every(r => r.fulfilled)).toBe(true)
    })
  }

  it('leaves the answer to the test for an avatar that never logged off', async () => {
    const f = await fixture()
    const { scripts } = await loadLinkset({ world: f.world, region: 'home', owner: OWNER, position: { x: 116, y: 50, z: 1999 },
      prims: [{ scripts: [{ name: 'ask', source: { source: lsl } }] }] })
    const ask = scripts['ask']!
    ask.start()
    ask.fire('link_message', { sender_num: 1, num: 0, str: '', id: '' })
    f.advance(1000)
    expect(ask.global('answers')).toEqual([])
    expect(ask.dataserverRequests.at(-1)!.fulfilled).toBe(false)
    ask.respondToLastDataserver('1')
    expect(ask.global('answers')).toEqual(['1'])
  })
})

describe('finding logged-off avatars', () => {
  it('lists an avatar under loggedOffAvatars while it is logged off, in logoff order', async () => {
    const f = await fixture()
    const owner = f.world.avatarByKey(OWNER)!
    expect(f.world.loggedOffAvatars).toEqual([])
    f.world.logOffAvatar(f.captive)
    f.world.logOffAvatar(owner)
    expect(f.world.loggedOffAvatars).toEqual([f.captive, owner])
    expect(f.world.avatars).not.toContain(f.captive)
    f.world.logOnAvatar(f.captive)
    expect(f.world.loggedOffAvatars).toEqual([owner])
    expect(f.world.avatars).toContain(f.captive)
  })

  it('finds an avatar by key whether it is logged on or off, in any case', async () => {
    const f = await fixture()
    expect(f.world.avatarByKey(CAPTIVE)).toBe(f.captive)
    f.world.logOffAvatar(f.captive)
    expect(f.world.avatarByKey(CAPTIVE)).toBe(f.captive)
    expect(f.world.avatarByKey(CAPTIVE.toUpperCase())).toBe(f.captive)
    expect(f.world.avatarByKey('cccccccc-cccc-4ccc-8ccc-cccccccccccc')).toBeUndefined()
  })

  it('logs on the avatar avatarByKey finds, with its outfit', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.advance(30_000)
    expect(f.world.logOnAvatar(f.world.avatarByKey(CAPTIVE)!)).toBe(true)
    f.advance(2200)
    expect(f.wornSeen()).toEqual(['on_rez', 0, PERMISSION_ATTACH, SIZE, 'attach', CAPTIVE])
    expect(f.world.loggedOffAvatars).toEqual([])
  })

  it('hands out a copy, so changing it leaves the world alone', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    ;(f.world.loggedOffAvatars as unknown[]).length = 0
    expect(f.world.loggedOffAvatars).toEqual([f.captive])
  })
  it('logs on an avatar a test took out of world.avatars after a relog', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive)
    f.world.avatars.splice(f.world.avatars.indexOf(f.captive), 1)
    expect(f.world.logOnAvatar(f.captive)).toBe(true)
    expect(f.world.avatars.filter(a => a === f.captive)).toHaveLength(1)
  })

  it('refuses to log on a logged-off avatar a test put back in world.avatars', async () => {
    const f = await fixture()
    f.world.logOffAvatar(f.captive)
    f.world.avatars.push(f.captive)
    expect(f.world.logOnAvatar(f.captive)).toBe(false)
    expect(f.world.avatars.filter(a => a === f.captive)).toHaveLength(1)
  })

  it('leaves other logged-off avatars listed when it logs on one that was not listed', async () => {
    const f = await fixture()
    const owner = f.world.avatarByKey(OWNER)!
    f.world.logOffAvatar(f.captive)
    f.world.logOnAvatar(f.captive)
    f.world.avatars.splice(f.world.avatars.indexOf(f.captive), 1)
    f.world.logOffAvatar(owner)
    expect(f.world.logOnAvatar(f.captive)).toBe(true)
    expect(f.world.loggedOffAvatars).toEqual([owner])
  })
})
