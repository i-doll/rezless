import { loadLinkset } from '@rezless/vitest'
import { describe, expect, it } from 'vitest'
import { OWNER, animKey, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const GROUND = 22.975
const TAKE_OFF_RISE = 2.65

async function standingHud(opts: Parameters<typeof loadHud>[0] = {}) {
  const hud = await loadHud(opts)
  hud.loadCard('Default')
  hud.after(1_000)
  return hud
}

const plays = (hud: Hud, name: string) => hud.playing().includes(animKey(name))
const state = (hud: Hud) => hud.world.locomotion(hud.avatar)
const stops = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args)
const starts = (hud: Hud) => hud.main.callsOf('llStartAnimation').map(c => c.args[0])

const overrides = (hud: Hud, from: string, to: string, maxMs: number) => {
  hud.until(() => plays(hud, to), maxMs)
  expect(plays(hud, from)).toBe(false)
}

const stays = (hud: Hud, predicate: () => boolean, ms: number) => {
  const end = hud.linkset.clock.now + ms
  while (hud.linkset.clock.now < end) {
    expect(predicate()).toBe(true)
    hud.after(22)
  }
}

const hover = (hud: Hud) => {
  hud.world.setFlying(hud.avatar, true)
  hud.until(() => state(hud) === 'Hovering' && plays(hud, 'salute'), 1_000)
  hud.after(1_000)
}

const autoStop = (hud: Hud, name: string) => {
  const wake = hud.main.wakeAt
  if (wake === undefined) throw new Error(`autoStop: Main isn't sleeping after starting ${name}`)
  const before = stops(hud).length
  return {
    before: () => {
      hud.after(wake - 30 - hud.linkset.clock.now)
      expect(stops(hud).slice(before)).not.toContainEqual([name])
    },
    after: () => {
      hud.after(wake + 30 - hud.linkset.clock.now)
      expect(stops(hud).slice(before)).toContainEqual([name])
    },
  }
}

describe('ZHAOII locomotion overrides', () => {
  it('standing plays stand 1', async () => {
    const hud = await standingHud()
    // In-world: ZHAOII run on Aditi 2026-12-21 (Stand): each stand-1 start played clap.
    expect(plays(hud, 'clap')).toBe(true)
  })

  it('walking forward overrides Walking with walk 1 and stops the default walks', async () => {
    const hud = await standingHud()
    const before = stops(hud).length
    hud.world.holdKeys(hud.avatar, ['forward'])
    overrides(hud, 'clap', 'dance1', 300)
    expect(state(hud)).toBe('Walking')
    hud.after(2_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk forward 3 s): Walking at 0.49 s, dance1 at 0.53 s, the built-in walk gone at 0.60 s; female_walk never played.
    expect(stops(hud).slice(before)).toContainEqual(['walk'])
    expect(stops(hud).slice(before)).toContainEqual(['female_walk'])
  })

  it('walking back overrides with walk 1 too', async () => {
    const hud = await standingHud()
    const before = stops(hud).length
    hud.world.holdKeys(hud.avatar, ['back'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk back 2 s): Walking (v -3.20) at 0.49 s, dance1 at 0.56 s, walk gone at 0.60 s.
    overrides(hud, 'clap', 'dance1', 300)
    expect(state(hud)).toBe('Walking')
    expect(stops(hud).slice(before)).toContainEqual(['walk'])
  })

  it('releasing forward returns to the stand', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'dance1'), 300)
    hud.after(2_000)
    hud.world.releaseKeys(hud.avatar)
    hud.after(300)
    expect(state(hud)).toBe('Walking')
    expect(plays(hud, 'clap')).toBe(false)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk forward 3 s): on release Walking until 3.93 s, then Standing and clap at 3.98 s.
    overrides(hud, 'dance1', 'clap', 400)
    expect(state(hud)).toBe('Standing')
  })

  it('always-run overrides Running', async () => {
    const hud = await standingHud()
    const before = starts(hud).length
    hud.world.attemptAvatarMovement(hud.avatar, 'alwaysrun')
    hud.world.holdKeys(hud.avatar, ['forward'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Always-run 3 s): Walking with dance1 for 0.2 s, then Running at 0.69 s and dance2 at 0.78 s.
    overrides(hud, 'dance1', 'dance2', 600)
    expect(state(hud)).toBe('Running')
    expect(starts(hud).slice(before)).toEqual(['dance1', 'dance2'])
  })

  it('crouching overrides Crouching, crouch-walking CrouchWalking', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['down'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Crouch, then crouch-walk 3 s): Crouching at 0.44 s, backflip at 0.53 s; CrouchWalking at 2.00 m/s, dance3 0.11 s later.
    overrides(hud, 'clap', 'backflip', 300)
    expect(state(hud)).toBe('Crouching')
    hud.after(500)
    hud.world.holdKeys(hud.avatar, ['down', 'forward'])
    hud.after(500)
    expect(state(hud)).toBe('Crouching')
    expect(plays(hud, 'dance3')).toBe(false)
    overrides(hud, 'backflip', 'dance3', 500)
    expect(state(hud)).toBe('CrouchWalking')
  })

  it('turning in place overrides Turning Left and Turning Right', async () => {
    const hud = await standingHud()
    // In-world: ZHAOII run on Aditi 2026-12-21 (Turn left 2 s): Turning Left at 1.11 s, dance5 at 1.16 s; Standing at 2.60 s, clap at 2.71 s.
    // held-movement-keys.test.ts pins Turning Left and Turning Right from 0.75 s after the press.
    for (const [key, name] of [['turnLeft', 'dance5'], ['turnRight', 'dance6']] as const) {
      hud.world.holdKeys(hud.avatar, [key])
      hud.after(600)
      expect(plays(hud, name)).toBe(false)
      overrides(hud, 'clap', name, 400)
      expect(state(hud)).toBe(key === 'turnLeft' ? 'Turning Left' : 'Turning Right')
      hud.world.releaseKeys(hud.avatar)
      overrides(hud, name, 'clap', 1_000)
      hud.after(1_000)
    }
  })

  it('a jump plays PreJumping, Jumping, then Landing with its auto-stop', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['up'])
    hud.after(100)
    hud.world.releaseKeys(hud.avatar)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Jump in place): PreJumping 0.44 s (shout 0.53 s), Jumping 1.20 s (dance7 1.29 s), Landing 3.00 s (yoga_float 3.09 s), Standing 3.69 s, clap 4.60 s after the 1.5 s auto-stop.
    overrides(hud, 'clap', 'shout', 300)
    expect(state(hud)).toBe('PreJumping')
    overrides(hud, 'shout', 'dance7', 1_000)
    expect(state(hud)).toBe('Jumping')
    overrides(hud, 'dance7', 'yoga_float', 2_500)
    expect(state(hud)).toBe('Landing')
    const stop = autoStop(hud, 'yoga_float')
    hud.until(() => state(hud) === 'Standing', 1_000)
    expect(plays(hud, 'yoga_float')).toBe(true)
    expect(plays(hud, 'clap')).toBe(false)
    stop.before()
    expect(plays(hud, 'clap')).toBe(false)
    stop.after()
    hud.until(() => plays(hud, 'clap'), 150)
  })

  // Held-key take-off reads "Hovering Up", never "Taking Off", so ZHAOII's missing-state quirk (slot -1) can't be reached here.
  it('taking off overrides Hovering Up, then Hovering', async () => {
    const hud = await standingHud()
    hud.world.setFlying(hud.avatar, true)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): Hovering Up with dance8 at 0.47 s, Hovering with salute at 0.80 s.
    overrides(hud, 'clap', 'dance8', 200)
    expect(state(hud)).toBe('Hovering Up')
    overrides(hud, 'dance8', 'salute', 500)
    expect(state(hud)).toBe('Hovering')
  })

  it('flying forward from a hover overrides FlyingSlow, then Flying, and coasts back to Hovering', async () => {
    const hud = await standingHud()
    hover(hud)
    hud.world.holdKeys(hud.avatar, ['forward'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): FlyingSlow (yes_happy) 8.76 s, Flying (dance4) 8.96 s; on release FlyingSlow (yes_happy) 12.20 s, Hovering (salute) 12.47 s.
    // held-movement-keys.test.ts:508 pins FlyingSlow below 9 m/s, Flying above it, and the coast down through FlyingSlow below 4 m/s to Hovering below 2 m/s.
    overrides(hud, 'salute', 'yes_happy', 200)
    expect(state(hud)).toBe('FlyingSlow')
    overrides(hud, 'yes_happy', 'dance4', 600)
    expect(state(hud)).toBe('Flying')
    hud.after(2_000)
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'dance4', 'yes_happy', 1_000)
    expect(state(hud)).toBe('FlyingSlow')
    overrides(hud, 'yes_happy', 'salute', 600)
    expect(state(hud)).toBe('Hovering')
  })

  it('flyAvatar to a goal ends hovering with the hover override', async () => {
    const hud = await standingHud()
    const from = { ...hud.avatar.position }
    const to = { x: from.x + 20, y: from.y, z: from.z + 10 }
    const move = hud.world.flyAvatar(hud.avatar, to)
    hud.until(() => hud.world.heldKeys(hud.avatar).length > 0, 3_000)
    const before = starts(hud).length
    hud.until(() => hud.world.heldKeys(hud.avatar).length === 0 && state(hud) === 'Hovering' && plays(hud, 'salute'), 10_000)
    hud.after(1_000)
    await move
    expect(starts(hud).slice(before).at(-1)).toBe('salute')
    expect(hud.avatar.position.x).toBeCloseTo(to.x, 0)
    expect(hud.avatar.position.z).toBeCloseTo(to.z, 0)
  })

  it('hovering up and down override Hovering Up and Hovering Down', async () => {
    const hud = await standingHud()
    hover(hud)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): up from the hover read Hovering Up with dance8, then Hovering with salute.
    // held-movement-keys.test.ts:439 pins Hovering Up and Hovering Down while up or down is held.
    hud.world.holdKeys(hud.avatar, ['up'])
    overrides(hud, 'salute', 'dance8', 200)
    expect(state(hud)).toBe('Hovering Up')
    hud.after(1_000)
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'dance8', 'salute', 1_500)
    hud.after(1_000)
    hud.world.holdKeys(hud.avatar, ['down'])
    overrides(hud, 'salute', 'bow', 200)
    expect(state(hud)).toBe('Hovering Down')
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'bow', 'salute', 1_500)
    expect(state(hud)).toBe('Hovering')
  })

  describe('stopping flight in the air falls, then lands by speed', () => {
    const dropFrom = async (height: number) => {
      const hud = await standingHud({ avatarPosition: { x: 128, y: 128, z: GROUND + height - TAKE_OFF_RISE } })
      hover(hud)
      expect(hud.avatar.position.z).toBeCloseTo(GROUND + height, 1)
      hud.world.setFlying(hud.avatar, false)
      overrides(hud, 'salute', 'stretch', 200)
      expect(state(hud)).toBe('Falling Down')
      return hud
    }

    // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 3 m): from 2.94 m, Landing lasted under 0.07 s, too short for the AO's 0.1 s poll, so no yoga_float played and the stand returned at once.
    // In-world: ZHAOII run on Aditi 2026-12-21 (Flying, detach and re-wear while hovering): from 2.6 m, Landing lasted 0.6 s with yoga_float, Standing 0.6 s later, clap 1.54 s after yoga_float started.
    // rezless models Landing as 0.65 s (measured in #974, held-movement-keys.test.ts:566); timing varies with sim load.
    it('at 3 m: Landing, yoga_float for 0.65 s', async () => {
      const hud = await dropFrom(3)
      overrides(hud, 'stretch', 'yoga_float', 1_500)
      expect(state(hud)).toBe('Landing')
      const stop = autoStop(hud, 'yoga_float')
      hud.until(() => state(hud) === 'Standing', 800)
      expect(plays(hud, 'clap')).toBe(false)
      stop.before()
      expect(plays(hud, 'clap')).toBe(false)
      stop.after()
      hud.until(() => plays(hud, 'clap'), 150)
    })

    it('at 12 m: Soft Landing, yoga_float again for 1.4 s', async () => {
      const hud = await dropFrom(12)
      // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 13 m): Soft Landing at 2.07 s, yoga_float 2.22 s, Standing 3.62 s, yoga_float stopped and the stand started at 3.73 s, 1.51 s after it began.
      overrides(hud, 'stretch', 'yoga_float', 2_500)
      expect(state(hud)).toBe('Soft Landing')
      const stop = autoStop(hud, 'yoga_float')
      hud.until(() => state(hud) === 'Standing', 1_500)
      expect(plays(hud, 'clap')).toBe(false)
      stop.before()
      expect(plays(hud, 'clap')).toBe(false)
      stop.after()
      hud.until(() => plays(hud, 'clap'), 150)
    })

    it('at 30 m: Standing Up, whistle for 2.8 s', async () => {
      const hud = await dropFrom(30)
      // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 34 m): Standing Up with whistle at 3.11 s, whistle stopped at 4.64 s, Standing 5.91 s with the stand override.
      overrides(hud, 'stretch', 'whistle', 3_500)
      expect(state(hud)).toBe('Standing Up')
      const stop = autoStop(hud, 'whistle')
      stop.before()
      stop.after()
      expect(state(hud)).toBe('Standing Up')
      const startsAtStop = starts(hud).length
      hud.until(() => state(hud) === 'Standing', 2_000)
      expect(starts(hud)).toHaveLength(startsAtStop)
      hud.until(() => plays(hud, 'clap'), 150)
    })
  })

  it('original ZHAOII: Striding and Walking share walk 1', async () => {
    const hud = await standingHud()
    const { linkset: seat } = await loadLinkset({
      world: hud.world, region: 'home', owner: OWNER, position: { x: 129, y: 129, z: 22.5 }, prims: [{}],
    })
    hud.world.sitAvatar(hud.avatar, seat.prims[0]!)
    overrides(hud, 'clap', 'sit_female', 300)
    seat.remove()
    // packages/vitest/test/flying-ground-sit-seat-death-departure.test.ts:185 pins "Striding" until about 270 ms after the seat dies.
    hud.until(() => state(hud) === 'Striding', 100)
    overrides(hud, 'sit_female', 'dance1', 250)
    expect(state(hud)).toBe('Striding')
    overrides(hud, 'dance1', 'clap', 400)
  })

  describe('rewearing', () => {
    it('original ZHAOII: rewearing after a settled walk while still walking leaves no animation', async () => {
      const hud = await standingHud()
      hud.world.holdKeys(hud.avatar, ['forward'])
      hud.until(() => plays(hud, 'dance1'), 300)
      hud.after(1_000)
      hud.detach()
      hud.after(500)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 2: settled walking, detach and re-wear while walking): the list was empty after the attach, no walk override and no built-in walk for the 2.4 s walked after it.
      stays(hud, () => hud.playing().length === 0 && state(hud) === 'Walking', 1_500)
      hud.world.releaseKeys(hud.avatar)
      hud.until(() => plays(hud, 'clap'), 1_000)
    })

    it('wearing after starting to walk while detached plays walk 1', async () => {
      const hud = await standingHud()
      hud.detach()
      hud.world.holdKeys(hud.avatar, ['forward'])
      hud.after(1_000)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 3: standing, detach, start walking, re-wear): the list was empty after the attach, then dance1 at 0.16 s; the built-in walk wasn't restarted.
      hud.until(() => plays(hud, 'dance1'), 200)
      expect(plays(hud, 'walk')).toBe(false)
    })

    it('original ZHAOII: rewearing while hovering leaves no animation', async () => {
      const hud = await standingHud()
      hover(hud)
      hud.detach()
      hud.after(500)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Flying, detach and re-wear while hovering): the list was empty after the attach, no hover anim and no salute for 1.8 s.
      stays(hud, () => hud.playing().length === 0 && state(hud) === 'Hovering', 1_800)
    })

    it('wearing after taking off while detached plays the hover override', async () => {
      const hud = await standingHud()
      hud.detach()
      hud.world.setFlying(hud.avatar, true)
      hud.until(() => state(hud) === 'Hovering', 1_000)
      hud.after(1_000)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 3: standing, detach, start walking, re-wear): a rewear into a state whose set differs from the saved stand set started the override within about 0.15 s.
      hud.until(() => plays(hud, 'salute'), 200)
    })
  })
})
