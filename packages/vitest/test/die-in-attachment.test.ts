import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Script } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlDie: "has no effect if called from within an attachment".
// In-world: a two-prim object with the same probe in each prim, in LSL Mono and in SLua, worn on
// a hand. It called llDie from the root and from the child, in a chat handler, in attach on wear
// and in attach on detach, and with llDetachFromAvatar before and after it in one handler. It
// said each step with llOwnerSay (Aditi beta grid, SLua Tideland, 2026-12-23).

const OWNER = '00000000-0000-4000-8000-000000001041'

const LSL = `
integer dieOnWear;
integer dieOnDetach;
say(string m) { llOwnerSay((string)llGetLinkNumber() + " " + m); }
default {
  attach(key id) {
    say("attach " + (string)(id != NULL_KEY));
    if (id != NULL_KEY) llRequestPermissions(llGetOwner(), PERMISSION_ATTACH);
    if (id != NULL_KEY && dieOnWear) { llDie(); say("after die"); llSetTimerEvent(2); }
    if (id == NULL_KEY && dieOnDetach) { llDie(); say("after die"); }
  }
  timer() { llSetTimerEvent(0); say("tick"); }
  link_message(integer s, integer n, string m, key id) {
    if (n != llGetLinkNumber()) return;
    if (m == "die") { llDie(); say("after die"); llSetTimerEvent(2); }
    else if (m == "die detach") { llDie(); say("mid"); llDetachFromAvatar(); say("after"); }
    else if (m == "detach die") { llDetachFromAvatar(); say("mid"); llDie(); say("after"); }
    else if (m == "on wear") dieOnWear = TRUE;
    else if (m == "on detach") dieOnDetach = TRUE;
  }
}`

const SLUA = `
local dieOnWear, dieOnDetach = false, false
local function say(m) ll.OwnerSay(tostring(ll.GetLinkNumber()) .. " " .. m) end
local function tick() LLTimers:once(2, function() say("tick") end) end
LLEvents:on("attach", function(id)
  local worn = id ~= NULL_KEY
  say("attach " .. (if worn then "1" else "0"))
  if worn then ll.RequestPermissions(ll.GetOwner(), PERMISSION_ATTACH) end
  if worn and dieOnWear then ll.Die() say("after die") tick() end
  if not worn and dieOnDetach then ll.Die() say("after die") end
end)
LLEvents:on("link_message", function(s, n, m, id)
  if n ~= ll.GetLinkNumber() then return end
  if m == "die" then ll.Die() say("after die") tick()
  elseif m == "die detach" then ll.Die() say("mid") ll.DetachFromAvatar() say("after")
  elseif m == "detach die" then ll.DetachFromAvatar() say("mid") ll.Die() say("after")
  elseif m == "on wear" then dieOnWear = true
  elseif m == "on detach" then dieOnDetach = true
  end
end)`

const LANGUAGES = [['LSL', false], ['SLua', true]] as const

async function fixture(slua = false) {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 })
  world.addAvatar({ region: 'home', key: OWNER, username: 'wearer', position: { x: 100, y: 100, z: 23 } })
  const script = (name: string) => slua ? { name, language: 'slua' as const, source: { source: SLUA } } : { name, source: { source: LSL } }
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 101, y: 100, z: 23 },
    prims: [{ name: 'worn', scripts: [script('root')] }, { name: 'part', scripts: [script('child')] }] })
  const root = scripts['root']!
  const child = scripts['child']!
  root.start()
  child.start()
  linkset.advanceTime(100)
  /** Tells the script in link `link` to run command `m`. */
  const send = (link: number, m: string) => (link === 1 ? root : child).fire('link_message', { sender_num: 0, num: link, str: m, id: OWNER })
  const said = (s: Script) => s.chat.map(c => c.text)
  return { world, linkset, root, child, send, said }
}

describe('llDie in a worn object', () => {
  // In-world: from the root and from the child, LSL and SLua, the object stayed worn with both
  // prims; the handler said its next line, a 2 s timer set after the call ticked, both scripts
  // answered a later ping, and nothing came on DEBUG_CHANNEL.
  it.each(LANGUAGES)('does nothing from the root or a child prim (%s)', async (_, slua) => {
    const f = await fixture(slua)
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(100)
    for (const [link, script] of [[2, f.child], [1, f.root]] as const) {
      f.send(link, 'die')
      f.linkset.advanceTime(3000)
      expect(script.calls.filter(c => c.name === 'llDie')).toHaveLength(1)
      expect(f.said(script).slice(-2)).toEqual([`${link} after die`, `${link} tick`])
    }
    expect(f.linkset.attachment).toMatchObject({ avatar: OWNER, point: 5 })
    expect([f.linkset.dead, f.root.dead, f.child.dead]).toEqual([false, false, false])
    expect(f.world.linksets).toContain(f.linkset)
    expect(f.world.removedLinksets).toEqual([])
  })

  // Not measured. This follows the wiki, which makes no exception for temporary attachments.
  it.each(LANGUAGES)('does nothing in a temporary attachment (%s)', async (_, slua) => {
    const f = await fixture(slua)
    f.linkset.attachToAvatar(OWNER, 5, true)
    f.linkset.advanceTime(100)
    f.send(1, 'die')
    f.linkset.advanceTime(3000)
    expect(f.said(f.root).slice(-2)).toEqual(['1 after die', '1 tick'])
    expect(f.linkset.attachment).toMatchObject({ temporary: true })
    expect(f.world.linksets).toContain(f.linkset)
  })

  it('still deletes a temporary attachment that called llDie as it detached', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5, true)
    f.linkset.advanceTime(100)
    f.send(1, 'on detach')
    f.linkset.detachFromAvatar()
    f.linkset.advanceTime(100)
    expect(f.said(f.root).at(-1)).toBe('1 after die')
    expect(f.linkset.dead).toBe(true)
    expect(f.world.removedLinksets).toEqual([f.linkset])
  })

  // In-world: llDie in attach on wear left the object worn; the handler went on and its timer ticked.
  it.each(LANGUAGES)('does nothing in attach on wear (%s)', async (_, slua) => {
    const f = await fixture(slua)
    f.send(1, 'on wear')
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(3000)
    expect(f.said(f.root)).toEqual(['1 attach 1', '1 after die', '1 tick'])
    expect(f.linkset.attachment).not.toBeNull()
    expect(f.root.dead).toBe(false)
  })

  // In-world: llDie in attach(NULL_KEY) after llDetachFromAvatar left the object detached into
  // its inventory item, worn again later with its scripts running.
  it.each(LANGUAGES)('does nothing in attach on detach (%s)', async (_, slua) => {
    const f = await fixture(slua)
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(100)
    f.send(1, 'on detach')
    f.linkset.detachFromAvatar()
    f.linkset.advanceTime(100)
    expect(f.said(f.root).slice(-2)).toEqual(['1 attach 0', '1 after die'])
    expect(f.linkset.dead).toBe(false)
    expect(f.world.removedLinksets).toEqual([])
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(100)
    expect(f.said(f.root).at(-1)).toBe('1 attach 1')
  })

  // In-world: with llDie before or after llDetachFromAvatar in one handler, the handler said all
  // three lines, attach(NULL_KEY) followed, and the object went back to its inventory item.
  it.each(LANGUAGES.flatMap(([language, slua]) => ['die detach', 'detach die'].map(m => [m, language, slua] as const)))(
    'lets %s in one handler detach the object (%s)', async (m, _, slua) => {
    const f = await fixture(slua)
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(100)
    f.send(1, m)
    f.linkset.advanceTime(100)
    expect(f.said(f.root).slice(-3)).toEqual(['1 mid', '1 after', '1 attach 0'])
    expect(f.linkset.attachment).toBeNull()
    expect(f.linkset.dead).toBe(false)
    expect(f.world.removedLinksets).toEqual([])
  })

  // In-world: an object dropped after llDie stayed on the ground with both scripts answering, and
  // its llDie there deleted it.
  it('leaves a dropped object that called llDie while worn, until it calls llDie again', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 5)
    f.linkset.advanceTime(100)
    f.send(1, 'die')
    f.linkset.dropFromAvatar()
    f.linkset.advanceTime(3000)
    expect(f.linkset.attachment).toBeNull()
    expect(f.world.linksets).toContain(f.linkset)
    expect([f.root.dead, f.child.dead]).toEqual([false, false])
    f.send(1, 'die')
    expect([f.linkset.dead, f.root.dead, f.child.dead]).toEqual([true, true, true])
    expect(f.world.removedLinksets).toEqual([f.linkset])
  })

  // In-world (main grid, BlueSteel Sandbox 1, LSL Mono, 2026-12-23, two runs): after the root's
  // llDie in the attach(NULL_KEY) that a drop raised, the object never showed on the ground and
  // answered no later command; its item was gone. Dropped without the llDie, it
  // stayed with both scripts answering. SLua could not be compiled in that region.
  it('deletes a dropped object that calls llDie in its attach handler as it lands', async () => {
    const f = await fixture()
    f.linkset.attachToAvatar(OWNER, 6)
    f.linkset.advanceTime(100)
    f.send(1, 'on detach')
    f.linkset.dropFromAvatar()
    f.linkset.advanceTime(100)
    expect(f.said(f.root).at(-1)).toBe('1 attach 0')
    expect(f.root.calls.at(-2)?.name).toBe('llDie')
    expect([f.linkset.dead, f.root.dead, f.child.dead]).toEqual([true, true, true])
    expect(f.world.removedLinksets).toEqual([f.linkset])
  })
})

it('deletes a rezzed object from a child prim, with the scripts in its other prims', async () => {
  const f = await fixture()
  f.send(2, 'die')
  expect([f.linkset.dead, f.root.dead, f.child.dead]).toEqual([true, true, true])
  expect(f.world.linksets).not.toContain(f.linkset)
  expect(f.world.removedLinksets).toEqual([f.linkset])
})

// https://wiki.secondlife.com/wiki/LlMoveToTarget
// Not probed on its own: it follows from the llDie measured above in a worn object and the
// measured hold of a worn move target.
it('keeps a wearer held by a worn move target after the object calls llDie', async () => {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: 22 })
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'wearer', position: { x: 100, y: 100, z: 22.975 } })
  const { linkset, scripts } = await loadLinkset({ world, region: 'home', owner: OWNER, position: { x: 100, y: 102, z: 22.975 },
    prims: [{ name: 'worn', scripts: [{ name: 'mover', source: { source: `default {
      state_entry() { llMoveToTarget(llGetPos() + <0, 0, 3>, 0.2); llSetTimerEvent(2); }
      timer() { llSetTimerEvent(0); llDie(); }
    }` } }] }] })
  linkset.attachToAvatar(OWNER, 1)
  scripts['mover']!.start()
  world.advanceTime(5000)
  expect(linkset.dead).toBe(false)
  expect(avatar.position.z).toBeCloseTo(25.975, 3)
  expect(world.locomotion(avatar)).toBe('Falling Down')
})
