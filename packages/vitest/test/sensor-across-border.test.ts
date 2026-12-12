import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/llSensorRepeat
// https://wiki.secondlife.com/wiki/llSensor
//
// In-world (Aditi, SLua Tideland and its western neighbour SLua Mesa, 2026-12-12, LSL and SLua,
// two runs each, fivebot standing still 4 m from the border): probes crossed the border and swept
// for the avatar, or for a named object next to it, 12 times each. Same-region controls the same
// distance away found the target on every sweep.
// - llSensorRepeat every 2 s from the other side found the avatar on sweeps 2, 5, 8 and 11 and
//   sent no_sensor on the others, at 6, 30, 60 and 90 m, in both directions across the border.
//   At 97 m it found nothing. llDetectedPos read the target in the sensor's region's coordinates
//   (x = 260 seen from Mesa, x = -4.05 seen from Tideland).
// - llSensor called every 2 s from the other side never found it.
// - The sweep that finds the neighbour's targets comes one after the sweep that asks the
//   neighbour, and a sweep asks only if it didn't just get an answer and enough time has passed
//   since the last ask. Each sweep's time was logged at rates of 1.6, 1.7, 2.4, 2.45, 2.5, 2.55,
//   2.6, 3, 4 and 5 s (two runs each, 12 to 24 sweeps). A gap of 4.8 or 4.9 s since the last ask
//   never asked again, and gaps of 5.5 s or more always did. Gaps of 5.0 to 5.22 s went either way
//   from one ask to the next within a run: at 5.0 and 5.1 s mostly not, at 5.13 and 5.2 s about
//   half the time. The grid isn't deterministic there, so rezless asks after more than 5.1 s and
//   the tests below pin only rates whose gaps fall outside that band, plus 2.5 s, which in-world
//   asked at the 5.0 s gap in 2 of 19 chances over three runs.
// - From the corner of the estate (fivebot at Tideland 4, 252) the same held for SLua Tombolo to
//   the north and for SLua Yardang, the diagonal neighbour north of Mesa: NSNNSNNSNNSN, with
//   llDetectedPos at <4, -4> from Tombolo and <260, -4> from Yardang; llSensor from Yardang never found.
// - A prim that moved 1 m a second showed across the border where it had been on the sweep before,
//   2 s earlier; a same-region control showed where it was. The answer is the neighbour's targets
//   as they were when the sensor asked.
// - A sensor that crossed from Mesa into Yardang right after an asking sweep reported the answer
//   on the next sweep as Mesa gave it (<260, 252>, in Mesa's coordinates), then went on asking
//   on the same schedule and reported <260, -4> from Yardang.
// - A sensor taken into inventory right after an asking sweep (avatar in Mesa, target prim in
//   Tideland) and rezzed again found the target on its first two sweeps after the rez, then on
//   every third: the copy reported the answer it was owed and asked again on the same sweep.
// - AGENT_BY_USERNAME with the username, AGENT_BY_USERNAME with no name and AGENT_BY_LEGACY_NAME
//   with the legacy name found the avatar across the border on sweeps 2, 5, 8 and 11, and a
//   same-region control on every sweep. AGENT_BY_USERNAME with the legacy name and
//   AGENT_BY_LEGACY_NAME with the username found it on neither side.
// - Across the border the type mask matched only PASSIVE and ACTIVE: PASSIVE | ACTIVE | SCRIPTED
//   found an unscripted prim that the same mask missed in the sensor's own region, and SCRIPTED
//   alone missed an active scripted prim that it found in the sensor's own region. AGENT | SCRIPTED
//   found the avatar across the border on sweeps 2, 5, 8, 11 and never in the avatar's own region.

const OWNER = '00000000-0000-0000-0000-00000000a001'
const AVATAR = '00000000-0000-0000-0000-00000000a002'

type Language = 'LSL' | 'SLua'
type Place = { region: string, x: number, y?: number }

/** A probe that runs `call` (llSensor or llSensorRepeat) and keeps one letter per result: S found, N none. */
function source(language: Language, call: string, single: boolean, filter = 'AGENT', name = '') {
  if (language === 'LSL') {
    return `
      string seq; string first; string last;
      default {
        state_entry() {
          ${single ? 'llSetTimerEvent(2.0);' : `llSensorRepeat("${name}", NULL_KEY, ${filter}, 96.0, PI, ${call});`}
        }
        timer() { llSensor("${name}", NULL_KEY, ${filter}, 96.0, PI); }
        sensor(integer n) {
          seq += "S"; last = (string)llDetectedPos(0) + " " + (string)llDetectedType(0);
          if (first == "") first = last;
        }
        no_sensor() { seq += "N"; }
      }`
  }
  return `
    seq = ""
    first = ""
    last = ""
    ${single ? `LLTimers:every(2.0, function() ll.Sensor("${name}", NULL_KEY, ${filter}, 96.0, PI) end)`
      : `ll.SensorRepeat("${name}", NULL_KEY, ${filter}, 96.0, PI, ${call})`}
    LLEvents:on("sensor", function(detected)
      seq ..= "S"
      last = tostring(ll.DetectedPos(1)) .. " " .. tostring(ll.DetectedType(1))
      if first == "" then first = last end
    end)
    LLEvents:on("no_sensor", function() seq ..= "N" end)`
}

async function fixture(language: Language, opts: { rate?: number, single?: boolean, sensor?: Place, avatar?: Place, filter?: string, name?: string } = {}) {
  const world = new World()
  // The SLua estate on Aditi: Tideland, with Mesa to its west and Tombolo to its north.
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  world.addRegion('SLua Tombolo', { x: 40960, y: 23552 })
  world.addRegion('SLua Yardang', { x: 40704, y: 23552 })
  const avatar = opts.avatar ?? { region: 'SLua Tideland', x: 4 }
  world.addAvatar({ region: avatar.region, key: AVATAR, name: 'fivebot Resident', username: 'fivebot', position: { x: avatar.x, y: avatar.y ?? 48, z: 23 } })
  const sensor = opts.sensor ?? { region: 'SLua Mesa', x: 254 }
  const { linkset, scripts } = await loadLinkset({ world, region: sensor.region, owner: OWNER, position: { x: sensor.x, y: sensor.y ?? 48, z: 23 },
    prims: [{ scripts: [{ name: 'probe', source: { source: source(language, String(opts.rate ?? 2), opts.single ?? false, opts.filter, opts.name) },
      ...(language === 'SLua' ? { language: 'slua' as const } : {}) }] }] })
  const script = scripts['probe']!
  script.start()
  return { world, linkset, script }
}

async function sweeps(language: Language, count: number, opts: Parameters<typeof fixture>[1] = {}) {
  const { linkset, script } = await fixture(language, opts)
  linkset.advanceTime(count * (opts.single ? 2 : opts.rate ?? 2) * 1000 + 100)
  return { seq: String(script.global('seq')).slice(0, count), first: String(script.global('first')) }
}

const LANGUAGES = ['LSL', 'SLua'] as const
const num = (language: Language, n: number) => language === 'LSL' ? n.toFixed(5) : String(n)
const pos = (language: Language, x: string | number, y = 48) => `<${num(language, Number(x))}, ${num(language, y)}, ${num(language, 23)}>`

describe.each(LANGUAGES)('%s: sensors across a region border', (language) => {
  it.each([6, 30, 60, 90])('a 2 s llSensorRepeat %i m away across the border finds the avatar on every third sweep from the second', async (distance) => {
    // In-world: Mesa probe at x = 260 - distance, avatar at Tideland x = 4 -> NSNNSNNSNNSN, both runs.
    const { seq, first } = await sweeps(language, 12, { sensor: { region: 'SLua Mesa', x: 260 - distance } })
    expect(seq).toBe('NSNNSNNSNNSN')
    expect(first).toBe(`${pos(language, 260)} 3`)
  })

  it('a 2 s llSensorRepeat finds nothing 97 m away across the border', async () => {
    // In-world: Mesa probe at x = 163 -> NNNNNNNNNNNN.
    expect((await sweeps(language, 12, { sensor: { region: 'SLua Mesa', x: 163 } })).seq).toBe('NNNNNNNNNNNN')
  })

  it('finds across the border the other way, in the sensor region\'s coordinates', async () => {
    // In-world: Tideland probe at x = 1.95, avatar at Mesa x = 251.95 -> NSNNSNNSNNSN, llDetectedPos x = -4.05.
    const { seq, first } = await sweeps(language, 12, { sensor: { region: 'SLua Tideland', x: 2 }, avatar: { region: 'SLua Mesa', x: 252 } })
    expect(seq).toBe('NSNNSNNSNNSN')
    expect(first).toBe(`${pos(language, -4)} 3`)
  })

  it('a same-region sensor the same distance away finds the avatar on every sweep', async () => {
    // In-world: Tideland control at x = 10 -> SSSSSSSSSSSS.
    expect((await sweeps(language, 12, { sensor: { region: 'SLua Tideland', x: 10 } })).seq).toBe('SSSSSSSSSSSS')
  })

  it.each([6, 90])('llSensor every 2 s never finds the avatar %i m away across the border', async (distance) => {
    // In-world: llSensor from a 2 s timer in Mesa -> NNNNNNNNNNNN, both runs.
    const { seq } = await sweeps(language, 12, { single: true, sensor: { region: 'SLua Mesa', x: 260 - distance } })
    expect(seq).toBe('NNNNNNNNNNNN')
  })

  it.each([
    [1.6, 'NSNNNSNNNSNNNSNNNSNN'],
    [2.45, 'NSNNSNNSNNSNNSNN'],
    [2.5, 'NSNNSNNSNNSNNSNNSNNSNNSN'],
    [3, 'NSNSNSNSNSNS'],
    [4, 'NSNSNSNSNSNS'],
    [5, 'NSNSNSNS'],
  ])('every %s s it finds the avatar on the sweep after each ask', async (rate, expected) => {
    // In-world, both runs unless noted: 1.6 s -> found at 3.2, 9.6, 16.1, 22.5 and 29.0 s;
    // 2.45 s -> every third sweep from 4.9 s; 2.5 s -> every third sweep from 5.0 s in one run,
    // and in the other the same but once two sweeps apart; 3 s and 4 s -> every second sweep;
    // 5 s -> found at 10, 20, 30 and 40 s.
    expect((await sweeps(language, expected.length, { rate })).seq).toBe(expected)
  })

  it('matches only PASSIVE and ACTIVE across the border', async () => {
    // In-world: PASSIVE | ACTIVE | SCRIPTED from Mesa found the unscripted "target" prim (type 4) on
    // sweeps 2, 5, 8, 11; from Tideland, 6 m away, it found nothing.
    const mask = language === 'LSL' ? 'PASSIVE | ACTIVE | SCRIPTED' : 'bit32.bor(PASSIVE, ACTIVE, SCRIPTED)'
    const across = await fixture(language, { filter: mask, name: 'target' })
    across.world.addObject({ region: 'SLua Tideland', name: 'target', position: { x: 4, y: 48, z: 23 } })
    across.linkset.advanceTime(24_100)
    expect(across.script.global('seq')).toBe('NSNNSNNSNNSN')
    expect(String(across.script.global('first'))).toBe(`${pos(language, 260)} 4`)
    const control = await fixture(language, { filter: mask, name: 'target', sensor: { region: 'SLua Tideland', x: 10 } })
    control.world.addObject({ region: 'SLua Tideland', name: 'target', position: { x: 4, y: 48, z: 23 } })
    control.linkset.advanceTime(24_100)
    expect(control.script.global('seq')).toBe('NNNNNNNNNNNN')
  })

  it('SCRIPTED alone finds no active scripted prim across the border', async () => {
    // In-world: SCRIPTED from Tideland missed an active scripted prim in Mesa on all 12 sweeps;
    // a Mesa control 6 m away found it on every sweep.
    const across = await fixture(language, { filter: 'SCRIPTED', name: 'target' })
    across.world.addObject({ region: 'SLua Tideland', name: 'target', scripted: true, active: true, position: { x: 4, y: 48, z: 23 } })
    across.linkset.advanceTime(24_100)
    expect(across.script.global('seq')).toBe('NNNNNNNNNNNN')
    const control = await fixture(language, { filter: 'SCRIPTED', name: 'target', sensor: { region: 'SLua Tideland', x: 10 } })
    control.world.addObject({ region: 'SLua Tideland', name: 'target', scripted: true, active: true, position: { x: 4, y: 48, z: 23 } })
    control.linkset.advanceTime(24_100)
    expect(control.script.global('seq')).toBe('SSSSSSSSSSSS')
  })

  it.each([
    ['SLua Tombolo', 5.5, 4],
    ['SLua Yardang', 254, 260],
  ])('finds the avatar from %s, north or diagonally across the corner, the same way', async (region, x, seenX) => {
    // In-world: avatar at Tideland <4, 252>, probe at <x, 2> in the other region -> NSNNSNNSNNSN.
    const { seq, first } = await sweeps(language, 12, { sensor: { region, x, y: 2 }, avatar: { region: 'SLua Tideland', x: 4, y: 252 } })
    expect(seq).toBe('NSNNSNNSNNSN')
    expect(first).toBe(`${pos(language, seenX, -4)} 3`)
  })

  it('llSensor never finds the avatar across the corner', async () => {
    // In-world: llSensor every 2 s from Yardang <254, 2> -> NNNNNNNNNNNN, both runs.
    const { seq } = await sweeps(language, 12, { single: true, sensor: { region: 'SLua Yardang', x: 254, y: 2 }, avatar: { region: 'SLua Tideland', x: 4, y: 252 } })
    expect(seq).toBe('NNNNNNNNNNNN')
  })

  it('reports a target across the border where it was on the sweep that asked', async () => {
    // In-world: a prim at Tideland x = 2 moving 1 m a second along y; from Mesa every find read
    // the y it had 2 s earlier, and a Tideland control read the y it had at the sweep.
    const mask = language === 'LSL' ? 'PASSIVE | ACTIVE' : 'bit32.bor(PASSIVE, ACTIVE)'
    const across = await fixture(language, { filter: mask, name: 'mover' })
    const control = await fixture(language, { filter: mask, name: 'mover', sensor: { region: 'SLua Tideland', x: 6 } })
    const movers = [across, control].map((f) => f.world.addObject({ region: 'SLua Tideland', name: 'mover', position: { x: 2, y: 30, z: 23 } }))
    for (const [i, f] of [across, control].entries()) {
      // Both sweep at 2 s with the mover at y = 30; it is at y = 32 for the sweep at 4 s.
      f.linkset.advanceTime(2_100)
      movers[i]!.position = { x: 2, y: 32, z: 23 }
      f.linkset.advanceTime(2_000)
    }
    expect(across.script.global('seq')).toBe('NS')
    expect(String(across.script.global('first'))).toBe(`${pos(language, 258, 30)} 4`)
    expect(control.script.global('seq')).toBe('SS')
    expect(String(control.script.global('last'))).toBe(`${pos(language, 2, 32)} 4`)
  })

  it('AGENT | SCRIPTED finds the avatar across the border but not in its own region', async () => {
    // In-world: from Mesa -> NSNNSNNSNNSN; a Tideland control 1.5 m away -> NNNNNNNNNNNN.
    const filter = language === 'LSL' ? 'AGENT | SCRIPTED' : 'bit32.bor(AGENT, SCRIPTED)'
    expect((await sweeps(language, 12, { filter })).seq).toBe('NSNNSNNSNNSN')
    expect((await sweeps(language, 12, { filter, sensor: { region: 'SLua Tideland', x: 6 } })).seq).toBe('NNNNNNNNNNNN')
  })

  it('reports an answer that comes after it crossed into another region in the coordinates of the one it asked from', async () => {
    // In-world: crossed from Mesa <254, 250> into Yardang after sweep 4 -> NSNNSNNSNNSN, sweep 5
    // at <260, 252>, sweeps 8 and 11 at <260, -4>.
    const f = await fixture(language, { sensor: { region: 'SLua Mesa', x: 254, y: 250 }, avatar: { region: 'SLua Tideland', x: 4, y: 252 } })
    f.linkset.advanceTime(8_100)
    f.linkset.moveToRegion('SLua Yardang', { x: 254, y: 2, z: 23 })
    f.linkset.advanceTime(2_000)
    expect(String(f.script.global('last'))).toBe(`${pos(language, 260, 252)} 3`)
    f.linkset.advanceTime(14_000)
    expect(f.script.global('seq')).toBe('NSNNSNNSNNSN')
    expect(String(f.script.global('last'))).toBe(`${pos(language, 260, -4)} 3`)
  })

  it('a copy rezzed from inventory reports the answer it was owed and asks again on the same sweep', async () => {
    // In-world: taken 1.7 s after asking sweep 4, rezzed 1.7 s later -> NSNN, then SSNNSNNS after the rez.
    const f = await fixture(language)
    f.linkset.advanceTime(9_600)
    const saved = f.linkset.copy()
    f.linkset.remove()
    const rezzed = saved.copy({ world: f.world, region: 'SLua Mesa', owner: OWNER })
    for (const script of rezzed.allScripts()) script.queueRez()
    rezzed.advanceTime(14_500)
    expect(rezzed.allScripts()[0]!.global('seq')).toBe('NSNNSSNNSNNS')
  })

  it.each([
    ['AGENT_BY_USERNAME', 'fivebot', true],
    ['AGENT_BY_USERNAME', '', true],
    ['AGENT_BY_LEGACY_NAME', 'fivebot Resident', true],
    ['AGENT_BY_USERNAME', 'fivebot Resident', false],
    ['AGENT_BY_LEGACY_NAME', 'fivebot', false],
  ])('%s with the name "%s" filters avatars across the border as it does in its own region', async (filter, name, found) => {
    // In-world: from Mesa -> NSNNSNNSNNSN when the name matched, NNNNNNNNNNNN when it didn't;
    // a Tideland control 6 m away -> SSSSSSSSSSSS or NNNNNNNNNNNN.
    expect((await sweeps(language, 12, { filter, name })).seq).toBe(found ? 'NSNNSNNSNNSN' : 'NNNNNNNNNNNN')
    expect((await sweeps(language, 12, { filter, name, sensor: { region: 'SLua Tideland', x: 10 } })).seq).toBe(found ? 'SSSSSSSSSSSS' : 'NNNNNNNNNNNN')
  })
})
