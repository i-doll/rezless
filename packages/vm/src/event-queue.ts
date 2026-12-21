import type { QueuedEvent } from './clock.js'

/** The queued events in the order they were queued. It knows nothing of which runs next. */
export class EventQueue {
  private readonly queued: QueuedEvent[] = []

  /** The events as they stand, in queue order. The list changes as the queue does. */
  get events(): ReadonlyArray<QueuedEvent> {
    return this.queued
  }

  push(...events: QueuedEvent[]): void {
    this.queued.push(...events)
  }

  unshift(event: QueuedEvent): void {
    this.queued.unshift(event)
  }

  /** Remove `count` events from `start` and put `events` in their place, as Array splice does. */
  splice(start: number, count: number, ...events: QueuedEvent[]): QueuedEvent[] {
    return this.queued.splice(start, count, ...events)
  }

  /** Put `event` in place of the one at `index`. */
  replace(index: number, event: QueuedEvent): void {
    this.queued[index] = event
  }

  /** Remove the events that `match`, leaving the others as they are. */
  removeWhere(match: (e: QueuedEvent) => boolean): void {
    for (let i = this.queued.length - 1; i >= 0; i--) if (match(this.queued[i]!)) this.queued.splice(i, 1)
  }
}
