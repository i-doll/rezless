import { ACTIVE, SCRIPTED, loadLinkset } from '@rezless/vitest'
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

const WINDOW = 2_000
const POLL = 150

const overrides = (hud: Hud, from: string, to: string, maxMs = WINDOW) => {
  const stopped = stops(hud).length
  hud.until(() => plays(hud, to), maxMs)
  expect(stops(hud).slice(stopped)).toContainEqual([from])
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
  hud.until(() => state(hud) === 'Hovering' && plays(hud, 'salute'), WINDOW)
  hud.after(1_000)
}

const autoStop = (hud: Hud, name: string) => {
  const wake = hud.main.wakeAt
  if (wake === undefined) throw new Error(`autoStop: Main isn't sleeping after starting ${name}`)
  const before = stops(hud).length
  return {
    before: () => {
      const wait = wake - 30 - hud.linkset.clock.now
      if (wait < 0) throw new Error(`autoStop: already past the check before ${name}'s wake`)
      hud.after(wait)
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
    expect(starts(hud)).toContain('clap')
  })

  it('walking forward overrides Walking with walk 1 and stops the default walks', async () => {
    const hud = await standingHud()
    const before = stops(hud).length
    hud.world.holdKeys(hud.avatar, ['forward'])
    overrides(hud, 'clap', 'dance1')
    expect(state(hud)).toBe('Walking')
    hud.after(2_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk forward 3 s): dance1 replaced clap; female_walk never played. In Second Life Main removes the built-in walk only when its handler for the press already reads Walking, which is a race (walk-with-turn run 2026-12-21); rezless always reads Walking at the press, so it always removes it.
    expect(stops(hud).slice(before)).toContainEqual(['walk'])
    expect(stops(hud).slice(before)).toContainEqual(['female_walk'])
    expect(plays(hud, 'walk')).toBe(false)
  })

  it('walking back overrides with walk 1 too', async () => {
    const hud = await standingHud()
    const before = stops(hud).length
    hud.world.holdKeys(hud.avatar, ['back'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk back 2 s): the same as forward, dance1 replaced clap. The removal of the built-in walk is the same race as forward (walk-with-turn run 2026-12-21); rezless always removes it.
    overrides(hud, 'clap', 'dance1')
    expect(state(hud)).toBe('Walking')
    expect(stops(hud).slice(before)).toContainEqual(['walk'])
  })

  it('releasing a back-walk stands, reads Turning Left, then stands again', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['back'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
    hud.after(2_000)
    hud.world.releaseKeys(hud.avatar)
    // In-world: ZHAOII follow-up run on Aditi 2026-12-21 (B. Turning after walking back): after back alone, Second Life read Turning Left once the walk stopped, with or without the AO, though no turn key was pressed; with the HUD dance5 played in it, then clap at Standing. A forward walk gave no Turning state.
    overrides(hud, 'dance1', 'clap')
    expect(state(hud)).toBe('Standing')
    overrides(hud, 'clap', 'dance5')
    expect(state(hud)).toBe('Turning Left')
    overrides(hud, 'dance5', 'clap')
    expect(state(hud)).toBe('Standing')
  })

  it('releasing forward returns to the stand', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
    hud.after(2_000)
    hud.world.releaseKeys(hud.avatar)
    expect(state(hud)).toBe('Walking')
    // In-world: ZHAOII run on Aditi 2026-12-21 (Walk forward 3 s): on release the avatar read Walking while it slowed, then Standing, and clap started.
    overrides(hud, 'dance1', 'clap')
    expect(state(hud)).toBe('Standing')
  })

  it('always-run overrides Running', async () => {
    const hud = await standingHud()
    const before = starts(hud).length
    hud.world.attemptAvatarMovement(hud.avatar, 'alwaysrun')
    hud.world.holdKeys(hud.avatar, ['forward'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Always-run 3 s): it read Walking with dance1 first, then Running with dance2.
    overrides(hud, 'dance1', 'dance2')
    expect(state(hud)).toBe('Running')
    expect(starts(hud).slice(before)).toEqual(['dance1', 'dance2'])
  })

  it('crouching overrides Crouching, crouch-walking CrouchWalking', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['down'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Crouch, then crouch-walk 3 s): Crouching played backflip; with forward added it stayed Crouching while it crept, then read CrouchWalking with dance3.
    overrides(hud, 'clap', 'backflip')
    expect(state(hud)).toBe('Crouching')
    hud.after(500)
    hud.world.holdKeys(hud.avatar, ['down', 'forward'])
    expect(state(hud)).toBe('Crouching')
    overrides(hud, 'backflip', 'dance3')
    expect(state(hud)).toBe('CrouchWalking')
  })

  it('turning in place overrides Turning Left and Turning Right', async () => {
    const hud = await standingHud()
    // In-world: ZHAOII run on Aditi 2026-12-21 (Turn left 2 s): Turning Left played dance5; Standing brought clap back.
    for (const [key, name] of [['turnLeft', 'dance5'], ['turnRight', 'dance6']] as const) {
      hud.world.holdKeys(hud.avatar, [key])
      overrides(hud, 'clap', name)
      expect(state(hud)).toBe(key === 'turnLeft' ? 'Turning Left' : 'Turning Right')
      hud.world.releaseKeys(hud.avatar)
      overrides(hud, name, 'clap')
      hud.after(1_000)
    }
  })

  it('a jump plays PreJumping, Jumping, then Landing with its auto-stop', async () => {
    const hud = await standingHud()
    const stopped = stops(hud).length
    hud.world.holdKeys(hud.avatar, ['up'])
    hud.after(100)
    hud.world.releaseKeys(hud.avatar)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Jump in place): PreJumping played shout, Jumping dance7, Landing yoga_float; yoga_float stayed into Standing until Main's 1.5 s auto-stop sleep ended, then clap.
    hud.until(() => plays(hud, 'shout'), WINDOW)
    expect(stops(hud).slice(stopped)).toContainEqual(['clap'])
    expect(state(hud)).toBe('PreJumping')
    overrides(hud, 'shout', 'dance7')
    expect(state(hud)).toBe('Jumping')
    overrides(hud, 'dance7', 'yoga_float')
    expect(state(hud)).toBe('Landing')
    const stop = autoStop(hud, 'yoga_float')
    const startedAtLanding = starts(hud).length
    hud.until(() => state(hud) === 'Standing', WINDOW)
    expect(plays(hud, 'yoga_float')).toBe(true)
    expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
    stop.before()
    expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
    stop.after()
    hud.until(() => starts(hud).slice(startedAtLanding).includes('clap'), POLL)
  })

  // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast; C9-up): both setFlying from standing and up held from the floor read Hovering Up, never Taking Off, so ZHAOII's missing-state quirk (slot -1) can't be reached.
  it('taking off overrides Hovering Up, then Hovering', async () => {
    const hud = await standingHud()
    hud.world.setFlying(hud.avatar, true)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): Hovering Up played dance8, then Hovering salute.
    overrides(hud, 'clap', 'dance8')
    expect(state(hud)).toBe('Hovering Up')
    overrides(hud, 'dance8', 'salute')
    expect(state(hud)).toBe('Hovering')
  })

  it('flying forward from a hover overrides FlyingSlow, then Flying, and coasts back to Hovering', async () => {
    const hud = await standingHud()
    hover(hud)
    hud.world.holdKeys(hud.avatar, ['forward'])
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): FlyingSlow played yes_happy, then Flying dance4; on release FlyingSlow yes_happy again, then Hovering salute.
    // held-movement-keys.test.ts:508 pins FlyingSlow below 9 m/s, Flying above it, and the coast down through FlyingSlow below 4 m/s to Hovering below 2 m/s.
    overrides(hud, 'salute', 'yes_happy')
    expect(state(hud)).toBe('FlyingSlow')
    overrides(hud, 'yes_happy', 'dance4')
    expect(state(hud)).toBe('Flying')
    hud.after(2_000)
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'dance4', 'yes_happy')
    expect(state(hud)).toBe('FlyingSlow')
    overrides(hud, 'yes_happy', 'salute')
    expect(state(hud)).toBe('Hovering')
  })

  it('flyAvatar to a goal ends hovering with the hover override', async () => {
    const hud = await standingHud()
    // In-world: ZHAOII run on Aditi 2026-12-21 (Fly up, hover, forward 3 s, coast): the flight coasted back through FlyingSlow to Hovering, which started salute.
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
    overrides(hud, 'salute', 'dance8')
    expect(state(hud)).toBe('Hovering Up')
    hud.after(1_000)
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'dance8', 'salute')
    hud.after(1_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (C9-water, C9b-water): down from the hover read Hovering Down with bow.
    hud.world.holdKeys(hud.avatar, ['down'])
    overrides(hud, 'salute', 'bow')
    expect(state(hud)).toBe('Hovering Down')
    hud.world.releaseKeys(hud.avatar)
    overrides(hud, 'bow', 'salute')
    expect(state(hud)).toBe('Hovering')
  })

  describe('stopping flight in the air falls, then lands by speed', () => {
    const dropFrom = async (height: number) => {
      const hud = await standingHud({ avatarPosition: { x: 128, y: 128, z: GROUND + height - TAKE_OFF_RISE } })
      hover(hud)
      expect(hud.avatar.position.z).toBeCloseTo(GROUND + height, 1)
      hud.world.setFlying(hud.avatar, false)
      overrides(hud, 'salute', 'stretch')
      expect(state(hud)).toBe('Falling Down')
      return hud
    }

    // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 3 m): Landing went by before the AO's 0.1 s poll saw it, so no yoga_float played and the stand returned at once.
    // In-world: ZHAOII run on Aditi 2026-12-21 (Flying, detach and re-wear while hovering): a fall of about the same height read Landing long enough for yoga_float, which stayed into Standing until the 1.5 s auto-stop, then clap.
    // rezless models Landing as 0.65 s (measured in #974, held-movement-keys.test.ts, "lands \"Landing\", \"Soft Landing\" or \"Standing Up\" by its speed"); how long it reads varies with sim load.
    it('at 3 m: Landing, yoga_float until the auto-stop', async () => {
      const hud = await dropFrom(3)
      overrides(hud, 'stretch', 'yoga_float', 5_000)
      expect(state(hud)).toBe('Landing')
      const stop = autoStop(hud, 'yoga_float')
      const startedAtLanding = starts(hud).length
      hud.until(() => state(hud) === 'Standing', WINDOW)
      expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
      stop.before()
      expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
      stop.after()
      hud.until(() => starts(hud).slice(startedAtLanding).includes('clap'), POLL)
    })

    it('at 12 m: Soft Landing, yoga_float again until the auto-stop', async () => {
      const hud = await dropFrom(12)
      // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 13 m): Soft Landing played yoga_float, which stayed into Standing until the auto-stop, then the stand override started.
      overrides(hud, 'stretch', 'yoga_float', 5_000)
      expect(state(hud)).toBe('Soft Landing')
      const stop = autoStop(hud, 'yoga_float')
      const startedAtLanding = starts(hud).length
      hud.until(() => state(hud) === 'Standing', WINDOW)
      expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
      stop.before()
      expect(starts(hud).slice(startedAtLanding)).not.toContain('clap')
      stop.after()
      hud.until(() => starts(hud).slice(startedAtLanding).includes('clap'), POLL)
    })

    it('at 30 m: Standing Up, whistle until the auto-stop', async () => {
      const hud = await dropFrom(30)
      // In-world: ZHAOII run on Aditi 2026-12-21 (Stop flying at about 34 m): Standing Up played whistle; the auto-stop ended it while Standing Up went on, nothing played until Standing, then the stand override.
      overrides(hud, 'stretch', 'whistle', 5_000)
      expect(state(hud)).toBe('Standing Up')
      const stop = autoStop(hud, 'whistle')
      stop.before()
      stop.after()
      expect(state(hud)).toBe('Standing Up')
      const startsAtStop = starts(hud).length
      hud.until(() => state(hud) === 'Standing', 3_000)
      expect(starts(hud)).toHaveLength(startsAtStop)
      hud.until(() => starts(hud).slice(startsAtStop).includes('clap'), POLL)
    })
  })

  it('original ZHAOII: Striding and Walking share walk 1', async () => {
    const hud = await standingHud()
    const { linkset: seat } = await loadLinkset({
      world: hud.world, region: 'home', owner: OWNER, position: { x: 129, y: 129, z: 22.5 }, prims: [{}],
    })
    hud.world.sitAvatar(hud.avatar, seat.prims[0]!)
    overrides(hud, 'clap', 'sit_female')
    seat.remove()
    // In-world: ZHAOII run on Aditi 2026-12-21 (C11-stand): standing from a seat read Striding, then Walking with dance1.
    // packages/vitest/test/flying-ground-sit-seat-death-departure.test.ts:185 pins "Striding" for about a quarter of a second after the seat dies.
    hud.until(() => state(hud) === 'Striding', WINDOW)
    overrides(hud, 'sit_female', 'dance1')
    expect(state(hud)).toBe('Striding')
    overrides(hud, 'dance1', 'clap')
  })

  // rezless raises no avatar collisions itself, so the test fires the events Second Life raises in the worn HUD.
  it.each(['collision_start', 'collision', 'collision_end'])('a %s in the HUD overrides a state change at once', async (event) => {
    const hud = await standingHud()
    hud.world.sitAvatarOnGround(hud.avatar)
    expect(plays(hud, 'sleep')).toBe(false)
    const crate = { key: '11111111-1111-4111-8111-111111111111', name: 'crate', owner: OWNER, type: ACTIVE | SCRIPTED }
    hud.main.fire(event, { num_detected: 1, detected: [crate] })
    expect(plays(hud, 'sleep')).toBe(true)
  })

  describe('rewearing', () => {
    it('original ZHAOII: rewearing after a settled walk while still walking leaves no animation', async () => {
      const hud = await standingHud()
      hud.world.holdKeys(hud.avatar, ['forward'])
      hud.until(() => plays(hud, 'dance1'), WINDOW)
      hud.after(1_000)
      hud.detach()
      hud.after(500)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 2: settled walking, detach and re-wear while walking): the list was empty after the attach, with no walk override and no built-in walk for the rest of the walk.
      stays(hud, () => hud.playing().length === 0 && state(hud) === 'Walking', 1_500)
      const before = starts(hud).length
      hud.world.releaseKeys(hud.avatar)
      hud.until(() => starts(hud).slice(before).includes('clap'), WINDOW)
    })

    it('wearing after starting to walk while detached plays walk 1', async () => {
      const hud = await standingHud()
      hud.detach()
      hud.world.holdKeys(hud.avatar, ['forward'])
      hud.after(1_000)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 3: standing, detach, start walking, re-wear): the list was empty after the attach, then dance1 started; the built-in walk wasn't restarted.
      hud.until(() => plays(hud, 'dance1'), WINDOW)
      expect(plays(hud, 'walk')).toBe(false)
    })

    it('original ZHAOII: rewearing while hovering leaves no animation', async () => {
      const hud = await standingHud()
      hover(hud)
      hud.detach()
      hud.after(500)
      hud.wear()
      // In-world: ZHAOII run on Aditi 2026-12-21 (Flying, detach and re-wear while hovering): the list was empty after the attach, with no hover anim and no salute for as long as it hovered.
      stays(hud, () => hud.playing().length === 0 && state(hud) === 'Hovering', 1_800)
    })

    it('wearing after taking off while detached plays the hover override', async () => {
      const hud = await standingHud()
      hud.detach()
      hud.world.setFlying(hud.avatar, true)
      hud.until(() => state(hud) === 'Hovering', WINDOW)
      hud.after(1_000)
      const before = starts(hud).length
      hud.wear()
      // In-world: ZHAOII follow-up run on Aditi 2026-12-21 (A. Hover rewear after a take-off while detached): the wear emptied the list, then salute started, since the hover set differs from the stand set; nothing played after the one-shot salute ended.
      hud.until(() => starts(hud).slice(before).includes('salute'), WINDOW)
    })
  })

  it('detaching the HUD stops the animations it started', async () => {
    const hud = await standingHud()
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
    hud.detach()
    // In-world: ZHAOII follow-up run on Aditi 2026-12-21 (C. Animations of a detached object): Second Life stopped every animation the object's scripts started once it detached, looped or one-shot, the HUD's override included; the built-in state animation stayed.
    // dance1 has only just started, so in Second Life it would not end on its own inside this 1 s window.
    hud.until(() => !plays(hud, 'dance1'), 1_000)
  })
})
