import { dropTargetMotion, resetTargetMotion, slackenTargetMotion } from './builtins/motion.js'
import { gameControlAvatars, receiveGameControl, sameGameControl, type GameControlInput, type GameControlSnapshot } from './builtins/game-control.js'
import { CHANGED_LINK, CHANGED_OWNER, PERMISSION_GAME_CONTROL, PROFILE_SCRIPT_MEMORY } from './generated/constants.js'
import { withCollisionFilter } from './builtins/collision.js'
import { holdOwedSensor, runMissedSensor } from './builtins/sensor.js'
import {
  enterDamageEvent,
  leaveDamageEvent,
  leaveDamageOnStateChange,
  registerCombatAvatar,
  type CombatAvatar,
} from './builtins/damage.js'
import type {
  Script as Ast,
  EventHandler,
  FunctionDeclaration,
  GlobalVariable,
  Node,
  TypeName,
} from '@rezless/parser'
import type { BuiltinImpl, ChatEntry, CallEntry, ScriptState, ScriptIdentity, Suspension } from './runtime.js'
import type { HttpRequestEntry, IncomingHttpInit, IncomingHttpRequest } from './builtins/http.js'
import { sendIncomingHttp } from './builtins/http.js'
import type { IncomingEmail, IncomingEmailInit, SentEmail, SentTargetedEmail } from './builtins/email.js'
import { deliverEmail, emailQueue } from './builtins/email.js'
import type { Character, NavigationResults } from './builtins/pathfinding.js'
import { characterFor, pathUpdate, setNavigationResults } from './builtins/pathfinding.js'
import { truncateUtf8 } from './values/utf8.js'
import type { ListenEntry } from './builtins/listen.js'
import type { LinkedMessageEntry } from './builtins/linked.js'
import type { DataserverRequestEntry } from './builtins/dataserver.js'
import type { LinksetDataEntry } from './builtins/linksetdata.js'
import { touchThroughInventory, type DetectedEntry } from './builtins/detected.js'
import type { AutoGrantPermissions, OutdatedDialogs, PermissionRequestEntry } from './builtins/permissions.js'
import type { DialogEntry } from './builtins/dialog.js'
import type { TakenControls } from './builtins/controls.js'
import { agentPresence, type ViewerRequest } from './builtins/viewer.js'
import type { InventoryOffer } from './builtins/give.js'
import type { Camera } from './builtins/camera.js'
import { defaultCamera } from './builtins/camera.js'
import { viewer } from './viewer.js'
import type { AnimationState } from './builtins/animation.js'
import { animationAvatars, playingAnimations, setAnimationState } from './builtins/animation.js'
import { HaltSignal, ResetScriptSignal } from './builtins/object.js'
import { Mulberry32, seedFrom } from './random.js'
import { inventoryItemName } from './inventory.js'
import { faceTextureIsItem } from './builtins/slua-result-kinds.js'
import { markWrittenConstants, ownValue, typedList } from './values/list-types.js'
import { NULL_KEY } from './values/types.js'
import { execHandler, StateChangeSignal, writtenConstants } from './interpreter.js'
import { buildCoveragePlan, CoverageCollector, coverageAsFits, mapCoverage } from './coverage.js'
import type { CoverageAs, CoverageReport } from './coverage.js'
import type { EvalResult, LslType, LslValue } from './values/types.js'
import { defaultEvalFor, rot, toFloat32Value, vec } from './values/types.js'
import { Env } from './env.js'
import { DELAYED_EVENTS, HELD_CONTROL, MAX_PENDING_EVENTS, SIM_FRAME_MS, ScriptClockView, cameUp, marksOf, toMicroseconds, type DamageDelivery, type EventMarks } from './clock.js'
import type { Carried, QueuedEvent } from './clock.js'
import { Linkset } from './linkset.js'
import { losesNewClickTouch, handlerMoved, heldAsBegan, runsForEndedClick, stickDroppedClicks, touchDelivered, touchHandlerEnded, touchStartCarried, touchStartSpun, type HeldTouch } from './touch.js'
import { resumeOrder, scriptFeatures } from './script-features.js'
import { Prim } from './prim.js'
import { EVENT_SPECS } from './generated/events.js'
import type { EventSpec } from './generated/events.js'
import { CONSTANT_TABLE } from './generated/constants_table.js'
import {
  DEBUG_CHANNEL,
  HTTP_BODY_TRUNCATED,
  PERMISSION_CONTROL_CAMERA,
  PERMISSION_TAKE_CONTROLS,
  XP_ERROR_NOT_PERMITTED,
} from './generated/constants.js'
import { own } from './own.js'
import { deterministicKey, scriptInstanceId } from './keys.js'
import { codeBytes } from './code-size.js'
import { Memory, RuntimeError, fieldPadding, startingList } from './memory.js'
import { ScriptError } from './script-error.js'
import { invalidPrograms } from './typecheck.js'
import type { Experience } from './experience.js'
import type { ExperienceRequestEntry } from './builtins/experience.js'
import { grantExperience } from './builtins/experience.js'
import { SluaEngine, WRAPPED } from './slua/engine.js'
import type { SluaRuleListCall } from './slua/engine.js'
import { SluaCoverage, sluaCoverageAs } from './slua/coverage.js'
import { invokeBuiltin } from './dispatch.js'
import type { Journal } from './dispatch.js'
import { pause } from './dispatch.js'
import { BUILTIN_SPECS } from './generated/functions.js'
import type { BuiltinSpec } from './generated/functions.js'
import { LslParseError, parse } from '@rezless/parser'
import { flood, FLOOD, ownerErrorText } from './builtins/debug.js'
import { sayToOwner } from './builtins/chat.js'
import { ruleListArg, swallowedRuleMessage, swallowedRules } from './rule-lists.js'
import type { SwallowedRule, SwallowedRules } from './rule-lists.js'

/** Signature of an unlisted function that a test provides through `script.mock`. */
export interface FunctionSignature {
  /** Return type; omit for a void function. */
  readonly returns?: TypeName
  /** Parameter types, in order; omit for no parameters. */
  readonly params?: ReadonlyArray<TypeName>
}

export interface ScriptOptions {
  /** Filename used in diagnostics; defaults to "<inline>". */
  readonly filename?: string
  /**
   * Seed for the script's PRNG (used by llFrand and friends, and SLua's
   * math.random). Defaults to a seed derived from the prim's key and the
   * script's name, so copies of a script in different prims draw different
   * values. A prim built without a key gets one in creation order; give it a
   * key, or the script a seed, for values that don't depend on what else the
   * run built.
   */
  readonly randomSeed?: number
  /** Owner key returned by llGetOwner. Defaults to NULL_KEY. */
  readonly owner?: string
  /**
   * Unix time in seconds at virtual time 0, read by llGetUnixTime,
   * llGetTimestamp and llGetDate. Defaults to 0. Ignored when `host` is given;
   * set it on the Linkset instead.
   */
  readonly startUnixTime?: number
  /**
   * Start parameter and string the object was rezzed with, read by
   * llGetStartParameter and llGetStartString. Default 0 and "". Ignored when
   * `host` is given; set them on the Linkset instead.
   */
  readonly startParameter?: number
  readonly startString?: string
  /** Prim key returned by llGetKey. Defaults to a deterministic per-script key. */
  readonly objectKey?: string
  /** Prim name returned by llGetObjectName. Defaults to "Object". */
  readonly objectName?: string
  /** Script name returned by llGetScriptName. Defaults to filename basename or "script". */
  readonly scriptName?: string
  /** The script item's creator, returned by llGetInventoryCreator. Defaults to NULL_KEY, as for a Library script. */
  readonly creator?: string
  /**
   * Host prim. If omitted, a 1-prim default linkset is auto-allocated. Pass
   * a prim that's already been added to a Linkset to opt into multi-script.
   */
  readonly host?: Prim
  /**
   * Original LSL source — kept on the script for LCOV / Istanbul line maps
   * when coverage is enabled. loadScript() supplies this automatically.
   */
  readonly source?: string
  /**
   * Enable coverage collection on this script. When true, `script.coverage`
   * returns a snapshot after each test; default false (zero overhead).
   */
  readonly coverage?: boolean
  /**
   * Report coverage under another file: the original this source is an edited
   * copy of, for example with a setting at the top changed. Each item counts
   * toward the original's item of the same kind on the same line, the first
   * with the first and so on. A source whose line count differs keeps its own
   * report, with a warning.
   */
  readonly coverageAs?: CoverageAs
  /**
   * Functions outside the LSL definitions the script may call, keyed by name. Second Life
   * rejects calls to undeclared names, so the type checker only accepts these
   * ones; give each an implementation with `script.mock`.
   */
  readonly functions?: Readonly<Record<string, FunctionSignature>>
  /**
   * Which permission requests are granted without a dialog; see
   * `Script.autoGrantPermissions`. Defaults to the world's setting.
   */
  readonly autoGrantPermissions?: AutoGrantPermissions
  /**
   * Whether answering an outdated permission dialog warns, stays silent or fails; see
   * `Script.outdatedDialogs`. Defaults to the world's setting.
   */
  readonly outdatedDialogs?: OutdatedDialogs
  /**
   * What happens when the script calls a function rezless only stubs:
   * 'allow' (default) returns the type's default value silently, 'warn'
   * also warns once per function, 'throw' fails the call.
   */
  readonly stubs?: 'allow' | 'warn' | 'throw'
  /**
   * What happens when a rule list passed to a function such as
   * llSetPrimitiveParams or llRezObjectWithParams holds one of that
   * function's own rule constants where a rule reads a value, as when a rule
   * is missing a value: 'warn' (default) warns once for each call in the
   * script, 'allow' says
   * nothing, 'throw' fails the call (SLua: the load). The script still runs as
   * Second Life runs it.
   */
  readonly swallowedRules?: SwallowedRules
  /**
   * Set true to crash the script with a Stack-Heap Collision when it outgrows
   * its memory limit, as Second Life does. Default false: memory is still
   * measured, but the script keeps running. Defaults to the world's setting.
   */
  readonly memoryLimit?: boolean
  /**
   * The experience the script is compiled with. Scripts given the same
   * Experience share its key-value store. Default: none.
   */
  readonly experience?: Experience
}

/**
 * Public handle for a loaded LSL script. Tests interact almost entirely
 * with this surface: drive events via fire(), inspect chat / calls,
 * override functions via mock(), read or seed globals.
 */
export class Script {
  private readonly state: ScriptState
  private readonly mocks: Record<string, BuiltinImpl> = Object.create(null)
  private readonly globals: Env
  private readonly userFunctions: Map<string, FunctionDeclaration>
  private readonly functions: Readonly<Record<string, FunctionSignature>>
  private readonly invalidPrograms: ReadonlySet<Node>
  private readonly handlersByState: Map<string, Map<string, EventHandler>>
  private started = false
  get hasStarted() { return this.started }
  /** Left unstarted on purpose, as a duplicate's scripts can be: events raised at it are lost until it starts. */
  private waiting = false
  get waitsToStart() { return this.waiting && !this.started }
  /** In a rezzed object whose scripts a hold keeps from starting: events raised at it wait in its queue. */
  rezHeld = false
  private readonly stubs: 'allow' | 'warn' | 'throw'
  private readonly warnedStubs = new Set<string>()
  private readonly swallowedRulesMode: SwallowedRules
  private readonly warnedRuleLists = new WeakSet<object>()
  /** Whether the script checks its rule lists, keeping track of which list elements it wrote as constants. */
  readonly checksRuleLists: boolean
  /** Per-script clock facade (timer state + time reference). */
  readonly clockView: ScriptClockView
  readonly host: Prim
  readonly scriptName: string
  readonly instanceId: string
  /** Clicks this script still counts as held, by avatar key. */
  readonly heldClicks = new Map<string, HeldTouch>()
  /** When false, drainQueue parks events instead of delivering them. */
  private isRunning = true
  /** Set by a run-time error, until a reset, a recompile or a rez brings the script back. Setting it running does not. */
  crashed = false
  /** The Running checkbox of a crashed script. It stays on through the crash. */
  private crashedRunning = false
  /** A crashed script that has been stopped since its crash. */
  private stoppedCrashed = false
  /** A crashed SLua script rezzed or worn from inventory since its crash. */
  private rezzedCrashed = false
  /**
   * A crashed LSL script stopped and started again comes out of inventory stuck: it runs nothing
   * until it is recompiled, and a reset only makes it read as running.
   */
  private stuck: 'down' | 'reset' | undefined
  /** What the run-time error said after its first line, to listeners and to the owner; a crashed SLua script says it again when rezzed. */
  private crashText = ''
  private crashShown = ''
  /** Running a game_control handler that still reads its own event's values. */
  private inGameControl = false
  /** When the game_control handler that is running began. */
  private gameControlSince = 0
  /** The event of a sleeping SLua game_control handler whose values a rez cleared. */
  private clearedGameControl: Record<string, unknown> | undefined
  /** Input that waited through a state change into a state with no game_control handler. */
  private waitingGameControl: Record<string, unknown> | undefined
  /** Events that were already queued when the script stopped; delivered when it runs again. */
  readonly parkedEvents: Array<{ at: number; event: string; payload: Record<string, unknown> } & EventMarks> = []
  /** llGetStartParameter: the linkset's start parameter until the script resets, then 0. */
  startParameter: number
  /** The script's own memoryLimit, or its world's when it has none; unset outside a world. */
  private readonly memoryLimitSetting: boolean | undefined
  /** The handler chain suspended in llSleep or a builtin delay, if any. */
  private task: Task | null = null
  /** Virtual time this script last started a handler or woke from a sleep. */
  resumedAt = 0
  /** True while a handler of this script is on the call stack; events for it wait until it returns or sleeps. */
  handling = false
  /** Set when the object was detached while a handler of this script was on the call stack. */
  detachedInHandler = false
  /**
   * Set when the handler running at a detach went on to call llResetScript. That remainder
   * runs after wear, so the reset drops the wear's rez and attach events.
   */
  resetPastWear = false
  /**
   * Changes to siblings' running state made by the rest of a handler running at a detach;
   * they run after wear and apply after the wear's events.
   */
  readonly pastWearChanges: Array<{ name: string; running?: boolean; reset?: true }> = []
  /** Set when such a script came out of inventory: the attach event of that wear is dropped too. */
  quietAttach = false
  /** For an SLua script: its source, and the VM running it. */
  private readonly sluaSource: string | undefined
  private slua: SluaEngine | null = null
  private readonly sluaSeeds: Mulberry32
  private sluaUnseeded = false
  /** Whether the rez events of this trip out of inventory are queued. A detach starts the next trip. */
  rezQueued = false
  /** A revived script rezzed by another object starts its timer and scans when its on_rez runs. */
  private startsAtRez = false
  /** Set on a copy of an object that was taken from under a sitter, until it is rezzed. */
  private unseated = false
  /** A copy rezzed for a new owner: its first rez says changed(CHANGED_OWNER). */
  private ownerChangedAtRez = false
  /** Set on a copy of an SLua script that was asleep, until the copy's VM carries that code on. */
  private sluaAsleep = false
  /** What an SLua script passed to print(), in order. */
  readonly printed: string[] = []

  /**
   * Load an SLua script: Luau source run in SLua's own VM. Throws a
   * SluaCompileError if it doesn't compile.
   */
  static fromSlua(source: string, options: ScriptOptions = {}): Script {
    return new Script(SLUA_PLACEHOLDER, { ...options, source }, source)
  }

  /** 'slua' for a script loaded with fromSlua, else 'lsl'. */
  get language(): 'lsl' | 'slua' {
    return this.sluaSource === undefined ? 'lsl' : 'slua'
  }

  constructor(private readonly ast: Ast, private readonly options: ScriptOptions = {}, sluaSource?: string) {
    // Auto-wrap: if no host prim was provided, create a default 1-prim linkset.
    let host = options.host
    if (!host) {
      const linkset = new Linkset({
        owner: options.owner ?? NULL_KEY,
        startUnixTime: options.startUnixTime ?? 0,
        startParameter: options.startParameter ?? 0,
        startString: options.startString ?? '',
      })
      const prim = new Prim({
        key:
          options.objectKey ??
          deterministicKey(options.scriptName ?? options.filename ?? 'script'),
        name: options.objectName ?? 'Object',
      })
      linkset.addPrim(prim)
      host = prim
    }
    this.host = host
    if (!host.linkset) {
      throw new Error('Script host prim must belong to a Linkset')
    }
    this.startParameter = this.linkset.startParameter
    this.memoryLimitSetting = options.memoryLimit ?? this.linkset.world?.memoryLimit
    this.scriptName = inventoryItemName(options.scriptName ?? deriveScriptName(options.filename))

    this.clockView = new ScriptClockView(this.linkset.clock, () => this)

    const prim = host
    const scriptName = this.scriptName

    const seed = options.randomSeed ?? (() => seedFrom(`${prim.key.toLowerCase()}/${prim.inventory.find((item) => item.script === this)?.name ?? scriptName}`))
    const identity: ScriptIdentity = {
      get owner() {
        return prim.linkset!.owner
      },
      get objectKey() {
        return prim.key
      },
      get objectName() {
        return prim.name
      },
      set objectName(v: string) {
        prim.name = v
      },
      get scriptName() {
        return scriptName
      },
    } as ScriptIdentity

    const filename = options.filename ?? '<inline>'
    const source = options.source ?? ''
    const coverageAs = options.coverage && options.coverageAs && coverageAsFits(filename, source, options.coverageAs) ? options.coverageAs : null
    const coverage = options.coverage && sluaSource === undefined
      ? new CoverageCollector(buildCoveragePlan(ast, filename, source))
      : null
    if (coverage && coverageAs) coverage.reportAs = lslCoverageAs(coverageAs)

    this.state = {
      currentState: 'default',
      chat: [],
      calls: [],
      clock: this.clockView,
      httpRequests: [],
      httpKeyCounter: 0,
      urls: [],
      urlPolicy: 'grant',
      urlCounter: 0,
      incomingHttp: [],
      httpInCounter: 0,
      emails: [],
      targetedEmails: [],
      listens: [],
      listenHandleCounter: 0,
      random: new Mulberry32(seed),
      identity,
      linkedMessages: [],
      dataserverRequests: [],
      dataserverKeyCounter: 0,
      detectedStack: [],
      get linksetData() {
        return prim.linkset!.linksetData
      },
      appearance: this.host.appearance,
      gameControlSnapshot: null,
      permissions: {
        granted: 0, agent: NULL_KEY, requests: [], waiting: false, endedBy: '',
        autoGrant: options.autoGrantPermissions ?? null, outdated: options.outdatedDialogs ?? null,
      },
      experience: options.experience ?? null,
      experienceRequests: [],
      controls: { taken: null, level: 0 },
      camera: defaultCamera(),
      get animations() {
        return animationAvatars(prim.linkset!)
      },
      inventoryOffers: [],
      viewerRequests: [],
      teleportRequests: [],
      agentPresence: agentPresence(prim.linkset!),
      dialogs: [],
      lifecycle: {
        dead: false,
        dying: false,
        reset: false,
        removed: false,
      },
      filename,
      source,
      coverage,
      // An SLua script's memory is its VM's to count and enforce.
      memory: new Memory(
        codeBytes(ast, options.functions) + fieldPadding(ast.globals),
        sluaSource === undefined && (this.memoryLimitSetting ?? false),
      ),
    }
    if (coverage) coverage.hitState('default')

    // Build a parent scope holding every LSL constant (PI, TRUE, HTTP_METHOD,
    // …). Script globals get their own scope below; typecheck() rejects
    // globals named after constants, as SL does.
    this.globals = new Env(buildConstantsEnv(), this.state.memory)
    this.swallowedRulesMode = options.swallowedRules ?? 'warn'
    this.checksRuleLists = this.swallowedRulesMode !== 'allow'
    initGlobals(this.globals, ast.globals, this.checksRuleLists)
    this.userFunctions = new Map(ast.functions.map((f) => [f.name, f]))
    this.functions = options.functions ?? {}
    this.invalidPrograms = invalidPrograms(ast, this.functions)
    this.stubs = options.stubs ?? 'allow'
    this.handlersByState = indexHandlers(ast)
    if (!this.handlersByState.has('default')) {
      throw new Error('LSL script has no default state')
    }
    this.sluaSource = sluaSource
    this.sluaSeeds = new Mulberry32(seed)
    if (sluaSource !== undefined) {
      // SLua scripts get 128 KiB (Executor/src/Script.cpp).
      this.state.memory.limit = SLUA_MEMORY_LIMIT
      const engine = this.newSluaEngine(this.checksRuleLists)
      for (const call of engine.ruleListCalls) this.checkSluaRuleList(call)
      if (options.coverage) {
        const collector = new SluaCoverage(engine.plan, filename, source)
        collector.attach(engine)
        if (coverageAs) collector.reportAs = sluaCoverageAs(coverageAs)
        this.state.coverage = collector
      }
    }

    // Register with the prim only once the script is fully built, so a failed
    // construction (e.g. a Stack-Heap Collision in a global) leaves no trace.
    this.instanceId = scriptInstanceId(host, this.scriptName)
    if (!host.scripts.includes(this)) {
      host.addScript(this, options.creator === undefined ? {} : { creator: options.creator })
    }
  }

  /** State transitions leave `on_damage` before lifecycle handlers run (`state_exit`/`state_entry` see no `llDetectedDamage`). */
  private clearDamageAdjustment(): boolean {
    const stack = this.state.detectedStack
    const context = stack.at(-1)
    if (context?.event !== 'on_damage') return false
    stack[stack.length - 1] = { event: '', entries: context.entries.map(({ damage: _, ...rest }) => rest) }
    leaveDamageOnStateChange(this)
    // A copy replaying this handler finds no damage to leave, so this must not depend on one.
    return true
  }

  /** Configure an avatar's combat health, parcel and attachment scripts. */
  setCombatAvatar(id: string, avatar: CombatAvatar): void {
    registerCombatAvatar(this, id, avatar)
  }

  /** The linkset holding this script's prim; it changes when the prim is linked or unlinked. */
  get linkset(): Linkset {
    return this.host.linkset!
  }

  /** Current virtual time in milliseconds since linkset construction. */
  get now(): number {
    return this.linkset.clock.now
  }

  /** Advance the linkset clock by `ms` and fire all due events across the linkset. */
  advanceTime(ms: number): void {
    this.linkset.advanceTime(ms)
  }

  /** Configured recurring timer interval in seconds, or 0 if unset. */
  get timerInterval(): number {
    return this.clockView.timerIntervalMs / 1000
  }

  get currentState(): string {
    return this.state.currentState
  }

  /**
   * Coverage report snapshot, or null when coverage is disabled. Each call
   * returns a fresh frozen object — safe to retain across further fire()s
   * without seeing later mutations.
   */
  get coverage(): CoverageReport | null {
    const collector = this.state.coverage
    if (!collector) return null
    const report = collector.snapshot()
    return collector.reportAs ? mapCoverage(report, collector.reportAs) : report
  }

  /** Captured chat output (llSay/llShout/llWhisper/llOwnerSay/...). */
  get chat(): ReadonlyArray<ChatEntry> {
    return this.state.chat
  }

  /** Universal log of every ll* call this script has made. Filter with callsOf(name). */
  get calls(): ReadonlyArray<CallEntry> {
    return this.state.calls
  }

  /** Filtered call log: only entries for `name`. */
  callsOf(name: string): ReadonlyArray<CallEntry> {
    return this.state.calls.filter((c) => c.name === name)
  }

  /** The object's character, or null before creation and after deletion. */
  get character(): Character | null {
    return characterFor(this)
  }

  /** Set fixed navigation query answers. These fixtures survive script resets. */
  setNavigationResults(results: NavigationResults): void {
    setNavigationResults(this, results)
  }

  /** Raise path_update on every script in the character's root prim. */
  pathUpdate(type: number, reserved: ReadonlyArray<LslValue> = []): void {
    pathUpdate(this, type, reserved)
  }

  /** Captured outgoing HTTP requests from `llHTTPRequest`. */
  get httpRequests(): ReadonlyArray<HttpRequestEntry> {
    return this.state.httpRequests
  }

  /**
   * Feed a response to a previously captured HTTP request. Schedules an
   * `http_response` event for immediate delivery on every script in the
   * prim. A body longer than the request's max length is cut, and the
   * metadata becomes `[HTTP_BODY_TRUNCATED, max]`.
   */
  respondToHttp(
    key: string,
    response: { status: number; body?: string; metadata?: ReadonlyArray<unknown> },
  ): void {
    const req = this.state.httpRequests.find((r) => r.key === key)
    if (!req) throw new Error(`unknown HTTP request key: ${key}`)
    req.fulfilled = true
    const body = response.body ?? ''
    const cut = truncateUtf8(body, req.bodyMaxLength)
    const payload = {
      request_id: key,
      status: response.status,
      metadata:
        cut === body
          ? (response.metadata ?? [])
          : typedList([HTTP_BODY_TRUNCATED, req.bodyMaxLength], ['integer', 'integer']),
      body: cut,
    }
    this.broadcastAndSettle('http_response', payload)
  }

  respondToLastHttp(response: {
    status: number
    body?: string
    metadata?: ReadonlyArray<unknown>
  }): void {
    const req = this.state.httpRequests.at(-1)
    if (!req) throw new Error('no HTTP request to respond to')
    this.respondToHttp(req.key, response)
  }

  /** URLs the script holds from llRequestURL / llRequestSecureURL, oldest first. */
  get urls(): ReadonlyArray<string> {
    return this.state.urls
  }

  /** @internal Release every URL the script holds, with no event, as a detach, region change or restart does. */
  releaseUrls(): void {
    this.state.urls.length = 0
  }

  /** Grant later llRequestURL / llRequestSecureURL calls (the default). */
  grantUrls(): void {
    this.state.urlPolicy = 'grant'
  }

  /** Deny later llRequestURL / llRequestSecureURL calls with URL_REQUEST_DENIED. */
  denyUrls(): void {
    this.state.urlPolicy = 'deny'
  }

  /**
   * Send a request to one of the script's URLs, with a path and query after
   * it if you like, and fire `http_request`. The returned request's
   * `response` holds what the script answered with llHTTPResponse.
   */
  sendHttpRequest(url: string, init: IncomingHttpInit = {}): IncomingHttpRequest {
    return sendIncomingHttp(this, this.state, url, init)
  }

  /** Mail the script sent with llEmail, oldest first. */
  get emails(): ReadonlyArray<SentEmail> {
    return this.state.emails
  }

  /** Mail the script sent with llTargetedEmail, oldest first. */
  get targetedEmails(): ReadonlyArray<SentTargetedEmail> {
    return this.state.targetedEmails
  }

  /** Mail queued on the script's prim, oldest first, waiting for llGetNextEmail. */
  get inbox(): ReadonlyArray<IncomingEmail> {
    return emailQueue(this.host)
  }

  /**
   * Queue mail on the script's prim. It fires `email` only when a script in
   * the prim asks for it with llGetNextEmail. Returns false, queuing
   * nothing, when the prim already holds 101 mails.
   */
  deliverEmail(init: IncomingEmailInit): boolean {
    return deliverEmail(this, init)
  }

  /** Currently active listen registrations (from `llListen`). */
  get listens(): ReadonlyArray<ListenEntry> {
    return this.state.listens
  }

  /** Captured llMessageLinked invocations originating from this script. */
  get linkedMessages(): ReadonlyArray<LinkedMessageEntry> {
    return this.state.linkedMessages
  }

  /** Drop every captured outgoing linked-message entry for this script. */
  clearLinkedMessages(): void {
    this.state.linkedMessages.length = 0
  }

  /** Captured pending dataserver requests (llRequestAgentData and friends). */
  get dataserverRequests(): ReadonlyArray<DataserverRequestEntry> {
    return this.state.dataserverRequests
  }

  /**
   * Feed a value back to a pending dataserver request. Schedules a
   * `dataserver` event with the request key and a string value on every
   * script in the prim.
   */
  respondToDataserver(key: string, value: string): void {
    const req = this.state.dataserverRequests.find((r) => r.key === key)
    if (!req) throw new Error(`unknown dataserver request key: ${key}`)
    req.fulfilled = true
    this.broadcastAndSettle('dataserver', { queryid: key, data: value })
  }

  respondToLastDataserver(value: string): void {
    const req = this.state.dataserverRequests.at(-1)
    if (!req) throw new Error('no dataserver request to respond to')
    this.respondToDataserver(req.key, value)
  }

  private broadcastAndSettle(event: string, payload: Record<string, unknown>): void {
    const started = this.host.scripts.filter((s) => s.handles(event))
    for (const s of this.host.scripts) this.clockView.scheduleOn(s, this.now, event, payload)
    this.linkset.settle(started)
  }

  /** Permission requests made with llRequestPermissions, oldest first. */
  get permissionRequests(): ReadonlyArray<PermissionRequestEntry> {
    return this.state.permissions.requests
  }

  /**
   * Which permission requests are granted without a dialog. `'sl'` (the
   * default) grants what Second Life grants to an avatar sitting on the object
   * or wearing it, `'none'` grants nothing, and a function decides per request.
   * A script that was never given a setting follows its world's
   * `autoGrantPermissions`. Copies of the script keep the setting. A viewer under `@acceptpermission`
   * still answers what the setting leaves.
   */
  get autoGrantPermissions(): AutoGrantPermissions {
    return this.state.permissions.autoGrant ?? this.linkset.world?.autoGrantPermissions ?? 'sl'
  }

  set autoGrantPermissions(mode: AutoGrantPermissions) {
    this.state.permissions.autoGrant = mode
  }

  /**
   * Whether `grantPermissions` and `denyPermissions` warn (`'warn'`, the default), stay silent
   * (`'allow'`) or fail (`'throw'`) when they answer an outdated dialog. The answer does nothing in
   * every case; a failed one can be given again. A script that was never given a setting follows its world's
   * `outdatedDialogs`. Copies of the script keep the setting.
   */
  get outdatedDialogs(): OutdatedDialogs {
    return this.state.permissions.outdated ?? this.linkset.world?.outdatedDialogs ?? 'warn'
  }

  set outdatedDialogs(mode: OutdatedDialogs) {
    this.state.permissions.outdated = mode
  }

  /**
   * An avatar stopped sitting on this script's object. If the script holds
   * its permissions for that avatar, Second Life takes controls and camera
   * control back and stops waiting on the script's dialogs: answers to them
   * do nothing until the script asks again. A script that holds nothing for
   * the avatar keeps waiting.
   */
  sitterLeft(avatar: string): void {
    if (this.state.permissions.agent.toLowerCase() !== avatar.toLowerCase()) return
    this.releaseSeat()
    this.endWait('the avatar that last granted or denied its permissions stood up')
  }

  /** Stop waiting for a dialog. Only the event that ends a wait gives outdated dialogs their reason. */
  private endWait(reason: string): void {
    if (this.state.permissions.waiting) this.state.permissions.endedBy = reason
    this.state.permissions.waiting = false
  }

  /** What a stand leaves: no controls or camera control, and no permission key once nothing is held. */
  private releaseSeat(): void {
    this.dropSeatPermissions()
    if (!this.state.permissions.granted) this.state.permissions.agent = NULL_KEY
  }

  /**
   * The object changed owner while in the world: the script holds nothing, and a dialog raised
   * before does nothing when answered, even after the script asks again.
   */
  ownerChanged(): void {
    const held = this.state.permissions
    held.granted = 0
    held.agent = NULL_KEY
    held.waiting = false
    this.outdate('llAttachToAvatarTemp handed the object to another avatar after the dialog was raised')
    for (const request of this.state.experienceRequests) request.answered = true
    this.state.controls.taken = null
    this.purgeControlEvents()
  }

  /** The worn object was dropped to the ground: it keeps no controls or camera control. */
  droppedFromAvatar(): void {
    this.dropSeatPermissions()
  }

  /** The object went into inventory: a dialog raised before that does nothing afterwards. */
  detached(): void {
    this.unseated = false
    this.rezQueued = false
    this.outdate('the object went into inventory after the dialog was raised')
  }

  /** Dialogs Second Life will never honour, though nobody answered them, and why. */
  private readonly deadDialogs = new Map<PermissionRequestEntry, string>()

  private outdate(reason: string): void {
    for (const request of this.state.permissions.requests) {
      if (!request.answered) this.deadDialogs.set(request, reason)
      request.answered = true
    }
  }

  /**
   * Second Life takes controls and camera control back, with no event, when
   * the avatar stops sitting on the object, when the object is taken from
   * under its sitter, when a worn object is dropped, and by the time a
   * detached attachment is rezzed again.
   * The permission key goes with the last bit, and the avatar's camera goes
   * back to its own rules.
   */
  private dropSeatPermissions(): void {
    const held = this.state.permissions
    if (!(held.granted & (PERMISSION_TAKE_CONTROLS | PERMISSION_CONTROL_CAMERA))) return
    held.granted &= ~(PERMISSION_TAKE_CONTROLS | PERMISSION_CONTROL_CAMERA)
    this.state.controls.taken = null
    this.host.scriptedCameras.delete(held.agent.toLowerCase())
    this.purgeControlEvents()
    if (!held.granted) held.agent = NULL_KEY
  }

  private purgeControlEvents(): void {
    this.linkset.clock.purgeEvent(this, 'control')
    for (let i = this.parkedEvents.length - 1; i >= 0; i--) {
      if (this.parkedEvents[i]!.event === 'control') this.parkedEvents.splice(i, 1)
    }
  }

  /**
   * Answer a permission dialog: the most recent one unless `request` names
   * another entry of `permissionRequests`. Grants the dialog's bits that are
   * also in `permissions` (all of them by default) and fires
   * `run_time_permissions` on this script. Second Life acts on the first
   * answer only, so the script then stops waiting.
   *
   * A dialog stays on the avatar's screen after the script stops waiting for
   * it (another answer, an automatic grant, a stand, a reset). Naming such a
   * dialog in `request` does nothing, as in Second Life, unless the script
   * has asked again since: then the answer is honoured, with the old
   * dialog's bits. A dialog raised before the object went into inventory (a
   * detach or a take), or before `llAttachToAvatarTemp` handed it to another
   * avatar, is never honoured again. An answer that does nothing warns;
   * set `outdatedDialogs` to `'allow'` to silence it or `'throw'` to fail.
   * Answering a dialog twice, naming a request the script never made, or
   * answering without `request` when nothing is waiting throws.
   */
  grantPermissions(permissions?: number, request?: PermissionRequestEntry): void {
    const held = this.state.permissions
    const req = request ?? (held.waiting ? [...held.requests].reverse().find((r) => !r.answered) : undefined)
    const dead = req && this.deadDialogs.get(req)
    if (!req || (req.answered && dead === undefined) || !held.requests.includes(req)) {
      throw new Error(held.requests.length
        ? 'no pending permission request: the script is not waiting for an answer. Its requests were answered or granted automatically, or a stand, a reset, a detach, a take, a deletion or a hand-over through llAttachToAvatarTemp ended the wait'
        : 'no pending permission request')
    }
    const outdated = dead ?? (held.waiting ? undefined : held.endedBy)
    if (outdated !== undefined) return this.answerOutdated(req, outdated)
    req.answered = true
    this.endWait('another of its dialogs was answered first')
    const granted = req.permissions & (permissions ?? req.permissions)
    held.granted = granted
    held.agent = req.agent
    if (!(granted & PERMISSION_TAKE_CONTROLS)) this.state.controls.taken = null
    this.fireAndSettle('run_time_permissions', { perm: granted })
  }

  private answerOutdated(req: PermissionRequestEntry, reason: string): void {
    const mode = this.outdatedDialogs
    const message = `${this.scriptName}: the answer to the permission dialog asking ${req.agent} for ${req.permissions} does nothing, as in Second Life: the script no longer waits for it because ${reason}`
    if (mode === 'throw') throw new Error(message)
    req.answered = true
    this.deadDialogs.delete(req)
    if (mode === 'warn') console.warn(message)
  }

  /** Answer a permission dialog with No: the most recent one, or `request`. See `grantPermissions`. */
  denyPermissions(request?: PermissionRequestEntry): void {
    this.grantPermissions(0, request)
  }

  /** The experience the script was compiled with, or null. */
  get experience(): Experience | null {
    return this.state.experience
  }

  /** llRequestExperiencePermissions calls waiting for an answer, oldest first. */
  get experienceRequests(): ReadonlyArray<ExperienceRequestEntry> {
    return this.state.experienceRequests
  }

  /**
   * Accept the most recent unanswered llRequestExperiencePermissions: the
   * agent joins the experience, the script holds the experience permissions
   * for that agent, and `experience_permissions` fires.
   */
  grantExperiencePermissions(): void {
    const req = this.answerExperienceRequest()
    const started = this.handles('experience_permissions') ? [this] : []
    grantExperience(this.state, req.agent)
    this.linkset.settle(started)
  }

  /**
   * Decline the most recent unanswered llRequestExperiencePermissions:
   * `experience_permissions_denied` fires with `reason`
   * (XP_ERROR_NOT_PERMITTED by default).
   */
  denyExperiencePermissions(reason: number = XP_ERROR_NOT_PERMITTED): void {
    const req = this.answerExperienceRequest()
    this.fireAndSettle('experience_permissions_denied', { agent_id: req.agent, reason })
  }

  private answerExperienceRequest(): ExperienceRequestEntry {
    const req = [...this.state.experienceRequests].reverse().find((r) => !r.answered)
    if (!req) throw new Error('no pending experience permission request')
    req.answered = true
    return req
  }

  private fireAndSettle(event: string, payload: Record<string, unknown>): void {
    const started = this.handles(event) ? [this] : []
    this.clockView.schedule(this.now, event, payload)
    this.linkset.settle(started)
  }

  /** Controls taken with llTakeControls, or null when none are. */
  get controls(): TakenControls | null {
    return this.state.controls.taken
  }

  /**
   * Have the permission agent hold exactly the controls in `level` (CONTROL_*
   * bits; 0 lets go of all). Fires `control` with the held and just-changed
   * bits among those taken, if the script took controls with accept TRUE and
   * any of them is held or changed.
   */
  sendControl(level: number): void {
    if (this.queueControl(level)) this.linkset.settle(this.handles('control') ? [this] : [])
  }

  /** @internal The avatar this script holds PERMISSION_TAKE_CONTROLS from, lower-cased, or undefined. */
  get controlAgent(): string | undefined {
    const { granted, agent } = this.state.permissions
    return granted & PERMISSION_TAKE_CONTROLS ? agent.toLowerCase() : undefined
  }

  /** @internal Queue the `control` event `sendControl` fires, without running it; returns whether one was queued. */
  queueControl(level: number): boolean {
    const edge = level ^ this.state.controls.level
    this.state.controls.level = level
    const taken = this.state.controls.taken
    if (!taken?.accept) return false
    const held = level & taken.controls
    const changed = edge & taken.controls
    if (held === 0 && changed === 0) return false
    this.clockView.schedule(this.now, 'control', { id: this.state.permissions.agent, level: held, edge: changed })
    return true
  }

  /**
   * The avatar's viewer sends this controller state. When it differs from what that viewer
   * last sent, every running script in the World (or this linkset) that holds
   * PERMISSION_GAME_CONTROL from the avatar gets game_control.
   */
  sendGameControl(agent: string, input: GameControlInput = {}): void {
    const key = agent.toLowerCase()
    const state = receiveGameControl(key, input)
    const avatars = gameControlAvatars(this.linkset)
    // Only emit when held controller state changes.
    if (sameGameControl(avatars.get(key), state)) return
    avatars.set(key, state)
    const linksets = this.linkset.peers.length ? this.linkset.peers : [this.linkset]
    const targets = linksets.flatMap(l => l.allScripts()).filter(s => s.running && !s.dead && !s.clockView.inInventory
      && s.state.permissions.granted & PERMISSION_GAME_CONTROL && s.state.permissions.agent.toLowerCase() === key)
    for (const s of targets) {
      // Asleep in game_control keeps its event's snapshot unless worn again or waiting on an older event's release.
      const since = s.handlerStartedAt
      const older = since !== undefined && s.linkset.clock.pendingEvents().some(e => e.target === s && e.event === 'game_control' && e.payload['heldFor'] !== since)
      if (s.handles('game_control') && !s.inGameControl && !older) s.state.gameControlSnapshot = state.mode
      s.clockView.schedule(s.now, 'game_control', {
        id: key, button_levels: state.buttons,
        axes: typedList([...state.axes], state.axes.map(() => 'float')),
        gameControlSnapshot: state.mode,
        // The handler, by its start, that the input came during.
        heldFor: since,
      })
    }
    // Runs the handlers up to their first sleep, so more input can come while they sleep.
    this.linkset.advanceTime(0)
  }

  /**
   * Set the permission agent's camera that llGetCameraPos / Rot / FOV / Aspect report.
   * For an RLV-enabled agent the FOV is a user lens change, clamped by active RLV limits.
   */
  setCamera(camera: Partial<Camera>): void {
    const agent = this.state.permissions.agent.toLowerCase()
    const avatar = this.linkset.world?.avatars.find(a => a.key.toLowerCase() === agent)
    if (avatar && avatar.viewer.profile !== 'disabled' && camera.fov !== undefined) viewer().changeFieldOfView(avatar, camera.fov)
    const poseAvatar = avatar ?? this.linkset.world?.avatars.find(a => a.key.toLowerCase() === this.linkset.owner.toLowerCase())
    if (poseAvatar && poseAvatar.viewer.profile !== 'disabled' && (camera.pos || camera.rot)) viewer().setCameraPosition(poseAvatar, camera.pos)
    const { pos, rot: r, fov, aspect } = { ...this.state.camera, ...camera }
    this.state.camera = {
      pos: vec(pos.x, pos.y, pos.z),
      rot: rot(r.x, r.y, r.z, r.s),
      fov: Math.fround(fov),
      aspect: Math.fround(aspect),
    }
  }

  /** Camera rules set with llSetCameraParams, by rule. */
  get cameraParams(): ReadonlyMap<number, LslValue> {
    const cameras = this.host.scriptedCameras
    const agent = this.state.permissions.agent.toLowerCase()
    if (agent !== NULL_KEY) return cameras.get(agent) ?? new Map()
    // A script with no permission key, after a reset, sees every avatar's rules set from its prim.
    return new Map([...cameras.values()].flatMap(rules => [...rules]))
  }

  /** Register an avatar in this region and set its default locomotion animation. */
  setAnimationState(agent: string, state: AnimationState): void {
    setAnimationState(this.state.animations, agent, state)
  }

  /** Playing animation UUIDs for an avatar, in UUID order. Returns a fresh array. */
  getPlayingAnimations(agent: string): ReadonlyArray<string> {
    return playingAnimations(this.state.animations, agent)
  }

  /** Inventory offers and completed prim deliveries, oldest first. */
  get inventoryOffers(): ReadonlyArray<InventoryOffer> {
    return this.state.inventoryOffers
  }

  /** Teleport attempts made by this script, oldest first. */
  get teleportRequests(): ReadonlyArray<import('./builtins/sit.js').TeleportRequest> {
    return this.state.teleportRequests
  }

  /** URL/map requests and rejected floater calls, oldest first. */
  get viewerRequests(): ReadonlyArray<ViewerRequest> {
    return this.state.viewerRequests
  }

  /** Override whether an avatar is present in this region, for every script sharing it. */
  setAgentInRegion(agent: string, present = true): void {
    this.state.agentPresence.set(agent.toLowerCase(), present)
  }

  /** Dialogs and text boxes this script showed with llDialog / llTextBox, oldest first. */
  get dialogs(): ReadonlyArray<DialogEntry> {
    return this.state.dialogs
  }

  /**
   * Answer a dialog as its avatar: the most recent unanswered one, or
   * `opts.dialog`. The avatar says `text` on the dialog's channel, heard by
   * listens within 20 m of the prim that showed it. A llDialog answer must
   * be one of its buttons; a text box takes any text and sends at most 254 bytes of it.
   */
  answerDialog(text: string, opts: { name?: string; dialog?: DialogEntry } = {}): void {
    const dialog = opts.dialog ?? [...this.state.dialogs].reverse().find((d) => !d.answered)
    if (!dialog) throw new Error('no unanswered dialog')
    if (!this.state.dialogs.includes(dialog)) throw new Error('that dialog was not shown by this script')
    if (dialog.answered) throw new Error('that dialog was already answered')
    if (dialog.kind === 'dialog' && !dialog.buttons.includes(text)) {
      throw new Error(`'${text}' is not a button on the dialog: ${dialog.buttons.join(', ')}`)
    }
    dialog.answered = true
    const message = dialog.kind === 'textBox' ? truncateUtf8(text, 254) : text
    const chat = { channel: dialog.channel, name: opts.name ?? '', key: dialog.agent, message }
    this.linkset.settle(this.linkset.routeAvatarChat(this.host, chat).filter((s) => s.handles('listen')))
  }

  /** Currently displayed floating text (from llSetText). null if unset. */
  get text(): {
    text: string
    color: { x: number; y: number; z: number }
    alpha: number
  } | null {
    return this.state.appearance.text
  }

  /** The prim's llSetTouchText text, '' if unset. */
  get touchText(): string {
    return this.host.touchText
  }

  /** The prim's llSetSitText text, '' if unset. */
  get sitText(): string {
    return this.host.sitText
  }

  /** The price and four quick pay buttons the prim's Pay dialog gets, null if llSetPayPrice never ran. */
  get payPrice(): { price: number; buttons: number[] } | null {
    return this.host.payPrice
  }

  /** Object description from llSetObjectDesc. */
  get objectDesc(): string {
    return this.state.appearance.description
  }

  /**
   * Read-only view of the Linkset Data store. Tests can iterate to assert on
   * keys / values / protection. Modify via the LSL builtins or seedLinksetData.
   */
  get linksetData(): ReadonlyMap<string, LinksetDataEntry> {
    return this.state.linksetData
  }

  /**
   * White-box helper: pre-populate the Linkset Data store without going
   * through llLinksetDataWrite. Does not fire linkset_data events.
   */
  seedLinksetData(entries: Iterable<readonly [string, { value: string; password?: string }]>): void {
    for (const [k, v] of entries) {
      this.state.linksetData.set(k, { value: v.value, password: v.password ?? '' })
    }
  }

  /** The script's memory limit in bytes, as llGetMemoryLimit reads it. */
  get memoryLimit(): number {
    return this.state.memory.limit
  }

  /** Bytes the script uses now, as llGetUsedMemory would read them. */
  get usedMemory(): number {
    return this.slua ? this.slua.usedMemory() : this.state.memory.used
  }

  /** True once the script's object is deleted for good or the script is removed; `llDie()` in a worn object leaves it false. Subsequent fire() calls are no-ops. */
  get dead(): boolean {
    return this.state.lifecycle.dead
  }

  /**
   * Match chat against this script's listens and queue one `listen` event
   * if any of them match; returns whether one did. Does not drain — caller does that. Used by Linkset.deliverChat
   * for cross-script delivery.
   */
  matchChatListens(opts: {
    channel: number
    name: string
    key: string
    message: string
  }): boolean {
    for (const l of this.state.listens) {
      if (!l.active) continue
      if (l.channel !== opts.channel) continue
      if (l.name && l.name !== opts.name) continue
      if (l.key && l.key !== NULL_KEY && l.key !== opts.key) continue
      if (l.message && l.message !== opts.message) continue
      this.clockView.schedule(this.now, 'listen', {
        channel: opts.channel,
        name: opts.name,
        id: opts.key,
        msg: opts.message,
      })
      return true
    }
    return false
  }

  /**
   * Deliver chat to this script only. Linkset-wide delivery (every listening
   * script in the linkset) is `linkset.deliverChat`.
   */
  deliverChat(opts: {
    channel: number
    name: string
    key: string
    message: string
  }): void {
    this.linkset.settle(this.matchChatListens(opts) && this.handles('listen') ? [this] : [])
  }

  /**
   * Override an `ll*` function until `unmock`. Replaces any built-in or stub of
   * the same name, which the mock can still run with `ctx.callOriginal`.
   * Returns a function that removes this mock, and leaves a newer one in place.
   */
  mock(name: string, impl: BuiltinImpl) {
    const mock: BuiltinImpl = (ctx, args) => impl(ctx, args)
    this.mocks[name] = mock
    return () => {
      if (this.mocks[name] === mock) delete this.mocks[name]
    }
  }

  /** Remove the mock of an `ll*` function, so calls reach the built-in or stub again. */
  unmock(name: string): void {
    delete this.mocks[name]
  }

  /** Internal: called by the dispatcher when the script calls a stubbed function. */
  reportStub(name: string): void {
    const message = `${name} is a stub in rezless and returns its type's default value; give it a value with script.mock`
    if (this.stubs === 'throw') throw new Error(message)
    if (this.stubs === 'warn' && !this.warnedStubs.has(name)) {
      this.warnedStubs.add(name)
      console.warn(message)
    }
  }

  /** Internal: called with the rule constants a call's rule list reads as values; `site` is the call. */
  reportSwallowedRules(fn: string, found: ReadonlyArray<SwallowedRule>, site: object): void {
    if (found.length === 0 || this.warnedRuleLists.has(site)) return
    const messages = found.map((f) => swallowedRuleMessage(fn, this.state.filename, f))
    if (this.swallowedRulesMode === 'throw') throw new Error(messages[0])
    this.warnedRuleLists.add(site)
    for (const message of messages) console.warn(message)
  }

  /** Read a global variable's current value. White-box hook for tests. */
  global(name: string): LslValue {
    if (this.slua) {
      const value = this.slua.global(name)
      if (value === undefined) throw new Error(`undefined variable '${name}'`)
      return value
    }
    return this.globals.get(name).value
  }

  /** Seed a global variable. The value is coerced to the global's declared type. */
  setGlobal(name: string, value: LslValue, type?: LslType): void {
    const inferred: LslType = type ?? inferType(value)
    if (this.slua) {
      this.slua.setGlobal(name, value, inferred)
      return
    }
    // The script gets a list or vector of its own, and doesn't see what a test does to its array or object later.
    const set = { type: inferred, value: ownValue(value) } as EvalResult
    this.globals.set(name, set)
    // A copy made while the handler sleeps runs it again, and then needs this at the same place.
    const run = (this.task ?? this.stepping)?.lsl
    run?.sets.push({ call: run.journal.names.length, name, value: set })
  }

  /**
   * Drive an event into the current state.
   *
   * `payload` is keyed by the event's documented parameter names (per the LSL definitions).
   * The handler's declared parameters bind by position to the event spec, so
   * the user's chosen names don't have to match.
   *
   * Synchronous: runs the handler to completion before returning, including
   * any state transitions triggered by `state foo;` (state_exit / change /
   * state_entry chain runs before fire() returns). A handler that sleeps
   * moves the clock to its wake time, running every other script's due
   * events on the way. A script already in a handler, running or asleep,
   * handles the event after that handler. An event llMinEventDelay holds
   * back stays queued until the test advances time past the delay.
   *
   * If the current state has no handler for `eventName`, this is a no-op
   * — matches LSL behavior of silently dropping unhandled events. An event
   * fired at a stopped or crashed script is lost, as in Second Life, and so is
   * one fired at a copy's script that waits for `startAll`. One fired at a script a rez hold
   * keeps from starting waits behind its on_rez, or is lost if the script never started.
   */
  fire(eventName: string, payload: Record<string, unknown> = {}): void {
    if (this.state.lifecycle.dead) return
    if (!this.running) return
    if (this.waitsToStart) return
    if (this.rezHeld) {
      if (this.started) this.linkset.clock.schedule(this, this.now, eventName, payload)
      return
    }
    if (!this.started && this.boot(eventName !== 'state_entry')) {
      this.linkset.settle([this])
      if (this.slua && eventName === 'state_entry') return
    }
    withCollisionFilter(this, eventName, payload, p => {
      const started = this.handles(eventName) ? [this] : []
      // A script that ran a handler this frame, or has events waiting, queues the event behind them.
      if (this.task || this.handling || (DELAYED_EVENTS.has(eventName) && this.clockView.delayedUntilMs > this.now) ||
          this.clockView.nextEventAt(eventName) > this.now || this.linkset.clock.nextEventDue(this) !== undefined) {
        this.clockView.schedule(this.now, eventName, p)
      } else this.deliver(eventName, p)
      this.linkset.settle(started)
    })
  }

  /**
   * Run state_entry of the default state, or for a stopped script, once it is
   * set running. If the script has been auto-started (e.g. by an earlier fire),
   * this is a no-op.
   */
  start(): void {
    if (this.state.lifecycle.dead) return
    if (this.started || this.rezHeld) return
    // A stopped script runs state_entry once it is set running, as with startAll.
    if (!this.running) return this.queueStart()
    this.boot()
    this.linkset.settle([this])
  }

  /** Leave this script unstarted until a start: until then, events raised at it are lost. */
  holdStart(): void {
    if (!this.started) this.waiting = true
  }

  /** Queue a fresh inventory script's first event without waiting for its handler. */
  queueStart(): void {
    if (this.started || this.dead) return
    this.started = true
    this.waiting = false
    for (const feature of scriptFeatures) feature.begin(this)
    // A script loaded stopped keeps its first event until it is started.
    if (this.running) this.clockView.schedule(this.now, 'state_entry')
    else this.parkedEvents.push({ at: this.now, event: 'state_entry', payload: {} })
  }

  /**
   * Copy inventory code; fresh copies omit saved runtime state for remote loading.
   * `unseated` marks a copy of an object taken from under a sitter.
   */
  copyTo(host: Prim, opts: { fresh?: boolean; unseated?: boolean; waiting?: readonly QueuedEvent[]; taken?: boolean } = {}): Script {
    const copy = this.sluaSource === undefined ? new Script(this.ast, { ...this.options, host, coverage: false, ...this.copiedMemoryLimit() }) : this.freshSluaCopy(host)
    Object.assign(copy.mocks, this.mocks)
    copy.state.permissions.autoGrant = this.state.permissions.autoGrant
    copy.state.permissions.outdated = this.state.permissions.outdated
    // Stopped scripts come out of inventory reset (without on_rez), clearing globals, memory limit, and sleep.
    const reset = !this.running && (!this.crashed || !this.crashedRunning) && !this.dead
    // Sleeping LSL handlers finish with their locals and detected data ahead of on_rez.
    const lsl = opts.fresh || reset ? undefined : this.task?.lsl
    if (lsl) this.carrySleepingHandler(copy, { ...this.task!, lsl })
    if (!this.slua) copy.state.coverage = this.state.coverage
    if (opts.fresh) return copy
    copy.detachedInHandler = this.detachedInHandler
    copy.resetPastWear = this.resetPastWear
    copy.pastWearChanges.push(...this.pastWearChanges)
    copy.running = this.running && !this.dead
    if (this.slua) {
      // SLua scripts resume out of inventory with their exact Lua VM state intact.
      const carryOn = copy.slua!.adopt(this.slua)
      // Sleeping SLua handlers resume ahead of on_rez with inventory time excluded.
      if (this.task?.slua && (this.slua.running || this.sluaAsleep)) {
        // The copy gets the event's data as it reads after inventory, and no part in the original's delivery.
        const slua = { event: this.task.slua.event, payload: eventData(this.task.slua.event, this.task.slua.payload) }
        copy.sluaAsleep = true
        copy.task = {
          run: copy.runHandler(slua.event, () => {
            copy.sluaAsleep = false
            return copy.sluaRun(carryOn())
          }, slua.payload),
          ...this.sleepIn(copy, this.task),
          slua,
        }
      }
    } else {
      // The second run of a sleeping handler has set them, and its locals may hold the same lists.
      if (!lsl) copy.globals.restore(this.globalValues())
      copy.state.currentState = this.state.currentState
    }
    copy.state.memory.limit = this.state.memory.limit
    // The adopted VM holds the original's limit; the copy enforces its own setting.
    if (this.slua) copy.slua!.setMemoryLimit(copy.state.memory.limit)
    copy.started = this.started
    // A take keeps a touch_start's spin, as a detach does.
    const task = opts.taken ? this.carriedTask() : this.task
    // A take carries the click a touch_start that only slept runs for, as a detach does.
    const ownClick = task !== this.task && task ? heldAsBegan(this, task.startedAt) : undefined
    // A saved object keeps the mark for every rez. A rezzed one has used it up.
    copy.unseated = !!opts.unseated || (this.unseated && !this.linkset.world)
    copy.crashed = this.crashed
    copy.crashedRunning = this.crashedRunning
    copy.stoppedCrashed = this.stoppedCrashed
    copy.rezzedCrashed = this.rezzedCrashed
    copy.stuck = this.stuck
    // A default seed comes from the copy's own prim key, read once the copy is rezzed with it.
    if (this.options.randomSeed !== undefined) {
      Object.assign(copy.state.random, this.state.random)
      Object.assign(copy.sluaSeeds, this.sluaSeeds)
    }
    // Rezzing under a new non-null owner clears permissions and queues CHANGED_OWNER after on_rez.
    const from = this.linkset.owner.toLowerCase()
    const foreign = from !== NULL_KEY && host.linkset!.owner.toLowerCase() !== from
    // Saved objects keep the flag for each rez; rezzed ones consume it.
    copy.ownerChangedAtRez = foreign || (this.ownerChangedAtRez && !this.linkset.world)
    if (!foreign) {
      copy.state.permissions.granted = this.state.permissions.granted
      copy.state.permissions.agent = this.state.permissions.agent
      // Controls survive copy unless the avatar sits on or wears the original.
      copy.state.controls.taken = this.state.controls.taken
      const agent = this.state.permissions.agent.toLowerCase()
      if (this.linkset.world?.avatars.some(a => a.key.toLowerCase() === agent && a.sittingOn?.linkset === this.linkset)) copy.releaseSeat()
      else if (this.clockView.inInventory || this.linkset.attachment) copy.dropSeatPermissions()
    }
    copy.state.listens.push(...structuredClone(this.state.listens))
    copy.state.listenHandleCounter = this.state.listenHandleCounter
    copy.clockView.timerIntervalMs = this.clockView.timerIntervalMs
    // Exclude time spent in inventory while preserving overdue lag if stopped.
    const left = this.clockView.timerNextFireMs - this.clockView.stoppedAt
    copy.clockView.timerNextFireMs = copy.now + (this.running ? Math.max(0, left) : left)
    copy.clockView.timerFramesFromMs = this.running && left < 0 ? copy.now : this.clockView.timerFramesFromMs + copy.now - this.clockView.stoppedAt
    copy.clockView.timeReferenceMs = copy.now - (this.clockView.stoppedAt - this.clockView.timeReferenceMs)
    copy.clockView.minEventDelayMs = this.clockView.minEventDelayMs
    const how = { taken: !!opts.taken, spun: task?.spunUntil !== undefined }
    for (const feature of scriptFeatures) feature.copy(this, copy, how)
    for (const kind of ['move', 'look'] as const) {
      const request = host.linkset!.prims[0]!.targetMotion[kind]
      if (request?.owner.prim === this.host.key && request.owner.script === this.instanceId) request.owner = { prim: host.key, script: copy.instanceId }
    }
    // Release queued during an asleep handler is dropped across take/copy; carry remaining waiting events.
    const waiting = (opts.waiting ?? []).filter(e => e.target === this && cameUp(e) <= this.now && e.event !== '__reset')
    const merge = !!opts.unseated && waiting.length < MAX_PENDING_EVENTS
    for (const e of waiting) {
      if (e.event === 'control' && !(copy.state.permissions.granted & PERMISSION_TAKE_CONTROLS)) continue
      // Pending game_control releases from a sleeping handler never survive into the rezzed copy.
      if (e.event === 'game_control') continue
      // Unseating supplies a fresh CHANGED_LINK; strip CHANGED_LINK from any earlier stand change, and preserve busy touch isolation.
      const data = eventData(e.event, e.payload)
      const stand = merge && (e.event === 'changed' || e.event === '__unseated')
      if (stand) {
        data['changes'] = (data['changes'] as number) & ~CHANGED_LINK
        if (!data['changes']) continue
      }
      const carried = ownTouch(e, ownClick) ? { late: false, takesIn: false, behind: false } : carriedTouch(e, task, false, lostInSlua(this, e, task))
      // A land collision released from a sleep reads the prim's position wherever it runs.
      const land = e.land?.here && { land: { here: e.land.here } }
      copy.clockView.schedule(copy.now, stand ? 'changed' : e.event, data, !!carried || this.linkset.clock.heldBack(e, task?.startedAt), { carried, busy: keepsBusy(e, task), rezzes: e.rezzes, ...land })
    }
    if (reset) copy.resetIntoInventory()
    return copy
  }

  /**
   * Queue rez lifecycle events after restoring the inventory script's saved data. With `held`,
   * the events already queued for the script wait behind them, as a scripts-only rez hold leaves them.
   */
  queueRez(held = false): void {
    const detached = this.clockView.inInventory
    // Attached scripts clear game_control snapshot across detach/wear until the next game_control event.
    this.state.gameControlSnapshot = null
    this.inGameControl = false
    this.clearedGameControl = this.task?.slua?.payload
    if (detached) {
      // Input carried into a state without a game_control handler never fires across detach/wear.
      this.waitingGameControl = undefined
      this.dropSeatPermissions()
      this.state.detectedStack.forEach((context, i, stack) => {
        if (isTouch(context.event)) stack[i] = { ...context, entries: throughInventory(context.event, context.entries) }
      })
    }
    const unseated = this.unseated
    this.unseated = false
    const ownerChanged = this.ownerChangedAtRez
    this.ownerChangedAtRez = false
    // Crashed LSL scripts revive on rez (unless stopped and started while crashed, which stays halted);
    // SLua scripts remain crashed and re-emit the error.
    if (this.crashed && this.slua) {
      this.sayCrash()
      this.rezzedCrashed = true
    }
    if (this.crashed && !this.slua && this.stoppedCrashed) this.stuck = 'down'
    const revived = this.crashed && !this.slua && !this.stuck
    if (revived) {
      this.parkedEvents.length = 0
      this.isRunning = true
      this.crashed = false
      this.started = true
      if (!this.clockView.inInventory) this.clockView.schedule(this.now, 'state_entry')
    }
    const detachedInHandler = this.detachedInHandler
    this.detachedInHandler = false
    // Carried handler running at detach finishing in llResetScript drops wear's on_rez, chat, and attach.
    if (this.resetPastWear) {
      this.resetPastWear = false
      this.quietAttach = true
      this.rezQueued = true
      this.queuePastWearChanges()
      return
    }
    if (!this.running) return
    // Carried events from an interrupted handler run after on_rez; if 64 already wait, on_rez itself is dropped.
    const clock = this.linkset.clock
    held ||= !!this.task || detachedInHandler
    const before = detached ? this.carriedTask() : this.task
    if (detached && before && this.handlerEvent === 'touch_start' && (before.spunUntil !== undefined || touchStartCarried(this, before.startedAt))) touchStartSpun(this, before.startedAt)
    if (before?.spunUntil !== undefined) {
      const { spunUntil: _, ...task } = before
      this.task = task
    }
    const waiting = held ? clock.pendingEvents().filter(e => e.target === this) : []
    if (held) clock.purgeTarget(this)
    const room = MAX_PENDING_EVENTS - waiting.length
    for (const e of waiting) if (e.event === 'state_entry') clock.schedule(this, this.now, e.event, e.payload)
    if (!this.started) {
      this.started = true
      for (const feature of scriptFeatures) feature.begin(this)
      this.clockView.schedule(this.now, 'state_entry')
    }
    // Re-rezzes inside an earlier sleep preserve the original on_rez order ahead of the new on_rez.
    const rezzed = waiting.some(e => e.event === 'on_rez')
    if (room > 0 && !rezzed) this.clockView.schedule(this.now, 'on_rez', { start_param: this.startParameter })
    if (revived && !this.clockView.inInventory) this.clockView.catchUpTimer(false)
    if (revived && room > 0 && !this.clockView.inInventory) {
      // Revived scripts rezzed by another object anchor timers and sensors at on_rez (after state_entry +1 frame).
      this.startsAtRez = true
      holdOwedSensor(this)
    }
    // A detach and wear carries the ended click a touch_start runs for as if the handler had spun.
    const endedClick = detached && !!before && before.spunUntil === undefined && runsForEndedClick(this) ? before.startedAt : undefined
    // It carries the click a touch_start that spun runs for the same way, wherever that click came up.
    const ownClick = detached && before?.spunUntil !== undefined && this.handlerEvent === 'touch_start' ? heldAsBegan(this, before.startedAt) : undefined
    for (const e of waiting) {
      if (e.event === 'state_entry') continue
      const detected = e.payload['detected']
      const payload = detached && isTouch(e.event) && Array.isArray(detected)
        ? { ...e.payload, detected: throughInventory(e.event, detected) } : e.payload
      const at = Math.max(e.at, this.now)
      const ended = endedClick !== undefined && isTouch(e.event) && !e.touch?.again && cameUp(e) <= endedClick || ownTouch(e, ownClick)
      const carried = e.at > this.now ? undefined
        : ended ? { late: false, takesIn: false, behind: false, detached }
        : carriedTouch(e, before, detached, lostInSlua(this, e, before))
      clock.schedule(this, at, e.event, payload, e.at <= this.now ? !!carried || clock.heldBack(e, this.task?.startedAt) : undefined, at, { carried, busy: keepsBusy(e, before), rezzes: before && e.at <= this.now ? (e.rezzes ?? 0) + 1 : undefined, ...marksOf(e) })
    }
    if (room > 0 && rezzed) this.clockView.schedule(this.now, 'on_rez', { start_param: this.startParameter })
    // Seated copies raise CHANGED_LINK after on_rez (coalescing repeated takes and combining with CHANGED_OWNER).
    const changes = (ownerChanged ? CHANGED_OWNER : 0) | (unseated ? CHANGED_LINK : 0)
    if (unseated) this.clockView.schedule(this.now, '__unseated', { changes })
    else if (ownerChanged) this.clockView.schedule(this.now, '__ownerChanged', { changes })
    this.rezQueued = true
    this.queuePastWearChanges()
  }

  /** The running handler as the first detach or take carries it: a touch_start that only slept as if it spun until it began. */
  private carriedTask() {
    const task = this.task
    const sleptOnly = !!task && task.spunUntil === undefined && this.handlerEvent === 'touch_start' && !runsForEndedClick(this) && !touchStartCarried(this, task.startedAt)
    return sleptOnly ? { ...task, spunUntil: task.startedAt } : task
  }

  private queuePastWearChanges(): void {
    if (this.pastWearChanges.length) this.clockView.schedule(this.now, '__scriptState')
  }

  /** Apply the changes the rest of a handler made to siblings, in order, once worn or rezzed again. */
  applyPastWearChanges(): void {
    const changes = this.pastWearChanges.splice(0)
    for (const name of new Set(changes.map(c => c.name))) {
      const target = this.host.findScript(name)
      if (!target) continue
      const ops = changes.filter(c => c.name === name)
      // Queued behind the events and the handler the script it changes already has.
      if (target.running) target.clockView.schedule(this.now, '__running', { ops })
      else target.applyHeldChanges(ops)
    }
  }

  /** Each change is judged as it applies: a reset of a script stopped by then does nothing. */
  private applyHeldChanges(ops: ReadonlyArray<{ running?: boolean; reset?: true }>): void {
    for (const op of ops) {
      if (this.dead) return
      if (this.crashed) {
        if (op.reset) this.resetCrashed(false)
        else this.running = op.running!
      } else if (op.reset) {
        if (this.running) this.restart()
      } else this.running = op.running!
    }
  }

  private boot(runEntry = true): boolean {
    this.started = true
    this.waiting = false
    for (const feature of scriptFeatures) feature.begin(this)
    if (this.slua) {
      this.beginSluaMain()
      return true
    }
    if (!runEntry) return false
    const entry = this.handlersByState.get(this.state.currentState)?.get('state_entry')
    if (!entry) return false
    this.begin(entry, [], {})
    return true
  }

  /**
   * Reset the script as if `llResetScript` had been called: clear globals,
   * reseed them from the AST initializers, return to the default state,
   * cancel timers, and run state_entry. Used internally when llResetScript
   * is invoked from inside a handler; tests can also call it directly, as
   * the owner's Reset does. A sleeping handler is abandoned, a stopped
   * script stays stopped, and a crashed one runs again if it is set running.
   */
  reset(): void {
    if (this.crashed && !this.dead) this.resetCrashed(true)
    else {
      this.restart()
      // Stopped: state_entry waits for the start.
      if (!this.running) this.queueStart()
    }
    this.linkset.settle([this])
  }

  /**
   * Stopped scripts entering inventory come back reset with `state_entry` queued for start
   * (stopped crashed scripts reset silently without re-reporting SLua errors).
   */
  resetIntoInventory(): void {
    if (this.running || this.dead || (this.crashed && this.crashedRunning)) return
    // The new SLua VM takes its limit from the state when restart() builds it.
    if (this.slua) this.state.memory.limit = SLUA_MEMORY_LIMIT
    this.restart()
    this.clearCrash()
    this.queueStart()
  }

  /** Save the script again, as the owner does: a stuck script runs again too. */
  recompile(): void {
    this.stuck = undefined
    this.reset()
  }

  /**
   * A reset of a crashed script. Set running, it reads as running at once and starts over with
   * state_entry as its next event, holding nothing it held or had waiting. Stopped, the owner's
   * Reset leaves it reset and waiting for its start, and llResetOtherScript does nothing.
   */
  resetCrashed(byOwner: boolean): void {
    if (this.stuck) {
      this.stuck = 'reset'
      return
    }
    if (!this.crashedRunning && !byOwner) return
    const running = this.crashedRunning
    this.restart()
    this.clearCrash()
    if (running) this.running = true
    this.queueStart()
  }

  private clearCrash(): void {
    this.crashed = false
    this.crashedRunning = false
    this.stoppedCrashed = false
    this.rezzedCrashed = false
    this.stuck = undefined
  }

  /**
   * Whether the copy Viewer Duplicate makes runs: crashed LSL scripts run if their Running box
   * was checked; crashed SLua scripts run only if stopped/started or re-rezzed since the crash.
   */
  get runsWhenDuplicated(): boolean {
    if (!this.crashed) return this.running
    return this.crashedRunning && (!this.slua || this.stoppedCrashed || this.rezzedCrashed)
  }

  /** What llGetScriptState reads: a stuck script that was reset reads its Running checkbox. */
  get readsRunning(): boolean {
    return this.isRunning || (this.stuck === 'reset' && this.crashedRunning)
  }

  private restart(): void {
    this.abandon()
    this.state.memory.releaseStack()
    if (!this.slua) this.state.memory.resetLimit()
    if (this.slua) {
      // An SLua reset discards the VM and runs the script from the top again.
      const old = this.slua
      const engine = this.newSluaEngine()
      if (this.state.coverage instanceof SluaCoverage) {
        this.state.coverage.retire(old)
        this.state.coverage.attach(engine)
      }
    }
    this.globals.clear()
    try {
      initGlobals(this.globals, this.ast.globals, this.checksRuleLists)
    } catch (e) {
      if (e instanceof RuntimeError) this.crash(e)
      throw e
    }
    this.state.currentState = 'default'
    this.state.lifecycle.dead = false
    this.state.lifecycle.dying = false
    this.state.lifecycle.removed = false
    this.state.listens.length = 0
    this.state.urls.length = 0
    this.state.permissions.granted = 0
    this.state.permissions.agent = NULL_KEY
    // A dialog raised before the reset stays on screen, and is honoured if the script asks again.
    this.endWait('the script was reset')
    for (const r of this.state.experienceRequests) r.answered = true
    this.state.controls.taken = null
    for (const feature of scriptFeatures) feature.reset(this)
    resetTargetMotion(this)
    this.clockView.resetTimer()
    this.clockView.setMinEventDelay(0)
    this.startParameter = 0
    this.clockView.resetReference()
    this.clockView.restarted()
    // A held running-state change, from a sibling or for one, outlives the script's own events.
    this.linkset.clock.landContactRestarted(this, true)
    this.linkset.clock.purgeTarget(this, Infinity, ['__running', '__scriptState'])
    for (let i = this.parkedEvents.length - 1; i >= 0; i--) if (!HELD_CONTROL.has(this.parkedEvents[i]!.event)) this.parkedEvents.splice(i, 1)
    this.waitingGameControl = undefined
    this.started = false
    // Returning to default counts as a state entry. The constructor records
    // the first one; runHandler records each `state foo;` transition. A
    // reset never goes through runHandler's StateChangeSignal path (default
    // → default raises no signal), so credit it explicitly here.
    if (this.state.coverage) this.state.coverage.hitState('default')
    // Per LSL: if the script is stopped, reset just clears state — no
    // state_entry runs until it's restarted.
    // A handler still running stops at its next call, and state_entry runs after it.
    if (this.handling) this.state.lifecycle.reset = true
    if (!this.running) return
    if (this.handling) this.queueStart()
    else this.boot()
  }

  /**
   * Internal: invoked by `Linkset.drainQueue` to deliver one queued event.
   * The synthetic `__reset` event triggers a sibling-initiated reset
   * (scheduled by `llResetOtherScript`).
   */
  deliver(event: string, payload: Record<string, unknown>, { land, damage }: EventMarks = {}): void {
    if (this.state.lifecycle.dead) return
    if (event === '__reset') {
      this.restart()
      // Stopped since the reset was asked for: state_entry waits for the start.
      if (!this.running) this.queueStart()
      return
    }
    if (event === '__scriptState') {
      this.applyPastWearChanges()
      return
    }
    if (event === '__running') {
      this.applyHeldChanges(payload['ops'] as Array<{ running?: boolean; reset?: true }>)
      return
    }
    if (event === 'on_rez' && this.startsAtRez) {
      this.startsAtRez = false
      this.clockView.startedNow()
      runMissedSensor(this)
    }
    if (event === '__unseated' || event === '__ownerChanged') {
      // Queued behind on_rez. A wear queues attach next, and the changed event comes after that.
      if (this.linkset.clock.hasPending(this, 'attach')) {
        this.clockView.schedule(this.now, 'changed', payload)
        return
      }
      event = 'changed'
    }
    // Land collisions released from a sleep read where the prim is when they run.
    if (land?.here) payload = { ...payload, pos: this.host.regionPosition() }
    const engine = this.slua
    if (engine) {
      if (event === 'state_entry') {
        // Only the start (or a reset) runs the script's top level.
        if (!engine.started) this.beginSluaMain()
        return
      }
      if (!engine.handles(event)) return
    }
    const handler = engine ? undefined : this.handlersByState.get(this.state.currentState)?.get(event)
    if (!engine && !handler) return
    if (DELAYED_EVENTS.has(event)) this.clockView.delayedEventRan()
    this.clockView.touchDelivered(event)
    const args = bindPayload(event, payload)
    if (engine) {
      this.step({ run: this.runHandler(event, () => this.sluaRun(engine.dispatch(event, args)), payload, damage), startedAt: this.now, wakeAt: 0, slua: { event, payload } })
    } else this.begin(handler!, args, payload, damage)
  }

  /** Whether the script handles `event` now: a handler in the current LSL state, or an SLua LLEvents handler. */
  handles(event: string): boolean {
    // Until it starts, an SLua script's state_entry is its top level.
    if (this.slua) return event === 'state_entry' ? !this.slua.started : this.slua.handles(event)
    return this.handlersByState.get(this.state.currentState)!.has(event)
  }

  /** Virtual time a sleeping handler wakes at, or undefined when the script is idle. */
  get wakeAt(): number | undefined {
    return this.task?.wakeAt
  }

  /** Whether the handler is busy, as a loop that never sleeps is: until `wakeAt`, or running on after a busy call. */
  get busy(): boolean {
    return this.task?.busy === true || this.busyRun
  }

  private busyRun = false

  /**
   * Whether the running handler has been busy since `at` (scripts taken or detached while
   * sleeping after a busy spell return without prior spin history).
   */
  spunSince(at: number): boolean {
    return this.busy || (this.task?.spunUntil ?? -Infinity) > at
  }

  /** Virtual time the running handler began at, or undefined when the script is idle. */
  get handlerStartedAt(): number | undefined {
    return this.task?.startedAt
  }

  /** Whether SLua loses the touch of the new click of the touch_start that began at `started`, as it wakes. */
  losesNewClickTouch(started: number) {
    return losesNewClickTouch(this, started)
  }

  /** The event whose handler is running, or undefined when the script is idle. */
  get handlerEvent(): string | undefined {
    return this.task?.slua?.event ?? (this.task?.lsl && this.chainEvent)
  }

  /** The LSL handler running in the current chain: a state change runs state_exit and state_entry in it. */
  private chainEvent: string | undefined

  /** Whether the running handler has gone on past the instant it began, after a sleep or a busy spell. */
  get handlerWentOn(): boolean {
    const startedAt = this.stepping?.startedAt
    return startedAt !== undefined && startedAt < this.now
  }

  /** The task whose handler is running now. */
  private stepping: Task | null = null

  /** Virtual time the handler running now began at, or undefined outside a handler. */
  get runningSince(): number | undefined {
    return this.stepping?.startedAt
  }

  /** Shift wake/start timestamps forward so sleeps do not tick down while worn objects sit in inventory. */
  postponeWake(since: number): void {
    if (this.task) this.delayTask(this.now - Math.max(since, this.task.startedAt))
  }

  /** Stand still for `ms` from now, as crossing a border does: llGetTime, the timer and a sleep all come `ms` later. */
  pauseFor(ms: number): void {
    this.clockView.pauseFor(ms)
    if (this.task) this.delayTask(ms)
  }

  private delayTask(ms: number): void {
    const task = this.task!
    handlerMoved(this, task.startedAt, task.startedAt + ms)
    this.task = { ...task, startedAt: task.startedAt + ms, wakeAt: task.wakeAt + ms }
  }

  /** Rebase handler task timing onto `copy`'s clock; sleeps and `llGetTime()` pause while in inventory while busy loops stay busy. */
  private sleepIn(copy: Script, task: Task): Pick<Task, 'startedAt' | 'wakeAt' | 'busy'> {
    const now = Math.max(this.clockView.stoppedAt, task.startedAt)
    return { startedAt: copy.now - (now - task.startedAt), wakeAt: copy.now + Math.max(0, task.wakeAt - now), ...(task.busy && { busy: true }) }
  }

  /** Internal: invoked by `Linkset.drainQueue` when a sleeping handler's wake time comes. */
  wake(): void {
    const task = this.task
    if (!task) return
    this.task = null
    if (!task.busy) {
      this.clockView.sleptUntilMs = this.now
      this.clockView.sleptIn = task.slua?.event ?? task.lsl?.handler.name
    }
    // Touches arriving during sleep run ahead of link messages and changed events raised after wake in LSL and SLua.
    this.step(task, task.busy ? undefined : new Set(this.linkset.clock.pendingEvents()))
  }

  /** What the globals hold, in the order they are declared. */
  private globalValues(): ReadonlyArray<EvalResult> {
    return this.ast.globals.map(g => this.globals.get(g.name))
  }

  private begin(handler: EventHandler, args: ReadonlyArray<EvalResult>, payload: Record<string, unknown>, damage?: DamageDelivery): void {
    const lsl: LslRun = {
      handler, args, payload,
      state: this.state.currentState,
      globals: this.globalValues(),
      sets: [],
      journal: { names: [], results: [], replayed: 0 },
    }
    this.step({ run: this.runHandler(handler.name, () => this.runHandlerChain(handler, args, lsl.journal), payload, damage), startedAt: this.now, wakeAt: 0, lsl })
  }

  /**
   * Give `copy` the handler this script is asleep in, asleep at the same place. The copy runs
   * the handler again from the state it started in, taking each builtin's result from the
   * journal instead of calling it, so nothing is said or done twice, and setting what a test set
   * at the same places.
   */
  private carrySleepingHandler(copy: Script, task: Task & { lsl: LslRun }): void {
    const { handler, args, state, globals, sets, journal } = task.lsl
    // The copy gets the event's data as it reads after inventory, and no part in the original's delivery.
    const payload = eventData(handler.name, task.lsl.payload)
    copy.globals.restore(globals)
    copy.state.currentState = state
    const lsl: LslRun = { ...task.lsl, payload, sets: [], journal: { names: [...journal.names], results: [...journal.results], replayed: 0 } }
    lsl.journal.passed = (call) => {
      for (let set = sets[lsl.sets.length]; set && set.call <= call; set = sets[lsl.sets.length]) {
        copy.globals.set(set.name, set.value)
        lsl.sets.push(set)
      }
    }
    const run = copy.runHandler(handler.name, () => copy.runHandlerChain(handler, args, lsl.journal), payload)
    // Only a list of the script's that a test changed in place can end the second run early.
    if (run.next().done || lsl.journal.replayed < lsl.journal.results.length) {
      throw new Error('cannot copy the sleeping handler: a second run does not reach its sleep')
    }
    lsl.journal.passed = undefined
    copy.task = { run, lsl, ...this.sleepIn(copy, task) }
  }

  /** `queued`, for a handler that wakes from a sleep: the queue as it was at the wake. */
  private step(task: Task, queued?: ReadonlySet<QueuedEvent>): void {
    this.resumedAt = this.now
    this.quietAttach = false
    let r: IteratorResult<Suspension, boolean>
    const outer = this.handling
    const outerBusy = this.busyRun
    const outerTask = this.stepping
    this.handling = true
    this.busyRun = task.busy === true
    this.stepping = task
    const clock = this.linkset.clock
    clock.handlersRunning++
    try {
      r = task.run.next()
    } catch (e) {
      this.finish(task, queued)
      throw e
    } finally {
      clock.handlersRunning--
      this.handling = outer
      this.busyRun = outerBusy
      this.stepping = outerTask
      if (!outer) this.state.lifecycle.reset = false
    }
    if (!r.done) {
      this.task = { ...task, wakeAt: r.value.until, busy: r.value.busy === true, ...(r.value.busy && { spunUntil: r.value.until }) }
      this.linkset.clock.releaseAtWake(this, task.startedAt, queued)
      return
    }
    this.finish(task, queued)
    // The last handler of a state change chain is the one that ended.
    this.clockView.handlerEnded(task.slua?.event ?? this.chainEvent ?? task.lsl?.handler.name ?? 'state_entry')
    this.clockView.finishHandler(r.value)
    if (r.value) {
      if (this.detachedInHandler && this.clockView.inInventory) this.resetPastWear = true
      this.restart()
    }
  }

  private finish(task: Task, queued?: ReadonlySet<QueuedEvent>): void {
    if (this.now === task.startedAt) return
    this.clockView.busyUntilMs = this.now
    this.linkset.clock.requeue(this, task.startedAt, queued, task.spunUntil)
    if ((task.slua?.event ?? task.lsl?.handler.name) === 'touch') touchHandlerEnded(this)
  }

  private abandon(): void {
    const task = this.task
    this.task = null
    task?.run.return(false)
  }

  /**
   * Run a handler and process any state-change signal it raises.
   *
   * LSL semantics: when a handler executes `state foo;`, control leaves the
   * handler immediately, the current state's `state_exit` fires, the state
   * changes, then the new state's `state_entry` fires. We mirror that here
   * with a small loop so that a `state_exit` or `state_entry` that itself
   * does `state foo;` continues the chain correctly.
   */
  private *runHandler(
    event: string,
    body: () => Generator<Suspension, boolean, unknown>,
    payload: Record<string, unknown>,
    damage?: DamageDelivery,
  ): Generator<Suspension, boolean, unknown> {
    // Outside game_control (including after state changes or reset), accessors return the last event's snapshot.
    const values = payload['gameControlSnapshot'] as GameControlSnapshot | undefined
    const gameControl = event === 'game_control' && values !== undefined && payload !== this.clearedGameControl
    if (gameControl) {
      this.state.gameControlSnapshot = values
      this.inGameControl = true
      this.gameControlSince = this.now
    }
    enterDamageEvent(damage)
    const detected = payload['detected']
    const pushed = Array.isArray(detected) && detected.length > 0
    if (pushed) this.state.detectedStack.push({
      entries: detected as ReadonlyArray<DetectedEntry>, event,
    })
    if (pushed && event === 'touch') touchDelivered(this, detected as ReadonlyArray<DetectedEntry>)
    try {
      this.state.memory.startEvent()
      return yield* body()
    } catch (e) {
      if (!(e instanceof RuntimeError)) throw e
      this.crash(e)
      // A crash a mock raised with ScriptError is the script's, not the test's.
      if (e instanceof ScriptError || e.cause instanceof ScriptError) return false
      throw e
    } finally {
      if (pushed) this.state.detectedStack.pop()
      if (gameControl) this.inGameControl = false
      leaveDamageEvent(damage)
    }
  }

  /** Returns true when the chain ended in llResetScript. */
  private *runHandlerChain(
    handler: EventHandler,
    args: ReadonlyArray<EvalResult>,
    journal: Journal,
  ): Generator<Suspension, boolean, unknown> {
    const ctx = {
      state: this.state,
      mocks: this.mocks,
      globals: this.globals,
      userFunctions: this.userFunctions,
      functions: this.functions,
      invalidPrograms: this.invalidPrograms,
      script: this,
      prim: this.host,
      journal,
    }
    let pending: { handler: EventHandler; args: ReadonlyArray<EvalResult> } | null = {
      handler,
      args,
    }
    while (pending && !this.state.lifecycle.dead) {
      const { handler: h, args: a } = pending
      pending = null
      this.chainEvent = h.name
      try {
        yield* execHandler(ctx, h, a)
      } catch (e) {
        if (e instanceof ResetScriptSignal) return true
        if (e instanceof HaltSignal) return false
        if (!(e instanceof StateChangeSignal)) throw e
        // state_exit and state_entry run outside the game_control handler that changed state.
        const fromGameControl = this.inGameControl
        this.inGameControl = false
        // Sibling scripts' final_damage runs 2 frames (~46 ms) before state_exit when leaving on_damage.
        if (this.clearDamageAdjustment()) yield* pause(journal, this.now + 2 * SIM_FRAME_MS)
        if (this.state.lifecycle.removed) return false
        const target = e.target
        if (target === this.state.currentState || this.state.lifecycle.dead) continue
        const exit = this.handlersByState.get(this.state.currentState)?.get('state_exit')
        if (exit) {
          this.chainEvent = 'state_exit'
          try {
            yield* execHandler(ctx, exit, [])
          } catch (e2) {
            if (e2 instanceof HaltSignal) return false
            if (e2 instanceof StateChangeSignal) {
              // Discard further changes inside state_exit per LSL convention.
            } else {
              throw e2
            }
          }
        }
        if (!this.handlersByState.has(target)) {
          throw new Error(`unknown state '${target}' in state change`)
        }
        for (const feature of scriptFeatures) feature.stateChange(this)
        this.state.listens.length = 0
        // Waiting game_control input carried across state changes runs after the target state's state_entry;
        // input waiting behind other handlers (e.g. listen) is dropped on state change.
        const input = fromGameControl ? this.linkset.clock.takeDue(this, 'game_control', e => e.payload['heldFor'] === this.gameControlSince).at(-1)?.payload : undefined
        if (input) this.waitingGameControl = input
        this.linkset.clock.landContactRestarted(this, false)
        this.linkset.clock.purgeTarget(this, this.now, ['__reset', '__running', '__scriptState'])
        this.state.currentState = target
        const waiting = this.waitingGameControl
        if (waiting && this.handlersByState.get(target)?.has('game_control')) {
          const { granted, agent } = this.state.permissions
          if (granted & PERMISSION_GAME_CONTROL && agent.toLowerCase() === waiting['id']) this.clockView.schedule(this.now, 'game_control', waiting)
          this.waitingGameControl = undefined
        }
        if (this.state.coverage) this.state.coverage.hitState(target)
        const entry = this.handlersByState.get(target)?.get('state_entry')
        if (entry) {
          pending = { handler: entry, args: [] }
        }
      }
    }
    return false
  }

  /** SLua's print: an owner-say, which RLV acts on as on ll.OwnerSay; tests also read it in `printed`. */
  private sluaPrint(text: string): void {
    this.printed.push(text)
    sayToOwner(this.state.chat, this.linkset, this.host, text)
  }

  /** A new SLua VM for this script, replacing any it had. */
  /** Report each rule constant the rule list an SLua `ll` call is written with reads as a value. */
  private checkSluaRuleList(call: SluaRuleListCall): void {
    const fn = `ll${call.fn}`
    const arg = ruleListArg(fn)
    const items = arg === undefined ? undefined : call.args[arg]
    if (!items) return
    const values = items.map((item) => (item === null ? undefined : 'c' in item ? own(CONSTANT_TABLE, item.c)?.value : 'n' in item ? item.n : ''))
    // As the call passes them: a whole number that fits an integer is one, any other number a float.
    const types = items.map((item): LslType | undefined =>
      item === null ? undefined : 'c' in item ? own(CONSTANT_TABLE, item.c)?.type
        : 'n' in item ? (Number.isInteger(item.n) && item.n === (item.n | 0) ? 'integer' : 'float') : 'string')
    const written = items.map((item) => (item !== null && 'c' in item ? { name: item.c, line: item.line } : undefined))
    this.reportSwallowedRules(fn, swallowedRules(fn, typedList(values as LslValue[], types), written), call)
  }

  private newSluaEngine(findRuleLists = false): SluaEngine {
    const engine = new SluaEngine(
      {
        call: (name, args, passed) => this.sluaCall(name, args, passed),
        now: () => this.now,
        clock: () => toMicroseconds(this.clockView.elapsedSeconds()),
        unixTime: () => this.clockView.unixMicros() / 1e6,
        // The tick falls due at the first microsecond the clock reads on or after the time asked for,
        // compared as doubles, as Luau compares its schedule with the clock.
        setTimer: (seconds) => {
          if (seconds <= 0) return this.clockView.setTimer(seconds)
          const now = this.clockView.elapsedSeconds()
          const due = toMicroseconds(now) + seconds
          const near = toMicroseconds(due)
          const tick = near >= due ? near : (Math.round(due * 1e6) + 1) / 1e6
          this.clockView.setTimer((tick - now) * 1000)
        },
        print: (text) => this.sluaPrint(text),
        faceTextureIsItem: (face) => faceTextureIsItem(this.host, face),
        mocked: (name) => name in this.mocks,
        unhandled: (event) => {
          if (!DROPPED_UNHANDLED.has(event)) return
          if (event === 'touch_end') stickDroppedClicks(this, this.linkset.clock.pendingEvents().filter((e) => e.target === this && e.event === event))
          this.linkset.clock.purgeEvent(this, event)
        },
      },
      this.state.filename,
      this.sluaSource!,
      this.options.coverage ?? false,
      this.memoryLimitSetting ? this.state.memory.limit : 0,
      findRuleLists,
    )
    this.slua = engine
    this.sluaUnseeded = true
    return engine
  }

  /** Run the SLua script from the top, as a script starts. */
  private beginSluaMain(): void {
    const engine = this.slua!
    this.step({ run: this.runHandler('state_entry', () => this.sluaRun(engine.start()), {}), startedAt: this.now, wakeAt: 0, slua: { event: 'state_entry', payload: {} } })
  }

  /** Run SLua code; true when it ended in llResetScript. */
  private *sluaRun(run: Generator<Suspension, void, unknown>): Generator<Suspension, boolean, unknown> {
    // Each start, reset and rez gives math.random a new sequence, seeded once the prim has its key.
    if (this.sluaUnseeded) {
      this.sluaUnseeded = false
      this.slua!.seedRandom(this.sluaSeeds.nextInt(2 ** 32))
    }
    try {
      yield* run
      return false
    } catch (e) {
      if (e instanceof ResetScriptSignal) return true
      if (e instanceof HaltSignal) return false
      throw e
    } finally {
      if (this.dead) this.retireSlua()
    }
  }

  /** Stop counting a dead script's VM, keeping what it counted. */
  private retireSlua(): void {
    if (this.state.coverage instanceof SluaCoverage) this.state.coverage.retire(this.slua!)
  }

  /** An `ll.*` call from SLua: the same builtin, mock or stub an LSL script would reach. */
  private sluaCall(name: string, args: LslValue[], passed: LslValue[]): { value: LslValue | undefined; delayMs: number | null; busyMs: number | null } {
    const spec = BUILTIN_SPECS[name as keyof typeof BUILTIN_SPECS] as BuiltinSpec
    // SLua's own ll.GetTime reads the script clock to the microsecond, without an LSL call; only a test's mock replaces it.
    if (name === 'llGetTime' && !this.mocks[name]) return { value: toMicroseconds(this.clockView.elapsedSeconds()), delayMs: null, busyMs: null }
    // SLua passes floats to LSL functions as 32-bit floats.
    const lslArgs = args.map((a, i) => (spec.params[i]?.type === 'float' ? toFloat32Value(a, 'float') : a))
    const sluaOwn = this.sluaOwnBuiltin(name, lslArgs)
    const originals = sluaOwn && { [name]: sluaOwn }
    const logged = this.state.calls.length
    let invoked: ReturnType<typeof invokeBuiltin>
    try {
      invoked = invokeBuiltin({ state: this.state, mocks: this.mocks, script: this, originals }, name, lslArgs)
    } finally {
      // The log keeps the script's own 1-based indexes; the builtin or mock got LSL's.
      const calls = this.state.calls
      if (passed !== args && calls.length > logged) {
        const entry = calls[calls.length - 1]!
        calls[calls.length - 1] = { ...entry, args: passed.map((a, i) => (a === args[i] ? lslArgs[i]! : a)) }
      }
    }
    const { result, delayMs, busyMs } = invoked
    if (name === 'llGetTime') return { value: result ?? 0, delayMs, busyMs }
    // SLua's own answer goes back to the script as SLua gave it.
    if (this.slua!.isOwnAnswer(result)) return { value: result, delayMs, busyMs }
    const value = spec.returnType === 'void' ? undefined : toFloat32Value(result ?? defaultEvalFor(spec.returnType as LslType).value, spec.returnType as LslType)
    return { value, delayMs, busyMs }
  }

  /** What SLua answers itself in place of rezless's builtin, for a mock's callOriginal or, for memory, any call. */
  private sluaOwnBuiltin(name: string, callArgs: LslValue[]): BuiltinImpl | undefined {
    if (name === 'llGetTime') return () => toMicroseconds(this.clockView.elapsedSeconds())
    // Called with the call's own arguments, SLua's function reads them as the script passed them.
    if (WRAPPED.has(name)) {
      const native = this.slua!.nativeCaller()
      return (_ctx, args) => native(args === callArgs ? undefined : args)
    }
    // Memory is the VM's own count, answered through the usual dispatch (logging, llDie, removal).
    return this.sluaMemoryBuiltin(name)
  }

  /** The VM-backed implementation of a memory builtin, or undefined for the rest. */
  private sluaMemoryBuiltin(name: string): BuiltinImpl | undefined {
    const engine = this.slua!
    switch (name) {
      case 'llGetUsedMemory':
        return () => engine.usedMemory()
      case 'llGetFreeMemory':
        return () => Math.max(0, this.state.memory.limit - engine.usedMemory())
      case 'llSetMemoryLimit':
        return (_ctx, args) => {
          const limit = args[0] as number
          if (limit < engine.usedMemory() || limit > SLUA_MEMORY_LIMIT) return 0
          this.state.memory.limit = limit
          engine.setMemoryLimit(limit)
          return 1
        }
      case 'llScriptProfiler':
        return (_ctx, args) => {
          engine.profileMemory(args[0] === PROFILE_SCRIPT_MEMORY)
          return undefined
        }
      case 'llGetSPMaxMemory':
        return () => engine.peakMemory()
      default:
        return undefined
    }
  }

  /** A copy keeps the setting it was loaded with; one made outside a world takes its new world's. */
  private copiedMemoryLimit() {
    return this.memoryLimitSetting === undefined ? {} : { memoryLimit: this.memoryLimitSetting }
  }

  /** A copy of this SLua script in `host` that has not run yet. */
  private freshSluaCopy(host: Prim): Script {
    const coverage = this.state.coverage instanceof SluaCoverage ? this.state.coverage : null
    // An instrumented VM when the original is covered, counting into the original's collector.
    const { coverageAs: _, ...options } = this.options
    const copy = Script.fromSlua(this.sluaSource!, { ...options, host, coverage: coverage !== null, ...this.copiedMemoryLimit() })
    if (coverage) {
      copy.state.coverage = coverage
      coverage.attach(copy.slua!)
    }
    copy.running = this.running && !this.dead
    copy.crashText = this.crashText
    copy.crashShown = this.crashShown
    return copy
  }

  get running(): boolean {
    return this.isRunning
  }

  /** The owner's Running checkbox, or llSetScriptState. A crashed script keeps the setting and stays down. */
  set running(value: boolean) {
    if (this.crashed) {
      if (!value) this.stoppedCrashed = true
      this.crashedRunning = value
      return
    }
    const starting = value && !this.isRunning, stopping = !value && this.isRunning
    this.isRunning = value
    if (stopping) {
      this.clockView.stopped()
      slackenTargetMotion(this, true)
    }
    if (starting) {
      slackenTargetMotion(this, false)
      this.resumeParked()
      // A detached object's timer waits for it to be worn again.
      if (!this.clockView.inInventory) this.clockView.catchUpTimer()
      for (const feature of resumeOrder()) feature.resume(this)
    }
  }

  /** Stop the script after a fatal run-time error, reporting it on DEBUG_CHANNEL. */
  private crash(error: RuntimeError): void {
    if (error.reported) return
    error.reported = true
    this.crashText = error.said
    this.crashShown = error.shown
    this.sayCrash()
    this.crashed = true
    this.crashedRunning = this.isRunning
    this.stoppedCrashed = false
    this.rezzedCrashed = false
    // A crashed script's move target never stops acting.
    if (this.isRunning) this.clockView.stopped()
    this.isRunning = false
  }

  private sayCrash(): void {
    const name = this.host.inventory.find((item) => item.script === this)?.name ?? this.scriptName
    const header = `${this.host.name} [script:${name}] Script run-time error`
    for (const [line, lineShown] of [[header, header], [this.crashText, this.crashShown]] as const) {
      const state = flood(this.host, this.state.clock.now)
      if (state === 'refused') continue
      const text = state === 'shuts' ? FLOOD : line
      const shown = state === 'shuts' ? FLOOD : lineShown
      this.state.chat.push({ channel: DEBUG_CHANNEL, text: ownerErrorText(this.host, shown), type: 'say', time: this.now })
      this.linkset.routeChat(this.host, 'say', DEBUG_CHANNEL, text)
    }
  }

  /**
   * Mark this script as dead and cancel its timer. Used by llDie to bring
   * down every script in the linkset. Idempotent.
   */
  markDead(): void {
    this.state.lifecycle.dead = true
    this.outdate('its object was taken or deleted, or the script was removed')
    this.state.urls.length = 0
    for (const feature of scriptFeatures) feature.remove(this)
    dropTargetMotion(this)
    this.clockView.cancelTimer()
    this.abandon()
    // Keep the dead VM's counts, but not the VM, once it stops running (llDie
    // lets the script carry on to its next ll call).
    if (this.slua && !this.slua.running) this.retireSlua()
  }

  /**
   * Queue again the events that were waiting when this script stopped.
   * Setting `running` to true already does this, so a test no longer needs
   * to call it; it stays for tests written before that.
   */
  resumeParked(): void {
    if (!this.running) return
    if (this.parkedEvents.length === 0) return
    const events = this.parkedEvents.splice(0, this.parkedEvents.length)
    if (events.some(e => e.event === 'state_entry')) for (const feature of scriptFeatures) feature.begin(this)
    this.linkset.clock.scheduleWaiting(this, events)
  }
}

/** What a detected list reads once its object has been through inventory. */
function throughInventory(event: string, detected: ReadonlyArray<DetectedEntry>): DetectedEntry[] {
  return isTouch(event) ? touchThroughInventory(detected) : detected.map(entry => ({ ...entry }))
}

/** Events an SLua script drops from its queue when its last LLEvents handler for them is removed. */
const DROPPED_UNHANDLED: ReadonlySet<string> = new Set(['linkset_data', 'link_message', 'touch_start', 'touch', 'touch_end'])

const isTouch = (event: string | undefined) => event === 'touch_start' || event === 'touch' || event === 'touch_end'

/** Touch event carried from a busy phase or spin across take/detach, if applicable. */
function carriedTouch(e: QueuedEvent, task: Task | null | undefined, detached: boolean, lost: boolean): Carried | undefined {
  if (e.carried) return e.carried
  if (!isTouch(e.event) || task?.spunUntil === undefined) return undefined
  const late = cameUp(e) > task.spunUntil
  if (late && !e.busy) return undefined
  return { late, takesIn: !!e.held && cameUp(e) > task.startedAt, behind: !!e.held, ...(detached && { detached }), ...(lost && { lost }) }
}

/** Whether `e` belongs to the click held as a carried handler began, by the avatars and release times in `own`. */
const ownTouch = (e: QueuedEvent, own: ReadonlyMap<string, number> | undefined) => {
  const detected = e.payload['detected']
  return !!own && isTouch(e.event) && !e.touch?.again && Array.isArray(detected) &&
    detected.some((d: DetectedEntry) => cameUp(e) <= (own.get(d.key.toLowerCase()) ?? -Infinity) + 1e-6)
}

/** SLua drops held-back `touch` events on odd inventory carry counts after a spin. */
const lostInSlua = (s: Script, e: QueuedEvent, task: Task | null | undefined) =>
  s.language === 'slua' && e.event === 'touch' && !!e.held && !!e.busy && task?.spunUntil !== undefined

/** Busy-held or pre-existing touch events do not absorb clicks from other avatars after carry. */
const keepsBusy = (e: QueuedEvent, task: Task | null | undefined) => isTouch(e.event) && (!!e.busy || !!task && cameUp(e) <= task.startedAt)

/** A copy of an event's payload as it reads after inventory. */
function eventData(event: string, payload: Record<string, unknown>): Record<string, unknown> {
  const detected = payload['detected']
  return { ...payload, ...(Array.isArray(detected) && { detected: throughInventory(event, detected) }) }
}

interface Task {
  readonly run: Generator<Suspension, boolean, unknown>
  readonly startedAt: number
  readonly wakeAt: number
  /** Busy computing until `wakeAt` rather than asleep. */
  readonly busy?: boolean
  /** When the handler's last busy part ended. */
  readonly spunUntil?: number
  /** For SLua code: the event it runs for and that event's payload, so a copy can carry it on. */
  readonly slua?: { readonly event: string; readonly payload: Record<string, unknown> }
  /** For an LSL handler: what a copy needs to run it again up to where it sleeps. */
  readonly lsl?: LslRun
}

interface LslRun {
  readonly handler: EventHandler
  readonly args: ReadonlyArray<EvalResult>
  readonly payload: Record<string, unknown>
  /** The state and the globals the handler started in. */
  readonly state: string
  readonly globals: ReadonlyArray<EvalResult>
  /** What a test set globals to since then, each with the number of the call that was running or asleep. */
  readonly sets: Array<{ readonly call: number; readonly name: string; readonly value: EvalResult }>
  readonly journal: Journal
}

function bindPayload(
  eventName: string,
  payload: Record<string, unknown>,
): EvalResult[] {
  const spec = own(EVENT_SPECS as Record<string, EventSpec>, eventName)
  if (!spec) return []
  const args: EvalResult[] = []
  for (const p of spec.params) {
    const v = payload[p.name]
    if (v === undefined) {
      args.push(defaultEvalFor(p.type as LslType))
    } else {
      // Each event brings a list or vector of its own, also when a test fires two with one array or object.
      args.push({ type: p.type as LslType, value: ownValue(v as LslValue) })
    }
  }
  return args
}

/** An empty report on `target`'s LSL source, to map an edited copy's hits onto. */
function lslCoverageAs(target: CoverageAs): CoverageReport {
  const { script, diagnostics } = parse(target.source, target.filename)
  const errors = diagnostics.filter((d) => d.severity === 'error')
  if (errors.length > 0) throw new LslParseError(errors)
  return new CoverageCollector(buildCoveragePlan(script, target.filename, target.source)).snapshot()
}

function indexHandlers(ast: Ast): Map<string, Map<string, EventHandler>> {
  const out = new Map<string, Map<string, EventHandler>>()
  for (const s of ast.states) {
    const map = new Map<string, EventHandler>()
    for (const h of s.handlers) {
      map.set(h.name, h)
    }
    out.set(s.name, map)
  }
  return out
}

function initGlobals(env: Env, globals: ReadonlyArray<GlobalVariable>, markConstants: boolean): void {
  for (const g of globals) {
    let init: EvalResult | undefined
    if (g.init) init = literalToEval(env, g.init)
    if (markConstants && init?.type === 'list' && g.init!.kind === 'ListLiteral') {
      const constants = writtenConstants(g.init!)
      if (constants) markWrittenConstants(init.value as ReadonlyArray<LslValue>, constants)
    }
    env.declare(g.name, g.typeName as LslType, init)
  }
}

/**
 * Evaluate a global initialiser. Identifiers resolve against `env`, which
 * holds the constants and every global declared so far.
 */
function literalToEval(
  env: Env,
  expr: import('@rezless/parser').Expression,
): EvalResult | undefined {
  switch (expr.kind) {
    case 'IntegerLiteral':
      return { type: 'integer', value: expr.value | 0 }
    case 'FloatLiteral':
      return { type: 'float', value: expr.value }
    case 'StringLiteral':
      return { type: 'string', value: expr.value }
    case 'Identifier':
      return lookupGlobal(env, expr.name)
    case 'VectorLiteral': {
      const x = literalToNumber(env, expr.x)
      const y = literalToNumber(env, expr.y)
      const z = literalToNumber(env, expr.z)
      if (x === null || y === null || z === null) return undefined
      return { type: 'vector', value: vec(x, y, z) }
    }
    case 'RotationLiteral': {
      const x = literalToNumber(env, expr.x)
      const y = literalToNumber(env, expr.y)
      const z = literalToNumber(env, expr.z)
      const s = literalToNumber(env, expr.s)
      if (x === null || y === null || z === null || s === null) return undefined
      return { type: 'rotation', value: rot(x, y, z, s) }
    }
    case 'ListLiteral': {
      const elems: LslValue[] = []
      const types: LslType[] = []
      for (const el of expr.elements) {
        const r = literalToEval(env, el)
        if (!r) return undefined
        elems.push(r.value)
        types.push(r.type)
      }
      return { type: 'list', value: startingList(typedList(elems, types)) }
    }
    case 'UnaryExpression': {
      const inner = literalToEval(env, expr.argument)
      if (!inner) return undefined
      if (expr.operator === '-' && inner.type === 'integer') {
        return { ...inner, value: -(inner.value as number) | 0 }
      }
      if (expr.operator === '-' && inner.type === 'float') {
        return { ...inner, value: -(inner.value as number) }
      }
      return inner
    }
    default:
      return undefined
  }
}

function literalToNumber(env: Env, expr: import('@rezless/parser').Expression): number | null {
  if (expr.kind === 'UnaryExpression' && expr.operator !== '-') return null
  const r = literalToEval(env, expr)
  return r && typeof r.value === 'number' ? r.value : null
}

function lookupGlobal(env: Env, name: string): EvalResult | undefined {
  try {
    return env.get(name)
  } catch {
    return undefined
  }
}

function deriveScriptName(filename: string | undefined): string {
  if (!filename) return 'script'
  const last = filename.split('/').pop() ?? filename
  return last.replace(/\.(lsl|luau?)$/i, '')
}

function inferType(v: LslValue): LslType {
  if (typeof v === 'number') {
    return Number.isInteger(v) ? 'integer' : 'float'
  }
  if (typeof v === 'string') return 'string'
  if (Array.isArray(v)) return 'list'
  if (v && typeof v === 'object' && 's' in v) return 'rotation'
  return 'vector'
}

/**
 * Construct a fresh Env with every LSL constant pre-declared. Cheap
 * enough at ~950 entries that we just rebuild it per Script instance —
 * this avoids any cross-script aliasing of constant slots.
 */
function buildConstantsEnv(): Env {
  const env = new Env(null)
  for (const [name, entry] of Object.entries(CONSTANT_TABLE)) {
    // The definitions list float constants such as PI with more digits than a 32-bit float holds.
    env.declare(name, entry.type as LslType, {
      type: entry.type as LslType,
      value: toFloat32Value(entry.value as LslValue, entry.type as LslType),
    })
  }
  return env
}

const SLUA_MEMORY_LIMIT = 131072
/** The (empty) LSL program an SLua script carries for the parts of Script that read one. */
const SLUA_PLACEHOLDER: Ast = parse('default {}', '<slua>').script
