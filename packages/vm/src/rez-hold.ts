import type { Linkset } from './linkset.js'

/** Which rezzes a hold takes: an inventory item name, or a test on it. Every rez when left out. */
export type RezFilter = string | ((item: string) => boolean)

/**
 * A hold on the rezzes of one object, from `Linkset.holdRezzes`. A held rez stops before the
 * object turns up: the rez call returns as usual, but the object, its rezzer's object_rez and
 * its own state_entry and on_rez wait for `release`.
 */
export class RezHold {
  private readonly waiting: Array<() => void> = []

  constructor(private readonly rezzer: Linkset, private readonly filter: RezFilter | undefined) {}

  /** How many rezzes wait for `release`. */
  get held(): number {
    return this.waiting.length
  }

  /** Whether this hold takes a rez of `item`. */
  takes(item: string): boolean {
    if (this.filter === undefined) return true
    return typeof this.filter === 'string' ? this.filter === item : this.filter(item)
  }

  /** Keep a rez until release; `place` lets it go through. */
  keep(place: () => void): void {
    this.waiting.push(place)
  }

  /**
   * End the hold and let the held rezzes go through now, in the order they were called: each
   * object turns up, and its events and object_rez come as time moves on.
   */
  release(): void {
    const list = holds.get(this.rezzer)
    if (list?.includes(this)) list.splice(list.indexOf(this), 1)
    for (const place of this.waiting.splice(0)) place()
  }
}

const holds = new WeakMap<Linkset, RezHold[]>()

export function holdRezzes(rezzer: Linkset, filter?: RezFilter): RezHold {
  const hold = new RezHold(rezzer, filter)
  const list = holds.get(rezzer) ?? []
  list.push(hold)
  holds.set(rezzer, list)
  return hold
}

/** The first hold on `rezzer` that takes a rez of `item`. */
export function rezHoldFor(rezzer: Linkset, item: string): RezHold | undefined {
  return holds.get(rezzer)?.find(hold => hold.takes(item))
}
