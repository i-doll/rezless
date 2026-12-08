import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { LslValue, Vector } from '../values/types.js'
import { truncateUtf8 } from '../values/utf8.js'
import type { Linkset } from '../linkset.js'
import type { EnvironmentAsset } from '../world.js'
import { sayError } from './debug.js'
import { getOrInit, isKey, isNonNullKey, sameKey } from './helpers.js'
import { WindowThrottle } from '../throttle.js'

export { isKey }

/** Requests made by the script. Floater requests include the simulator's rejection code. */
export type ViewerRequest =
  | { readonly kind: 'loadURL'; readonly agent: string; readonly message: string; readonly url: string }
  | { readonly kind: 'mapDestination'; readonly agent: string; readonly region: string; readonly position: Vector; readonly lookAt: Vector }
  | { readonly kind: 'mapBeacon'; readonly agent: string; readonly region: string; readonly position: Vector; readonly options: ReadonlyArray<LslValue> }
  | { readonly kind: 'openFloater'; readonly agent: string; readonly floater: string; readonly url: string; readonly params: ReadonlyArray<LslValue>; readonly result: number }
  | { readonly kind: 'agentEnvironment'; readonly agent: string; readonly transition: number; readonly params: ReadonlyArray<LslValue> }
  | { readonly kind: 'replaceAgentEnvironment'; readonly agent: string; readonly transition: number; readonly environment: string; readonly asset?: EnvironmentAsset }

const regions = new WeakMap<object, Map<string | undefined, Map<string, boolean>>>()

/** Region-presence overrides supplied by tests, shared by scripts in that region. */
export function agentPresence(linkset: Linkset): Map<string, boolean> {
  const regionsForClock = getOrInit(regions, linkset.clock, () => new Map())
  return getOrInit(regionsForClock, linkset.region, () => new Map())
}

export function isAgentInRegion(ctx: CallContext, agent: string): boolean {
  agent = agent.toLowerCase()
  if (!isNonNullKey(agent)) return false
  const explicit = ctx.state.agentPresence.get(agent)
  if (explicit !== undefined) return explicit
  const avatar = ctx.linkset.world?.avatars.find(a => sameKey(a.key, agent))
  if (avatar) return avatar.region === ctx.linkset.region
  if (agent === ctx.linkset.owner.toLowerCase()) return true
  return ctx.state.detectedStack.at(-1)?.entries.some(e => sameKey(e.key, agent) && ((e.type ?? 1) & 1) !== 0) ?? false
}

export const llLoadURL: BuiltinImpl = (ctx, args) => {
  const agent = (args[0] as string).toLowerCase()
  const message = truncateUtf8(args[1] as string, 255)
  const url = truncateUtf8(args[2] as string, 255)
  if (!isAgentInRegion(ctx, agent)) sayError(ctx, 'llLoadURL - cannot find avatar')
  else if (!url.startsWith('http://') && !url.startsWith('https://')) sayError(ctx, 'llLoadURL - invalid or unsupported scheme.')
  else ctx.state.viewerRequests.push({ kind: 'loadURL', agent, message, url })
  return undefined
}

const mapClicks = new WeakMap<object, WeakSet<object>>()

// Attachments target the owner unless someone else clicked; rezzed objects target the clicker once per touch event data.
function mapAgent(ctx: CallContext): string | undefined {
  const owner = ctx.linkset.owner.toLowerCase()
  const detected = ctx.state.detectedStack.at(-1)
  const touch = detected?.event?.startsWith('touch') ? detected : undefined
  const toucher = touch && (touch.entries[0]?.key ?? owner).toLowerCase()
  if (ctx.linkset.attachment) return toucher === undefined || toucher === owner ? owner : undefined
  if (!touch) return undefined
  const shown = getOrInit(mapClicks, ctx.state, () => new WeakSet())
  const data = touch.entries[0]
  if (!data || shown.has(data)) return undefined
  shown.add(data)
  return toucher
}

const MAP_THROTTLED = 'Too many llMapDestination() function calls; halted until average falls.'
const mapThrottles = new WeakMap<object, Map<string, WindowThrottle>>()

// Limit: 4 maps/beacons per avatar per region over 4 s sliding windows (refused calls consume the click's slot;
// per-region budgets reset on arrival; clickers who leave the region still get maps in their new region).
function mapShown(ctx: CallContext): string | undefined {
  const agent = mapAgent(ctx)
  if (agent === undefined) return undefined
  const online = ctx.linkset.world?.avatars.some(a => sameKey(a.key, agent)) || isAgentInRegion(ctx, agent)
  if (!online) return undefined
  const byAgent = getOrInit(mapThrottles, ctx.linkset.clock, () => new Map())
  const throttle = getOrInit(byAgent, `${ctx.linkset.region ?? ''}\n${agent}`, () => new WindowThrottle(4_000, 4))
  if (throttle.take(ctx.state.clock.now) === 'open') return agent
  sayError(ctx, MAP_THROTTLED)
  return undefined
}

export const llMapDestination: BuiltinImpl = (ctx, args) => {
  const agent = mapShown(ctx)
  if (agent !== undefined) ctx.state.viewerRequests.push({
    kind: 'mapDestination', agent, region: args[0] as string,
    position: { ...args[1] as Vector }, lookAt: { ...args[2] as Vector },
  })
  return undefined
}

export const llMapBeacon: BuiltinImpl = (ctx, args) => {
  const agent = mapShown(ctx)
  const options = args[2] as ReadonlyArray<LslValue>
  if (agent !== undefined) ctx.state.viewerRequests.push({
    kind: 'mapBeacon', agent, region: args[0] as string,
    position: { ...args[1] as Vector }, options: [...options],
  })
  return undefined
}

/** Linden-owned privileged experiences cannot be represented by the current Experience fixture. */
export const llOpenFloater: BuiltinImpl = (ctx, args) => {
  const result = -1
  ctx.state.viewerRequests.push({ kind: 'openFloater', agent: ctx.linkset.owner,
    floater: args[0] as string, url: args[1] as string, params: [...args[2] as ReadonlyArray<LslValue>], result })
  return result
}
