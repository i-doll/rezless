import type { BuiltinImpl, CallContext } from '../runtime.js'
import { requestKey } from '../keys.js'
import { InventoryType } from '../inventory.js'
import { NULL_KEY } from '../values/types.js'

/**
 * A pending dataserver request. LSL has a small zoo of llRequest*
 * functions that each return a key and later fire the `dataserver` event
 * with the result. We model them all the same way: capture the request,
 * generate a key, expose for tests to respond to via Script.respondToDataserver.
 */
export interface DataserverRequestEntry {
  readonly key: string
  /** "agent_data", "inventory_data", "simulator_data", … — origin builtin name. */
  readonly source: string
  /** Raw arguments captured for assertion convenience. */
  readonly args: ReadonlyArray<unknown>
  fulfilled: boolean
}

export function nextDataserverKey(ctx: CallContext): string {
  ctx.state.dataserverKeyCounter += 1
  return requestKey(ctx, 'dataserver', ctx.state.dataserverKeyCounter)
}

function record(
  ctx: CallContext,
  source: string,
  args: ReadonlyArray<unknown>,
): string {
  const key = nextDataserverKey(ctx)
  ctx.state.dataserverRequests.push({ key, source, args, fulfilled: false })
  return key
}

const DATA_ONLINE = 1
/** How long after the call an online-status reply comes: 0.13-0.18 s in SL. */
const ONLINE_REPLY_MS = 150

/**
 * llRequestAgentData(key id, integer data) → request key. DATA_ONLINE about an avatar the
 * world has logged off or back on is answered "0" or "1"; every other request waits for the test.
 */
export const llRequestAgentData: BuiltinImpl = (ctx, args) => {
  const key = record(ctx, 'agent_data', [args[0], args[1]])
  const online = args[1] === DATA_ONLINE ? ctx.linkset.world?.avatarOnline(args[0] as string) : undefined
  if (online === undefined) return key
  ctx.state.dataserverRequests.at(-1)!.fulfilled = true
  const payload = { queryid: key, data: online ? '1' : '0' }
  const at = ctx.state.clock.now + ONLINE_REPLY_MS
  for (const s of ctx.prim.scripts) ctx.state.clock.scheduleOn(s, at, 'dataserver', payload)
  return key
}

/** llRequestInventoryData(string name) → request key, or NULL_KEY unless a landmark in the prim has that name */
export const llRequestInventoryData: BuiltinImpl = (ctx, args) =>
  ctx.prim.inventory.some(item => item.name === args[0] && item.type === InventoryType.LANDMARK)
    ? record(ctx, 'inventory_data', [args[0]])
    : NULL_KEY

/** llRequestSimulatorData(string region, integer data) → request key */
export const llRequestSimulatorData: BuiltinImpl = (ctx, args) =>
  record(ctx, 'simulator_data', [args[0], args[1]])

/** llRequestUsername(key id) → request key */
export const llRequestUsername: BuiltinImpl = (ctx, args) =>
  record(ctx, 'username', [args[0]])

/** llRequestDisplayName(key id) → request key */
export const llRequestDisplayName: BuiltinImpl = (ctx, args) =>
  record(ctx, 'display_name', [args[0]])
