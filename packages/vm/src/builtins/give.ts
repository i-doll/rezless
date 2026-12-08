import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { InventoryItem } from '../inventory.js'
import { forNextOwner, freeInventoryName, queueInventoryChanged } from '../inventory.js'
import { raiseDropChanged, raiseInventoryChanged } from '../prim-changed.js'
import type { Prim } from '../prim.js'
import type { LslValue } from '../values/types.js'
import { PERM_COPY, PERM_TRANSFER, TRANSFER_DEST, TRANSFER_FLAGS } from '../generated/constants.js'
import { listElementType } from '../values/list-types.js'
import { sayError } from './debug.js'
import { isNonNullKey, isRuleInt, ownerCanModify, sameKey } from './helpers.js'
import { isAgentInRegion } from './viewer.js'
import { llRemoveInventory } from './inventory.js'
import { captureRlvInventoryOffer } from '../rlv/offers.js'

/** An avatar offer or completed prim delivery. Items are snapshots of the transferred inventory. */
export interface InventoryOffer {
  readonly kind: 'inventory' | 'inventoryList' | 'agentInventory'
  readonly target: string
  /** Avatar folder name; null for a single item or a prim destination. */
  readonly folder: string | null
  readonly rootPath: ReadonlyArray<string>
  readonly items: ReadonlyArray<InventoryItem>
}

/** Opens this prim, root or child, to gifts its owner could not otherwise put there. */
export const llAllowInventoryDrop: BuiltinImpl = (ctx, args) => {
  ctx.prim.allowInventoryDrop = Number(args[0]) !== 0
}

function findPrim(ctx: CallContext, key: string): Prim | undefined {
  return ctx.linkset.peers.flatMap(l => l.dead ? [] : l.prims).find(p => sameKey(p.key, key))
}

function snapshot(item: InventoryItem, foreign: boolean): InventoryItem {
  const { script: _script, ...copy } = foreign ? forNextOwner(item) : item
  return { ...copy, permMask: { ...copy.permMask }, ...(item.notecardLines ? { notecardLines: [...item.notecardLines] } : {}) }
}

function deliver(ctx: CallContext, kind: InventoryOffer['kind'], target: string, items: InventoryItem[], prim: Prim | undefined, folder: string | null, rootPath: string[] = []): void {
  const foreign = !sameKey(prim?.linkset?.owner ?? target, ctx.linkset.owner)
  const dropped = !!prim && !ownerCanModify(ctx, prim)
  if (prim && dropped && !prim.allowInventoryDrop) {
    sayError(ctx, "Unable to give inventory: 'Blocked by permissions'.")
    return
  }
  const copies = items.map(i => snapshot(i, foreign))
  // A gift to the giver's own prim adds no item, but still triggers changed and consumes no-copy items.
  const own = prim === ctx.prim
  if (prim) {
    if (!own) for (const item of copies) {
      prim.placeInventory({ ...item, name: freeInventoryName(prim.inventory, item.name), acquireTimeMs: ctx.state.clock.now })
    }
    for (const script of prim.changeListeners()) {
      if (prim.linkset !== ctx.linkset) {
        if (dropped) raiseDropChanged(script)
        else queueInventoryChanged(script)
      } else if (dropped) raiseDropChanged(script, ctx.script)
      else raiseInventoryChanged(script)
    }
  }
  ctx.state.inventoryOffers.push({ kind, target, folder: prim ? null : folder, rootPath: [...rootPath], items: copies })
  if (!prim && ctx.linkset.world) captureRlvInventoryOffer(ctx.linkset.world, ctx.state.inventoryOffers[ctx.state.inventoryOffers.length - 1]!)
  if (kind === 'inventory') for (const item of items) {
    if (!(item.permMask.owner & PERM_COPY)) llRemoveInventory(ctx, [item.name])
  }
}

export const llGiveInventory: BuiltinImpl = (ctx, args) => {
  const target = (args[0] as string).toLowerCase()
  const name = args[1] as string
  const item = ctx.prim.inventory.find(i => i.name === name)
  if (!item) {
    sayError(ctx, `Unable to give inventory: 'No item named '${name}'.'.`)
    return undefined
  }
  if (!isNonNullKey(target)) return undefined
  const prim = findPrim(ctx, target)
  if (prim && prim.linkset!.region !== ctx.linkset.region) return undefined
  const foreign = !sameKey(prim?.linkset?.owner ?? target, ctx.linkset.owner)
  if (foreign && !(item.permMask.owner & PERM_TRANSFER)) {
    sayError(ctx, prim ? "Unable to give inventory: 'Blocked by permissions'." : "Unable to give inventory: 'No permission to transfer'.")
    return undefined
  }
  deliver(ctx, 'inventory', target, [item], prim, null)
  if (!prim) ctx.sleep(2000)
  return undefined
}

function listItems(ctx: CallContext, values: ReadonlyArray<LslValue>, foreign: boolean): InventoryItem[] {
  const items: InventoryItem[] = []
  for (let i = 0; i < values.length; i++) {
    // Only a string names an item: a number or key with that name finds nothing.
    const type = listElementType(values, i)
    const item = type === undefined || type === 'string' ? ctx.prim.inventory.find(it => it.name === values[i]) : undefined
    if (item && (item.permMask.owner & PERM_COPY) && (!foreign || (item.permMask.owner & PERM_TRANSFER))) items.push(item)
  }
  return items
}

export const llGiveInventoryList: BuiltinImpl = (ctx, args) => {
  const target = (args[0] as string).toLowerCase()
  const prim = findPrim(ctx, target)
  if (prim ? prim.linkset!.region !== ctx.linkset.region : !isAgentInRegion(ctx, target)) {
    sayError(ctx, 'Unable to give inventory list: Cannot find destination')
    return undefined
  }
  const foreign = !sameKey(prim?.linkset?.owner ?? target, ctx.linkset.owner)
  const items = listItems(ctx, args[2] as ReadonlyArray<LslValue>, foreign)
  if (!items.length) sayError(ctx, 'Unable to give inventory list: No items passed filter')
  else deliver(ctx, 'inventoryList', target, items, prim, (args[1] as string) || 'New Inventory')
  return undefined
}

function rootPath(options: ReadonlyArray<LslValue>): string[] | number {
  let path: string[] = []
  for (let i = 0; i < options.length; i += 2) {
    if (!isRuleInt(options, i)) return -1
    const rule = options[i] as number
    const value = options[i + 1]
    const type = listElementType(options, i + 1)
    if (rule === TRANSFER_DEST) {
      if (typeof value !== 'string' || (type !== undefined && type !== 'string')) return -1
      path = value.split('|').filter(Boolean)
      if (path.length > 4 || path.some(p => ['trash', 'lost and found', 'current outfit', 'inbox', 'outbox'].includes(p.trim().toLowerCase()))) return -5
    } else if (rule === TRANSFER_FLAGS) {
      if (!isRuleInt(options, i + 1)) return -1
    } else return -1
  }
  return path
}

export const llGiveAgentInventory: BuiltinImpl = (ctx, args) => {
  const path = rootPath(args[3] as ReadonlyArray<LslValue>)
  if (typeof path === 'number') return path
  const target = (args[0] as string).toLowerCase()
  if (findPrim(ctx, target) || !isAgentInRegion(ctx, target)) return -2
  const items = listItems(ctx, args[2] as ReadonlyArray<LslValue>, !sameKey(target, ctx.linkset.owner))
  if (!items.length) return -4
  deliver(ctx, 'agentInventory', target, items, undefined, (args[1] as string) || 'New Inventory', path)
  return 0
}
