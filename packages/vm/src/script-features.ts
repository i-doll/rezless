import type { Script } from './script.js'
import { copyTouches, detachTouches, forgetHeldTouches, resumeHeldTouches } from './touch.js'
import { copySensors, delaySensors, pauseSensors, resumeSensors, runMissedSensor, stopSensors } from './builtins/sensor.js'
import { clearTargets, copyTargets, pauseTargets, resumeTargets } from './builtins/targets.js'
import { copyMovingState, forgetMoving } from './builtins/motion.js'

/** How a copy that carries on where its script was came about. */
export interface CopyHow {
  /** A live object was taken into inventory. Otherwise a saved object was rezzed or worn. */
  readonly taken: boolean
  /** The handler the copy carries had spun, as the take or rez carries it. */
  readonly spun: boolean
}

/**
 * Per-script state a feature keeps outside the script, and what each lifecycle step does to it.
 * Every step is listed: a feature that leaves a step alone says so with {@link nothing}.
 */
export interface ScriptFeature {
  /**
   * In Script.copyTo, for a copy that carries on (a take, or a rez of a saved object): once the copy
   * has its handler, globals and settings, before its waiting events and before a stopped copy
   * resets. A fresh copy (a duplicate or a remote load) skips every feature.
   */
  readonly copy: (from: Script, to: Script, how: CopyHow) => void
  /** In Linkset.copy, once Script.copyTo has returned the copy, so after a stopped copy's reset. */
  readonly copied: (from: Script, to: Script) => void
  /**
   * The script starts from the top: it boots, queues its first state_entry, has its first start
   * at a rez, or releases a state_entry parked while it was stopped. One start can run it twice.
   */
  readonly begin: (script: Script) => void
  /**
   * A stopped script starts running again, once its waiting events are queued and, outside
   * inventory, its owed timer tick. The script may be in inventory.
   */
  readonly resume: (script: Script) => void
  /** A reset, before the script starts again. */
  readonly reset: (script: Script) => void
  /** A state change, after state_exit and before the new state's state_entry. */
  readonly stateChange: (script: Script) => void
  /** Detach into inventory, once the script's clock has paused. */
  readonly detach: (script: Script) => void
  /** Wear, with the script's rez events and before attach. */
  readonly wear: (script: Script) => void
  /** Wear, once every script has its attach and this one's clock has resumed from inventory. */
  readonly worn: (script: Script) => void
  /** A region crossing, which pauses the script for `ms`. */
  readonly cross: (script: Script, ms: number) => void
  /** The script is removed, or its object goes. */
  readonly remove: (script: Script) => void
}

/** A lifecycle step a feature leaves alone. */
const nothing = () => {}

const touch: ScriptFeature = {
  copy: (from, to, { taken, spun }) => copyTouches(from, to, taken, spun),
  copied: nothing,
  begin: nothing,
  resume: (script) => resumeHeldTouches(script),
  reset: (script) => forgetHeldTouches(script, true),
  stateChange: (script) => forgetHeldTouches(script, false),
  detach: (script) => detachTouches(script),
  wear: nothing,
  worn: (script) => resumeHeldTouches(script),
  cross: nothing,
  // A dead script's clicks no longer repeat, and the next arm drops it.
  remove: nothing,
}

const sensors: ScriptFeature = {
  copy: (from, to) => copySensors(from, to),
  copied: nothing,
  begin: nothing,
  // A detached object's scan waits for it to be worn again.
  resume: (script) => { if (!script.clockView.inInventory) runMissedSensor(script) },
  reset: (script) => stopSensors(script),
  stateChange: (script) => stopSensors(script),
  detach: (script) => pauseSensors(script),
  wear: (script) => resumeSensors(script),
  worn: nothing,
  cross: (script, ms) => delaySensors(script, ms),
  remove: (script) => stopSensors(script),
}

const targets: ScriptFeature = {
  copy: (from, to) => copyTargets(from, to),
  copied: nothing,
  begin: nothing,
  resume: nothing,
  reset: (script) => clearTargets(script),
  // Registrations and their handle counter survive a state change.
  stateChange: nothing,
  detach: (script) => pauseTargets(script),
  wear: (script) => resumeTargets(script),
  worn: nothing,
  cross: nothing,
  remove: (script) => clearTargets(script),
}

const moving: ScriptFeature = {
  // Copied once Script.copyTo returns, so a stopped copy keeps what its original was told past its reset.
  copy: nothing,
  copied: (from, to) => copyMovingState(from, to),
  begin: (script) => forgetMoving(script),
  resume: nothing,
  // The reset's next start from the top forgets what the script was told.
  reset: nothing,
  stateChange: nothing,
  detach: nothing,
  wear: nothing,
  worn: nothing,
  cross: nothing,
  // A dead script is told nothing more.
  remove: nothing,
}

/**
 * The features each lifecycle step runs, in this order, except a restart (see
 * {@link resumeOrder}). Script and Linkset go through the list rather than naming a feature.
 */
export const scriptFeatures: ScriptFeature[] = [touch, sensors, targets, moving]

/**
 * The features a restart runs, in this order: sensors first, then the rest as listed. A scan
 * missed while stopped and a held click's repeat can fall due at the same instant, and the one
 * scheduled first runs first.
 */
export const resumeOrder = (): ScriptFeature[] => [sensors, ...scriptFeatures.filter((feature) => feature !== sensors)]
