import { afterEach, describe, expect, it } from 'vitest'
import type { Script } from '@rezless/vm'
import { loadLinkset, World } from '../src/index.js'
import { scriptFeatures, type CopyHow, type ScriptFeature } from '../../vm/src/script-features.js'
import { TOUCH_REPEAT_MS } from '../../vm/src/touch.js'

// Per-script state kept outside the script goes through one list of features, and each
// lifecycle step of a script runs every feature on it. A fake feature records what reaches it.

const OWNER = '00000000-0000-0000-0000-00000000a990'

const SOURCE = `
  default {
    touch_start(integer n) { state other; }
  }
  state other {
    state_entry() {}
  }
`

type Call = { step: string; script: Script; to?: Script; how?: CopyHow; ms?: number }

function fake(calls: Call[]): ScriptFeature {
  const at = (step: string) => (script: Script) => { calls.push({ step, script }) }
  return {
    copy: (script, to, how) => { calls.push({ step: 'copy', script, to, how }) },
    copied: (script, to) => { calls.push({ step: 'copied', script, to }) },
    begin: at('begin'),
    resume: at('resume'),
    reset: at('reset'),
    stateChange: at('stateChange'),
    detach: at('detach'),
    wear: at('wear'),
    worn: at('worn'),
    cross: (script, ms) => { calls.push({ step: 'cross', script, ms }) },
    remove: at('remove'),
  }
}

const added: ScriptFeature[] = []

function register(feature: ScriptFeature): void {
  scriptFeatures.push(feature)
  added.push(feature)
}

afterEach(() => {
  for (const feature of added.splice(0)) scriptFeatures.splice(scriptFeatures.indexOf(feature), 1)
})

async function fixture({ start = true, source = SOURCE } = {}) {
  const world = new World()
  world.addRegion('West', { x: 0, y: 0 })
  world.addRegion('East', { x: 256, y: 0 })
  world.addAvatar({ region: 'West', key: OWNER, username: 'owner.resident', position: { x: 100, y: 100, z: 23 } })
  const calls: Call[] = []
  register(fake(calls))
  const { linkset, scripts } = await loadLinkset({ world, region: 'West', owner: OWNER, position: { x: 100, y: 100, z: 25 },
    prims: [{ scripts: [{ name: 'main', source: { source } }] }] })
  const script = scripts['main']!
  if (start) script.start()
  linkset.advanceTime(100)
  /** The steps that reached `of` since the last read. */
  const steps = (of: Script = script) => calls.splice(0).filter((c) => c.script === of).map((c) => c.step)
  return { world, linkset, script, calls, steps }
}

describe('script feature lifecycle', () => {
  it('starts each feature from the top when the script first starts', async () => {
    const { steps } = await fixture()
    expect(steps()).toEqual(['begin'])
  })

  it('starts each feature from the top when a script loaded stopped is started', async () => {
    const { linkset, script, steps } = await fixture({ start: false })
    script.running = false
    steps()
    script.start()
    script.running = true
    linkset.advanceTime(100)
    expect(steps()).toContain('begin')
  })

  it('starts each feature from the top when a script that never started is worn again from inventory', async () => {
    const { linkset, steps } = await fixture({ start: false })
    linkset.attachToAvatar(OWNER, 5)
    linkset.detachFromAvatar()
    steps()
    linkset.attachToAvatar(OWNER, 5)
    expect(steps()).toEqual(['begin', 'wear', 'worn'])
  })

  it('reaches a feature at a reset, and again as the script starts from the top', async () => {
    const { linkset, script, steps } = await fixture()
    steps()
    script.reset()
    linkset.advanceTime(100)
    expect(steps()).toEqual(['reset', 'begin'])
  })

  it('reaches a feature at a state change', async () => {
    const { linkset, steps } = await fixture()
    steps()
    linkset.touch(0)
    linkset.advanceTime(100)
    expect(steps()).toEqual(['stateChange'])
  })

  it('copies a feature on a take, and after the copy returns', async () => {
    const { linkset, script, calls } = await fixture()
    calls.length = 0
    const saved = linkset.copy()
    const copy = saved.allScripts()[0]!
    expect(calls.map(({ step, script: from, to, how }) => ({ step, from, to, how })))
      .toEqual([
        { step: 'copy', from: script, to: copy, how: { taken: true, spun: false } },
        { step: 'copied', from: script, to: copy, how: undefined },
      ])
  })

  it('copies a feature on a rez of a saved object, which is not a take', async () => {
    const { world, linkset, calls } = await fixture()
    const saved = linkset.copy()
    const original = saved.allScripts()[0]!
    calls.length = 0
    const rezzed = saved.copy({ world, region: 'West' })
    const copy = rezzed.allScripts()[0]!
    expect(calls.filter((c) => c.script === original).map(({ step, to, how }) => ({ step, to, how })))
      .toEqual([
        { step: 'copy', to: copy, how: { taken: false, spun: false } },
        { step: 'copied', to: copy, how: undefined },
      ])
  })

  it('leaves every feature out of a fresh copy', async () => {
    const { linkset, calls } = await fixture()
    calls.length = 0
    const duplicate = linkset.duplicate()
    expect(calls.filter((c) => c.step === 'copy' || c.step === 'copied')).toEqual([])
    expect(duplicate.allScripts()).toHaveLength(1)
  })

  it('reaches a feature at wear, detach and wear from inventory', async () => {
    const { linkset, steps } = await fixture()
    steps()
    linkset.attachToAvatar(OWNER, 5)
    expect(steps()).toEqual(['wear', 'worn'])
    linkset.detachFromAvatar()
    expect(steps()).toEqual(['detach'])
    linkset.attachToAvatar(OWNER, 5)
    expect(steps()).toEqual(['wear', 'worn'])
  })

  it('reaches a feature when a stopped script starts again, and not when it stops', async () => {
    const { script, steps } = await fixture()
    steps()
    script.running = false
    expect(steps()).toEqual([])
    script.running = true
    expect(steps()).toEqual(['resume'])
    script.running = true
    expect(steps()).toEqual([])
  })

  it('reaches a feature when a stopped script starts again in inventory', async () => {
    const { linkset, script, steps } = await fixture()
    linkset.attachToAvatar(OWNER, 5)
    linkset.detachFromAvatar()
    script.running = false
    steps()
    script.running = true
    expect(steps()).toEqual(['resume'])
  })

  it('reaches a feature once the events waiting when the script stopped are queued again', async () => {
    const source = `
      default {
        link_message(integer s, integer n, string m, key k) {}
      }
    `
    const { linkset, script } = await fixture({ source })
    const seen: boolean[] = []
    register({ ...fake([]), resume: (s) => { seen.push(linkset.clock.hasPending(s, 'link_message')) } })
    linkset.deliverLinkMessage(0, -4, 0, '', '00000000-0000-0000-0000-000000000000')
    expect(linkset.clock.hasPending(script, 'link_message')).toBe(true)
    script.running = false
    linkset.advanceTime(100)
    expect(linkset.clock.hasPending(script, 'link_message')).toBe(false)
    script.running = true
    expect(seen).toEqual([true])
  })

  it('schedules a scan missed while stopped before held clicks resume at a restart', async () => {
    // A's held click repeat stays armed while A is stopped, and the clock moves past it without
    // running it. A's restart moves it to when B's click is due, the instant of A's missed scan, so
    // the scan must be scheduled first to see B by name.
    const world = new World()
    world.addRegion('West', { x: 0, y: 0 })
    world.addAvatar({ region: 'West', key: OWNER, username: 'owner.resident', position: { x: 50, y: 128, z: 21 } })
    const load = (x: number, name: string, source: string) => loadLinkset({ world, region: 'West', owner: OWNER, position: { x, y: 128, z: 21 },
      prims: [{ name, scripts: [{ name: 'main', source: { source } }] }] })
    const a = await load(51, 'A', `list got; default {
      state_entry() { llSensorRepeat("B", "", SCRIPTED | PASSIVE | ACTIVE, 20.0, PI, 1.0); }
      touch(integer n) {}
      sensor(integer n) { got += "found"; }
      no_sensor() { got += "none"; }
    }`)
    const b = await load(52, 'B', `default { touch(integer n) { llSetObjectName("C"); } }`)
    const scanner = a.scripts['main']!
    scanner.start()
    b.scripts['main']!.start()
    const at = (ms: number) => world.advanceTime(ms - world.clock.now)
    at(990)
    a.linkset.press(0)
    at(995)
    b.linkset.press(0)
    at(996)
    scanner.running = false
    at(1000)
    world.clock.advance(995 + TOUCH_REPEAT_MS / 2 - world.clock.now)
    scanner.running = true
    world.advanceTime(300)
    expect(scanner.global('got')).toEqual(['found'])
    expect(b.linkset.prims[0]!.name).toBe('C')
  })

  it('reaches a feature at a region crossing with the pause it gets', async () => {
    const { linkset, script, calls } = await fixture()
    calls.length = 0
    linkset.moveToRegion('East', { x: 10, y: 100, z: 25 })
    expect(calls.filter((c) => c.script === script).map(({ step, ms }) => ({ step, ms }))).toEqual([{ step: 'cross', ms: 75 }])
  })

  it('reaches a feature when the object goes', async () => {
    const { linkset, steps } = await fixture()
    steps()
    linkset.remove()
    expect(steps()).toEqual(['remove'])
  })

  it('runs the features of a step in list order', async () => {
    const { script, calls } = await fixture()
    const order: string[] = []
    register({ ...fake([]), remove: () => { order.push('first') } })
    register({ ...fake([]), remove: () => { order.push('second') } })
    calls.length = 0
    script.linkset.remove()
    expect(order).toEqual(['first', 'second'])
    expect(calls.map((c) => c.step)).toEqual(['remove'])
  })
})
