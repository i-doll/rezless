import type { Linkset } from '../linkset.js'
import type { Prim } from '../prim.js'
import type { World, WorldAvatar } from '../world.js'
import { truncateUtf8 } from '../values/utf8.js'
import { rlvIntegerPrefix, type RlvParsedCommand } from './parser.js'
import type { RlvProfile, RlvReply } from './profiles.js'
import type { RlvRestriction } from './restrictions.js'

/** Object queries use signed 32-bit channels; zero belongs to viewer consoles. */
export function isValidReplyChannel(profile: RlvProfile, channel: number): boolean {
  return Number.isInteger(channel) && channel >= -2147483648 && channel <= 2147483647 &&
    (profile === 'rlv' ? channel !== 0 : channel > 0 && channel !== 2147483647)
}

/** Queue one avatar-origin query reply. Rejection never synthesizes an empty reply. */
export function sendViewerReply(linkset: Linkset, avatar: WorldAvatar, channel: number, message: string, command?: string): RlvReply | undefined {
  const profile = avatar.viewer.profile
  if (profile === 'disabled' || !isValidReplyChannel(profile, channel)) return undefined
  const answer = command === undefined ? message : avatar.viewer.queryReply(command, message)
  // A dropped query is still recognized; its command record retains the computed reply.
  const messageText = answer ?? message
  // Kokua cuts raw bytes, including partial UTF-8 sequences. Decoding those bytes
  // into the VM's JavaScript strings replaces an incomplete character with U+FFFD.
  const text = profile === 'rlva' ? truncateUtf8(messageText, 1023)
    : new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(messageText).slice(0, channel < 0 ? 254 : 1023))
  avatar.viewer.session.bind(linkset, avatar)
  if (answer !== undefined) {
    const route = () => linkset.routeViewerReply(avatar, channel, text)
    avatar.viewer.session.deliverReply(route)
  }
  return { channel, text }
}

/** Send one reply and record its entry in the viewer command log. */
export function replyAndLog(
  linkset: Linkset,
  prim: Prim,
  avatar: WorldAvatar,
  channel: number,
  text: string,
  command: string,
  parsed: RlvParsedCommand,
  outcome?: 'failed-option' | 'invalid-option',
): true {
  const reply = sendViewerReply(linkset, avatar, channel, text, command)!
  avatar.viewer.commandLog.push({ command, sourcePrim: prim.key, parsed, status: 'replied', reply, ...(outcome ? { outcome } : {}) })
  return true
}

/** Notification options use each profile's channel and separator policy. */
export function parseNotifyOption(profile: RlvProfile, option: string): { channel: number; filter: string } | undefined {
  const fields = profile === 'rlv' ? option.split(';').filter(Boolean) : option.split(';')
  if (profile === 'rlva' && fields.length > 2) return undefined
  const channel = rlvIntegerPrefix(fields[0] ?? '')
  if (channel === undefined || !isValidReplyChannel(profile, channel)) return undefined
  return { channel, filter: fields[1] ?? '' }
}

/** Emit avatar-origin messages in subscriber UUID and registration insertion order. */
export function sendRestrictionNotifications(prim: Prim, avatar: WorldAvatar | undefined, rules: readonly RlvRestriction[], action: string, suffix = ''): void {
  const linkset = prim.linkset!
  if (!avatar || !linkset.world?.avatars.includes(avatar) || avatar.viewer.profile === 'disabled') return
  const profile = avatar.viewer.profile
  const subscriptions = rules.filter(rule => rule.behaviour === 'notify')
    .sort((a, b) => a.sourcePrim < b.sourcePrim ? -1 : a.sourcePrim > b.sourcePrim ? 1 : 0)
  for (const rule of subscriptions) {
    const registration = parseNotifyOption(profile, rule.option)
    if (registration && action.includes(registration.filter)) {
      sendViewerReply(linkset, avatar, registration.channel, '/' + action + suffix)
    }
  }
}

/** Inventory notices use the same subscriptions, filters and transport as rules. */
export function sendInventoryOfferNotification(world: World, avatar: WorldAvatar, action: string): void {
  const linkset = world.linksets.find(linkset => !linkset.dead)
  if (linkset) sendRestrictionNotifications(linkset.prims[0]!, avatar, avatar.viewer.restrictions.snapshot(), action)
}
