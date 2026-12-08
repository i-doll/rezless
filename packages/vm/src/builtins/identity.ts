import type { BuiltinImpl } from '../runtime.js'
import { NULL_KEY } from '../values/types.js'
import { PRIM_NAME } from '../generated/constants.js'
import { isNonNullKey } from './helpers.js'
import { findObjectPrim } from './object-reads.js'

export const llGetOwner: BuiltinImpl = (ctx) => ctx.state.identity.owner
export const llGetCreator: BuiltinImpl = (ctx) => ctx.prim.creator
export const llGetKey: BuiltinImpl = (ctx) => ctx.state.identity.objectKey
export const llGetObjectName: BuiltinImpl = (ctx) => ctx.state.identity.objectName

export const llGetOwnerKey: BuiltinImpl = (ctx, args) => {
  const id = (args[0] as string | undefined) ?? ''
  if (!isNonNullKey(id)) return NULL_KEY
  const prim = findObjectPrim(ctx, id)
  return prim ? prim.linkset!.owner : id
}

export const llSetObjectName: BuiltinImpl = (ctx, args) => {
  const name = (args[0] as string | undefined) ?? ''
  ctx.prim.setPrimParam(PRIM_NAME, [name], 0)
  return undefined
}

export const llGetScriptName: BuiltinImpl = (ctx) =>
  ctx.prim.inventory.find((item) => item.script === ctx.script)?.name ?? ctx.state.identity.scriptName

export const llGenerateKey: BuiltinImpl = (ctx) => {
  let hex = ''
  for (let i = 0; i < 4; i++) hex += ctx.state.random.nextInt(0x100000000).toString(16).padStart(8, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
