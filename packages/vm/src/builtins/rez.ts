import type { BuiltinImpl, CallContext } from '../runtime.js'
import { rezzedMoving } from './motion.js'
import type { Linkset, LinksetOptions } from '../linkset.js'
import { rezHoldFor, type RezHold } from '../rez-hold.js'
import type { LslType, LslValue, Rotation, Vector } from '../values/types.js'
import { NULL_KEY, ZERO_ROTATION, ZERO_VECTOR, isVector, isRotation } from '../values/types.js'
import { rotateVector, mulRotation } from '../values/ops.js'
import { ruleElementType } from '../values/list-types.js'
import { truncateUtf8 } from '../values/utf8.js'
import { requestKey } from '../keys.js'
import { InventoryType, isEmptyNotecard, type InventoryItem } from '../inventory.js'
import * as C from '../generated/constants.js'
import { sayError, sayOwnerError } from './debug.js'
import { addVec, normalizeQuat } from './helpers.js'
import { resolveSound } from './sound.js'
import { RuntimeError } from '../memory.js'

interface Options {
  position: Vector
  rotation: Rotation
  velocity: Vector
  velocityLocal: boolean
  inherit: boolean
  atRoot: boolean
  param: number
  startString: string
  flags: number | undefined
  acceleration: Vector
  accelerationLocal: boolean
  omega: { axis: Vector; local: boolean; spin: number; gain: number } | undefined
  damage: number | undefined
  damageType: number | undefined
  /** The last REZ_SOUND: only it counts. As given until llRezObjectWithParams resolves it. */
  sound: { sound: string; volume: number; loop: boolean } | undefined
  /** The last REZ_SOUND_COLLIDE: only it counts. As given until llRezObjectWithParams resolves it. */
  collisionSound: { sound: string; volume: number } | undefined
  locks: Vector | undefined
}

/** Relative REZ_POS starts one level up in attachments (root offset or wearer/seat placement). */
function relativeOrigin(ctx: CallContext): Vector {
  const wearer = ctx.linkset.wearer
  if (!wearer) return ctx.prim.regionPosition()
  const root = ctx.linkset.prims[0]!
  const parent = ctx.prim === root ? wearer.sitPlacement ?? wearer : root.params
  return addVec(parent.position, rotateVector(ctx.prim.params.position, parent.rotation))
}

function defaults(ctx: CallContext): Options {
  return {
    position: { ...ctx.prim.regionPosition() }, rotation: { ...ZERO_ROTATION },
    velocity: { ...ZERO_VECTOR }, velocityLocal: false, inherit: false,
    atRoot: false, param: 0, startString: '', flags: undefined,
    acceleration: { ...ZERO_VECTOR }, accelerationLocal: false,
    omega: undefined, damage: undefined, damageType: undefined,
    sound: undefined, collisionSound: undefined, locks: undefined,
  }
}

const REZ_RULES: Readonly<Record<number, readonly [string, readonly LslType[]]>> = {
  [C.REZ_PARAM]: ['REZ_PARAM', ['integer']],
  [C.REZ_FLAGS]: ['REZ_FLAGS', ['integer']],
  [C.REZ_POS]: ['REZ_POS', ['vector', 'integer', 'integer']],
  [C.REZ_ROT]: ['REZ_ROT', ['rotation', 'integer']],
  [C.REZ_VEL]: ['REZ_VEL', ['vector', 'integer', 'integer']],
  [C.REZ_ACCEL]: ['REZ_ACCEL', ['vector', 'integer']],
  [C.REZ_OMEGA]: ['REZ_OMEGA', ['vector', 'integer', 'float', 'float']],
  [C.REZ_DAMAGE]: ['REZ_DAMAGE', ['float']],
  [C.REZ_DAMAGE_TYPE]: ['REZ_DAMAGE_TYPE', ['integer']],
  [C.REZ_SOUND]: ['REZ_SOUND', ['string', 'float', 'integer']],
  [C.REZ_SOUND_COLLIDE]: ['REZ_SOUND_COLLIDE', ['string', 'float']],
  [C.REZ_LOCK_AXES]: ['REZ_LOCK_AXES', ['vector']],
  [C.REZ_PARAM_STRING]: ['REZ_PARAM_STRING', ['string']],
}

/** How many values the REZ_* rule `rule` reads, or undefined for an unknown rule. */
export const rezRuleParams = (rule: number): number | undefined => REZ_RULES[rule]?.[1].length

/** Whether the REZ_* rule at `list[at]` can't be read, which ends the call. */
export const rezRuleFails = (list: readonly LslValue[], at: number): boolean =>
  !matches(list, at, 'integer') || (REZ_RULES[list[at] as number]?.[1].some((type, j) => !matches(list, at + 1 + j, type)) ?? true)

function matches(list: readonly LslValue[], i: number, type: LslType): boolean {
  const value = list[i]
  if (value === undefined) return false
  if (type === 'integer') return typeof value === 'number' && (ruleElementType(list, i) ?? 'integer') === 'integer'
  if (type === 'float') return typeof value === 'number'
  if (type === 'vector') return isVector(value)
  if (type === 'rotation') return isRotation(value)
  return typeof value === 'string'
}

/** The options, or the error text for the first rule that can't be read. Rules count from 1. */
function options(ctx: CallContext, list: readonly LslValue[]): Options | string {
  const o = defaults(ctx)
  for (let i = 0, rule = 1; i < list.length; rule++) {
    if (!matches(list, i, 'integer')) return `Error running rule #${rule}: non-integer rule.`
    const param = list[i++] as number
    const entry = REZ_RULES[param]
    if (!entry) return `Error running rule #${rule}: unknown rule id ${param}.`
    const [ruleName, signature] = entry
    const bad = signature.findIndex((type, j) => !matches(list, i + j, type))
    if (bad >= 0) return `Error running rule #${rule} (${ruleName}): Expecting ${signature[bad]} parameter..`
    const value = list[i]!
    switch (param) {
      case C.REZ_PARAM: o.param = value as number; break
      case C.REZ_FLAGS: o.flags = value as number; break
      case C.REZ_POS:
        o.position = list[i + 1] ? addVec(relativeOrigin(ctx), value as Vector) : { ...value as Vector }
        o.atRoot = !!list[i + 2]
        break
      case C.REZ_ROT:
        o.rotation = normalizeQuat(list[i + 1] ? mulRotation(value as Rotation, ctx.prim.regionRotation()) : value as Rotation)
        break
      case C.REZ_VEL:
        o.velocity = { ...value as Vector }; o.velocityLocal = !!list[i + 1]; o.inherit = !!list[i + 2]
        break
      case C.REZ_ACCEL: o.acceleration = { ...value as Vector }; o.accelerationLocal = !!list[i + 1]; break
      case C.REZ_OMEGA: o.omega = { axis: { ...value as Vector }, local: !!list[i + 1], spin: list[i + 2] as number, gain: list[i + 3] as number }; break
      case C.REZ_DAMAGE: o.damage = value as number; break
      case C.REZ_DAMAGE_TYPE: o.damageType = value as number; break
      case C.REZ_SOUND: o.sound = { sound: value as string, volume: list[i + 1] as number, loop: !!list[i + 2] }; break
      case C.REZ_SOUND_COLLIDE: o.collisionSound = { sound: value as string, volume: list[i + 1] as number }; break
      case C.REZ_LOCK_AXES: o.locks = { ...value as Vector }; break
      case C.REZ_PARAM_STRING: o.startString = truncateUtf8(value as string, 1024); break
    }
    i += signature.length
  }
  return o
}

/** Saved centre offset, before applying the requested rez rotation. */
function centre(object: Linkset): Vector {
  const root = object.prims[0]!
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (const prim of object.prims) {
    const position = prim === root ? ZERO_VECTOR : prim.params.position
    const rotation = prim === root ? ZERO_ROTATION : prim.params.rotation
    const size = prim.params.size
    const axes = [
      rotateVector({ x: size.x / 2, y: 0, z: 0 }, rotation),
      rotateVector({ x: 0, y: size.y / 2, z: 0 }, rotation),
      rotateVector({ x: 0, y: 0, z: size.z / 2 }, rotation),
    ]
    for (const c of ['x', 'y', 'z'] as const) {
      const reach = axes.reduce((n, a) => n + Math.abs(a[c]), 0)
      min[c] = Math.min(min[c], position[c] - reach)
      max[c] = Math.max(max[c], position[c] + reach)
    }
  }
  return rotateVector({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 }, root.params.rotation)
}

function rez(ctx: CallContext, name: string, o: Options): string {
  const item = ctx.prim.inventory.find(i => i.name === name)
  // An empty notecard holds no asset and is refused as a missing object.
  if (!item || isEmptyNotecard(item)) {
    sayError(ctx, `Could not find object '${name}'.`)
    ctx.sleep(1000)
    return ''
  }
  const key = requestKey(ctx, 'rez', ++ctx.linkset.rezCounter)
  // Wrong-type items allocate a key without creating an object.
  const stored = item.object
  if (item.type !== InventoryType.OBJECT || !stored?.prims.length) return key
  const origin = ctx.prim.regionPosition()
  const reach = 10 + Math.hypot(ctx.prim.params.size.x, ctx.prim.params.size.y, ctx.prim.params.size.z) / 2
  if (Math.hypot(o.position.x - origin.x, o.position.y - origin.y, o.position.z - origin.z) > reach) return ''
  const copyable = !!(item.permMask.owner & C.PERM_COPY)
  if (!copyable) {
    ctx.prim.inventory.splice(ctx.prim.inventory.indexOf(item), 1)
    for (const s of ctx.prim.scripts) if (s.running) ctx.linkset.clock.schedule(s, ctx.linkset.clock.now, 'changed', { changes: C.CHANGED_INVENTORY })
  }
  const call: Call = {
    item, stored, key, copyable,
    copy: {
      owner: ctx.linkset.owner, startParameter: o.param, startString: o.startString,
      ...(ctx.linkset.world ? { world: ctx.linkset.world } : {}),
      ...(ctx.linkset.region !== undefined ? { region: ctx.linkset.region } : {}),
    },
    rezzerKey: ctx.prim.key,
    rezzerRootKey: ctx.linkset.prims[0]!.key,
    inherited: o.inherit ? { ...ctx.linkset.rez?.velocity ?? ctx.linkset.world?.sensorProperties.get(ctx.linkset)?.velocity ?? ZERO_VECTOR } : undefined,
  }
  const hold = rezHoldFor(ctx.linkset, item.name)
  if (hold && !hold.scriptsOnly) hold.keep(() => place(ctx, call, o))
  else place(ctx, call, o, hold)
  return key
}

/** What a rez call settled: the object turns up from it now, or when a hold on it is released. */
interface Call {
  item: InventoryItem
  stored: Linkset
  key: string
  copyable: boolean
  copy: LinksetOptions
  rezzerKey: string
  rezzerRootKey: string
  inherited: Vector | undefined
}

/** Make the object a rez call asked for, start it, or let `hold` start it, and tell the rezzer's scripts. */
function place(ctx: CallContext, { item, stored, key, copyable, copy, rezzerKey, rezzerRootKey, inherited }: Call, o: Options, hold?: RezHold): void {
  const object = stored.copy(copy, ctx.linkset)
  const root = object.prims[0]!
  root.key = key
  const offset = o.atRoot ? ZERO_VECTOR : centre(stored)
  root.params.position = { x: o.position.x - offset.x, y: o.position.y - offset.y, z: o.position.z - offset.z }
  root.params.rotation = normalizeQuat(o.rotation)
  if (o.flags !== undefined) {
    if (o.flags & C.REZ_FLAG_PHYSICAL) root.setStatus(C.STATUS_PHYSICS, true)
    if (o.flags & C.REZ_FLAG_PHANTOM) root.setStatus(C.STATUS_PHANTOM, true)
    if (o.flags & C.REZ_FLAG_BLOCK_GRAB_OBJECT) root.setStatus(C.STATUS_BLOCK_GRAB_OBJECT, true)
    if (o.flags & C.REZ_FLAG_DIE_ON_NO_REZZER) root.setStatus(C.STATUS_DIE_ON_NO_REZZER, true)
    root.params.tempOnRez ||= !!(o.flags & C.REZ_FLAG_TEMP)
  }
  if (o.locks) {
    root.setStatus(C.STATUS_ROTATE_X, !o.locks.x)
    root.setStatus(C.STATUS_ROTATE_Y, !o.locks.y)
    root.setStatus(C.STATUS_ROTATE_Z, !o.locks.z)
  }
  let velocity = o.velocityLocal ? rotateVector(o.velocity, root.params.rotation) : o.velocity
  if (inherited) velocity = addVec(velocity, inherited)
  const scale = Math.max(1, Math.abs(velocity.x) / 200, Math.abs(velocity.y) / 200, Math.abs(velocity.z) / 200)
  velocity = root.statusFlags & C.STATUS_PHYSICS ? { x: velocity.x / scale, y: velocity.y / scale, z: velocity.z / scale } : { ...ZERO_VECTOR }
  object.rez = {
    rezzer: ctx.prim, rezzerKey, rezzerRootKey, item,
    copyable, flags: o.flags ?? 0,
    velocity, acceleration: o.acceleration, accelerationLocal: o.accelerationLocal,
  }
  if (o.collisionSound) root.collisionSound = o.collisionSound
  if (o.omega) root.params.omega = {
    axis: o.omega.local ? rotateVector(o.omega.axis, root.params.rotation) : o.omega.axis,
    spinrate: o.omega.spin, gain: o.omega.gain,
  }
  if (o.damage !== undefined) root.params.damage.amount = o.damage
  if (o.damageType !== undefined) root.params.damage.type = o.damageType
  if (o.sound) root.sound.current = { ...o.sound, volume: Math.max(0, Math.min(1, o.sound.volume)), sync: 'none' }
  object.setTemporary(root.params.tempOnRez)
  object.world?.sensorProperties.set(object, { velocity })
  const scripts = object.allScripts()
  if (hold) {
    const heldAt = object.clock.now
    for (const script of scripts) script.rezHeld = true
    hold.keep(() => {
      // A script's own time starts at the release: its timer runs from then.
      const heldFor = object.clock.now - heldAt
      for (const script of scripts) {
        script.rezHeld = false
        if (script.dead) continue
        const view = script.clockView
        if (view.timerIntervalMs > 0) {
          view.timerNextFireMs += heldFor
          view.timerFramesFromMs += heldFor
        }
        script.queueRez(true)
      }
    }, object)
  } else for (const script of scripts) script.queueRez()
  rezzedMoving(object, true)
  object.applyStoppedPastWearChanges()
  object.rootPlaced()
  for (const script of ctx.prim.scripts) {
    if (script.running) ctx.linkset.clock.schedule(script, ctx.linkset.clock.now, 'object_rez', { id: key })
  }  const rezzer = ctx.prim.linkset
  if (root.statusFlags & C.STATUS_DIE_ON_NO_REZZER && (!rezzer || rezzer.dead || !rezzer.peers.includes(rezzer))) object.orphaned()
}

function legacy(atRoot: boolean): BuiltinImpl {
  return (ctx, args) => {
    const o = defaults(ctx)
    o.position = args[1] as Vector; o.velocity = args[2] as Vector
    o.rotation = normalizeQuat(args[3] as Rotation); o.param = args[4] as number; o.atRoot = atRoot
    rez(ctx, args[0] as string, o)
    return undefined
  }
}
export const llRezObject = legacy(false)
export const llRezAtRoot = legacy(true)
export const llRezObjectWithParams: BuiltinImpl = (ctx, args) => {
  const o = options(ctx, args[1] as readonly LslValue[])
  if (typeof o === 'string') {
    // Owner-only error before sound/object lookups; returns immediately without the 1 s delay.
    sayOwnerError(ctx, `llRezObjectWithParams ${o}`)
    return NULL_KEY
  }
  if (o.sound?.sound) {
    const sound = resolveSound(ctx, o.sound.sound)
    if (!sound) return NULL_KEY
    o.sound = { ...o.sound, sound }
  } else o.sound = undefined
  if (o.collisionSound?.sound) {
    const sound = resolveSound(ctx, o.collisionSound.sound)
    if (!sound) return NULL_KEY
    o.collisionSound = { sound, volume: Math.max(0, Math.min(1, Math.fround(o.collisionSound.volume))) }
  } else o.collisionSound = undefined
  return rez(ctx, args[0] as string, o)
}

export const llDerezObject: BuiltinImpl = (ctx, args) => {
  const id = (args[0] as string).toLowerCase(), mode = args[1] as number
  if (![C.DEREZ_DIE, C.DEREZ_MAKE_TEMP, C.DEREZ_TO_INVENTORY].includes(mode)) return 0
  const target = ctx.linkset.peers.find(l => !l.dead && l.prims[0]?.key.toLowerCase() === id && l.region === ctx.linkset.region)
  const provenance = target?.rez
  if (!target || !provenance || !provenance.copyable || target.owner !== ctx.linkset.owner || provenance.rezzerKey !== ctx.prim.key) return 0
  if (mode === C.DEREZ_MAKE_TEMP) {
    // Turning temporary makes the region count the scripts again, as PRIM_TEMP_ON_REZ does.
    if (!target.prims[0]!.params.tempOnRez) target.recountScripts()
    target.setTemporary(true)
    return 1
  }
  if (mode === C.DEREZ_TO_INVENTORY) {
    if (!provenance.rezzer.inventory.includes(provenance.item)) return 0
    const sat = !!target.world?.avatars.some(avatar => avatar.sittingOn?.linkset === target)
    provenance.item.object = target.copy()
    // In-world: the seat's script ran the stand's changed(CHANGED_LINK) before the object went.
    // A script that is stopped, asleep or still in a handler cannot take it before then.
    try {
      if (sat) for (const script of target.allScripts()) {
        if (!script.running || script.wakeAt !== undefined || script.handling) continue
        try {
          script.deliver('changed', { changes: C.CHANGED_LINK })
        } catch (e) {
          // A seat script that crashes has said so on DEBUG_CHANNEL. The caller carries on.
          if (!(e instanceof RuntimeError)) throw e
        }
      }
    } finally {
      target.remove()
    }
    return 1
  }
  target.remove()
  return 1
}

/** Initial rez velocity; this VM does not integrate physical motion. */
export const rezInitialVelocity: BuiltinImpl = ctx => ctx.linkset.rez?.velocity ?? ctx.linkset.world?.sensorProperties.get(ctx.linkset)?.velocity ?? { ...ZERO_VECTOR }

/** The force supplied with REZ_ACCEL, in its requested coordinate frame. */
export const rezInitialForce: BuiltinImpl = ctx => ctx.linkset.rez?.acceleration ?? { ...ZERO_VECTOR }
