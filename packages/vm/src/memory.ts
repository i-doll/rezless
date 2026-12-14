import type { FunctionDeclaration, GlobalVariable, Statement } from '@rezless/parser'
import type { LslType, LslValue } from './values/types.js'
import { listElementTypes, listRoom, markStartingTexts, setListRoom, startingTextsOf } from './values/list-types.js'

/** Mono's default and largest script memory limit. */
const MAX_MEMORY = 65536

/** Memory a fresh script reports beyond its code. */
const SCRIPT_BASE = 292

const FRAME_BYTES = 46

const LIST_HEADER = 36

/** A fatal run-time error: the script reports it and halts. */
export class RuntimeError extends Error {
  reported = false

  /** What the prim says on DEBUG_CHANNEL after "Script run-time error". */
  get said(): string {
    return this.message
  }

  /** What the owner sees in its place. */
  get shown(): string {
    return this.said
  }
}

/** A fatal Stack-Heap Collision: the script ran out of memory. */
export class StackHeapCollision extends RuntimeError {
  constructor() {
    super('Stack-Heap Collision')
    this.name = 'StackHeapCollision'
  }
}

/**
 * A script's estimated memory use, modelled on Second Life's Mono numbers:
 * code in 512-byte blocks, globals, local strings and lists, and the deepest
 * call stack of the current event.
 */
export class Memory {
  limit = MAX_MEMORY
  used: number
  peak = 0
  profiling = false
  /** The lists the script's variables hold. */
  readonly lists = new Lists()
  private stack = 0
  private stackHighWater = 0

  constructor(
    code: number,
    private readonly enforced: boolean,
  ) {
    this.used = SCRIPT_BASE + code
  }

  /** Take `bytes` (or give them back when negative). Throws past the limit. */
  alloc(bytes: number): void {
    const used = this.used + bytes
    if (bytes > 0 && this.enforced && used > this.limit) throw new StackHeapCollision()
    this.used = used
    if (this.profiling && used > this.peak) this.peak = used
  }

  /** Enter a call frame. Stack memory stays at its high-water mark until the next event. */
  pushFrame(bytes: number): void {
    const stack = this.stack + bytes
    if (stack > this.stackHighWater) {
      this.alloc(stack - this.stackHighWater)
      this.stackHighWater = stack
    }
    this.stack = stack
  }

  popFrame(bytes: number): void {
    this.stack -= bytes
  }

  /** Drop the last event's stack. Throws if the script is already past its limit, as code alone can be. */
  startEvent(): void {
    this.releaseStack()
    if (this.enforced && this.used > this.limit) throw new StackHeapCollision()
  }

  releaseStack(): void {
    this.alloc(-this.stackHighWater)
    this.stackHighWater = 0
  }

  /** llSetMemoryLimit: accept a limit above current use, up to 64 KiB. */
  setLimit(limit: number): boolean {
    if (limit <= this.used || limit > MAX_MEMORY) return false
    this.limit = limit
    return true
  }

  /** A reset LSL script starts again at the default limit. */
  resetLimit() {
    this.limit = MAX_MEMORY
  }

  startProfiling(): void {
    this.profiling = true
    this.peak = this.used
  }
}

/**
 * Stack bytes of a call to `fn`: a fixed frame plus each parameter and local
 * at its type's size. Strings and lists are charged as values when they're
 * assigned, so they add nothing here.
 */
export function frameBytes(fn: FunctionDeclaration): number {
  let bytes = frames.get(fn)
  if (bytes === undefined) {
    bytes = fn.params.reduce((n, p) => n + slotBytes(p.typeName), FRAME_BYTES + localsIn(fn.body))
    frames.set(fn, bytes)
  }
  return bytes
}

const frames = new WeakMap<FunctionDeclaration, number>()

function slotBytes(type: string): number {
  switch (type) {
    case 'vector':
      return 12
    case 'rotation':
      return 16
    case 'string':
    case 'list':
      return 0
    default:
      return 4
  }
}

function localsIn(s: Statement): number {
  switch (s.kind) {
    case 'VariableDeclaration':
      return slotBytes(s.typeName)
    case 'BlockStatement':
      return s.body.reduce((n, b) => n + localsIn(b), 0)
    case 'IfStatement':
      return localsIn(s.consequent) + (s.alternate ? localsIn(s.alternate) : 0)
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'ForStatement':
      return localsIn(s.body)
    default:
      return 0
  }
}

/** Bytes a global variable holding `value` takes. For a list that is its reference: `Lists` counts the list. */
export function globalBytes(type: LslType, value: LslValue): number {
  switch (type) {
    case 'string':
      return stringBytes(value as string)
    // The wiki gives a key 102 bytes, but in-world probes found a global key's
    // content costs nothing, so a global key is only its reference.
    case 'vector':
      return 12
    case 'rotation':
      return 16
    default:
      return 4
  }
}

type List = ReadonlyArray<LslValue>

/** A list that variables hold. */
interface HeldList {
  /** How many variables hold it. */
  variables: number
  /** What it takes without the starting texts in it. */
  readonly bytes: number
  readonly startingTexts: ReadonlyArray<string>
}

/**
 * The lists a script's variables hold. Second Life counts a list once, however many globals and locals hold it, and a
 * text that a global's list started with once, in however many lists it stands.
 */
export class Lists {
  /** What all of them take. */
  bytes = 0
  private readonly held = new Map<List, HeldList>()
  /** How many places in these lists each starting text has. */
  private readonly places = new Map<string, number>()
  /** When a variable first held each list, by how many lists had come before it. */
  private readonly arrivals = new WeakMap<List, number>()
  private arrived = 0
  private arrivedBefore = 0
  /** Told each new list while a copy of the script catches up with a handler, and its number since the handler started. */
  onArrival: ((list: List, number: number) => void) | undefined

  /** A handler starts. A second run of it, for a copy of the script, comes to hold its lists in the same order. */
  handlerStarts(): void {
    this.arrivedBefore = this.arrived
  }

  /** The how-manieth new list since the handler started `list` was, from 0, or undefined if it wasn't one. */
  arrivalOf(list: List): number | undefined {
    const arrival = this.arrivals.get(list)
    return arrival === undefined || arrival < this.arrivedBefore ? undefined : arrival - this.arrivedBefore
  }

  /** Whether a variable holds `list`. */
  has(list: List): boolean {
    return this.held.has(list)
  }

  /** One variable more holds `list`. */
  add(list: List): void {
    const known = this.held.get(list)
    const types = listElementTypes(list)
    // A list the script made has element types and never changes. A test's own array may have, so it's counted again.
    if (known && types) {
      known.variables++
      return
    }
    if (!known && this.arrivalOf(list) === undefined) {
      this.arrivals.set(list, this.arrived++)
      this.onArrival?.(list, this.arrivalOf(list)!)
    }
    const starting = startingTextsOf(list)
    const startingTexts: string[] = []
    let bytes = LIST_HEADER + 4 * listRoom(list)
    for (let i = 0; i < list.length; i++) {
      const v = list[i]!
      if (typeof v === 'number') bytes += 12
      else if (starting?.[i]) startingTexts.push(v as string)
      else bytes += objectBytes(v, types?.[i])
    }
    this.held.set(list, { variables: (known?.variables ?? 0) + 1, bytes, startingTexts })
    this.bytes += bytes - (known?.bytes ?? 0)
    for (const text of startingTexts) {
      const places = this.places.get(text) ?? 0
      if (places === 0) this.bytes += objectBytes(text, 'string')
      this.places.set(text, places + 1)
    }
  }

  /** One variable less holds `list`. */
  drop(list: List): void {
    const known = this.held.get(list)!
    if (--known.variables > 0) return
    this.held.delete(list)
    this.bytes -= known.bytes
    for (const text of known.startingTexts) {
      const places = this.places.get(text)! - 1
      if (places > 0) this.places.set(text, places)
      else {
        this.places.delete(text)
        this.bytes -= objectBytes(text, 'string')
      }
    }
  }
}

/** The globals' fields in the script object take a multiple of 8 bytes in all: what is missing to one. */
export function fieldPadding(globals: ReadonlyArray<GlobalVariable>): number {
  return globals.filter((g) => g.typeName !== 'rotation').length % 2 === 1 ? 4 : 0
}

/** A reference to a string object: 4 + 14 + 2 bytes per UTF-16 unit. */
export function stringBytes(s: string): number {
  return 18 + 2 * s.length
}

/** What an element of a list that isn't a number takes besides its place, which takes 4. */
function objectBytes(v: Exclude<LslValue, number>, type: LslType | undefined): number {
  if (typeof v === 'string') return (type === 'key' ? 26 : 14) + 2 * v.length
  return 's' in v ? 24 : 20
}

/** Record that a global starts with `list`. */
export function startingList(list: List): List {
  markStartingTexts(list)
  setListRoom(list, roomFor(list.length, 4))
  return list
}

/** Record that the script wrote `list` out while it ran, as `[a, b, c]`. */
export function writtenList(list: List): List {
  setListRoom(list, roomFor(list.length, 1))
  return list
}

/**
 * How many items a list of `items` that was written out has room for. Mono's ArrayList doubles its room as it fills:
 * from 4 when it is filled from the front, as a global's starting list is, and from 1 when it is filled from the back,
 * as a list in an expression is.
 */
function roomFor(items: number, room: number): number {
  if (items === 0) return 0
  while (room < items) room *= 2
  return room
}
