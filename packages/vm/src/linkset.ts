import { viewer } from './viewer.js'
import { advanceTime, drainQueue } from './drain.js'
import { playCollisionSounds, playLandSound } from './builtins/collision.js'
import { copyPhysicalMotion, duplicatedPhysical, queueMoving, SELECTION_MS, selectMotion, selectPhysical, setVelocity, pulledWearer, wornTargetGone } from './builtins/motion.js'
import { LinksetClock, SIM_FRAME_MS, cameUp } from './clock.js'
import { Prim } from './prim.js'
import { deterministicKey } from './keys.js'
import { restepRezzedShape } from './prim-params.js'
import type { Script } from './script.js'
import { mergeLinksetData, type LinksetDataEntry } from './builtins/linksetdata.js'
import type { LinkedMessageEntry } from './builtins/linked.js'
import type { DetectedEntry } from './builtins/detected.js'
import { armTouches, cutRootClicks, endLateClick, pressFor, releaseFor, TOUCH_REPEAT_MS, type HeldTouch } from './touch.js'
import { scriptFeatures } from './script-features.js'
import { rememberNotecardAsset } from './builtins/notecard-search.js'
import { stopAnimationsFrom } from './builtins/animation.js'
import { forgetDetaching, noteDetaching, urlsFitWearer } from './builtins/http.js'
import type { ChatType } from './runtime.js'
import type { World, WorldAvatar } from './world.js'
import { NULL_KEY, ZERO_VECTOR, type Rotation, type Vector } from './values/types.js'
import { sameKey } from './builtins/helpers.js'
import { conjugate, mulRotation, rotateVector } from './values/ops.js'
import type { InventoryItem } from './inventory.js'
import { holdRezzes, type RezFilter, type RezHold, type RezHoldOptions } from './rez-hold.js'
import {
  LINK_ROOT,
  LINK_SET,
  LINK_ALL_OTHERS,
  LINK_ALL_CHILDREN,
  LINK_THIS,
  PASS_ALWAYS,
  PASS_NEVER,
  CHANGED_LINK,
  CHANGED_REGION,
  KFM_CMD_STOP,
  PERM_COPY,
  REGION_FLAG_ALLOW_DAMAGE,
  STATUS_DIE_ON_NO_REZZER,
  STATUS_PHANTOM,
  STATUS_PHYSICS,
  STATUS_ROTATE_X,
  STATUS_ROTATE_Y,
  STATUS_ROTATE_Z,
} from './generated/constants.js'

/** A link of an object: one of its prims, or an avatar seated on it. */
export type Link = Prim | WorldAvatar

export const isPrim = (link: Link | undefined): link is Prim => link instanceof Prim

export interface LinksetOptions {
  /** Owner key applied to all scripts in this linkset. */
  readonly owner?: string
  /**
   * Unix time in seconds at virtual time 0, read by llGetUnixTime and
   * friends. Default 0. Ignored in a world, whose clock the linkset shares.
   */
  readonly startUnixTime?: number
  /** World to join; the linkset shares its clock and chats with its other linksets. */
  readonly world?: World
  /** Region of `world` the linkset is in. */
  readonly region?: string
  /** Start parameter the object was rezzed with, read by llGetStartParameter. Default 0. */
  readonly startParameter?: number
  /** Start string the object was rezzed with, read by llGetStartString. Default "". */
  readonly startString?: string
  /** Whether the object is an animated mesh, so llStartObjectAnimation plays. Default false. */
  readonly animesh?: boolean
}

/** Attachment state shared by every prim in a worn linkset. */
export interface Attachment {
  readonly avatar: string
  readonly point: number
  readonly temporary: boolean
  /** Sequence among this clock's currently worn objects. */
  readonly order: number
}

export interface TouchOptions {
  /** Face of the prim that was clicked. Default 0. */
  readonly face?: number
  /** Where on the face the click landed, as texture coordinates. */
  readonly st?: Vector
  /** Where on the texture the click landed, after repeats and offsets. */
  readonly uv?: Vector
  /** Where the click landed, as the viewer reports it: region coordinates, or the HUD's own for a HUD. */
  readonly pos?: Vector
  /** The surface normal at the point clicked. */
  readonly normal?: Vector
  /** The surface binormal at the point clicked. */
  readonly binormal?: Vector
  /** Milliseconds the click is held before release. Default 0. */
  readonly hold?: number
  /**
   * Who clicked. Defaults to the owner. When that avatar is in the object's world, llDetectedPos,
   * Rot, Vel, Type and Group read the avatar at the click, and at the release in touch_end; `pos`,
   * `rot`, `vel`, `type` and `group` set here replace them for the whole click. Any other toucher
   * reads zero for those not set. A click released while its avatar is logged off raises no
   * touch_end, and its scripts keep getting `touch` until that avatar's next click.
   */
  readonly avatar?: Omit<DetectedEntry, 'linkNumber' | 'touchFace' | 'touchST' | 'touchUV' | 'touchPos' | 'touchNormal' | 'touchBinormal'>
}

let wornAgain = 0

export interface RezRecord {
  readonly rezzer: Prim
  readonly rezzerKey: string
  /** The rezzing object's root key at the rez: it stays family after the rezzing prim is unlinked. */
  readonly rezzerRootKey: string
  readonly item: InventoryItem
  readonly copyable: boolean
  flags: number
  velocity: Vector
  acceleration: Vector
  accelerationLocal: boolean
}

const TOUCH_EVENTS = ['touch_start', 'touch', 'touch_end'] as const

const TOUCHER_VALUES = ['pos', 'rot', 'vel', 'type', 'group'] as const
type Toucher = Pick<DetectedEntry, typeof TOUCHER_VALUES[number]>

/** A click pressed and not yet released. */
interface PressedClick {
  readonly prim: Prim
  readonly by: string
  readonly detected: ReadonlyArray<DetectedEntry>
  /** The toucher values the test gave, which the whole click keeps. */
  readonly given: Toucher
  /** Whether the toucher was in the object's world at the press. */
  readonly present: boolean
  readonly receivers: Script[]
  readonly clicks: Map<Script, HeldTouch>
  readonly at: number
}

const live = (s: Script) => s.running && !s.dead

const touchHandlers = (p: Prim) =>
  p.scripts.filter((s) => live(s) && s.hasStarted && TOUCH_EVENTS.some((e) => s.handles(e)))

/** The scripts a click on `prim` reaches now, by its pass setting and links. */
function touchRoute(prim: Prim): Script[] {
  const own = touchHandlers(prim)
  const top = prim.linkset!.prims[0]!
  if (prim === top) return own
  const pass = prim.params.passTouches
  return pass === PASS_ALWAYS || (pass !== PASS_NEVER && own.length === 0) ? [...own, ...touchHandlers(top)] : own
}

const CHAT_RANGE: Partial<Record<ChatType, number>> = { whisper: 10, say: 20, shout: 100 }

// In-world: a root moved past the edge crossed 30-70 ms of script time after the call. llSetRegionPos
// crossed inside the call in half of 192 hops, with no link to distance, direction, language or
// frame timing; the model has it cross after the call, as every other setter does.
const CROSSING_DELAY_MS = 50

// In-world: crossing, a script's llGetTime fell 75-134 ms behind the clock, most often 75; the grid
// varies with region load. Timer ticks, sensor sweeps and sleeps kept to script time, no event ran
// in the gap, and a crossing straight back paused again.
const CROSSING_PAUSE_MS = 75

// In-world: a root at -1.0 or 257.0 stayed in its region; at -1.01 or 257.01 it crossed or went off-world.
const pastEdge = (p: Vector) => p.x < -1 || p.x > 257 || p.y < -1 || p.y > 257

/**
 * When, from 0 to 1 on the way from `from` to `to`, a root next goes more than 1 m past a region
 * edge or comes back within it, if it does. A line is within it for one stretch at most.
 */
export function edgeChange(from: Vector, to: Vector): number | undefined {
  let enter = 0, exit = 1
  for (const axis of ['x', 'y'] as const) {
    const d = to[axis] - from[axis]
    if (d === 0) {
      if (from[axis] < -1 || from[axis] > 257) return undefined
      continue
    }
    const a = (-1 - from[axis]) / d, b = (257 - from[axis]) / d
    enter = Math.max(enter, Math.min(a, b))
    exit = Math.min(exit, Math.max(a, b))
  }
  if (enter > exit) return undefined
  if (pastEdge(from)) return enter
  return exit < 1 ? exit : undefined
}

/**
 * A linkset owns the shared world state for its prims and scripts: the
 * single virtual clock, the LSD store, the cross-script link_message
 * capture, and the registry of prims + scripts. Per-script state stays on
 * `Script` / `ScriptState`.
 *
 * Single-script default: when `new Script(ast, options)` is called without
 * a host prim, a 1-prim/1-script linkset is auto-allocated. Existing tests
 * see no behavioral change.
 */
export class Linkset {
  readonly clock: LinksetClock
  readonly prims: Prim[] = []
  /** Linkset-wide LSD store (was per-script before multi-script support). */
  readonly linksetData: Map<string, LinksetDataEntry> = new Map()
  /**
   * Cross-script capture of every `llMessageLinked` invocation in this
   * linkset. Append-only; long-running tests should call
   * `clearLinkedMessages()` between scenarios to keep memory bounded.
   */
  readonly linkedMessages: LinkedMessageEntry[] = []
  /** Virtual times of recent llHTTPRequest calls, for the per-object throttle. */
  readonly httpRequestTimes: number[] = []
  /** Virtual times of recent URL requests, granted or not, for the per-object throttle. */
  readonly urlRequestTimes: number[] = []
  /** Scripts the object held when the region last worked out its server cost. */
  countedScripts = 0

  /**
   * Count the scripts for OBJECT_SERVER_COST again. The region does so when
   * the object is rezzed or linked, when an avatar sits on it or stands up,
   * when a script is removed, when a child prim moves or turns in the object
   * and when a prim's size, shape, physics shape, physics or temporary status
   * changes. Adding a script counts those already there.
   */
  recountScripts(): void {
    this.countedScripts = this.allScripts().length
  }

  /** Drop every captured cross-script linked-message entry. */
  clearLinkedMessages(): void {
    this.linkedMessages.length = 0
  }
  /** Whether this object is on damage-enabled land. Defaults to the region damage flag. */
  damageEnabled = false
  owner: string
  /** Null while rezzed or detached; tests may attach fixtures with attachToAvatar. */
  attachment: Attachment | null = null
  private lastAttachmentPoint = 6
  private deleteAfterDetach = false
  /** True once the object is deleted for good, by llDie in a rezzed object, a derez, a take or an expiry; llDie in a worn one leaves it false. */
  dead = false
  /** Provenance and initial motion of a script-rezzed object. */
  rez: RezRecord | undefined
  /** Temporary objects expire after 60 seconds of virtual time. */
  expiresAt: number | undefined
  rezCounter = 0
  readonly world?: World
  private rezRegion: string | undefined
  /** Cancels the crossing a root placed past the region's edge has set off, until it happens. */
  private crossing: (() => void) | undefined
  /** When the scripts' pause for the last crossing ends. */
  private pausedUntil = -Infinity
  readonly startParameter: number
  readonly startString: string
  readonly animesh: boolean
  /**
   * The linksets that share this one's clock and hear its chat: its world's,
   * or, outside a world, this one and every linkset broken off it.
   */
  readonly peers: Linkset[]

  /** Whether this is a saved inventory copy rather than an object in a world or a rezzer's clock. */
  private saved = false

  /** `from` is the linkset this one breaks off; outside a world, they share a clock. */
  constructor(opts: LinksetOptions = {}, from?: Linkset) {
    const { owner, region, startParameter, startString, animesh, world, startUnixTime } = opts
    this.owner = owner ?? NULL_KEY
    this.rezRegion = region
    this.startParameter = startParameter ?? 0
    this.startString = startString ?? ''
    this.animesh = animesh ?? false
    if (world) {
      world.corner(region)
      this.world = world
      this.clock = world.clock
      this.peers = world.linksets
    } else if (from) {
      this.clock = from.clock
      this.peers = from.peers
    } else {
      this.clock = new LinksetClock(startUnixTime)
      this.peers = []
    }
    this.damageEnabled = from?.damageEnabled
      ?? (((world?.region(region).flags ?? 0) & REGION_FLAG_ALLOW_DAMAGE) !== 0)
    this.peers.push(this)
  }

  /** The avatar wearing this object, if it is worn by one in its world. */
  get wearer(): WorldAvatar | undefined {
    const worn = this.attachment
    return worn ? this.world?.avatars.find(avatar => avatar.key.toLowerCase() === worn.avatar.toLowerCase()) : undefined
  }

  /** The object's group. In-world, a worn object took its wearer's active group. */
  get group(): string {
    return this.wearer?.group ?? this.world?.sensorProperties.get(this)?.group ?? NULL_KEY
  }

  /** A worn object is in its wearer's region. */
  get region(): string | undefined {
    return this.wearer?.region ?? this.rezRegion
  }

  /** Add a prim to the linkset; assigns a 1-based linkNumber. */
  addPrim(prim: Prim): Prim {
    prim.linkset = this
    prim.createdAt = prim.rezzedAt = this.clock.now
    this.prims.push(prim)
    this.recomputeLinkNumbers()
    return prim
  }

  /** Point used when the next attachment request specifies point zero. */
  get savedAttachmentPoint(): number { return this.lastAttachmentPoint }

  /**
   * Wear a fixture without a script permission request, as a viewer does. An object worn again
   * from inventory gets a new key for every prim. A rezzed object stays rezzed when the URLs it
   * holds don't fit in the avatar's free URLs. Throws for an avatar that is logged off.
   */
  attachToAvatar(avatar: string, point: number, temporary = false): void {
    if (this.world?.avatarOnline(avatar) === false) throw new Error(`attachToAvatar: avatar ${avatar} is logged off`)
    if (this.dead || this.attachment || !this.prims.length) return
    if (this.peers.includes(this) && !urlsFitWearer(this, avatar)) return
    point &= 255
    point = point === 0 ? this.lastAttachmentPoint : point > 55 ? 1 : point
    const order = Math.max(0, ...this.peers.map(l => l.attachment?.order ?? 0)) + 1
    const fromInventory = !this.peers.includes(this)
    if (fromInventory) {
      this.rekeyFromInventory()
      forgetDetaching(this)
      this.peers.push(this)
      this.recountScripts()
      for (const prim of this.prims) restepRezzedShape(prim.params)
    }
    this.lastAttachmentPoint = point
    this.attachment = { avatar, point, temporary, order }
    this.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    for (const script of this.allScripts()) {
      // Scripts stopped at detach (even by a sibling's attach(NULL_KEY)) reset on wear; started ones resume intact.
      if (script.clockView.inInventory) script.resetIntoInventory()
      if (fromInventory) script.releaseUrls()
      // Viewer recovery may already have queued this inventory rez.
      if (fromInventory && !script.rezQueued) script.queueRez()
      for (const feature of scriptFeatures) feature.wear(script)
    }
    this.broadcastAttach(avatar, this.allScripts().filter(script => script.quietAttach))
    for (const script of this.allScripts()) {
      script.clockView.resumeFromInventory()
      for (const feature of scriptFeatures) feature.worn(script)
    }
    this.applyStoppedPastWearChanges()
  }

  private rekeyFromInventory(): void {
    const previous = this.prims.map(prim => prim.key)
    for (const prim of this.prims) prim.key = deterministicKey(`worn-again/${++wornAgain}`)
    viewer().attachmentRekeyed(this, previous)
  }

  /**
   * Once an object out of inventory has queued its rez: a script that stopped itself after the
   * changes it held for its siblings still made them.
   */
  applyStoppedPastWearChanges(): void {
    for (const script of this.allScripts()) if (!script.running) script.applyPastWearChanges()
  }

  /**
   * Detach into inventory, preserving script state and the remembered point. A wearer logging
   * off takes it with no attach event. `region` is the wearer's region, given when the wearer has
   * already left the world's avatars.
   */
  detachFromAvatar(loggingOff = false, region = this.region): void {
    if (!this.attachment) return
    viewer().attachmentRetained(this)
    for (const avatar of this.world?.avatars ?? []) avatar.viewer.session.detached(this)
    // Detaching resets camera control even if the locking script already reset.
    for (const prim of this.prims) prim.scriptedCameras.clear()
    this.deleteAfterDetach = this.attachment.temporary
    if (this.allScripts().length) noteDetaching(this, this.attachment.avatar)
    stopAnimationsFrom(this)
    const pulled = loggingOff ? undefined : pulledWearer(this)
    this.attachment = null
    if (pulled) wornTargetGone(this, pulled)
    this.leavePeers()
    this.removeOrphans(region)
    // A detached object leaves region queries and recurring timers; attach runs from the shared queue.
    for (const script of this.allScripts()) {
      script.clockView.pauseForInventory()
      script.detached()
      for (const feature of scriptFeatures) feature.detach(script)
      // Chat waiting on an interrupted handler replays on re-wear; asleep scripts drop waiting game_control.
      if (script.handling) script.detachedInHandler = true
      else if (script.wakeAt === undefined) this.clock.purgeTarget(script)
      if (script.wakeAt !== undefined) this.clock.purgeWhere((e) => e.target === script && e.event === 'game_control')
    }
    if (!loggingOff) this.broadcastAttach(NULL_KEY)
    // A quick attach(NULL_KEY) still holds the URLs; they go once the object is in inventory.
    for (const script of this.allScripts()) {
      const release = () => {
        if (this.hasQuickDetach(script)) this.clock.scheduleTask(script, this.clock.now + SIM_FRAME_MS, release, true)
        else if (!this.attachment) {
          script.releaseUrls()
          if (this.allScripts().every(s => !s.urls.length && !this.hasQuickDetach(s))) forgetDetaching(this)
        }
      }
      release()
    }
    this.finishTemporaryDetach()
  }

  private hasQuickDetach(script: Script): boolean {
    return script.running && script.wakeAt === undefined && !script.detachedInHandler && this.clock.hasPending(script, 'attach')
  }

  /** @internal Delete a temporary attachment once its detach handlers have finished. */
  finishTemporaryDetach(): void {
    if (!this.deleteAfterDetach || this.allScripts().some(s => this.hasQuickDetach(s))) return
    this.deleteAfterDetach = false
    this.remove()
  }

  private broadcastAttach(avatar: string, skip: readonly Script[] = []): void {
    for (const script of this.allScripts()) {
      if (!skip.includes(script) && script.running && !script.dead) this.clock.schedule(script, this.clock.now, 'attach', { avatar })
    }
  }

  /**
   * Snapshot an inventory object, or instantiate it in the rezzer's world. A snapshot of an
   * object that is sat on stands its sitter up first, as taking it or a copy of it does.
   */
  copy(opts: LinksetOptions = {}, from?: Linkset): Linkset {
    // Taking an object (or a copy into inventory) stands seated avatars first.
    const sitters = opts.world ? [] : this.world?.avatars.filter(avatar => avatar.sittingOn?.linkset === this) ?? []
    // Taken before the stand: the copy's scripts get the stand's event from `unseated`.
    const waiting = this.clock.pendingEvents()
    for (const avatar of sitters) this.world!.standAvatar(avatar)
    const unseated = sitters.length > 0
    const copy = new Linkset({ owner: this.owner, animesh: this.animesh, ...opts }, from)
    // Only a snapshot of a live object is a take; copying a saved one carries nothing more.
    copy.saved = !opts.world && !from
    const taken = copy.saved && !this.saved
    this.fill(copy, (script, prim) => {
      const copied = script.copyTo(prim, { unseated, waiting, taken })
      for (const feature of scriptFeatures) feature.copied(script, copied)
      return copied
    })
    // A copy that joins a world or a rezzer's clock is rezzed or worn; any other is a snapshot.
    if (opts.world || from) for (const prim of copy.prims) restepRezzedShape(prim.params)
    // In-world, an object taken and rezzed again read STATUS_DIE_ON_NO_REZZER as FALSE.
    if (copy.prims.length) copy.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    copy.recountScripts()
    return copy
  }

  /**
   * Hold the rezzes this object's scripts make, or those of items `filter` takes, until the
   * returned hold is released, as a lagging region can. A held rez call returns as usual and a
   * no-copy item leaves inventory, but the object, object_rez and the object's state_entry and
   * on_rez wait for `release()`. They then come as for a rez that wasn't held, except that the
   * rez call's forced delay is over, so the calling script takes object_rez as its other
   * scripts do: after the object's state_entry, ahead of its on_rez. With `scriptsOnly`, the
   * object turns up and object_rez comes at the rez call as usual, and only the object's scripts
   * wait: their state_entry and on_rez, and the events that reach them before `release()`.
   */
  holdRezzes(filter?: RezFilter, options?: RezHoldOptions): RezHold {
    return holdRezzes(this, filter, options)
  }

  /**
   * Copy a rezzed object where it stands, as a shift-drag in the viewer does, or `offset` from
   * it, as the viewer's Duplicate does, and return the copy. The copy's scripts start from the
   * top, and an avatar sitting on the original stays. They start together; with
   * `startScripts: false` they wait for `startAll`, so a test can start them in groups, as
   * Second Life does.
   */
  duplicate(offset: Vector = ZERO_VECTOR, { startScripts = true }: { startScripts?: boolean } = {}): Linkset {
    if (this.dead || this.attachment || !this.prims.length || !this.peers.includes(this)) throw new Error('duplicate: only a rezzed object can be copied')
    // A no-copy item makes the object that holds it no-copy to its owner.
    if (!this.ownerCanCopy()) {
      throw new Error('duplicate: the object is no-copy')
    }
    selectMotion(this, SELECTION_MS.copy)
    const selected = selectPhysical(this)
    const region = this.region
    const copy = new Linkset({ owner: this.owner, animesh: this.animesh, ...(this.world ? { world: this.world } : {}),
      ...(region === undefined ? {} : { region }) }, this.world ? undefined : this)
    // Stopped scripts duplicate as stopped (running state_entry once started).
    this.fill(copy, (script, prim) => Object.assign(script.copyTo(prim, { fresh: true }), { running: script.runsWhenDuplicated }))
    // Duplicated copies clear active move and look targets (falling/stopping immediately).
    copy.prims[0]!.targetMotion = { move: null, look: null }
    // In-world, a duplicate of a die-on-no-rezzer object read the status as FALSE.
    copy.prims[0]!.statusFlags &= ~STATUS_DIE_ON_NO_REZZER
    const root = copy.prims[0]!.params
    root.position = { x: root.position.x + offset.x, y: root.position.y + offset.y, z: root.position.z + offset.z }
    // Region script accounting excludes the duplicated copy's last script (e.g. 1 script -> 0 counted, 2 -> 1).
    copy.countedScripts = Math.max(0, copy.allScripts().length - 1)
    for (const script of copy.allScripts()) {
      if (startScripts) script.queueStart()
      else script.holdStart()
    }
    duplicatedPhysical(copy, selected)
    return copy
  }

  /**
   * Drop a worn object to the ground, as the viewer's Drop does: at `position`, or where its
   * wearer stands. It keeps its key, its scripts run on and get attach(NULL_KEY), the region
   * counts its scripts again, and RLV restrictions it set stay in force. Its scripts lose
   * controls and camera control, and keep their other permissions. Its inventory item is
   * gone. The viewer offers no Drop for a temporary attachment, which has no item.
   */
  dropFromAvatar(position?: Vector): void {
    const attached = this.attachment
    if (!attached || attached.temporary || this.dead) return
    const wearer = this.wearer
    if (wearer) {
      this.rezRegion = wearer.region
      wearer.viewer.inventory.forgetAttachment(this)
    }
    const at = position ?? wearer?.position
    if (at) this.prims[0]!.params.position = { ...at }
    const pulled = pulledWearer(this)
    this.attachment = null
    if (pulled) wornTargetGone(this, pulled)
    // Dropped scripts already reflect cleared controls and camera permissions inside attach(NULL_KEY).
    for (const script of this.allScripts()) script.droppedFromAvatar()
    this.recountScripts()
    this.broadcastAttach(NULL_KEY)
  }

  /**
   * Move this rezzed object into region `name` of its world, with its root at `position` in that
   * region's coordinates, as crossing a border does. The object moves at once and its scripts
   * pause for 75 ms: llGetTime, timers, repeating sensors and sleeps stand still and events wait. They carry their
   * state over, lose every URL with no event, and get changed(CHANGED_REGION) after the events
   * already queued. Avatars seated on it go too, and their attachments' scripts lose every URL and
   * get changed(CHANGED_REGION) after the object's.
   */
  moveToRegion(name: string, position: Vector): void {
    if (this.dead) throw new Error('moveToRegion: the object has been removed')
    if (this.attachment) throw new Error('moveToRegion: a worn object goes where its wearer goes')
    if (!this.world) throw new Error('moveToRegion: the object is not in a world')
    if (!this.peers.includes(this)) throw new Error('moveToRegion: the object is not rezzed')
    if (this.prims[0]!.keyframedMotion?.playing) throw new Error('moveToRegion: stop the keyframed motion first')
    this.world.region(name)
    if (name === this.region) throw new Error(`moveToRegion: the object is already in '${name}'`)
    if (!(position.x >= 0 && position.x < 256 && position.y >= 0 && position.y < 256)) {
      throw new Error('moveToRegion: position must be inside the region, from 0 up to 256 on x and y')
    }
    this.crossInto(name, position)
  }

  private crossInto(name: string, position: Vector): void {
    this.crossing?.()
    this.crossing = undefined
    for (const avatar of this.sitters()) this.world!.carryAvatar(avatar, name)
    this.removeOrphans()
    this.rezRegion = name
    const root = this.prims[0]!, from = root.params.position
    root.keyframedMotion?.moveBy({ x: position.x - from.x, y: position.y - from.y, z: position.z - from.z })
    root.params.position = { ...position }
    const now = this.clock.now
    const resumeAt = Math.max(now, this.pausedUntil) + CROSSING_PAUSE_MS
    this.pausedUntil = resumeAt
    for (const script of this.allScripts()) {
      script.releaseUrls()
      const view = script.clockView
      // A crossing ends an llMinEventDelay hold, and an event it held runs ahead of changed.
      if (script.running && !script.busy && view.delayedUntilMs > now && view.timerIntervalMs > 0 && view.timerNextFireMs <= now) {
        this.clock.schedule(script, now, 'timer', {})
        view.timerFired(now)
      }
      view.delayedUntilMs = Math.min(view.delayedUntilMs, now)
      if (script.running) this.clock.schedule(script, now, 'changed', { changes: CHANGED_REGION })
      script.pauseFor(CROSSING_PAUSE_MS)
      for (const feature of scriptFeatures) feature.cross(script, CROSSING_PAUSE_MS)
      view.busyUntilMs = Math.max(view.busyUntilMs, resumeAt)
    }
    // In-world: a sitter's attachments lost their URLs and got changed(CHANGED_REGION) after the seat's.
    const sitters = new Set(this.sitters().map(avatar => avatar.key.toLowerCase()))
    for (const worn of this.world?.linksets ?? []) {
      if (worn.dead || !worn.attachment || !sitters.has(worn.attachment.avatar.toLowerCase())) continue
      for (const script of worn.allScripts()) {
        script.releaseUrls()
        if (script.running) this.clock.schedule(script, resumeAt, 'changed', { changes: CHANGED_REGION })
      }
    }
  }

  /**
   * @internal The root was placed. More than 1 m past its region's edge, the object crosses 50 ms
   * after it first went past into the world's region there, or goes off-world and leaves the world
   * when it has none. Placed back within 1 m of the region before then, it stays.
   */
  rootPlaced(): void {
    const world = this.world
    if (!world || this.attachment || this.dead) return
    if (!pastEdge(this.prims[0]!.params.position)) {
      this.crossing?.()
      this.crossing = undefined
      return
    }
    this.crossing ??= this.clock.scheduleTask(this, this.clock.now + CROSSING_DELAY_MS, () => {
      this.crossing = undefined
      const local = this.prims[0]?.params.position
      // Keyframed motion moves the root without placing it.
      if (!local || this.attachment || !this.peers.includes(this) || !pastEdge(local)) return
      const corner = world.corner(this.region)
      const global = { x: corner.x + local.x, y: corner.y + local.y, z: local.z }
      const region = world.regionAt(global.x, global.y)
      if (region) this.crossInto(region.name, { x: global.x - region.corner.x, y: global.y - region.corner.y, z: global.z })
      else this.remove()
    })
  }

  private fill(copy: Linkset, copyScript: (script: Script, prim: Prim) => Script): void {
    copy.lastAttachmentPoint = this.lastAttachmentPoint
    for (const source of this.prims) {
      const prim = copy.addPrim(new Prim({ name: source.name }))
      for (const [name, value] of Object.entries(source)) {
        if (['key', 'linkset', 'linkNumber', 'createdAt', 'rezzedAt', 'scripts', 'inventory', 'keyframedMotion', 'scriptedCameras', 'params'].includes(name)) continue
        Object.assign(prim, { [name]: structuredClone(value) })
      }
      // The copy's own params keep the prim's watch on its moves.
      Object.assign(prim.params, structuredClone(source.params))
      prim.createdAt = source.createdAt + (this.clock.startUnixTime - copy.clock.startUnixTime) * 1000
      // A prim keeps its maker when another avatar gets the copy; an object in a prim's contents has no owner yet.
      if (this.owner !== NULL_KEY && copy.owner !== this.owner) prim.madeBy ??= source.creator
      // Copy KFM state only (never live clock subscriptions), retaining frames for scripted derez.
      prim.keyframedMotion = source.keyframedMotion?.copyTo(prim, copy.clock) ?? null
      for (const item of source.inventory) {
        if (item.script) {
          const script = copyScript(item.script, prim)
          Object.assign(prim.inventory.at(-1)!, { ...item, permMask: { ...item.permMask }, script })
        } else prim.placeInventory({ ...item, permMask: { ...item.permMask } })
      }
    }
    for (const [key, value] of this.linksetData) copy.linksetData.set(key, { ...value })
    copyPhysicalMotion(this, copy)
  }

  private ownerCanCopy() {
    return this.prims.every(prim => prim.permMask.owner & PERM_COPY && prim.inventory.every(item => item.permMask.owner & PERM_COPY))
  }

  /**
   * @internal The object that rezzed this die-on-no-rezzer object has gone. It is deleted, or
   * returned to its owner's inventory when it is no-copy.
   */
  orphaned() {
    if (this.rez?.copyable !== false && this.ownerCanCopy()) return this.remove()
    const saved = this.copy()
    this.remove(false)
    this.world?.recordReturned(saved)
  }

  /** Remove the object and cancel all its scripts, including sleeping handlers. */
  remove(deleted = true): void {
    if (this.dead) return
    forgetDetaching(this)
    for (const avatar of this.world?.avatars ?? []) {
      if (avatar.sittingOn?.linkset === this) this.world!.dropFromRemovedSeat(avatar)
    }
    if (this.prims[0]) this.world?.primMoving(this.prims[0])
    this.dead = true
    stopAnimationsFrom(this)
    for (const script of this.allScripts()) {
      script.markDead()
      this.clock.purgeTarget(script)
    }
    this.leavePeers()
    this.world?.sensorProperties.delete(this)
    if (deleted) this.world?.recordRemoved(this)
    this.removeOrphans()
  }

  private leavePeers(): void {
    for (const item of this.prims.flatMap((prim) => prim.inventory)) rememberNotecardAsset(this.peers, item)
    const index = this.peers.indexOf(this)
    if (index >= 0) this.peers.splice(index, 1)
  }

  /**
   * @internal A worn object's wearer is leaving its region: what it rezzed there that dies on no
   * rezzer goes, except `carrier`, the seat taking the wearer along.
   */
  leftRegion(carrier?: Linkset) {
    this.removeOrphans(this.region, carrier)
  }

  /**
   * Delete the objects this one rezzed with STATUS_DIE_ON_NO_REZZER set in the region it is leaving,
   * as it goes or crosses into another region. Those in other regions stay.
   */
  private removeOrphans(region = this.region, carrier?: Linkset) {
    const orphans = this.peers.filter(l => l !== carrier && l.rez?.rezzer.linkset === this && l.region === region && (l.prims[0]!.statusFlags & STATUS_DIE_ON_NO_REZZER))
    for (const orphan of orphans) orphan.orphaned()
  }

  /** Temporary status belongs to the whole object; repeated TRUE keeps its deadline. */
  setTemporary(temporary: boolean): void {
    for (const prim of this.prims) prim.params.tempOnRez = temporary
    if (temporary) this.expiresAt ??= this.clock.now + 60000
    else this.expiresAt = undefined
  }

  /** Avatars seated on this object, in seating order. They are the links after the prims. */
  sitters(): WorldAvatar[] {
    return (this.world?.avatars ?? [])
      .filter((a) => a.sittingOn !== null && this.prims.includes(a.sittingOn))
      .sort((a, b) => a.sittingOrder - b.sittingOrder)
  }

  /** The prim or seated avatar at link number `link`. */
  linkAt(link: number): Prim | WorldAvatar | undefined {
    return this.prims.find((p) => p.linkNumber === link) ?? this.sitterAt(link)
  }

  /** The seated avatar at link number `link`. */
  sitterAt(link: number): WorldAvatar | undefined {
    return link > this.prims.length ? this.sitters()[link - this.prims.length - 1] : undefined
  }

  /** Renumber the prims. Runs when prims are linked or unlinked and when an avatar sits or stands. */
  recomputeLinkNumbers(): void {
    if (this.prims.length === 1 && this.sitters().length === 0) {
      // A lone prim is link 0 until an avatar sits on it.
      this.prims[0]!.linkNumber = 0
      return
    }
    for (let i = 0; i < this.prims.length; i++) {
      this.prims[i]!.linkNumber = i + 1
    }
  }

  /**
   * llCreateLink: link `other`'s prims in from link 2, behind this linkset's
   * root, each staying where it is. The root's linkset data stays and keys
   * only `other` holds move over; `other`'s prims take the root's next-owner
   * mask, and `other` is left empty and leaves its world.
   * Every script in the result gets changed(CHANGED_LINK).
   */
  absorb(other: Linkset): void {
    if (other !== this) {
      // Linking a moving child stops KFM while keeping frames for playback after unlink.
      other.prims[0]?.keyframedMotion?.command(KFM_CMD_STOP)
      // Linking a child into a playing KFM root queues moving_start ahead of CHANGED_LINK.
      if (this.prims[0]?.keyframedMotion?.playing) {
        for (const script of other.allScripts()) queueMoving(this.clock, script, 'moving_start', this.clock.now)
      }
      for (const prim of other.prims) prim.permMask = { ...prim.permMask, next: this.prims[0]!.permMask.next }
      this.place([this.prims[0]!, ...other.prims, ...this.prims.slice(1)])
      mergeLinksetData(this.linksetData, other.linksetData)
      other.prims.length = 0
      other.linksetData.clear()
      other.peers.splice(other.peers.indexOf(other), 1)
    }
    this.raiseLinkChanged(this.prims)
  }

  /**
   * llBreakLink: take `prim` out into a linkset of its own. The root prim
   * keeps the linkset data; when `prim` is the root, the rest stay linked
   * under the next prim with no data. Every prim of both parts gets
   * changed(CHANGED_LINK), and avatars seated on the object stand. A lone
   * prim only loses its sitters. `caller` is the script that broke the link.
   */
  breakOff(prim: Prim, caller?: Script): void {
    this.standSitters(caller)
    if (this.prims.length < 2) return
    cutRootClicks(this.prims[0]!)
    const rest = this.prims.filter((p) => p !== prim)
    const all = [...this.prims]
    if (prim === this.prims[0]) {
      this.splitOff(rest)
      this.place([prim])
    } else {
      this.splitOff([prim])
      this.place(rest)
    }
    this.raiseLinkChanged(all)
  }

  /**
   * llBreakAllLinks: break every prim apart; each gets changed(CHANGED_LINK).
   * `caller` is the script that broke the links.
   */
  breakAll(caller?: Script): void {
    this.standSitters(caller)
    if (this.prims.length < 2) return
    cutRootClicks(this.prims[0]!)
    const all = [...this.prims]
    for (const p of all.slice(1)) this.splitOff([p])
    this.place([all[0]!])
    this.raiseLinkChanged(all)
  }

  /** Unlinking a prim stands everyone seated on the object. */
  private standSitters(caller?: Script): void {
    // Stand's changed(CHANGED_LINK) arrives one frame late in LSL and after a frame-spanning handler in SLua.
    const late = caller && (caller.language !== 'slua' || caller.handlerWentOn)
    for (const avatar of this.sitters()) {
      if (late) this.world!.unsitFrom(avatar)
      else this.world!.standAvatar(avatar)
    }
  }

  /** Move `prims` into a new linkset in this one's world and region, with no linkset data. */
  private splitOff(prims: Prim[]): void {
    new Linkset({
      owner: this.owner,
      startParameter: this.startParameter,
      startString: this.startString,
      ...(this.world && { world: this.world }),
      ...(this.region !== undefined && { region: this.region }),
    }, this).place(prims)
  }

  /**
   * Make `prims` this linkset's prims, the first as root, keeping each prim
   * at its region position and rotation.
   */
  private place(prims: Prim[]): void {
    const first = prims[0]!
    // A newly split root preserves physics/phantom and resets other status flags; it also keeps volumeDetect.
    const status = first.linkset?.prims[0] === first ? undefined
      : first.statusFlags & (STATUS_PHYSICS | STATUS_PHANTOM) | STATUS_ROTATE_X | STATUS_ROTATE_Y | STATUS_ROTATE_Z
    const volumeDetect = first.volumeDetect
    const placed = prims.map((p) => ({ p, pos: p.framePosition(), rot: p.frameRotation() }))
    // A sitter stays where it is in the region when its object gets another root.
    const seated = (this.world?.avatars ?? [])
      .filter((a) => a.sittingOn !== null && prims.includes(a.sittingOn))
      // From the local rotation last set, which the region may not show yet.
      .map((a) => ({ a, pos: a.position, rot: mulRotation(a.sitPlacement!.rotation, a.sittingOn!.linkset!.prims[0]!.regionRotation()) }))
    this.prims.splice(0, this.prims.length, ...prims)
    const root = placed[0]!
    const inverse = conjugate(root.rot)
    const toLocal = (pos: Vector, rot: Rotation) => ({
      position: rotateVector({ x: pos.x - root.pos.x, y: pos.y - root.pos.y, z: pos.z - root.pos.z }, inverse),
      rotation: mulRotation(rot, inverse),
    })
    for (const { p, pos, rot } of placed) {
      p.linkset = this
      Object.assign(p.params, p === root.p ? { position: pos, rotation: rot } : toLocal(pos, rot))
    }
    for (const { a, pos, rot } of seated) a.sitPlacement = toLocal(pos, rot)
    if (status !== undefined) {
      first.statusFlags = status
      first.volumeDetect = volumeDetect
    }
    this.recomputeLinkNumbers()
    this.recountScripts()
  }

  /** Queue changed(CHANGED_LINK) on every running script in `prims` a frame later (coalescing past two). */
  private raiseLinkChanged(prims: ReadonlyArray<Prim>): void {
    const pending = this.clock
      .pendingEvents()
      .filter((e) => e.event === 'changed' && e.payload['changes'] === CHANGED_LINK)
    for (const p of prims) {
      for (const s of p.scripts) {
        if (!s.running) continue
        const waiting = pending.filter((e) => e.target === s)
        if (waiting.length >= 2 || waiting.some((e) => cameUp(e) >= s.resumedAt)) continue
        this.clock.scheduleNextFrame(s, 'changed', { changes: CHANGED_LINK })
      }
    }
  }

  /** Flat list of every script in every prim, in prim/inventory order. */
  allScripts(): Script[] {
    return this.prims.flatMap((p) => p.scripts)
  }

  /** Locate the prim containing `script`, or undefined. */
  primOf(script: Script): Prim | undefined {
    return this.prims.find((p) => p.scripts.includes(script))
  }

  /** The first link that is not `from`: link 2 seen from the root, the root seen from any other link. */
  firstOtherLink(from: Link): Link | undefined {
    return from === this.prims[0] ? this.linkAt(2) : this.prims[0]
  }

  /**
   * The link `link` names, seen from `from`, in a call that takes one link.
   * LINK_THIS is `from` and every other negative number is the first other
   * link. Link 0 is the root seen from another link, and a lone prim nobody
   * sits on; seen from the root of a linkset, or of a lone prim someone sits
   * on, it names nothing.
   */
  oneLink(from: Link, link: number): Link | undefined {
    if (link === LINK_THIS) return from
    if (link < 0) return this.firstOtherLink(from)
    if (link > 0) return this.linkAt(link)
    const root = this.prims[0]
    return from !== root || root?.linkNumber === 0 ? root : undefined
  }

  /** The prim `link` names in a call that takes one link; undefined for an avatar link or no link. */
  onePrim(from: Link, link: number): Prim | undefined {
    const one = this.oneLink(from, link)
    return isPrim(one) ? one : undefined
  }

  /**
   * The links `link` names, seen from the prim `from`, in a call that takes
   * LINK_SET, LINK_ALL_OTHERS and LINK_ALL_CHILDREN as groups. The groups hold
   * prims only. Any other number names one link, as in `oneLink`: a number
   * below LINK_THIS is the first other link, and that or a positive number can
   * name a seated avatar.
   */
  linksFrom(from: Prim, link: number): { prims: Prim[]; sitter: WorldAvatar | undefined } {
    const group = link === LINK_THIS ? [from]
      : link === LINK_SET ? [...this.prims]
      : link === LINK_ALL_OTHERS ? this.prims.filter((p) => p !== from)
      : link === LINK_ALL_CHILDREN ? this.prims.slice(1)
      : undefined
    if (group) return { prims: group, sitter: undefined }
    const one = this.oneLink(from, link)
    return isPrim(one) ? { prims: [one], sitter: undefined } : { prims: [], sitter: one }
  }

  /**
   * Set the velocity llGetVel reads, as a push, a fall or the object coming to rest would.
   * A physical object at rest raises moving_start when it gets a velocity, and moving_end a
   * moment after its velocity becomes zero.
   */
  setVelocity(velocity: Vector): void {
    setVelocity(this, velocity)
  }

  /** Play the collision sounds of this object landing on `struck` at `speed` m/s. Collision events are fired separately. */
  collide(struck: Linkset, speed: number) {
    playCollisionSounds(this, struck, speed)
  }

  /** Play the sound of this object landing on the ground at `speed` m/s. Land collision events are fired separately. */
  collideWithLand(speed: number) {
    playLandSound(this, speed)
  }

  /**
   * Prims and seated avatars a link call reaches (group flags LINK_SET, LINK_ALL_OTHERS,
   * and LINK_ALL_CHILDREN include every sitter; avatar link numbers select that sitter).
   */
  linksWithSitters(from: Prim, link: number) {
    const { prims, sitter } = this.linksFrom(from, link)
    if (link === LINK_SET || link === LINK_ALL_OTHERS || link === LINK_ALL_CHILDREN) return [...prims, ...this.sitters()]
    return sitter ? [sitter] : prims
  }

  /** Resolve LINK_* / specific link number to the set of target prims. */
  resolveTargets(senderLink: number, target: number): Prim[] {
    const sender = this.prims.find((p) => p.linkNumber === senderLink)
    // A sender that is not a prim of this object leaves nothing out of LINK_ALL_OTHERS.
    if (!sender && target === LINK_ALL_OTHERS) return [...this.prims]
    const from = sender ?? this.prims[0]
    return from ? this.linksFrom(from, target).prims : []
  }

  /**
   * Schedule `linkset_data` events on every script in the linkset that
   * handles them now. The caller is expected to have already mutated the
   * shared LSD store before broadcasting.
   */
  broadcastLinksetData(action: number, name: string, value: string): void {
    const at = this.clock.now
    for (const s of this.allScripts()) {
      if (s.handles('linkset_data')) this.clock.schedule(s, at, 'linkset_data', { action, name, value })
    }
  }

  /**
   * Send a `link_message` according to LSL fan-out semantics.
   * `senderLink` is the calling prim's link number; the event payload's
   * `sender_num` is set to that value. Scripts that are not running, or that
   * have no `link_message` handler when it is sent, never get the message. The capture array on the linkset records every
   * invocation for cross-script test assertions.
   */
  deliverLinkMessage(
    senderLink: number,
    target: number,
    num: number,
    str: string,
    id: string,
  ): void {
    this.linkedMessages.push({ target, num, str, id, time: this.clock.now })
    const targets = this.resolveTargets(senderLink, target)
    const at = this.clock.now
    for (const p of targets) {
      for (const s of p.scripts) {
        if (s.running && s.hasStarted && s.handles('link_message')) this.clock.schedule(s, at, 'link_message', { sender_num: senderLink, num, str, id })
      }
    }
  }

  /**
   * Deliver chat to every script in the linkset whose listens match. Useful
   * for region/world-level chat simulation. `Script.deliverChat` remains
   * available for the single-script case (delivers only to that script).
   */
  deliverChat(opts: { channel: number; name: string; key: string; message: string }): void {
    this.settle(this.allScripts().filter((s) => s.matchChatListens(opts) && s.handles('listen')))
  }

  /**
   * Queue chat a script in prim `from` sent on the listens of every prim it
   * reaches, in this linkset and the rest of its world. Whisper, say and
   * shout reach prims within 10, 20 and 100 m in any region; llRegionSay
   * reaches the sender's region. llRegionSayTo reaches the prim keyed `to`,
   * or the target avatar's attachments on nonzero channels, in that region.
   * A prim never hears its own chat.
   */
  routeChat(from: Prim, type: ChatType, channel: number, message: string, to?: string): void {
    viewer().objectChat(this, from, type, channel, message, to)
    const origin = this.globalPosition(from)
    const range = CHAT_RANGE[type] ?? 0
    const reaches = (linkset: Linkset, p: Prim): boolean => {
      if (p === from) return false
      if (type === 'regionSay') return linkset.region === this.region
      if (type === 'regionSayTo') return linkset.region === this.region && to !== NULL_KEY &&
        (p.key === to || channel !== 0 && linkset.attachment !== null &&
          linkset.attachment.avatar.toLowerCase() === to?.toLowerCase())
      return distanceSquared(origin, linkset.globalPosition(p)) <= range * range
    }
    this.broadcast(reaches, { channel, name: from.name, key: from.key, message })
  }

  /** Queue a say by `avatar` on the listens of every prim within 20 m of it and of what it wears. */
  routeAvatarSay(avatar: WorldAvatar, channel: number, message: string): void {
    this.routeViewerReply(avatar, channel, message, 'say')
  }

  /**
   * Queue an avatar's dialog answer on the listens of every prim within
   * 20 m of `from`, the prim that showed the dialog, including `from`
   * itself. Returns the scripts that matched.
   */
  routeAvatarChat(from: Prim, chat: { channel: number; name: string; key: string; message: string }): Script[] {
    const origin = this.globalPosition(from)
    const range = CHAT_RANGE.say!
    return this.broadcast((linkset, p) => distanceSquared(origin, linkset.globalPosition(p)) <= range * range, chat)
  }

  /**
   * Queue avatar chat on the listens it reaches and return the matched
   * scripts; never drain inside a builtin. Channel 0 and positive channels
   * reach `volume` range; a negative channel reaches 20 m whatever the
   * volume. Both cross region borders.
   */
  routeViewerReply(avatar: WorldAvatar, channel: number, message: string, volume: 'whisper' | 'say' | 'shout' = 'shout'): Script[] {
    const corner = this.world!.corner(avatar.region)
    const origin = { x: corner.x + avatar.position.x, y: corner.y + avatar.position.y, z: avatar.position.z }
    const range = CHAT_RANGE[channel < 0 ? 'say' : volume]!
    // Attachment positions are fixture values, but a worn object always hears its wearer.
    return this.broadcast((linkset, prim) => linkset.attachment?.avatar.toLowerCase() === avatar.key.toLowerCase() ||
      distanceSquared(origin, linkset.globalPosition(prim)) <= range ** 2,
      { channel, name: avatar.name, key: avatar.key, message })
  }

  private broadcast(
    reaches: (linkset: Linkset, p: Prim) => boolean,
    chat: { channel: number; name: string; key: string; message: string },
  ): Script[] {
    const matched: Script[] = []
    for (const linkset of this.peers) {
      for (const p of linkset.prims) {
        if (!reaches(linkset, p)) continue
        for (const s of p.scripts) if (s.matchChatListens(chat)) matched.push(s)
      }
    }
    return matched
  }

  /**
   * Click link `link` as an avatar. Each script in that prim gets
   * `touch_start`, `touch` and `touch_end`, if it handles them. The click
   * also reaches the root's scripts when the prim set PASS_ALWAYS, or when
   * no running script in it that has started handles any touch event and it
   * did not set PASS_NEVER. The release goes where a click on that prim
   * would go at that moment, by its pass setting and links then: a script
   * it reaches that did not get the click gets `touch_end` alone, and a
   * clicked script it no longer reaches keeps getting `touch` as if stopped
   * through the release. llDetectedLinkNumber is `link` until the release,
   * whose `touch_end` reads the prim's link number then, and
   * llDetectedTouchFace is `face`. Breaking a link during the hold ends the
   * root's clicks at once; see cutRootClicks.
   *
   * A click with no `hold` raises all three events at once. A held click
   * raises `touch_start`, then `touch` every TOUCH_REPEAT_MS, starting half
   * a beat after the click, to each receiver that is running, and
   * `touch_end` at the release. A receiver that is stopped at the release
   * gets no `touch_end`: once it runs again it keeps getting `touch` for
   * that avatar until the avatar's next click, which raises no
   * `touch_start` there and whose release ends it. An event llMinEventDelay
   * holds back stays queued past the call; advance time to run it.
   */
  touch(link: number, opts: TouchOptions = {}): void {
    const { hold, ...click } = opts
    const by = (opts.avatar?.key ?? this.owner).toLowerCase()
    if (this.pressed.has(by)) throw new Error(`touch: ${by} is holding a click from press`)
    const pressed = this.pressClick(link, click, Math.min(TOUCH_REPEAT_MS / 2, hold ?? 0))
    if (hold) {
      armTouches(this.clock)
      this.advanceTime(hold)
    }
    this.settle(this.releaseClick(pressed))
  }

  /**
   * Press an avatar's click on link `link` and keep it held until `release`, so a test can
   * overlap several avatars' clicks in any order. It reaches the same scripts and raises the
   * same events as `touch`, whose `hold` it leaves out; advance time to run them.
   */
  press(link: number, opts: Omit<TouchOptions, 'hold'> = {}): void {
    const by = (opts.avatar?.key ?? this.owner).toLowerCase()
    if (this.pressed.has(by)) throw new Error(`press: ${by} is already holding a click`)
    this.pressed.set(by, this.pressClick(link, opts, TOUCH_REPEAT_MS / 2))
    armTouches(this.clock)
    this.drainQueue()
  }

  /** Release the click `avatar` (by default the owner) holds from `press`; advance time to run its events. */
  release(avatar: { readonly key: string } = { key: this.owner }): void {
    const by = avatar.key.toLowerCase()
    const pressed = this.pressed.get(by)
    if (!pressed) throw new Error(`release: ${by} is not holding a click`)
    this.pressed.delete(by)
    this.releaseClick(pressed)
    this.drainQueue()
  }

  private readonly pressed = new Map<string, PressedClick>()

  private pressClick(link: number, opts: Omit<TouchOptions, 'hold'>, firstTouchMs: number): PressedClick {
    const prim =
      this.prims.length === 1 && (link === 0 || link === LINK_ROOT)
        ? this.prims[0]
        : this.prims.find((p) => p.linkNumber === link)
    if (!prim) throw new Error(`touch: no prim with link number ${link}`)
    const root = this.prims[0]!
    for (const s of new Set([...prim.scripts, ...root.scripts])) if (s.running && !s.waitsToStart && !s.rezHeld) s.start()
    const avatar = opts.avatar ?? { key: this.owner, name: '' }
    const by = avatar.key.toLowerCase()
    const given = Object.fromEntries(TOUCHER_VALUES.filter((k) => avatar[k] !== undefined).map((k) => [k, avatar[k]])) as Toucher
    const toucher = this.toucher(by)
    const detected: DetectedEntry[] = [
      {
        ...avatar,
        ...toucher,
        ...given,
        linkNumber: prim.linkNumber,
        touchFace: opts.face ?? 0,
        ...(opts.st && { touchST: opts.st }),
        ...(opts.uv && { touchUV: opts.uv }),
        ...(opts.pos && { touchPos: opts.pos }),
        ...(opts.normal && { touchNormal: opts.normal }),
        ...(opts.binormal && { touchBinormal: opts.binormal }),
      },
    ]
    const receivers = touchRoute(prim)
    const clicks = new Map<Script, HeldTouch>()
    const firstAt = this.clock.now + firstTouchMs
    for (const s of receivers.filter(live)) clicks.set(s, pressFor(s, by, detected, firstAt))
    return { prim, by, detected, given, present: toucher !== undefined, receivers, clicks, at: this.clock.now }
  }

  /** Release a pressed click and return the scripts it reached. */
  private releaseClick({ prim, by, detected, given, present, receivers, clicks, at }: PressedClick): Script[] {
    const held = this.clock.now > at
    const toucher = this.toucher(by)
    // In-world, a toucher who logged off holding the click raised no touch_end, and touch went on until that avatar's next click.
    if (present && !toucher) {
      for (const [s, click] of clicks) releaseFor(s, by, click, false, (d) => d)
      return receivers
    }
    // Releases follow the current pass routing and link number; newly reached scripts get only touch_end.
    // touch_end reads the toucher as it is at the release; the values the test gave stay.
    const atRelease = { ...toucher, ...given }
    const moved = TOUCHER_VALUES.some((k) => !sameValue(atRelease[k], detected[0]![k]))
    const now = (d: ReadonlyArray<DetectedEntry>) =>
      held || moved || d.some((e) => e.linkNumber !== prim.linkNumber)
        ? d.map((e) => ({ ...e, ...atRelease, linkNumber: prim.linkNumber }))
        : d
    const released = touchRoute(prim)
    const late = released.filter((s) => !clicks.has(s) || clicks.get(s)!.cut)
    for (const s of late) endLateClick(s, by, now(detected))
    for (const [s, click] of clicks) releaseFor(s, by, click, live(s) && released.includes(s), now)
    armTouches(this.clock)
    return [...receivers, ...late]
  }

  /**
   * What a touch detects of avatar `key` in this object's world now: position relative to this
   * object's region, rotation, velocity, type and whether its active group is this object's group.
   */
  private toucher(key: string): Toucher | undefined {
    const avatar = this.world?.avatars.find((a) => a.key.toLowerCase() === key)
    if (!avatar) return undefined
    const from = this.world!.corner(avatar.region)
    const to = this.world!.corner(this.region)
    const pos = { x: from.x + avatar.position.x - to.x, y: from.y + avatar.position.y - to.y, z: avatar.position.z }
    // In-world, an avatar seated on an object read AGENT | PASSIVE, and one on the ground or anywhere else AGENT | ACTIVE.
    const type = avatar.sittingOn ? 5 : 3
    return { pos, rot: { ...avatar.rotation }, vel: { ...avatar.velocity }, type, group: Number(sameKey(avatar.group, this.group)) }
  }

  private globalPosition(prim: Prim): Vector {
    const p = prim.regionPosition()
    if (!this.world) return p
    const corner = this.world.corner(this.region)
    return { x: corner.x + p.x, y: corner.y + p.y, z: p.z }
  }

  /**
   * Advance the shared clock by `ms` and drain every event that becomes
   * due across the linkset, or its whole world, dispatching each to its
   * target script. The clock steps to each
   * event's due time before its handler runs, so handlers see the time the
   * event fired rather than the end of the window. The clock ends exactly
   * `ms` later; a handler sleeping past that stays asleep until a later advance.
   */
  advanceTime(ms: number): void {
    advanceTime(this.clock, this.peers, ms)
  }

  /**
   * Start `scripts` (by default every script in the object) together, as one frame of a rezzed
   * object does, and finish their state_entry handlers. Each one gets the link messages the
   * others send from state_entry, after its own state_entry. Scripts already started are left
   * alone; a stopped one runs state_entry when it is set running. A script started later, by a
   * later call or by `start()`, misses messages sent before it starts.
   */
  startAll(scripts: Iterable<Script> = this.allScripts()): void {
    const batch = [...scripts]
    if (batch.some(s => s.linkset !== this)) throw new Error('startAll: a script is not in this object')
    const starting = batch.filter(s => !s.hasStarted)
    for (const s of starting) s.queueStart()
    this.settle(starting)
  }

  /**
   * Finish the handlers already active or queued on `scripts`, including
   * their reset/state-change chains, moving the clock on to each wake and to
   * the frame each queued event runs in. Future recurring events do not extend
   * this call indefinitely, and it stops at an event llMinEventDelay holds
   * back; tests run those with advanceTime.
   */
  settle(scripts: ReadonlyArray<Script>): void {
    const pending = this.clock.pendingEvents()
    // An event a handler raised waits for a later frame: the call doesn't wait for it.
    // A script a rez hold keeps from starting runs nothing until the release.
    const goals = scripts.filter(script => !script.rezHeld).map(script => ({
      script,
      completed: script.clockView.completedHandlers + Number(script.wakeAt !== undefined) +
        pending.filter(e => e.target === script && e.at <= this.clock.now && script.handles(e.event)).length,
    }))
    this.drainQueue()
    for (;;) {
      let at = Infinity
      const queued = this.clock.nextQueued()
      for (const { script, completed } of goals) {
        // Inventory suspends sleeping detach handlers until the object is worn
        // again. They cannot complete as goals of this settling call.
        // A script whose handler is still on the call stack wakes once that handler returns.
        if (script.running && !script.handling && script.linkset.peers.includes(script.linkset) &&
            script.clockView.completedHandlers < completed) {
          // An idle script runs its next queued event a frame after its last handler ended. One
          // llMinEventDelay holds back waits for a test to advance time.
          const next = queued.get(script)
          const due = script.wakeAt ?? (next?.delayed ? undefined : next?.due)
          if (due !== undefined) at = Math.min(at, due)
        }
      }
      if (at === Infinity) return
      this.drainQueue(at)
    }
  }

  /** Run every event, wake and simulator task due by `until` across this linkset's peers, in time order. */
  drainQueue(until = this.clock.now): void {
    drainQueue(this.clock, this.peers, until)
  }
}

const sameValue = (a: object | number | undefined, b: object | number | undefined) =>
  a === b || typeof a === 'object' && typeof b === 'object' && Object.entries(a).every(([k, v]) => (b as Record<string, unknown>)[k] === v)

function distanceSquared(a: Vector, b: Vector): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2
}
