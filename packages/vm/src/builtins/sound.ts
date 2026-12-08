import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { AttachedSound, PrimSoundState, SoundTrigger } from '../prim.js'
import type { LslValue, Vector } from '../values/types.js'
import { isPrim, type Link } from '../linkset.js'
import { NULL_KEY } from '../values/types.js'
import { SOUND_LOOP, SOUND_SYNC, SOUND_TRIGGER } from '../generated/constants.js'
import { sayError } from './debug.js'
import { soundKey } from '../prim-params.js'

const volume = (value: number) => Math.max(0, Math.min(1, value))

/** Link sounds resolve names in the caller's inventory, before selecting targets. */
export function resolveSound(ctx: CallContext, name: string): string | undefined {
  const id = soundKey(ctx.prim, name)
  if (id !== null && id !== NULL_KEY) return id
  sayError(ctx, `Could not find sound '${name}'.`)
  ctx.sleep(1000)
  return undefined
}

function attach(state: PrimSoundState, sound: string, gain: number, loop: boolean, sync: AttachedSound['sync']): void {
  state.current = { sound, volume: volume(gain), loop, sync }
}

function trigger(link: Link, sound: string, gain: number, bounds?: { topNorthEast: Vector; bottomSouthWest: Vector }): void {
  const position = isPrim(link) ? link.regionPosition() : link.position
  const entry: SoundTrigger = { sound, volume: volume(gain), position: { ...position }, ...bounds }
  link.sound.triggers.push(entry)
}

function attached(loop: boolean, sync: AttachedSound['sync']): BuiltinImpl {
  return (ctx, args) => {
    const sound = resolveSound(ctx, args[0] as string)
    if (sound !== undefined) attach(ctx.prim.sound, sound, args[1] as number, loop, sync)
    return undefined
  }
}

function soundSetter(
  apply: (state: PrimSoundState, arg: LslValue | undefined) => void,
): [BuiltinImpl, BuiltinImpl] {
  return [
    (ctx, args) => { apply(ctx.prim.sound, args[0]); return undefined },
    (ctx, args) => {
      for (const link of ctx.linkset.linksWithSitters(ctx.prim, args[0] as number)) apply(link.sound, args[1])
      return undefined
    },
  ]
}

export const llPlaySound = attached(false, 'none')
export const llLoopSound = attached(true, 'none')
export const llLoopSoundMaster = attached(true, 'master')
export const llLoopSoundSlave = attached(true, 'slave')
export const llPlaySoundSlave = attached(false, 'slave')

export const llLinkPlaySound: BuiltinImpl = (ctx, args) => {
  const sound = resolveSound(ctx, args[1] as string)
  if (sound === undefined) return undefined
  const flags = args[3] as number
  for (const prim of ctx.linkset.linksWithSitters(ctx.prim, args[0] as number)) {
    if (flags & SOUND_TRIGGER) trigger(prim, sound, args[2] as number)
    else attach(prim.sound, sound, args[2] as number, !!(flags & SOUND_LOOP), flags & SOUND_SYNC ? 'slave' : 'none')
  }
  return undefined
}

export const llTriggerSound: BuiltinImpl = (ctx, args) => {
  const sound = resolveSound(ctx, args[0] as string)
  if (sound !== undefined) trigger(ctx.prim, sound, args[1] as number)
  return undefined
}

export const llTriggerSoundLimited: BuiltinImpl = (ctx, args) => {
  const sound = resolveSound(ctx, args[0] as string)
  if (sound !== undefined) trigger(ctx.prim, sound, args[1] as number, {
    topNorthEast: { ...args[2] as Vector }, bottomSouthWest: { ...args[3] as Vector },
  })
  return undefined
}

export const llPreloadSound: BuiltinImpl = (ctx, args) => {
  const sound = resolveSound(ctx, args[0] as string)
  if (sound !== undefined) ctx.prim.sound.preloads.push(sound)
  return undefined
}

export const [llStopSound, llLinkStopSound] = soundSetter((s) => { s.current = null })
export const [llAdjustSoundVolume, llLinkAdjustSoundVolume] = soundSetter((s, v) => {
  if (s.current) s.current.volume = volume(v as number)
})
export const [llSetSoundQueueing, llLinkSetSoundQueueing] = soundSetter((s, v) => { s.queueing = v !== 0 })
export const [llSetSoundRadius, llLinkSetSoundRadius] = soundSetter((s, v) => { s.radius = v as number })
