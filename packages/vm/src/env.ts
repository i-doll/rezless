import type { EvalResult, LslType, LslValue } from './values/types.js'
import { defaultEvalFor, toFloat32 } from './values/types.js'
import { coerce } from './values/coerce.js'
import type { Memory } from './memory.js'
import { globalBytes, stringBytes } from './memory.js'

interface Slot {
  type: LslType
  value: EvalResult
  bytes: number
  /** A function or event handler parameter. */
  param?: boolean
}

/** What a variable holds before its declaration and after its scope. */
const NOTHING: EvalResult = { type: 'void', value: 0 }

/**
 * Lexical environment with a single parent pointer. The interpreter pushes
 * a new env when entering a block / handler and discards on exit. Globals
 * live at the bottom of the chain and persist for the lifetime of the script.
 */
export class Env {
  private readonly slots = new Map<string, Slot>()

  /**
   * `memory` (inherited by child scopes) is charged for the variables this
   * scope holds: every global, and the strings and lists among locals. Call
   * frames pay for the rest of a local's stack space.
   */
  constructor(
    private readonly parent: Env | null = null,
    private readonly memory: Memory | null = null,
    private readonly global = memory !== null,
  ) {
    // One store per function or handler call, shared by its nested scopes.
    this.lastValues = parent && !parent.global ? parent.lastValues : new WeakMap()
  }

  /**
   * The value each local declaration last held during this call, keyed by
   * its declaration. SLua keeps a local in one register for the whole call,
   * so a jump that skips the declaration finds this value there.
   */
  private readonly lastValues: WeakMap<object, EvalResult>

  /** The value the local declared by `decl` last held in this call, if any. */
  lastValue(decl: object): EvalResult | undefined {
    return this.lastValues.get(decl)
  }

  /** Record `name`'s current value as the last value of the local declared by `decl`. */
  saveLastValue(decl: object, name: string): void {
    this.lastValues.set(decl, this.get(name))
  }

  /** Declare a new variable in the current scope. Coerces init to declared type. */
  declare(name: string, type: LslType, init?: EvalResult, param = false): void {
    if (this.slots.has(name)) {
      throw new Error(`variable '${name}' already declared in this scope`)
    }
    const slot: Slot = param ? { type, value: NOTHING, bytes: 0, param } : { type, value: NOTHING, bytes: 0 }
    this.store(slot, init ? stored(coerce(init, type)) : uninitialized(type))
    this.slots.set(name, slot)
  }

  /**
   * Declare-or-reset: like `declare`, but if `name` already exists in this
   * scope, overwrite its value (and type) instead of throwing. Used by the
   * interpreter when a backward `jump` re-executes a VariableDeclaration —
   * the slot already exists from the first pass and the declaration is
   * effectively a re-initialization. The execBlock pre-scan still catches
   * real source-level duplicate declarations.
   */
  declareOrReset(name: string, type: LslType, init?: EvalResult): void {
    const slot = this.slots.get(name)
    if (slot) {
      slot.type = type
      this.store(slot, init ? stored(coerce(init, type)) : uninitialized(type))
      return
    }
    this.declare(name, type, init)
  }

  /** Get a variable's current value. Walks up the parent chain. */
  get(name: string): EvalResult {
    const found = this.find(name)
    if (!found) throw new Error(`undefined variable '${name}'`)
    return found[1].value
  }

  /**
   * Assign to an existing variable, coerced to its declared type, and return
   * the assignment's value. A float is stored as float32, but as in Mono an
   * assignment to a local yields the unrounded value; one to a global yields
   * the stored value.
   */
  set(name: string, value: EvalResult): EvalResult {
    const found = this.find(name)
    if (!found) throw new Error(`undefined variable '${name}'`)
    const [env, slot] = found
    const coerced = coerce(value, slot.type)
    env.store(slot, stored(coerced))
    return env.global ? slot.value : coerced
  }

  /** Have this scope's variables hold `values`, in the order of their declarations, as one change of the memory. */
  restore(values: ReadonlyArray<EvalResult>): void {
    let bytes = 0
    let i = 0
    for (const slot of this.slots.values()) bytes += this.change(slot, values[i++]!)
    this.memory?.alloc(bytes)
  }

  /** Whether `name` is a global, a parameter or a local, or undefined if it isn't declared. */
  scopeOf(name: string): 'global' | 'param' | 'local' | undefined {
    const found = this.find(name)
    if (!found) return undefined
    const [env, slot] = found
    return env.global ? 'global' : slot.param ? 'param' : 'local'
  }

  hasOwn(name: string): boolean {
    return this.slots.has(name)
  }

  /** Drop every slot in *this* scope and give back its memory; doesn't touch the parent chain. */
  clear(): void {
    let bytes = 0
    for (const slot of this.slots.values()) bytes += this.change(slot, NOTHING)
    this.memory?.alloc(bytes)
    this.slots.clear()
  }

  /** Open a child scope for locals. */
  push(): Env {
    return new Env(this, this.memory, false)
  }

  private store(slot: Slot, value: EvalResult): void {
    const { memory } = this
    const old = slot.value
    const bytes = this.change(slot, value)
    try {
      memory?.alloc(bytes)
    } catch (e) {
      // After a collision the variable still holds what it held, and what that takes is the same again, unless it's a
      // test's own array that the test has changed.
      memory!.used += bytes + this.change(slot, old)
      throw e
    }
  }

  /** Have `slot` hold `value`, and return how many more bytes that takes, for the caller to charge. */
  private change(slot: Slot, value: EvalResult): number {
    const old = slot.value
    let more = 0
    if (this.memory) {
      const { lists } = this.memory
      const before = slot.bytes + lists.bytes
      const bytes = this.bytesFor(value)
      if (value.type === 'list') lists.add(value.value as ReadonlyArray<LslValue>)
      if (old.type === 'list') lists.drop(old.value as ReadonlyArray<LslValue>)
      slot.bytes = bytes
      more = bytes + lists.bytes - before
    }
    slot.value = value
    return more
  }

  /** What a variable holding `value` takes, for a list without the list itself. A text counts for each variable. */
  private bytesFor({ type, value }: EvalResult): number {
    if (type === 'void') return 0
    if (this.global) return globalBytes(type, value)
    if (type === 'string') return stringBytes(value as string)
    return type === 'list' ? 4 : 0
  }

  private find(name: string): [Env, Slot] | null {
    for (let env: Env | null = this; env; env = env.parent) {
      const slot = env.slots.get(name)
      if (slot) return [env, slot]
    }
    return null
  }
}

/** `value` as a variable holds it: a float rounds to float32. */
export function stored(value: EvalResult): EvalResult {
  return value.type === 'float' ? { type: 'float', value: toFloat32(value.value as number) } : value
}

/** A declared variable's starting value: as for its type, except a key starts as "", not NULL_KEY. */
function uninitialized(type: LslType): EvalResult {
  return type === 'key' ? { type, value: '' } : defaultEvalFor(type)
}
