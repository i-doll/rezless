import type { BuiltinImpl } from '../runtime.js'
import { toInt32 } from '../values/types.js'
import { isNegativeNaN } from '../values/nan.js'
import { SIM_FRAME_MS } from '../clock.js'

export const llSetTimerEvent: BuiltinImpl = (ctx, args) => {
  ctx.state.clock.setTimer(((args[0] as number | undefined) ?? 0) * 1000)
  return undefined
}

/** Timer, sensor, no_sensor and touch_start start at least `delay` s apart; touch repeats keep their own beat. */
export const llMinEventDelay: BuiltinImpl = (ctx, args) => {
  ctx.state.clock.setMinEventDelay(((args[0] as number | undefined) ?? 0) * 1000)
  return undefined
}

/** Suspends on the virtual clock; `sec <= 0` or negative NaN is a no-op, positive NaN sleeps 1 frame. */
export const llSleep: BuiltinImpl = (ctx, args) => {
  const seconds = (args[0] as number | undefined) ?? 0
  if (seconds <= 0 || isNegativeNaN(seconds)) return undefined
  ctx.sleep(Number.isNaN(seconds) ? SIM_FRAME_MS : seconds * 1000)
  return undefined
}

export const llGetTime: BuiltinImpl = (ctx) => ctx.state.clock.elapsedSeconds()

export const llGetAndResetTime: BuiltinImpl = (ctx) => {
  const elapsed = ctx.state.clock.elapsedSeconds()
  ctx.state.clock.resetReference()
  return elapsed
}

export const llResetTime: BuiltinImpl = (ctx) => {
  ctx.state.clock.resetReference()
  return undefined
}

export const llGetUnixTime: BuiltinImpl = (ctx) => toInt32(Math.floor(ctx.state.clock.unixMicros() / 1e6))

export const llGetTimestamp: BuiltinImpl = (ctx) => formatTimestamp(ctx.state.clock.unixMicros())

/** Microseconds since Unix epoch as `YYYY-MM-DDThh:mm:ss.ffffffZ`. */
export function formatTimestamp(micros: number): string {
  const ms = Math.floor(micros / 1000)
  const fraction = String(micros - Math.floor(micros / 1e6) * 1e6).padStart(6, '0')
  return `${new Date(ms).toISOString().slice(0, 19)}.${fraction}Z`
}

export const llGetDate: BuiltinImpl = (ctx) =>
  new Date(Math.floor(ctx.state.clock.unixMicros() / 1000)).toISOString().slice(0, 10)

/** The region's `timeDilation` setting. It changes only this value; script time keeps full speed. */
export const llGetRegionTimeDilation: BuiltinImpl = (ctx) => {
  const { world, region } = ctx.linkset
  return world?.region(region).timeDilation ?? 1
}

const DAY_SECONDS = 86_400

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hourCycle: 'h23',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
})

export const llGetGMTclock: BuiltinImpl = (ctx) => Math.floor(ctx.state.clock.unixMicros() / 1e6) % DAY_SECONDS

export const llGetWallclock: BuiltinImpl = (ctx) => {
  const parts = PACIFIC.formatToParts(Math.floor(ctx.state.clock.unixMicros() / 1000))
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)!.value)
  return part('hour') * 3600 + part('minute') * 60 + part('second')
}
