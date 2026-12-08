import type { CallContext } from '../runtime.js'
import { DEBUG_CHANNEL } from '../generated/constants.js'
import { isPrim, type Link } from '../linkset.js'
import { formatG } from '../prim-params.js'
import { WindowThrottle } from '../throttle.js'
import { truncateUtf8 } from '../values/utf8.js'
import { getOrInit } from './helpers.js'

export const FLOOD = 'Too many errors... dropping further messages until the flood stops'

const OWNER_ERROR_BYTES = 1151

export function ownerErrorText(speaker: Link, text: string): string {
  if (!isPrim(speaker)) return text
  return truncateUtf8(text, OWNER_ERROR_BYTES - Buffer.byteLength(speaker.name))
}
const floods = new WeakMap<object, Map<string | undefined, WindowThrottle>>()

// Limit: 8 errors in 16 s per link and region on the region clock (owner-only errors, crash line pairs, and
// already-dropped calls count; an owner-only error tripping the limit still prints). Overflows emit FLOOD
// and drop further errors until the following period ends; worn objects track each region separately.
export function flood(link: Link, now: number): 'open' | 'shuts' | 'refused' {
  const region = isPrim(link) ? link.linkset?.region : link.region
  const regions = getOrInit(floods, link, () => new Map())
  const throttle = getOrInit(regions, region, () => new WindowThrottle(16_000, 8, true))
  return throttle.take(now)
}

/**
 * Report a non-fatal script error the way the simulator does: a say on
 * DEBUG_CHANNEL. `speaker` is the link that says it when that is not the
 * script's prim: another prim of the object, or an avatar seated on it.
 * With `heard` false only the owner sees it: scripts listening on
 * DEBUG_CHANNEL don't hear it. `to` also sends it to that avatar; the copy
 * counts with the owner's towards the flood cap.
 */
export function sayError(ctx: CallContext, text: string, speaker: Link = ctx.prim, heard = true, to?: string): void {
  const state = flood(speaker, ctx.state.clock.now)
  if (state === 'refused') return
  if (state === 'shuts' && heard) text = FLOOD
  const shown = ownerErrorText(speaker, text)
  ctx.state.chat.push({ channel: DEBUG_CHANNEL, text: shown, type: 'say', ...(speaker === ctx.prim ? {} : { from: speaker.key }) })
  if (to) ctx.state.chat.push({ channel: DEBUG_CHANNEL, text: shown, type: 'say', to, ...(speaker === ctx.prim ? {} : { from: speaker.key }) })
  if (!heard) return
  if (isPrim(speaker)) ctx.linkset.routeChat(speaker, 'say', DEBUG_CHANNEL, text)
  else ctx.linkset.routeAvatarSay(speaker, DEBUG_CHANNEL, text)
}

/**
 * Say an error to the owner only. Said by any link but the root, a child
 * prim or a seated avatar, it ends with the root's name and position, or
 * the wearer's position for a worn object. `to` also sends it to that avatar.
 */
export function sayOwnerError(ctx: CallContext, text: string, speaker: Link = ctx.prim, to?: string): void {
  const root = ctx.linkset.prims[0]!
  // In-world: a worn object's suffix gives its wearer's position, whatever the root's offset.
  const at = ctx.linkset.wearer?.position ?? root.regionPosition()
  const suffix = speaker === root ? '' : ` {RootName ${root.name}, RootPosition { ${[at.x, at.y, at.z].map((v) => formatG(Math.fround(v))).join(', ')} }}`
  sayError(ctx, text + suffix, speaker, false, to)
}
