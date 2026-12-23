/**
 * Runs an SLua script in SLua's own VM, compiled to WebAssembly
 * (wasm/slua.wasm, built by scripts/build-slua-wasm.sh from
 * native/slua-bridge.cpp). One instance per script.
 *
 * The VM calls back into rezless for every `ll.*` / `llcompat.*` function
 * SLua doesn't implement itself, for the clock, for LLTimers' timer and for
 * event handler registration. `ll.*` calls are translated as SLua's native
 * `ll` table does: 0-based index arguments and results become 1-based
 * (-1 becomes nil), boolean-like results become booleans, keys become uuids
 * and lists become tables. `llcompat.*` keeps LSL's values, except that an
 * asset a list result names by key is a uuid there too.
 */
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { LslType, LslValue, Rotation, Vector } from '../values/types.js'
import { isRotation, toFloat32Value, toInt32 } from '../values/types.js'
import { listElementTypes, luaResultKind, markLuaList, typedList } from '../values/list-types.js'
import type { LuaKind } from '../values/list-types.js'
import { boxedArray } from '../values/nan.js'
import { BUILTIN_SPECS } from '../generated/functions.js'
import type { BuiltinSpec } from '../generated/functions.js'
import { EVENT_SPECS } from '../generated/events.js'
import type { EventSpec } from '../generated/events.js'
import type { EvalResult } from '../values/types.js'
import type { Suspension } from '../runtime.js'
import { own } from '../own.js'
import { RuntimeError } from '../memory.js'
import { ScriptError } from '../script-error.js'
import { isKey } from '../builtins/viewer.js'

/** What the engine needs from the script hosting it. */
export interface SluaHost {
  /**
   * Run builtin `name` with LSL arguments now: its result, how long the script
   * must then stay busy and then sleep (null for not at all). Throws to stop the
   * script (llDie, llResetScript, a crash). `passed` is the arguments as the
   * script wrote them, its 1-based indexes unconverted, for the call log.
   */
  call(name: string, args: LslValue[], passed: LslValue[]): { value: LslValue | undefined; delayMs: number | null; busyMs: number | null }
  /** Virtual time in milliseconds. */
  now(): number
  /** The script's clock in seconds (since it started or reset): ll.GetTime, os.clock, LLTimers. */
  clock(): number
  /** Unix time in seconds, for os.time. */
  unixTime(): number
  /** LLTimers' timer: seconds until the next `timer` event, 0 to stop. */
  setTimer(seconds: number): void
  /** Text from Lua's print(). */
  print(text: string): void
  /** Whether llGetTexture(face) answered with the name of a texture item the script's prim holds. */
  faceTextureIsItem(face: number): boolean
  /** Whether a test mocks builtin `name`. */
  mocked(name: string): boolean
  /** The script's last LLEvents handler for `event` was removed. */
  unhandled(event: string): void
}

/** A script that failed to compile. */
export class SluaCompileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SluaCompileError'
  }
}

/** A run-time error raised inside the VM: the script crashes, as in SL. */
export class SluaRuntimeError extends RuntimeError {
  /** Luau's traceback of the failed thread, for an error raised with a string. */
  readonly trace: string
  /** Whether the script ran out of memory, rather than raised an error that says so. */
  readonly outOfMemory: boolean

  constructor(message: string, trace = '', outOfMemory = false) {
    super(message)
    this.name = 'SluaRuntimeError'
    this.trace = trace
    this.outOfMemory = outOfMemory
  }

  // Listeners hear one of three texts, not the Lua message. The VM words an
  // error value that isn't a string as "error object is a <type> value".
  override get said(): string {
    if (this.outOfMemory) return 'not enough memory'
    return this.message.startsWith('error object is a ') ? 'Unknown runtime error' : 'runtime error'
  }

  // The owner sees the Lua message and the traceback of an error raised with a string.
  override get shown(): string {
    return this.trace ? `${this.message}\n${this.trace}` : this.said
  }
}

/** A list item of a table an SLua script wrote for an `ll` call: a global's name, a number or boolean, a string, or something else. */
export type SluaTableItem = { readonly c: string; readonly line: number } | { readonly n: number } | { readonly s: 1 } | null

/** An `ll` call an SLua script writes, with the list items of each argument that is a table it can follow (else null). */
export interface SluaRuleListCall {
  readonly fn: string
  readonly args: ReadonlyArray<ReadonlyArray<SluaTableItem> | null>
}

/** One coverage plan entry from the instrumenter. */
interface PlanEntryBase {
  readonly id: number
  readonly line: number
  readonly col: number
  readonly kind: string
}

/** One counter the instrumentation added: a statement, a branch (with whether it has an else) or a function. */
export type SluaPlanEntry =
  | (PlanEntryBase & { readonly t: 's' })
  | (PlanEntryBase & { readonly t: 'b'; readonly else: boolean })
  | (PlanEntryBase & { readonly t: 'f'; readonly name: string })

const enum Status {
  Ok = 0,
  Yield = 1,
  OutOfMemory = 4,
  Break = 6,
}

const enum T {
  Nil = 0,
  Boolean = 1,
  Number = 2,
  Integer = 3,
  String = 4,
  Vector = 5,
  Quaternion = 6,
  Uuid = 7,
  Table = 8,
  Function = 9,
}

/** The parts of the WebAssembly API used here (this package's TS lib has no DOM types). */
interface WasmMemory {
  readonly buffer: ArrayBuffer
}
interface WasmApi {
  Exception: abstract new (...args: never[]) => object
  Module: new (bytes: Uint8Array) => object
  Instance: new (module: object, imports: Record<string, Record<string, unknown>>) => { readonly exports: object }
}
const wasm = (globalThis as unknown as { WebAssembly: WasmApi }).WebAssembly

const RZ_ERROR = -2
const RZ_KILL = -3
const RZ_NATIVE = -4
const RZ_RETHROW = -5
const RZ_RETHROW_MEMORY = -6

/** An error SLua's own function raised under a mock's callOriginal, raised again in the script unless the mock catches it. */
class SluaFunctionError extends Error {}

interface Exports {
  memory: WasmMemory
  _initialize(): void
  rz_new(): number
  rz_add_ll(s: number, name: number, fn: number, mode: number): void
  rz_load(s: number, name: number, source: number, len: number, flags: number): number
  rz_event_thread(s: number, event: number): number
  rz_main_thread(s: number): number
  rz_instance_thread(s: number): number
  rz_resume(s: number, t: number, nargs: number): number
  rz_mark_raise(s: number, id: number): void
  rz_raised(s: number): number
  rz_string(s: number): number
  rz_string_len(s: number): number
  rz_trace(s: number): number
  rz_trace_len(s: number): number
  rz_used_memory(s: number): number
  rz_plan(s: number): number
  rz_plan_len(s: number): number
  rz_rule_lists(s: number): number
  rz_rule_lists_len(s: number): number
  rz_hits(s: number, kind: number): number
  rz_request_break(s: number): void
  rz_set_memory_limit(s: number, limit: number): void
  rz_set_random_seed(s: number, seed: number): void
  rz_profile(s: number, on: number): void
  rz_peak_memory(s: number): number
  rz_isnumber(L: number, i: number): number
  rz_typename(s: number, L: number, i: number): void
  rz_gettop(L: number): number
  rz_settop(L: number, top: number): void
  rz_type(L: number, i: number): number
  rz_tonumber(L: number, i: number): number
  rz_toboolean(L: number, i: number): number
  rz_tostring(s: number, L: number, i: number): void
  rz_tovector(L: number, i: number): number
  rz_toquaternion(L: number, i: number): number
  rz_objlen(L: number, i: number): number
  rz_rawgeti(L: number, i: number, n: number): void
  rz_pop(L: number, n: number): void
  rz_call_native(s: number, L: number, nargs: number): number
  rz_pushvalue(L: number, i: number): void
  rz_pushnil(L: number): void
  rz_pushboolean(L: number, b: number): void
  rz_pushnumber(L: number, n: number): void
  rz_pushstring(L: number, s: number, len: number): void
  rz_pushuuid(L: number, s: number, len: number): void
  rz_pushvector(L: number, x: number, y: number, z: number): void
  rz_pushquaternion(L: number, x: number, y: number, z: number, w: number): void
  rz_newtable(L: number, n: number): void
  rz_rawseti(L: number, i: number, n: number): void
  rz_getglobal(s: number, name: number): void
  rz_setglobal(s: number, name: number): void
  rz_buffer(size: number): number
}

/** What Second Life calls every script's chunk, in error positions and `debug.info`. */
const CHUNK_NAME = 'lua_script'
const COMPILE_ERROR_CHUNK = /^lua_script(?=:)/

let module: object | null = null

function wasmModule(): object {
  module ??= new wasm.Module(readFileSync(new URL('../../wasm/slua.wasm', import.meta.url)))
  return module
}

/** A VM's memory: the bytes up to its last page that isn't all zero, and its whole length. */
interface Image {
  readonly bytes: Uint8Array
  readonly length: number
}

/** A VM set up with every `ll` function, before it compiles a source. */
interface SetUp extends Image {
  readonly s: number
  /** Where the VM keeps the clock readings it took while it was set up (its garbage collector's), by the index of a float64. */
  readonly clockReadings: ReadonlyArray<number>
}

/** What compiling a source with given settings left: how the VM's memory then differed from its set-up, or the compile error. */
type SavedStart =
  | {
      readonly length: number
      /** The pages that differ from the set-up's, as runs of bytes by where they start. */
      readonly changes: ReadonlyArray<readonly [number, Uint8Array]>
      /** Where the VM keeps clock readings it took while it was set up and compiled, by the index of a float64. */
      readonly clockReadings: ReadonlyArray<number>
      readonly plan: ReadonlyArray<SluaPlanEntry>
      readonly ruleListCalls: ReadonlyArray<SluaRuleListCall>
      /** About how much the plan and rule lists take. */
      readonly listBytes: number
    }
  | { readonly error: string }

const WASM_PAGE = 65536
const PAGE = 4096
const ZERO_PAGE = new Uint8Array(WASM_PAGE)

/**
 * What SLua's clock (lua_clock, seconds) reads for a host time in nanoseconds: Emscripten's
 * clock_gettime splits it into seconds and nanoseconds and emscripten_get_now makes
 * milliseconds of them, in this order of double operations.
 */
function vmClock(ns: bigint): number {
  const ms = Number(ns / 1_000_000_000n) * 1000 + Number(ns % 1_000_000_000n) / 1000000
  return ms * 1e-3
}

/**
 * SLua's garbage collector only times intervals of a millisecond or more, and the first
 * cycle after a VM starts times the interval since 0, so a VM that starts before the
 * clock reads a millisecond paces that cycle differently. Each case compiles at its own
 * fixed time; a script started from a saved copy then gets its own time back where the
 * VM keeps the readings it took while it compiled.
 */
const GC_SHORTEST = 1e-3
const COMPILE_TIMES = [123_457n, 1_234_567_890_123_456_789n] as const

/**
 * What each source compiled into, by source and settings, so the next engine with the
 * same ones starts from a copy. The least recently used go first once they take more
 * than `maxBytes`, which also counts the VM set-up they were compiled on, kept once for
 * each compile time.
 */
class SavedStarts {
  maxBytes = 64 * 2 ** 20
  /** How many sources were compiled rather than started from a saved copy. */
  compiles = 0
  private used = 0
  private readonly entries = new Map<string, SavedStart>()
  private readonly setUpsByTime = new Map<bigint, SetUp>()

  get bytes(): number {
    return this.used
  }

  setUp(compileTime: bigint): SetUp | undefined {
    return this.setUpsByTime.get(compileTime)
  }

  addSetUp(compileTime: bigint, setUp: SetUp): void {
    this.setUpsByTime.set(compileTime, setUp)
    this.used += setUp.bytes.byteLength
  }

  get(key: string): SavedStart | undefined {
    const saved = this.entries.get(key)
    if (saved) {
      this.entries.delete(key)
      this.entries.set(key, saved)
    }
    return saved
  }

  set(key: string, saved: SavedStart): void {
    this.entries.set(key, saved)
    this.used += savedBytes(key, saved)
    for (const [k, v] of this.entries) {
      if (this.used <= this.maxBytes) break
      this.entries.delete(k)
      this.used -= savedBytes(k, v)
    }
  }

  clear(): void {
    this.entries.clear()
    this.setUpsByTime.clear()
    this.used = 0
    this.compiles = 0
  }
}

/** About how much an entry takes, its key (which holds the source) included. */
function savedBytes(key: string, saved: SavedStart): number {
  const kept = 'error' in saved ? saved.error.length * 2 : saved.listBytes + saved.changes.reduce((n, [, bytes]) => n + bytes.byteLength, 0)
  return key.length * 2 + kept
}

export const savedStarts = new SavedStarts()

function image(memory: ArrayBuffer): Image {
  let end = memory.byteLength
  while (end > 0 && Buffer.from(memory, end - WASM_PAGE, WASM_PAGE).equals(ZERO_PAGE)) end -= WASM_PAGE
  return { bytes: new Uint8Array(memory.slice(0, end)), length: memory.byteLength }
}

/** Make a newly initialized VM's memory `from` with `changes`, `length` bytes long. */
function restore(memory: WasmMemory & { grow(pages: number): number }, from: Image, length = from.length, changes: ReadonlyArray<readonly [number, Uint8Array]> = []): void {
  const initial = memory.buffer.byteLength
  if (length > initial) memory.grow(Math.ceil((length - initial) / WASM_PAGE))
  const mem = new Uint8Array(memory.buffer)
  mem.set(from.bytes)
  mem.fill(0, from.bytes.byteLength, initial)
  for (const [at, bytes] of changes) mem.set(bytes, at)
}

/** The pages of `memory` that differ from `from`'s, as runs of bytes. */
function changesFrom(memory: ArrayBuffer, from: Image): Array<readonly [number, Uint8Array]> {
  const mem = Buffer.from(memory)
  const was = Buffer.from(from.bytes.buffer, from.bytes.byteOffset, from.bytes.byteLength)
  const changes: Array<readonly [number, Uint8Array]> = []
  let start = -1
  for (let at = 0; at <= mem.length; at += PAGE) {
    const changed = at < mem.length && (at < was.length ? mem.compare(was, at, at + PAGE, at, at + PAGE) : mem.compare(ZERO_PAGE, 0, PAGE, at, at + PAGE)) !== 0
    if (changed && start < 0) start = at
    else if (!changed && start >= 0) {
      changes.push([start, new Uint8Array(memory.slice(start, at))])
      start = -1
    }
  }
  return changes
}

/** Where `memory` holds the float64 `value`, by index. */
function float64sOf(memory: Uint8Array, value: number): number[] {
  const all = new Float64Array(memory.buffer, memory.byteOffset, memory.byteLength / 8)
  const found: number[] = []
  for (let i = 0; i < all.length; i++) if (all[i] === value) found.push(i)
  return found
}

/** Every LSL function rezless can answer, by index. */
const LL_FUNCTIONS: ReadonlyArray<BuiltinSpec> = Object.values(BUILTIN_SPECS as Record<string, BuiltinSpec>)

/**
 * How rz_add_ll registers a function: in `ll` and `llcompat` (keeping SLua's
 * own implementation where it has one, or replacing it), in `llcompat` alone,
 * or in both with SLua's own implementation answering unless a test mocks it.
 */
const enum Register {
  Both = 0,
  Replace = 1,
  CompatOnly = 2,
  Wrap = 3,
}

/**
 * SLua's own versions of these that rezless answers instead. ll.Pow, ll.Atan2 and ll.Acos differ from Second
 * Life's: ll.Pow and ll.Atan2 keep results below the smallest normal float, and ll.Acos keeps a NaN's sign.
 * ll.GetTime comes through rezless so that a test's mock of llGetTime answers it; unmocked, it reads the clock as SLua does.
 */
const REPLACED = new Set(['llPow', 'llAtan2', 'llAcos', 'llGetTime'])

/** SLua's own list functions: they answer as SLua does and log no call, unless a test mocks them. */
export const WRAPPED: ReadonlySet<string> = new Set([
  'llGetListLength',
  'llDumpList2String',
  'llList2String',
  'llList2Integer',
  'llList2Float',
  'llList2Key',
  'llList2Vector',
  'llList2Rot',
  'llGetListEntryType',
  'llList2List',
  'llDeleteSubList',
  'llListInsertList',
  'llListReplaceList',
])

interface WrappedCall {
  readonly L: number
  readonly spec: BuiltinSpec
  readonly compat: boolean
  readonly nargs: number
  /**
   * What SLua's function gave each time it ran: an answer, as the mock got it and a copy to tell
   * whether the mock changed it, or an error. Each one's Lua value is in a table at stack slot
   * nargs + 1, at its 1-based place here.
   */
  readonly results: NativeResult[]
}

type NativeResult =
  | { readonly value: LslValue | undefined; readonly copy: LslValue | undefined }
  | { readonly error: SluaFunctionError; readonly memory: boolean }

/** Which of SLua's answers a mock returned unchanged, or -1. */
function ownAnswer(call: WrappedCall, value: LslValue | undefined): number {
  return call.results.findIndex((r) => 'value' in r && r.value === value && isDeepStrictEqual(value, r.copy))
}

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder()

export class SluaEngine {
  private readonly x: Exports
  private readonly s: number
  /** Sleep the script owes (ms), taken at its next break or when the code finishes. */
  private sleepMs: number | null = null
  /** Busy time the script owes (ms), taken before its sleep. */
  private busyMs: number | null = null
  /** Why an ll call stopped the script, rethrown once the VM has unwound. */
  private pendingThrow: unknown = null
  /** The ScriptErrors mocks raised as Lua errors in this VM, by the id the VM knows each by; the script can keep one and raise it again later. */
  private raised: ScriptError[] = []
  /** The wrapped ll call the host is answering, for a mock's callOriginal, and the last answer SLua's own function gave it. */
  private wrappedCall: WrappedCall | null = null
  /** Whether the script's top level has run. */
  started = false
  /** Threads being run (more than one when an ll call fires an event into the script). */
  private depth = 0
  private readonly handlerCounts = new Map<string, number>()
  readonly plan: ReadonlyArray<SluaPlanEntry>
  /** The tables the script writes for its `ll` calls, when the engine was asked to find them. */
  readonly ruleListCalls: ReadonlyArray<SluaRuleListCall>
  private readonly hitLengths: readonly [number, number, number]
  /** The time every clock reads while the VM compiles (ns), in place of the world's. */
  private compileTime: bigint | null = null

  constructor(
    private readonly host: SluaHost,
    name: string,
    source: string,
    coverage: boolean,
    private memoryLimit = 0,
    findRuleLists = false,
  ) {
    let x!: Exports
    const view = () => new DataView(x.memory.buffer)
    const instance = new wasm.Instance(wasmModule(), {
      rezless: {
        rz_call: (L: number, fn: number, compat: number, nargs: number) => this.call(L, fn, compat !== 0, nargs),
        rz_clock: () => this.host.clock(),
        rz_set_timer: (seconds: number) => this.host.setTimer(seconds),
        rz_event_registered: (ptr: number, len: number, registered: number) => {
          const event = this.readUtf8(ptr, len)
          // SLua refuses a handler for an event the host doesn't deliver.
          if (!supportedEvent(event)) return 0
          const before = this.handlerCounts.get(event) ?? 0
          this.handlerCounts.set(event, Math.max(0, before + (registered ? 1 : -1)))
          if (before === 1 && !registered) this.host.unhandled(event)
          return 1
        },
        rz_print: (ptr: number, len: number) => this.host.print(this.readUtf8(ptr, len)),
      },
      wasi_snapshot_preview1: {
        clock_time_get: (_id: number, _precision: bigint, out: number) => {
          view().setBigUint64(out, this.compileTime ?? BigInt(Math.round(this.host.unixTime() * 1e9)), true)
          return 0
        },
        /* istanbul ignore next -- the VM never exits */
        proc_exit: (code: number) => {
          throw new Error(`SLua VM exited (${code})`)
        },
        /* istanbul ignore next -- the VM writes nothing to stdout or stderr: print is redirected */
        fd_write: (_fd: number, iovs: number, count: number, written: number) => {
          let total = 0
          for (let i = 0; i < count; i++) total += view().getUint32(iovs + i * 8 + 4, true)
          view().setUint32(written, total, true)
          return 0
        },
        /* istanbul ignore next -- the VM opens no files: builtins are embedded */
        fd_close: () => 0,
        /* istanbul ignore next -- the VM opens no files: builtins are embedded */
        fd_seek: () => 70,
        /* istanbul ignore next -- the VM opens no files: builtins are embedded */
        fd_read: () => 8,
        environ_sizes_get: (count: number, size: number) => {
          view().setUint32(count, 0, true)
          view().setUint32(size, 0, true)
          return 0
        },
        environ_get: () => 0,
      },
      env: { emscripten_notify_memory_growth: () => {} },
    })
    x = instance.exports as unknown as Exports
    this.x = x
    x._initialize()
    this.hitLengths = [0, 0, 0]
    // Every clock reads the world's time while a VM starts, and the time stays put meanwhile.
    // The VM reads it as unsigned, so a time before 1970 wraps around.
    const started = BigInt.asUintN(64, BigInt(Math.round(host.unixTime() * 1e9)))
    const compileTime = COMPILE_TIMES[vmClock(started) < GC_SHORTEST ? 0 : 1]
    const key = `${compileTime}:${coverage ? 1 : 0}${findRuleLists ? 1 : 0}${memoryLimit}\n${source}`
    let saved = savedStarts.get(key)
    if (!saved) {
      savedStarts.compiles++
      saved = this.compile(compileTime, source, coverage, memoryLimit, findRuleLists)
      savedStarts.set(key, saved)
    } else if (!('error' in saved)) {
      restore(x.memory as WasmMemory & { grow(pages: number): number }, savedStarts.setUp(compileTime)!, saved.length, saved.changes)
    }
    if (!('error' in saved)) {
      const view = new Float64Array(x.memory.buffer)
      for (const at of saved.clockReadings) view[at] = vmClock(started)
    }
    // A script never sees its own compile error, so this one names the file.
    if ('error' in saved) throw new SluaCompileError(saved.error.replace(COMPILE_ERROR_CHUNK, () => name))
    this.s = savedStarts.setUp(compileTime)!.s
    this.plan = saved.plan
    this.ruleListCalls = saved.ruleListCalls
    this.hitLengths = [
      this.plan.filter((p) => p.t === 's').length,
      this.plan.filter((p) => p.t === 'b').length * 2,
      this.plan.filter((p) => p.t === 'f').length,
    ]
  }

  /** Compile `source` in this engine's memory on the set-up for `compileTime`, setting the VM up first if there is none yet. */
  private compile(compileTime: bigint, source: string, coverage: boolean, memoryLimit: number, findRuleLists: boolean): SavedStart {
    const x = this.x
    this.compileTime = compileTime
    try {
      let setUp = savedStarts.setUp(compileTime)
      if (setUp) restore(x.memory as WasmMemory & { grow(pages: number): number }, setUp)
      else {
        const s = x.rz_new()
        // The functions SLua took out of `ll` are still in `llcompat`.
        LL_FUNCTIONS.forEach((spec, fn) =>
          x.rz_add_ll(
            s,
            this.cString(spec.name.slice(2)),
            fn,
            spec.slua?.removed
              ? Register.CompatOnly
              : REPLACED.has(spec.name)
                ? Register.Replace
                : WRAPPED.has(spec.name)
                  ? Register.Wrap
                  : Register.Both,
          ),
        )
        const setUpImage = image(x.memory.buffer)
        setUp = { ...setUpImage, s, clockReadings: float64sOf(setUpImage.bytes, vmClock(compileTime)) }
        savedStarts.addSetUp(compileTime, setUp)
      }
      const s = setUp.s
      if (memoryLimit > 0) x.rz_set_memory_limit(s, memoryLimit)
      // Source and name share one buffer: source, NUL, name, NUL.
      const bytes = utf8.encode(source)
      const nameBytes = utf8.encode(CHUNK_NAME)
      const sourcePtr = x.rz_buffer(bytes.length + nameBytes.length + 2)
      const namePtr = sourcePtr + bytes.length + 1
      const mem = new Uint8Array(x.memory.buffer)
      mem.set(bytes, sourcePtr)
      mem[sourcePtr + bytes.length] = 0
      mem.set(nameBytes, namePtr)
      mem[namePtr + nameBytes.length] = 0
      if (x.rz_load(s, namePtr, sourcePtr, bytes.length, (coverage ? 1 : 0) | (findRuleLists ? 2 : 0)) !== 0) {
        return { error: this.readUtf8(x.rz_string(s), x.rz_string_len(s)) }
      }
      const readings = new Float64Array(x.memory.buffer)
      const rules = findRuleLists ? this.readUtf8(x.rz_rule_lists(s), x.rz_rule_lists_len(s)) : '[]'
      const plan = coverage ? this.readUtf8(x.rz_plan(s), x.rz_plan_len(s)) : '[]'
      return {
        // Taken before the script's top level runs.
        length: x.memory.buffer.byteLength,
        changes: changesFrom(x.memory.buffer, setUp),
        // Compiling takes more readings in the same places; anything else in their place keeps its value.
        clockReadings: setUp.clockReadings.filter((at) => readings[at] === vmClock(compileTime)),
        ruleListCalls: JSON.parse(rules) as SluaRuleListCall[],
        plan: JSON.parse(plan) as SluaPlanEntry[],
        listBytes: (rules.length + plan.length) * 2,
      }
    } finally {
      this.compileTime = null
    }
  }

  /** Run the script's main chunk, as a script starts. */
  *start(): Generator<Suspension, void, unknown> {
    this.started = true
    // SLua's host enforces this on allocation; rezless refuses scripts exceeding the limit upfront.
    if (this.memoryLimit > 0 && this.usedMemory() > this.memoryLimit) throw new SluaRuntimeError('not enough memory', '', true)
    yield* this.run(this.x.rz_main_thread(this.s), 0)
  }

  /** Deliver an LSL event (arguments as the LSL interpreter binds them) to LLEvents' handlers. */
  *dispatch(event: string, args: ReadonlyArray<EvalResult>): Generator<Suspension, void, unknown> {
    const spec = own(EVENT_SPECS as Record<string, EventSpec>, event)
    const L = this.x.rz_event_thread(this.s, this.cString(event))
    const boolParams = new Set(spec?.slua?.boolParams ?? [])
    const stringParams = new Set(spec?.slua?.stringParams ?? [])
    args.forEach((a, i) => {
      if (boolParams.has(i)) this.x.rz_pushboolean(L, (a.value as number) !== 0 ? 1 : 0)
      else if (stringParams.has(i)) this.pushString(L, a.value as string)
      else this.push(L, a.value, a.type, false)
    })
    yield* this.run(L, 2 + args.length)
  }

  /** Whether any LLEvents handler (LLTimers' included) listens for `event`. */
  handles(event: string): boolean {
    return (this.handlerCounts.get(event) ?? 0) > 0
  }

  /**
   * Become a copy of `from` (globals, upvalues, tables, coroutines, LLEvents, LLTimers),
   * resetting coverage counters and returning a runner to resume the asleep thread.
   */
  adopt(from: SluaEngine): () => Generator<Suspension, void, unknown> {
    const memory = this.x.memory as WasmMemory & { grow(pages: number): number }
    const missing = from.x.memory.buffer.byteLength - memory.buffer.byteLength
    if (missing > 0) memory.grow(missing / 65536)
    new Uint8Array(memory.buffer).set(new Uint8Array(from.x.memory.buffer))
    this.started = from.started
    this.raised = [...from.raised]
    this.handlerCounts.clear()
    for (const [event, count] of from.handlerCounts) this.handlerCounts.set(event, count)
    for (const kind of [0, 1, 2] as const) this.hitView(kind).fill(0)
    return () => this.run(this.x.rz_main_thread(this.s), 0)
  }

  /** The script's global `name` as an LSL value, or undefined if it is nil or not convertible. */
  global(name: string): LslValue | undefined {
    const L = this.x.rz_instance_thread(this.s)
    this.x.rz_getglobal(this.s, this.cString(name))
    try {
      return this.read(L, -1)?.value
    } finally {
      this.x.rz_pop(L, 1)
    }
  }

  setGlobal(name: string, value: LslValue, type: LslType): void {
    const L = this.x.rz_instance_thread(this.s)
    this.push(L, value, type, false)
    this.x.rz_setglobal(this.s, this.cString(name))
  }

  /** Bytes the script's own objects and bytecode take, as SLua counts them. */
  usedMemory(): number {
    return this.x.rz_used_memory(this.s)
  }

  /** Move the limit of a script whose memory is enforced. */
  setMemoryLimit(limit: number): void {
    if (this.memoryLimit === 0) return
    this.memoryLimit = limit
    this.x.rz_set_memory_limit(this.s, limit)
  }

  /** Seed math.random. */
  seedRandom(seed: number) {
    this.x.rz_set_random_seed(this.s, seed)
  }

  /** Start (from what the script uses now) or stop tracking its peak memory. */
  profileMemory(on: boolean): void {
    this.x.rz_profile(this.s, on ? 1 : 0)
  }

  peakMemory(): number {
    return this.x.rz_peak_memory(this.s)
  }

  private hitView(kind: 0 | 1 | 2): Int32Array {
    return new Int32Array(this.x.memory.buffer, this.x.rz_hits(this.s, kind), this.hitLengths[kind])
  }

  /** Coverage counts, by plan id: statements, [true, false] per branch, functions. */
  hits(): { statements: Int32Array; branches: Int32Array; functions: Int32Array } {
    return {
      statements: this.hitView(0).slice(),
      branches: this.hitView(1).slice(),
      functions: this.hitView(2).slice(),
    }
  }

  /** Whether the script is in the middle of running. */
  get running(): boolean {
    return this.depth > 0
  }

  /**
   * Run a thread to completion; sleeps are taken when the script breaks at a yieldable
   * point or finishes, and stops unwind the VM with an uncatchable error before rethrowing.
   */
  private *run(L: number, nargs: number): Generator<Suspension, void, unknown> {
    this.depth++
    try {
      let status = this.x.rz_resume(this.s, L, nargs)
      for (;;) {
        if (this.pendingThrow !== null) {
          const e = this.pendingThrow
          this.pendingThrow = null
          this.sleepMs = this.busyMs = null
          throw e
        }
        if (status === Status.Break) {
          yield* this.sleep()
          status = this.x.rz_resume(this.s, L, 0)
          continue
        }
        if (status === Status.Yield) {
          // Top-level coroutine.yield() resumes immediately and discards yielded values.
          this.x.rz_pop(L, this.x.rz_gettop(L))
          status = this.x.rz_resume(this.s, L, 0)
          continue
        }
        break
      }
      if (status !== Status.Ok) {
        const error = new SluaRuntimeError(this.scratch(), this.trace(), status === Status.OutOfMemory)
        // The uncaught error is one a mock raised, or the script raised it again.
        const raised = this.raised[this.x.rz_raised(this.s)]
        if (raised) error.cause = raised
        throw error
      }
      // A sleep the script never reached a yieldable point for.
      yield* this.sleep()
    } finally {
      this.depth--
    }
  }

  private *sleep(): Generator<Suspension, void, unknown> {
    const busy = this.busyMs
    this.busyMs = null
    if (busy !== null) yield { until: this.host.now() + busy, busy: true }
    if (this.sleepMs === null) return
    const ms = this.sleepMs
    this.sleepMs = null
    yield { until: this.host.now() + ms }
  }

  /** An `ll.*` / `llcompat.*` call from the VM. */
  private call(L: number, fn: number, compat: boolean, nargs: number): number {
    const spec = LL_FUNCTIONS[fn]!
    const wrapped = WRAPPED.has(spec.name)
    if (wrapped && !this.host.mocked(spec.name)) return RZ_NATIVE
    const read = this.readArgs(L, spec, compat, nargs)
    // SLua's own function raises its own error for arguments it refuses; a mock can't take a list LSL can't hold.
    if (wrapped && typeof read === 'string' && !read.startsWith('invalid argument #-1')) return RZ_NATIVE
    if (typeof read === 'string') {
      this.pushString(L, read)
      return RZ_ERROR
    }
    const { args, passed } = read
    let result: { value: LslValue | undefined; delayMs: number | null; busyMs: number | null }
    const outer = this.wrappedCall
    const wrappedCall: WrappedCall | null = wrapped ? { L, spec, compat, nargs, results: [] } : null
    this.wrappedCall = wrappedCall
    try {
      result = this.host.call(spec.name, args, passed)
    } catch (e) {
      // The VM ran out of memory under callOriginal: the error unwinds the VM as it does in SLua.
      if (e instanceof wasm.Exception) throw e
      // SLua's own error goes on as SLua raised it, its text and position as in a direct call.
      const failed = wrappedCall?.results.findIndex((r) => 'error' in r && r.error === e) ?? -1
      if (failed >= 0) {
        this.x.rz_rawgeti(L, nargs + 1, failed + 1)
        return (wrappedCall!.results[failed] as { memory: boolean }).memory ? RZ_RETHROW_MEMORY : RZ_RETHROW
      }
      if (e instanceof ScriptError) {
        this.x.rz_mark_raise(this.s, this.raised.push(e) - 1)
        this.pushString(L, e.message)
        return RZ_ERROR
      }
      // Script control flow (llDie, llResetScript, crashes) and harness errors.
      this.pendingThrow = e
      return RZ_KILL
    } finally {
      this.wrappedCall = outer
    }
    if (result.busyMs !== null) this.busyMs = (this.busyMs ?? 0) + result.busyMs
    if (result.delayMs !== null) this.sleepMs = (this.sleepMs ?? 0) + result.delayMs
    if (result.delayMs !== null || result.busyMs !== null) this.x.rz_request_break(this.s)
    // A mock that returns SLua's own answer returns it as SLua gave it.
    const own = wrappedCall ? ownAnswer(wrappedCall, result.value) : -1
    if (own >= 0) {
      this.x.rz_rawgeti(L, nargs + 1, own + 1)
      return 1
    }
    return this.pushResult(L, spec, compat, args, result.value)
  }

  /** Whether `value` is an answer SLua's own function gave the wrapped call the host is answering, unchanged. */
  isOwnAnswer(value: LslValue | undefined): boolean {
    return this.wrappedCall !== null && ownAnswer(this.wrappedCall, value) >= 0
  }

  /**
   * In a mock of one of SLua's own list functions: what runs SLua's function
   * for this call, with the call's own arguments, or with `given` as a script
   * would pass them.
   */
  nativeCaller(): (given?: ReadonlyArray<LslValue>) => LslValue | undefined {
    const call = this.wrappedCall
    return (given) => this.callNative(call, given)
  }

  private callNative(call: WrappedCall | null, given?: ReadonlyArray<LslValue>): LslValue | undefined {
    if (!call || call !== this.wrappedCall) throw new Error("ctx.callOriginal can only run SLua's own function while its mock answers the call")
    const { L, spec, compat } = call
    const x = this.x
    // What SLua's function gives is kept in a table above the call's arguments.
    const store = call.nargs + 1
    if (call.results.length === 0) {
      x.rz_settop(L, call.nargs)
      x.rz_newtable(L, 0)
    }
    x.rz_settop(L, store)
    const wanted = spec.params.length
    if (given) {
      const indexParams = new Set(compat ? [] : (spec.slua?.indexParams ?? []))
      spec.params.slice(0, given.length).forEach((p, i) => {
        const v = given[i]!
        this.push(L, indexParams.has(i) && (v as number) >= 0 ? (v as number) + 1 : v, p.type, compat)
      })
    } else {
      // SLua's function ignores arguments past its own.
      for (let i = 1; i <= wanted; i++) x.rz_pushvalue(L, i)
    }
    const status = x.rz_call_native(this.s, L, given ? Math.min(given.length, wanted) : wanted)
    if (status !== Status.Ok) {
      const error = new SluaFunctionError(this.scratch())
      call.results.push({ error, memory: status === Status.OutOfMemory })
      x.rz_rawseti(L, store, call.results.length)
      throw error
    }
    const value = this.read(L, -1)?.value
    call.results.push({ value, copy: this.read(L, -1)?.value })
    x.rz_rawseti(L, store, call.results.length)
    return value
  }

  /**
   * The call's arguments as the LSL function takes them and as the script
   * passed them, or the error SLua raises: the count is checked first (extra
   * arguments are ignored), then each argument's type from the left, then for
   * a 0 index.
   */
  private readArgs(L: number, spec: BuiltinSpec, compat: boolean, nargs: number): { args: LslValue[]; passed: LslValue[] } | string {
    const indexParams = new Set(spec.slua?.indexParams ?? [])
    const name = spec.name.slice(2)
    const wanted = spec.params.length
    if (nargs < wanted) {
      // The ones standing in for SLua's own word it as SLua does.
      if (REPLACED.has(spec.name)) return `missing argument #${nargs + 1} to '${name}' (${EXPECTED[spec.params[nargs]!.type]!} expected)`
      return `Fewer arguments than expected, ${nargs} < ${wanted}`
    }
    const args: LslValue[] = []
    for (const [i, p] of spec.params.entries()) {
      const slot = i + 1
      // An integer parameter takes a boolean, except a 1-based index or an index SLua's own function reads.
      const value = this.readArg(L, slot, p.type, (compat && !WRAPPED.has(spec.name)) || !indexParams.has(i))
      if (value === undefined) {
        if (p.type === 'list') return `invalid argument #${slot} to '${name}' (expected a table)`
        this.x.rz_typename(this.s, L, slot)
        const got = this.scratch()
        return `invalid argument #${slot} to '${name}' (${EXPECTED[p.type]!} expected, got ${got})`
      }
      if (typeof value === 'object' && 'error' in value) return `invalid argument #-1 to '${name}' (${value.error})`
      args.push(value)
    }
    if (compat) return { args, passed: args }
    const passed = indexParams.size ? [...args] : args
    for (const i of indexParams) {
      const n = args[i] as number
      if (n === 0) return 'passed 0 when a 1-based index was expected'
      if (n >= 1) args[i] = n - 1
    }
    return { args, passed }
  }

  /**
   * Argument `slot` as LSL parameter type `type` takes it (numbers from
   * numeric strings, strings from uuids), undefined if it is the wrong type,
   * or an error for a list holding something LSL can't.
   */
  private readArg(
    L: number,
    slot: number,
    type: LslType,
    takesBoolean: boolean,
  ): LslValue | { error: string } | undefined {
    const x = this.x
    const t = x.rz_type(L, slot)
    const numeric = t === T.Number || t === T.Integer || (t === T.String && x.rz_isnumber(L, slot) !== 0)
    switch (type) {
      case 'integer':
        if (takesBoolean && t === T.Boolean) return x.rz_toboolean(L, slot)
        if (!numeric) return undefined
        return takesBoolean ? integerArgument(x.rz_tonumber(L, slot)) : indexArgument(x.rz_tonumber(L, slot))
      case 'float':
        return numeric ? x.rz_tonumber(L, slot) : undefined
      case 'string':
      case 'key':
        return t === T.String || t === T.Uuid ? this.readString(L, slot) : undefined
      case 'list':
        return t === T.Table ? this.readList(L, slot) : undefined
      default: {
        const want = type === 'vector' ? T.Vector : T.Quaternion
        return t === want ? this.readElement(L, slot)!.value : undefined
      }
    }
  }

  /** A table as an LSL list, as measured for the functions rezless answers. */
  private readList(L: number, slot: number): LslValue | { error: string } {
    const x = this.x
    const n = x.rz_objlen(L, slot)
    const values = boxedArray<LslValue>()
    const types: LslType[] = []
    const kinds: LuaKind[] = []
    for (let k = 1; k <= n; k++) {
      x.rz_rawgeti(L, slot, k)
      const t = x.rz_type(L, -1)
      const hole = t === T.Nil
      const el = this.readElement(L, -1)
      x.rz_pop(L, 1)
      if (hole) return { error: "Can't have undefined in an argument" }
      if (!el) return { error: "Don't know how to decode this" }
      kinds.push(t === T.Number ? 'number' : t === T.Boolean ? 'boolean' : undefined)
      if (el.type === 'float' && isInt32(el.value as number)) {
        // A whole number that fits an LSL integer is sent as one.
        values.push((el.value as number) | 0)
        types.push('integer')
        continue
      }
      // LSL floats are 32-bit.
      values.push(toFloat32Value(el.value, el.type))
      types.push(el.type)
    }
    return markLuaList(typedList(values, types), kinds)
  }

  private pushResult(L: number, spec: BuiltinSpec, compat: boolean, args: LslValue[], value: LslValue | undefined): number {
    if (spec.returnType === 'void') return 0
    const v = value!
    const integer = spec.returnType === 'integer'
    if (!compat && integer && spec.slua?.returnIndex) {
      const n = v as number
      if (n === -1) this.x.rz_pushnil(L)
      else this.x.rz_pushnumber(L, n >= 0 ? n + 1 : n)
      return 1
    }
    if (!compat && integer && spec.slua?.returnBool) {
      this.x.rz_pushboolean(L, (v as number) !== 0 ? 1 : 0)
      return 1
    }
    // Each [line, column, length] match comes back with a 1-based line and column.
    if (!compat && spec.name === 'llFindNotecardTextSync') {
      this.push(L, (v as LslValue[]).map((x, i) => (typeof x === 'number' && i % 3 < 2 ? x + 1 : x)), 'list', compat)
      return 1
    }
    // The texture a face holds by key comes back as a uuid; an item's name stays a string, key-like or not.
    if (spec.name === 'llGetTexture' && isKey(v as string) && !this.host.faceTextureIsItem(args[0] as number)) this.push(L, (v as string).toLowerCase(), 'key', compat)
    else this.push(L, v, spec.returnType, compat)
    return 1
  }

  /** The value at stack slot `i` as an LSL value: a table as a list of its LSL elements. */
  private read(L: number, i: number): EvalResult | undefined {
    if (this.x.rz_type(L, i) !== T.Table) return this.readElement(L, i)
    const n = this.x.rz_objlen(L, i)
    const values: LslValue[] = []
    const types: LslType[] = []
    for (let k = 1; k <= n; k++) {
      this.x.rz_rawgeti(L, i, k)
      const el = this.readElement(L, -1)
      this.x.rz_pop(L, 1)
      if (!el) continue
      values.push(el.value)
      types.push(el.type)
    }
    return { type: 'list', value: typedList(values, types) }
  }

  /** A value LSL lists can hold, or undefined (nil, tables, functions and the rest). */
  private readElement(L: number, i: number): EvalResult | undefined {
    const x = this.x
    const t = x.rz_type(L, i)
    switch (t) {
      case T.Boolean:
        return { type: 'integer', value: x.rz_toboolean(L, i) }
      case T.Integer:
        return { type: 'integer', value: toInt32(x.rz_tonumber(L, i)) }
      case T.Number:
        return { type: 'float', value: x.rz_tonumber(L, i) }
      case T.String:
      case T.Uuid:
        return { type: t === T.String ? 'string' : 'key', value: this.readString(L, i) }
      case T.Vector: {
        const p = x.rz_tovector(L, i)
        const f = new Float32Array(x.memory.buffer, p, 3)
        return { type: 'vector', value: { x: f[0]!, y: f[1]!, z: f[2]! } }
      }
      case T.Quaternion: {
        const p = x.rz_toquaternion(L, i)
        const f = new Float32Array(x.memory.buffer, p, 4)
        return { type: 'rotation', value: { x: f[0]!, y: f[1]!, z: f[2]!, s: f[3]! } }
      }
      default:
        return undefined
    }
  }

  /** Push an LSL value as SLua represents it: keys as uuids, lists as tables. */
  private push(L: number, value: LslValue, type: LslType, compat: boolean): void {
    const x = this.x
    switch (type) {
      case 'integer':
      case 'float':
        x.rz_pushnumber(L, value as number)
        return
      case 'string':
        this.pushString(L, value as string)
        return
      case 'key': {
        const [p, len] = this.writeUtf8(value as string)
        x.rz_pushuuid(L, p, len)
        return
      }
      case 'vector': {
        const v = value as Vector
        x.rz_pushvector(L, v.x, v.y, v.z)
        return
      }
      case 'rotation': {
        const r = value as Rotation
        x.rz_pushquaternion(L, r.x, r.y, r.z, r.s)
        return
      }
      case 'list': {
        const list = value as ReadonlyArray<LslValue>
        const types = listElementTypes(list)
        x.rz_newtable(L, list.length)
        list.forEach((el, k) => {
          const kind = luaResultKind(list, k)
          if (kind === 'boolean' && !compat) x.rz_pushboolean(L, el !== 0 ? 1 : 0)
          else if (kind === 'uuid' && typeof el === 'string' && isKey(el)) this.push(L, el.toLowerCase(), 'key', compat)
          else if ((kind === 'uuid' || kind === 'string') && typeof el === 'string') this.pushString(L, el)
          else this.push(L, el, types?.[k] ?? inferType(el), compat)
          x.rz_rawseti(L, -2, k + 1)
        })
        return
      }
      /* istanbul ignore next -- only 'void' is left, and void results push nothing */
      default:
        x.rz_pushnil(L)
    }
  }

  private writeUtf8(s: string, nul = false): [number, number] {
    const bytes = utf8.encode(s)
    const p = this.x.rz_buffer(bytes.length)
    const mem = new Uint8Array(this.x.memory.buffer)
    mem.set(bytes, p)
    if (nul) mem[p + bytes.length] = 0
    return [p, bytes.length]
  }

  private pushString(L: number, s: string): void {
    const [p, len] = this.writeUtf8(s)
    this.x.rz_pushstring(L, p, len)
  }

  private cString(s: string): number {
    return this.writeUtf8(s, true)[0]
  }

  private readString(L: number, i: number): string {
    this.x.rz_tostring(this.s, L, i)
    return this.scratch()
  }

  private readUtf8(ptr: number, len: number): string {
    return fromUtf8.decode(new Uint8Array(this.x.memory.buffer, ptr, len))
  }

  private scratch(): string {
    return this.readUtf8(this.x.rz_string(this.s), this.x.rz_string_len(this.s))
  }

  private trace(): string {
    return this.readUtf8(this.x.rz_trace(this.s), this.x.rz_trace_len(this.s))
  }
}

/** Whether SLua delivers `event` to LLEvents handlers. */
function supportedEvent(event: string): boolean {
  const spec = own(EVENT_SPECS as Record<string, EventSpec>, event)
  return spec !== undefined && !spec.slua?.removed
}

/** What an error message calls each LSL parameter type. */
const EXPECTED: Partial<Record<LslType, string>> = {
  integer: 'number',
  float: 'number',
  string: 'string',
  key: 'uuid',
  vector: 'vector',
  rotation: 'quaternion',
}

/**
 * A Lua number as an integer parameter reads it: cut to a whole number of
 * 64 bits, of which the low 32 are kept. A number that doesn't fit 64 bits
 * (or isn't one) is 0.
 */
function integerArgument(n: number): number {
  return Math.abs(n) < 2 ** 63 ? toInt32(Math.trunc(n)) : 0
}

/** A Lua number as a 1-based index in `ll` reads it: one that doesn't fit 32 bits is the lowest integer. */
function indexArgument(n: number): number {
  const whole = Math.trunc(n)
  return whole >= -0x80000000 && whole <= 0x7fffffff ? whole : -0x80000000
}

/** Whether a Lua number is whole and fits an LSL integer. */
function isInt32(n: number): boolean {
  return Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff
}

/** The type of an untyped list element (from a mock). Lists don't nest, so the rest are vectors. */
function inferType(v: LslValue): LslType {
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'float'
  if (typeof v === 'string') return 'string'
  return isRotation(v) ? 'rotation' : 'vector'
}
