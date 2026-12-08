import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { Script } from '../script.js'
import type { Linkset } from '../linkset.js'
import type { WorldAvatar } from '../world.js'
import { ACTIVE, PASSIVE, SCRIPTED, DAMAGEABLE, STATUS_PHYSICS, REGION_FLAG_ALLOW_DAMAGE } from '../generated/constants.js'
import type { LinksetClock } from '../clock.js'
import type { DetectedEntry } from './detected.js'
import { findObjectPrim } from './object-reads.js'
import { sayError } from './debug.js'
import { getOrInit } from './helpers.js'
import { NULL_KEY, ZERO_VECTOR } from '../values/types.js'

/** An avatar supplied by a test; scripts represent its attachments. */
export interface CombatAvatar {
  health: number
  damageEnabled: boolean
  readonly scripts?: readonly Script[]
}

interface RegisteredCombatAvatar extends CombatAvatar { readonly region: string | undefined }
const avatars = new WeakMap<LinksetClock, Map<string, RegisteredCombatAvatar>>()
export const combatAvatars = (script: Script): Map<string, RegisteredCombatAvatar> =>
  getOrInit(avatars, script.linkset.clock, () => new Map())

/** When each avatar's health last caught up with regeneration, and what it was then. */
const regeneratedAt = new WeakMap<object, { at: number, health: number }>()

export function registerCombatAvatar(script: Script, id: string, avatar: CombatAvatar): void {
  const registered = { ...avatar, region: script.linkset.region }
  combatAvatars(script).set(id.toLowerCase(), registered)
  regeneratedAt.set(registered, { at: script.linkset.clock.now, health: avatar.health })
}

// In-world (main grid, 2026-11-23): a damaged avatar's health rose by just over one point
// about every 6 seconds, on a schedule that did not restart when it was damaged.
const REGENERATION_MS = 6000

/** An avatar that damage can reach: one supplied by setCombatAvatar, or a world avatar. */
interface Combatant {
  readonly region: string | undefined
  readonly damageEnabled: boolean
  readonly attachments: readonly Script[]
  readonly seat: Linkset | undefined
  health(now: number): number
  setHealth(health: number): void
}

function regenerate(holder: object, health: number, now: number): number {
  const since = regeneratedAt.get(holder)?.at ?? now
  const ticks = Math.floor(now / REGENERATION_MS) - Math.floor(since / REGENERATION_MS)
  const result = ticks > 0 && health > 0 ? Math.min(100, health + ticks) : health
  regeneratedAt.set(holder, { at: now, health: result })
  return result
}

/**
 * A world avatar regenerates from when it was added, and from whenever its health is set,
 * by a test or by damage.
 */
export function startRegeneration(avatar: WorldAvatar, clock: { readonly now: number }): void {
  const details = avatar.objectDetails
  let health = details.health
  regeneratedAt.set(avatar, { at: clock.now, health: health ?? 100 })
  Object.defineProperty(details, 'health', {
    enumerable: true,
    configurable: true,
    get: () => health,
    set: (value: number | undefined) => {
      health = value
      regeneratedAt.set(avatar, { at: clock.now, health: value ?? 100 })
    },
  })
}

/** A world avatar's health, caught up with regeneration. */
export function worldAvatarHealth(avatar: WorldAvatar, now: number): number {
  return avatar.objectDetails.health = regenerate(avatar, avatar.objectDetails.health ?? 100, now)
}

function worldAvatar(ctx: CallContext, id: string): WorldAvatar | undefined {
  return ctx.linkset.world?.avatars.find((a) => a.key.toLowerCase() === id)
}

function combatant(ctx: CallContext, id: string): Combatant | undefined {
  const avatar = worldAvatar(ctx, id)
  const seat = avatar?.sittingOn?.linkset ?? undefined
  const registered = combatAvatars(ctx.script).get(id)
  if (registered) {
    return {
      region: registered.region,
      damageEnabled: registered.damageEnabled,
      attachments: registered.scripts ?? [],
      seat,
      health: (now) => registered.health = regenerate(registered, registered.health, now),
      setHealth: (health) => { registered.health = health; regeneratedAt.set(registered, { at: ctx.linkset.clock.now, health }) },
    }
  }
  if (!avatar) return undefined
  const world = ctx.linkset.world!
  return {
    region: avatar.region,
    damageEnabled: ((world.region(avatar.region).flags ?? 0) & REGION_FLAG_ALLOW_DAMAGE) !== 0,
    attachments: world.linksets
      .filter((l) => !l.dead && l.attachment?.avatar.toLowerCase() === id)
      .flatMap((l) => l.allScripts()),
    seat,
    health: (now) => worldAvatarHealth(avatar, now),
    setHealth: (health) => { avatar.objectDetails.health = health },
  }
}

const live = (s: Script) => s.running && !s.dead

/** One script's on_damage for a damage in progress. */
interface Delivery {
  readonly script: Script
  readonly payload: Record<string, unknown>
  readonly damage: Damage
  active: boolean
  readonly complete: () => void
}
const deliveries = new WeakMap<LinksetClock, Set<Delivery>>()

/**
 * Damage aimed at one target in one moment. It reaches the object's scripts (or the seat's),
 * then the scripts worn by each avatar it reaches, then changes their health, then says
 * final_damage to everyone it reached.
 */
interface Damage {
  readonly key: unknown
  readonly at: number
  readonly clock: LinksetClock
  readonly seat: Linkset | undefined
  /** The seat's scripts when the damage began; a prim unlinked meanwhile still hears final_damage. */
  readonly seatScripts: readonly Script[]
  readonly riders: readonly Combatant[]
  /** Who may adjust it: nobody for an avatar's own attachment, nobody when the region forbids it. */
  readonly adjust: boolean
  readonly seatEntries: DetectedEntry[]
  /** What each rider's worn scripts see and adjust, in the order of `riders`. */
  riderEntries: DetectedEntry[][]
  phase: 'seat' | 'riders' | 'done'
  /** The phase whose handlers were asked first; a new hit can join only while it lasts. */
  joinPhase: 'seat' | 'riders' | 'done'
  pending: Delivery[]
  /** Scripts that changed state in their handler, which costs them the final_damage. */
  readonly noFinal: Set<Script>
}
const inFlight = new WeakMap<LinksetClock, Map<unknown, Damage>>()

/** Called when a damage handler starts and finishes, including suspension/abandonment. */
export function enterDamageEvent(payload: Record<string, unknown>): void {
  const delivery = payload['__damageDelivery'] as Delivery | undefined
  if (delivery) delivery.active = true
}
export function leaveDamageEvent(payload: Record<string, unknown>): void {
  const delivery = payload['__damageDelivery'] as Delivery | undefined
  if (!delivery) return
  delivery.active = false
  delivery.complete()
}

/**
 * A state change inside on_damage ends that script's part at once: the damage goes on
 * without waiting for state_exit or state_entry, and the script gets no final_damage.
 */
export function leaveDamageOnStateChange(script: Script): void {
  for (const delivery of deliveries.get(script.linkset.clock) ?? []) {
    if (delivery.script === script && delivery.active) {
      delivery.damage.noFinal.add(script)
      delivery.complete()
    }
  }
}

/** Release a barrier when reset, state change, death or queue overflow drops its event. */
export function flushDamageEvents(clock: LinksetClock): void {
  const pending = deliveries.get(clock)
  if (!pending?.size) return
  const queued = new Set(clock.pendingEvents().map((e) => e.payload))
  // Snapshot: complete() removes the delivery from the set while this loop runs.
  // oxlint-disable-next-line no-useless-spread
  for (const delivery of [...pending]) {
    const parked = delivery.script.parkedEvents.some((event) => event.payload === delivery.payload)
    if (!delivery.script.dead && (delivery.active || queued.has(delivery.payload) || parked)) continue
    delivery.complete()
  }
}

/**
 * Ask every on_damage handler in each group of scripts to adjust that group's entries; true
 * when there is someone to wait for.
 */
function askToAdjust(damage: Damage, groups: readonly (readonly [readonly Script[], DetectedEntry[]])[]): boolean {
  const adjusters = damage.adjust
    ? groups.flatMap(([scripts, entries]) => scripts.filter((s) => live(s) && s.handles('on_damage')).map((s) => [s, entries] as const))
    : []
  const pending = getOrInit(deliveries, damage.clock, () => new Set())
  let remaining = adjusters.length
  damage.pending = adjusters.map(([script, entries]) => {
    const payload: Record<string, unknown> = { num_detected: entries.length, detected: entries }
    let done = false
    const delivery: Delivery = {
      script, payload, damage, active: false,
      complete: () => {
        if (done) return
        done = true
        delivery.active = false
        deliveries.get(damage.clock)?.delete(delivery)
        if (--remaining === 0) advance(damage)
      },
    }
    payload['__damageDelivery'] = delivery
    pending.add(delivery)
    damage.clock.schedule(script, damage.clock.now, 'on_damage', payload)
    return delivery
  })
  return damage.pending.length > 0
}

function riderGroups(damage: Damage): [readonly Script[], DetectedEntry[]][] {
  return damage.riders.map((rider, i) => [rider.attachments, damage.riderEntries[i]!])
}

/** The avatars' scripts see the damage as the seat left it: adjusted, with that as its original. */
function forRiders(entry: DetectedEntry): DetectedEntry {
  const amount = entry.damage!.amount
  return { ...entry, damage: { amount, original: amount, type: entry.damage!.type } }
}

/** Move the damage on to its next phase once nobody in the current one is still adjusting. */
function advance(damage: Damage): void {
  if (damage.phase === 'seat') {
    damage.phase = 'riders'
    damage.riderEntries = damage.riders.map(() => damage.seatEntries.map(forRiders))
    if (askToAdjust(damage, riderGroups(damage))) return
  }
  damage.phase = 'done'
  if (inFlight.get(damage.clock)?.get(damage.key) === damage) inFlight.get(damage.clock)!.delete(damage.key)
  for (const rider of damage.riders) {
    for (const entry of damage.riderEntries[damage.riders.indexOf(rider)]!) applyToAvatar(damage.clock, rider, entry.damage!.amount)
  }
  const tell = (scripts: readonly Script[], entries: readonly DetectedEntry[]) => {
    for (const s of scripts) if (!damage.noFinal.has(s)) queueFinal(damage.clock, s, entries, damage)
  }
  tell(damage.seatScripts, damage.seatEntries)
  damage.riders.forEach((rider, i) => tell(rider.attachments, damage.riderEntries[i]!))
}

function applyToAvatar(clock: LinksetClock, avatar: Combatant, amount: number): void {
  const before = avatar.health(clock.now)
  const after = Math.max(0, Math.min(100, before - amount))
  avatar.setHealth(after)
  if (before <= 0 || after > 0) return
  // At zero health, worn scripts receive on_death, health immediately resets to 100, and final_damage follows.
  avatar.setHealth(100)
  for (const s of avatar.attachments) {
    if (!live(s) || !s.handles('on_death')) continue
    clock.schedule(s, clock.now, 'on_death')
    // A final_damage already waiting stays ahead of on_death; this damage's comes after it.
    finals.delete(s)
  }
}

/** Each script's final_damage events still waiting, by target. */
const finals = new WeakMap<Script, Map<unknown, { readonly payload: Record<string, unknown>, readonly hitAt: number }>>()

/**
 * Hits on one target in the same moment arrive at a script as one final_damage, with every hit
 * in num_detected, as long as that event has not started. Hits from different moments, or on
 * different targets, that finish together keep their own final_damage.
 */
function queueFinal(clock: LinksetClock, script: Script, entries: readonly DetectedEntry[], damage: Damage): void {
  if (!live(script) || !script.handles('final_damage')) return
  const byTarget = getOrInit(finals, script, () => new Map())
  const waiting = byTarget.get(damage.key)
  if (waiting?.hitAt === damage.at && clock.pendingEvents().some((e) => e.payload === waiting.payload && e.at === clock.now && e.target === script)) {
    const detected = waiting.payload['detected'] as DetectedEntry[]
    detected.push(...entries)
    waiting.payload['num_detected'] = detected.length
    return
  }
  const payload = { num_detected: entries.length, detected: [...entries] }
  byTarget.set(damage.key, { payload, hitAt: damage.at })
  clock.schedule(script, clock.now, 'final_damage', payload)
}

/**
 * A damage in progress that a new hit can still join: it is in its first phase and nobody has
 * started handling it.
 */
function joinable(damage: Damage | undefined, clock: LinksetClock): damage is Damage {
  if (!damage || damage.at !== clock.now || damage.phase === 'done' || damage.phase !== damage.joinPhase) return false
  const queued = new Set(clock.pendingEvents().map((e) => e.payload))
  return damage.pending.every((d) => !d.active && queued.has(d.payload))
}

function start(ctx: CallContext, key: unknown, entry: DetectedEntry, seat: Linkset | undefined, riders: readonly Combatant[], adjust: boolean): void {
  const clock = ctx.linkset.clock
  const byTarget = getOrInit(inFlight, clock, () => new Map())
  const current = byTarget.get(key)
  if (joinable(current, clock)) {
    // Hits in the same moment coalesce into a single on_damage per phase; seatless handlers forward straight to riders.
    if (current.seat) current.seatEntries.push(entry)
    if (current.phase === 'riders') for (const entries of current.riderEntries) entries.push(current.seat ? forRiders(entry) : entry)
    for (const d of current.pending) d.payload['num_detected'] = (d.payload['detected'] as DetectedEntry[]).length
    return
  }
  const damage: Damage = {
    key, at: clock.now, clock, seat, seatScripts: seat?.allScripts() ?? [], riders, adjust, noFinal: new Set(),
    seatEntries: seat ? [entry] : [], riderEntries: seat ? [] : riders.map(() => [entry]), phase: seat ? 'seat' : 'riders',
    joinPhase: 'done', pending: [],
  }
  byTarget.set(key, damage)
  const waiting = seat
    ? askToAdjust(damage, [[damage.seatScripts, damage.seatEntries]])
    : askToAdjust(damage, riderGroups(damage))
  if (!waiting) advance(damage)
  damage.joinPhase = damage.phase
}

export const llGetHealth: BuiltinImpl = (ctx, args) => {
  const id = (args[0] as string).toLowerCase()
  const prim = findObjectPrim(ctx, id)
  if (prim) return prim.params.health
  const avatar = combatant(ctx, id)
  if (avatar) return avatar.region === ctx.linkset.region ? avatar.health(ctx.linkset.clock.now) : 0
  // The owner is the one implicit avatar, as with the other agent builtins.
  const ownerPresent = id !== NULL_KEY && ctx.linkset.peers.some(
    (l) => l.region === ctx.linkset.region && l.owner.toLowerCase() === id,
  )
  return ownerPresent ? 100 : 0
}

export const llSetDamage: BuiltinImpl = (ctx, args) => {
  ctx.prim.params.damage.amount = args[0] as number
  return undefined
}

export const llAdjustDamage: BuiltinImpl = (ctx, args) => {
  const context = ctx.state.detectedStack.at(-1)
  // Warns owner and continues if called outside on_damage (including final_damage, on_death, state_exit, state_entry).
  if (context?.event !== 'on_damage') {
    sayError(ctx, 'llAdjustDamage may only be called from the on_damage() event handler')
    return undefined
  }
  // Negative or out-of-range indices inside on_damage are ignored silently.
  const damage = context.entries[args[0] as number]?.damage
  if (damage) damage.amount = args[1] as number
  return undefined
}

export const llDamage: BuiltinImpl = (ctx, args) => {
  if (!ctx.linkset.damageEnabled) return undefined
  const id = (args[0] as string).toLowerCase()
  const prim = findObjectPrim(ctx, id)
  // Only an object's non-worn root takes damage (child or attachment keys are ignored).
  if (prim && (prim !== prim.linkset!.prims[0] || prim.linkset!.attachment)) return undefined
  const avatar = prim ? undefined : combatant(ctx, id)
  if (prim) {
    if (!prim.linkset!.damageEnabled) return undefined
  } else if (!avatar?.damageEnabled || avatar.region !== ctx.linkset.region) return undefined
  const amount = args[1] as number
  // Hits are not refused or rate-throttled regardless of sender owner.
  const entry: DetectedEntry = {
    key: ctx.prim.key,
    name: ctx.prim.name,
    owner: ctx.linkset.owner,
    rezzer: ctx.linkset.owner,
    pos: ctx.prim.regionPosition(),
    rot: ctx.prim.regionRotation(),
    vel: ZERO_VECTOR,
    linkNumber: 0,
    type: SCRIPTED | ((ctx.linkset.prims[0]!.statusFlags & STATUS_PHYSICS) ? ACTIVE : PASSIVE)
      | (ctx.linkset.allScripts().some((s) => live(s) && (s.handles('on_damage') || s.handles('final_damage'))) ? DAMAGEABLE : 0),
    damage: { amount, original: amount, type: args[2] as number },
  }
  const adjustAllowed = ctx.linkset.world?.region(ctx.linkset.region).env?.['allow_damage_adjust'] !== '0'
  if (prim) {
    const target = prim.linkset!
    // Seat damage reaches seat scripts first, then riders' worn scripts.
    const sitters = (ctx.linkset.world?.avatars ?? [])
      .filter((a) => a.sittingOn?.linkset === target)
      .map((a) => combatant(ctx, a.key.toLowerCase()))
      .filter((c): c is Combatant => !!c?.damageEnabled)
    start(ctx, target, entry, target, sitters, adjustAllowed)
    return undefined
  }
  // Damage from an avatar's own attachment skips on_damage (including on any seat).
  const own = ctx.linkset.attachment?.avatar.toLowerCase() === id
    || avatar!.attachments.some((s) => s.linkset === ctx.linkset)
  // Seated avatar damage goes to seat scripts first (unless dealt by the seat itself), then to worn scripts.
  const seat = own || avatar!.seat === ctx.linkset ? undefined : avatar!.seat
  // Keep direct, seat-bypassed, and own-attachment damage paths distinct.
  start(ctx, `${own ? 'own' : seat ? 'seated' : 'avatar'}:${id}`, entry, seat, [avatar!], adjustAllowed && !own)
  return undefined
}
