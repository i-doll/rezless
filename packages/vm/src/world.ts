import { viewer } from './viewer.js'
import type { ObjectSale, AvatarPayAction, AvatarPayOptions, AvatarBuyAction } from './rlv/pay.js'
import type { AvatarGroup } from './rlv/group.js'
import { flyAvatar, jumpAvatar, moveInterrupted, walkAvatar, type WalkAvatarOptions } from './avatar-moves.js'
import { flightStarted, flyingChanged, forgetMotion, heldKeys, holdKeys, noteFloor, placeAvatar, pushAvatar, releaseKeys, stopMotion, watchFloor, type MovementKey } from './avatar-motion.js'
import type { AvatarMovement, AvatarMovementAction, AvatarMovementState } from './rlv/movement.js'
import type { AvatarDropAction, AvatarDuplicateAction, AvatarEditAction, AvatarRezAction, AvatarTakeAction, AvatarTakeOptions } from './rlv/edit.js'
import type { AvatarTeleportRequest, TeleportOffer, TeleportOfferDecision } from './rlv/tpoffers.js'
import type { UserTeleportAction } from './rlv/teleport.js'
import type { AvatarTouchAction, AvatarTouchOptions } from './rlv/touch.js'
import type { AvatarChatAction, AvatarChatVolume, AvatarGesture, AvatarGestureAction } from './rlv/chat-actions.js'
import type { AvatarIMAction } from './rlv/received.js'
import type { ViewerConfig, ViewerState } from './rlv/profiles.js'
import { conjugate, mulRotation, rotateVector } from './values/ops.js'
import { deterministicKey } from './keys.js'
import { defaultCamera, sitSpot, sitTargetSpot } from './sit-spot.js'
import { ZERO_VECTOR, ZERO_ROTATION, NULL_KEY } from './values/types.js'
import { LinksetClock } from './clock.js'
import { advanceTime } from './drain.js'
import { addNotecardAsset } from './builtins/notecard-search.js'
import { moveRegionAnimations, regionAnimations, setAnimationState, type AnimationState } from './builtins/animation.js'
import { startRegeneration } from './builtins/damage.js'
import { placedFromOutside, wearerMoved, wearerTeleported } from './builtins/motion.js'
import type { Linkset } from './linkset.js'
import type { Prim, PrimSoundState } from './prim.js'
import type { PrimParams } from './prim-params.js'
import { AGENT_ATTACHMENTS, AGENT_SCRIPTED, AGENT_MOUSELOOK, AGENT_SITTING, AGENT_ON_OBJECT, AGENT_FLYING, AGENT_CROUCHING, AGENT_IN_AIR, AGENT_WALKING, CHANGED_LINK, CHANGED_REGION, CHANGED_REGION_START, CHANGED_TELEPORT } from './generated/constants.js'
import type { Script } from './script.js'
import type { LslValue, Rotation, Vector } from './values/types.js'

const CLEARED_ON_DEPARTURE = AGENT_SITTING | AGENT_ON_OBJECT | AGENT_WALKING | AGENT_IN_AIR
/** Milliseconds before a seated avatar's region rotation shows a new local rotation: 14 frames, the most common delay measured. */
export const SEATED_TURN_DELAY = 311

/** Prim-local simulator sit placement and an optional viewer autopilot outcome. */
export interface AvatarSitResponse {
  readonly position: Vector
  readonly rotation?: Rotation
  readonly autopilot?: { readonly durationMs: number; readonly success: boolean }
}

/** A placeable sensor target. Positions use its region's coordinates. */
export interface WorldObjectOptions {
  readonly region: string
  readonly key?: string
  readonly name?: string
  readonly position?: Vector
  readonly rotation?: Rotation
  readonly velocity?: Vector
  readonly owner?: string
  readonly group?: string
  /** Box dimensions for ray queries. Default <0.5, 0.5, 0.5>. */
  readonly size?: Vector
  readonly phantom?: boolean
  readonly physical?: boolean
  readonly scripted?: boolean
  /** Whether its script is currently using simulator resources. */
  readonly active?: boolean
}

export interface WorldAvatarOptions extends WorldObjectOptions {
  /** llGetObjectDetails resource totals, including worn objects. Unset totals are zero,
   * except health 100, render weight -1, attachment slots 38 and animated slots 3.
   * Mass is in kilograms and excludes any seat.
   */
  readonly objectDetails?: {
    runningScriptCount?: number
    totalScriptCount?: number
    scriptMemory?: number
    scriptTime?: number
    streamingCost?: number
    primCount?: number
    totalInventoryCount?: number
    renderWeight?: number
    attachedSlotsAvailable?: number
    animatedCount?: number
    animatedSlotsAvailable?: number
    accountLevel?: number
    mass?: number
    health?: number
    groupTag?: string
  }

  /** Group memberships in viewer order; group supplies the initial active UUID. */
  readonly groups?: readonly AvatarGroup[]
  /** Optional viewer emulation. Omission disables it. */
  readonly viewer?: ViewerConfig
  /**
   * Where the avatar's centre starts, in its region's coordinates. An avatar stands 0.975 m above
   * the ground or the top of a solid object. Higher up it keeps its height, unless the world has
   * `placedAvatarsFall`.
   */
  readonly position?: Vector
  readonly username: string
  /** Defaults to the legacy name, or username when no name is supplied. */
  readonly displayName?: string
  /** Collision size read by llGetAgentSize. Default <0.45, 0.6, 1.9>. */
  readonly size?: Vector
  /** AGENT_* mask. Seating updates sitting/moving bits; other bits are explicit fixture state. */
  readonly info?: number
  /** Shared viewer language; empty means not shared. Default empty. */
  readonly language?: string
  /** Supported llGetVisualParams IDs, with values in [0, 1]. Unset IDs read 0. */
  readonly visualParams?: Readonly<Record<number, number>>
  /** UUIDs of friends, including those outside this avatar's region. */
  readonly friends?: readonly string[]
  /** Virtual destination for llTeleportAgentHome; never inferred from a real account. */
  readonly home?: AvatarDestination
  /**
   * Whether an SLua stand of this sitter by llUnSit, llBreakLink or llBreakAllLinks holds the
   * calling script into the next simulator frame, so every script gets changed(CHANGED_LINK)
   * ahead of a link message sent after the call. In Second Life that happened after a sleep
   * with sitters wearing hundreds of attached prims, and sometimes when the script did other
   * work in the frame of the call. Default false.
   */
  readonly standTakesFrame?: boolean
}

export interface AvatarDestination {
  readonly region: string
  readonly position: Vector
}

/** Mutable avatar fixture. Region and position can change between script events. */
export interface WorldAvatar extends WorldEntity {
  objectDetails: NonNullable<WorldAvatarOptions['objectDetails']>
  /** Memberships used for group activation and replies; group is the live active UUID. */
  groups: AvatarGroup[]
  readonly viewer: ViewerState
  username: string
  displayName: string
  size: Vector
  info: number
  /** Lazily initialized viewer movement modes and hover configuration. */
  movement?: AvatarMovementState
  language: string
  visualParams: Record<number, number>
  friends: Set<string>
  sittingOn: Prim | null
  /** Sequence in which this avatar joined its seat, used for avatar link numbers. */
  readonly sittingOrder: number
  /** Prim-local offsets captured on sitting; later prim edits affect the next sit. */
  readonly sittingCamera: { readonly eye: Vector; readonly at: Vector } | null
  /** Where a seated avatar is, relative to the root of the object it sits on. Null unless it sits on an object. */
  sitPlacement: { position: Vector; rotation: Rotation } | null
  /** Give a seated avatar a new local rotation, as a script does; its region rotation follows {@link SEATED_TURN_DELAY} later. */
  turnSeated(rotation: Rotation): void
  /** A rotation requested while seated, applied when the avatar stands. */
  standingRotation: Rotation | null
  /** See {@link WorldAvatarOptions.standTakesFrame}. */
  standTakesFrame: boolean
  home: AvatarDestination | null
  /** Sound the link sound calls of the object it sits on gave it. */
  readonly sound: PrimSoundState
  /** Texture animation llSetLinkTextureAnim gave it while seated. It keeps it after standing. */
  textureAnim: PrimParams['textureAnim']
}

export interface WorldEntity {
  key: string
  name: string
  region: string
  position: Vector
  rotation: Rotation
  velocity: Vector
  owner: string
  group: string
  physical: boolean
  scripted: boolean
  active: boolean
  username?: string
  size?: Vector
  phantom?: boolean
}

/** Sensor properties absent from the live prim model. */
export interface SensorObjectProperties {
  readonly group?: string
  readonly velocity?: Vector
  readonly active?: boolean
}

export interface WorldOptions {
  /** Unix time in seconds at virtual time 0, read by llGetUnixTime and friends. Default 0. */
  readonly startUnixTime?: number
  /** Which llRequestPermissions requests are granted without a dialog, for scripts that don't set their own. Default 'sl'. */
  readonly autoGrantPermissions?: import('./builtins/permissions.js').AutoGrantPermissions
  /** Whether answering an outdated permission dialog warns, stays silent or fails, for scripts that don't set their own. Default 'warn'. */
  readonly outdatedDialogs?: import('./builtins/permissions.js').OutdatedDialogs
  /** Crash scripts that outgrow their memory limit, for scripts loaded without their own `memoryLimit`. Default false. */
  readonly memoryLimit?: boolean
  /**
   * Let an avatar on its feet that a test puts in the air, with `addAvatar` or by setting its
   * `position`, fall to the floor below once the clock moves. Default false: it keeps its height.
   */
  readonly placedAvatarsFall?: boolean
}

/** Global position of a region's south-west corner, in metres. Regions are 256 m squares. */
export interface RegionCorner {
  readonly x: number
  readonly y: number
}

/** What a region's scripts read about it. Every field is optional. */
export interface RegionSettings {
  /** Estate owner/managers allowed to submit estate requests in this fixture. */
  readonly estateManagers?: readonly string[]
  /** llGetRegionFlags, a mask of REGION_FLAG_*. Default REGION_FLAG_ALLOW_DIRECT_TELEPORT. */
  readonly flags?: number
  /** llGetRegionAgentCount and SIM_STAT_AGENT_COUNT. Default 1. */
  readonly agentCount?: number
  /** llGetRegionFPS and SIM_STAT_PHYSICS_FPS, a finite number from 0. Default 45. */
  readonly fps?: number
  /**
   * llGetRegionTimeDilation, from 0.0 (full dilation) to 1.0 (none). Default 1.0.
   * Timers, sleeps and llGetTime keep running at full speed.
   */
  readonly timeDilation?: number
  /** llGetSimStats values by SIM_STAT_* number, over the defaults. */
  readonly simStats?: Readonly<Record<number, number>>
  /** llGetEnv values by name, over the defaults. */
  readonly env?: Readonly<Record<string, string>>
  /**
   * llGetEnvironment result tuples by SKY_* / WATER_* parameter. Defaults
   * are fixed Aditi samples. Sun/moon rotations and directions always come
   * from sunRotation/moonRotation; day info comes from dayLength/dayOffset.
   * Scripts change the environment through Region.environmentChanges.
   */
  readonly environment?: Readonly<Record<number, readonly LslValue[]>>
  /** Seconds in the region's day cycle, read by llGetRegionDayLength and llGetDayLength. Default 14400. */
  readonly dayLength?: number
  /** Seconds added to Unix time before finding the time of day. Default 57600. */
  readonly dayOffset?: number
  /** The sun's rotation, read by llGetRegionSunRotation and llGetSunRotation. Default a measured morning sun. */
  readonly sunRotation?: SkyRotation
  /** The moon's rotation, read by llGetRegionMoonRotation and llGetMoonRotation. Default the moon opposite that sun. */
  readonly moonRotation?: SkyRotation
  /**
   * Terrain height in metres, read by llGround, llGroundNormal, llGroundSlope
   * and llGroundContour: one height, or a function giving the height at each
   * whole-metre grid point from -1 to 256. Heights between grid points are
   * interpolated.
   * Default 22, flat.
   */
  readonly ground?: number | ((x: number, y: number) => number)
  /** Terrain index for RC_GET_LINK_NUM. Default 0; supply measured simulator indices explicitly. */
  readonly groundLinkNumber?: number | ((x: number, y: number) => number)
  /** Water height in metres across the whole region, read by llWater. Default 20. */
  readonly water?: number
  /** Wind velocity, read by llWind: one vector, or a function of region x and y. Default a measured breeze held fixed. */
  readonly wind?: Vector | ((x: number, y: number) => Vector)
  /** llScriptDanger: one answer for the whole region, or a function of region x and y from 0 to 256. Default false. */
  readonly scriptDanger?: boolean | ((x: number, y: number) => boolean)
}

/**
 * A unit rotation held fixed, or a function of the day fraction: seconds
 * into the region's day divided by the day length, from 0 up to 1.
 */
export type SkyRotation = Rotation | ((dayFraction: number) => Rotation)

export interface Region extends RegionSettings {
  readonly name: string
  readonly corner: RegionCorner
  /** llSetEnvironment overrides and llReplaceEnvironment settings for the whole region. */
  readonly environmentChanges: EnvironmentChanges
  /** Heights llModifyLand set, by whole-metre grid point `"x,y"`, over `ground`. */
  readonly terrainEdits: Map<string, number>
  /** Rules llSetGroundTexture applied, by TERRAIN_* number, with inventory names resolved to keys. */
  readonly groundTextures: Map<number, readonly LslValue[]>
  /** Unix times of llSetGroundTexture calls counted by its throttle. */
  readonly groundTextureCalls: number[]
  /** Frames counted up to `at` (ms on the world clock), set when setRegionFps changes the rate. */
  frames?: { readonly at: number; readonly count: number }
}

/** The parts of a settings inventory item llReplaceEnvironment reads. Unset parts keep the region's. */
export interface EnvironmentAsset {
  /** llGetEnvironment result tuples by SKY_* / WATER_* parameter. */
  readonly environment?: Readonly<Record<number, readonly LslValue[]>>
  readonly sunRotation?: SkyRotation
  readonly moonRotation?: SkyRotation
}

/** What scripts changed in a region's or parcel's environment. */
export interface EnvironmentChanges {
  /** Settings applied with llReplaceEnvironment, by track: 0 water, 1 ground, 2 to 4 the sky tracks. */
  readonly tracks: Map<number, EnvironmentAsset>
  /** llSetEnvironment parameters by track (-1 for all tracks), then by SKY_* / WATER_* rule. */
  readonly overrides: Map<number, Map<number, readonly LslValue[]>>
  dayLength?: number
  dayOffset?: number
}

export const newEnvironmentChanges = (): EnvironmentChanges => ({ tracks: new Map(), overrides: new Map() })

/** Frames a region has counted by `now`: those up to its last fps change, then the current rate since. */
export function frameCount(region: Pick<Region, 'fps' | 'frames'>, now: number): number {
  const { at, count } = region.frames ?? { at: 0, count: 0 }
  return count + ((now - at) * (region.fps ?? 45)) / 1000
}

function checkFps(region: string, fps: number) {
  if (!(Number.isFinite(fps) && fps >= 0)) throw new Error(`World: region '${region}' fps must be a finite number from 0, got ${fps}`)
}

function checkTimeDilation(region: string, timeDilation: number): void {
  if (!(timeDilation >= 0 && timeDilation <= 1)) {
    throw new Error(`World: region '${region}' timeDilation must be from 0.0 to 1.0, got ${timeDilation}`)
  }
}

type TerrainSource = RegionSettings & { readonly terrainEdits?: ReadonlyMap<string, number> }

/** Grid heights from `ground` with llModifyLand's edits on top. */
export function terrainHeights(settings: TerrainSource): (x: number, y: number) => number {
  const ground = settings.ground ?? 22
  const base = typeof ground === 'number' ? () => ground : ground
  const edits = settings.terrainEdits
  return edits?.size ? (x, y) => edits.get(`${x},${y}`) ?? base(x, y) : base
}

/** Where an avatar standing on the terrain at `position` has its centre: 0.975 m above the ground there. */
/** How far above the surface it stands on a standing avatar has its centre, on the terrain or on an object. */
export const STANDING_OFFSET = 0.975

export function standingHeight(settings: TerrainSource, position: Vector): number {
  const height = terrainHeights(settings)
  const x = Math.floor(position.x), y = Math.floor(position.y)
  const u = position.x - x, v = position.y - y
  const south = height(x, y) * (1 - u) + height(x + 1, y) * u
  const north = height(x, y + 1) * (1 - u) + height(x + 1, y + 1) * u
  return south * (1 - v) + north * v + STANDING_OFFSET
}

/** Region coordinates, inclusive minimum and exclusive maximum. */
export interface ParcelBounds {
  readonly min: RegionCorner
  readonly max: RegionCorner
}

/** A request made by a script over this parcel, including refused requests. */
export interface ParcelEffect {
  readonly function: string
  readonly args: readonly LslValue[]
  readonly source: string
  readonly owner: string
  readonly time: number
  /** Permission/argument checks passed; this is not confirmation of an external transaction. */
  readonly accepted: boolean
  readonly result?: LslValue
}

export interface ParcelMedia {
  texture: string
  url: string
  type: string
  width: number
  height: number
  description: string
  loop: number
}

/** Parcel fixtures supply land impact explicitly; rezzing VM prims does not alter it. */
export interface WorldParcelOptions {
  readonly region: string
  /** Defaults to the whole region. Later parcels take precedence where bounds overlap. */
  readonly bounds?: ParcelBounds
  readonly id?: string
  readonly name?: string
  readonly description?: string
  readonly owner?: string
  readonly group?: string
  /** Square metres. Defaults to the bounding rectangle's area. */
  readonly area?: number
  readonly flags?: number
  readonly seeAvatars?: boolean
  /** Unrounded land-impact budget. Queries truncate after summing same-owner budgets. */
  readonly maxPrims?: number
  /** Land impact by PARCEL_COUNT_* category, including total at 0. Unset categories read 0. */
  readonly primCounts?: Readonly<Record<number, number>>
  /** Land impact by owner UUID. Visible to the parcel owner and, on group-owned land, to members with return powers. */
  readonly primOwners?: Readonly<Record<string, number>>
  /** primOwners keys whose objects are set to the parcel's group. */
  readonly groupSetOwners?: readonly string[]
  readonly musicURL?: string
  readonly media?: Partial<ParcelMedia>
  /** Explicit fixture for land held in escrow. */
  readonly inEscrow?: boolean
  /** Region-local arrival point; the zero vector clears it. */
  readonly landingPoint?: Vector
  /** Facing direction for arrivals routed to landingPoint. */
  readonly landingLookAt?: Vector
  /** 0 blocks, 1 uses the landing point if set, 2 allows anywhere. Default 1. */
  readonly tpRouting?: number
}

export interface Parcel extends WorldParcelOptions {
  musicURL?: string
  /** The parcel's own environment, once llReplaceEnvironment gives it one. Reads fall back to the region's. */
  environmentChanges?: EnvironmentChanges
  readonly effects: ParcelEffect[]
  readonly media: ParcelMedia
  sale?: { price: number; agent: string; objects: boolean }
  readonly id: string
  readonly bounds: ParcelBounds
  readonly owner: string
}

/**
 * Named regions holding several linksets. Every linkset in a world shares the
 * world's clock, and chat reaches prims in other linksets by the in-world
 * range rules. A linkset joins by passing `world` and `region` to its
 * constructor.
 */
export class World {
  readonly clock: LinksetClock
  readonly linksets: Linkset[] = []
  /**
   * Linksets this world deleted for good, in the order they went: by llDie, a derez,
   * a take, temporary expiry, a temporary attachment's detach or a collision death.
   * Each is `dead` and keeps its scripts' logs. A linkset linked into another
   * leaves `linksets` without being listed here, since its prims live on.
   */
  get removedLinksets(): readonly Linkset[] {
    return this.removed
  }
  private readonly removed: Linkset[] = []
  /**
   * Objects this world returned to their owner's inventory, as saved there, in the order they
   * went: a no-copy die-on-no-rezzer object whose rezzer has gone.
   */
  get returnedLinksets(): readonly Linkset[] {
    return this.returned
  }
  private readonly returned: Linkset[] = []
  /** Targets without scripts to execute. Returned entities may be moved between scans. */
  readonly objects: WorldEntity[] = []
  readonly avatars: WorldAvatar[] = []
  private nextSittingOrder = 0
  private entitiesMade = 0
  /** Landmark asset UUID to destination. Inventory landmark items resolve through this map. */
  readonly landmarks = new Map<string, AvatarDestination>()
  readonly parcels: Parcel[] = []
  /** Optional sensor metadata for linksets loaded with loadLinkset. */
  readonly sensorProperties = new Map<Linkset, SensorObjectProperties>()
  private readonly regions = new Map<string, Region>()
  autoGrantPermissions: import('./builtins/permissions.js').AutoGrantPermissions
  /** Whether answering an outdated permission dialog warns, stays silent or fails, for scripts that don't set their own. */
  outdatedDialogs: import('./builtins/permissions.js').OutdatedDialogs
  /** Whether scripts loaded without their own `memoryLimit` crash when they outgrow their memory limit. */
  readonly memoryLimit: boolean
  /** Whether an avatar on its feet that a test puts in the air falls once the clock moves. */
  readonly placedAvatarsFall: boolean

  constructor(opts: WorldOptions = {}) {
    this.clock = new LinksetClock(opts.startUnixTime)
    this.clock.onAdvanced(() => { for (const avatar of this.avatars) watchFloor(this, avatar) })
    this.autoGrantPermissions = opts.autoGrantPermissions ?? 'sl'
    this.outdatedDialogs = opts.outdatedDialogs ?? 'warn'
    this.memoryLimit = opts.memoryLimit ?? false
    this.placedAvatarsFall = opts.placedAvatarsFall ?? false
  }

  /**
   * Advance the world's clock by `ms` and run everything that becomes due in it, as
   * `linkset.advanceTime` does: every linkset's events, timers and sleeps, and avatar
   * movement. It works in a world with no linksets. The clock steps to each due time
   * before that work runs, and ends exactly `ms` later.
   */
  advanceTime(ms: number): void {
    advanceTime(this.clock, this.linksets, ms)
  }

  #watching: (() => void) | null = null

  /** @internal A prim in this world is about to move, change size or go: follow the avatars it may carry once it has. */
  primMoving(prim: Prim): void {
    let near = false
    for (const avatar of this.avatars) near = noteFloor(this, avatar, prim) || near
    if (!near || this.#watching) return
    this.#watching = this.clock.scheduleTask({ dead: false }, this.clock.now, () => {
      this.#watching = null
      for (const avatar of this.avatars) watchFloor(this, avatar)
    })
  }

  /** @internal Record a linkset deleted from this world. */
  recordRemoved(linkset: Linkset): void {
    this.removed.push(linkset)
  }

  /** @internal Record an object returned to its owner's inventory. */
  recordReturned(saved: Linkset): void {
    this.returned.push(saved)
  }

  /** Play a prepared gesture, recording its outcome and any emitted chat. */
  playAvatarGesture(avatar: WorldAvatar, gesture: AvatarGesture): AvatarGestureAction {
    return viewer().gesture(this, avatar, gesture)
  }

  /**
   * Make `avatar` chat on `channel`. Whisper, say and shout reach 10, 20 and
   * 100 m; a negative channel reaches 20 m in its region. RLV restrictions
   * apply only through this action.
   */
  sendAvatarChat(avatar: WorldAvatar, channel: number, message: string, volume: AvatarChatVolume = 'say'): AvatarChatAction {
    return viewer().chat(this, avatar, channel, message, volume)
  }

  /** Deliver an online avatar IM; sender-side restrictions and automatic replies are separate. */
  sendAvatarIM(sender: WorldAvatar, recipient: string, message: string): void {
    viewer().avatarIM(this, sender, recipient, message)
  }

  /** Inject a completed payment, subject to the payer's viewer restrictions. */
  attemptAvatarPay(avatar: WorldAvatar, target: Prim | WorldAvatar, amount: number, options?: AvatarPayOptions): AvatarPayAction {
    return viewer().pay(this, avatar, target, amount, options)
  }

  /** Capture a viewer purchase request against explicit object sale information. */
  attemptAvatarBuy(avatar: WorldAvatar, prim: Prim): AvatarBuyAction {
    return viewer().buy(this, avatar, prim)
  }

  /** Supply or clear an object's simulator sale information. */
  setObjectSale(prim: Prim, sale: ObjectSale | null): void {
    viewer().setSale(this, prim, sale)
  }

  /** Attempt an online avatar IM with sender restrictions and a frozen outcome. */
  attemptAvatarIM(sender: WorldAvatar, recipient: string, message: string): AvatarIMAction {
    return viewer().sendIM(this, sender, recipient, message)
  }

  /** Attempt a viewer-controlled touch of a specific prim. */
  attemptAvatarTouch(avatar: WorldAvatar, prim: Prim, options: AvatarTouchOptions = {}): AvatarTouchAction {
    return viewer().touch(this, avatar, prim, options)
  }

  /** Open the editor for an existing object through viewer edit permissions. */
  attemptAvatarEdit(avatar: WorldAvatar, prim: Prim): AvatarEditAction {
    return viewer().edit(this, avatar, prim)
  }

  /** Drop a saved inventory object into the current region. */
  attemptAvatarRez(avatar: WorldAvatar, itemId: string, position: Vector): AvatarRezAction {
    return viewer().rez(this, avatar, itemId, position)
  }

  /** Take an object, or a copy of it, into the avatar's inventory as their viewer allows. */
  attemptAvatarTake(avatar: WorldAvatar, prim: Prim, options: AvatarTakeOptions = {}): AvatarTakeAction {
    return viewer().take(this, avatar, prim, options)
  }

  /** Drop a worn object to the ground as the avatar's viewer allows. */
  attemptAvatarDrop(avatar: WorldAvatar, linkset: Linkset, position?: Vector): AvatarDropAction {
    return viewer().drop(this, avatar, linkset, position)
  }

  /** Copy an object with the viewer's Duplicate as the avatar's viewer allows. */
  attemptAvatarDuplicate(avatar: WorldAvatar, prim: Prim, offset?: Vector, clicked?: Vector): AvatarDuplicateAction {
    return viewer().duplicate(this, avatar, prim, offset, clicked)
  }

  /**
   * A notecard asset no prim holds, such as one in an avatar's inventory. Scripts in this world can
   * read it by its key; the sync reads give NAK until a dataserver read fetches it.
   */
  addNotecardAsset(key: string, lines: ReadonlyArray<string>): void {
    addNotecardAsset(this.linksets, key, lines)
  }

  addObject(opts: WorldObjectOptions): WorldEntity {
    const object = this.entity(opts)
    this.objects.push(object)
    return object
  }

  addAvatar(opts: WorldAvatarOptions): WorldAvatar {
    const world = this
    const entity = this.entity(opts)
    let position = entity.position
    let rotation = entity.rotation
    let region = entity.region
    let info = opts.info ?? 0
    let seat: Prim | null = null
    let sittingOrder = 0
    let seatOffset = ZERO_VECTOR
    let seatOrientation = ZERO_ROTATION
    // The local rotation the region shows, and the turns on their way to it.
    let shownOrientation = ZERO_ROTATION
    let turns: Array<{ at: number, orientation: Rotation }> = []
    const queueTurn = (orientation: Rotation) => turns.push({ at: world.clock.now + SEATED_TURN_DELAY, orientation: { ...orientation } })
    const shown = (): Rotation => {
      while (turns.length && turns[0]!.at <= world.clock.now) shownOrientation = turns.shift()!.orientation
      return shownOrientation
    }
    const showAt = (orientation: Rotation): void => {
      shownOrientation = { ...orientation }
      turns = []
    }
    let sittingCamera: WorldAvatar['sittingCamera'] = null
    const snapshotSeat = (): void => {
      if (!seat) return
      position = this.seatPosition(seat, seatOffset)
      // The avatar stands at the local rotation the region showed, not turned by the root.
      rotation = { ...shown() }
      region = seat.linkset?.region ?? region
    }
    const clearRemovedSeat = (): void => {
      if (!seat?.linkset?.dead) return
      snapshotSeat()
      seat = null
      sittingCamera = null
      info &= ~(AGENT_SITTING | AGENT_ON_OBJECT)
      if (avatar.standingRotation) rotation = avatar.standingRotation
      avatar.standingRotation = null
      viewer().returnAfterStand(world, avatar)
    }
    const avatar: WorldAvatar = {
      ...entity,
      objectDetails: { ...opts.objectDetails },
      groups: (opts.groups ?? []).map(group => ({ ...group, ...(group.roles ? { roles: group.roles.map(role => ({ ...role })) } : {}) })),
      viewer: viewer().createState(opts.viewer),
      username: opts.username.toLowerCase(),
      displayName: opts.displayName ?? opts.name ?? opts.username,
      size: { ...(opts.size ?? { x: 0.45, y: 0.6, z: 1.9 }) },
      get info() { clearRemovedSeat(); return info },
      set info(value) {
        const flew = (value ^ info) & AGENT_FLYING
        const flyingSit = flew ? world.flyingSits.get(avatar) : undefined
        if (flyingSit) world.flyingSits.delete(avatar)
        info = value & AGENT_MOUSELOOK && !viewer().mayEnterMouselook(avatar) ? value & ~AGENT_MOUSELOOK : value
        if (flyingSit && !(value & AGENT_FLYING)) world.endFlyingSit(avatar, flyingSit)
        if (flew && !(value & AGENT_FLYING)) flyingChanged(world, avatar, false)
        else if (flew) flightStarted(world, avatar)
      },
      get position() { clearRemovedSeat(); return seat ? world.seatPosition(seat, seatOffset) : position },
      set position(value) {
        viewer().cancelSit(avatar)
        const moved = !seat && (value.x !== position.x || value.y !== position.y || value.z !== position.z)
        position = value
        // An avatar that falls from where the test put it tells worn objects as it falls and lands.
        const falls = moved && world.placedAvatarsFall && placedFromOutside() && placeAvatar(world, avatar)
        if (moved && !falls) wearerMoved(world, avatar)
      },
      get rotation() { clearRemovedSeat(); return seat ? world.seatRotation(seat, shown()) : rotation },
      set rotation(value) {
        const turned = !seat && (value.x !== rotation.x || value.y !== rotation.y || value.z !== rotation.z || value.s !== rotation.s)
        rotation = value
        if (turned) wearerMoved(world, avatar)
      },
      get region() { clearRemovedSeat(); return seat?.linkset?.region ?? region },
      set region(value) { viewer().cancelSit(avatar); region = value },
      language: opts.language ?? '',
      visualParams: { ...opts.visualParams },
      friends: new Set(opts.friends?.map(key => key.toLowerCase())),
      get sittingCamera() { clearRemovedSeat(); return sittingCamera },
      get sittingOrder() { return sittingOrder },
      get sittingOn() { clearRemovedSeat(); return seat },
      set sittingOn(value) {
        viewer().cancelSit(avatar)
        const changingSeat = value !== seat && !!(info & AGENT_SITTING)
        const leaving = value !== seat
        if (leaving) world.sitTargetHolders.delete(avatar)
        snapshotSeat()
        if (value && value.linkset !== seat?.linkset) sittingOrder = ++world.nextSittingOrder
        const previous = seat?.linkset
        if (previous && previous !== value?.linkset) {
          // Unseating resets cameras for all scripts on the vacated linkset.
          for (const prim of previous.prims) prim.scriptedCameras.clear()
          for (const script of previous.allScripts()) script.sitterLeft(avatar.key)
        }
        seat = value
        // A sitter is a link, so the object it leaves and the one it joins renumber.
        if (previous && previous !== seat?.linkset) {
          previous.recomputeLinkNumbers()
          previous.recountScripts()
        }
        seat?.linkset?.recomputeLinkNumbers()
        if (seat && seat.linkset !== previous) seat.linkset?.recountScripts()
        sittingCamera = seat ? { eye: { ...seat.cameraEyeOffset }, at: { ...seat.cameraAtOffset } } : null
        if (seat?.forceMouselook && viewer().mayEnterMouselook(avatar)) info |= AGENT_MOUSELOOK
        const target = seat?.params.sitTarget
        // An avatar takes a sit target that nobody holds; on a taken one it sits where it would without one.
        const onTarget = !!seat && !!target?.enabled &&
          (leaving ? !world.avatarOnSitTarget(seat) : world.sitTargetHolders.get(avatar) === seat)
        if (leaving && onTarget) world.sitTargetHolders.set(avatar, seat!)
        const offset = world.sitPlacements.get(avatar)?.position ?? (onTarget ? sitTargetSpot(target.offset, target.rotation) : ZERO_VECTOR)
        const orientation = world.sitPlacements.get(avatar)?.rotation ?? (onTarget ? target.rotation : ZERO_ROTATION)
        // A sitter is a child of the root: it keeps its place when its seat prim moves.
        const child = seat && seat !== seat.linkset?.prims[0] ? seat.params : undefined
        const turned = child ? rotateVector(offset, child.rotation) : offset
        seatOffset = child
          ? { x: child.position.x + turned.x, y: child.position.y + turned.y, z: child.position.z + turned.z }
          : { ...offset }
        seatOrientation = child ? mulRotation(orientation, child.rotation) : { ...orientation }
        // On a new seat the avatar keeps the rotation it stood at, or the local one it showed on the
        // seat before, until the new seat's arrives.
        if (seat && leaving) {
          showAt(rotation)
          queueTurn(seatOrientation)
        }
        if (value && changingSeat && avatar.viewer.profile === 'rlv') viewer().returnAfterStand(world, avatar)
      },
      get sitPlacement() {
        clearRemovedSeat()
        return seat ? { position: { ...seatOffset }, rotation: { ...seatOrientation } } : null
      },
      set sitPlacement(value) {
        if (!value || !avatar.sittingOn) return
        seatOffset = { ...value.position }
        // A new root changes the frame of pending local rotations while the shown one stays until arrival.
        if ((['x', 'y', 'z', 's'] as const).some((k) => value.rotation[k] !== seatOrientation[k])) {
          const frame = mulRotation(conjugate(seatOrientation), value.rotation)
          shown()
          for (const turn of turns) turn.orientation = mulRotation(turn.orientation, frame)
          queueTurn(value.rotation)
        }
        seatOrientation = { ...value.rotation }
      },
      turnSeated(value) {
        if (!avatar.sittingOn) return
        seatOrientation = { ...value }
        shown()
        queueTurn(value)
      },
      standingRotation: null,
      standTakesFrame: opts.standTakesFrame ?? false,
      sound: { current: null, queueing: false, radius: 0, triggers: [], preloads: [] },
      textureAnim: { mode: 0, face: 0, sizex: 0, sizey: 0, start: 0, length: 0, rate: 0 },
      home: opts.home ? { region: opts.home.region, position: { ...opts.home.position } } : null,
    }
    avatar.owner = avatar.key
    this.avatars.push(avatar)
    startRegeneration(avatar, this.clock)
    if (this.placedAvatarsFall) placeAvatar(this, avatar)
    return avatar
  }

  private seatPosition(prim: Prim, local: Vector): Vector {
    const root = prim.linkset?.prims[0] ?? prim
    const origin = root.regionPosition()
    const offset = rotateVector(local, root.regionRotation())
    return { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z }
  }

  private seatRotation(prim: Prim, local: Rotation): Rotation {
    return mulRotation(local, (prim.linkset?.prims[0] ?? prim).regionRotation())
  }

  /** Attempt a user active-group change, respecting viewer locks and membership. */
  userChangeAvatarGroup(avatar: WorldAvatar, key: string): boolean {
    return viewer().changeGroup(avatar, key)
  }

  /** Attempt an explicit user sit with viewer restrictions and no issuer exemption. */
  userSitAvatar(avatar: WorldAvatar, prim: Prim, offset: Vector = ZERO_VECTOR): boolean {
    return viewer().sit(this, avatar, prim, offset)
  }

  /** Attempt a ground sit from the viewer's own menu, as RLV restrictions allow. */
  userSitAvatarOnGround(avatar: WorldAvatar): boolean {
    return viewer().sitOnGround(this, avatar)
  }

  /** Attempt a viewer movement input and record the deciding restrictions. */
  attemptAvatarMovement(avatar: WorldAvatar, action: AvatarMovement): AvatarMovementAction {
    return viewer().move(this, avatar, action)
  }

  /**
   * Have the avatar's viewer hold `keys` down, on top of any it already holds, until
   * releaseKeys lets them go. On the virtual clock the avatar walks, crouches, jumps and flies
   * as the keys say, over the region's ground, and scripts that took the controls get
   * `control` events.
   */
  holdKeys(avatar: WorldAvatar, keys: readonly MovementKey[]): void {
    holdKeys(this, avatar, keys)
  }

  /** Let go of `keys`, or of every held key. */
  releaseKeys(avatar: WorldAvatar, keys?: readonly MovementKey[]): void {
    releaseKeys(this, avatar, keys)
  }

  /** The movement keys the avatar's viewer holds. */
  heldKeys(avatar: WorldAvatar): MovementKey[] {
    return heldKeys(avatar)
  }

  /**
   * Press the viewer's Fly or Stop Flying button, as RLV restrictions allow. Taking off from the
   * ground rises a little and hovers; stopping in the air falls to the ground.
   */
  setFlying(avatar: WorldAvatar, flying: boolean): AvatarMovementAction {
    const was = !!(avatar.info & AGENT_FLYING)
    const action = viewer().move(this, avatar, flying ? 'fly' : 'land')
    if (action.allowed && flying && !was) flyingChanged(this, avatar, true)
    return action
  }

  /**
   * Walk the avatar to `to` in its region by its keys: turn to face it, hold forward (with
   * always-run on when `run` is set) and let go so it comes to rest there. Resolves once it stands.
   */
  walkAvatar(avatar: WorldAvatar, to: Vector, opts?: WalkAvatarOptions): Promise<void> {
    return walkAvatar(this, avatar, to, opts)
  }

  /**
   * Fly the avatar to `to` in its region by its keys, taking off first if it walks: turn to face
   * it, hold forward and up or down, and let go so it hovers there. Resolves once it hovers.
   */
  flyAvatar(avatar: WorldAvatar, to: Vector): Promise<void> {
    return flyAvatar(this, avatar, to)
  }

  /**
   * Change the avatar's velocity by `change`, in m/s in the region frame, as a push does, and let
   * its motion play it out from its next frame: a push across an avatar standing fades within
   * 0.4 s, a walker or runner takes half of it for a frame, one up throws the avatar into the air,
   * and one in the air or in flight adds to its speed.
   */
  pushAvatar(avatar: WorldAvatar, change: Vector): void {
    pushAvatar(this, avatar, change)
  }

  /** Jump once with a tap of up. Resolves once the avatar stands again. */
  jumpAvatar(avatar: WorldAvatar): Promise<void> {
    return jumpAvatar(this, avatar)
  }

  /** @internal Where an avatar standing on the terrain of `region` at `position` has its centre. */
  standingHeight(region: string, position: Vector): number {
    return standingHeight(this.region(region), position)
  }

  /**
   * @internal Where an avatar at `position` stands on the highest solid surface under its feet:
   * the terrain or the top of an object that is neither phantom nor volume detect.
   */
  floorHeight(region: string, position: Vector): number {
    return this.floorUnder(region, position, 0.1).z
  }

  /**
   * @internal The floor an avatar at `position` stands on, looking from `reach` above its feet and
   * passing through object surfaces above its feet that `climbable` refuses, given their normal and
   * the height the avatar would stand at. `normal` is the object surface's, or null on the terrain,
   * and `prims` the keys of the prims whose top is at that height.
   */
  floorUnder(region: string, position: Vector, reach: number, climbable: (normal: Vector, z: number) => boolean = () => true): { z: number, normal: Vector | null, prims: string[] } {
    const terrain = this.standingHeight(region, position)
    const feet = position.z - STANDING_OFFSET + reach
    const below = terrain - STANDING_OFFSET
    if (feet <= below) return { z: terrain, normal: null, prims: [] }
    const hits = castRayBoxes(this.linksets.filter(l => l.region === region), this.objects.filter(o => o.region === region),
      { x: position.x, y: position.y, z: feet }, { x: position.x, y: position.y, z: below }, { rejectTypes: 1, detectPhantom: false })
    const hit = hits.find(h => h.position.z + STANDING_OFFSET <= position.z || climbable(h.normal, h.position.z + STANDING_OFFSET))
    if (!hit || hit.position.z + STANDING_OFFSET <= terrain) return { z: terrain, normal: null, prims: [] }
    const prims = hits.filter(h => Math.abs(h.position.z - hit.position.z) < 1e-3).map(h => h.key)
    return { z: hit.position.z + STANDING_OFFSET, normal: hit.normal, prims }
  }

  /** @internal The keys of the solid prims straight below an avatar at `position`, from above the height `above` it stands at down to the terrain. */
  primsBeneath(region: string, position: Vector, above: number): Set<string> {
    const below = this.standingHeight(region, position) - STANDING_OFFSET
    const hits = castRayBoxes(this.linksets.filter(l => l.region === region), this.objects.filter(o => o.region === region),
      { x: position.x, y: position.y, z: above + 1 }, { x: position.x, y: position.y, z: below }, { rejectTypes: 1, detectPhantom: false })
    return new Set(hits.map(h => h.key))
  }

  /** @internal The avatar's llGetAnimation state in its region, if one is recorded. */
  locomotion(avatar: WorldAvatar): AnimationState | undefined {
    return this.animationState(avatar)
  }

  /** @internal Set the avatar's llGetAnimation state in its region. */
  setLocomotion(avatar: WorldAvatar, state: AnimationState): void {
    this.animate(avatar, state)
  }

  /** @internal Whether the avatar is playing out a sit, stand or teleport landing. */
  landing(avatar: WorldAvatar): boolean {
    return this.landings.has(avatar)
  }

  /** @internal The sit, stand or teleport landing the avatar is playing out, if any. */
  landingOf(avatar: WorldAvatar): object | undefined {
    return this.landings.get(avatar)
  }

  /** @internal Stop the sit, stand or teleport landing the avatar is playing out. */
  cancelLanding(avatar: WorldAvatar): void {
    this.landings.delete(avatar)
  }

  /** Attempt an explicit user stand. Simulator seating uses standAvatar directly. */
  userStandAvatar(avatar: WorldAvatar): boolean {
    return viewer().stand(this, avatar)
  }

  private readonly sitPlacements = new WeakMap<WorldAvatar, AvatarSitResponse>()
  private readonly sitResponses = new WeakMap<Prim, AvatarSitResponse | null>()

  /** Cancel a viewer sit autopilot, as a user Stop action would. */
  cancelSitAutopilot(avatar: WorldAvatar): void { viewer().cancelSit(avatar) }

  /** Set simulator placement, refusal, or restore the default seating response. */
  setSitResponse(prim: Prim, response: AvatarSitResponse | null | undefined): void {
    if (response === undefined) { this.sitResponses.delete(prim); return }
    if (response === null) { this.sitResponses.set(prim, null); return }
    const rotation = response.rotation ?? ZERO_ROTATION
    if (![...Object.values(response.position), ...Object.values(rotation)].every(Number.isFinite) ||
      response.autopilot && (!Number.isFinite(response.autopilot.durationMs) || response.autopilot.durationMs < 0)) {
      throw new RangeError('Sit responses require finite transforms and nonnegative autopilot duration')
    }
    this.sitResponses.set(prim, { position: { ...response.position }, rotation: { ...rotation },
      ...(response.autopilot ? { autopilot: { ...response.autopilot } } : {}) })
  }

  /** Simulator responses can place a sitter on a surface at any same-region distance. */
  getSitResponse(avatar: WorldAvatar, prim: Prim, offset: Vector = ZERO_VECTOR): AvatarSitResponse | null {
    if (this.sitResponses.has(prim)) return this.sitResponses.get(prim)!
    const target = prim.params.sitTarget
    const holder = this.avatarOnSitTarget(prim)
    // In-world a request on a sit target another avatar holds seats the avatar where it would sit without one.
    if (target.enabled && (!holder || holder === avatar)) return { position: sitTargetSpot(target.offset, target.rotation), rotation: target.rotation }
    const position = prim.regionPosition(), origin = avatar.position
    // The default plain-prim response covers nearby seats. Other surfaces use explicit responses.
    if (Math.hypot(position.x - origin.x, position.y - origin.y, position.z - origin.z) > 8) return null
    return sitSpot(prim, this.avatarCameras.get(avatar) ?? defaultCamera(avatar), offset, avatar.position)
  }

  private readonly avatarCameras = new WeakMap<WorldAvatar, Vector>()

  /**
   * Move the avatar's own viewer camera to `position` in its region, or put it
   * back behind the avatar. A sit request on a prim without a sit target
   * seats the avatar where the line from this camera meets the prim. A
   * teleport puts the camera back.
   */
  setAvatarCamera(avatar: WorldAvatar, position?: Vector): void {
    if (position && !Object.values(position).every(Number.isFinite)) throw new RangeError('The camera needs a finite position')
    if (position) this.avatarCameras.set(avatar, { ...position })
    else this.avatarCameras.delete(avatar)
  }

  private readonly sitTargetHolders = new WeakMap<WorldAvatar, Prim>()

  /**
   * The avatar on `prim`'s sit target: the one that took it when it sat, while
   * it sits there, even after the sit target is changed or removed. An avatar
   * that sat while the prim had no free sit target never takes it over.
   */
  avatarOnSitTarget(prim: Prim): WorldAvatar | undefined {
    return this.avatars.find(a => a.sittingOn === prim && this.sitTargetHolders.get(a) === prim)
  }

  /**
   * Seed simulator seating, independently of viewer restrictions. On a prim
   * whose sit target another avatar holds, the avatar sits beside it, where it
   * would sit without a sit target unless `placement` says otherwise.
   */
  sitAvatar(avatar: WorldAvatar, prim: Prim, placement?: AvatarSitResponse): boolean {
    const linkset = prim.linkset
    if (!this.avatars.includes(avatar) || linkset?.world !== this || linkset.dead || linkset.attachment || avatar.region !== linkset.region) return false
    viewer().cancelSit(avatar)
    viewer().cancelGroundSit(avatar)
    if (avatar.sittingOn === prim) return true
    const previous = avatar.sittingOn?.linkset
    if (placement) this.sitPlacements.set(avatar, placement)
    avatar.sittingOn = prim
    this.sitPlacements.delete(avatar)
    avatar.standingRotation = null
    stopMotion(this, avatar)
    avatar.info = (avatar.info & ~(AGENT_IN_AIR | AGENT_WALKING | AGENT_CROUCHING)) | AGENT_SITTING | AGENT_ON_OBJECT
    this.animate(avatar, 'Sitting')
    if (avatar.info & AGENT_FLYING) this.landFlyingSit(avatar)
    if (previous && previous !== linkset) this.sitChanged(previous)
    this.sitChanged(linkset)
    return true
  }

  /**
   * Stand a fixture avatar. Only an object sitter produces CHANGED_LINK. A sitter reads
   * AGENT_IN_AIR and "Striding" for a moment, then "Standing".
   */
  standAvatar(avatar: WorldAvatar): void {
    this.unseat(avatar, 'Striding')
  }

  /**
   * @internal Stand an avatar for llUnSit, llBreakLink or llBreakAllLinks. Every script gets
   * changed(32) a simulator frame late.
   */
  unsitFrom(avatar: WorldAvatar): void {
    this.unseat(avatar, 'Striding', false, true)
  }

  /** @internal A seat that is deleted drops its sitter, which reads "Striding" in the air longer. */
  dropFromRemovedSeat(avatar: WorldAvatar): void {
    // Sitter reads return empty for one region frame (+22 ms) after seat deletion.
    this.hiddenUntil.set(avatar, this.clock.now + 22)
    this.unseat(avatar, 'Striding', true)
  }

  private readonly hiddenUntil = new WeakMap<WorldAvatar, number>()

  /** @internal Whether scripts in `region` see `avatar` there now. */
  avatarInRegion(avatar: WorldAvatar, region: string | undefined): boolean {
    return avatar.region === region && !(this.clock.now < (this.hiddenUntil.get(avatar) ?? 0))
  }

  private unseat(avatar: WorldAvatar, motion: AnimationState | null, removed = false, late = false): void {
    const sitting = !!(avatar.info & AGENT_SITTING)
    const previous = avatar.sittingOn?.linkset
    avatar.sittingOn = null
    avatar.info &= ~(AGENT_SITTING | AGENT_ON_OBJECT)
    if (avatar.standingRotation) avatar.rotation = avatar.standingRotation
    avatar.standingRotation = null
    const flyingSit = this.flyingSits.get(avatar)
    if (sitting && motion === 'Striding' && previous && flyingSit && avatar.info & AGENT_FLYING) {
      avatar.info = (avatar.info & ~AGENT_WALKING) | AGENT_IN_AIR
      flyingSit.hover = {}
      this.landings.set(avatar, flyingSit.hover)
      this.animate(avatar, 'Hovering Up')
    } else if (sitting && motion && !previous && avatar.info & AGENT_FLYING) this.hoverUp(avatar)
    else if (sitting && motion) this.landAvatar(avatar, motion, removed ? 'removed' : previous ? 'object' : 'ground')
    if (previous) this.sitChanged(previous, late)
    if (sitting) {
      wearerMoved(this, avatar)
      viewer().returnAfterStand(this, avatar)
    }
    if (previous) viewer().stoodUp(this, avatar)
  }

  /**
   * Ground sitting has AGENT_SITTING but no object parent or new link. A flying avatar keeps
   * AGENT_FLYING, and flies again when it stands.
   */
  sitAvatarOnGround(avatar: WorldAvatar): void {
    this.standAvatar(avatar)
    stopMotion(this, avatar)
    avatar.info = (avatar.info & ~(AGENT_ON_OBJECT | AGENT_IN_AIR | AGENT_WALKING | AGENT_CROUCHING)) | AGENT_SITTING
    this.animate(avatar, 'Sitting on Ground')
  }

  private readonly landings = new WeakMap<WorldAvatar, object>()

  private presence(avatar: WorldAvatar): { readonly dead: boolean } {
    const world = this
    return { get dead() { return !world.avatars.includes(avatar) } }
  }

  /** Ground stands with AGENT_FLYING emit "Hovering Up" for 0.05-0.07 s (~60 ms) before "Hovering". */
  private hoverUp(avatar: WorldAvatar): void {
    avatar.info = (avatar.info & ~AGENT_WALKING) | AGENT_IN_AIR
    this.animate(avatar, 'Hovering Up')
    const hover = this.hover(avatar)
    this.clock.scheduleTask(this.presence(avatar), this.clock.now + 60, () => {
      if (this.landings.get(avatar) !== hover || avatar.info & AGENT_SITTING) return
      const hovering = this.animationState(avatar) === 'Hovering Up'
      if (hovering && !(avatar.info & AGENT_FLYING)) return this.landAvatar(avatar, 'Falling Down')
      if (!hovering) this.landings.delete(avatar)
      else this.animate(avatar, 'Hovering')
    })
  }

  /** The avatar hovers until AGENT_FLYING clears, then falls as after a teleport. */
  private hover(avatar: WorldAvatar): object {
    const hover = {}
    this.landings.set(avatar, hover)
    const flyingSit = this.flyingSits.get(avatar) ?? {}
    this.flyingSits.set(avatar, flyingSit)
    flyingSit.hover = hover
    return hover
  }

  /**
   * The avatar is in the air with `motion` until it lands and stands. A stand from an object
   * walks for a moment after it lands; a seat that is deleted drops its sitter for longer.
   */
  private landAvatar(avatar: WorldAvatar, motion: AnimationState, origin: 'ground' | 'object' | 'removed' = 'ground'): void {
    avatar.info = (avatar.info & ~AGENT_WALKING) | AGENT_IN_AIR
    this.animate(avatar, motion)
    const landing = {}
    this.landings.set(avatar, landing)
    // Ground/object stand reads AGENT_IN_AIR "Striding" for 0.05 s, then "Standing"; object stands also read
    // AGENT_WALKING "Walking" from ~0.29-0.40 s to ~0.42-0.53 s. Teleports read "Falling Down" to the floor
    // (~0.6 s for 1.6 m), then "Landing" (~0.05-0.71 s). Removed seats read "Striding" for ~0.24-0.33 s.
    const walking: [number, number, AnimationState][] = [[350, AGENT_WALKING, 'Walking'], [480, 0, 'Standing']]
    const steps: [number, number, AnimationState][] = motion === 'Falling Down'
      ? [[600, 0, 'Landing'], [850, 0, 'Standing']]
      : origin === 'removed' ? [[270, 0, 'Standing']]
      : [[50, 0, 'Standing'], ...origin === 'object' ? walking : []]
    let expected = motion
    for (const [index, [ms, flags, state]] of steps.entries()) {
      const from = expected
      expected = state
      this.clock.scheduleTask(this.presence(avatar), this.clock.now + ms, () => {
        if (this.landings.get(avatar) !== landing || avatar.info & AGENT_SITTING) return
        if (avatar.info & AGENT_FLYING && (state === 'Walking' || from === 'Walking')) {
          if (from !== 'Walking') return
          avatar.info &= ~AGENT_WALKING
          if (this.animationState(avatar) === 'Walking') this.animate(avatar, 'Hovering')
          return
        }
        avatar.info &= ~AGENT_IN_AIR
        if (this.animationState(avatar) !== from) {
          this.landings.delete(avatar)
          return
        }
        avatar.info = (avatar.info & ~AGENT_WALKING) | flags
        this.animate(avatar, state)
        if (index === steps.length - 1) this.landings.delete(avatar)
      })
    }
  }

  private readonly flyingSits = new WeakMap<WorldAvatar, { hover?: object }>()

  /** AGENT_FLYING clears 0.31-0.36 s (~320 ms) after sitting; standing before it clears hovers, then falls on clear. */
  private landFlyingSit(avatar: WorldAvatar): void {
    const sit: { hover?: object } = {}
    this.flyingSits.set(avatar, sit)
    this.clock.scheduleTask(this.presence(avatar), this.clock.now + 320, () => {
      if (this.flyingSits.get(avatar) === sit) avatar.info &= ~AGENT_FLYING
    })
  }

  /** Any change of AGENT_FLYING ends a flying sit; an avatar hovering after it falls. */
  private endFlyingSit(avatar: WorldAvatar, sit: { hover?: object }): void {
    if (!sit.hover || this.landings.get(avatar) !== sit.hover || avatar.info & AGENT_SITTING) return
    const state = this.animationState(avatar)
    if (state === 'Hovering Up' || state === 'Hovering') this.landAvatar(avatar, 'Falling Down')
    else avatar.info &= ~AGENT_IN_AIR
  }

  private readonly arrivals = new WeakMap<WorldAvatar, { bits: number }>()
  private readonly departures = new WeakMap<WorldAvatar, Map<string, { info: number, animation: string, until: number, position: Vector, rotation: Rotation }>>()

  /** @internal Transient llGetAgentInfo bits seen as "Init" while departing `region` (0.04-0.41 s, modeled as 200 ms, keeping AGENT_FLYING and llGetAgentSize), or undefined. */
  departingAvatarInfo(avatar: WorldAvatar, region: string): number | undefined {
    const departure = this.departures.get(avatar)?.get(region)
    return departure && this.clock.now < departure.until && avatar.region !== region ? departure.info : undefined
  }

  /** @internal What llGetAnimation reads while `avatar` departs `region`: "Init" after a teleport, its seated state when carried. */
  departingAvatarAnimation(avatar: WorldAvatar, region: string): string | undefined {
    return this.departingAvatarInfo(avatar, region) === undefined ? undefined : this.departures.get(avatar)!.get(region)!.animation
  }

  /** @internal Whether `avatar` has ever teleported or been carried out of `region`. */
  hasLeft(avatar: WorldAvatar, region: string | undefined): boolean {
    return region !== undefined && !!this.departures.get(avatar)?.has(region)
  }

  private readonly lingering = new WeakMap<WorldAvatar, Map<string, { until: number, position: Vector | null, rotation: Rotation }>>()

  /**
   * @internal How `region` still knows a departed avatar: 'departing' while it reads "Init" (~200 ms,
   * dropping from llGetAgentList one +22 ms frame later), 'neighbour' while in an edge-adjacent region
   * (live position/rotation), or 'away' (~50.35 s past list drop, with null position if departed directly
   * or last neighbour position/rotation if moved onward from a neighbour).
   */
  lingeringAvatar(avatar: WorldAvatar, region: string | undefined):
    { mode: 'departing' | 'neighbour' | 'away', position: Vector | null, rotation: Rotation } | undefined {
    if (region === undefined || avatar.region === region || !this.avatars.includes(avatar)) return undefined
    const departure = this.departures.get(avatar)?.get(region)
    if (departure && this.clock.now < departure.until + 22) {
      return { mode: 'departing', position: departure.position, rotation: departure.rotation }
    }
    if (this.neighbours(region, avatar.region)) return { mode: 'neighbour', position: this.inFrame(avatar.position, avatar.region, region), rotation: avatar.rotation }
    const known = this.lingering.get(avatar)?.get(region)
    return known && this.clock.now < known.until ? { mode: 'away', position: known.position, rotation: known.rotation } : undefined
  }

  /** Regions that share an edge; diagonal ones don't count. */
  private neighbours(a: string, b: string): boolean {
    const ca = this.regions.get(a)?.corner, cb = this.regions.get(b)?.corner
    if (!ca || !cb || a === b) return false
    const dx = Math.abs(ca.x - cb.x), dy = Math.abs(ca.y - cb.y)
    return dx + dy === 256 && (dx === 0 || dy === 0)
  }

  private inFrame(position: Vector, from: string, to: string): Vector {
    const a = this.corner(from), b = this.corner(to)
    return { x: position.x + a.x - b.x, y: position.y + a.y - b.y, z: position.z }
  }

  private leave(avatar: WorldAvatar, from: string, to: string): void {
    let known = this.lingering.get(avatar)
    if (!known) this.lingering.set(avatar, known = new Map())
    const until = this.clock.now + 200 + 22 + 50_350
    const rotation = { ...avatar.rotation }
    if (!this.neighbours(from, to)) known.set(from, { until, position: null, rotation })
    for (const region of this.regions.keys()) {
      if (region !== to && this.neighbours(region, from) && !this.neighbours(region, to)) {
        known.set(region, { until, position: this.inFrame(avatar.position, from, region), rotation })
      }
    }
  }

  private depart(avatar: WorldAvatar, to: string, info: number, animation: string): void {
    let departures = this.departures.get(avatar)
    if (!departures) this.departures.set(avatar, departures = new Map())
    departures.set(avatar.region, { info, animation, until: this.clock.now + 200, position: { ...avatar.position }, rotation: { ...avatar.rotation } })
    this.leave(avatar, avatar.region, to)
    const worn = this.linksets.filter(l => !l.dead && l.attachment?.avatar.toLowerCase() === avatar.key.toLowerCase())
    for (const linkset of worn) linkset.leftRegion(avatar.sittingOn?.linkset ?? undefined)
  }

  /**
   * @internal `avatar`'s seat is about to carry it over a border into `to`. The region it leaves
   * keeps it as after a teleport, but for that moment reads it seated, not on the object, still in its animation.
   */
  carryAvatar(avatar: WorldAvatar, to: string): void {
    if (avatar.region === to) return
    this.depart(avatar, to, avatar.info & ~AGENT_ON_OBJECT, this.animationState(avatar) ?? '')
    moveRegionAnimations(this.clock, avatar.region, to, avatar.key)
  }

  /** @internal A teleport: stand the avatar, move it with its animations, and let it fall unless it flies. */
  relocateAvatar(avatar: WorldAvatar, region: string, position: Vector): void {
    moveInterrupted(avatar, 'was teleported')
    this.unseat(avatar, null)
    stopMotion(this, avatar)
    this.avatarCameras.delete(avatar)
    moveRegionAnimations(this.clock, avatar.region, region, avatar.key)
    if (avatar.region !== region) {
      this.depart(avatar, region, avatar.info & ~CLEARED_ON_DEPARTURE, 'Init')
      this.arrive(avatar)
    }
    avatar.region = region
    avatar.position = { ...position }
    this.arriveInAir(avatar)
  }

  /** A teleport or logon puts the avatar in the air: it hovers if it flies and falls if not. */
  private arriveInAir(avatar: WorldAvatar): void {
    if (avatar.info & AGENT_FLYING) {
      // Flying teleports (including ground sits or sit-event llTeleportAgent) keep AGENT_FLYING "Hovering".
      avatar.info = (avatar.info & ~AGENT_WALKING) | AGENT_IN_AIR
      this.hover(avatar)
      this.animate(avatar, 'Hovering')
      return
    }
    // Non-flying teleports read AGENT_IN_AIR "Falling Down" until landing.
    this.landAvatar(avatar, 'Falling Down')
  }

  private readonly outfits = new WeakMap<WorldAvatar, Array<{ linkset: Linkset, point: number }>>()
  private readonly onlineByKey = new Map<string, boolean>()

  /**
   * @internal Whether the avatar with `key` is logged on, once logOffAvatar or logOnAvatar has
   * said so; undefined for an avatar that has never logged off.
   */
  avatarOnline(key: string): boolean | undefined {
    return this.onlineByKey.get(key.toLowerCase())
  }
  private readonly logons = new WeakMap<WorldAvatar, object>()
  private readonly offline: WorldAvatar[] = []

  /** The avatars that are logged off, in the order they logged off. */
  get loggedOffAvatars(): readonly WorldAvatar[] {
    return [...this.offline]
  }

  /** The avatar with `key`, logged on or off, or undefined. */
  avatarByKey(key: string) {
    const lower = key.toLowerCase()
    return this.avatars.find(a => a.key.toLowerCase() === lower) ?? this.offline.find(a => a.key.toLowerCase() === lower)
  }

  /**
   * Log `avatar` off. A seat it sits on gets changed(CHANGED_LINK); its worn objects go to
   * inventory with no attach event, and temporary ones are deleted. Its viewer session ends,
   * taking its RLV restrictions and pending replies with it. Until it logs on again,
   * scripts read it as no avatar at all. False if it is logged off already.
   */
  logOffAvatar(avatar: WorldAvatar): boolean {
    const index = this.avatars.indexOf(avatar)
    if (index < 0) return false
    moveInterrupted(avatar, 'logged off')
    this.avatars.splice(index, 1)
    this.offline.push(avatar)
    this.logons.delete(avatar)
    this.onlineByKey.set(avatar.key.toLowerCase(), false)
    // Ending the session first keeps the stand below from queueing RLV returns to the seat or ground.
    avatar.viewer.session.reset()
    viewer().cancelSit(avatar)
    viewer().cancelGroundSit(avatar)
    this.unseat(avatar, null)
    regionAnimations(this.clock, avatar.region).delete(avatar.key.toLowerCase())
    const arrival = this.arrivals.get(avatar)
    if (arrival) avatar.info |= arrival.bits
    for (const state of [this.arrivals, this.landings, this.flyingSits, this.departures, this.lingering, this.avatarCameras]) state.delete(avatar)
    forgetMotion(avatar)
    const worn = this.linksets.filter(l => !l.dead && l.attachment?.avatar.toLowerCase() === avatar.key.toLowerCase())
    for (const linkset of worn) linkset.detachFromAvatar(true, avatar.region)
    const outfit = (this.outfits.get(avatar) ?? []).concat(worn.filter(l => !l.dead).map(linkset => ({ linkset, point: linkset.savedAttachmentPoint })))
    this.outfits.set(avatar, outfit)
    return true
  }

  /**
   * Log a logged-off `avatar` on, where it logged off unless `region` and `position` say otherwise.
   * It falls to the ground, and 2 s later (1.89-2.16 s in SL) its worn objects come back from
   * inventory with on_rez and then attach. False if it is logged on already.
   */
  logOnAvatar(avatar: WorldAvatar, options: { region?: string, position?: Vector } = {}): boolean {
    if (this.avatars.includes(avatar) || !this.outfits.has(avatar)) return false
    if (options.position && !Object.values(options.position).every(Number.isFinite)) throw new RangeError('logOnAvatar needs a finite position')
    if (options.region !== undefined) this.region(options.region)
    this.avatars.push(avatar)
    const offline = this.offline.indexOf(avatar)
    if (offline >= 0) this.offline.splice(offline, 1)
    this.onlineByKey.set(avatar.key.toLowerCase(), true)
    avatar.region = options.region ?? avatar.region
    avatar.position = { ...(options.position ?? avatar.position) }
    avatar.info &= ~CLEARED_ON_DEPARTURE
    this.arriveInAir(avatar)
    avatar.viewer.session.login()
    const world = this
    const logon = {}
    this.logons.set(avatar, logon)
    this.clock.scheduleTask({ get dead() { return world.logons.get(avatar) !== logon } }, this.clock.now + 2000, () => {
      const outfit = this.outfits.get(avatar) ?? []
      this.outfits.set(avatar, [])
      for (const { linkset, point } of outfit) if (!linkset.dead) linkset.attachToAvatar(avatar.key, point)
    })
    return true
  }

  /** Mask AGENT_ATTACHMENTS and AGENT_SCRIPTED for 0.35 s (0.34-0.38 s in SL) after a cross-region teleport arrival. */
  private arrive(avatar: WorldAvatar): void {
    const arrival = { bits: avatar.info & (AGENT_ATTACHMENTS | AGENT_SCRIPTED) | (this.arrivals.get(avatar)?.bits ?? 0) }
    this.arrivals.set(avatar, arrival)
    avatar.info &= ~arrival.bits
    this.clock.scheduleTask(this.presence(avatar), this.clock.now + 350, () => {
      if (this.arrivals.get(avatar) !== arrival) return
      this.arrivals.delete(avatar)
      avatar.info |= arrival.bits
    })
  }

  private animationState(avatar: WorldAvatar): AnimationState | undefined {
    return regionAnimations(this.clock, avatar.region).get(avatar.key.toLowerCase())?.state
  }

  private animate(avatar: WorldAvatar, state: AnimationState): void {
    setAnimationState(regionAnimations(this.clock, avatar.region), avatar.key, state)
  }

  private sitChanged(linkset: Linkset, late = false): void {
    // Match the linkset's linking/unlinking event policy.
    const pending = this.clock.pendingEvents().filter(e => e.event === 'changed' && e.payload['changes'] === CHANGED_LINK)
    for (const script of linkset.allScripts()) {
      if (!script.running) continue
      const waiting = pending.filter(e => e.target === script)
      if (waiting.length >= 2 || waiting.some(e => e.at >= script.resumedAt)) continue
      if (late) this.clock.scheduleNextFrame(script, 'changed', { changes: CHANGED_LINK })
      else this.clock.schedule(script, this.clock.now, 'changed', { changes: CHANGED_LINK })
    }
  }

  private entity(opts: WorldObjectOptions): WorldEntity {
    this.region(opts.region)
    const index = this.entitiesMade++
    return {
      key: opts.key ?? deterministicKey(`world/entity/${index}`),
      name: opts.name ?? 'Object', region: opts.region,
      position: { ...(opts.position ?? ZERO_VECTOR) },
      rotation: { ...(opts.rotation ?? ZERO_ROTATION) },
      velocity: { ...(opts.velocity ?? ZERO_VECTOR) },
      owner: opts.owner ?? NULL_KEY, group: opts.group ?? NULL_KEY,
      physical: opts.physical ?? false, scripted: opts.scripted ?? false,
      active: opts.active ?? false,
      size: { ...(opts.size ?? { x: 0.5, y: 0.5, z: 0.5 }) }, phantom: opts.phantom ?? false,
    }
  }

  addRegion(name: string, corner: RegionCorner, settings: RegionSettings = {}): void {
    if (settings.timeDilation !== undefined) checkTimeDilation(name, settings.timeDilation)
    if (settings.fps !== undefined) checkFps(name, settings.fps)
    this.regions.set(name, { ...settings, name, corner, environmentChanges: newEnvironmentChanges(),
      terrainEdits: new Map(), groundTextures: new Map(), groundTextureCalls: [] })
  }

  /** Change what llGetRegionTimeDilation reports in region `name` from now on. */
  setRegionTimeDilation(name: string, timeDilation: number): void {
    const region: { timeDilation?: number } = this.region(name)
    checkTimeDilation(name, timeDilation)
    region.timeDilation = timeDilation
  }

  /** Change what llGetRegionFPS and SIM_STAT_PHYSICS_FPS report in region `name` from now on. */
  setRegionFps(name: string, fps: number): void {
    const region: { fps?: number } & Pick<Region, 'frames'> = this.region(name)
    checkFps(name, fps)
    region.frames = { at: this.clock.now, count: frameCount(this.region(name), this.clock.now) }
    region.fps = fps
  }

  addParcel(opts: WorldParcelOptions): Parcel {
    this.region(opts.region)
    const parcel: Parcel = {
      ...opts,
      effects: [],
      media: { texture: NULL_KEY, url: '', type: '', width: 0, height: 0, description: '', loop: 0, ...opts.media },
      id: opts.id ?? deterministicKey(`world/parcel/${this.parcels.length}`),
      bounds: opts.bounds ?? { min: { x: 0, y: 0 }, max: { x: 256, y: 256 } },
      owner: opts.owner ?? NULL_KEY,
    }
    this.parcels.push(parcel)
    return parcel
  }

  /** Positions outside the region read its nearest edge, never a neighbouring region. */
  parcelAt(region: string, position: Vector): Parcel | undefined {
    const x = Math.min(255.999999, Math.max(0, position.x))
    const y = Math.min(255.999999, Math.max(0, position.y))
    for (let i = this.parcels.length - 1; i >= 0; --i) {
      const p = this.parcels[i]!
      if (p.region === region && x >= p.bounds.min.x && x < p.bounds.max.x && y >= p.bounds.min.y && y < p.bounds.max.y) return p
    }
    return undefined
  }

  /** Region `name`; throws for a region this world does not have. */
  region(name: string | undefined): Region {
    const region = name === undefined ? undefined : this.regions.get(name)
    if (!region) throw new Error(`World: no region named '${name}'`)
    return region
  }

  /** Case-insensitive viewer region lookup; unknown names remain unresolved. */
  regionNamed(name: string): Region | undefined {
    return [...this.regions.values()].find(region => region.name.toLowerCase() === name.toLowerCase())
  }

  /** Request an offer to teleport to another avatar. */
  requestTeleport(requester: WorldAvatar, recipient: WorldAvatar): AvatarTeleportRequest {
    return viewer().requestTeleport(this, requester, recipient)
  }

  /** Accept a pending request by sending an offer, or decline it. */
  respondTeleportRequest(avatar: WorldAvatar, request: AvatarTeleportRequest, decision: TeleportOfferDecision): AvatarTeleportRequest {
    return viewer().respondTeleportRequest(this, avatar, request, decision)
  }

  /** Deliver a teleport offer with an explicit resolved global destination. */
  offerTeleport(sender: WorldAvatar, recipient: WorldAvatar, destination: Vector): TeleportOffer {
    return viewer().offerTeleport(this, sender, recipient, destination)
  }

  /** Accept or decline a pending offer for its original recipient. */
  respondTeleportOffer(avatar: WorldAvatar, offer: TeleportOffer, decision: TeleportOfferDecision): TeleportOffer {
    return viewer().respondTeleportOffer(this, avatar, offer, decision)
  }

  /** Attempt travel to a landmark's resolved global coordinates. */
  userTeleportAvatarViaLandmark(avatar: WorldAvatar, globalPosition: Vector): UserTeleportAction {
    return viewer().teleport(this, avatar, 'landmark', globalPosition)
  }

  /** Attempt travel to global coordinates selected on the map. */
  userTeleportAvatarViaMap(avatar: WorldAvatar, globalPosition: Vector): UserTeleportAction {
    return viewer().teleport(this, avatar, 'map', globalPosition)
  }

  /** Move an avatar through explicitly registered regions; its attachments get teleport and region changes. */
  teleportAvatar(avatar: WorldAvatar, globalPosition: Vector, lookAt?: Vector, applyLanding = false): boolean {
    if (!this.avatars.includes(avatar) || !Object.values(globalPosition).every(Number.isFinite) ||
      lookAt && !Object.values(lookAt).every(Number.isFinite)) return false
    const region = this.regionAt(globalPosition.x, globalPosition.y)
    if (!region) return false
    let position = { x: globalPosition.x - region.corner.x, y: globalPosition.y - region.corner.y, z: globalPosition.z }
    if (applyLanding) {
      const landing = this.teleportLanding(avatar, region, position)
      if (!landing) return false
      position = landing.position
      lookAt = landing.lookAt ?? lookAt
    }
    const sameRegion = avatar.region === region.name
    wearerTeleported(this, avatar, !sameRegion, () => {
      this.relocateAvatar(avatar, region.name, position)
      viewer().cancelSeatRequests(avatar, sameRegion)
      viewer().teleportedDuringGroundSit(avatar, sameRegion)
      if (lookAt && (lookAt.x || lookAt.y)) {
        const half = Math.atan2(lookAt.y, lookAt.x) / 2
        avatar.rotation = { x: 0, y: 0, z: Math.sin(half), s: Math.cos(half) }
      }
    }, () => this.reportTeleport(avatar, !sameRegion))
    return true
  }

  // Cross-region teleports fire worn changed(CHANGED_TELEPORT | CHANGED_REGION) after the region handoff (~640 ms, 577-834 ms).
  /** @internal Tell the avatar's attachments it arrived: at once in its region, after the handoff in another. */
  reportTeleport(avatar: WorldAvatar, crossing: boolean): void {
    const changes = CHANGED_TELEPORT | (crossing ? CHANGED_REGION : 0)
    const report = () => {
      for (const linkset of this.linksets) {
        if (linkset.dead || linkset.attachment?.avatar.toLowerCase() !== avatar.key.toLowerCase()) continue
        for (const script of linkset.allScripts()) {
          if (script.running) this.clock.schedule(script, this.clock.now, 'changed', { changes })
        }
      }
    }
    if (crossing) this.clock.scheduleTask(this.presence(avatar), this.clock.now + 640, report)
    else report()
  }

  /** Resolve forced location travel before changing seating or attachment state. */
  private teleportLanding(avatar: WorldAvatar, region: Region, requested: Vector): { position: Vector; lookAt?: Vector } | undefined {
    let position = { ...requested }
    const estate = region.estateManagers?.some(key => key.toLowerCase() === avatar.key.toLowerCase())
    const exempt = (parcel: Parcel | undefined) => estate || parcel?.owner.toLowerCase() === avatar.key.toLowerCase()
    const blocked = (parcel: Parcel | undefined) => parcel?.tpRouting === 0 && !exempt(parcel)
    let parcel = this.parcelAt(region.name, position)
    if (blocked(parcel)) {
      // Partition overlapping rectangular parcels into cells with a single effective policy.
      const parcels = this.parcels.filter(p => p.region === region.name)
      const boundaries = (axis: 'x' | 'y') => [...new Set([0, 256, ...parcels.flatMap(p =>
        [p.bounds.min[axis], p.bounds.max[axis]].map(n => Math.max(0, Math.min(256, n))))])].sort((a, b) => a - b)
      const xs = boundaries('x'), ys = boundaries('y')
      let nearest: Vector | undefined
      let distance = Infinity
      for (let i = 1; i < xs.length; ++i) for (let j = 1; j < ys.length; ++j) {
        // Upper edges are excluded by parcelAt, so land just inside them.
        const x = Math.max(xs[i - 1]!, Math.min(xs[i]! - 0.000001, requested.x))
        const y = Math.max(ys[j - 1]!, Math.min(ys[j]! - 0.000001, requested.y))
        const candidate = { x, y, z: requested.z }
        if (blocked(this.parcelAt(region.name, candidate))) continue
        const squared = (x - requested.x) ** 2 + (y - requested.y) ** 2
        if (squared < distance) { nearest = candidate; distance = squared }
      }
      if (!nearest) return undefined
      position = nearest
      parcel = this.parcelAt(region.name, position)
    }
    let lookAt: Vector | undefined
    const point = parcel?.landingPoint
    if (parcel && !exempt(parcel) && (parcel.tpRouting ?? 1) === 1 && point && (point.x || point.y || point.z)) {
      position = { ...point }
      lookAt = parcel.landingLookAt
    }
    position.z = Math.max(position.z, standingHeight(region, position))
    return { position, ...(lookAt ? { lookAt } : {}) }
  }

  /** The corner of region `name`; throws for a region this world does not have. */
  corner(name: string | undefined): RegionCorner {
    return this.region(name).corner
  }

  /** The region covering global position (`x`, `y`), if this world has one there. */
  regionAt(x: number, y: number): Region | undefined {
    for (const region of this.regions.values()) {
      const dx = x - region.corner.x
      const dy = y - region.corner.y
      if (dx >= 0 && dx < 256 && dy >= 0 && dy < 256) return region
    }
    return undefined
  }

  /** Entry intersections with the region's placed boxes and avatars, nearest first. */
  castRay(region: string, start: Vector, end: Vector, options: RayOptions): RayHit[] {
    const hits = castRayBoxes(this.linksets.filter(l => l.region === region),
      [...this.objects, ...this.avatars].filter(e => e.region === region), start, end, options)
    if (!(options.rejectTypes & 8)) hits.push(...castRayTerrain(this.region(region), start, end))
    return hits.sort((a, b) => a.fraction - b.fraction)
  }

  allScripts(): Script[] {
    return this.linksets.flatMap((l) => l.allScripts())
  }

  /**
   * Restart a region: every script in it, worn or rezzed, loses its URLs and gets
   * changed(CHANGED_REGION_START), and keeps its state.
   */
  restartRegion(name: string): void {
    this.region(name)
    for (const linkset of this.linksets) {
      if (linkset.dead || linkset.region !== name) continue
      for (const script of linkset.allScripts()) {
        script.releaseUrls()
        if (script.running) this.clock.schedule(script, this.clock.now, 'changed', { changes: CHANGED_REGION_START })
      }
    }
  }
}

export interface RayOptions {
  readonly rejectTypes: number
  readonly detectPhantom: boolean
}

export interface RayHit {
  readonly key: string
  readonly rootKey: string
  readonly linkNumber: number
  readonly position: Vector
  readonly normal: Vector
  readonly fraction: number
}

/** Intersect an oriented box, excluding rays whose start is strictly inside. */
function boxEntry(start: Vector, end: Vector, position: Vector, rotation: Rotation, size: Vector): Omit<RayHit, 'key' | 'rootKey' | 'linkNumber'> | undefined {
  const inverse = conjugate(rotation)
  const local = rotateVector({ x: start.x - position.x, y: start.y - position.y, z: start.z - position.z }, inverse)
  const delta = { x: end.x - start.x, y: end.y - start.y, z: end.z - start.z }
  const direction = rotateVector(delta, inverse)
  if (Math.abs(local.x) < size.x / 2 && Math.abs(local.y) < size.y / 2 && Math.abs(local.z) < size.z / 2) return
  let entry = -Infinity
  let exit = 1
  let normal: Vector = { x: 0, y: 0, z: 0 }
  for (const axis of ['x', 'y', 'z'] as const) {
    const half = size[axis] / 2
    if (direction[axis] === 0) {
      if (Math.abs(local[axis]) > half) return
      continue
    }
    const a = (-half - local[axis]) / direction[axis]
    const b = (half - local[axis]) / direction[axis]
    const near = Math.min(a, b)
    if (near > entry) {
      entry = near
      normal = { x: 0, y: 0, z: 0, [axis]: direction[axis] > 0 ? -1 : 1 }
    }
    exit = Math.min(exit, Math.max(a, b))
    if (entry > exit) return
  }
  if (entry < 0 || entry >= 1) return
  const rotated = rotateVector(normal, rotation)
  return { fraction: entry,
    position: { x: start.x + delta.x * entry, y: start.y + delta.y * entry, z: start.z + delta.z * entry },
    normal: { x: rotated.x + 0, y: rotated.y + 0, z: rotated.z + 0 },
  }
}

interface Plane { readonly normal: Vector; readonly offset: number }

const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z
const minus = (a: Vector, b: Vector): Vector => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })

type AvatarPose = 'standing' | 'seated' | 'ground'

const hullPlanes = new Map<string, readonly Plane[]>()

/**
 * In-world, rays hit an avatar on a convex hull set by its pose and its llGetAgentSize height h,
 * not on a box or a capsule. In the avatar's frame, with x forward and heights from the avatar's
 * position, each hull joins rings of corners, mirrored across x = 0 where written with ±:
 * - Standing, with the top t = h / 2 + 0.05: the bottom at -t, (±0.05, ±0.05); 0.65 m above the
 *   bottom, (0.225, ±0.1125), (-0.1949, ±0.1125), (0, ±0.225); 0.825 h above the bottom,
 *   (±0.225, ±0.1), (0, ±0.3); the top at t, (±0.1125, ±0.1).
 * - Sitting on an object, a wedge leaning back: (0.1375, ±0.3) at -0.3 - 0.375 h,
 *   (-0.5375, ±0.3) at -0.3 - 0.125 h, (0.025, ±0.15) at -0.3, (-0.5375, ±0.15) at -0.3 + 0.25 h.
 *   It doesn't change with the sit target or the animation playing.
 * - Sitting on the ground: (±0.3375, ±0.45) at -0.375 h up to (±0.225, ±0.15) at 0.
 * Measured on avatars 1.13977, 1.55859, 1.65382, 1.70672 and 2.20989 m tall (seated and on the
 * ground at all but 1.65382); the hulls give every measured hit and miss at each height.
 */
function avatarHull(pose: AvatarPose, h: number): readonly Plane[] {
  const key = `${pose} ${h}`
  const cached = hullPlanes.get(key)
  if (cached) return cached
  const vertices: Vector[] = []
  const mirrored = (x: number, y: number, z: number) => vertices.push({ x, y, z }, { x, y: -y, z })
  if (pose === 'standing') {
    const top = h / 2 + 0.05, low = 0.65 - top, middle = 0.825 * h - top
    for (const s of [1, -1]) {
      mirrored(0.05 * s, 0.05, -top)
      mirrored(0.225 * s, 0.1, middle)
      mirrored(0.1125 * s, 0.1, top)
    }
    mirrored(0.225, 0.1125, low)
    mirrored(-0.1949, 0.1125, low)
    mirrored(0, 0.225, low)
    mirrored(0, 0.3, middle)
  } else if (pose === 'seated') {
    mirrored(0.1375, 0.3, -0.3 - 0.375 * h)
    mirrored(-0.5375, 0.3, -0.3 - 0.125 * h)
    mirrored(0.025, 0.15, -0.3)
    mirrored(-0.5375, 0.15, -0.3 + 0.25 * h)
  } else {
    for (const s of [1, -1]) {
      mirrored(0.3375 * s, 0.45, -0.375 * h)
      mirrored(0.225 * s, 0.15, 0)
    }
  }
  const planes: Plane[] = []
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      for (let k = j + 1; k < vertices.length; k++) {
        const a = vertices[i]!, u = minus(vertices[j]!, a), v = minus(vertices[k]!, a)
        const cross = { x: u.y * v.z - u.z * v.y, y: u.z * v.x - u.x * v.z, z: u.x * v.y - u.y * v.x }
        const length = Math.hypot(cross.x, cross.y, cross.z)
        if (length < 1e-9) continue
        let normal = { x: cross.x / length, y: cross.y / length, z: cross.z / length }
        const sides = vertices.map(p => dot(normal, minus(p, a)))
        if (sides.every(d => d >= -1e-9)) normal = { x: -normal.x, y: -normal.y, z: -normal.z }
        else if (!sides.every(d => d <= 1e-9)) continue
        planes.push({ normal, offset: dot(normal, a) })
      }
    }
  }
  hullPlanes.set(key, planes)
  return planes
}

const avatarPose = (entity: WorldEntity): AvatarPose | undefined => {
  if (entity.username === undefined) return
  const info = (entity as WorldAvatar).info
  return !(info & AGENT_SITTING) ? 'standing' : info & AGENT_ON_OBJECT ? 'seated' : 'ground'
}

/** Intersect a convex hull, excluding rays whose start is inside. */
function hullEntry(start: Vector, end: Vector, position: Vector, rotation: Rotation, planes: readonly Plane[]): Omit<RayHit, 'key' | 'rootKey' | 'linkNumber'> | undefined {
  const inverse = conjugate(rotation)
  const local = rotateVector(minus(start, position), inverse)
  const delta = minus(end, start)
  const direction = rotateVector(delta, inverse)
  let entry = -Infinity
  let exit = 1
  let normal: Vector = { x: 0, y: 0, z: 0 }
  for (const plane of planes) {
    const distance = dot(plane.normal, local) - plane.offset
    const rate = dot(plane.normal, direction)
    if (rate === 0) {
      if (distance > 0) return
      continue
    }
    const t = -distance / rate
    if (rate < 0) {
      if (t > entry) {
        entry = t
        normal = plane.normal
      }
    } else exit = Math.min(exit, t)
    if (entry > exit) return
  }
  if (entry < 0 || entry >= 1) return
  const rotated = rotateVector(normal, rotation)
  return { fraction: entry,
    position: { x: start.x + delta.x * entry, y: start.y + delta.y * entry, z: start.z + delta.z * entry },
    normal: { x: rotated.x + 0, y: rotated.y + 0, z: rotated.z + 0 },
  }
}

/** Shared by World ray queries and a standalone linkset's own-prim query. */
export function castRayBoxes(linksets: readonly Linkset[], entities: readonly WorldEntity[], start: Vector, end: Vector, options: RayOptions): RayHit[] {
  const hits: RayHit[] = []
  const add = (key: string, rootKey: string, linkNumber: number, position: Vector, rotation: Rotation, size: Vector, physical: boolean, phantom: boolean, avatar: boolean, pose?: AvatarPose) => {
    if (avatar ? (options.rejectTypes & 1) : phantom ? !options.detectPhantom : (options.rejectTypes & (physical ? 2 : 4))) return
    const hit = pose ? hullEntry(start, end, position, rotation, avatarHull(pose, size.z)) : boxEntry(start, end, position, rotation, size)
    if (hit) hits.push({ ...hit, key, rootKey, linkNumber })
  }
  for (const linkset of linksets) {
    // In-world, no ray hit an attachment.
    if (linkset.dead || linkset.attachment) continue
    const root = linkset.prims[0]!
    for (const prim of linkset.prims) {
      if (prim.params.physicsShapeType === 1) continue
      add(prim.key, root.key, prim === root ? 0 : prim.linkNumber, prim.regionPosition(), prim.regionRotation(), prim.params.size,
        (root.statusFlags & 1) !== 0, (root.statusFlags & 16) !== 0 || root.volumeDetect, false)
    }
  }
  for (const entity of entities) {
    add(entity.key, entity.key, 0, entity.position, entity.rotation, entity.size ?? { x: 0.5, y: 0.5, z: 0.5 },
      entity.physical, entity.phantom ?? false, entity.username !== undefined, avatarPose(entity))
  }
  return hits.sort((a, b) => a.fraction - b.fraction)
}

/** Intersect the same bilinear height grid used by llGround, from either side. */
export function castRayTerrain(settings: TerrainSource, start: Vector, end: Vector): RayHit[] {
  const height = terrainHeights(settings)
  const delta = { x: end.x - start.x, y: end.y - start.y, z: end.z - start.z }
  const point = (t: number): Vector => ({ x: start.x + delta.x * t, y: start.y + delta.y * t, z: start.z + delta.z * t })
  // In each grid cell the height along the ray is quadratic. Split only at cell boundaries.
  const boundaries = new Set([0, 1])
  for (const axis of ['x', 'y'] as const) {
    if (!delta[axis]) continue
    for (let cell = 0; cell <= 256; ++cell) {
      const t = (cell - start[axis]) / delta[axis]
      if (t > 0 && t < 1) boundaries.add(t)
    }
  }
  const times = [...boundaries].sort((a, b) => a - b)
  const hits: RayHit[] = []
  for (let i = 1; i < times.length; ++i) {
    const lo = times[i - 1]!
    const hi = times[i]!
    const midpoint = point((lo + hi) / 2)
    if (midpoint.x < 0 || midpoint.x >= 256 || midpoint.y < 0 || midpoint.y >= 256) continue
    const x = Math.floor(midpoint.x), y = Math.floor(midpoint.y)
    const h00 = height(x, y), h10 = height(x + 1, y), h01 = height(x, y + 1), h11 = height(x + 1, y + 1)
    const surface = (p: Vector) => {
      const u = p.x - x, v = p.y - y
      return h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v
    }
    const f0 = point(lo).z - surface(point(lo)), f1 = point(hi).z - surface(point(hi))
    const fm = midpoint.z - surface(midpoint)
    const a = 2 * (f0 + f1 - 2 * fm), b = f1 - f0 - a
    let roots: number[] = []
    if (Math.abs(a) < 1e-10) {
      if (Math.abs(b) > 1e-10) roots = [-f0 / b]
    } else {
      const discriminant = b * b - 4 * a * f0
      if (discriminant >= 0) roots = [(-b - Math.sqrt(discriminant)) / (2 * a), (-b + Math.sqrt(discriminant)) / (2 * a)]
    }
    for (const root of roots.sort((a, b) => a - b)) {
      if (root < 0 || root > 1) continue
      const t = lo + (hi - lo) * root
      if (t >= 1 || hits.some(h => Math.abs(h.fraction - t) < 1e-9)) continue
      const p = point(t), u = p.x - x, v = p.y - y
      const nx = -((h10 - h00) * (1 - v) + (h11 - h01) * v)
      const ny = -((h01 - h00) * (1 - u) + (h11 - h10) * u)
      const length = Math.hypot(nx, ny, 1)
      const index = settings.groundLinkNumber ?? 0
      hits.push({ key: NULL_KEY, rootKey: NULL_KEY, linkNumber: (typeof index === 'number' ? index : index(p.x, p.y)) | 0,
        fraction: t, position: p, normal: { x: nx / length + 0, y: ny / length + 0, z: 1 / length } })
    }
  }
  return hits.sort((a, b) => a.fraction - b.fraction)
}
