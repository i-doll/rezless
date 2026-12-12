import type { CallContext } from '../runtime.js'
import { waitFrames } from '../clock.js'
import { PERM_MODIFY } from '../generated/constants.js'
import type { Linkset } from '../linkset.js'
import type { Prim } from '../prim.js'
import { listElementType } from '../values/list-types.js'
import type { LslValue, Rotation, Vector } from '../values/types.js'
import { NULL_KEY, ZERO_ROTATION, ZERO_VECTOR } from '../values/types.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isKey = (key: string): boolean => UUID_PATTERN.test(key)
export const isNonNullKey = (key: string): boolean => key !== NULL_KEY && UUID_PATTERN.test(key)
export const sameKey = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export const num = (v: LslValue | undefined, d = 0): number => (typeof v === 'number' ? v : d)
export const str = (v: LslValue | undefined, d = ''): string => (typeof v === 'string' ? v : d)
export const vecOf = (v: LslValue | undefined): Vector =>
  v && typeof v === 'object' && !Array.isArray(v) && 'x' in v && 'y' in v && 'z' in v && !('s' in v)
    ? (v as Vector)
    : ZERO_VECTOR
export const rotOf = (v: LslValue | undefined): Rotation =>
  v && typeof v === 'object' && !Array.isArray(v) && 's' in v ? (v as Rotation) : ZERO_ROTATION

export function isRuleInt(list: readonly LslValue[], index: number): boolean {
  return (
    typeof list[index] === 'number' &&
    Number.isInteger(list[index]) &&
    (listElementType(list, index) ?? 'integer') === 'integer'
  )
}

export function getOrInit<K extends object, V>(map: WeakMap<K, V>, key: K, make: () => V): V
export function getOrInit<K, V>(map: Map<K, V>, key: K, make: () => V): V
export function getOrInit<K extends object, V>(
  map: WeakMap<K, V> | Map<K, V>,
  key: K,
  make: () => V,
): V {
  let value = map.get(key)
  if (value === undefined) {
    value = make()
    map.set(key, value)
  }
  return value
}

export const addVec = (a: Vector, b: Vector): Vector => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
export const subVec = (a: Vector, b: Vector): Vector => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })

export function normalizeQuat(r: Rotation): Rotation {
  const n = Math.hypot(r.x, r.y, r.z, r.s)
  return n > 0 ? { x: r.x / n, y: r.y / n, z: r.z / n, s: r.s / n } : { ...ZERO_ROTATION }
}

export function dataserverDueAt(ctx: CallContext): number {
  const now = ctx.state.clock.now
  return now + waitFrames(now, ctx.script.runningSince ?? now, (ctx.spec?.delay ?? 0) * 1000)
}

export function findPrimInRegion(ctx: CallContext, key: string): Prim | undefined {
  const wanted = key.toLowerCase()
  return ctx.linkset.peers
    .flatMap((l) => (l.dead || l.region !== ctx.linkset.region ? [] : l.prims))
    .find((p) => p.key.toLowerCase() === wanted)
}

export const linksetModifiable = (linkset: Linkset) => linkset.prims.every(p => (p.permMask.owner & PERM_MODIFY) !== 0)

export function ownerCanModify(ctx: CallContext, prim: Prim) {
  const linkset = prim.linkset!
  return sameKey(linkset.owner, ctx.linkset.owner) && linksetModifiable(linkset)
}
