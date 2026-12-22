import { flushDamageEvents } from './builtins/damage.js'
import { marksOf, type LinksetClock } from './clock.js'
import type { Linkset } from './linkset.js'

/**
 * Advance `clock` by `ms` and drain every event, wake and simulator task that becomes due
 * for the linksets in `peers`, stepping the clock to each one's due time before it runs.
 * The clock ends exactly `ms` later.
 */
export function advanceTime(clock: LinksetClock, peers: Linkset[], ms: number): void {
  if (ms < 0) throw new Error('cannot advance time backwards')
  const until = clock.now + ms
  drainQueue(clock, peers, until)
  if (clock.now >= until) return
  clock.now = until
  // Simulator work the new time sets going, such as an avatar a floor starts to carry, runs now.
  drainQueue(clock, peers, until)
}

/**
 * Drain due events in chronological order. Each event is delivered to
 * its target script via `script.deliver(event, payload)`. If a handler
 * triggers more events (timers, chained chats, …) they may become due
 * inside this loop and are picked up in the next iteration.
 *
 * Refresh the script roster for each event: a handler may rez or remove
 * an object, changing which scripts can wake on this drain.
 */
export function drainQueue(clock: LinksetClock, peers: Linkset[], until = clock.now): void {
  while (true) {
    flushDamageEvents(clock)
    const scripts = peers.flatMap((l) => l.allScripts())
    const horizon = Math.max(until, clock.now)
    let expiry = Infinity
    for (const linkset of peers) {
      if (!linkset.prims[0]?.params.tempOnRez) linkset.expiresAt = undefined
      else {
        linkset.expiresAt ??= clock.now + 60000
        expiry = Math.min(expiry, linkset.expiresAt)
      }
    }
    const next = clock.takeNextDue(scripts, Math.min(horizon, expiry))
    if (!next) {
      if (expiry > horizon) return
      clock.now = Math.max(clock.now, expiry)
      // Snapshot: remove() drops the linkset from peers during the loop.
      // oxlint-disable-next-line no-useless-spread
      for (const linkset of [...peers]) {
        if (linkset.expiresAt !== undefined && linkset.expiresAt <= clock.now) linkset.remove()
      }
      continue
    }
    if (next.at > clock.now) clock.now = next.at
    const target = next.target
    if (target.dead) continue
    if (next.event === '__wake') {
      // A simulator task may have detached this object after the clock
      // captured its script roster. Inventory must not resume the handler.
      if (target.linkset.peers.includes(target.linkset)) target.wake()
      continue
    }
    // `__reset` (from llResetOtherScript) was requested while the target
    // was running, so it applies even if the target was stopped since; the
    // target just stays stopped afterward.
    // A held running-state change, such as a start after a stop, reaches a stopped script too.
    if (!target.running && next.event !== '__reset' && next.event !== '__running') {
      // Queued before it stopped: keep it for when the script runs again. A paused script
      // must not block other scripts' events, so we stash on the script
      // itself rather than holding a slot in the linkset queue.
      target.parkedEvents.push({ at: next.at, event: next.event, payload: next.payload, ...marksOf(next) })
      continue
    }
    // ResetScriptSignal is caught inside `Script.runHandler`; it never
    // bubbles up to here, so no try/catch is needed.
    target.deliver(next.event, next.payload, next)
    target.linkset.finishTemporaryDetach()
  }
}
