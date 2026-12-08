import type { AvatarChatVolume } from './chat-actions.js'
import type { World, WorldAvatar } from '../world.js'
import type { Linkset } from '../linkset.js'
import type { Prim } from '../prim.js'
import type { ChatType } from '../runtime.js'
import type { ViewerProfile } from './profiles.js'
import type { RlvRestriction } from './restrictions.js'
import { createAvatarLog, evaluateExceptionDenials, evaluateTargetedSecDenials, isRlvUuid, stripSec } from './common.js'

/** Speaker identity is copied at delivery, independently of later object/avatar edits. */
export interface ReceivedChatSpeaker {
  readonly source: 'object' | 'avatar'
  readonly key: string
  readonly name: string
  readonly owner: string
}

/** Text as displayed with the profile's default OOC and ellipsis settings. */
export interface ReceivedChat {
  readonly speaker: ReceivedChatSpeaker
  readonly text: string
  readonly type: Exclude<ChatType, 'im'>
}

const chatLogs = createAvatarLog<ReceivedChat>()
/** Frozen snapshots remain valid after subsequent deliveries. */
export const receivedChatLog = chatLogs.get

function targetExceptionSupport(
  profile: ViewerProfile,
  behaviour: string,
  option: string,
  globals: ReadonlySet<string>,
  targeted: ReadonlySet<string>,
): RlvRestriction['support'] | undefined {
  const family = stripSec(behaviour)
  if (!globals.has(family) && !targeted.has(family)) return undefined
  if (profile === 'disabled' || profile === 'rlv' && targeted.has(family) && behaviour.endsWith('_sec')) return 'unsupported'
  return isRlvUuid(option) || !option && globals.has(family) ? 'enforced' : 'unsupported'
}

const globalChatFamilies = new Set(['recvchat', 'recvemote'])
const targetedChatFamilies = new Set(['recvchatfrom', 'recvemotefrom'])
const globalIMFamilies = new Set(['sendim', 'startim'])
const targetedIMFamilies = new Set(['sendimto', 'startimto'])
const globalRecvIMFamilies = new Set(['recvim'])
const targetedRecvIMFamilies = new Set(['recvimfrom'])

export function receivedChatSupport(profile: ViewerProfile, behaviour: string, option: string): RlvRestriction['support'] | undefined {
  return targetExceptionSupport(profile, behaviour, option, globalChatFamilies, targetedChatFamilies)
}

function denied(avatar: WorldAvatar, family: 'recvchat' | 'recvemote' | 'recvim', speaker: ReceivedChatSpeaker): boolean {
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const matching = (rule: RlvRestriction) => rule.option === speaker.key.toLowerCase()
  const strict = rules.some(rule => rule.behaviour === 'permissive' && !rule.option)
  if (evaluateExceptionDenials(rules, family, matching, strict).length) return true
  if (family === 'recvim' && avatar.viewer.profile === 'rlva') {
    return evaluateTargetedSecDenials(rules, 'recvimfrom', matching, strict).length > 0
  }
  // Kokua also matches the owner of an object against the targeted deny list.
  return rules.some(rule => stripSec(rule.behaviour) === family + 'from' &&
    (matching(rule) || avatar.viewer.profile === 'rlv' && rule.option === speaker.owner.toLowerCase()))
}

function kokuaChat(text: string): string {
  const emote = text.indexOf('/me')
  if (emote > 0) text = text.slice(emote)
  if (text.startsWith('/me ') || text.startsWith("/me'") || /^:[a-zA-Z]./.test(text) || text.startsWith(":'")) {
    if (/["]|''|[()*=^_~]| -|- /.test(text)) return '...'
    const bytes = Buffer.from(text)
    const dot = bytes.indexOf(46)
    return bytes.subarray(0, dot >= 0 ? Math.min(dot + 1, 20) : 20).toString('utf8')
  }
  if (text.startsWith('/')) return Buffer.byteLength(text) > 7 ? '...' : text
  return text.startsWith('((') && text.indexOf('))') === text.length - 2 ? text : '...'
}

/** Apply viewer receive policy without changing simulator listens or send records. */
function receive(avatar: WorldAvatar, speaker: ReceivedChatSpeaker, text: string, type: ReceivedChat['type'], attachment = false): void {
  const profile = avatar.viewer.profile
  text = text.replaceAll('\t', '    ')
  // Owner commands are consumed by command dispatch, rather than displayed as chat.
  if (type === 'ownerSay' && text.startsWith('@') && (profile === 'rlv' || profile === 'rlva' && text.length > 3)) return
  const exempt = profile === 'disabled' || type === 'regionSayTo' ||
    speaker.source === 'object' && attachment && speaker.owner.toLowerCase() === avatar.key.toLowerCase() ||
    profile === 'rlva' && (type === 'ownerSay' || speaker.source === 'avatar' && speaker.key.toLowerCase() === avatar.key.toLowerCase())
  if (!exempt) {
    if (profile === 'rlv') {
      if (denied(avatar, 'recvchat', speaker)) text = kokuaChat(text)
      if (denied(avatar, 'recvemote', speaker)) {
        const at = text.indexOf('/me')
        if (at >= 0) text = text.slice(0, at) + '/me ...'
      }
    } else {
      const emote = Buffer.byteLength(text) > 4 && (text.startsWith('/me ') || text.startsWith("/me'"))
      if (emote && denied(avatar, 'recvemote', speaker)) text = '/me ...'
      else if (!emote && text && denied(avatar, 'recvchat', speaker)) {
        if (text.startsWith('/')) { if ([...text].length > 7) text = '...' }
        else if (!(text.length >= 4 && text.startsWith('((') && text.endsWith('))'))) text = '...'
      }
    }
  }
  chatLogs.append(avatar, { speaker: Object.freeze({ ...speaker }), text, type })
}

/** Avatar local chat reaches nearby viewers, including the speaker's own viewer. */
export function deliverAvatarReceivedChat(world: World, speaker: WorldAvatar, channel: number, text: string, volume: AvatarChatVolume): void {
  if (channel !== 0) return
  const range = volume === 'whisper' ? 10 : volume === 'shout' ? 100 : 20
  const corner = world.corner(speaker.region)
  for (const avatar of world.avatars) {
    const target = world.corner(avatar.region)
    if ((corner.x + speaker.position.x - target.x - avatar.position.x) ** 2 +
        (corner.y + speaker.position.y - target.y - avatar.position.y) ** 2 +
        (speaker.position.z - avatar.position.z) ** 2 > range ** 2) continue
    receive(avatar, { source: 'avatar', key: speaker.key, name: speaker.name, owner: speaker.key }, text, volume)
  }
}

/** Object public chat, private owner chat and avatar-directed region chat. */
export function deliverObjectReceivedChat(linkset: Linkset, prim: Prim, type: ChatType, channel: number, text: string, to?: string): void {
  const world = linkset.world
  if (!world || channel !== 0 || type === 'im') return
  const position = prim.regionPosition()
  const corner = world.corner(linkset.region)
  const range = type === 'whisper' ? 10 : type === 'shout' ? 100 : 20
  for (const avatar of world.avatars) {
    if (type === 'ownerSay' || type === 'regionSayTo') {
      if (avatar.region !== linkset.region || avatar.key.toLowerCase() !== (type === 'ownerSay' ? linkset.owner : to ?? '').toLowerCase()) continue
    } else {
      const target = world.corner(avatar.region)
      if ((corner.x + position.x - target.x - avatar.position.x) ** 2 +
          (corner.y + position.y - target.y - avatar.position.y) ** 2 +
          (position.z - avatar.position.z) ** 2 > range ** 2) continue
    }
    receive(avatar, { source: 'object', key: prim.key, name: prim.name, owner: linkset.owner }, text, type, !!linkset.attachment)
  }
}

/** An IM displayed by the viewer; object and avatar senders retain their identity. */
export interface ReceivedIM {
  readonly speaker: ReceivedChatSpeaker
  readonly text: string
  readonly type: 'im'
}

const imLogs = createAvatarLog<ReceivedIM>()
/** Frozen snapshots of the recipient's displayed IMs, separate from local chat. */
export const receivedIMLog = imLogs.get

export function receivedIMSupport(profile: ViewerProfile, behaviour: string, option: string): RlvRestriction['support'] | undefined {
  return targetExceptionSupport(profile, behaviour, option, globalRecvIMFamilies, targetedRecvIMFamilies)
}

function receiveIM(avatar: WorldAvatar, speaker: ReceivedChatSpeaker, text: string): void {
  if (speaker.source === 'avatar') openAvatarIMSession(avatar, speaker.key)
  if (speaker.source === 'avatar' && avatar.viewer.profile !== 'disabled' && denied(avatar, 'recvim', speaker)) {
    text = avatar.viewer.profile === 'rlv' ? '...' : '*** IM blocked by your viewer'
  }
  imLogs.append(avatar, { speaker: Object.freeze({ ...speaker }), text, type: 'im' })
}

/** Deliver an online one-to-one avatar IM independently of sender restrictions. */
export function deliverAvatarReceivedIM(world: World, sender: WorldAvatar, recipient: string, text: string): void {
  const avatar = world.avatars.find(candidate => candidate.key.toLowerCase() === recipient.toLowerCase())
  if (avatar) receiveIM(avatar, { source: 'avatar', key: sender.key, name: sender.name, owner: sender.key }, text)
}

/** Scripted object IMs bypass recvim and recvimfrom in both profiles. */
export function deliverObjectReceivedIM(linkset: Linkset, prim: Prim, recipient: string, text: string): void {
  const avatar = linkset.world?.avatars.find(candidate => candidate.key.toLowerCase() === recipient.toLowerCase())
  if (avatar) receiveIM(avatar, { source: 'object', key: prim.key, name: prim.name, owner: linkset.owner }, text)
}

export function avatarIMSupport(profile: ViewerProfile, behaviour: string, option: string): RlvRestriction['support'] | undefined {
  return targetExceptionSupport(profile, behaviour, option, globalIMFamilies, targetedIMFamilies)
}

/** An attempted online one-to-one IM, including replacement text sent under a send lock. */
export interface AvatarIMAction {
  readonly action: 'im'
  readonly recipient: string
  readonly message: string
  readonly status: 'sent' | 'blocked' | 'unsupported'
  readonly deliveredMessage?: string
  readonly reason?: 'sendim' | 'sendimto' | 'startim' | 'startimto' | 'avatar' | 'recipient'
  readonly restrictions: readonly RlvRestriction[]
}

const sentIMLogs = createAvatarLog<AvatarIMAction>()
const imSessions = new WeakMap<WorldAvatar, Set<string>>()
export const avatarIMLog = sentIMLogs.get

/** Incoming IMs create a conversation even when receive policy replaces their text. */
export function openAvatarIMSession(avatar: WorldAvatar, recipient: string): void {
  let open = imSessions.get(avatar)
  if (!open) imSessions.set(avatar, open = new Set())
  open.add(recipient.toLowerCase())
}

function imDenials(avatar: WorldAvatar, family: 'sendim' | 'startim', recipient: string): readonly RlvRestriction[] {
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.support === 'enforced')
  const strict = rules.some(rule => rule.behaviour === 'permissive' && !rule.option)
  const matching = (rule: RlvRestriction) => rule.option === recipient
  const global = evaluateExceptionDenials(rules, family, matching, strict)
  const targeted = avatar.viewer.profile === 'rlv'
    ? rules.filter(rule => stripSec(rule.behaviour) === family + 'to' && matching(rule))
    : evaluateTargetedSecDenials(rules, family + 'to', matching, strict)
  return Object.freeze([...global, ...targeted])
}

/** Apply start policy only when opening a session; send policy also applies to open sessions. */
export function attemptAvatarIM(world: World, sender: WorldAvatar, recipient: string, message: string): AvatarIMAction {
  const key = recipient.toLowerCase()
  const valid = isRlvUuid(key) && key !== '00000000-0000-0000-0000-000000000000' && key !== sender.key.toLowerCase() &&
    world.avatars.some(avatar => avatar.key.toLowerCase() === key)
  const invalid = !world.avatars.includes(sender) ? 'avatar' : !valid ? 'recipient' : undefined
  const active = !invalid && sender.viewer.profile !== 'disabled'
  const start = active && !imSessions.get(sender)?.has(key) ? imDenials(sender, 'startim', key) : []
  const send = active && !start.length ? imDenials(sender, 'sendim', key) : []
  const restrictions = Object.freeze([...start, ...send])
  const reason = invalid ?? (restrictions[0] ? stripSec(restrictions[0].behaviour) as 'sendim' | 'sendimto' | 'startim' | 'startimto' : undefined)
  const status = invalid ? 'unsupported' : restrictions.length ? 'blocked' : 'sent'
  const deliveredMessage = invalid || start.length ? undefined : send.length ? "*** IM blocked by sender's viewer" : message
  const record = sentIMLogs.append(sender, { action: 'im', recipient, message, status, restrictions,
    ...(reason ? { reason } : {}), ...(deliveredMessage !== undefined ? { deliveredMessage } : {}) })
  if (deliveredMessage !== undefined) {
    openAvatarIMSession(sender, key)
    deliverAvatarReceivedIM(world, sender, key, deliveredMessage)
  }
  return record
}
