import { dispatchRestrictionCommand, type RlvRestriction } from './restrictions.js'
import type { RlvParsedCommand } from './parser.js'
import { rlvFloat } from './numbers.js'
import type { TouchOptions } from '../linkset.js'
import type { Prim } from '../prim.js'
import type { Vector } from '../values/types.js'
import type { World, WorldAvatar } from '../world.js'
import type { ViewerProfile } from './profiles.js'
import { createAvatarLog, evaluateExceptionDenials, isHudPoint, isRlvUuid, liveLinkset, syncSortedModifiers, type SortedModifierState } from './common.js'

const distances = new Set(['fartouch', 'touchfar'])
const switches = new Set(['touchall', 'touchattachself', 'touchme'])
const exceptions = new Set(['touchworld', 'touchattach', 'touchattachother', 'touchhud'])

function radius(profile: ViewerProfile, option: string): number | undefined {
  return !option ? 1.5 : rlvFloat(profile, option)
}

export function touchSupport(profile: ViewerProfile, behaviour: string, option: string): RlvRestriction['support'] | undefined {
  if (behaviour === 'touchthis') return profile !== 'disabled' && isRlvUuid(option) ? 'enforced' : 'unsupported'
  if (distances.has(behaviour)) return profile !== 'disabled' && radius(profile, option) !== undefined ? 'enforced' : 'unsupported'
  if (switches.has(behaviour)) return profile !== 'disabled' && !option ? 'enforced' : 'unsupported'
  if (behaviour === 'touchworld_sec' || behaviour === 'touchhud_sec') {
    return profile === 'rlv' && (!option || isRlvUuid(option)) ? 'enforced' : 'unsupported'
  }
  if (!exceptions.has(behaviour)) return undefined
  // Kokua retains touchattach options, but only its no-option lock has an effect.
  if (profile === 'rlv' && behaviour === 'touchattach' && option) return 'unsupported'
  return profile !== 'disabled' && (!option || isRlvUuid(option)) ? 'enforced' : 'unsupported'
}

export interface AvatarTouchOptions extends Omit<TouchOptions, 'avatar'> {
  /** Global-axis offset from the clicked prim's center to the picked point. */
  readonly offset?: Vector
}

export interface AvatarTouchPermission {
  readonly status: 'allowed' | 'blocked' | 'unsupported'
  readonly distance: number
  readonly reason?: string
  readonly restrictions: readonly RlvRestriction[]
}

export interface AvatarTouchAction extends Omit<AvatarTouchPermission, 'status'> {
  readonly action: 'touch'
  readonly target: string
  readonly status: 'touched' | 'blocked' | 'unsupported'
}

const logs = createAvatarLog<AvatarTouchAction>()
export const avatarTouchLog = logs.get

const modifierStates = new WeakMap<WorldAvatar, SortedModifierState>()
function rlvaRadius(avatar: WorldAvatar, limits: readonly RlvRestriction[]): number {
  let state = modifierStates.get(avatar)
  if (!state) modifierStates.set(avatar, state = { previous: [], values: [] })
  return syncSortedModifiers(state, limits, option => radius('rlva', option)) ?? 1.5
}

function touchDistance(world: World, avatar: WorldAvatar, prim: Prim, offset: Vector = { x: 0, y: 0, z: 0 }): number {
  const position = prim.regionPosition()
  const targetCorner = world.corner(prim.linkset!.region)
  const avatarCorner = world.corner(avatar.region)
  return Math.hypot(targetCorner.x + position.x + offset.x - avatarCorner.x - avatar.position.x,
    targetCorner.y + position.y + offset.y - avatarCorner.y - avatar.position.y, position.z + offset.z - avatar.position.z)
}

/**
 * RLVa opens no pie menu on a world object under `interact`, or when the clicked prim's center
 * is past the `fartouch` reach and the clicked point, `offset` from that center, is more than
 * 1.5 m away whatever the reach (lltoolselect.cpp, handleObjectSelection).
 */
export function rlvaPieMenuDenials(world: World, avatar: WorldAvatar, prim: Prim, offset?: Vector): RlvRestriction[] {
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const interact = rules.filter(rule => rule.behaviour === 'interact' && !rule.option)
  if (interact.length) return interact
  const limits = rules.filter(rule => distances.has(rule.behaviour))
  if (!limits.length) return []
  const distance = touchDistance(world, avatar, prim)
  const limit = rlvaRadius(avatar, limits)
  if (distance * distance <= Math.fround(limit * limit)) return []
  const clicked = offset ? touchDistance(world, avatar, prim, offset) : Infinity
  return clicked * clicked <= 2.25 ? [] : limits
}

/** One permission check shared by avatar touch actions and interaction consumers. */
export function checkAvatarTouch(world: World, avatar: WorldAvatar, prim: Prim, options: AvatarTouchOptions = {}): AvatarTouchPermission {
  const invalid = (reason: string): AvatarTouchPermission => Object.freeze({ status: 'unsupported', distance: NaN, reason, restrictions: Object.freeze([]) })
  if (!world.avatars.includes(avatar)) return invalid('avatar')
  const linkset = liveLinkset(world, prim)
  if (!linkset) return invalid('target')
  const distance = touchDistance(world, avatar, prim, options.offset)
  const result = (status: AvatarTouchPermission['status'], reason?: string, restrictions: readonly RlvRestriction[] = []): AvatarTouchPermission =>
    Object.freeze({ status, distance, ...(reason ? { reason } : {}), restrictions: Object.freeze([...restrictions]) })
  if (!Number.isFinite(distance)) return result('unsupported', 'position')
  if (avatar.viewer.profile === 'disabled') return result('allowed')
  const profile = avatar.viewer.profile
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const root = linkset.prims[0]!.key.toLowerCase()
  const attachment = linkset.attachment
  const hud = !!attachment && isHudPoint(attachment.point)
  const self = profile === 'rlva' ? linkset.owner.toLowerCase() === avatar.key.toLowerCase()
    : attachment?.avatar.toLowerCase() === avatar.key.toLowerCase()
  const family = (name: string) => rules.filter(rule => rule.behaviour === name)
  const blocks = (name: string) => family(name).filter(rule => !rule.option)
  const hasException = (name: string, id: string) => family(name).some(rule => rule.option === id.toLowerCase())
  const deny = (denials: readonly RlvRestriction[]) => result('blocked', denials[0]!.behaviour, denials)
  const strict = profile === 'rlv' && rules.some(rule => rule.behaviour === 'permissive' && !rule.option)
  const worldOrHud = (name: string): readonly RlvRestriction[] => {
    if (profile === 'rlva') {
      const match = (rule: RlvRestriction) => rule.behaviour === name || rule.behaviour === name + '_sec'
      const global = rules.filter(rule => match(rule) && !rule.option)
      return rules.some(rule => match(rule) && rule.option === root) ? [] : global
    }
    return evaluateExceptionDenials(rules, name, rule => rule.option === root, strict)
  }
  // Kokua checks the root issuer; RLVa grants from any prim in the target linkset.
  const touchme = blocks('touchme').some(rule => profile === 'rlv'
    ? rule.sourcePrim.toLowerCase() === root
    : linkset.prims.some(issuer => issuer.key.toLowerCase() === rule.sourcePrim.toLowerCase()))
  if (profile === 'rlva' && !hud && blocks('interact').length) return deny(blocks('interact'))
  if (touchme) return result('allowed')
  if (profile === 'rlv' && !attachment && blocks('interact').length) return deny(blocks('interact'))
  const touchthis = family('touchthis').filter(rule => rule.option === root)
  if (profile === 'rlva' && touchthis.length) return deny(touchthis)
  if (!hud && blocks('touchall').length) return deny(blocks('touchall'))
  if (!attachment) {
    const denials = worldOrHud('touchworld')
    if (denials.length) return deny(denials)
  } else if (hud) {
    const denials = worldOrHud('touchhud')
    if (denials.length) return deny(denials)
  } else {
    const attach = blocks('touchattach')
    const own = blocks(self ? 'touchattachself' : 'touchattachother')
    const exempt = profile === 'rlva' && (hasException('touchattach', root) || !self && hasException('touchattach', attachment.avatar))
    if (!exempt && (attach.length || own.length)) return deny([...attach, ...own])
    if (!self) {
      const targeted = family('touchattachother').filter(rule => rule.option === attachment.avatar.toLowerCase())
      if (targeted.length) return deny(targeted)
    }
  }
  if (!attachment || profile === 'rlva' && !self && !hud) {
    const limits = rules.filter(rule => distances.has(rule.behaviour))
    let limit = profile === 'rlv' ? 1000000 : rlvaRadius(avatar, limits)
    if (profile === 'rlv') for (const rule of limits) {
      const value = radius(profile, rule.option)!
      if (value < limit) limit = value
    }
    if (profile === 'rlv' ? Math.fround(distance) > limit : limits.length > 0 && !(distance * distance <= Math.fround(limit * limit))) {
      return result('blocked', limits[0]?.behaviour ?? 'fartouch', limits)
    }
  }
  if (touchthis.length) return deny(touchthis)
  return result('allowed')
}

/** Deliver through Linkset.touch only after the complete viewer permission check. */
export function attemptAvatarTouch(world: World, avatar: WorldAvatar, prim: Prim, options: AvatarTouchOptions = {}): AvatarTouchAction {
  const permission = checkAvatarTouch(world, avatar, prim, options)
  const record = logs.append(avatar, { ...permission, action: 'touch', target: prim.key,
    status: permission.status === 'allowed' ? 'touched' : permission.status })
  if (record.status === 'touched') {
    const from = world.corner(avatar.region), to = world.corner(prim.linkset!.region)
    const pos = { x: from.x + avatar.position.x - to.x, y: from.y + avatar.position.y - to.y, z: avatar.position.z }
    prim.linkset!.touch(prim.linkNumber, { ...options, avatar: { key: avatar.key, name: avatar.name, pos } })
  }
  return record
}

/** Keep float modifier ordering in command order, including commands between actions. */
export function dispatchTouchCommand(avatar: WorldAvatar, prim: Prim, parsed: RlvParsedCommand, command: string): boolean {
  if (avatar.viewer.profile !== 'rlva') return false
  const limits = () => avatar.viewer.restrictions.snapshot().filter(rule => distances.has(rule.behaviour) && rule.support === 'enforced')
  rlvaRadius(avatar, limits())
  if (!distances.has(parsed.behaviour) || (parsed.kind !== 'add' && parsed.kind !== 'remove') ||
    touchSupport('rlva', parsed.behaviour, parsed.option) !== 'enforced') return false
  dispatchRestrictionCommand(avatar.viewer, prim, parsed, command)
  rlvaRadius(avatar, limits())
  return true
}
