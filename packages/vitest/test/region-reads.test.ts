import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript, World, type Vector } from '../src/index.js'
import { REGION_FLAG_ALLOW_DIRECT_TELEPORT, REGION_FLAG_SANDBOX, SIM_STAT_AI_MS } from '@rezless/vm'

const START = 1_793_409_831

async function inRegion(world: World, region: string, body: string, position: Vector = { x: 128, y: 128, z: 20 }) {
  const { scripts } = await loadLinkset({
    world,
    region,
    position,
    prims: [{ name: 'probe', scripts: [{ source: { source: `list out; default { state_entry() { ${body} } }` }, name: 'probe' }] }],
  })
  scripts.probe!.start()
  return scripts.probe!.global('out')
}

async function alone(body: string) {
  const s = await loadScript({ source: `list out; default { state_entry() { ${body} } }` })
  s.start()
  return s.global('out')
}

// The SLua estate on Aditi is a 2x2 block: Tideland, Tombolo to its north,
// Mesa to its west and Yardang to its north-west. Mapped by teleporting the
// avatar to each neighbouring cell (2026-10-31).
function tideland(): World {
  const world = new World({ startUnixTime: START })
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 }, { agentCount: 2 })
  world.addRegion('SLua Tombolo', { x: 40960, y: 23552 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  world.addRegion('SLua Yardang', { x: 40704, y: 23552 })
  return world
}

describe('region reads', () => {
  // In-world: llGetRegionName() in SLua Tideland -> "SLua Tideland";
  // llGetRegionCorner() -> <40960.00000, 23296.00000, 0.00000>.
  it('reads the region name and corner', async () => {
    expect(await inRegion(tideland(), 'SLua Tideland', 'out = [llGetRegionName(), llGetRegionCorner()];')).toEqual([
      'SLua Tideland',
      { x: 40960, y: 23296, z: 0 },
    ])
  })

  // In-world: llGetRegionFlags() -> 1048576 (REGION_FLAG_ALLOW_DIRECT_TELEPORT),
  // llGetRegionFPS() -> 45.01709, llGetRegionAgentCount() -> 2 with one other avatar there.
  it('reads flags, FPS and agent count', async () => {
    expect(
      await inRegion(tideland(), 'SLua Tideland', 'out = [llGetRegionFlags(), llGetRegionFPS(), llGetRegionAgentCount()];'),
    ).toEqual([REGION_FLAG_ALLOW_DIRECT_TELEPORT, 45, 2])
  })

  it('reads flags, FPS and agent count set on the region', async () => {
    const world = new World()
    world.addRegion('Sandbox', { x: 256000, y: 256000 }, { flags: REGION_FLAG_SANDBOX, fps: 22.5, agentCount: 7 })
    expect(
      await inRegion(world, 'Sandbox', 'out = [llGetRegionFlags(), llGetRegionFPS(), llGetRegionAgentCount()];'),
    ).toEqual([REGION_FLAG_SANDBOX, 22.5, 7])
  })

  it('puts a linkset outside a world in a region of its own', async () => {
    expect(
      await alone('out = [llGetRegionName(), llGetRegionCorner(), llGetRegionAgentCount(), llEdgeOfWorld(<128,128,20>, <1,0,0>)];'),
    ).toEqual(['Rezless', { x: 256000, y: 256000, z: 0 }, 1, 1])
  })
})

describe('llGetRegionTimeDilation', () => {
  // https://wiki.secondlife.com/wiki/LlGetRegionTimeDilation: the value range is [0.0, 1.0],
  // 0.0 full dilation and 1.0 none.
  it('reads the time dilation set on the region, in LSL and SLua', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { timeDilation: 0.5 })
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionTimeDilation()];')).toEqual([0.5])
    const { scripts } = await loadLinkset({
      world,
      region: 'Laggy',
      prims: [{ scripts: [{ name: 's', language: 'slua', source: { source: 'out = ll.GetRegionTimeDilation()' } }] }],
    })
    scripts.s!.start()
    expect(scripts.s!.global('out')).toBe(0.5)
  })

  // In-world: llGetRegionTimeDilation() five times 0.5 s apart in SLua Tideland ->
  // 0.999715, 1.000000, 1.000000, 1.000000, 1.000000 (Aditi, 2026-12-11).
  it('reads 1.0 in a region that does not set it', async () => {
    expect(await inRegion(tideland(), 'SLua Tideland', 'out = [llGetRegionTimeDilation()];')).toEqual([1])
  })

  it('accepts 0.0 and 1.0 and rejects values outside them when the region is created', () => {
    const world = new World()
    world.addRegion('Halted', { x: 0, y: 0 }, { timeDilation: 0 })
    world.addRegion('Smooth', { x: 256, y: 0 }, { timeDilation: 1 })
    for (const timeDilation of [-0.1, 1.5, Number.NaN]) {
      expect(() => world.addRegion('Bad', { x: 512, y: 0 }, { timeDilation })).toThrow(/timeDilation/)
    }
    expect(() => world.region('Bad')).toThrow()
  })

  // https://wiki.secondlife.com/wiki/LlGetTime: script time "is unaffected by time dilation".
  // The setting changes only the reported value; timers and llGetTime keep full speed.
  it('leaves timers, sleeps and llGetTime at full speed', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { timeDilation: 0.25 })
    const { linkset, scripts } = await loadLinkset({
      world,
      region: 'Laggy',
      prims: [{ scripts: [{ name: 's', source: { source: `integer ticks; float at; float woke;
        default { state_entry() { llSetTimerEvent(1.0); }
          timer() { if (++ticks == 4) { llSleep(2.0); woke = llGetTime(); } else at = llGetTime(); } }` } }] }],
    })
    scripts.s!.start()
    linkset.advanceTime(3500)
    expect(scripts.s!.global('ticks')).toBe(3)
    expect(scripts.s!.global('at')).toBeCloseTo(3, 1)
    world.setRegionTimeDilation('Laggy', 0.1)
    linkset.advanceTime(2600)
    expect(scripts.s!.global('woke')).toBeCloseTo(6, 1)
  })

  it('reads a time dilation changed during the test, in LSL and SLua', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 })
    const { linkset, scripts } = await loadLinkset({
      world,
      region: 'Laggy',
      prims: [{
        scripts: [
          { name: 'lsl', source: { source: `float last;
            default { state_entry() { llSetTimerEvent(1.0); } timer() { last = llGetRegionTimeDilation(); } }` } },
          { name: 'slua', language: 'slua', source: { source: `last = 0
            LLTimers:every(1, function() last = ll.GetRegionTimeDilation() end)` } },
        ],
      }],
    })
    scripts.lsl!.start()
    scripts.slua!.start()
    linkset.advanceTime(1000)
    expect([scripts.lsl!.global('last'), scripts.slua!.global('last')]).toEqual([1, 1])
    world.setRegionTimeDilation('Laggy', 0.5)
    linkset.advanceTime(1000)
    expect([scripts.lsl!.global('last'), scripts.slua!.global('last')]).toEqual([0.5, 0.5])
  })

  it('rejects a changed time dilation outside 0.0 to 1.0 and keeps the old one', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { timeDilation: 0.5 })
    for (const timeDilation of [-0.1, 1.5, Number.NaN]) {
      expect(() => world.setRegionTimeDilation('Laggy', timeDilation)).toThrow(/timeDilation/)
    }
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionTimeDilation()];')).toEqual([0.5])
    expect(() => world.setRegionTimeDilation('Nowhere', 0.5)).toThrow(/no region named 'Nowhere'/)
    world.setRegionTimeDilation('Laggy', 0)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionTimeDilation()];')).toEqual([0])
    world.setRegionTimeDilation('Laggy', 1)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionTimeDilation()];')).toEqual([1])
  })
})

describe('World.setRegionFps', () => {
  async function clockIn(world: World, region: string) {
    const { linkset } = await loadLinkset({ world, region, prims: [{ name: 'clock' }] })
    return linkset
  }
  const frame = async (world: World, region: string) =>
    Number((await inRegion(world, region, 'out = [llGetEnv("frame_number")];'))[0])

  it('changes llGetRegionFPS and SIM_STAT_PHYSICS_FPS from then on, in LSL and SLua', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { timeDilation: 0.5 })
    const { linkset, scripts } = await loadLinkset({
      world,
      region: 'Laggy',
      prims: [{
        scripts: [
          { name: 'lsl', source: { source: `list last;
            default { state_entry() { llSetTimerEvent(1.0); }
              timer() { last = [llGetRegionFPS(), llGetSimStats(SIM_STAT_PHYSICS_FPS), llGetRegionTimeDilation()]; } }` } },
          { name: 'slua', language: 'slua', source: { source: `last = {}
            LLTimers:every(1, function()
              last = { ll.GetRegionFPS(), ll.GetSimStats(SIM_STAT_PHYSICS_FPS), ll.GetRegionTimeDilation() }
            end)` } },
        ],
      }],
    })
    scripts.lsl!.start()
    scripts.slua!.start()
    linkset.advanceTime(1000)
    expect(scripts.lsl!.global('last')).toEqual([45, 45, 0.5])
    world.setRegionFps('Laggy', 20)
    linkset.advanceTime(1000)
    expect(scripts.lsl!.global('last')).toEqual([20, 20, 0.5])
    expect(scripts.slua!.global('last')).toEqual([20, 20, 0.5])
  })

  it('leaves time dilation alone, and setRegionTimeDilation leaves fps alone', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { fps: 30, timeDilation: 0.75 })
    world.setRegionFps('Laggy', 12.5)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionFPS(), llGetRegionTimeDilation()];')).toEqual([12.5, 0.75])
    world.setRegionTimeDilation('Laggy', 0.25)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionFPS(), llGetRegionTimeDilation()];')).toEqual([12.5, 0.25])
  })

  it('keeps counting frames from where they were when the rate changes', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 })
    const clock = await clockIn(world, 'Laggy')
    clock.advanceTime(9999)
    const before = await frame(world, 'Laggy')
    clock.advanceTime(1)
    expect(await frame(world, 'Laggy')).toBe(450)
    world.setRegionFps('Laggy', 20)
    const after = await frame(world, 'Laggy')
    expect(after).toBe(450)
    expect(after - before).toBeLessThanOrEqual(1)
    expect(after).toBeGreaterThanOrEqual(before)
    clock.advanceTime(10_000)
    expect(await frame(world, 'Laggy')).toBe(650)
  })

  it('counts no frames while the rate is 0', async () => {
    const world = new World()
    world.addRegion('Stalled', { x: 256000, y: 256000 }, { fps: 10 })
    const clock = await clockIn(world, 'Stalled')
    clock.advanceTime(1000)
    world.setRegionFps('Stalled', 0)
    clock.advanceTime(5000)
    expect(await frame(world, 'Stalled')).toBe(10)
    world.setRegionFps('Stalled', 10)
    clock.advanceTime(1000)
    expect(await frame(world, 'Stalled')).toBe(20)
  })

  it('rejects an unknown region and a rate that is negative or not finite, and keeps the old one', async () => {
    const world = new World()
    world.addRegion('Laggy', { x: 256000, y: 256000 }, { fps: 30 })
    for (const fps of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => world.setRegionFps('Laggy', fps)).toThrow(/fps/)
    }
    expect(() => world.setRegionFps('Nowhere', 20)).toThrow(/no region named 'Nowhere'/)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionFPS()];')).toEqual([30])
    world.setRegionFps('Laggy', 0)
    expect(await inRegion(world, 'Laggy', 'out = [llGetRegionFPS()];')).toEqual([0])
  })

  it('rejects a region added with a rate that is negative or not finite, and does not add it', async () => {
    const world = new World()
    for (const fps of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => world.addRegion('Broken', { x: 256000, y: 256000 }, { fps }))
        .toThrow(`World: region 'Broken' fps must be a finite number from 0, got ${fps}`)
      expect(() => world.setRegionFps('Broken', 20)).toThrow(/no region named 'Broken'/)
    }
    world.addRegion('Stalled', { x: 256000, y: 256000 }, { fps: 0 })
    expect(await inRegion(world, 'Stalled', 'out = [llGetRegionFPS()];')).toEqual([0])
    world.addRegion('Plain', { x: 256256, y: 256000 })
    expect(await inRegion(world, 'Plain', 'out = [llGetRegionFPS()];')).toEqual([45])
  })
})

describe('llGetSimStats', () => {
  // In-world: SIM_STAT_PHYSICS_FPS -> 44.99768, SIM_STAT_AGENT_COUNT -> 2.0 (same as
  // llGetRegionAgentCount), SIM_STAT_SCRIPT_RUN_PCT -> 100.0, and -1 and 27..40 -> 0.0.
  it('reports FPS, agents and script run percentage, and 0 for unknown stats', async () => {
    expect(
      await inRegion(
        tideland(),
        'SLua Tideland',
        'out = [llGetSimStats(SIM_STAT_PHYSICS_FPS), llGetSimStats(SIM_STAT_AGENT_COUNT), llGetSimStats(SIM_STAT_SCRIPT_RUN_PCT), llGetSimStats(-1), llGetSimStats(27), llGetSimStats(40)];',
      ),
    ).toEqual([45, 2, 100, 0, 0, 0])
  })

  it('counts running scripts in the region', async () => {
    const world = tideland()
    await inRegion(world, 'SLua Tideland', '')
    await inRegion(world, 'SLua Tombolo', '')
    expect(await inRegion(world, 'SLua Tideland', 'out = [llGetSimStats(SIM_STAT_ACTIVE_SCRIPT_COUNT)];')).toEqual([2])
  })

  it('reads stats set on the region', async () => {
    const world = new World()
    world.addRegion('Busy', { x: 0, y: 0 }, { simStats: { [SIM_STAT_AI_MS]: 1.5 } })
    expect(await inRegion(world, 'Busy', 'out = [llGetSimStats(SIM_STAT_AI_MS)];')).toEqual([1.5])
  })
})

describe('llGetEnv', () => {
  // In-world, SLua Tideland: chat ranges "10"/"20"/"100", region_idle "0", grid "aditi";
  // unknown names, "" and names that differ in case or spacing -> "".
  it('reads region values by exact name', async () => {
    expect(
      await inRegion(
        tideland(),
        'SLua Tideland',
        'out = [llGetEnv("whisper_range"), llGetEnv("chat_range"), llGetEnv("shout_range"), llGetEnv("region_idle"), llGetEnv("grid"), llGetEnv("bogus"), llGetEnv(""), llGetEnv("CHAT_RANGE"), llGetEnv(" chat_range")];',
      ),
    ).toEqual(['10', '20', '100', '0', 'aditi', '', '', '', ''])
  })

  // In-world: frame_number went 382232551 -> 382232598 across llSleep(1.0), about 45 a second.
  it('counts frames at the region FPS and starts the region at the world start time', async () => {
    const world = tideland()
    const { scripts } = await loadLinkset({
      world,
      region: 'SLua Tideland',
      prims: [
        {
          name: 'probe',
          scripts: [
            {
              name: 'probe',
              source: {
                source: `list out; default { state_entry() { out = [llGetEnv("frame_number")]; llSleep(2.0); out += [llGetEnv("frame_number"), llGetEnv("region_start_time")]; } }`,
              },
            },
          ],
        },
      ],
    })
    scripts.probe!.start()
    expect(scripts.probe!.global('out')).toEqual(['0', '90', String(START)])
  })

  it('reads values set on the region', async () => {
    const world = new World()
    world.addRegion('Estate', { x: 0, y: 0 }, { env: { estate_name: 'Mine', bogus: 'x' } })
    expect(await inRegion(world, 'Estate', 'out = [llGetEnv("estate_name"), llGetEnv("bogus"), llGetEnv("chat_range")];')).toEqual([
      'Mine',
      'x',
      '20',
    ])
  })
})

describe('llEdgeOfWorld', () => {
  const edge = (p: string, dirs: string[]) =>
    inRegion(tideland(), 'SLua Tideland', `out = [${dirs.map((d) => `llEdgeOfWorld(${p}, ${d})`).join(', ')}];`)
  const COMPASS = ['<1,0,0>', '<-1,0,0>', '<0,1,0>', '<0,-1,0>', '<1,1,0>', '<-1,1,0>', '<1,-1,0>', '<-1,-1,0>']

  // In-world, SLua Tideland, each row [E, W, N, S, NE, NW, SE, SW]: TRUE when the
  // ray leaves the region through an edge with no region beyond it.
  it.each([
    ['<128,128,0>', [1, 0, 0, 1, 0, 0, 1, 1]],
    ['<117.718,48.336,0>', [1, 0, 0, 1, 1, 0, 1, 1]],
    ['<10,128,0>', [1, 0, 0, 1, 0, 0, 1, 0]],
    ['<246,128,0>', [1, 0, 0, 1, 1, 0, 1, 1]],
    ['<128,10,0>', [1, 0, 0, 1, 1, 0, 1, 1]],
    ['<128,246,0>', [1, 0, 0, 1, 0, 0, 1, 0]],
  ])('from %s inside the region', async (p, want) => {
    expect(await edge(p, COMPASS)).toEqual(want)
  })

  // In-world, from <128,128,20>: rays aimed exactly at the NE and NW corners -> FALSE
  // (Tombolo, north, exists; the NE cell does not), SE and SW corners -> TRUE.
  it('checks the north or south neighbour for a ray through a corner', async () => {
    expect(await edge('<128,128,20>', ['<128,128,0>', '<-128,128,0>', '<128,-128,0>', '<-128,-128,0>'])).toEqual([0, 0, 1, 1])
  })

  // In-world: z is ignored (<0,1,5>, <0,1,-5>, <-1,0,100> -> FALSE like N and W),
  // <0,0,1> and ZERO_VECTOR -> TRUE, and pos.z of 5000 or -50 changes nothing.
  it('ignores z and is TRUE for a ray with no horizontal direction', async () => {
    expect(
      await edge('<128,128,20>', ['<0,1,5>', '<0,1,-5>', '<-1,0,100>', '<0,0.0001,0>', '<0,0,1>', 'ZERO_VECTOR']),
    ).toEqual([0, 0, 0, 0, 1, 1])
    expect(await edge('<128,128,5000>', ['<0,1,0>', '<0,-1,0>'])).toEqual([0, 1])
  })

  // In-world: from a point on an edge, a ray along the outward normal reads that edge:
  // <0,128> W -> FALSE, <256,128> E -> TRUE, <128,256> N -> FALSE.
  it('reads the edge a point sits on', async () => {
    expect(await edge('<0,128,20>', ['<-1,0,0>'])).toEqual([0])
    expect(await edge('<256,128,20>', ['<1,0,0>'])).toEqual([1])
    expect(await edge('<128,256,20>', ['<0,1,0>'])).toEqual([0])
  })

  // In-world: from outside the region, a ray that never crosses it -> FALSE,
  // e.g. from <300,128> E, N and S, from <-50,128> W, and from <300,300> and <-50,-50> every way.
  it('is FALSE from outside for a ray that misses the region', async () => {
    expect(await edge('<300,128,0>', ['<1,0,0>', '<0,1,0>', '<0,-1,0>', '<1,1,0>', '<1,-1,0>'])).toEqual([0, 0, 0, 0, 0])
    expect(await edge('<-50,128,0>', ['<-1,0,0>', '<0,1,0>', '<0,-1,0>', '<-1,1,0>', '<-1,-1,0>'])).toEqual([0, 0, 0, 0, 0])
    expect(await edge('<300,300,0>', ['<1,0,0>', '<0,1,0>', '<1,1,0>', '<-1,1,0>', '<1,-1,0>'])).toEqual([0, 0, 0, 0, 0])
    expect(await edge('<-50,-50,0>', COMPASS)).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  })

  // In-world: from outside, a ray that crosses the region reads the edge it leaves by:
  // <-50,128> E and SE -> TRUE, NE -> FALSE; <300,128> SW -> TRUE, NW -> FALSE; <128,-50> N -> FALSE, NE -> TRUE.
  it('reads the exit edge from outside for a ray that crosses the region', async () => {
    expect(await edge('<-50,128,0>', ['<1,0,0>', '<1,-1,0>', '<1,1,0>'])).toEqual([1, 1, 0])
    expect(await edge('<300,128,0>', ['<-1,-1,0>', '<-1,1,0>'])).toEqual([1, 0])
    expect(await edge('<128,-50,0>', ['<0,1,0>', '<1,1,0>'])).toEqual([0, 1])
  })
})
