import type { LslValue } from './values/types.js'
import type { BuiltinSpec } from './generated/functions.js'
import type { ScriptClockView } from './clock.js'
import type { Mulberry32 } from './random.js'
import type { Prim } from './prim.js'
import type { Linkset } from './linkset.js'
import type { Script } from './script.js'
import type { CoverageCollector } from './coverage.js'
import type { Memory } from './memory.js'

/** Script-identity values exposed via llGetOwner / llGetKey / etc. */
export interface ScriptIdentity {
  readonly owner: string
  readonly objectKey: string
  /** Mutated by llSetObjectName. */
  objectName: string
  readonly scriptName: string
}

export type ChatType = 'say' | 'shout' | 'whisper' | 'regionSay' | 'regionSayTo' | 'ownerSay' | 'im'

export interface ChatEntry {
  readonly channel: number
  readonly text: string
  readonly type: ChatType
  /**
   * For `regionSayTo` / `instantMessage`: the target avatar/object key. On a DEBUG_CHANNEL error,
   * the avatar sent a copy of what the owner sees.
   */
  readonly to?: string
  /**
   * The key of the link that said it, when that is not the script's own prim:
   * another prim of the object, or an avatar seated on it. Left out for the
   * script's own prim.
   */
  readonly from?: string
  /** Virtual time it was said, in milliseconds: the clock `script.now` reads. */
  readonly time: number
}

export interface CallEntry {
  readonly name: string
  readonly args: ReadonlyArray<LslValue>
  readonly returned: LslValue | undefined
}

/**
 * Mutable state owned by a single Script instance. Built-ins and the
 * interpreter both read and write this; the public Script handle exposes
 * curated views.
 *
 * `linksetData` and `appearance` are aliased to the host linkset / prim's
 * storage so existing builtins that read `ctx.state.linksetData` /
 * `ctx.state.appearance` keep working unchanged across multi-script setups.
 */
export interface ScriptState {
  currentState: string
  readonly chat: ChatEntry[]
  readonly calls: CallEntry[]
  readonly clock: ScriptClockView
  readonly httpRequests: import('./builtins/http.js').HttpRequestEntry[]
  httpKeyCounter: number
  /** URLs held from llRequestURL / llRequestSecureURL, oldest first. Cleared on reset. */
  readonly urls: string[]
  urlPolicy: 'grant' | 'deny'
  urlCounter: number
  /** Incoming requests to this script's URLs, oldest first. */
  readonly incomingHttp: import('./builtins/http.js').IncomingHttpRequest[]
  httpInCounter: number
  readonly emails: import('./builtins/email.js').SentEmail[]
  readonly targetedEmails: import('./builtins/email.js').SentTargetedEmail[]
  readonly listens: import('./builtins/listen.js').ListenEntry[]
  listenHandleCounter: number
  readonly random: Mulberry32
  identity: ScriptIdentity
  readonly linkedMessages: import('./builtins/linked.js').LinkedMessageEntry[]
  readonly dataserverRequests: import('./builtins/dataserver.js').DataserverRequestEntry[]
  dataserverKeyCounter: number
  /** Active detected context stack for llDetected* (top-of-stack is active). */
  readonly detectedStack: import('./builtins/detected.js').DetectedContext[]
  /** Aliased to `linkset.linksetData` (survives llResetScript, ordered by write). `password === ''` is unprotected. */
  readonly linksetData: Map<string, import('./builtins/linksetdata.js').LinksetDataEntry>
  /** Aliased to `prim.appearance`. */
  appearance: {
    text: { text: string; color: { x: number; y: number; z: number }; alpha: number } | null
    description: string
  }
  /** Permissions granted through llRequestPermissions, and the requests made. */
  readonly permissions: {
    granted: number
    agent: string
    readonly requests: import('./builtins/permissions.js').PermissionRequestEntry[]
    /** Whether a request is waiting for a dialog to be answered. An answer does nothing otherwise. */
    waiting: boolean
    /** Why the script last stopped waiting, for the outdated-dialog message. */
    endedBy: string
    /** The script's own setting; null follows the world's. */
    autoGrant: import('./builtins/permissions.js').AutoGrantPermissions | null
    /** The script's own outdated-dialog setting; null follows the world's. */
    outdated: import('./builtins/permissions.js').OutdatedDialogs | null
  }
  /** The experience the script was compiled with, or null. */
  readonly experience: import('./experience.js').Experience | null
  /** llRequestExperiencePermissions calls waiting for the test to answer, oldest first. */
  readonly experienceRequests: import('./builtins/experience.js').ExperienceRequestEntry[]
  /** Controls taken with llTakeControls, and the control levels last sent by the test. */
  readonly controls: {
    taken: import('./builtins/controls.js').TakenControls | null
    level: number
  }
  /** The permission agent's camera, set by the test and read by llGetCamera*. */
  camera: import('./builtins/camera.js').Camera
  /** The mode values of the last game_control event this script handled. */
  gameControlSnapshot: import('./builtins/game-control.js').GameControlSnapshot | null
  /** Avatar animations in this region, shared across scripts and preserved on reset. */
  readonly animations: Map<string, import('./builtins/animation.js').AvatarAnimations>
  /** Inventory offers and completed deliveries, oldest first. */
  readonly inventoryOffers: import('./builtins/give.js').InventoryOffer[]
  /** Script teleport attempts, including permission failures. */
  readonly teleportRequests: import('./builtins/sit.js').TeleportRequest[]
  /** Viewer requests, including denied floaters, oldest first. */
  readonly viewerRequests: import('./builtins/viewer.js').ViewerRequest[]
  /** Region-presence overrides shared with scripts in the region. */
  readonly agentPresence: Map<string, boolean>
  /** Dialogs and text boxes shown with llDialog / llTextBox, oldest first. */
  readonly dialogs: import('./builtins/dialog.js').DialogEntry[]
  /**
   * Lifecycle flags — `dead` is set when llDie deletes the object or the script
   * is removed from inventory; `dying` when the script itself called llDie in a
   * rezzed object (llDie in a worn one sets neither); `removed`
   * when it removed itself; `reset` when it was reset while one of its handlers was running, which
   * then stops at its next call.
   */
  lifecycle: {
    dead: boolean
    dying: boolean
    removed: boolean
    reset: boolean
  }
  /** Source filename used for coverage attribution. "<inline>" for inline-source loads. */
  readonly filename: string
  /** Original LSL source — kept for LCOV / Istanbul line maps. Empty when caller didn't supply it. */
  readonly source: string
  /** Coverage collector when enabled, otherwise null. Hooks short-circuit on null. */
  coverage: CoverageCollector | null
  /** Estimated memory use and the llSetMemoryLimit limit. */
  readonly memory: Memory
}

export type BuiltinImpl = (ctx: CallContext, args: ReadonlyArray<LslValue>) => LslValue | undefined

export interface Suspension {
  readonly until: number
  /** Busy computing rather than asleep: events that come up meanwhile are not held back as in a sleep. */
  readonly busy?: boolean
}

export type Run<T> = Generator<Suspension, T, unknown>

export interface CallContext {
  readonly state: ScriptState
  readonly spec: BuiltinSpec | undefined
  readonly script: Script
  readonly prim: Prim
  readonly linkset: Linkset
  /** Suspend the calling script once the builtin returns, until the first simulator frame on or after `ms` virtual milliseconds have passed. */
  sleep(ms: number): void
  /** Keep the calling script busy in its handler for `ms` virtual milliseconds once the builtin returns, as a loop that never sleeps does. */
  busy(ms: number): void
  /**
   * In a mock: run the builtin or stub the mock replaced and return its result, with these
   * arguments, or the current call's when none are given. Its delays, busy time and errors
   * count as the script's own call.
   */
  callOriginal(...args: LslValue[]): LslValue | undefined
}
