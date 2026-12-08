import type { BuiltinImpl, CallContext } from '../runtime.js'
import { InventoryType } from '../inventory.js'
import { BUILT_IN_ANIMATIONS } from './animation.js'
import { compareNames } from './inventory.js'
import { sayError } from './debug.js'
import { isNonNullKey, sameKey, str } from './helpers.js'

const OBJECT_ANIMATIONS: ReadonlyMap<string, string> = new Map([
  ...BUILT_IN_ANIMATIONS,
  ['female_run_new', '85995026-eade-5d78-d364-94a64512cb66'],
  ['female_walk_new', 'd60c41d2-7c24-7074-d3fa-6101cea22a51'],
  ['run_new', '1ab1b236-cd08-21e6-0cbc-0d923fc6eca2'],
  ['walk_new', '33339176-7ddc-9397-94a4-bf3403cbc8f5'],
])

const animations = (ctx: CallContext) =>
  ctx.prim.inventory.filter((it) => it.type === InventoryType.ANIMATION).sort((a, b) => compareNames(a.name, b.name))

/** An inventory animation by exact name first, then a built-in name in any case. */
function lookup(ctx: CallContext, name: string): string | undefined {
  return (animations(ctx).find((it) => it.name === name)?.key ?? OBJECT_ANIMATIONS.get(name.toLowerCase()))?.toLowerCase()
}

export const llStartObjectAnimation: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const id = lookup(ctx, name)
  if (id === undefined) sayError(ctx, `Could not find animation '${name}'`)
  else if (ctx.linkset.animesh) ctx.prim.objectAnimations.add(id)
  return undefined
}

export const llStopObjectAnimation: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  let id = lookup(ctx, name)
  if (id === undefined && isNonNullKey(name)) id = name.toLowerCase()
  if (id === undefined) sayError(ctx, `Could not find animation '${name}'.`)
  else ctx.prim.objectAnimations.delete(id)
  return undefined
}

export const llGetObjectAnimationNames: BuiltinImpl = (ctx) => {
  const inventory = animations(ctx)
  return [...ctx.prim.objectAnimations].sort().map((id) => inventory.find((it) => sameKey(it.key, id))?.name ?? id)
}
