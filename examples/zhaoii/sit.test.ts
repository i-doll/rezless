import { loadLinkset } from '@rezless/vitest'
import { describe, expect, it } from 'vitest'
import { OWNER, animKey, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const WINDOW = 2_000

const plays = (hud: Hud, name: string) => hud.playing().includes(animKey(name))
const state = (hud: Hud) => hud.world.locomotion(hud.avatar)
const stops = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args[0])

const pick = (hud: Hud, button: 'Sit' | 'Walk' | 'GroundSit') => {
  const shown = hud.onOff.dialogs.length
  hud.touch(button)
  hud.until(() => hud.onOff.dialogs.length > shown, WINDOW)
  return hud.onOff.dialogs[shown]!
}

async function standingHud(opts: Parameters<typeof loadHud>[0] = {}) {
  const hud = await loadHud(opts)
  hud.loadCard('Default')
  hud.after(1_000)
  return hud
}

async function sitOnBox(hud: Hud) {
  const { linkset } = await loadLinkset({
    world: hud.world, region: 'home', owner: OWNER, position: { x: 130, y: 128, z: 22.5 },
    prims: [{ name: 'seat' }],
  })
  linkset.prims[0]!.params.sitTarget = { enabled: true, offset: { x: 0, y: 0, z: 0.6 }, rotation: { x: 0, y: 0, z: 0, s: 1 } }
  expect(hud.world.userSitAvatar(hud.avatar, linkset.prims[0]!)).toBe(true)
  hud.until(() => state(hud) === 'Sitting' && plays(hud, 'sit_female'), WINDOW)
}

const groundSit = (hud: Hud) => {
  hud.world.sitAvatarOnGround(hud.avatar)
  hud.until(() => state(hud) === 'Sitting on Ground', WINDOW)
}

const textureOf = (hud: Hud) => hud.buttons.SitOnOff.params.faces[4]!.texture
const itemKeyOf = (hud: Hud, name: string) => hud.buttons.SitOnOff.inventory.find(i => i.name === name)!.key

describe('ZHAOII sit overrides', () => {
  it('sitting plays sit 1', async () => {
    const hud = await standingHud()
    await sitOnBox(hud)
    // In-world: ZHAOII run on Aditi 2026-12-21 (C11): sitting on a box played sit_female over the built-in sit.
    expect(plays(hud, 'sit_female')).toBe(true)
  })

  it('SitOnOff off plays the default sit, on again the override', async () => {
    const hud = await standingHud()
    await sitOnBox(hud)
    expect(textureOf(hud)).toBe(itemKeyOf(hud, 'siton'))
    hud.touch('SitOnOff')
    // In-world: ZHAOII run on Aditi 2026-12-21 (C11): SitOnOff toggled the override live while seated; sit_female stopped and the built-in sit stayed playing.
    hud.until(() => !plays(hud, 'sit_female'), WINDOW)
    expect(textureOf(hud)).toBe(itemKeyOf(hud, 'sitoff'))
    expect(stops(hud)).toContain('sit_female')
    expect(plays(hud, 'sit')).toBe(true)
    hud.touch('SitOnOff')
    hud.until(() => plays(hud, 'sit_female'), WINDOW)
    expect(textureOf(hud)).toBe(itemKeyOf(hud, 'siton'))
    expect(plays(hud, 'sit')).toBe(true)
  })

  it('the Sit dialog sets a new sit', async () => {
    const hud = await standingHud()
    await sitOnBox(hud)
    expect(pick(hud, 'Sit').buttons).toEqual(['sit_female', 'motorcycle_sit', 'express_embarrassed_emot'])
    const m = hud.mark()
    hud.answer('motorcycle_sit')
    hud.until(() => hud.saidSince(m).length > 0, WINDOW)
    expect(hud.saidSince(m)).toEqual(['New sitting animation: motorcycle_sit'])
    hud.until(() => plays(hud, 'motorcycle_sit'), WINDOW)
    expect(plays(hud, 'sit_female')).toBe(false)
  })

  it('ground sitting plays ground sit 1', async () => {
    const hud = await standingHud()
    groundSit(hud)
    // In-world: ZHAOII run on Aditi 2026-12-21 (C12): the ground sit read Sitting on Ground over sit_ground_constrained, and sleep played over it.
    hud.until(() => plays(hud, 'sleep'), WINDOW)
  })

  it('the Walk dialog lists the walks and sets the chosen one', async () => {
    const hud = await standingHud()
    const shown = pick(hud, 'Walk')
    expect(shown.message.startsWith('Select the walk animation to use:\n\nCurrently: dance1')).toBe(true)
    expect(shown.buttons).toEqual(['dance1', 'kick_roundhouse_r', 'nyanya'])
    const m = hud.mark()
    hud.answer('nyanya')
    hud.until(() => hud.saidSince(m).length > 0, WINDOW)
    expect(hud.saidSince(m)).toEqual(['New walking animation: nyanya'])
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => state(hud) === 'Walking' && plays(hud, 'nyanya'), WINDOW)
    expect(plays(hud, 'dance1')).toBe(false)
  })

  it('the Sit dialog cuts long names to 24 characters', async () => {
    const hud = await standingHud()
    expect(pick(hud, 'Sit').buttons).toContain('express_embarrassed_emot')
  })

  it('original ZHAOII: a cut sit name matches only within the first 24 slots', async () => {
    const hud = await standingHud()
    pick(hud, 'Sit')
    const m = hud.mark()
    hud.answer('express_embarrassed_emot')
    hud.after(1_000)
    expect(hud.saidSince(m)).toEqual([])
    await sitOnBox(hud)
    expect(plays(hud, 'express_embarrassed_emote')).toBe(false)
  })

  it('original ZHAOII: the GroundSit dialog lists the sit animations', async () => {
    const hud = await standingHud()
    const shown = pick(hud, 'GroundSit')
    expect(shown.message.startsWith('Select the ground sit animation to use:')).toBe(true)
    expect(shown.buttons).toEqual(['sit_female', 'motorcycle_sit', 'express_embarrassed_emot'])
    const m = hud.mark()
    hud.answer('motorcycle_sit')
    hud.until(() => hud.saidSince(m).length > 0, WINDOW)
    expect(hud.saidSince(m)).toEqual(['New sitting on ground animation: motorcycle_sit'])
    groundSit(hud)
    hud.until(() => plays(hud, 'motorcycle_sit'), WINDOW)
    expect(plays(hud, 'sleep')).toBe(false)
  })

  it('a dialog with nothing configured says so', async () => {
    const hud = await loadHud()
    hud.loadCard('Empty')
    expect(pick(hud, 'Walk').message.endsWith('No overrides have been configured.')).toBe(true)
  })
})
