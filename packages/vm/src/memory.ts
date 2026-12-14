import type { FunctionDeclaration, GlobalVariable, Statement } from '@rezless/parser'
import type { LslType, LslValue } from './values/types.js'
import { listElementTypes } from './values/list-types.js'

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
  /** Bytes held by local variables. */
  locals = 0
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

  allocLocal(bytes: number): void {
    this.alloc(bytes)
    this.locals += bytes
  }

  /** Free every local allocated since `locals` read `mark`. */
  releaseLocals(mark: number): void {
    this.alloc(mark - this.locals)
    this.locals = mark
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

/** Bytes a global variable holding `value` takes. */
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
    case 'list': {
      const list = value as ReadonlyArray<LslValue>
      return listBytes(list) + (writtenOut.has(list) ? spareBytes(list.length, 1) : 0)
    }
    default:
      return 4
  }
}

/**
 * Bytes a global takes as the script starts. `counted` holds the lists and the strings in lists counted so far: a
 * list another global started with counts once, and so does a string, however many of the starting lists it is in.
 */
export function startingBytes(type: LslType, value: LslValue, counted: Set<unknown>): number {
  if (type !== 'list') return globalBytes(type, value)
  const list = value as ReadonlyArray<LslValue>
  if (counted.has(list)) return 4
  counted.add(list)
  let bytes = listBytes(list) + spareBytes(list.length, 4)
  const types = listElementTypes(list)
  list.forEach((v, i) => {
    if (typeof v !== 'string' || types?.[i] === 'key') return
    if (counted.has(v)) bytes -= stringBytes(v) - 4
    counted.add(v)
  })
  return bytes
}

/** The globals' fields in the script object take a multiple of 8 bytes in all: what is missing to one. */
export function fieldPadding(globals: ReadonlyArray<GlobalVariable>): number {
  return globals.filter((g) => g.typeName !== 'rotation').length % 2 === 1 ? 4 : 0
}

/** A reference to a string object: 4 + 14 + 2 bytes per UTF-16 unit. */
export function stringBytes(s: string): number {
  return 18 + 2 * s.length
}

/** Lists the script wrote out while it ran, as `[a, b, c]`. */
const writtenOut = new WeakSet<ReadonlyArray<LslValue>>()

/** Record that the script wrote `list` out. */
export function writeOut(list: ReadonlyArray<LslValue>): ReadonlyArray<LslValue> {
  writtenOut.add(list)
  return list
}

/**
 * Bytes of the room a list that was written out has beyond its `items`, 4 for each item more. Mono's ArrayList doubles
 * its room as it fills: from 4 when it is filled from the front, as a global's starting list is, and from 1 when it is
 * filled from the back, as a list in an expression is.
 */
function spareBytes(items: number, room: number): number {
  if (items === 0) return 0
  while (room < items) room *= 2
  return 4 * (room - items)
}

export function listBytes(list: ReadonlyArray<LslValue>): number {
  const types = listElementTypes(list)
  let bytes = 4 + LIST_HEADER
  for (let i = 0; i < list.length; i++) {
    const v = list[i]!
    if (typeof v === 'number') bytes += 16
    else if (typeof v === 'string') bytes += types?.[i] === 'key' ? 30 + 2 * v.length : stringBytes(v)
    else bytes += 's' in v ? 28 : 24
  }
  return bytes
}
