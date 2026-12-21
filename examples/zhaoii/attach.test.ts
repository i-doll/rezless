import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONTROL_BACK, CONTROL_FWD, PERMISSION_TAKE_CONTROLS, PERMISSION_TRIGGER_ANIMATION } from '@rezless/vitest'
import type { Vector } from '@rezless/vitest'
import { animKey, filledCard, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const vendored = (path: string) => readFileSync(new URL(`./zhaoii/${path}`, import.meta.url), 'utf8')
const emptyLines = vendored('Empty').split('\n')

const vectorsOf = (line: string) => [...line.matchAll(/<([^>]*)>/g)].map(m => {
  const [x, y, z] = m[1]!.split(',').map(Number)
  return { x: x!, y: y!, z: z! }
})
const layoutLine0 = (folder: string) => vectorsOf(vendored(`${folder}/layout`).split('\n')[0]!)

const expectNear = (actual: Vector, expected: Vector) => {
  expect(actual.x).toBeCloseTo(expected.x, 5)
  expect(actual.y).toBeCloseTo(expected.y, 5)
  expect(actual.z).toBeCloseTo(expected.z, 5)
}
const near = (a: Vector, b: Vector) => Math.abs(a.x - b.x) < 1e-5 && Math.abs(a.y - b.y) < 1e-5 && Math.abs(a.z - b.z) < 1e-5

const ASK = PERMISSION_TRIGGER_ANIMATION | PERMISSION_TAKE_CONTROLS
const asks = (hud: Hud) => hud.main.permissionRequests.filter(r => r.permissions === ASK)
const takes = (hud: Hud) => hud.main.callsOf('llTakeControls').map(c => c.args)

const otherButtons = [
  ['Load', 'buttonLoad'],
  ['Sit', 'buttonSit'],
  ['Walk', 'buttonWalk'],
  ['GroundSit', 'buttonGsit'],
  ['NextStand', 'buttonNextStand'],
  ['SitOnOff', 'buttonSitOnOff'],
] as const

describe('the ZHAOII HUD', () => {
  it("filledCard keeps Empty's headers and fills the slots ZHAOII reads", () => {
    const card = filledCard()
    expect(card).toHaveLength(78)
    expect(card[0]).toBe(emptyLines[0])
    expect(card[1]).toBe('dance1')
    expect(card[29]).toBe('peace|point_me')
    expect(card[59]).toBe('')
  })

  it('wearing asks for animation and control permission and takes forward and back', async () => {
    const hud = await loadHud()
    const last = asks(hud).at(-1)
    expect(last).toMatchObject({ agent: hud.avatar.key, permissions: ASK, answered: true })
    expect(takes(hud).at(-1)).toEqual([CONTROL_BACK | CONTROL_FWD, 1, 1])

    const asked = asks(hud).length
    const taken = takes(hud).length
    hud.rewear()
    expect(asks(hud).length).toBeGreaterThan(asked)
    expect(asks(hud).at(-1)?.answered).toBe(true)
    expect(takes(hud).length).toBeGreaterThan(taken)
    expect(takes(hud).at(-1)).toEqual([CONTROL_BACK | CONTROL_FWD, 1, 1])
  })

  it('resetting Main while worn asks again and overrides again once a card is loaded', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    hud.after(1_000)
    const asked = asks(hud).length
    const taken = takes(hud).length
    hud.main.reset()
    hud.until(() => asks(hud).length > asked && asks(hud).at(-1)!.answered && takes(hud).length > taken, 2_000)
    expect(takes(hud).at(-1)).toEqual([CONTROL_BACK | CONTROL_FWD, 1, 1])
    hud.loadCard('Default')
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => hud.playing().includes(animKey('dance1')), 3_000)
  })

  it('wearing says Override activated with a free-memory percentage', async () => {
    const hud = await loadHud()
    expect(hud.ownerSaid()).toContainEqual(expect.stringMatching(/^Override activated\. \(\d+% free\)$/))
  })

  it("the root and MenuHide button move to the attach point's offsets on attach", async () => {
    const hud = await loadHud({ attachPoint: 31 })
    const centre2 = vectorsOf(vendored('Position Handler.lsl').match(/list offsets = \[([\s\S]*?)\];/)![1]!)[0]!
    expect(centre2).toEqual({ x: 0, y: 0, z: 0.1 })
    expectNear(hud.root.params.position, centre2)
    expectNear(hud.buttons.MenuHide.params.position, layoutLine0('buttonMenuHide')[0]!)
  })

  it('the other buttons keep their place on attach and move on Hide then Menu', async () => {
    const hud = await loadHud()
    for (const [name] of otherButtons) expectNear(hud.buttons[name].params.position, hud.groundStart.positions[name]!)

    const at = (which: 0 | 1) => otherButtons.map(([name, folder]) => [name, layoutLine0(folder)[which]!] as const)
    const settledAt = (which: 0 | 1) => at(which).every(([name, offset]) => near(hud.buttons[name].params.position, offset))

    hud.touch('MenuHide')
    hud.until(() => settledAt(1), 2_000)
    for (const [name, offset] of at(1)) expectNear(hud.buttons[name].params.position, offset)

    hud.touch('MenuHide')
    hud.until(() => settledAt(0), 2_000)
    for (const [name, offset] of at(0)) expectNear(hud.buttons[name].params.position, offset)
  })

  it("original ZHAOII: rewearing while standing doesn't replay the stand", async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    hud.after(1_000)
    expect(hud.main.callsOf('llStartAnimation').map(c => c.args[0])).toContain('clap')
    hud.detach()
    hud.after(500)
    const started = hud.main.callsOf('llStartAnimation').length
    hud.wear()
    hud.until(() => hud.playing().length === 0, 2_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Rewear 1: detach and re-wear while standing): after the attach the list was empty and no stand animation of any kind played while the avatar kept standing.
    hud.after(8_000)
    expect(hud.main.callsOf('llStartAnimation').slice(started)).toEqual([])
    expect(hud.playing()).toEqual([])
  })
})
