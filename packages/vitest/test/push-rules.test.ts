import { describe, expect, it } from 'vitest'
import { loadLinkset, World } from '../src/index.js'
import type { Linkset, Vector, WorldAvatar } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlPushObject
// https://wiki.secondlife.com/wiki/LlSetKeyframedMotion
// Rules every push follows, however the clock is stepped, and pushes on avatars whose floor moves
// or goes. The in-world measurements behind each case are cited in push-avatar.test.ts, and the
// moving floors' in sinking-floor.test.ts and rising-floor.test.ts.

const OWNER = '00000000-0000-4000-8000-00000000000a'
const TOP = 30.25
const STAND = 0.975
const v = (x: number, y: number, z: number) => ({ x, y, z })

interface Scene { world: World, avatar: WorldAvatar, floor: Linkset | null }

/** An avatar standing on a 60 m box whose top is TOP, or on terrain sloping up along x. */
async function scene(slope = 0, source?: string): Promise<Scene> {
  const world = new World()
  world.addRegion('home', { x: 0, y: 0 }, { ground: slope ? (x: number) => 22 + (x - 100) * slope : 22, water: 20 })
  let floor: Linkset | null = null
  if (!slope) {
    const loaded = await loadLinkset({
      world, region: 'home', owner: OWNER, position: v(100, 100, TOP - 0.25),
      prims: [{ scripts: source ? [{ name: 'lift', source: { source } }] : [] }],
    })
    loaded.linkset.prims[0]!.params.size = v(60, 60, 0.5)
    loaded.scripts.lift?.start()
    floor = loaded.linkset
  }
  const avatar = world.addAvatar({ region: 'home', key: OWNER, username: 'pushed', position: v(100, 100, slope ? 22 + STAND : TOP + STAND) })
  world.advanceTime(500)
  return { world, avatar, floor }
}

/** What the avatar does when the push comes. */
const doing: Record<string, (s: Scene) => void> = {
  standing: () => {},
  walking: s => s.world.holdKeys(s.avatar, ['forward']),
  stopping: s => { s.world.holdKeys(s.avatar, ['forward']); s.world.advanceTime(1000); s.world.releaseKeys(s.avatar) },
  turning: s => s.world.holdKeys(s.avatar, ['turnLeft']),
  crouching: s => s.world.holdKeys(s.avatar, ['down']),
  jumping: s => { void s.world.jumpAvatar(s.avatar).catch(() => {}); s.world.advanceTime(700) },
  flying: s => { s.world.setFlying(s.avatar, true); s.world.advanceTime(4000) },
  'taking off': s => { s.world.setFlying(s.avatar, true) },
  sliding: s => s.world.pushAvatar(s.avatar, v(5, 0, 0)),
  thrown: s => s.world.pushAvatar(s.avatar, v(0, 0, 5)),
}

/** Advance `ms` in steps of `by`. */
function advance(world: World, ms: number, by: number) {
  for (let t = 0; t < ms; t += by) world.advanceTime(Math.min(by, ms - t))
}

function near(a: Vector, b: Vector, within: number) {
  for (const k of ['x', 'y', 'z'] as const) expect(Math.abs(a[k] - b[k])).toBeLessThan(within)
}

/** Each way of stepping the clock: 1, 7 and 22 ms steps and one single advance. */
const STEPS = [1, 7, 22, 1e9]

/** Run `then` on a fresh scene for each way of stepping, and the avatar's positions after `ms`. */
async function stepped(setUp: () => Promise<Scene>, then: (s: Scene) => void, ms: number) {
  const ends: Vector[] = []
  for (const by of STEPS) {
    const s = await setUp()
    then(s)
    advance(s.world, ms, by)
    ends.push({ ...s.avatar.position })
  }
  return ends
}

// Moments between frames and on them: frames fall every 22 ms from when the avatar starts moving.
const MOMENTS = [100, 109, 110, 121, 132]

for (const slope of [0, 0.4]) {
  for (const what of Object.keys(doing)) {
    for (const after of MOMENTS) {
      describe(`a push on an avatar ${what}${slope ? ' on a slope' : ''}, ${after} ms in`, () => {
        const at = async () => {
          const s = await scene(slope)
          doing[what]!(s)
          s.world.advanceTime(after)
          return s
        }

        it('moves nothing until the clock moves', async () => {
          const s = await at()
          const was = { ...s.avatar.position }
          s.world.pushAvatar(s.avatar, v(1, 2, 0))
          expect(s.avatar.position).toEqual(was)
        })

        it('changes nothing when it is zero', async () => {
          const s = await at(), alone = await at()
          s.world.pushAvatar(s.avatar, v(0, 0, 0))
          expect(s.avatar.velocity).toEqual(alone.avatar.velocity)
          for (const t of [s, alone]) t.world.advanceTime(4000)
          near(s.avatar.position, alone.avatar.position, 1e-6)
        })

        it('moves the avatar as one push of their sum when two come at once', async () => {
          const s = await at(), once = await at()
          s.world.pushAvatar(s.avatar, v(0, 0.6, 0))
          s.world.pushAvatar(s.avatar, v(0, 0.6, 0))
          once.world.pushAvatar(once.avatar, v(0, 1.2, 0))
          for (const t of [s, once]) t.world.advanceTime(4000)
          near(s.avatar.position, once.avatar.position, 1e-6)
        })

        it('changes nothing when a push and one back come at once', async () => {
          const s = await at(), alone = await at()
          s.world.pushAvatar(s.avatar, v(3, 0, 0))
          s.world.pushAvatar(s.avatar, v(-3, 0, 0))
          for (const t of [s, alone]) t.world.advanceTime(4000)
          near(s.avatar.position, alone.avatar.position, 1e-6)
          expect(s.world.locomotion(s.avatar)).toBe(alone.world.locomotion(alone.avatar))
        })

        it('adds a push up to its speed up within a frame', async () => {
          const s = await at(), alone = await at()
          s.world.pushAvatar(s.avatar, v(0, 0, 5))
          for (const t of [s, alone]) t.world.advanceTime(22)
          expect(Math.abs(s.avatar.velocity.z - alone.avatar.velocity.z - 5)).toBeLessThan(0.5)
        })

        it('takes the same path however the clock is stepped', async () => {
          const ends = await stepped(at, s => s.world.pushAvatar(s.avatar, v(2, 3, 2)), 4000)
          for (const end of ends) near(end, ends[0]!, 1e-6)
        }, 60000)
      })
    }
  }
}

/** Move the box by `by` in 2 s with keyframed motion, 1 s after it starts. */
const keyframed = (by: Vector) => `
default {
  state_entry() { llSetTimerEvent(1); }
  timer() {
    llSetTimerEvent(0);
    llSetPrimitiveParams([PRIM_PHYSICS_SHAPE_TYPE, PRIM_PHYSICS_SHAPE_CONVEX]);
    llSetKeyframedMotion([<${by.x}, ${by.y}, ${by.z}>, 2.0], [KFM_DATA, KFM_TRANSLATION]);
  }
}
`

describe('a push on an avatar whose floor moves', () => {
  // In-world, riding a box keyframed 5 m up in 2 s (2.5 m/s up): 5 m/s up 0.3 s into the rise read
  // 7.09 m/s up in the next sample, so the push added to the box's speed; the avatar rose up to
  // 0.76 m above the box (0.5 m at its own highest point), came back down onto it about 0.8 s
  // after the push, and rode on at 2.5 m/s to the top. rezless throws it as high as its speed
  // above the box takes it, as it throws an avatar off a still floor.
  it('adds the speed of a floor rising under it to a push up, and lands it back on the floor', async () => {
    const ends = await stepped(() => scene(0, keyframed(v(0, 0, 5))), s => {
      s.world.advanceTime(800)
      expect(s.avatar.velocity.z).toBeCloseTo(2.5, 1)
      s.world.pushAvatar(s.avatar, v(0, 0, 5))
      for (let ms = 0; ms < 22 && s.avatar.velocity.z < 5; ms++) s.world.advanceTime(1)
      expect(s.avatar.velocity.z).toBeGreaterThan(7)
    }, 3000)
    for (const end of ends) {
      near(end, ends[0]!, 1e-6)
      expect(end.z).toBeCloseTo(TOP + 5 + STAND, 3)
    }
  })

  it('throws an avatar off a floor sinking under it and lands it back on the floor', async () => {
    const ends = await stepped(() => scene(0, keyframed(v(0, 0, -5))), s => {
      s.world.advanceTime(800)
      s.world.pushAvatar(s.avatar, v(0, 0, 5))
    }, 3000)
    for (const end of ends) {
      near(end, ends[0]!, 1e-6)
      expect(end.z).toBeCloseTo(TOP - 5 + STAND, 3)
    }
  })

  it('slides an avatar across a floor moving sideways, which carries it on', async () => {
    const ends = await stepped(() => scene(0, keyframed(v(5, 0, 0))), s => {
      s.world.advanceTime(800)
      s.world.pushAvatar(s.avatar, v(0, 5, 0))
    }, 3000)
    for (const end of ends) {
      near(end, ends[0]!, 1e-6)
      expect(end.x).toBeGreaterThan(104)
      expect(end.y).toBeGreaterThan(100.85)
      expect(end.z).toBeCloseTo(TOP + STAND, 3)
    }
  })
})

describe('a push on an avatar whose floor goes', () => {
  it('slides an avatar across as it falls when its floor is deleted under it', async () => {
    const ends = await stepped(() => scene(), s => {
      s.floor!.remove()
      s.world.advanceTime(100)
      s.world.pushAvatar(s.avatar, v(0, 5, 0))
    }, 4000)
    for (const end of ends) {
      near(end, ends[0]!, 1e-6)
      expect(end.y).toBeGreaterThan(100.5)
      expect(end.z).toBeCloseTo(22 + STAND, 3)
    }
  })

  it('drops a sliding avatar whose floor is deleted as the slide starts', async () => {
    for (const ms of [0, 1, 21]) {
      const ends = await stepped(() => scene(), s => {
        s.world.pushAvatar(s.avatar, v(0, 5, 0))
        s.world.advanceTime(ms)
        s.floor!.remove()
      }, 4000)
      for (const end of ends) {
        near(end, ends[0]!, 1e-6)
        expect(end.z).toBeCloseTo(22 + STAND, 3)
      }
    }
  })

  it('slides an avatar off one floor and onto a lower one beside it', async () => {
    const twoFloors = async () => {
      const s = await scene()
      const { linkset } = await loadLinkset({ world: s.world, region: 'home', position: v(100, 140, TOP - 1.25), prims: [{}] })
      linkset.prims[0]!.params.size = v(60, 20, 0.5)
      s.avatar.position = v(100, 129.6, TOP + STAND)
      s.world.advanceTime(100)
      return s
    }
    const ends = await stepped(twoFloors, s => s.world.pushAvatar(s.avatar, v(0, 5, 0)), 4000)
    for (const end of ends) {
      near(end, ends[0]!, 1e-6)
      expect(end.y).toBeGreaterThan(130)
      expect(end.z).toBeCloseTo(TOP - 1 + STAND, 3)
    }
  })
})
