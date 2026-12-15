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
import { ownValue, withOwnObjects } from './values/list-types.js'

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
  if (journal.replayed < journal.results.length) return yield* replay(journal, name)
  journal.names.push(name)
  const { result: given, fresh, delayMs, busyMs } = invokeBuiltin(dctx, name, args)
  // In-world (main grid, Mono, 2026-12-14): a library function gives a new list, also when llListSort or llListRandomize
  // leaves the list as it was because the stride doesn't fit, and its texts are copies then. What a mock gives is copied too.
  // A list the function made gets vectors and rotations of its own (one alone becomes a new one in the interpreter).
  const result = fresh ? withOwnObjects(given as LslValue) : ownValue(given as LslValue)
  journal.results.push(result)
  journal.replayed++
  if (busyMs !== null) yield { until: dctx.state.clock.now + busyMs, busy: true }
  if (delayMs !== null) yield { until: dctx.state.clock.now + delayMs }
  return result
}

/** Suspend the script outside a call. The journal has that as a call, so a copy gets to the same place. */
export function* pause(journal: Journal, until: number): Run<void> {
  const name = 'a state change'
  if (journal.replayed < journal.results.length) yield* replay(journal, name)
  else {
    journal.names.push(name)
    journal.results.push(undefined)
    journal.replayed++
    yield { until }
  }
}

/** Pass the next call in the journal, for a copy that catches up. */
function* replay(journal: Journal, name: string): Run<LslValue | undefined> {
  // Only a list of the script's that a test changed in place can send the copy another way.
  if (journal.names[journal.replayed] !== name) {
    throw new Error(`cannot copy the sleeping handler: it called ${journal.names[journal.replayed]} where a second run calls ${name}`)
  }
  const result = journal.results[journal.replayed++]
  journal.passed?.(journal.replayed)
  // The handler being copied is asleep in the last call it made.
  if (journal.replayed === journal.results.length) yield { until: 0 }
  return result
}

/**
 * Run a builtin now: its result, whether rezless's own function made that
 * just now, and how long the script must then sleep
 * (its own sleeps plus the function's forced delay, rounded up to whole
 * simulator frames), or null when it doesn't (a zero-length llSleep still
 * suspends). SLua's host returns the result first
 * and sleeps after; callBuiltin does both in order.
 */
export function invokeBuiltin(
  dctx: DispatchContext,
  name: string,
  args: ReadonlyArray<LslValue>,
): { result: LslValue | undefined; fresh: boolean; delayMs: number | null; busyMs: number | null } {
  const spec = specFor(name)
  const original = dctx.originals?.[name] ?? own(REAL_BUILTINS, name) ?? makeStub(dctx.script, name, spec)
  const mock = dctx.mocks[name]
  // What rezless's own function made, called by the script or by a mock. It can also hand back what it was given.
  const made = new Set<LslValue | undefined>()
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
    callOriginal: (...given) => {
      const passed = given.length > 0 ? given : args
      const result = original(ctx, passed)
      if (!passed.includes(result as LslValue)) made.add(result)
      return result
    },
  }
  const dying = dctx.state.lifecycle.dying
  const removed = dctx.state.lifecycle.removed
  if (removed && name !== 'llOwnerSay') throw new HaltSignal()
  let result: LslValue | undefined
  try {
    result = mock ? mock(ctx, args) : ctx.callOriginal()
  } catch (e) {
    if (!(e instanceof ScriptError)) throw e
    // A script that died or reset in its last call stops there all the same.
    if (dying || dctx.state.lifecycle.reset) throw new HaltSignal()
    // Each throw is a new error, even of an instance a test throws again.
    e.reported = false
    throw e
  }
  const fresh = made.has(result)
  dctx.state.calls.push({ name, args, returned: result })
  if (dying || dctx.state.lifecycle.reset) throw new HaltSignal()
  // A call that moved the calling script away (a no-copy gift or load) leaves it nothing to sleep in.
  if (!removed && dctx.state.lifecycle.removed) return { result, fresh, delayMs: null, busyMs: null }
  const delayMs = spec ? spec.delay * 1000 : 0
  return { result, fresh, delayMs: sleptMs === null && delayMs === 0 ? null : waitFrames(dctx.state.clock.now + (busyMs ?? 0), dctx.script.runningSince ?? dctx.state.clock.now, (sleptMs ?? 0) + delayMs), busyMs }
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
