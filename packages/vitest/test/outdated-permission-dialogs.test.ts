import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { loadLinkset, loadRlvPair, loadScript, World } from '../src/index.js'
import type { OutdatedDialogs, Script } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlRequestPermissions
//
// A permission dialog stays on the avatar's screen after the script stops waiting for it. The
// measurements behind each cause, and what Second Life does with an answer to such a dialog, are
// cited where they are pinned: permission-requests-and-copies.test.ts (another answer, an automatic
// grant, a stand, a reset, a take, a detach), camera-control-and-rezzed-permissions.test.ts (a
// stand, a detach) and two-avatar-permissions.test.ts (llAttachToAvatarTemp to another avatar).
// These tests pin what rezless says about such an answer.
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NULL_KEY = '00000000-0000-0000-0000-000000000000'
const DEBIT = 2, REMAP = 8, ANIMATION = 16, ATTACH = 32, RELEASE = 64, LINKS = 128, MEDIA = 512

const lsl = `
  list events; list held;
  default {
    run_time_permissions(integer p) { events += p; }
    link_message(integer from, integer num, string s, key id) {
      if (s == "ask") llRequestPermissions(id, num);
      else if (s == "reset") llResetScript();
      else if (s == "temp") llAttachToAvatarTemp(ATTACH_LHAND);
      else if (s == "report") held = [llGetPermissions(), (string)llGetPermissionsKey()];
    }
  }`

const slua = `
  events = {}
  held = {}
  LLEvents:on("run_time_permissions", function(p) table.insert(events, p) end)
  LLEvents:on("link_message", function(from, num, s, id)
    if s == "ask" then ll.RequestPermissions(id, num)
    elseif s == "reset" then ll.ResetScript()
    elseif s == "temp" then ll.AttachToAvatarTemp(ATTACH_LHAND)
    elseif s == "report" then held = { ll.GetPermissions(), tostring(ll.GetPermissionsKey()) }
    end
  end)`

type Twin = 'lsl' | 'slua'
const TWINS: Twin[] = ['lsl', 'slua']

async function fixture(twin: Twin, opts: { outdatedDialogs?: OutdatedDialogs, world?: World } = {}) {
  const world = opts.world ?? new World()
  world.addRegion('home', { x: 0, y: 0 })
  const owner = world.addAvatar({ region: 'home', key: OWNER, username: 'owner' })
  world.addAvatar({ region: 'home', key: BOB, username: 'bob' })
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, prims: [{ scripts: [{
    name: twin, source: { source: twin === 'lsl' ? lsl : slua }, ...(twin === 'slua' && { language: 'slua' as const }),
    ...(opts.outdatedDialogs && { outdatedDialogs: opts.outdatedDialogs }),
  }] }] })
  const script = scripts[twin]!
  script.start()
  const tell = (str: string, num = 0, id = NULL_KEY) => {
    script.fire('link_message', { sender_num: 0, num, str, id })
    linkset.advanceTime(0)
  }
  const ask = (bits: number, agent = OWNER) => tell('ask', bits, agent)
  const events = () => (script.global('events') as number[]).map(Number)
  const held = () => {
    tell('report')
    const [bits, key] = script.global('held') as [number, string]
    return [Number(bits), key]
  }
  const requests = () => script.permissionRequests
  return { world, owner, linkset, script, tell, ask, events, held, requests }
}
type Fixture = Awaited<ReturnType<typeof fixture>>

/** Each way a dialog gets outdated: set it up and return the dialog, and why rezless says it is outdated. */
const CAUSES = {
  'another answer': (f: Fixture) => {
    f.ask(DEBIT)
    f.ask(REMAP)
    f.script.grantPermissions(undefined, f.requests()[0])
    return { dialog: f.requests()[1]!, why: 'another of its dialogs was answered first' }
  },
  'an automatic grant': (f: Fixture) => {
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(LINKS)
    f.ask(ANIMATION)
    return { dialog: f.requests()[0]!, why: 'a later request was granted without a dialog' }
  },
  'a stand': (f: Fixture) => {
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(ANIMATION)
    f.ask(REMAP)
    f.world.standAvatar(f.owner)
    f.linkset.advanceTime(0)
    return { dialog: f.requests()[1]!, why: 'the avatar that last granted or denied its permissions stood up' }
  },
  'a reset': (f: Fixture) => {
    f.ask(RELEASE)
    f.tell('reset')
    return { dialog: f.requests()[0]!, why: 'the script was reset' }
  },
  'a detach': (f: Fixture) => {
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(0)
    f.ask(DEBIT)
    f.linkset.detachFromAvatar()
    f.linkset.advanceTime(0)
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(0)
    return { dialog: f.requests()[0]!, why: 'the object went into inventory after the dialog was raised' }
  },
  'a take': (f: Fixture) => {
    f.ask(RELEASE)
    f.linkset.copy()
    f.linkset.remove()
    return { dialog: f.requests()[0]!, why: 'its object was taken or deleted, or the script was removed' }
  },
  'llAttachToAvatarTemp to another avatar': (f: Fixture) => {
    f.ask(ATTACH, BOB)
    f.script.grantPermissions()
    f.ask(DEBIT)
    f.tell('temp')
    return { dialog: f.requests()[1]!, why: 'llAttachToAvatarTemp handed the object to another avatar after the dialog was raised' }
  },
} satisfies Record<string, (f: Fixture) => { dialog: unknown, why: string }>

type Cause = keyof typeof CAUSES
const ALL = Object.keys(CAUSES) as Cause[]
/** Causes after which Second Life honours the old dialog once the script asks again. */
const BROUGHT_BACK: Cause[] = ['another answer', 'an automatic grant', 'a stand', 'a reset']
/** Causes after which the old dialog is never honoured, and the object can still ask again. */
const DEAD: Cause[] = ['a detach', 'llAttachToAvatarTemp to another avatar']

const cases = (causes: Cause[]) => causes.flatMap(cause => TWINS.map(twin => [cause, twin] as const))

let warn: MockInstance<typeof console.warn>
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())
const messages = () => warn.mock.calls.map(([message]) => String(message))

describe('an answer to an outdated permission dialog', () => {
  it.each(cases(ALL))('after %s does nothing and warns once (%s)', async (cause, twin) => {
    const f = await fixture(twin)
    const { dialog, why } = CAUSES[cause](f)
    const before = f.events()
    f.script.grantPermissions(undefined, dialog)
    expect(f.events()).toEqual(before)
    expect(messages()).toEqual([
      `${twin}: the answer to the permission dialog asking ${dialog.agent} for ${dialog.permissions} does nothing, as in Second Life: the script no longer waits for it because ${why}`,
    ])
    expect(() => f.script.grantPermissions(undefined, dialog)).toThrow('no pending permission request')
    expect(() => f.script.denyPermissions(dialog)).toThrow('no pending permission request')
    expect(messages()).toHaveLength(1)
  })

  it.each(cases(ALL))('after %s does nothing with No either (%s)', async (cause, twin) => {
    const f = await fixture(twin)
    const { dialog, why } = CAUSES[cause](f)
    const before = f.events()
    f.script.denyPermissions(dialog)
    expect(f.events()).toEqual(before)
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(new RegExp(`because ${why}$`))
  })

  it.each(cases(DEAD))('after %s does nothing also once the script has asked again (%s)', async (cause, twin) => {
    const f = await fixture(twin)
    const { dialog, why } = CAUSES[cause](f)
    const held = f.held()
    f.ask(MEDIA, f.linkset.owner)
    const before = f.events()
    f.script.grantPermissions(undefined, dialog)
    expect(f.events()).toEqual(before)
    expect(f.held()).toEqual(held)
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(new RegExp(`because ${why}$`))
    f.script.grantPermissions()
    expect(f.events().at(-1)).toBe(MEDIA)
    expect(messages()).toHaveLength(1)
  })

  it.each(cases(BROUGHT_BACK))('after %s is honoured without a warning once the script asks again (%s)', async (cause, twin) => {
    const f = await fixture(twin)
    const { dialog } = CAUSES[cause](f)
    f.ask(MEDIA)
    const newer = f.requests().at(-1)!
    f.script.grantPermissions(undefined, dialog)
    expect(f.events().at(-1)).toBe(dialog.permissions)
    expect(f.held()).toEqual([dialog.permissions, OWNER])
    expect(messages()).toEqual([])
    f.script.grantPermissions(undefined, newer)
    expect(f.held()).toEqual([dialog.permissions, OWNER])
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(/because another of its dialogs was answered first$/)
  })

  it.each(cases(ALL))("after %s says nothing with outdatedDialogs 'allow' (%s)", async (cause, twin) => {
    const f = await fixture(twin, { outdatedDialogs: 'allow' })
    const { dialog } = CAUSES[cause](f)
    const before = f.events()
    f.script.grantPermissions(undefined, dialog)
    expect(f.events()).toEqual(before)
    expect(messages()).toEqual([])
    expect(() => f.script.grantPermissions(undefined, dialog)).toThrow('no pending permission request')
  })

  it.each(cases(ALL))("after %s throws with outdatedDialogs 'throw' (%s)", async (cause, twin) => {
    const f = await fixture(twin, { outdatedDialogs: 'throw' })
    const { dialog, why } = CAUSES[cause](f)
    const before = f.events()
    expect(() => f.script.grantPermissions(undefined, dialog)).toThrow(`because ${why}`)
    expect(() => f.script.denyPermissions(dialog)).toThrow(`because ${why}`)
    expect(f.events()).toEqual(before)
    expect(messages()).toEqual([])
    f.script.outdatedDialogs = 'allow'
    f.script.grantPermissions(undefined, dialog)
    expect(f.events()).toEqual(before)
    expect(() => f.script.grantPermissions(undefined, dialog)).toThrow('no pending permission request')
  })
})

describe('the reason an answer gives', () => {
  it.each(TWINS)('keeps the event that ended the wait when a stand comes after it (%s)', async twin => {
    const f = await fixture(twin, { world: new World({ autoGrantPermissions: 'none' }) })
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(REMAP)
    f.ask(DEBIT)
    f.script.denyPermissions(f.requests()[1])
    f.world.standAvatar(f.owner)
    f.linkset.advanceTime(0)
    f.script.grantPermissions(undefined, f.requests()[0])
    expect(f.events()).toEqual([0])
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(/because another of its dialogs was answered first$/)
  })

  it.each(TWINS)('keeps the event that ended the wait when a reset or a grant without a dialog comes after it (%s)', async twin => {
    const f = await fixture(twin)
    f.ask(REMAP)
    f.ask(DEBIT)
    f.script.grantPermissions(undefined, f.requests()[1])
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(ANIMATION)
    f.tell('reset')
    f.script.grantPermissions(undefined, f.requests()[0])
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(/because another of its dialogs was answered first$/)
  })

  it.each(TWINS)('names the stand of a script that holds nothing without saying it held anything (%s)', async twin => {
    const f = await fixture(twin, { world: new World({ autoGrantPermissions: 'none' }) })
    f.ask(REMAP)
    f.script.denyPermissions()
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(DEBIT | MEDIA)
    f.world.standAvatar(f.owner)
    f.linkset.advanceTime(0)
    f.script.grantPermissions(undefined, f.requests()[1])
    expect(f.held()).toEqual([0, NULL_KEY])
    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatch(/because the avatar that last granted or denied its permissions stood up$/)
  })
})

describe('answers that still throw', () => {
  it('throws for a request the script never made', async () => {
    const f = await fixture('lsl')
    f.ask(DEBIT)
    expect(() => f.script.grantPermissions(undefined, { agent: OWNER, permissions: DEBIT, answered: false })).toThrow('no pending permission request')
    expect(messages()).toEqual([])
  })

  it('throws without a request when nothing is waiting', async () => {
    const f = await fixture('lsl')
    f.ask(DEBIT)
    f.tell('reset')
    expect(() => f.script.grantPermissions()).toThrow('no pending permission request')
    expect(() => f.script.denyPermissions()).toThrow('no pending permission request')
    expect(messages()).toEqual([])
  })

  it('throws for a dialog that was already answered', async () => {
    const f = await fixture('lsl')
    f.ask(DEBIT)
    const [dialog] = f.requests()
    f.script.grantPermissions(undefined, dialog)
    expect(() => f.script.grantPermissions(undefined, dialog)).toThrow('no pending permission request')
    expect(messages()).toEqual([])
  })

  it('throws for a request granted without a dialog', async () => {
    const f = await fixture('lsl')
    expect(f.world.sitAvatar(f.owner, f.linkset.prims[0]!)).toBe(true)
    f.ask(ANIMATION)
    expect(() => f.script.grantPermissions(undefined, f.requests()[0])).toThrow('no pending permission request')
    expect(messages()).toEqual([])
  })
})

describe('a viewer under @acceptpermission', () => {
  it('answers without a warning, and its answered request throws when answered again', async () => {
    const pair = await loadRlvPair({ source: `integer events; default {
      state_entry() { llOwnerSay("@acceptpermission=add"); llRequestPermissions(llGetOwner(), 4); }
      run_time_permissions(integer p) { ++events; }
    }` })
    for (const { script } of Object.values(pair)) {
      script.start()
      expect(script.permissionRequests.map(r => r.answered)).toEqual([true])
      expect(script.global('events')).toBe(1)
      expect(() => script.grantPermissions(undefined, script.permissionRequests[0])).toThrow('no pending permission request')
    }
    expect(messages()).toEqual([])
  })
})

describe('the outdatedDialogs setting', () => {
  /** Outdate a dialog with a reset and answer it. */
  function answerOutdated(script: Script, tell: (s: string, n?: number, id?: string) => void) {
    tell('ask', DEBIT, OWNER)
    tell('reset')
    script.grantPermissions(undefined, script.permissionRequests.at(-1))
  }

  it("defaults to 'warn', and the script's setter changes it", async () => {
    const f = await fixture('lsl')
    expect(f.script.outdatedDialogs).toBe('warn')
    f.script.outdatedDialogs = 'allow'
    expect(f.script.outdatedDialogs).toBe('allow')
    answerOutdated(f.script, f.tell)
    expect(messages()).toEqual([])
    f.script.outdatedDialogs = 'throw'
    expect(() => answerOutdated(f.script, f.tell)).toThrow('does nothing, as in Second Life')
  })

  it("follows the world's setting for a script without its own", async () => {
    const f = await fixture('lsl', { world: new World({ outdatedDialogs: 'throw' }) })
    expect(f.script.outdatedDialogs).toBe('throw')
    expect(() => answerOutdated(f.script, f.tell)).toThrow('does nothing, as in Second Life')
    const own = await fixture('slua', { world: new World({ outdatedDialogs: 'throw' }), outdatedDialogs: 'allow' })
    expect(own.script.outdatedDialogs).toBe('allow')
  })

  it('is a loadScript option', async () => {
    const script = await loadScript({ source: lsl, owner: OWNER, outdatedDialogs: 'throw' })
    expect(script.outdatedDialogs).toBe('throw')
  })

  it('is a loadLinkset option for the linkset, its inventory objects and each script', async () => {
    const world = new World()
    world.addRegion('home', { x: 0, y: 0 })
    const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, outdatedDialogs: 'allow', prims: [{
      scripts: [{ name: 'inherits', source: { source: lsl } }, { name: 'own', source: { source: lsl }, outdatedDialogs: 'throw' }],
      objects: { saved: { prims: [{ scripts: [{ name: 'inside', source: { source: lsl } }] }] } },
    }] })
    expect(scripts.inherits!.outdatedDialogs).toBe('allow')
    expect(scripts.own!.outdatedDialogs).toBe('throw')
    const saved = linkset.prims[0]!.inventory.find(item => item.name === 'saved')!.object!
    expect(saved.allScripts()[0]!.outdatedDialogs).toBe('allow')
  })

  it('is kept by copies of the script', async () => {
    const f = await fixture('slua')
    f.script.outdatedDialogs = 'throw'
    const copy = f.linkset.copy()
    expect(copy.allScripts()[0]!.outdatedDialogs).toBe('throw')
  })
})
