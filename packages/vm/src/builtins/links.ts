import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { Prim } from '../prim.js'
import { LINK_THIS, PERMISSION_CHANGE_LINKS, PERM_MODIFY } from '../generated/constants.js'
import { sameKey } from './helpers.js'
import { findObjectPrim } from './object-reads.js'
import { sayOwnerError } from './debug.js'
import { holdForStand } from './sit.js'

const mayChangeLinks = (ctx: CallContext) => (ctx.state.permissions.granted & PERMISSION_CHANGE_LINKS) !== 0
const ownerCanModify = (linkset: CallContext['linkset']) => (linkset.prims[0]!.permMask.owner & PERM_MODIFY) !== 0

// Unlink calls without PERMISSION_CHANGE_LINKS report to the owner only on DEBUG_CHANNEL (listeners hear nothing).
function mayBreakLinks(ctx: CallContext): boolean {
  if (mayChangeLinks(ctx)) return true
  sayOwnerError(ctx, 'Script trying to break links but PERMISSION_CHANGE_LINKS permission not set!')
  return false
}

/** Link `target`'s object with this one; `parent` TRUE keeps this object as root. */
export const llCreateLink: BuiltinImpl = (ctx, args) => {
  // Worn roots or children report to owner only on DEBUG_CHANNEL regardless of permissions.
  if (ctx.linkset.attachment) {
    sayOwnerError(ctx, 'Attachments cannot link objects')
    return undefined
  }
  if (!mayChangeLinks(ctx)) return undefined
  const target = findObjectPrim(ctx, (args[0] as string | undefined) ?? '')?.linkset
  if (!target || !sameKey(target.owner, ctx.linkset.owner)) return undefined
  if (!ownerCanModify(ctx.linkset) || !ownerCanModify(target)) return undefined
  const parent = (args[1] as number | undefined) ?? 0
  if (parent !== 0) ctx.linkset.absorb(target)
  else target.absorb(ctx.linkset)
  return undefined
}

// Breaking existing links in a no-modify object reports to the owner only on DEBUG_CHANNEL.
function mayEdit(ctx: CallContext): boolean {
  if (ownerCanModify(ctx.linkset)) return true
  sayOwnerError(ctx, 'Unlink failed: no edit permissions.')
  return false
}

/** Break `link` out of the linkset (LINK_THIS -> root, other negatives -> link 2). */
export const llBreakLink: BuiltinImpl = (ctx, args) => {
  // Worn objects with permission stay linked without error.
  if (!mayBreakLinks(ctx) || ctx.linkset.attachment) return undefined
  const link = (args[0] as number | undefined) ?? 0
  const prims = ctx.linkset.prims
  let prim: Prim | undefined
  if (link === LINK_THIS) prim = prims[0]
  else if (link < 0) prim = prims[1]
  else if (link > 0) prim = prims[link - 1]
  if (!prim || !mayEdit(ctx)) return undefined
  holdForStand(ctx, ctx.linkset.sitters())
  ctx.linkset.breakOff(prim, ctx.script)
  return undefined
}

/** Break every prim in the linkset apart. */
export const llBreakAllLinks: BuiltinImpl = (ctx) => {
  if (!mayBreakLinks(ctx) || ctx.linkset.attachment || !mayEdit(ctx)) return undefined
  holdForStand(ctx, ctx.linkset.sitters())
  ctx.linkset.breakAll(ctx.script)
  return undefined
}
