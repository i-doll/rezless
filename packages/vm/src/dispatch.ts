import type { BuiltinImpl, CallContext, Run, ScriptState } from './runtime.js'
import type { LslValue } from './values/types.js'
import { defaultValueFor } from './values/types.js'
import { BUILTIN_SPECS } from './generated/functions.js'
import { waitFrames } from './clock.js'
import type { BuiltinSpec } from './generated/functions.js'
import { REAL_BUILTINS } from './builtins/index.js'
import type { Script } from './script.js'
import { own } from './own.js'
import { HaltSignal } from './builtins/object.js'
import { ScriptError } from './script-error.js'
import { listElementTypes, typedList } from './values/list-types.js'
import { boxedMap } from './values/nan.js'

/** Look up the generated spec for a function name, if any. */
export function specFor(name: string): BuiltinSpec | undefined {
  return own(BUILTIN_SPECS as Record<string, BuiltinSpec>, name)
}

export interface DispatchContext {
  readonly state: ScriptState
  readonly mocks: Readonly<Record<string, BuiltinImpl>>
  readonly script: Script
  /** Builtins the script's language answers itself, in place of rezless's. */
  readonly originals?: Readonly<Record<string, BuiltinImpl>> | undefined
}

/**
 * What the builtin calls of one handler run returned, in order. A copy of a script whose handler
 * is asleep runs the handler again from these, without calling anything, up to the same sleep.
 */
export interface Journal {
  readonly names: string[]
  readonly results: Array<LslValue | undefined>
  /** How many of `results` this run has passed. Fewer than all of them while a copy catches up. */
  replayed: number
  /** Told the number of each call that a copy passes while it catches up. */
  passed?: ((call: number) => void) | undefined
}

/**
 * Resolve and invoke an `ll*` function call.
 *
 * Resolution order: user mock > real built-in > generated stub > error.
 * Every successful call (including stubs) is appended to ScriptState.calls.
 * A builtin that sleeps or has a delay suspends the script after it returns.
 */
export function* callBuiltin(
  dctx: DispatchContext,
  name: string,
  args: ReadonlyArray<LslValue>,
  journal: Journal,
): Run<LslValue | undefined> {
  if (journal.replayed < journal.results.length) {
    // Only an array that a test changed in place while the handler slept can send the copy another way.
    if (journal.names[journal.replayed] !== name) {
      throw new Error(`cannot copy the sleeping handler: it called ${journal.names[journal.replayed]} where a second run calls ${name}`)
    }
    const result = journal.results[journal.replayed++]
    journal.passed?.(journal.replayed)
    // The handler being copied is asleep in the last call it made.
    if (journal.replayed === journal.results.length) yield { until: 0 }
    return result
  }
  journal.names.push(name)
  const { result: given, delayMs, busyMs } = invokeBuiltin(dctx, name, args)
  // In-world (main grid, Mono, 2026-12-14): a library function gives a new list, also when llListSort or llListRandomize
  // leaves the list as it was because the stride doesn't fit, and its texts are copies then. A mock can give back a
  // variable's list as well.
  const result = Array.isArray(given) && (args.includes(given) || dctx.state.memory.lists.has(given))
    ? typedList(boxedMap(given, (v: LslValue) => v), listElementTypes(given) ?? [])
    : given
  journal.results.push(result)
  journal.replayed++
  if (busyMs !== null) yield { until: dctx.state.clock.now + busyMs, busy: true }
  if (delayMs !== null) yield { until: dctx.state.clock.now + delayMs }
  return result
}

/**
 * Run a builtin now: its result, and how long the script must then sleep
 * (its own sleeps plus the function's forced delay, rounded up to whole
 * simulator frames), or null when it doesn't (a zero-length llSleep still
 * suspends). SLua's host returns the result first
 * and sleeps after; callBuiltin does both in order.
 */
export function invokeBuiltin(
  dctx: DispatchContext,
  name: string,
  args: ReadonlyArray<LslValue>,
): { result: LslValue | undefined; delayMs: number | null; busyMs: number | null } {
  const spec = specFor(name)
  const original = dctx.originals?.[name] ?? own(REAL_BUILTINS, name) ?? makeStub(dctx.script, name, spec)
  const impl = dctx.mocks[name] ?? original
  let sleptMs: number | null = null
  let busyMs: number | null = null
  const ctx: CallContext = {
    state: dctx.state,
    spec,
    script: dctx.script,
    prim: dctx.script.host,
    linkset: dctx.script.linkset,
    sleep: (ms) => {
      sleptMs = (sleptMs ?? 0) + ms
    },
    busy: (ms) => {
      busyMs = (busyMs ?? 0) + ms
    },
    callOriginal: (...given) => original(ctx, given.length > 0 ? given : args),
  }
  const dying = dctx.state.lifecycle.dying
  const removed = dctx.state.lifecycle.removed
  if (removed && name !== 'llOwnerSay') throw new HaltSignal()
  let result: LslValue | undefined
  try {
    result = impl(ctx, args)
  } catch (e) {
    if (!(e instanceof ScriptError)) throw e
    // A script that died or reset in its last call stops there all the same.
    if (dying || dctx.state.lifecycle.reset) throw new HaltSignal()
    // Each throw is a new error, even of an instance a test throws again.
    e.reported = false
    throw e
  }
  dctx.state.calls.push({ name, args, returned: result })
  if (dying || dctx.state.lifecycle.reset) throw new HaltSignal()
  // A call that moved the calling script away (a no-copy gift or load) leaves it nothing to sleep in.
  if (!removed && dctx.state.lifecycle.removed) return { result, delayMs: null, busyMs: null }
  const delayMs = spec ? spec.delay * 1000 : 0
  return { result, delayMs: sleptMs === null && delayMs === 0 ? null : waitFrames(dctx.state.clock.now + (busyMs ?? 0), dctx.script.runningSince ?? dctx.state.clock.now, (sleptMs ?? 0) + delayMs), busyMs }
}

function makeStub(script: Script, name: string, spec: BuiltinSpec | undefined): BuiltinImpl {
  if (!spec) {
    return () => {
      throw new Error(`LSL function '${name}' has no implementation (not in the LSL definitions; use script.mock to provide it)`)
    }
  }
  return () => {
    script.reportStub(name)
    return defaultValueFor(spec.returnType)
  }
}
