import type { Linkset } from '../linkset.js'
import type { Prim } from '../prim.js'
import type { World, WorldAvatar } from '../world.js'
import type { RlvRestriction } from './restrictions.js'

const UUID_LC_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const UUID_CI_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export const isRlvUuid = (value: string, caseSensitive = false): boolean =>
  (caseSensitive ? UUID_LC_RE : UUID_CI_RE).test(value)

export const stripSec = (behaviour: string): string => behaviour.replace(/_sec$/, '')

export const isHudPoint = (point: number): boolean => point >= 31 && point <= 38

export function liveLinkset(world: World, prim: Prim): Linkset | undefined {
  const linkset = prim.linkset
  return linkset && !linkset.dead && linkset.world === world &&
    world.linksets.includes(linkset) && linkset.prims.includes(prim) ? linkset : undefined
}

export function wornAttachments(peers: readonly Linkset[], avatarKey: string): Linkset[] {
  const target = avatarKey.toLowerCase()
  return peers.filter(peer => !peer.dead && peer.attachment?.avatar.toLowerCase() === target)
}

export function createAvatarLog<T>(): {
  readonly get: (avatar: WorldAvatar) => readonly T[]
  readonly append: (avatar: WorldAvatar, entry: T) => T
} {
  const empty: readonly T[] = Object.freeze([])
  const map = new WeakMap<WorldAvatar, readonly T[]>()
  const get = (avatar: WorldAvatar) => map.get(avatar) ?? empty
  const append = (avatar: WorldAvatar, entry: T): T => {
    const frozen = Object.freeze(entry)
    map.set(avatar, Object.freeze([...get(avatar), frozen]))
    return frozen
  }
  return { get, append }
}

/** Shared permissive + `_sec` exception check for global restrictions with optional UUID/channel grants. */
export function evaluateExceptionDenials(
  rules: readonly RlvRestriction[],
  family: string,
  matchesOption: (rule: RlvRestriction) => boolean,
  strictPermissive: boolean,
): readonly RlvRestriction[] {
  const matched = rules.filter(rule => stripSec(rule.behaviour) === family)
  const blocks = matched.filter(rule => !rule.option)
  const exceptions = matched.filter(matchesOption)
  const missing = blocks.filter(rule =>
    (strictPermissive || rule.behaviour.endsWith('_sec')) &&
    !exceptions.some(exception => exception.sourcePrim === rule.sourcePrim))
  return missing.length ? missing : exceptions.length ? [] : blocks
}

/** Shared targeted `_sec` / permissive issuer-scope check for RLVa target blocks (`recvimfrom`, `sendimto`, `startimto`). */
export function evaluateTargetedSecDenials(
  rules: readonly RlvRestriction[],
  family: string,
  matchesOption: (rule: RlvRestriction) => boolean,
  strictPermissive: boolean,
): readonly RlvRestriction[] {
  const targets = rules.filter(rule => stripSec(rule.behaviour) === family)
  const matching = targets.filter(matchesOption)
  const scoped = targets.filter(rule => strictPermissive || rule.behaviour.endsWith('_sec'))
  const denied = scoped.length
    ? scoped.every(rule => matching.some(match => match.sourcePrim === rule.sourcePrim))
    : matching.length > 0
  return denied ? matching : []
}

export interface SortedModifierState {
  previous: readonly RlvRestriction[]
  readonly values: { readonly issuer: string; readonly value: number }[]
}

/** Synchronize RLVa `lower_bound`-sorted modifier lists, retaining NaN entries after rule removal. */
export function syncSortedModifiers(
  state: SortedModifierState,
  rules: readonly RlvRestriction[],
  parse: (option: string) => number | undefined,
): number | undefined {
  for (const rule of state.previous.filter(rule => !rules.includes(rule))) {
    const value = parse(rule.option)!
    const index = state.values.findIndex(entry => entry.issuer === rule.sourcePrim && entry.value === value)
    if (index >= 0) state.values.splice(index, 1)
  }
  for (const rule of rules.filter(rule => !state.previous.includes(rule))) {
    const value = parse(rule.option)!
    let low = 0, high = state.values.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (state.values[middle]!.value < value) low = middle + 1
      else high = middle
    }
    state.values.splice(low, 0, { issuer: rule.sourcePrim, value })
  }
  state.previous = rules
  return state.values[0]?.value
}
