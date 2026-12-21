import { loadLinkset } from '@rezless/vitest'
import { describe, expect, it } from 'vitest'
import { OWNER, animKey, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const WINDOW = 2_000

const plays = (hud: Hud, name: string) => hud.playing().includes(animKey(name))
const state = (hud: Hud) => hud.world.locomotion(hud.avatar)
const starts = (hud: Hud) => hud.main.callsOf('llStartAnimation').map(c => c.args[0])
const stops = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args[0])

async function waterHud(z: number) {
  const hud = await loadHud({ water: 30, ground: 22 })
  hud.loadCard('Default')
  hud.after(1_000)
  const move = hud.world.flyAvatar(hud.avatar, { ...hud.avatar.position, z })
  hud.until(() => hud.world.heldKeys(hud.avatar).length > 0, 3_000)
  hud.until(() => hud.world.heldKeys(hud.avatar).length === 0 && state(hud) === 'Hovering' && plays(hud, 'surf'), 10_000)
  hud.after(1_000)
  return { hud, move }
}

async function wornGun(hud: Hud) {
  const { linkset: gunSet, scripts } = await loadLinkset({
    world: hud.world, region: 'home', owner: OWNER, position: { x: 129, y: 129, z: 23 },
    prims: [{
      scripts: [{
        name: 'gun',
        stubs: 'throw',
        source: {
          source: `default {
  state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TRIGGER_ANIMATION); llListen(7, "", NULL_KEY, ""); }
  listen(integer c, string n, key id, string m) { if (llGetSubString(m, 0, 4) == "stop ") llStopAnimation(llDeleteSubString(m, 0, 4)); else llStartAnimation(m); }
}`,
        },
      }],
    }],
  })
  const gun = scripts.gun!
  gunSet.attachToAvatar(OWNER, 6)
  gunSet.startAll()
  gunSet.advanceTime(0)
  if (gun.permissionRequests.some(r => !r.answered)) gun.grantPermissions()
  return (msg: string) => {
    gun.deliverChat({ channel: 7, name: 'owner', key: OWNER, message: msg })
    hud.after(100)
  }
}

describe('ZHAOII under water', () => {
  it('hovering under water plays treading water', async () => {
    const { hud, move } = await waterHud(25)
    await move
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9b-water): Hovering under the surface played surf, the tread-water override, where Hovering above it plays salute.
    expect(hud.avatar.position.z).toBeLessThan(30)
    expect(state(hud)).toBe('Hovering')
    expect(plays(hud, 'surf')).toBe(true)
    expect(starts(hud)).not.toContain('salute')
  })

  it('flying under water plays swimming, for Flying and FlyingSlow', async () => {
    const { hud, move } = await waterHud(25)
    await move
    const before = starts(hud).length
    hud.world.holdKeys(hud.avatar, ['forward'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9b-swimfwd): flying forward under water read FlyingSlow, then Flying, and both played musclebeach (swim); yes_happy and dance4 didn't play.
    hud.until(() => state(hud) === 'FlyingSlow' && plays(hud, 'musclebeach'), WINDOW)
    expect(plays(hud, 'surf')).toBe(false)
    hud.until(() => state(hud) === 'Flying', WINDOW)
    hud.after(300)
    expect(plays(hud, 'musclebeach')).toBe(true)
    expect(hud.avatar.position.z).toBeLessThan(30)
    expect(starts(hud).slice(before)).not.toContain('yes_happy')
    expect(starts(hud).slice(before)).not.toContain('dance4')
  })

  it('hovering up and down under water play swim up and swim down', async () => {
    const { hud, move } = await waterHud(29)
    await move
    const before = starts(hud).length
    hud.world.holdKeys(hud.avatar, ['down'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9, C9b-water): down from the hover read Hovering Down, which played dead (swim down) once it was under water, where it plays bow above it.
    hud.until(() => state(hud) === 'Hovering Down' && plays(hud, 'dead'), WINDOW)
    expect(starts(hud).slice(before)).not.toContain('bow')
    hud.world.releaseKeys(hud.avatar)
    hud.until(() => state(hud) === 'Hovering' && plays(hud, 'surf'), WINDOW)
    hud.after(500)
    hud.world.holdKeys(hud.avatar, ['up'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9-up): rising under water read Hovering Up and played jumpforjoy (swim up), where it plays dance8 above the surface.
    hud.until(() => state(hud) === 'Hovering Up' && plays(hud, 'jumpforjoy'), WINDOW)
    expect(hud.avatar.position.z).toBeLessThan(30)
    expect(starts(hud).slice(before)).not.toContain('dance8')
  })

  it('original ZHAOII: swim up keeps playing after climbing out while the state stays Hovering Up', async () => {
    const { hud, move } = await waterHud(25)
    await move
    hud.world.holdKeys(hud.avatar, ['up'])
    hud.until(() => state(hud) === 'Hovering Up' && plays(hud, 'jumpforjoy'), WINDOW)
    const before = starts(hud).length
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9-up, C9b-up): rising through the surface with up held kept the state Hovering Up and ZHAOII didn't pick again, so no dance8 or salute started; salute came only once the state turned to Hovering above the water. C9b-up rose from above the water and played dance8.
    hud.until(() => hud.avatar.position.z > 40, WINDOW)
    expect(state(hud)).toBe('Hovering Up')
    hud.after(500)
    expect(starts(hud).slice(before)).toEqual([])
    hud.world.releaseKeys(hud.avatar)
    hud.until(() => state(hud) === 'Hovering' && plays(hud, 'salute'), WINDOW)
    expect(starts(hud).slice(before)).toEqual(['salute'])
  })

  it('playing an auto-disable animation stops overriding until it ends', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    hud.after(1_000)
    const say = await wornGun(hud)

    hud.world.holdKeys(hud.avatar, ['forward', 'turnLeft'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
    hud.after(500)
    const stopped = stops(hud).length
    say('aim_r_handgun')
    // In-world: ZHAOII run on Aditi 2026-12-21 (aim_r_handgun from another worn script while walking): with aim_r_handgun playing, ZHAOII stopped dance1 and started no other override.
    hud.until(() => plays(hud, 'aim_r_handgun') && !plays(hud, 'dance1'), WINDOW)
    expect(stops(hud).slice(stopped)).toContain('dance1')
    expect(state(hud)).toBe('Walking')
    const started = starts(hud).length
    hud.after(1_000)
    expect(starts(hud)).toHaveLength(started)
    say('stop aim_r_handgun')
    // In-world: ZHAOII run on Aditi 2026-12-21 (aim_r_handgun from another worn script while walking): once the aim stopped, dance1 started again while the walk went on.
    hud.until(() => !plays(hud, 'aim_r_handgun') && plays(hud, 'dance1'), WINDOW)
    expect(state(hud)).toBe('Walking')
  })

  it('backs off for a weapon among more playing animations than the auto-disable list holds', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    hud.after(1_000)
    const say = await wornGun(hud)
    const stopped = stops(hud).length
    const others = ['wink_hollywood', 'yes_head', 'bow', 'backflip', 'salute', 'shout', 'stretch', 'whistle', 'dance8']
    for (const name of others) say(name)
    hud.until(() => others.every(name => plays(hud, name)), WINDOW)
    expect(hud.playing().length).toBeGreaterThanOrEqual(10)
    expect(stops(hud).slice(stopped)).not.toContain('clap')
    say('aim_r_handgun')
    hud.until(() => plays(hud, 'aim_r_handgun') && !plays(hud, 'clap'), WINDOW)
    expect(stops(hud).slice(stopped)).toContain('clap')
  })
})
