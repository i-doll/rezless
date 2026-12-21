import { describe, expect, it } from 'vitest'
import { loadHud } from './hud.js'
import type { Hud } from './hud.js'

const AGENT_TYPING = 0x0200
const STAND_MS = 40_000
const TICK = 100
const SWITCH_WINDOW = 3 * TICK

async function standingHud() {
  const hud = await loadHud()
  hud.loadCard('Default')
  hud.after(1_000)
  const reads: Array<{ now: number, seconds: number }> = []
  hud.main.mock('llGetTime', (ctx) => {
    const seconds = ctx.callOriginal() as number
    reads.push({ now: hud.linkset.clock.now, seconds })
    return seconds
  })
  const resetAt = () => {
    hud.after(2 * TICK)
    const last = reads.at(-1)!
    return Math.round(last.now - last.seconds * 1000)
  }
  return { hud, resetAt }
}

const starts = (hud: Hud) => hud.main.callsOf('llStartAnimation').map(c => c.args[0])
const stops = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args[0])
const advanceTo = (hud: Hud, at: number) => hud.after(at - hud.linkset.clock.now)

const switchesAtDeadline = (hud: Hud, resetAt: number, from: string, to: string) => {
  const before = starts(hud).length
  const stopsBefore = stops(hud).length
  advanceTo(hud, resetAt + STAND_MS - TICK)
  expect(starts(hud).slice(before)).toEqual([])
  expect(stops(hud).slice(stopsBefore)).not.toContain(from)
  hud.until(() => starts(hud).slice(before).includes(to), SWITCH_WINDOW + TICK)
  expect(hud.linkset.clock.now).toBeGreaterThan(resetAt + STAND_MS)
  expect(stops(hud).slice(stopsBefore)).toContain(from)
}

describe('ZHAOII stand cycling', () => {
  it('the stand changes after 40 s and cycles through all five', async () => {
    const { hud, resetAt } = await standingHud()
    hud.main.mock('llFrand', () => 0)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Stand): the stands came round as courtbow, drink, hello, peace, clap; the auto switch at 40 s is in the setup log.
    expect(starts(hud)).toContain('clap')
    let reset = resetAt()
    for (const [from, to] of [['clap', 'courtbow'], ['courtbow', 'drink'], ['drink', 'hello'], ['hello', 'peace'], ['peace', 'clap']]) {
      switchesAtDeadline(hud, reset, from!, to!)
      reset = resetAt()
    }
    expect(starts(hud)).not.toContain('point_me')
  })

  it('NextStand switches at once and restarts the 40 s', async () => {
    const { hud } = await standingHud()
    hud.after(30_000)
    const before = starts(hud).length
    const stopsBefore = stops(hud).length
    hud.touch('NextStand')
    // In-world: ZHAOII run on Aditi 2026-12-21 (Stand): each NextStand press started the next stand override at once.
    hud.until(() => starts(hud).slice(before).includes('courtbow'), 2_000)
    expect(stops(hud).slice(stopsBefore)).toContain('clap')
    const start = hud.linkset.clock.now
    const stopsAtCourtbow = stops(hud).length
    hud.after(STAND_MS - 2_000)
    expect(stops(hud).slice(stopsAtCourtbow)).not.toContain('courtbow')
    hud.until(() => starts(hud).slice(before).includes('drink'), 2_000 + SWITCH_WINDOW)
    expect(hud.linkset.clock.now).toBeGreaterThan(start + STAND_MS - 2 * TICK)
  })

  it('a switch due while walking moves the stand on without playing it', async () => {
    const { hud, resetAt } = await standingHud()
    const reset = resetAt()
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => starts(hud).includes('dance1'), 2_000)
    const before = starts(hud).length
    advanceTo(hud, reset + 2 * STAND_MS + 5_000)
    // In-world: ZHAOII run on Aditi 2026-12-21 (Stand 45 s, then walk across a stand-switch deadline and stop): the switch due during the walk played nothing, and the next stand (drink) played on the stop.
    expect(starts(hud).slice(before)).toEqual([])
    expect(hud.world.locomotion(hud.avatar)).toBe('Walking')
    hud.world.releaseKeys(hud.avatar)
    hud.until(() => starts(hud).slice(before).includes('drink'), 5_000)
    expect(starts(hud).slice(before)).toEqual(['drink'])
    const second = resetAt()
    expect(second).toBeGreaterThan(reset + 2 * STAND_MS - TICK)
    expect(second).toBeLessThanOrEqual(reset + 2 * STAND_MS + 2 * TICK)
    switchesAtDeadline(hud, second, 'drink', 'hello')
  })

  it('typing holds off the timed switch', async () => {
    const { hud, resetAt } = await standingHud()
    const reset = resetAt()
    advanceTo(hud, reset + 39_000)
    hud.avatar.info |= AGENT_TYPING
    const startsBefore = starts(hud).length
    const stopsBefore = stops(hud).length
    advanceTo(hud, reset + 60_000)
    expect(starts(hud).slice(startsBefore)).toEqual([])
    expect(stops(hud).slice(stopsBefore)).not.toContain('clap')
    hud.avatar.info &= ~AGENT_TYPING
    hud.until(() => starts(hud).slice(startsBefore).includes('courtbow'), SWITCH_WINDOW)
    expect(starts(hud).slice(startsBefore)).toEqual(['courtbow'])
  })
})
