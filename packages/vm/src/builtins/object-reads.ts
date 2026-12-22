import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { Prim } from '../prim.js'
import type { WorldAvatar } from '../world.js'
import type { PrimShape } from '../prim-params.js'
import type { Script } from '../script.js'
import { NULL_KEY, ZERO_ROTATION, ZERO_VECTOR, type LslType, type LslValue, type Vector } from '../values/types.js'
import { rotateVector } from '../values/ops.js'
import { markLuaResult, typedList, type LuaResultKind } from '../values/list-types.js'
import { isRuleInt } from './helpers.js'
import { objectDetailLuaKind } from './slua-result-kinds.js'
import { formatTimestamp } from './time.js'
import { worldAvatarHealth } from './damage.js'
import {
  LINK_THIS,
  PRIM_HOLE_CIRCLE,
  PRIM_HOLE_DEFAULT,
  PRIM_HOLE_TRIANGLE,
  OBJECT_ACCOUNT_LEVEL,
  OBJECT_ANIMATED_COUNT,
  OBJECT_ANIMATED_SLOTS_AVAILABLE,
  OBJECT_ATTACHED_POINT,
  OBJECT_ATTACHED_SLOTS_AVAILABLE,
  OBJECT_BODY_SHAPE_TYPE,
  OBJECT_CHARACTER_TIME,
  OBJECT_CLICK_ACTION,
  OBJECT_CREATION_TIME,
  OBJECT_CREATOR,
  OBJECT_DAMAGE,
  OBJECT_DAMAGE_TYPE,
  OBJECT_DESC,
  OBJECT_GROUP,
  OBJECT_GROUP_TAG,
  OBJECT_HEALTH,
  OBJECT_HOVER_HEIGHT,
  OBJECT_LAST_OWNER_ID,
  OBJECT_LINK_NUMBER,
  OBJECT_LOCKED,
  OBJECT_MASS,
  OBJECT_MATERIAL,
  OBJECT_NAME,
  OBJECT_OMEGA,
  OBJECT_OWNER,
  OBJECT_PATHFINDING_TYPE,
  MASK_COMBINED,
  OBJECT_PERMS,
  OBJECT_PERMS_COMBINED,
  OBJECT_PHANTOM,
  OBJECT_PHYSICS,
  OBJECT_PHYSICS_COST,
  OBJECT_POS,
  OBJECT_PRIM_COUNT,
  OBJECT_PRIM_EQUIVALENCE,
  OBJECT_RENDER_WEIGHT,
  OBJECT_REZZER_KEY,
  OBJECT_REZ_TIME,
  OBJECT_ROOT,
  OBJECT_ROT,
  OBJECT_RUNNING_SCRIPT_COUNT,
  OBJECT_SCALE,
  OBJECT_SCRIPT_MEMORY,
  OBJECT_SCRIPT_TIME,
  OBJECT_SELECT_COUNT,
  OBJECT_SERVER_COST,
  OBJECT_SIT_COUNT,
  OBJECT_STREAMING_COST,
  OBJECT_TEMP_ATTACHED,
  OBJECT_TEMP_ON_REZ,
  OBJECT_TEXT,
  OBJECT_TEXT_ALPHA,
  OBJECT_TEXT_COLOR,
  OBJECT_TOTAL_INVENTORY_COUNT,
  OBJECT_TOTAL_SCRIPT_COUNT,
  OBJECT_UNKNOWN_DETAIL,
  OBJECT_VELOCITY,
  OBJECT_VOLUME_DETECT,
  PERM_ALL,
  PRIM_PHYSICS_SHAPE_NONE,
  PRIM_ROTATION,
  PRIM_TEXT,
  PRIM_TYPE_CYLINDER,
  PRIM_TYPE_PRISM,
  PRIM_TYPE_SPHERE,
  STATUS_PHANTOM,
  STATUS_PHYSICS,
} from '../generated/constants.js'

const KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The prim with key `id` in a live linkset in the caller's region, matched without regard to case. */
export function findObjectPrim(ctx: CallContext, id: string): Prim | undefined {
  if (!KEY_PATTERN.test(id) || id === NULL_KEY) return undefined
  const wanted = id.toLowerCase()
  const { peers, region } = ctx.linkset
  for (const linkset of peers.filter((l) => l.region === region && !l.dead)) {
    const prim = linkset.prims.find((p) => p.key.toLowerCase() === wanted)
    if (prim) return prim
  }
  return undefined
}

/** The avatar with key `id` in the caller's region or marked present by a test, matched without regard to case. */
function findObjectAvatar(ctx: CallContext, id: string): WorldAvatar | undefined {
  if (!KEY_PATTERN.test(id) || id === NULL_KEY) return undefined
  const wanted = id.toLowerCase()
  const avatar = ctx.linkset.world?.avatars.find(a => a.key.toLowerCase() === wanted)
  const present = avatar && (ctx.state.agentPresence.get(wanted) ?? ctx.linkset.world!.avatarInRegion(avatar, ctx.linkset.region))
  return present ? avatar : undefined
}

/** An avatar that is not in the caller's region, which still knows it, and how. */
function lingering(ctx: CallContext, id: string) {
  const world = ctx.linkset.world
  const avatar = world?.avatars.find(a => a.key.toLowerCase() === id.toLowerCase())
  const known = avatar && world!.lingeringAvatar(avatar, ctx.linkset.region)
  return known ? { avatar: avatar!, ...known } : undefined
}

/** An avatar that has left the caller's region, which still knows its names for a while. */
export const lingeringAvatar = (ctx: CallContext, id: string): WorldAvatar | undefined => lingering(ctx, id)?.avatar

const keyArg = (args: Parameters<BuiltinImpl>[1]) => (args[0] as string | undefined) ?? ''
const rootOf = (prim: Prim): Prim => prim.linkset?.prims[0] ?? prim
const primsOf = (prim: Prim): readonly Prim[] => prim.linkset?.prims ?? [prim]

const TRIANGLE = (3 * Math.sqrt(3)) / 16
/** Second Life's physics draws a hollow's circle as a nine-sided polygon. */
const NONAGON = 4.5 * 0.25 * Math.sin((2 * Math.PI) / 9)

/** A box, cylinder or prism: a profile extruded along a straight path. */
type Extrusion = Extract<PrimShape, { topSize: Vector }>

/** Area of a hole of each PRIM_HOLE_* shape, in a unit profile. */
function holeArea(shape: Extrusion): number {
  switch (shape.hole === PRIM_HOLE_DEFAULT ? shape.kind : shape.hole) {
    case PRIM_HOLE_CIRCLE:
    case PRIM_TYPE_CYLINDER:
      return NONAGON
    case PRIM_HOLE_TRIANGLE:
    case PRIM_TYPE_PRISM:
      return TRIANGLE
    default:
      return 1
  }
}

/** Area of a unit profile: a solid cylinder is a true circle, a hollow one a nonagon. */
function profileArea(shape: Extrusion): number {
  switch (shape.kind) {
    case PRIM_TYPE_CYLINDER:
      return shape.hollow > 0 ? NONAGON : Math.PI / 4
    case PRIM_TYPE_PRISM:
      return TRIANGLE
    default:
      return 1
  }
}

/**
 * Volume of a prim's physics shape in cubic metres. Boxes, cylinders and
 * prisms are extrusions, so a path cut and a taper scale the volume by
 * their share of the profile, and a hollow takes out its hole: the hole's
 * shape scaled by the hollow, or by half the hollow in a prism. Two axes
 * tapering toward opposite ends leave less volume than two tapering toward
 * the same end. A sphere is a whole ellipsoid, whatever its cut, hollow or
 * dimple. Other shapes read as a solid box of their size.
 */
function volume(prim: Prim): number {
  const { size, shape } = prim.params
  const box = size.x * size.y * size.z
  if ('topSize' in shape) {
    const scale = shape.kind === PRIM_TYPE_PRISM ? shape.hollow / 2 : shape.hollow
    const solid = profileArea(shape) - scale * scale * holeArea(shape)
    const cut = shape.cut.y - shape.cut.x
    const tx = 1 - shape.topSize.x
    const ty = 1 - shape.topSize.y
    const taper = 1 - (Math.abs(tx) + Math.abs(ty)) / 2 + (tx * ty >= 0 ? Math.abs(tx * ty) / 3 : Math.abs(tx * ty) / 6)
    return box * solid * cut * taper
  }
  if (shape.kind === PRIM_TYPE_SPHERE) return (box * Math.PI) / 6
  return box
}

/** Mass in kilograms: volume times density, or 0 for a prim with no physics shape. */
function primMass(prim: Prim): number {
  if (prim.params.physicsShapeType === PRIM_PHYSICS_SHAPE_NONE) return 0
  return volume(prim) * prim.params.physicsMaterial.density
}

/** Mass of the whole linkset in kilograms. */
function linksetMass(prim: Prim): number {
  return primsOf(prim).reduce((sum, p) => sum + primMass(p), 0)
}

/**
 * The linkset's bounding box, relative to the root and in its frame,
 * leaving out children with no physics shape. Each prim is a box of its
 * size with rounded edges: every half-size is at least 0.025 m, and the
 * edges round off by the smaller of 0.05 m and half the smallest half-size.
 */
function boundingBox(prim: Prim): [Vector, Vector] {
  const root = rootOf(prim)
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (const p of primsOf(prim)) {
    if (p !== root && p.params.physicsShapeType === PRIM_PHYSICS_SHAPE_NONE) continue
    const { size, position, rotation } = p.params
    const half = { x: Math.max(size.x / 2, 0.025), y: Math.max(size.y / 2, 0.025), z: Math.max(size.z / 2, 0.025) }
    const round = Math.min(0.05, Math.min(half.x, half.y, half.z) / 2)
    const centre = p === root ? ZERO_VECTOR : position
    const turn = p === root ? ZERO_ROTATION : rotation
    const axes = [
      rotateVector({ x: half.x - round, y: 0, z: 0 }, turn),
      rotateVector({ x: 0, y: half.y - round, z: 0 }, turn),
      rotateVector({ x: 0, y: 0, z: half.z - round }, turn),
    ]
    for (const c of ['x', 'y', 'z'] as const) {
      const reach = axes.reduce((sum, a) => sum + Math.abs(a[c]), 0) + round
      min[c] = Math.min(min[c], centre[c] - reach)
      max[c] = Math.max(max[c], centre[c] + reach)
    }
  }
  return [min, max]
}

/** llKey2Name(key id) returns the local prim or avatar's legacy name, or "". */
export const llKey2Name: BuiltinImpl = (ctx, args) => {
  const id = keyArg(args)
  return findObjectPrim(ctx, id)?.name ?? (findObjectAvatar(ctx, id) ?? lingeringAvatar(ctx, id))?.name ?? ''
}

/** llGetObjectPrimCount(key id) — prims in the linkset holding `id`, or 0. An attachment reads 0. */
export const llGetObjectPrimCount: BuiltinImpl = (ctx, args) => {
  const prim = findObjectPrim(ctx, keyArg(args))
  return prim && !prim.linkset?.attachment ? primsOf(prim).length : 0
}

/**
 * llGetObjectLinkKey(key id, integer link) — the key of link `link` in the
 * linkset holding `id`, which is one of its prims or an avatar seated on it.
 * Link 0 is the root (or a lone prim), LINK_THIS is `id` itself, and links
 * past the prims are the seated avatars. An avatar that sits on nothing
 * answers for links 0, 1 and LINK_THIS with its own key.
 */
export const llGetObjectLinkKey: BuiltinImpl = (ctx, args) => {
  const avatar = findObjectAvatar(ctx, keyArg(args))
  const link = (args[1] as number | undefined) ?? 0
  const prim = findObjectPrim(ctx, keyArg(args)) ?? avatar?.sittingOn
  // An avatar that sits on nothing is links 0 and 1 of itself.
  if (!prim) return avatar && (link === LINK_THIS || link === 0 || link === 1) ? avatar.key : NULL_KEY
  if (link === LINK_THIS) return avatar?.key ?? prim.key
  const prims = primsOf(prim)
  if (link === 0 || (link === 1 && prims.length === 1)) return rootOf(prim).key
  return (prims.find((p) => p.linkNumber === link) ?? prim.linkset?.sitterAt(link))?.key ?? NULL_KEY
}

/**
 * llGetObjectMass(key id) — for a root or lone prim, the linkset's mass; for
 * a child, its own mass. Second Life keeps a child's mass from when it was
 * linked; here it follows the child's current shape.
 */
export const llGetObjectMass: BuiltinImpl = (ctx, args) => {
  const prim = findObjectPrim(ctx, keyArg(args))
  if (!prim) return 0
  return (rootOf(prim) === prim ? linksetMass(prim) : primMass(prim)) / 100
}

/** llGetBoundingBox(key id) — [min, max] of the linkset holding `id`, or [] for no prim. */
export const llGetBoundingBox: BuiltinImpl = (ctx, args) => {
  const prim = findObjectPrim(ctx, keyArg(args))
  return prim ? boundingBox(prim) : []
}

/** llGetGeometricCenter() — the mean of the prims' positions relative to the root, in its frame. */
export const llGetGeometricCenter: BuiltinImpl = (ctx) => {
  const prims = ctx.linkset.prims
  const root = prims[0]
  const sum = { x: 0, y: 0, z: 0 }
  for (const p of prims) {
    if (p === root) continue
    sum.x += p.params.position.x
    sum.y += p.params.position.y
    sum.z += p.params.position.z
  }
  const n = Math.max(prims.length, 1)
  return { x: sum.x / n, y: sum.y / n, z: sum.z / n }
}

type Entry = readonly [LslValue, LslType]

/**
 * The object's base, owner, group, everyone and next-owner masks. In-world, base and owner were the
 * AND over every prim of the linkset, read from any prim, and next owner the root's. The group mask
 * comes from `groupFrom`: the root for llGetObjectPermMask, the prim itself for OBJECT_PERMS. The
 * everyone mask is the root's here, but that is not measured: setting it never reached the region.
 */
function objectPerms(prim: Prim, groupFrom = rootOf(prim)): number[] {
  const m = rootOf(prim).permMask
  const [base, owner] = primsOf(prim).reduce(([b, o], { permMask: p }) => [b & p.base, o & p.owner], [m.base, m.owner])
  return [base, owner, groupFrom.permMask.group, m.everyone, m.next]
}

/** The object's masks ANDed with those of every item in every prim's inventory. */
function combinedPerms(prim: Prim): number[] {
  return primsOf(prim)
    .flatMap((p) => p.inventory)
    .reduce(
      (masks, { permMask: m }) => [masks[0]! & m.base, masks[1]! & m.owner, masks[2]! & m.group, masks[3]! & m.everyone, masks[4]! & m.next],
      objectPerms(prim),
    )
}

const scriptsOf = (prim: Prim): Script[] => primsOf(prim).flatMap((p) => p.scripts)
/** What OBJECT_SCRIPT_MEMORY counts for an SLua script, whatever its limit or use. */
const SLUA_SCRIPT_MEMORY = 4096

function timestamp(prim: Prim, at: number): string {
  const start = prim.linkset?.clock.startUnixTime ?? 0
  return formatTimestamp(Math.floor(start * 1e6 + at * 1000))
}

/** The entries one OBJECT_* flag gives for `prim`, or undefined for a number that is not a flag. */
const int = (v: number): Entry[] => [[v, 'integer']]
const float = (v: number): Entry[] => [[v, 'float']]
const primText = (prim: Prim) => prim.getPrimParam(PRIM_TEXT, [], 0)?.values ?? ['', ZERO_VECTOR, 1]

function detail(prim: Prim, flag: number): Entry[] | undefined {
  const root = rootOf(prim)
  const owner = prim.linkset?.owner ?? NULL_KEY
  const count = primsOf(prim).length
  switch (flag) {
    case OBJECT_NAME:
      return [[prim.name, 'string']]
    case OBJECT_DESC:
      return [[prim.description, 'string']]
    case OBJECT_POS:
      return [[prim.regionPosition(), 'vector']]
    case OBJECT_ROT:
      return [[prim.getPrimParam(PRIM_ROTATION, [], 0)!.values[0]!, 'rotation']]
    case OBJECT_VELOCITY:
      return [[prim.linkset?.rez?.velocity ?? prim.linkset?.world?.sensorProperties.get(prim.linkset)?.velocity ?? ZERO_VECTOR, 'vector']]
    case OBJECT_OMEGA: {
      const { axis, spinrate } = root.params.omega
      return [[{ x: axis.x * spinrate, y: axis.y * spinrate, z: axis.z * spinrate }, 'vector']]
    }
    case OBJECT_OWNER:
      return [[owner, 'key']]
    case OBJECT_CREATOR:
      return [[prim.creator, 'key']]
    case OBJECT_REZZER_KEY:
      return [[prim.linkset?.rez?.rezzerKey ?? owner, 'key']]
    case OBJECT_GROUP:
      return [[prim.linkset?.group ?? NULL_KEY, 'key']]
    case OBJECT_LAST_OWNER_ID:
      return [[NULL_KEY, 'key']]
    case OBJECT_ROOT:
      return [[root.key, 'key']]
    case OBJECT_RUNNING_SCRIPT_COUNT:
      return int(scriptsOf(prim).filter((s) => s.running && !s.dead).length)
    case OBJECT_TOTAL_SCRIPT_COUNT:
      return int(scriptsOf(prim).length)
    case OBJECT_SCRIPT_MEMORY:
      return int(scriptsOf(prim).reduce((sum, s) => sum + (s.language === 'slua' ? SLUA_SCRIPT_MEMORY : s.memoryLimit), 0))
    case OBJECT_PRIM_EQUIVALENCE:
    case OBJECT_PRIM_COUNT:
      return int(count)
    case OBJECT_SERVER_COST:
      return float(Math.min(count, count / 2 + (prim.linkset?.countedScripts ?? 0) / 4))
    case OBJECT_PHYSICS_COST:
      return float(count)
    case OBJECT_SCRIPT_TIME:
    case OBJECT_STREAMING_COST:
    case OBJECT_CHARACTER_TIME:
    case OBJECT_HOVER_HEIGHT:
      return float(0)
    case OBJECT_HEALTH:
      return float(prim.params.health)
    case OBJECT_DAMAGE:
      return float(prim.params.damage.amount)
    case OBJECT_DAMAGE_TYPE:
      return int(prim.params.damage.type)
    case OBJECT_BODY_SHAPE_TYPE:
      return float(-1)
    case OBJECT_ACCOUNT_LEVEL:
      return int(-1)
    case OBJECT_ATTACHED_POINT:
      return int(prim.linkset?.attachment?.point ?? 0)
    case OBJECT_TEMP_ATTACHED:
      return int(prim === root && prim.linkset?.attachment?.temporary ? 1 : 0)
    case OBJECT_PATHFINDING_TYPE:
    case OBJECT_RENDER_WEIGHT:
    case OBJECT_ATTACHED_SLOTS_AVAILABLE:
    case OBJECT_SELECT_COUNT:
    case OBJECT_SIT_COUNT:
    case OBJECT_ANIMATED_COUNT:
    case OBJECT_ANIMATED_SLOTS_AVAILABLE:
    case OBJECT_LOCKED:
    case OBJECT_VOLUME_DETECT:
      return int(0)
    case OBJECT_PHYSICS:
      return int((root.statusFlags & STATUS_PHYSICS) !== 0 ? 1 : 0)
    case OBJECT_PHANTOM:
      return int((root.statusFlags & STATUS_PHANTOM) !== 0 ? 1 : 0)
    case OBJECT_TEMP_ON_REZ:
      return int(root.params.tempOnRez ? 1 : 0)
    case OBJECT_CLICK_ACTION:
      return int(prim.params.clickAction)
    case OBJECT_MATERIAL:
      return int(prim.params.material)
    case OBJECT_TOTAL_INVENTORY_COUNT:
      return int(primsOf(prim).reduce((sum, p) => sum + p.inventory.length, 0))
    case OBJECT_LINK_NUMBER:
      return int(prim.linkNumber)
    case OBJECT_MASS:
      return float(linksetMass(prim))
    case OBJECT_GROUP_TAG:
      return [['', 'string']]
    case OBJECT_CREATION_TIME:
      return [[timestamp(prim, prim.createdAt), 'string']]
    case OBJECT_REZ_TIME:
      return [[timestamp(prim, prim.rezzedAt), 'string']]
    case OBJECT_TEXT:
      return [[primText(prim)[0]!, 'string']]
    case OBJECT_TEXT_COLOR:
      return [[primText(prim)[1]!, 'vector']]
    case OBJECT_TEXT_ALPHA:
      return float(primText(prim)[2] as number)
    case OBJECT_SCALE:
      return [[prim.params.size, 'vector']]
    case OBJECT_PERMS:
      return objectPerms(prim, prim).map((m) => [m, 'integer'])
    case OBJECT_PERMS_COMBINED:
      return combinedPerms(prim).map((m) => [m, 'integer'])
    default:
      return undefined
  }
}

type AvatarStatKey =
  | 'runningScriptCount' | 'totalScriptCount' | 'scriptMemory' | 'scriptTime' | 'streamingCost'
  | 'primCount' | 'totalInventoryCount' | 'renderWeight' | 'attachedSlotsAvailable'
  | 'animatedCount' | 'animatedSlotsAvailable' | 'accountLevel'

const AVATAR_STAT_DETAILS: Record<number, readonly [AvatarStatKey, 'integer' | 'float', number]> = {
  [OBJECT_RUNNING_SCRIPT_COUNT]: ['runningScriptCount', 'integer', 0],
  [OBJECT_TOTAL_SCRIPT_COUNT]: ['totalScriptCount', 'integer', 0],
  [OBJECT_SCRIPT_MEMORY]: ['scriptMemory', 'integer', 0],
  [OBJECT_SCRIPT_TIME]: ['scriptTime', 'float', 0],
  [OBJECT_STREAMING_COST]: ['streamingCost', 'float', 0],
  [OBJECT_PRIM_COUNT]: ['primCount', 'integer', 0],
  [OBJECT_TOTAL_INVENTORY_COUNT]: ['totalInventoryCount', 'integer', 0],
  [OBJECT_RENDER_WEIGHT]: ['renderWeight', 'integer', -1],
  [OBJECT_ATTACHED_SLOTS_AVAILABLE]: ['attachedSlotsAvailable', 'integer', 38],
  [OBJECT_ANIMATED_COUNT]: ['animatedCount', 'integer', 0],
  [OBJECT_ANIMATED_SLOTS_AVAILABLE]: ['animatedSlotsAvailable', 'integer', 3],
  [OBJECT_ACCOUNT_LEVEL]: ['accountLevel', 'integer', 0],
}

/** Avatar details use the live placement and explicit resource totals. */
function avatarDetail(ctx: CallContext, avatar: WorldAvatar, flag: number, left?: NonNullable<ReturnType<typeof lingering>>): Entry[] | undefined {
  if (left) {
    switch (flag) {
      case OBJECT_POS: return [[left.position!, 'vector']]
      case OBJECT_ROT: return [[left.rotation, 'rotation']]
    }
    // In-world: from its "Init" on, an avatar that went beyond the next region read zero velocity.
    if (left.mode !== 'neighbour' && flag === OBJECT_VELOCITY) return [[ZERO_VECTOR, 'vector']]
  }
  if (left && left.mode !== 'departing') {
    // In-world: once the avatar had left, the region read these, and the rest as before.
    switch (flag) {
      case OBJECT_RUNNING_SCRIPT_COUNT:
      case OBJECT_TOTAL_SCRIPT_COUNT:
      case OBJECT_SCRIPT_MEMORY:
      case OBJECT_PRIM_COUNT:
      case OBJECT_TOTAL_INVENTORY_COUNT: return int(0)
      case OBJECT_STREAMING_COST: return float(0)
      case OBJECT_MASS: return float(1)
      case OBJECT_ATTACHED_SLOTS_AVAILABLE: return int(38)
      case OBJECT_ACCOUNT_LEVEL: return int(-1)
    }
  }
  const stats = avatar.objectDetails
  const seat = avatar.sittingOn
  const root = seat && rootOf(seat)
  switch (flag) {
    case OBJECT_NAME: return [[avatar.name, 'string']]
    case OBJECT_DESC:
    case OBJECT_CREATION_TIME:
    case OBJECT_REZ_TIME:
    case OBJECT_TEXT: return [['', 'string']]
    case OBJECT_GROUP_TAG: return [[stats.groupTag ?? '', 'string']]
    case OBJECT_POS: return [[avatar.position, 'vector']]
    case OBJECT_ROT: return [[avatar.rotation, 'rotation']]
    case OBJECT_VELOCITY: return [[avatar.velocity, 'vector']]
    case OBJECT_SCALE: return [[avatar.size, 'vector']]
    case OBJECT_OMEGA:
    case OBJECT_TEXT_COLOR: return [[ZERO_VECTOR, 'vector']]
    case OBJECT_OWNER:
    case OBJECT_REZZER_KEY: return [[avatar.key, 'key']]
    case OBJECT_CREATOR:
    case OBJECT_GROUP:
    case OBJECT_LAST_OWNER_ID: return [[NULL_KEY, 'key']]
    case OBJECT_ROOT: return [[root?.key ?? avatar.key, 'key']]
    case OBJECT_MASS: return float((stats.mass ?? 0) + (root ? linksetMass(root) : 0))
    case OBJECT_HEALTH: return float(worldAvatarHealth(avatar, ctx.linkset.clock.now))
    case OBJECT_HOVER_HEIGHT: return float(avatar.movement?.hoverOffset ?? 0)
    case OBJECT_BODY_SHAPE_TYPE: return float(avatar.visualParams[80] ?? 0)
    case OBJECT_PRIM_EQUIVALENCE: return int(root ? primsOf(root).length : 1)
    case OBJECT_PHYSICS_COST: return float(root ? primsOf(root).length : 1)
    case OBJECT_SERVER_COST:
      return root ? detail(root, OBJECT_SERVER_COST)! : float(0)
    case OBJECT_LINK_NUMBER: {
      if (!root) return int(0)
      return int(primsOf(root).length + root.linkset!.sitters().indexOf(avatar) + 1)
    }
    case OBJECT_PATHFINDING_TYPE: return int(1)
    case OBJECT_MATERIAL: return int(4)
    case OBJECT_TEXT_ALPHA: return float(1)
    case OBJECT_CHARACTER_TIME:
    case OBJECT_DAMAGE: return float(0)
    case OBJECT_ATTACHED_POINT:
    case OBJECT_PHYSICS:
    case OBJECT_PHANTOM:
    case OBJECT_TEMP_ON_REZ:
    case OBJECT_CLICK_ACTION:
    case OBJECT_TEMP_ATTACHED:
    case OBJECT_SELECT_COUNT:
    case OBJECT_SIT_COUNT:
    case OBJECT_DAMAGE_TYPE:
    case OBJECT_LOCKED:
    case OBJECT_VOLUME_DETECT: return int(0)
    case OBJECT_PERMS:
    case OBJECT_PERMS_COMBINED: return [PERM_ALL, PERM_ALL, 0, 0, 0].map(value => [value, 'integer'])
    default: {
      const stat = AVATAR_STAT_DETAILS[flag]
      return stat ? [[stats[stat[0]] ?? stat[2], stat[1]]] : undefined
    }
  }
}

/**
 * llGetObjectPermMask(integer category) — one of the object's five masks,
 * ANDed with its contents' masks when MASK_COMBINED is set. Base and owner
 * cover every prim of the linkset; group, everyone and next owner are the
 * root's. Only the low five bits of the category count.
 */
export const llGetObjectPermMask: BuiltinImpl = (ctx, args) => {
  const category = (typeof args[0] === 'number' ? args[0] : 0) & 0x1f
  const masks = category & MASK_COMBINED ? combinedPerms(ctx.prim) : objectPerms(ctx.prim)
  return masks[category & ~MASK_COMBINED] ?? 0
}

/**
 * llGetObjectDetails(key id, list params) — entries for each OBJECT_* flag,
 * or OBJECT_UNKNOWN_DETAIL for unknown numbers. Non-integers drop and overwrite
 * the prior entry with OBJECT_UNKNOWN_DETAIL; missing keys return [].
 */
export const llGetObjectDetails: BuiltinImpl = (ctx, args) => {
  const id = keyArg(args)
  // A detached object still reads its own prims while its attach event runs.
  const prim = findObjectPrim(ctx, id) ?? ctx.linkset.prims.find((p) => p.key.toLowerCase() === id.toLowerCase())
  const local = prim ? undefined : findObjectAvatar(ctx, id)
  const left = prim || local ? undefined : lingering(ctx, id)
  const avatar = local ?? left?.avatar
  if (!prim && !avatar) return []
  const flags = (args[1] as LslValue[] | undefined) ?? []
  // In-world: when the region had not seen where the avatar went, any list asking for its position read [].
  if (left && !left.position && flags.some((flag, i) => flag === OBJECT_POS && isRuleInt(flags, i))) return []
  const out: Entry[] = []
  const kinds: LuaResultKind[] = []
  flags.forEach((flag, i) => {
    if (!isRuleInt(flags, i)) {
      if (out.length > 0) {
        out[out.length - 1] = [OBJECT_UNKNOWN_DETAIL, 'integer']
        kinds[out.length - 1] = undefined
      }
      return
    }
    const known = prim ? detail(prim, flag as number) : avatarDetail(ctx, avatar!, flag as number, left)
    out.push(...(known ?? [[OBJECT_UNKNOWN_DETAIL, 'integer']]))
    if (known) kinds[out.length - 1] = objectDetailLuaKind(flag as number)
  })
  return markLuaResult(
    typedList(
      out.map(([v]) => v),
      out.map(([, t]) => t),
    ),
    Array.from(out, (_, i) => kinds[i]),
  )
}
