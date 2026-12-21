import type { QueuedEvent } from './clock.js'

/** `changed` and the events a rez raises that run as `changed`. */
export const CHANGED_EVENTS: ReadonlySet<string> = new Set(['changed', '__unseated', '__ownerChanged'])
export const changedName = (event: string) => CHANGED_EVENTS.has(event) ? 'changed' : event

export const SENSOR_EVENTS: ReadonlySet<string> = new Set(['sensor', 'no_sensor'])

/** The events llTarget and llRotTarget raise at each check. */
export const TARGET_EVENTS: ReadonlySet<string> = new Set(['at_target', 'not_at_target', 'at_rot_target', 'not_at_rot_target'])

/** Land drops during a long sleep coalesce to one start, one end, and up to four land_collision events (reading live position on fire). */
export const LAND_EVENTS: ReadonlySet<string> = new Set(['land_collision_start', 'land_collision', 'land_collision_end'])

/** Events that wait behind one llMinEventDelay holds back. */
export const WAITS_BEHIND: ReadonlySet<string> = new Set(['touch_start', 'touch', 'touch_end', 'timer'])

/**
 * Events llMinEventDelay spaces out; other events are not delayed (delayed events queue through
 * at delay boundaries while unrelated events run normally).
 */
export const DELAYED_EVENTS: ReadonlySet<string> = new Set(['timer', 'touch_start', 'sensor', 'no_sensor'])

/**
 * Events exempt from handler pacing (only __reset; held running-state changes after a detach still wait behind on_rez and attach).
 */
export const PACING_EXEMPT: ReadonlySet<string> = new Set(['__reset'])

/** When `e` came up: before it falls due for a prim change a frame late. */
export const cameUp = (e: QueuedEvent) => e.raisedAt ?? e.at

/** When llMinEventDelay lets a queued event run, or 0 when it doesn't delay it. */
export function delayedUntil(e: QueuedEvent): number {
  const v = e.target.clockView
  if (DELAYED_EVENTS.has(e.event)) return v.delayHolds(cameUp(e)) ? v.delayedUntilMs : 0
  return e.event === 'touch' ? v.touchDelayUntil() : 0
}
