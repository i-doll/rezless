/**
 * Tiny seeded PRNG (mulberry32) — small, fast, deterministic.
 * Used for `llFrand`, `llGenerateKey`, and any other LSL function whose
 * output we want to be repeatable across test runs.
 */
export class Mulberry32 {
  private state: number | undefined

  /** A function seed is read at the first draw. */
  constructor(private readonly seed: number | (() => number)) {}

  /** Next float in [0, 1). */
  next(): number {
    // Coerce to uint32 in case caller passed a negative number / float.
    this.state ??= ((typeof this.seed === 'function' ? this.seed() : this.seed) | 0) >>> 0 || 1
    this.state = (this.state + 0x6d2b79f5) | 0
    let t = this.state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** Float in [0, max). */
  nextFloat(max: number): number {
    return this.next() * max
  }

  /** Integer in [0, max). */
  nextInt(max: number): number {
    return Math.floor(this.nextFloat(max))
  }
}

/** A seed hashed (FNV-1a) from `text`, so each distinct text gets its own repeatable sequence. */
export function seedFrom(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}
