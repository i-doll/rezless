import type { QueuedEvent } from './clock.js'
import type { EventQueue } from './event-queue.js'
import { LAND_EVENTS, changedName } from './event-kinds.js'
import type { Script } from './script.js'

/** How many land_collision events a sleep holds back from one contact. */
export const HELD_LAND_COLLISIONS = 4

/**
 * Held land events released together, carried in their `land.here`: the script's events taken
 * by then, and how many land_collision ran. A copy of the script keeps its own count.
 */
export interface LandTail {
  readonly script: Script; readonly since: number; limit?: number; ran: number; dropped: number
  readonly copies: WeakMap<Script, LandTail>
}

function landTailOf(tail: LandTail, script: Script): LandTail {
  if (tail.script === script) return tail
  let copy = tail.copies.get(script)
  if (!copy) tail.copies.set(script, copy = { script, since: 0, ran: 0, dropped: 0, copies: tail.copies })
  return copy
}

/** Each script's land contacts as its land events run: which it is on, and which held events still drop. */
export class LandContacts {
  /** Events each script has run, other than land_collision_start, and the wakes of its handlers. */
  private readonly ran = new WeakMap<Script, number>()
  /** The released contact still going on, by script: its live land_collision events to drop. */
  private readonly openContacts = new WeakMap<Script, LandTail>()
  /** Scripts whose last land event taken was not a land_collision_end. */
  private readonly onLand = new WeakSet<Script>()
  /** Scripts reset during a land contact, owed a land_collision_start ahead of its next land_collision. */
  private readonly restarted = new WeakSet<Script>()

  constructor(private readonly queue: EventQueue, private readonly now: () => number) {}

  /** Held-contact land_collision capacity (~0.2 s at 1/physics-step): starts at 4 and loses 1 per 2 preceding events (min 1); also suppresses ran+1 subsequent live ticks. */
  dropsLandCollision(e: QueuedEvent): boolean {
    // A stopped script keeps the event for when it runs again; it is judged then.
    if (!e.target.running) return false
    const before = this.ran.get(e.target)
    const ran = before ?? 0
    // A copy taken asleep starts counting at the wake of the handler it was taken in. An event
    // with no handler never runs.
    const counts = e.event === '__wake' ? before !== undefined
      : e.event !== 'land_collision_start' && e.target.handles(changedName(e.event))
    this.ran.set(e.target, ran + (counts ? 1 : 0))
    this.landEventCame(e.target, e.event)
    const released = e.land?.here
    const tail = typeof released === 'object' ? landTailOf(released, e.target) : undefined
    if (!tail) return this.dropsLiveLandEvent(e.target, e.event)
    if (e.event !== 'land_collision') {
      this.restarted.delete(e.target)
      return false
    }
    tail.limit ??= Math.max(1, HELD_LAND_COLLISIONS - Math.floor((ran - tail.since) / 2))
    if (tail.ran >= tail.limit) return true
    tail.ran++
    return false
  }

  /**
   * Whether a live land event of `script`, one that wasn't held, gives nothing: a land_collision
   * of a contact whose held land_collision events ran at the wake, until one more has come than
   * those. Another land_collision_start or a land_collision_end ends the contact.
   */
  dropsLiveLandEvent(script: Script, event: string): boolean {
    if (event !== 'land_collision') {
      if (LAND_EVENTS.has(event)) {
        this.openContacts.delete(script)
        this.restarted.delete(script)
      }
      return false
    }
    const open = this.openContacts.get(script)
    if (!open?.ran || open.ran + 1 <= open.dropped) return false
    open.dropped++
    return true
  }

  /** A land event of `script` was taken from the queue or given to it at once. */
  landEventCame(script: Script, event: string): void {
    if (event === 'land_collision_end') this.onLand.delete(script)
    else if (LAND_EVENTS.has(event)) this.onLand.add(script)
  }

  /**
   * Reset or state change ends live land_collision suppression for prior held contacts;
   * a script reset mid-contact receives a fresh land_collision_start on the next physics step.
   */
  landContactRestarted(script: Script, reset: boolean): void {
    this.openContacts.delete(script)
    // A reset while sleeping through a contact start still gets the new start; count only due events.
    const due = this.queue.events.filter((e) => e.target === script && e.at <= this.now() && LAND_EVENTS.has(e.event))
      .reduce<QueuedEvent | undefined>((last, e) => !last || e.at >= last.at ? e : last, undefined)
    // A held end that a later contact reopened isn't the end of the contact going on.
    if (due) this.landEventCame(script, due.land?.reopened ? 'land_collision' : due.event)
    if (reset && this.onLand.has(script)) this.restarted.add(script)
  }

  /** Whether `event`, about to run, is the first land_collision of `script` since a reset during the contact. */
  owesLandStart(script: Script, event: string): boolean {
    if (event !== 'land_collision' || !this.restarted.has(script)) return false
    this.restarted.delete(script)
    return true
  }

  /**
   * Land events `held` of `script` are released together at a wake: they share one tail, and
   * live land_collision events of the contact drop while it is `open`, going on past the wake.
   */
  released(script: Script, held: ReadonlyArray<QueuedEvent>, open: boolean): void {
    const tail: LandTail = { script, since: this.ran.get(script) ?? 0, ran: 0, dropped: 0, copies: new WeakMap() }
    for (const e of held) if (LAND_EVENTS.has(e.event)) e.land!.here = tail
    if (open) this.openContacts.set(script, tail)
    else this.openContacts.delete(script)
  }

  /** `script`'s queued events are all gone: no released contact of it goes on. */
  cleared(script: Script): void {
    this.openContacts.delete(script)
  }
}
