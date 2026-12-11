import { describe, expect, it } from 'vitest'
import { World } from '@rezless/vm'
import { loadLinkset, type ScriptInput } from '../src/index.js'

// A runaway allocation: past the 64 KiB LSL limit and the 128 KiB SLua limit, but bounded, so a
// script without the limit finishes and says "done".
const LSL = 'list l; default { state_entry() { integer i; for (i = 0; i < 3000; ++i) l += ["0123456789012345678901234567890123456789"]; llOwnerSay("done"); } }'
const SLUA = 'local t = {} for i = 1, 3000 do t[i] = string.rep("x", 100) .. i end ll.OwnerSay("done")'

const lsl = (memoryLimit?: boolean): ScriptInput => ({
  source: { source: LSL, filename: 'l.lsl' }, name: 'l', start: false, ...(memoryLimit !== undefined ? { memoryLimit } : {}),
})
const slua = (memoryLimit?: boolean): ScriptInput => ({
  source: { source: SLUA, filename: 's.luau', language: 'slua' }, name: 's', start: false, ...(memoryLimit !== undefined ? { memoryLimit } : {}),
})

function home(world: World) {
  world.addRegion('home', { x: 0, y: 0 })
  return world
}

/** Start `script` and report whether it ran out of memory or finished. */
function outcome(script: import('../src/index.js').Script) {
  try {
    script.start()
  } catch {
    // A crash is reported on the script; the throw only tells the caller.
  }
  if (script.crashed) return 'crashed'
  return script.chat.some((c) => c.text === 'done') ? 'done' : 'neither'
}

async function run(opts: { world?: boolean; linkset?: boolean; script?: boolean }) {
  const world = home(opts.world === undefined ? new World() : new World({ memoryLimit: opts.world }))
  const { scripts } = await loadLinkset({
    world,
    region: 'home',
    ...(opts.linkset !== undefined ? { memoryLimit: opts.linkset } : {}),
    prims: [{ name: 'box', scripts: [lsl(opts.script), slua(opts.script)] }],
  })
  return { lsl: outcome(scripts.l!), slua: outcome(scripts.s!) }
}

describe('memoryLimit set for a world or a linkset', () => {
  it('lets a runaway allocation run on when nothing turns the limit on', async () => {
    expect(await run({})).toEqual({ lsl: 'done', slua: 'done' })
  })

  it('stops it as the per-script option does', async () => {
    expect(await run({ script: true })).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it('applies a world value to every script that sets none', async () => {
    expect(await run({ world: true })).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it('applies a linkset value to every script that sets none', async () => {
    expect(await run({ linkset: true })).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it('lets the linkset value override the world value, both ways', async () => {
    expect(await run({ world: true, linkset: false })).toEqual({ lsl: 'done', slua: 'done' })
    expect(await run({ world: false, linkset: true })).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it('lets the script value override the linkset and world values, both ways', async () => {
    expect(await run({ world: true, linkset: true, script: false })).toEqual({ lsl: 'done', slua: 'done' })
    expect(await run({ world: false, linkset: false, script: true })).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it('keeps the world value in a copy put into another world', async () => {
    const strict = home(new World({ memoryLimit: true }))
    const { linkset } = await loadLinkset({ world: strict, region: 'home', prims: [{ name: 'box', scripts: [lsl(), slua()] }] })
    const loose = home(new World())
    const copy = linkset.copy({ world: loose, region: 'home' })
    const byName = Object.fromEntries(copy.prims[0]!.scripts.map((s) => [s.scriptName, s]))
    expect({ lsl: outcome(byName.l!), slua: outcome(byName.s!) }).toEqual({ lsl: 'crashed', slua: 'crashed' })
  })

  it.each([
    ['linkset', { linkset: true }],
    ['world', { world: true }],
  ] as const)('carries the %s value into scripts rezzed from its contents', async (_, opts: { world?: boolean; linkset?: boolean }) => {
    const world = home(opts.world === undefined ? new World() : new World({ memoryLimit: opts.world }))
    const rezzer = 'default { state_entry() { llRezObject("probe", llGetPos() + <0, 0, 1>, ZERO_VECTOR, ZERO_ROTATION, 0); } }'
    const { linkset, scripts } = await loadLinkset({
      world,
      region: 'home',
      ...(opts.linkset !== undefined ? { memoryLimit: opts.linkset } : {}),
      prims: [{
        name: 'rezzer',
        scripts: [{ source: { source: rezzer, filename: 'r.lsl' }, name: 'r' }],
        objects: { probe: { prims: [{ name: 'probe', scripts: [lsl(), slua()] }] } },
      }],
    })
    // Each rezzed script's crash surfaces as a throw from whatever ran it.
    for (const step of [() => scripts.r!.start(), () => linkset.advanceTime(1000), () => linkset.advanceTime(1000)]) {
      try {
        step()
      } catch {
        // Checked on the scripts below.
      }
    }
    const rezzed = world.linksets.find((l) => l !== linkset)!
    const byName = Object.fromEntries(rezzed.prims[0]!.scripts.map((s) => [s.scriptName, s]))
    // Rezzed scripts start on their own; each ran into the limit while starting.
    expect({ lsl: byName.l!.crashed, slua: byName.s!.crashed }).toEqual({ lsl: true, slua: true })
  })
})
