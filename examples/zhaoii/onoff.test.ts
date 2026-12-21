import { describe, expect, it } from 'vitest'
import { animKey, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const WINDOW = 2_000
const SLEEP_MS = 2_000

const plays = (hud: Hud, name: string) => hud.playing().includes(animKey(name))
const starts = (hud: Hud) => hud.main.callsOf('llStartAnimation').map(c => c.args[0])
const stops = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args[0])
const rootTexture = (hud: Hud) => hud.root.params.faces[4]!.texture
const keyOf = (hud: Hud, name: string) => hud.root.inventory.find(i => i.name === name)!.key
const menuTexture = (hud: Hud) => hud.buttons.MenuHide.params.faces[4]!.texture
const menuKeyOf = (hud: Hud, name: string) => hud.buttons.MenuHide.inventory.find(i => i.name === name)!.key

async function standingHud() {
  const hud = await loadHud()
  hud.loadCard('Default')
  hud.after(1_000)
  expect(plays(hud, 'clap')).toBe(true)
  return hud
}

const off = (hud: Hud) => {
  hud.touch('root')
  hud.until(() => !hud.main.running && !hud.cache.running, SLEEP_MS + WINDOW)
}

describe('ZHAOII On and Off', () => {
  it('Off stops the overrides and, after 2 s, the Main and Cache scripts', async () => {
    const hud = await standingHud()
    hud.touch('root')
    // In-world: ZHAOII run on Aditi 2026-12-21 (Off, then On, in the same stand): the stand override stopped first and Main and Cache were both found stopped afterwards.
    hud.until(() => !plays(hud, 'clap'), WINDOW)
    expect(stops(hud)).toContain('clap')
    hud.until(() => rootTexture(hud) === keyOf(hud, 'off'), WINDOW)
    expect(hud.main.running).toBe(true)
    expect(hud.cache.running).toBe(true)
    // ZHAOII sleeps llSleep(2) before it stops the two scripts.
    hud.until(() => !hud.main.running && !hud.cache.running, SLEEP_MS + WINDOW)

    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'walk'), WINDOW)
    hud.after(1_000)
    expect(plays(hud, 'dance1')).toBe(false)
    expect(starts(hud)).not.toContain('dance1')
  })

  it('On starts both scripts and overrides the next change', async () => {
    const hud = await standingHud()
    off(hud)
    hud.touch('root')
    hud.until(() => hud.main.running && hud.cache.running, WINDOW)
    hud.until(() => rootTexture(hud) === keyOf(hud, 'on'), WINDOW)

    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
  })

  it('original ZHAOII: On in the same stand plays no override until the state changes', async () => {
    const hud = await standingHud()
    off(hud)
    hud.touch('root')
    hud.until(() => hud.main.running && hud.cache.running, WINDOW)
    const before = starts(hud).filter(n => n === 'clap').length
    hud.after(5_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Off, then On, in the same stand): after On, Main ran again but no stand override started for as long as the avatar kept standing.
    expect(starts(hud).filter(n => n === 'clap').length).toBe(before)

    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => plays(hud, 'dance1'), WINDOW)
    hud.world.releaseKeys(hud.avatar)
    hud.until(() => starts(hud).filter(n => n === 'clap').length > before, 5_000)
  })
})

describe('ZHAOII Menu and Hide', () => {
  it('MenuHide swaps its texture between menu and hide', async () => {
    const hud = await loadHud()
    const shown = menuTexture(hud)
    expect([menuKeyOf(hud, 'menu'), menuKeyOf(hud, 'hide')]).toContain(shown)
    const other = shown === menuKeyOf(hud, 'menu') ? menuKeyOf(hud, 'hide') : menuKeyOf(hud, 'menu')

    hud.touch('MenuHide')
    hud.until(() => menuTexture(hud) === other, WINDOW)
    hud.touch('MenuHide')
    hud.until(() => menuTexture(hud) === shown, WINDOW)
  })
})

describe('ZHAOII owner-only buttons', () => {
  const names = ['root', 'Load', 'Sit', 'Walk', 'GroundSit', 'NextStand', 'SitOnOff', 'MenuHide'] as const

  it('touches by someone else do nothing', async () => {
    const hud = await standingHud()
    const stranger = hud.world.addAvatar({ region: 'home', username: 'zhaoii.stranger', position: { x: 126, y: 128, z: 22.975 } })
    const prims = [hud.root, ...Object.values(hud.buttons)]
    const snapshot = () => ({
      links: prims.map(p => p.scripts.map(s => s.callsOf('llMessageLinked').length)),
      playing: hud.playing(),
      started: starts(hud).length,
      stopped: stops(hud).length,
      said: hud.ownerSaid().length,
      dialogs: hud.linkset.allScripts().map(s => s.dialogs.length),
      textures: prims.map(p => p.params.faces[4]?.texture),
      running: [hud.main.running, hud.cache.running, hud.onOff.running],
    })

    for (const name of names) {
      const before = snapshot()
      hud.touch(name, { key: stranger.key, name: stranger.username })
      hud.after(3_000)
      expect(snapshot(), name).toEqual(before)
    }

    const started = starts(hud).length
    hud.touch('NextStand')
    hud.until(() => starts(hud).length > started, WINDOW)
  })
})
