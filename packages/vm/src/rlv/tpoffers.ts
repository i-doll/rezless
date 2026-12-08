import type { Vector } from '../values/types.js'
import type { AvatarDestination, World, WorldAvatar } from '../world.js'
import type { ViewerProfile } from './profiles.js'
import type { RlvRestriction } from './restrictions.js'
import { userTeleportRestrictions } from './teleport.js'
import { createAvatarLog, evaluateExceptionDenials, isRlvUuid, stripSec } from './common.js'

export function teleportOfferSupport(profile: ViewerProfile, behaviour: string, option: string): 'enforced' | 'unsupported' | undefined {
  const family = stripSec(behaviour)
  if (family !== 'tplure' && family !== 'accepttp') return undefined
  if (profile === 'disabled' || profile === 'rlv' && behaviour === 'accepttp_sec') return 'unsupported'
  return !option || isRlvUuid(option) ? 'enforced' : 'unsupported'
}

/** A received offer or response snapshot. Destinations are resolved global coordinates. */
export interface TeleportOffer {
  readonly sender: string
  readonly recipient: string
  readonly destination: Vector
  readonly status: 'pending' | 'accepted' | 'declined' | 'blocked' | 'refused'
  readonly automatic: boolean
  readonly restrictions: readonly RlvRestriction[]
  readonly result: AvatarDestination
  readonly reason?: 'avatar' | 'destination' | 'restriction' | 'offer'
}
export type TeleportOfferDecision = 'accept' | 'decline'

const pending = new WeakMap<TeleportOffer, { world: World; avatar: WorldAvatar }>()
const logs = createAvatarLog<TeleportOffer>()
export const teleportOfferLog = logs.get

function record(avatar: WorldAvatar, offer: Omit<TeleportOffer, 'result'>): TeleportOffer {
  return logs.append(avatar, { ...offer, destination: Object.freeze({ ...offer.destination }),
    restrictions: Object.freeze([...offer.restrictions]),
    result: Object.freeze({ region: avatar.region, position: Object.freeze({ ...avatar.position }) }) })
}

function exceptionRestrictions(avatar: WorldAvatar, sender: string, family: 'tplure' | 'tprequest'): readonly RlvRestriction[] {
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const strict = rules.some(rule => rule.behaviour === 'permissive' && !rule.option)
  return evaluateExceptionDenials(rules, family, rule => rule.option === sender.toLowerCase(), strict)
}

/** Receive policy runs before auto-accept. Pending dialogs retain their original acceptance callback. */
export function offerTeleport(world: World, sender: WorldAvatar, recipient: WorldAvatar, destination: Vector): TeleportOffer {
  const invalid = !world.avatars.includes(sender) || !world.avatars.includes(recipient) || sender === recipient ? 'avatar' :
    !Object.values(destination).every(Number.isFinite) || !world.regionAt(destination.x, destination.y) ? 'destination' : undefined
  const restrictions = invalid ? [] : [...userTeleportRestrictions(world, recipient, 'offer', destination), ...exceptionRestrictions(recipient, sender.key, 'tplure')]
  const rules = recipient.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  // Kokua looks for literal accepttp rules, while RLVa also registers strict aliases.
  const automatic = !invalid && !restrictions.length && rules.some(rule => stripSec(rule.behaviour) === 'accepttp' &&
    (!rule.option || rule.option === sender.key.toLowerCase()))
  const reason = invalid ?? (restrictions.length ? 'restriction' : undefined)
  if (automatic) world.teleportAvatar(recipient, destination)
  const offer = record(recipient, { sender: sender.key, recipient: recipient.key, destination,
    status: invalid ? 'refused' : reason ? 'blocked' : automatic ? 'accepted' : 'pending', automatic,
    restrictions, ...(reason ? { reason } : {}) })
  if (offer.status === 'pending') pending.set(offer, { world, avatar: recipient })
  return offer
}

/** Only the original pending offer and recipient can consume its callback. */
export function respondTeleportOffer(world: World, avatar: WorldAvatar, offer: TeleportOffer, decision: TeleportOfferDecision): TeleportOffer {
  const entry = pending.get(offer)
  if (!entry || entry.world !== world || entry.avatar !== avatar || !world.avatars.includes(avatar))
    return record(avatar, { ...offer, status: 'refused', reason: 'offer' })
  pending.delete(offer)
  const moved = decision === 'accept' && world.teleportAvatar(avatar, offer.destination)
  return record(avatar, { ...offer, status: decision === 'decline' ? 'declined' : moved ? 'accepted' : 'refused',
    ...(decision === 'accept' && !moved ? { reason: 'destination' as const } : {}) })
}

export function teleportRequestSupport(profile: ViewerProfile, behaviour: string, option: string): 'enforced' | 'unsupported' | undefined {
  const family = stripSec(behaviour)
  if (family !== 'tprequest' && family !== 'accepttprequest') return undefined
  if (profile === 'disabled' || profile === 'rlv' && behaviour === 'accepttprequest_sec') return 'unsupported'
  return !option || isRlvUuid(option) ? 'enforced' : 'unsupported'
}

/** Accepting a request sends an ordinary offer back to the requester. */
export interface AvatarTeleportRequest {
  readonly requester: string
  readonly recipient: string
  readonly status: 'pending' | 'accepted' | 'declined' | 'blocked' | 'refused'
  readonly automatic: boolean
  readonly restrictions: readonly RlvRestriction[]
  readonly offer?: TeleportOffer
  readonly reason?: 'avatar' | 'restriction' | 'request'
}
const pendingRequests = new WeakMap<AvatarTeleportRequest, { world: World; avatar: WorldAvatar; requester: WorldAvatar }>()
const requestLogs = createAvatarLog<AvatarTeleportRequest>()
export const teleportRequestLog = requestLogs.get

function recordRequest(avatar: WorldAvatar, request: AvatarTeleportRequest): AvatarTeleportRequest {
  return requestLogs.append(avatar, { ...request, restrictions: Object.freeze([...request.restrictions]) })
}

function sendRequestedOffer(world: World, avatar: WorldAvatar, requester: WorldAvatar): TeleportOffer {
  const corner = world.corner(avatar.region)
  return world.offerTeleport(avatar, requester, {
    x: corner.x + avatar.position.x, y: corner.y + avatar.position.y, z: avatar.position.z,
  })
}

/** Receive policy runs before automatic acceptance; the host does not teleport. */
export function requestTeleport(world: World, requester: WorldAvatar, recipient: WorldAvatar): AvatarTeleportRequest {
  const invalid = !world.avatars.includes(requester) || !world.avatars.includes(recipient) || requester === recipient
  const restrictions = invalid ? [] : exceptionRestrictions(recipient, requester.key, 'tprequest')
  const rules = recipient.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const automatic = !invalid && !restrictions.length && rules.some(rule => stripSec(rule.behaviour) === 'accepttprequest' &&
    (!rule.option || rule.option === requester.key.toLowerCase()))
  const reason = invalid ? 'avatar' : restrictions.length ? 'restriction' : undefined
  const request = recordRequest(recipient, { requester: requester.key, recipient: recipient.key,
    status: invalid ? 'refused' : reason ? 'blocked' : automatic ? 'accepted' : 'pending', automatic, restrictions,
    ...(reason ? { reason } : {}), ...(automatic ? { offer: sendRequestedOffer(world, recipient, requester) } : {}) })
  if (request.status === 'pending') pendingRequests.set(request, { world, avatar: recipient, requester })
  return request
}

/** Only the original recipient can consume a pending request once. */
export function respondTeleportRequest(world: World, avatar: WorldAvatar, request: AvatarTeleportRequest,
  decision: TeleportOfferDecision): AvatarTeleportRequest {
  const entry = pendingRequests.get(request)
  if (!entry || entry.world !== world || entry.avatar !== avatar ||
    !world.avatars.includes(avatar) || !world.avatars.includes(entry.requester))
    return recordRequest(avatar, { ...request, status: 'refused', reason: 'request' })
  pendingRequests.delete(request)
  return recordRequest(avatar, { ...request, status: decision === 'decline' ? 'declined' : 'accepted',
    ...(decision === 'accept' ? { offer: sendRequestedOffer(world, avatar, entry.requester) } : {}) })
}
