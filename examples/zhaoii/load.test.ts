import { describe, expect, it } from 'vitest'
import { FILLED, animKey, filledCard, loadHud } from './hud.js'
import type { Hud } from './hud.js'

const started = (hud: Hud) => hud.main.callsOf('llStartAnimation').map(c => c.args[0])
const stopped = (hud: Hud) => hud.main.callsOf('llStopAnimation').map(c => c.args[0])
const lineReads = (hud: Hud) => hud.main.callsOf('llGetNotecardLine').length

const walkThenStop = (hud: Hud) => {
  hud.world.holdKeys(hud.avatar, ['forward'])
  hud.after(3_000)
  hud.world.releaseKeys(hud.avatar)
}

describe('loading a ZHAOII notecard', () => {
  it('the first start opens the Load dialog listing every notecard', async () => {
    const hud = await loadHud({ cards: { Default: filledCard(), Empty: filledCard({}), Other: filledCard({}) } })
    // In-world: ZHAOII run on Aditi 2026-12-21 (Setup: wear and load Default): the first start opened the Load dialog with the root's notecards.
    expect(hud.groundStart.dialog).toMatchObject({
      message: 'Select the notecard to load:',
      buttons: ['Default', 'Empty', 'Other'],
    })
  })

  it('loading a card reads it and caches it', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    // In-world: ZHAOII run on Aditi 2026-12-21 (Setup: wear and load Default): Loading, then Finished reading (147% free), then Cached (365% of cache available).
    const said = hud.ownerSaid()
    const start = said.indexOf("Loading notecard 'Default'...")
    expect(start).toBeGreaterThanOrEqual(0)
    expect(said.slice(start)).toEqual([
      "Loading notecard 'Default'...",
      expect.stringMatching(/^Finished reading notecard Default\. \(\d+% free\)$/),
      expect.stringMatching(/^Cached notecard for future use\. \(\d+% of cache available\)$/),
    ])
  })

  it('loading the same card again comes from the cache', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    const reads = lineReads(hud)
    const m = hud.mark()
    hud.loadCard('Default')
    expect(hud.saidSince(m)).toContainEqual(expect.stringMatching(/^Finished loading cached notecard Default\./))
    expect(lineReads(hud)).toBe(reads)
  })

  it('a changed card is read afresh after CHANGED_INVENTORY', async () => {
    const hud = await loadHud()
    hud.loadCard('Default')
    hud.loadCard('Default')
    const reads = lineReads(hud)
    hud.root.replaceInventory('Default', { notecardLines: filledCard({ ...FILLED, stand1: 'yes_head' }) })
    hud.after(1_000)
    const m = hud.mark()
    hud.loadCard('Default')
    expect(lineReads(hud)).toBeGreaterThan(reads)
    const said = hud.saidSince(m)
    expect(said).toContainEqual(expect.stringMatching(/^Finished reading notecard Default\./))
    expect(said.some(l => l.startsWith('Finished loading cached'))).toBe(false)
    walkThenStop(hud)
    hud.until(() => hud.playing().includes(animKey('yes_head')), 3_000)
  })

  it('original ZHAOII: a card removed after the dialog opened says it does not exist', async () => {
    const hud = await loadHud()
    const dialogs = hud.onOff.dialogs.length
    hud.touch('Load')
    hud.until(() => hud.onOff.dialogs.length > dialogs, 5_000)
    hud.root.removeInventory('Default')
    const m = hud.mark()
    hud.answer('Default')
    hud.until(() => hud.saidSince(m).length > 0, 5_000)
    expect(hud.saidSince(m)).toContain("Notecard 'Default' does not exist, or does not have full permissions.")
  })

  it('a short card from before the extra slots loads at its end and is cached', async () => {
    const hud = await loadHud({ cards: { Default: filledCard(), Short: filledCard().slice(0, 48) } })
    hud.loadCard('Short')
    const said = hud.ownerSaid()
    expect(said.slice(said.indexOf("Loading notecard 'Short'..."))).toEqual([
      "Loading notecard 'Short'...",
      expect.stringMatching(/^Finished reading notecard Short\. \(\d+% free\)$/),
      expect.stringMatching(/^Cached notecard for future use\. \(\d+% of cache available\)$/),
    ])
    const reads = lineReads(hud)
    const m = hud.mark()
    hud.loadCard('Short')
    expect(hud.saidSince(m)).toContainEqual(expect.stringMatching(/^Finished loading cached notecard Short\./))
    expect(lineReads(hud)).toBe(reads)
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => hud.playing().includes(animKey('dance1')), 3_000)
  })

  it('pressing Load while a card loads refuses', async () => {
    const hud = await loadHud()
    hud.startLoad('Default')
    hud.until(() => hud.ownerSaid().includes("Loading notecard 'Default'..."), 5_000)
    const dialogs = hud.onOff.dialogs.length
    const m = hud.mark()
    hud.touch('Load')
    hud.until(() => hud.saidSince(m).length > 0, 1_000)
    expect(hud.saidSince(m)).toEqual(['Cannot load new notecard, still reading notecard.'])
    expect(hud.onOff.dialogs).toHaveLength(dialogs)
  })

  it('more than 12 cards refuses the dialog', async () => {
    const cards = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`Card ${i + 1}`, filledCard({})]))
    const hud = await loadHud({ cards })
    const dialogs = hud.onOff.dialogs.length
    const m = hud.mark()
    hud.touch('Load')
    hud.until(() => hud.saidSince(m).length > 0, 1_000)
    expect(hud.saidSince(m)).toEqual(['You cannot have more than 12 animation notecards.'])
    expect(hud.onOff.dialogs).toHaveLength(dialogs)
  })

  it('a card name over 24 bytes breaks the Load dialog', async () => {
    const hud = await loadHud({ cards: { Default: filledCard(), 'A card name over 24 bytes': filledCard({}) } })
    // https://wiki.secondlife.com/wiki/LlDialog: each button label is at most 24 bytes.
    // packages/vitest/test/dialogs.test.ts:116 pins the DEBUG_CHANNEL error text rezless says for a 25-byte label.
    expect(hud.groundStart.dialog).toBeUndefined()
    expect(hud.groundStart.chat).toContain('llDialog: button labels must be 24 or fewer characters long')
    const dialogs = hud.onOff.dialogs.length
    hud.touch('Load')
    hud.after(1_000)
    expect(hud.onOff.dialogs).toHaveLength(dialogs)
    expect(hud.onOff.chat.some(c => c.text === 'llDialog: button labels must be 24 or fewer characters long')).toBe(true)
  })

  it('loading Empty leaves every movement on its default', async () => {
    const hud = await loadHud()
    hud.loadCard('Empty')
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.after(3_000)
    expect(hud.main.callsOf('llStartAnimation')).toEqual([])
    const playing = hud.playing()
    expect(playing).toContain(animKey('walk'))
    for (const name of new Set(Object.values(FILLED).flatMap(v => v!.split(/[|,]/)))) {
      expect(playing).not.toContain(animKey(name))
    }
  })

  it('a second card loaded while walking switches the playing walk', async () => {
    const hud = await loadHud({
      cards: { Default: filledCard(), Empty: filledCard({}), Other: filledCard({ ...FILLED, walk1: 'yes_head' }) },
    })
    hud.loadCard('Default')
    hud.world.holdKeys(hud.avatar, ['forward'])
    hud.until(() => hud.playing().includes(animKey('dance1')), 3_000)
    const starts = hud.main.callsOf('llStartAnimation').length
    const stops = stopped(hud).length
    hud.loadCard('Other')
    expect(hud.main.callsOf('llStartAnimation').slice(starts).map(c => c.args[0])).toContain('yes_head')
    expect(stopped(hud).slice(stops)).toContain('dance1')
  })

  describe('a comma in a slot', () => {
    const comma = { Default: filledCard(), Empty: filledCard({}), Comma: filledCard({ ...FILLED, hover: 'salute,wink_hollywood' }) }

    it('a comma list in a slot plays every animation in it', async () => {
      const hud = await loadHud({ cards: comma })
      hud.loadCard('Comma')
      hud.world.setFlying(hud.avatar, true)
      hud.until(() => [animKey('salute'), animKey('wink_hollywood')].every(k => hud.playing().includes(k)), 5_000)
    })

    it('original ZHAOII: a comma in a slot shifts later slots on a cached reload', async () => {
      const hud = await loadHud({ cards: comma })
      hud.loadCard('Comma')
      hud.loadCard('Comma')
      walkThenStop(hud)
      const before = started(hud).length
      hud.until(() => started(hud).length > before, 3_000)
      expect(started(hud).slice(before)).toEqual(['yoga_float'])
    })
  })
})
