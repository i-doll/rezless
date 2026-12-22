import { describe, it, expect, expectTypeOf } from 'vitest'
import * as vm from '@rezless/vm'
import { BUILT_IN_ANIMATIONS, BUILT_IN_ANIMATION_LENGTHS, loadScript, PERMISSION_TRIGGER_ANIMATION } from '../src/index.js'

// https://wiki.secondlife.com/wiki/Internal_Animations
// https://wiki.secondlife.com/wiki/LlStartAnimation

const AGENT = '00000000-0000-0000-0000-00000000000a'

async function load(wait = 0) {
  const s = await loadScript({ owner: AGENT, source: `
    default {
      state_entry() { llRequestPermissions(llGetOwner(), PERMISSION_TRIGGER_ANIMATION); }
      listen(integer c, string n, key id, string m) { llStartAnimation(m); }
    }
  ` })
  s.start()
  s.grantPermissions(PERMISSION_TRIGGER_ANIMATION)
  s.setAnimationState(AGENT, 'Standing')
  s.advanceTime(wait)
  const start = (name: string) => s.fire('listen', { channel: 1, name: 'owner', id: AGENT, msg: name })
  return { s, start }
}

describe('built-in animation tables', () => {
  it('are exported read-only from @rezless/vm and @rezless/vitest as the same tables', () => {
    expect(vm.BUILT_IN_ANIMATIONS).toBe(BUILT_IN_ANIMATIONS)
    expect(vm.BUILT_IN_ANIMATION_LENGTHS).toBe(BUILT_IN_ANIMATION_LENGTHS)
    expectTypeOf(BUILT_IN_ANIMATIONS).toEqualTypeOf<ReadonlyMap<string, string>>()
    expectTypeOf(BUILT_IN_ANIMATION_LENGTHS).toEqualTypeOf<ReadonlyMap<string, number>>()
  })

  it('name all 135 built-ins by lowercase name and lowercase key', () => {
    expect(BUILT_IN_ANIMATIONS.size).toBe(135)
    expect(new Set(BUILT_IN_ANIMATIONS.values()).size).toBe(135)
    for (const [name, key] of BUILT_IN_ANIMATIONS) {
      expect(name).toBe(name.toLowerCase())
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    }
    expect(BUILT_IN_ANIMATIONS.get('dance1')).toBe('b68a3d7c-de9e-fc87-eec8-543d787e5b0d')
  })

  it('give lengths in milliseconds only for built-ins in the names table', () => {
    expect(BUILT_IN_ANIMATION_LENGTHS.size).toBe(92)
    for (const name of BUILT_IN_ANIMATION_LENGTHS.keys()) expect(BUILT_IN_ANIMATIONS.has(name), name).toBe(true)
    expect(BUILT_IN_ANIMATION_LENGTHS.get('dance1')).toBeCloseTo(3000, 9)
    expect(BUILT_IN_ANIMATION_LENGTHS.has('stand')).toBe(false)
  })

  it('find a built-in started by name in getPlayingAnimations by its key', async () => {
    const { s, start } = await load()
    start('dance1')
    expect(s.getPlayingAnimations(AGENT)).toContain(BUILT_IN_ANIMATIONS.get('dance1'))
  })

  it('end a one-shot when the clock advances by its length, and not before', async () => {
    for (const wait of [0, 1000 / 3]) {
      for (const [name, length] of BUILT_IN_ANIMATION_LENGTHS) {
        const key = BUILT_IN_ANIMATIONS.get(name)
        const before = await load(wait)
        before.start(name)
        before.s.advanceTime(length - 1)
        expect(before.s.getPlayingAnimations(AGENT), `${name} 1 ms before its end`).toContain(key)
        const after = await load(wait)
        after.start(name)
        after.s.advanceTime(length)
        expect(after.s.getPlayingAnimations(AGENT), `${name} at its end`).not.toContain(key)
      }
    }
  })
})
