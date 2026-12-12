import type { Linkset } from './linkset.js'
import type { Prim } from './prim.js'

/** Which rezzes a hold takes: an inventory item name, or a test on it. Every rez when left out. */
export type RezFilter = string | ((item: string) => boolean)

export interface RezHoldOptions {
  /** Let the object turn up and its rezzer hear object_rez as usual, and hold only the object's scripts. */
  scriptsOnly?: boolean
}

/**
 * A hold on the rezzes of one object, from `Linkset.holdRezzes`. A held rez stops before the
 * object turns up: the rez call returns as usual, but the object, its rezzer's object_rez and
 * its own state_entry and on_rez wait for `release`. With `scriptsOnly`, the object turns up and
 * object_rez comes as usual, and only the object's state_entry and on_rez wait; events that reach
 * its scripts meanwhile wait behind them.
 */
export class RezHold {
  private readonly waiting: Array<{ place: () => void; prims: readonly Prim[] }> = []
  readonly scriptsOnly: boolean

  constructor(private readonly rezzer: Linkset, private readonly filter: RezFilter | undefined, { scriptsOnly = false }: RezHoldOptions = {}) {
    this.scriptsOnly = scriptsOnly
  }

  /**
   * How many rezzes wait for `release`. An object deleted while its scripts are held no longer
   * counts, nor does one linked into another object that is then deleted.
   */
  get held(): number {
    return this.waiting.filter(({ prims }) => !prims.length || prims.some(prim => !prim.linkset?.dead)).length
  }

  /** Whether this hold takes a rez of `item`. */
  takes(item: string): boolean {
    if (this.filter === undefined) return true
    return typeof this.filter === 'string' ? this.filter === item : this.filter(item)
  }

  /** Keep a rez, or the scripts of `object`, until release; `place` lets it go through. */
  keep(place: () => void, object?: Linkset): void {
    this.waiting.push({ place, prims: object ? [...object.prims] : [] })
  }

  /**
   * End the hold and let the held rezzes go through now, in the order they were called: each
   * object turns up, or its scripts start, and their events come as time moves on.
   */
  release(): void {
    const list = holds.get(this.rezzer)
    if (list?.includes(this)) list.splice(list.indexOf(this), 1)
    for (const { place } of this.waiting.splice(0)) place()
  }
}

const holds = new WeakMap<Linkset, RezHold[]>()

export function holdRezzes(rezzer: Linkset, filter?: RezFilter, options?: RezHoldOptions): RezHold {
  const hold = new RezHold(rezzer, filter, options)
  const list = holds.get(rezzer) ?? []
  list.push(hold)
  holds.set(rezzer, list)
  return hold
}

/** The first hold on `rezzer` that takes a rez of `item`. */
export function rezHoldFor(rezzer: Linkset, item: string): RezHold | undefined {
  return holds.get(rezzer)?.find(hold => hold.takes(item))
}
