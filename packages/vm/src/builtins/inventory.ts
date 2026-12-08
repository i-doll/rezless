import type { BuiltinImpl, CallContext } from '../runtime.js'
import { nextDataserverKey } from './dataserver.js'
import { sayError } from './debug.js'
import { dataserverDueAt, str } from './helpers.js'
import { findNotecard, rememberNotecardAsset } from './notecard-search.js'
import type { InventoryItem } from '../inventory.js'
import { NULL_KEY } from '../values/types.js'
import { releaseInventoryAsset } from '../prim-params.js'
import { raisePrimChanged } from '../prim-changed.js'
import {
  CHANGED_RENDER_MATERIAL,
  INVENTORY_ALL,
  INVENTORY_NONE,
  EOF,
  NAK,
  MASK_BASE,
  MASK_OWNER,
  MASK_GROUP,
  MASK_EVERYONE,
  MASK_NEXT,
  PERM_COPY,
  PERM_MODIFY,
  PERM_TRANSFER,
} from '../generated/constants.js'

function itemsOfType(items: ReadonlyArray<InventoryItem>, type: number): InventoryItem[] {
  if (type === INVENTORY_ALL) return [...items]
  return items.filter((it) => it.type === type)
}

function find(items: ReadonlyArray<InventoryItem>, name: string): InventoryItem | undefined {
  return items.find((it) => it.name === name)
}

const nameTokens = (name: string) => name.toLowerCase().match(/\d+|\D/g) ?? []
const isDigits = (token: string) => /^\d/.test(token)

export function compareNames(a: string, b: string): number {
  const folded = compareFolded(a, b)
  if (folded !== 0) return folded
  return a < b ? -1 : a > b ? 1 : 0
}

function compareFolded(a: string, b: string): number {
  const x = nameTokens(a)
  const y = nameTokens(b)
  for (let k = 0; k < Math.min(x.length, y.length); k++) {
    const p = x[k]!
    const q = y[k]!
    if (p === q) continue
    if (p.length !== q.length && isDigits(p) && isDigits(q)) return p.length - q.length
    return p < q ? -1 : 1
  }
  return x.length - y.length
}

export const llGetInventoryNumber: BuiltinImpl = (ctx, args) =>
  itemsOfType(ctx.prim.inventory, (args[0] as number | undefined) ?? INVENTORY_ALL).length

export const llGetInventoryName: BuiltinImpl = (ctx, args) => {
  const type = (args[0] as number | undefined) ?? INVENTORY_ALL
  const i = (args[1] as number | undefined) ?? 0
  return itemsOfType(ctx.prim.inventory, type).map((it) => it.name).sort(compareNames)[i] ?? ''
}

export const llGetInventoryType: BuiltinImpl = (ctx, args) =>
  find(ctx.prim.inventory, str(args[0]))?.type ?? INVENTORY_NONE

export const llGetInventoryKey: BuiltinImpl = (ctx, args) => {
  const item = find(ctx.prim.inventory, str(args[0]))
  const fullPerms = PERM_COPY | PERM_MODIFY | PERM_TRANSFER
  return item && (item.permMask.owner & fullPerms) === fullPerms ? item.key : NULL_KEY
}

export const llGetInventoryCreator: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const item = find(ctx.prim.inventory, name)
  if (!item) sayError(ctx, `No item named '${name}'.`)
  return item?.creator ?? NULL_KEY
}

export const llGetInventoryDesc: BuiltinImpl = (ctx, args) =>
  find(ctx.prim.inventory, str(args[0]))?.description ?? ''

export const llGetInventoryAcquireTime: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const item = find(ctx.prim.inventory, name)
  if (!item) {
    sayError(ctx, `No item named '${name}'.`)
    return ''
  }
  return new Date(item.acquireTimeMs).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

const MASK_FIELD: Readonly<Record<number, keyof InventoryItem['permMask']>> = {
  [MASK_BASE]: 'base',
  [MASK_OWNER]: 'owner',
  [MASK_GROUP]: 'group',
  [MASK_EVERYONE]: 'everyone',
  [MASK_NEXT]: 'next',
}

export const llGetInventoryPermMask: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const item = find(ctx.prim.inventory, name)
  if (!item) {
    sayError(ctx, `No item named '${name}'.`)
    return 0
  }
  const field = MASK_FIELD[(args[1] as number | undefined) ?? 0]
  return field ? item.permMask[field] : 0
}

function notecardRequest(
  ctx: CallContext,
  source: string,
  args: ReadonlyArray<unknown>,
  data: (lines: ReadonlyArray<string>) => string,
): string {
  const key = nextDataserverKey(ctx)
  const req = { key, source, args, fulfilled: false }
  ctx.state.dataserverRequests.push(req)
  const notecard = findNotecard(ctx, args[0] as string, true)
  if (notecard === 'missing') return key
  const at = dataserverDueAt(ctx)
  const payload = { queryid: key, data: typeof notecard === 'string' ? EOF : data(notecard.lines) }
  for (const s of ctx.prim.scripts) ctx.state.clock.scheduleOn(s, at, 'dataserver', payload)
  req.fulfilled = true
  return key
}

export const llGetNotecardLine: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const line = (args[1] as number | undefined) ?? 0
  return notecardRequest(ctx, 'notecard_line', [name, line], (lines) =>
    line >= 0 && line < lines.length ? lines[line]! : EOF,
  )
}

export const llGetNumberOfNotecardLines: BuiltinImpl = (ctx, args) =>
  notecardRequest(ctx, 'notecard_lines', [str(args[0])], (lines) => String(lines.length))

export const llRemoveInventory: BuiltinImpl = (ctx, args) => {
  const name = str(args[0])
  const index = ctx.prim.inventory.findIndex((it) => it.name === name)
  if (index < 0) {
    sayError(ctx, `Missing inventory item '${name}'.`)
    return undefined
  }
  const [item] = ctx.prim.inventory.splice(index, 1)
  rememberNotecardAsset(ctx.linkset.peers, item!)
  if (releaseInventoryAsset(ctx.prim, item!)) raisePrimChanged(ctx.prim, CHANGED_RENDER_MATERIAL)
  const script = item!.script
  if (script) {
    ctx.prim.scripts.splice(ctx.prim.scripts.indexOf(script), 1)
    script.markDead()
    ctx.linkset.recountScripts()
    if (script === ctx.script) ctx.state.lifecycle.removed = true
  }
  return undefined
}

export const llGetNotecardLineSync: BuiltinImpl = (ctx, args) => {
  const line = (args[1] as number | undefined) ?? 0
  const notecard = findNotecard(ctx, str(args[0]))
  if (typeof notecard === 'string') return NAK
  return line >= 0 && line < notecard.lines.length ? notecard.lines[line]! : EOF
}
