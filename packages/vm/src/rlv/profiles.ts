import { RlvEnvironment, type RlvEnvironmentConfig } from './environment.js'
import { RlvDebugSettings, type RlvDebugSettingsConfig } from './debug.js'
import { RlvInventory, type RlvInventoryConfig } from './inventory.js'
import { RlvViewerControls } from './controls.js'
import { RlvSession } from './session.js'
import { RlvRestrictions } from './restrictions.js'
import type { RlvCommandOutcome, RlvParsedCommand } from './parser.js'
import type { RlvDetachOutcome } from './detach.js'
import type { RlvForceRemoveItemResult, RlvForceRemoveOutcome, RlvForceWearItemResult, RlvForceWearOutcome } from './forcewear.js'
import type { RlvTeleportAction } from './teleport.js'

/** Immutable per-avatar Kokua blacklist and separate RLVa environment setting. */
export class RlvBlacklist {
  readonly entries: readonly string[]
  private readonly noSetEnv: boolean

  constructor(private readonly profile: ViewerProfile, config?: ViewerConfig) {
    this.entries = Object.freeze([...(config?.blacklist ?? [])])
    this.noSetEnv = config?.rlvaNoSetEnv ?? false
  }

  reply(behaviour: string, option: string, version: number): string | undefined {
    if (this.profile !== 'rlv') return undefined
    if (behaviour === 'versionnumbl') return [String(version), ...this.entries].join(',')
    if (behaviour === 'getblacklist') return this.entries.filter(entry => entry.includes(option)).join(',')
    return undefined
  }

  rejection(parsed: RlvParsedCommand): 'ignored-blacklist' | 'failed-disabled' | undefined {
    if (this.profile === 'rlva') {
      return this.noSetEnv && parsed.behaviour === 'setenv' && (parsed.kind === 'add' || parsed.kind === 'remove')
        ? 'failed-disabled' : undefined
    }
    if (this.profile !== 'rlv') return undefined
    if (parsed.kind === 'add' && parsed.behaviour !== 'notify' && this.entries.includes(parsed.behaviour)) return 'ignored-blacklist'
    if (parsed.kind === 'force' && this.entries.includes(parsed.behaviour + '%f')) return 'ignored-blacklist'
    return undefined
  }
}

/** Implementation families identified by viewer version, not a promise of full RLV conformance. */
export type RlvProfile = 'rlv' | 'rlva'
export type ViewerProfile = 'disabled' | RlvProfile

export interface ViewerConfig {
  readonly profile: ViewerProfile
  readonly environment?: RlvEnvironmentConfig
  readonly debugSettings?: RlvDebugSettingsConfig
  readonly inventory?: RlvInventoryConfig
  /** Kokua wire names; force entries end in %f. Ignored by RLVa. */
  readonly blacklist?: readonly string[]
  /** RLVa dictionary setting disabling setenv add/remove, independently of Kokua. */
  readonly rlvaNoSetEnv?: boolean
  readonly ready?: boolean
  readonly doNotQueueVersionRequests?: boolean
  /** Kokua maintenance additions in virtual milliseconds; defaults 5000 and 8000. */
  readonly initialGarbageCollectionAdditionalWait?: number
  readonly garbageCollectionAdditionalInterval?: number
  /** Kokua time-based scheduling defaults true; false selects its legacy frame counter. */
  readonly useNewGarbageCollectionTiming?: boolean
  /** Virtual viewer frame rate, default 60; finite and positive. Ignored by RLVa. */
  readonly garbageCollectionFramesPerSecond?: number
  /** Kokua defaults true. False gates time-based scheduling on visibility or timeout. */
  readonly garbageCollectionIgnoreFirstFullyVisible?: boolean
  /** Milliseconds from session binding until the avatar first de-clouds; absent means still clouded. */
  readonly firstFullyVisibleAt?: number
  /** Kokua visibility timeout and post-visibility delay in milliseconds; defaults 45000 and 15000. */
  readonly garbageCollectionFirstFullyVisibleTimeout?: number
  readonly garbageCollectionFirstFullyVisibleDelay?: number
}

export interface RlvReference {
  readonly implementation: string
  readonly implementationVersion: string
  readonly apiVersion: string
  readonly apiVersionNumber: number
  readonly compatibilityVersion: string | null
}

export const RLV_PROFILES: Readonly<Record<RlvProfile, RlvReference>> = Object.freeze({
  rlv: Object.freeze({
    implementation: 'Kokua RLV', implementationVersion: '2.09.35.00',
    apiVersion: '2.09.35.00', apiVersionNumber: 2093500, compatibilityVersion: null,
  }),
  rlva: Object.freeze({
    implementation: 'Firestorm RLVa', implementationVersion: '2.4.2',
    apiVersion: '3.4.3', apiVersionNumber: 3040300, compatibilityVersion: '2.9.28',
  }),
})

export interface RlvDiagnostic {
  readonly command: string
  readonly reason: 'unsupported' | 'malformed'
  readonly detail: string
}

export interface RlvReply {
  readonly channel: number
  readonly text: string
}

export type RlvCommandRecord = {
  readonly outcome?: 'failed-throttled' | 'failed-camera-lock' | 'failed-lock' | RlvCommandOutcome | RlvDetachOutcome | 'failed-option' | 'ignored-blacklist' | 'failed-disabled' | 'failed-unheld-behaviour' | 'failed-effect-limit' | RlvForceWearOutcome | RlvForceRemoveOutcome
  readonly removeResults?: readonly RlvForceRemoveItemResult[]
  readonly wearResults?: readonly RlvForceWearItemResult[]
  readonly command: string
  readonly sourcePrim: string
  readonly parsed?: RlvParsedCommand
} & ({ readonly status: 'replied'; readonly reply: RlvReply; readonly outcome?: 'failed-option' | RlvCommandOutcome } | { readonly status: 'enforced' | 'applied' | 'unsupported' | 'malformed' | 'queued' | 'ignored' } | {
  readonly status: 'action'
  readonly action: 'sit' | 'unsit' | 'sitground'
  readonly actionOutcome: 'applied' | 'unchanged' | 'refused' | 'pending'
  readonly target: string
  /** Seat identity after the attempt, using the profile's getsitid policy. */
  readonly seat: string
  readonly reason?: 'restriction' | 'target-unavailable' | 'world-constraint'
} | { readonly status: 'action'; readonly action: 'fly' | 'adjustheight'; readonly actionOutcome: 'applied' | 'unchanged' | 'refused'; readonly reason?: 'restriction' | 'target-unavailable' | 'world-constraint' } | RlvTeleportAction)

/** A message the region had the viewer show, by its notification name. */
export interface ViewerAlert {
  readonly name: string
  readonly message: string
  /** World clock time in ms. */
  readonly at: number
}

/** Per-avatar emulator state shared by commands from all owned prims. */
export interface ViewerState extends RlvViewerControls {
  readonly profile: ViewerProfile
  readonly reference: RlvReference | null
  readonly diagnostics: RlvDiagnostic[]
  readonly commandLog: RlvCommandRecord[]
  /** Messages the region had the viewer show, with or without RLV. */
  readonly alerts: ViewerAlert[]
  readonly blacklist: RlvBlacklist
  readonly environment: RlvEnvironment
  readonly debugSettings: RlvDebugSettings
  readonly inventory: RlvInventory
  readonly restrictions: RlvRestrictions
  readonly session: RlvSession
}

export function createViewerState(config?: ViewerConfig): ViewerState {
  const profile = config?.profile ?? 'disabled'
  const session = new RlvSession(profile, config)
  return Object.assign(new RlvViewerControls(), { debugSettings: new RlvDebugSettings(profile, config), environment: new RlvEnvironment(profile, config?.environment), blacklist: new RlvBlacklist(profile, config), session, profile, reference: profile === 'disabled' ? null : RLV_PROFILES[profile], diagnostics: [], commandLog: [], alerts: [], restrictions: new RlvRestrictions(profile, session), inventory: new RlvInventory(config?.inventory) })
}
