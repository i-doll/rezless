import { rlvAtof, rlvStof } from './numbers.js'
import { AGENT_FLYING, AGENT_SITTING, SIT_FLAG_SCRIPTED_ONLY } from '../generated/constants.js'
import { NULL_KEY, ZERO_VECTOR, type Vector } from '../values/types.js'
import { rotateVector } from '../values/ops.js'
import { wornTargetPulls } from '../builtins/motion.js'
import { SIM_FRAME_MS } from '../clock.js'
import type { World, WorldAvatar } from '../world.js'
import type { Linkset } from '../linkset.js'
import type { Prim } from '../prim.js'
import type { RlvParsedCommand } from './classifier.js'
import type { RlvCommandRecord, ViewerProfile } from './profiles.js'
import { dispatchRestrictionCommand } from './restrictions.js'

/** Both profiles report the object root; RLVa reports the avatar on the ground. */
export function getRlvSitId(avatar: WorldAvatar): string {
  const seat = avatar.sittingOn
  if (seat) return seat.linkset!.prims[0]!.key
  return avatar.viewer.profile === 'rlva' && avatar.info & AGENT_SITTING ? avatar.key : NULL_KEY
}

type Action = Extract<RlvCommandRecord, { status: 'action' }>

/** Force actions use world constraints and do not grant script permissions. */
export function dispatchSeatingCommand(linkset: Linkset, prim: Prim, avatar: WorldAvatar,
  parsed: RlvParsedCommand, command: string): boolean {
  const { behaviour } = parsed
  if (parsed.kind !== 'force' || behaviour !== 'sit' && behaviour !== 'unsit' && behaviour !== 'sitground') return false
  const { viewer } = avatar
  if (behaviour === 'unsit' && parsed.option) return false
  if (behaviour === 'sit' && parsed.option && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(parsed.option)) return false
  const world = linkset.world!
  const sitting = !!(avatar.info & AGENT_SITTING)
  const target = behaviour === 'sit' ? parsed.option || NULL_KEY : behaviour === 'unsit' ? getRlvSitId(avatar) : NULL_KEY
  const locked = (behaviour: string, except?: string) => viewer.restrictions.snapshot()
    .some(rule => rule.behaviour === behaviour && !rule.option && rule.sourcePrim !== except)
  const record = (actionOutcome: Action['actionOutcome'], reason?: Action['reason']): true => {
    viewer.commandLog.push({ command, sourcePrim: prim.key, parsed, status: 'action', action: behaviour,
      actionOutcome, target, seat: getRlvSitId(avatar), ...(reason ? { reason } : {}) })
    return true
  }
  if (behaviour === 'unsit') {
    if (!sitting) return record('unchanged')
    if (locked('unsit', viewer.profile === 'rlva' ? prim.key : undefined)) return record('refused', 'restriction')
    return reachRegion(world, avatar, record, () => {
      if (!(avatar.info & AGENT_SITTING)) return record('unchanged')
      world.standAvatar(avatar)
      return record('applied')
    }, () => 'unchanged')
  }
  if (target === NULL_KEY) {
    if (viewer.profile === 'rlv') {
      // Kokua's null-key sit seats nothing. Its sitground checks the stand's
      // unsit lock and the ground sit's locks, with no exception for the issuer.
      if (behaviour === 'sit') return record('refused', 'target-unavailable')
      if (sitting && !avatar.sittingOn) return record('unchanged')
      if (avatar.sittingOn && locked('unsit')) return record('refused', 'restriction')
    } else {
      if (locked('sit', prim.key) || sitting && locked('unsit', prim.key)) return record('refused', 'restriction')
      if (sitting && !avatar.sittingOn) return record('unchanged')
    }
    const seated = !!avatar.sittingOn
    // Kokua's sitDown stops flying and checks its locks when it asks for a ground sit from standing.
    if (!seated && viewer.profile === 'rlv' && !kokuaAskGroundSit(world, avatar)) return record('refused', 'restriction')
    return reachRegion(world, avatar, record, () =>
      forceGroundSit(world, avatar, seated, (outcome, reason) => outcome === 'pending' || record(outcome, reason)),
    sameRegion => sameRegion ? undefined : 'refused')
  }
  if (locked('sit') || sitting && (locked('unsit') || viewer.profile === 'rlva' && hasStandtp(avatar))) return record('refused', 'restriction')
  const requested = world.linksets.flatMap(l => l.prims).find(p => p.key.toLowerCase() === target)
  if (!requested) return record('refused', 'target-unavailable')
  const seats = requested.linkset!
  // Reject invalid world targets before considering their geometry or range.
  if (seats.dead || seats.attachment || seats.region !== avatar.region) return record('refused', 'world-constraint')
  // RLVa saves the standtp return origin when it sends the request.
  if (viewer.profile === 'rlva') rememberStandtpSit(world, avatar)
  // The new request replaces a ground sit still waiting for its stand.
  cancelPendingGroundSit(avatar)
  return reachRegion(world, avatar, record, () => {
    if (seats.dead || seats.attachment || seats.region !== avatar.region) return record('refused', 'world-constraint')
    const seat = resolveSitRequest(world, avatar, requested)
    if (!seat) return record('refused', 'world-constraint')
    const outcome = requestViewerSit(world, avatar, seat, outcome => record(outcome, outcome === 'refused' ? 'world-constraint' : undefined),
      viewer.profile !== 'rlva')
    return outcome === 'pending' || record(outcome, outcome === 'refused' ? 'world-constraint' : undefined)
  })
}

// In-world: with the avatar seated, "@unsit=force" then llSleep(0.1), (0.15) or (0.2) and "@getsitid"
// still read the seat, and from 0.25 s the avatar stood; "@sit:<seat>=force" read the null key after
// 0.2 s and the seat from 0.25 s. llGetAgentInfo in the issuing script changed between 0.15 and
// 0.25 s (Aditi, SLua Tideland, 2026-11-14). Over 150 force sits and stands in three later
// sessions the region saw the new seat after 178 to 244 ms, mostly at 222 ms and the rest one 22 ms
// frame either side, with a mean of 224 ms (Aditi, SLua Tideland, 2026-11-23). The seat lands on the
// most common frame, frame 10, so a 0.2 s sleep (9 frames) still reads the old seat and a 0.25 s
// sleep (12 frames) the new one.
const FORCE_SEAT_DELAY_MS = 10 * SIM_FRAME_MS

// In-world: with a force request and @tpto in the same event, the teleport left first. A force sit
// never landed in six of seven runs within the region, and in the seventh it landed in the frame the
// avatar left; into the next region it never landed. A force stand found the avatar already stood
// by the teleport. A ground sit from standing landed at a destination in the same region, and never
// in another region (Aditi, SLua Tideland and SLua Tombolo, 2026-11-23).
/** What a teleport does to a request still on its way: an outcome to close it with, or keep it. */
type Overtaken = (sameRegion: boolean) => Action['actionOutcome'] | undefined

/**
 * The viewer asks the region to sit or stand the avatar and hears back a round
 * trip later, so commands in the same message or event still see the old seat.
 */
function reachRegion(world: World, avatar: WorldAvatar, record: GroundSitRecord, land: () => void,
  overtaken: Overtaken = () => 'refused'): true {
  const lifetime = avatar.viewer.session.lifetime
  let requests = requestsInFlight.get(lifetime)
  if (!requests) requestsInFlight.set(lifetime, requests = new Set())
  const cancel = world.clock.scheduleTask(lifetime, world.clock.now + FORCE_SEAT_DELAY_MS, () => {
    requests.delete(drop)
    if (world.avatars.includes(avatar)) land()
  })
  const drop = (sameRegion: boolean) => {
    const outcome = overtaken(sameRegion)
    if (!outcome) return
    requests.delete(drop)
    cancel()
    record(outcome, outcome === 'refused' ? 'world-constraint' : undefined)
  }
  requests.add(drop)
  return record('pending')
}

const requestsInFlight = new WeakMap<Readonly<{ dead: boolean }>, Set<(sameRegion: boolean) => void>>()

/** A teleport moves the avatar away before the region answers a force sit or stand. */
export function cancelSeatRequests(avatar: WorldAvatar, sameRegion: boolean): void {
  const requests = requestsInFlight.get(avatar.viewer.session.lifetime)
  if (!requests) return
  // Snapshot: drop() removes the request from the set.
  // oxlint-disable-next-line no-useless-spread
  for (const drop of [...requests]) drop(sameRegion)
}

// In-world: after a ground sit from a seat, the seat's changed handler read the avatar standing
// until at least 0.2 s after the event; the delay varied between 0.265 and 0.53 s in seven runs
// over two sessions (Aditi, SLua Tideland, 2026-11-14). 300 ms lies inside that range.
const GROUND_SIT_DELAY_MS = 300

function kokuaGroundSitLocked(avatar: WorldAvatar): boolean {
  return avatar.viewer.restrictions.snapshot().some(rule => !rule.option &&
    (rule.behaviour === 'sit' || rule.behaviour === 'interact' && rule.support === 'enforced'))
}

type GroundSitRecord = (outcome: Action['actionOutcome'], reason?: Action['reason']) => true

/** Kokua stops flying before its sitDown checks the locks, and saves a standtp origin. */
function kokuaAskGroundSit(world: World, avatar: WorldAvatar): boolean {
  avatar.info &= ~AGENT_FLYING
  if (kokuaGroundSitLocked(avatar)) return false
  if (hasStandtp(avatar)) rememberStandtpOrigin(world, avatar)
  return true
}

function sitOnGround(world: World, avatar: WorldAvatar, record?: GroundSitRecord): void {
  if (avatar.viewer.profile === 'rlv' && !kokuaAskGroundSit(world, avatar)) { record?.('refused', 'restriction'); return }
  world.sitAvatarOnGround(avatar)
  record?.('applied')
}

interface PendingGroundSit {
  readonly cancel: () => void
  readonly land: () => void
  readonly close: (outcome: Action['actionOutcome'], reason?: Action['reason']) => void
}
const pendingGroundSits = new WeakMap<Readonly<{ dead: boolean }>, PendingGroundSit>()
// RLVa keeps its pending ground sit when a standtp return takes the stand.
const keptGroundSits = new WeakSet<Readonly<{ dead: boolean }>>()

function scheduleGroundSit(world: World, avatar: WorldAvatar, record?: GroundSitRecord): void {
  cancelPendingGroundSit(avatar)
  const lifetime = avatar.viewer.session.lifetime
  const land = () => {
    pendingGroundSits.delete(lifetime)
    if (avatar.info & AGENT_SITTING) record?.('unchanged')
    else if (world.avatars.includes(avatar)) sitOnGround(world, avatar, record)
  }
  const cancel = world.clock.scheduleTask(lifetime, world.clock.now + GROUND_SIT_DELAY_MS, land)
  pendingGroundSits.set(lifetime, { cancel, land: () => { cancel(); land() }, close: (outcome, reason) => record?.(outcome, reason) })
}

/**
 * A later ground sit takes over one still waiting for its stand. The first
 * closes with where the later one left the avatar: on the ground it reads as
 * a ground sit that finds the avatar already there.
 */
function takeOverGroundSit(avatar: WorldAvatar): () => void {
  const pending = takePendingGroundSit(avatar)
  return () => avatar.info & AGENT_SITTING && !avatar.sittingOn ? pending?.close('unchanged') : pending?.close('refused', 'world-constraint')
}

function takePendingGroundSit(avatar: WorldAvatar): PendingGroundSit | undefined {
  const lifetime = avatar.viewer.session.lifetime
  const pending = pendingGroundSits.get(lifetime)
  pending?.cancel()
  pendingGroundSits.delete(lifetime)
  return pending
}

// In-world: the viewer had asked for the ground sit when it saw the stand. A teleport within the
// region brought the ground sit with the arrival; one to another region arrived standing.
/** A teleport lands a waiting ground sit at a destination in the same region, and drops it otherwise. */
export function teleportPendingGroundSit(avatar: WorldAvatar, sameRegion: boolean): void {
  if (sameRegion) pendingGroundSits.get(avatar.viewer.session.lifetime)?.land()
  else cancelPendingGroundSit(avatar)
}

/**
 * An avatar that stood at the command sits on the ground. One that sat on an
 * object stands first, and the viewer asks for the ground sit once it sees the
 * stand, so the seat's changed event finds the avatar standing. The stand may
 * already have come from an earlier command in the same message.
 */
function forceGroundSit(world: World, avatar: WorldAvatar, seated: boolean, record: GroundSitRecord): true {
  const lifetime = avatar.viewer.session.lifetime
  if (seated && !avatar.sittingOn && pendingGroundSits.has(lifetime)) return record('unchanged')
  keptGroundSits.delete(lifetime)
  if (!seated) {
    const closeReplaced = takeOverGroundSit(avatar)
    const grounded = !!(avatar.info & AGENT_SITTING) && !avatar.sittingOn
    // Kokua checked its locks when it asked.
    if (!grounded) world.sitAvatarOnGround(avatar)
    closeReplaced()
    return record(grounded ? 'unchanged' : 'applied')
  }
  cancelPendingGroundSit(avatar)
  if (avatar.sittingOn) world.standAvatar(avatar)
  // RLVa's stand handler runs the standtp return instead of the ground sit.
  if (avatar.viewer.profile === 'rlva' && standtpState(avatar).pending) {
    keptGroundSits.add(lifetime)
    return record('applied')
  }
  scheduleGroundSit(world, avatar, record)
  return record('pending')
}

/** RLVa runs a kept ground sit at the next stand from an object that no standtp return takes. */
export function groundSitAfterStand(world: World, avatar: WorldAvatar): void {
  const lifetime = avatar.viewer.session.lifetime
  if (avatar.viewer.profile !== 'rlva' || !keptGroundSits.has(lifetime) || standtpState(avatar).pending) return
  keptGroundSits.delete(lifetime)
  scheduleGroundSit(world, avatar)
}

/** A later object sit replaces a ground sit still waiting for its stand. */
export function cancelPendingGroundSit(avatar: WorldAvatar): void {
  takePendingGroundSit(avatar)?.close('refused', 'world-constraint')
}

// In-world: llTeleportAgent within the region during a force ground sit stood the avatar on arrival,
// and the ground sit followed at the destination 0.02 to 0.29 s later; llTeleportAgentGlobalCoords
// to the next region left it standing there.
/** A script teleport to another region drops the force seating requests the viewer still waits on. */
export function leaveRegionSeatRequests(avatar: WorldAvatar): void {
  cancelSeatRequests(avatar, false)
  cancelPendingGroundSit(avatar)
}

/** Both viewers use float prefixes; only RLVa rejects conversion range errors. */
export function seatingDistance(profile: 'rlv' | 'rlva', option: string): number | undefined {
  return !option ? 1.5 : profile === 'rlv' ? rlvAtof(option) : rlvStof(option)
}

interface DistanceModifiers {
  previous: readonly import('./restrictions.js').RlvRestriction[]
  values: { issuer: string; value: number }[]
}
const distanceModifiers = new WeakMap<object, Map<string, DistanceModifiers>>()

/** Match the modifier list's lower_bound ordering and float-value removal. */
export function seatingLimit(avatar: WorldAvatar, behaviour: string, cap = Infinity): number {
  const profile = avatar.viewer.profile as 'rlv' | 'rlva'
  const rules = avatar.viewer.restrictions.snapshot().filter(rule => rule.behaviour === behaviour && rule.support === 'enforced')
  if (profile === 'rlv') {
    let limit = Math.min(cap, 1000000)
    for (const rule of rules) {
      const value = seatingDistance(profile, rule.option)!
      if (value < limit) limit = value
    }
    return limit
  }
  const lifetime = avatar.viewer.session.lifetime
  let families = distanceModifiers.get(lifetime)
  if (!families) distanceModifiers.set(lifetime, families = new Map())
  let state = families.get(behaviour)
  if (!state) families.set(behaviour, state = { previous: [], values: [] })
  for (const rule of state.previous.filter(rule => !rules.includes(rule))) {
    const value = seatingDistance(profile, rule.option)!
    const index = state.values.findIndex(entry => entry.issuer === rule.sourcePrim && entry.value === value)
    if (index >= 0) state.values.splice(index, 1)
  }
  for (const rule of rules.filter(rule => !state.previous.includes(rule))) {
    const value = seatingDistance(profile, rule.option)!
    let low = 0, high = state.values.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (state.values[middle]!.value < value) low = middle + 1
      else high = middle
    }
    state.values.splice(low, 0, { issuer: rule.sourcePrim, value })
  }
  state.previous = rules
  const value = state.values[0]?.value ?? 1.5
  return cap === Infinity ? value : value < cap ? value : cap
}

/** Observe every command so intermediate adds/removes retain modifier ordering. */
export function dispatchDistanceRestrictionCommand(avatar: WorldAvatar, prim: Prim,
  parsed: RlvParsedCommand, command: string): boolean {
  if (avatar.viewer.profile !== 'rlva') return false
  seatingLimit(avatar, 'sittp')
  seatingLimit(avatar, 'tplocal')
  if (!['sittp', 'tplocal'].includes(parsed.behaviour) ||
    (parsed.kind !== 'add' && parsed.kind !== 'remove') || seatingDistance('rlva', parsed.option) === undefined) return false
  dispatchRestrictionCommand(avatar.viewer, prim, parsed, command)
  seatingLimit(avatar, parsed.behaviour)
  return true
}

/** Supported add/remove forms for explicit viewer seating actions. */
export function seatingSupport(profile: 'disabled' | 'rlv' | 'rlva', behaviour: string, option: string): 'enforced' | undefined {
  if (profile === 'disabled') return undefined
  if ((behaviour === 'sit' || behaviour === 'unsit') && !option) return 'enforced'
  if (behaviour === 'sittp' && seatingDistance(profile, option) !== undefined) return 'enforced'
  return undefined
}

/** User actions have no command issuer and therefore no issuer exemptions. */
export function userSitAvatar(world: World, avatar: WorldAvatar, requested: Prim, offset: Vector = ZERO_VECTOR): boolean {
  const linkset = requested.linkset
  if (!world.avatars.includes(avatar) || linkset?.world !== world || !world.linksets.includes(linkset) ||
    linkset.dead || linkset.attachment || !linkset.prims.includes(requested) || linkset.region !== avatar.region) return false
  const corner = world.corner(avatar.region)
  const origin = avatar.position
  const target = requested.regionPosition()
  const picked = { x: corner.x + target.x + offset.x, y: corner.y + target.y + offset.y, z: target.z + offset.z }
  const start = { x: corner.x + origin.x, y: corner.y + origin.y, z: origin.z }
  if (![...Object.values(picked), ...Object.values(start)].every(Number.isFinite)) return false
  const distance = Math.hypot(picked.x - start.x, picked.y - start.y, picked.z - start.z)
  const { viewer } = avatar
  const profile = viewer.profile
  if (profile !== 'disabled') {
    const rules = viewer.restrictions.snapshot()
    if (rules.some(rule => !rule.option && (rule.behaviour === 'sit' || rule.behaviour === 'interact' && rule.support === 'enforced' ||
      (rule.behaviour === 'unsit' || profile === 'rlva' && rule.behaviour === 'standtp') && !!(avatar.info & AGENT_SITTING)))) return false
    const limits = rules.filter(rule => rule.behaviour === 'sittp' && rule.support === 'enforced')
    if (limits.length) {
      const limit = seatingLimit(avatar, 'sittp')
      if (profile === 'rlva' ? !(distance ** 2 < Math.fround(limit * limit)) : !(distance < limit)) return false
    }
  }
  const seat = resolveSitRequest(world, avatar, requested)
  if (!seat || !Object.values(seat.regionPosition()).every(Number.isFinite) ||
    !Object.values(seat.params.sitTarget.offset).every(Number.isFinite)) return false
  return requestViewerSit(world, avatar, seat, undefined, true, seat === requested ? offset : ZERO_VECTOR) !== 'refused'
}

/**
 * The prim a viewer's sit request on `requested` seats the avatar on, or
 * undefined when the region refuses it. The request takes a free sit target,
 * the requested prim's first, and passes over those with
 * SIT_FLAG_SCRIPTED_ONLY. With no sit target to take, one scripted-only prim
 * anywhere in the object refuses the request, and the region has by then
 * stood the avatar up from any other object it sat on. Otherwise the avatar
 * sits on the requested prim, beside any avatar on its sit target.
 */
function resolveSitRequest(world: World, avatar: WorldAvatar, requested: Prim): Prim | undefined {
  const linkset = requested.linkset!
  const scriptedOnly = (prim: Prim) => !!(prim.params.sitFlags & SIT_FLAG_SCRIPTED_ONLY)
  const free = (prim: Prim) => { const holder = world.avatarOnSitTarget(prim); return !holder || holder === avatar }
  const configured = [requested, ...linkset.prims.filter(prim => prim !== requested)].filter(prim => prim.params.sitTarget.enabled)
  const seat = configured.find(prim => !scriptedOnly(prim) && free(prim))
  if (seat) return seat
  if (linkset.prims.some(scriptedOnly)) {
    standFromAnotherObject(world, avatar, linkset)
    if (avatar.sittingOn?.linkset !== linkset) alertNoSuitableSurface(world, avatar)
    return undefined
  }
  return requested
}

/** The region stands the avatar up from another object before it refuses a sit request. */
function standFromAnotherObject(world: World, avatar: WorldAvatar, requested: Linkset): void {
  if (avatar.sittingOn && avatar.sittingOn.linkset !== requested) world.standAvatar(avatar)
}

// The viewer showed the alert again 10.25 s after it last showed it, and not after 10 s.
const ALERT_PAUSE_MS = 10000

/** What the viewer shows when the region refuses a sit request for SIT_FLAG_SCRIPTED_ONLY. */
function alertNoSuitableSurface(world: World, avatar: WorldAvatar): void {
  alertOnce(world, avatar, 'CantSitNoSuitableSurface', 'There is no suitable surface to sit on, try another spot.')
}

function alertOnce(world: World, avatar: WorldAvatar, name: string, message: string): void {
  const { alerts } = avatar.viewer
  const now = world.clock.now
  const last = alerts.filter(alert => alert.name === name).at(-1)
  if (last && now - last.at <= ALERT_PAUSE_MS) return
  alerts.push({ name, message, at: now })
}

/**
 * Whether another sitter is already where a request that takes no sit target
 * would seat the avatar. In-world a second avatar asking from the first one's
 * place, which gives the same spot, was refused with CantSitNoRoom; spots
 * 0.376 m apart both seated.
 */
function spotTaken(world: World, avatar: WorldAvatar, seat: Prim, offset: Vector): boolean {
  const holder = world.avatarOnSitTarget(seat)
  if (seat.params.sitTarget.enabled && (!holder || holder === avatar)) return false
  const linkset = seat.linkset!
  const child = seat === linkset.prims[0] ? undefined : seat.params
  const turned = child ? rotateVector(offset, child.rotation) : offset
  const local = child ? { x: child.position.x + turned.x, y: child.position.y + turned.y, z: child.position.z + turned.z } : offset
  return linkset.sitters().some(other => {
    const placed = other !== avatar && other.sitPlacement?.position
    return !!placed && Math.hypot(placed.x - local.x, placed.y - local.y, placed.z - local.z) < 0.001
  })
}

const pendingSits = new WeakMap<Readonly<{ dead: boolean }>, () => void>()

/** A user Stop action or replacement request cancels the current pilot. */
export function cancelPendingSit(avatar: WorldAvatar): void {
  pendingSits.get(avatar.viewer.session.lifetime)?.()
  pendingSits.delete(avatar.viewer.session.lifetime)
}

/** The simulator chooses the pose; the viewer sends AgentSit only after a successful pilot. */
function requestViewerSit(world: World, avatar: WorldAvatar, seat: Prim,
  complete?: (outcome: 'applied' | 'unchanged' | 'refused') => void, saveOrigin = true, offset = ZERO_VECTOR): Action['actionOutcome'] {
  const response = world.getSitResponse(avatar, seat, offset)
  if (!response) {
    standFromAnotherObject(world, avatar, seat.linkset!)
    return 'refused'
  }
  cancelPendingSit(avatar)
  cancelPendingGroundSit(avatar)
  const previous = avatar.sittingOn
  // In-world: a sitter's request on another prim of its seat's object, with or without a sit
  // target, left it where it was.
  if (previous && previous !== seat && previous.linkset === seat.linkset) return 'unchanged'
  if (saveOrigin) rememberStandtpSit(world, avatar)
  const sit = (): 'applied' | 'unchanged' | 'refused' => {
    // In-world a repeated request on the seat the avatar sits on leaves it where it is.
    if (previous !== seat && spotTaken(world, avatar, seat, response.position)) {
      standFromAnotherObject(world, avatar, seat.linkset!)
      alertOnce(world, avatar, 'CantSitNoRoom', 'No room to sit here, try another spot.')
      return 'refused'
    }
    return !world.sitAvatar(avatar, seat, response) ? 'refused' : previous === seat ? 'unchanged' : 'applied'
  }
  if (!response.autopilot || previous === seat) return sit()
  avatar.info &= ~AGENT_FLYING
  const { durationMs, success } = response.autopilot
  avatar.viewer.session.bind(seat.linkset!, avatar)
  const lifetime = avatar.viewer.session.lifetime
  const cancel = world.clock.scheduleTask(lifetime, world.clock.now + durationMs, () => {
    pendingSits.delete(avatar.viewer.session.lifetime)
    const outcome = success && !wornTargetPulls(world, avatar) ? sit() : 'refused'
    complete?.(outcome)
  })
  pendingSits.set(lifetime, () => { cancel(); complete?.('refused') })
  return 'pending'
}

/**
 * A ground sit from the viewer's own menu. RLVa refuses it under @sit, and
 * under @unsit while the avatar sits, on an object or on the ground; no other
 * seating restriction blocks it. From an object the avatar stands first and
 * sits on the ground once the region has stood it up, unless a standtp
 * return takes it back. Kokua takes the path of its @sitground=force, which
 * asks the same sitDown: it checks @unsit at once and @sit and @interact when
 * it asks for the ground sit. A flying avatar can't pick it.
 */
export function userSitAvatarOnGround(world: World, avatar: WorldAvatar): boolean {
  if (!world.avatars.includes(avatar)) return false
  const { viewer } = avatar
  const sitting = !!(avatar.info & AGENT_SITTING)
  // The viewers disable their "Sit Down" menu item while the avatar flies.
  if (!sitting && avatar.info & AGENT_FLYING) return false
  if (viewer.profile !== 'disabled') {
    const locked = (behaviour: string) => viewer.restrictions.snapshot().some(rule => rule.behaviour === behaviour && !rule.option)
    if (sitting && locked('unsit')) return false
    if (viewer.profile === 'rlva' && locked('sit')) return false
  }
  if (sitting && !avatar.sittingOn) return true
  keptGroundSits.delete(viewer.session.lifetime)
  if (!avatar.sittingOn) {
    // This request replaces a ground sit still waiting for its stand.
    const closeReplaced = takeOverGroundSit(avatar)
    if (viewer.profile === 'rlv' && !kokuaAskGroundSit(world, avatar)) { closeReplaced(); return false }
    world.sitAvatarOnGround(avatar)
    closeReplaced()
    return true
  }
  cancelPendingGroundSit(avatar)
  cancelPendingSit(avatar)
  viewer.session.bind(avatar.sittingOn.linkset!, avatar)
  world.standAvatar(avatar)
  // In-world: under @standtp the return took the stand and the avatar ended up standing.
  if (viewer.profile !== 'rlva' || !standtpState(avatar).pending) scheduleGroundSit(world, avatar)
  return true
}

/** Simulator standAvatar and llUnSit bypass this explicit viewer action. */
export function userStandAvatar(world: World, avatar: WorldAvatar): boolean {
  if (!world.avatars.includes(avatar)) return false
  if (avatar.viewer.profile !== 'disabled' && avatar.info & AGENT_SITTING &&
    avatar.viewer.restrictions.snapshot().some(rule => rule.behaviour === 'unsit' && !rule.option)) return false
  world.standAvatar(avatar)
  return true
}

// LLParcel::L_DIRECT, also the parcel fixture tpRouting value.
const DIRECT_ROUTING = 2

interface StandtpState {
  origin: Vector
  pending: boolean
}
const standtpStates = new WeakMap<Readonly<{ dead: boolean }>, StandtpState>()

function standtpState(avatar: WorldAvatar): StandtpState {
  const lifetime = avatar.viewer.session.lifetime
  let state = standtpStates.get(lifetime)
  if (!state) standtpStates.set(lifetime, state = { origin: { ...ZERO_VECTOR }, pending: false })
  return state
}

function hasStandtp(avatar: WorldAvatar): boolean {
  return avatar.viewer.profile !== 'disabled' && avatar.viewer.restrictions.snapshot()
    .some(rule => rule.behaviour === 'standtp' && !rule.option && rule.support === 'enforced')
}

export function standtpSupport(profile: ViewerProfile, behaviour: string, option: string): 'enforced' | undefined {
  return profile !== 'disabled' && behaviour === 'standtp' && !option ? 'enforced' : undefined
}

function rememberStandtpOrigin(world: World, avatar: WorldAvatar): void {
  const corner = world.corner(avatar.region)
  const position = avatar.position
  standtpState(avatar).origin = { x: corner.x + position.x, y: corner.y + position.y, z: position.z }
}

/** Only viewer object-sit requests capture an RLVa return origin. */
function rememberStandtpSit(world: World, avatar: WorldAvatar): void {
  if (!(avatar.info & AGENT_SITTING) && hasStandtp(avatar)) rememberStandtpOrigin(world, avatar)
}

/** Kokua also captures the position when a new bare standtp rule is added. */
export function dispatchStandtpRestrictionCommand(avatar: WorldAvatar, prim: Prim,
  parsed: RlvParsedCommand, command: string): boolean {
  if (parsed.kind !== 'clear' && !(parsed.behaviour === 'standtp' && !parsed.option &&
    (parsed.kind === 'add' || parsed.kind === 'remove'))) return false
  const rules = avatar.viewer.restrictions
  const held = rules.snapshot(prim.key).some(rule => rule.rule === 'standtp')
  dispatchRestrictionCommand(avatar.viewer, prim, parsed, command)
  if (avatar.viewer.profile === 'rlv') {
    if (parsed.kind === 'add' && !held) rememberStandtpOrigin(prim.linkset!.world!, avatar)
    else if (!(avatar.info & AGENT_SITTING) && (parsed.kind === 'clear' || held && parsed.kind === 'remove')) {
      standtpState(avatar).origin = { ...ZERO_VECTOR }
    }
  }
  return true
}

/** A stand has already cleared its seat and flags before the return is queued. */
export function returnStandtpAvatar(world: World, avatar: WorldAvatar): void {
  if (!hasStandtp(avatar)) return
  const state = standtpState(avatar)
  if (state.pending) return
  if (avatar.viewer.profile === 'rlv') {
    const parcel = world.parcelAt(avatar.region, avatar.position)
    if (parcel && (parcel.tpRouting ?? 1) !== DIRECT_ROUTING) return
  }
  const destination = state.origin
  if (avatar.viewer.profile === 'rlva' && !destination.x && !destination.y && !destination.z) return
  state.origin = { ...ZERO_VECTOR }
  state.pending = true
  // RLVa postpones the return until the avatar has been unparented. The
  // fixture delivers both profiles' teleport completion through virtual time.
  world.clock.scheduleTask(avatar.viewer.session.lifetime, world.clock.now, () => {
    try {
      // Return travel bypasses unsit, sittp, tploc, tplocal and tplm policy.
      world.teleportAvatar(avatar, destination)
    } finally { state.pending = false }
  })
}
