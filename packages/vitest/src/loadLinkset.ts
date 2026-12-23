import {
  Script,
  Linkset,
  Prim,
  type ScriptOptions,
  type LinksetOptions,
  type PrimOptions,
  type InventoryItem,
  type Vector,
  type AutoGrantPermissions,
  type OutdatedDialogs,
  type Experience,
  makeInventoryItem,
  InventoryType,
} from '@rezless/vm'
import { createScript, languageWith, parseLslOrSlua, readCoverageAs, readSource } from './loadScript.js'
import type { CoverageAsInput } from './loadScript.js'

export interface InlineSource {
  /** Script source code as a string. */
  readonly source: string
  /** Optional virtual filename for diagnostics; defaults to "<inline>". */
  readonly filename?: string
}

export type ScriptSource = string | InlineSource

export interface ScriptInput extends Omit<ScriptOptions, 'source' | 'coverageAs'>, CoverageAsInput {
  /** Path or inline source. */
  readonly source: ScriptSource
  /** Inventory name override (defaults to scriptName / filename basename). */
  readonly name?: string
  /** 'slua' runs the source as SLua; default 'lsl', or 'slua' for a .lua / .luau filename. */
  readonly language?: 'lsl' | 'slua'
}

export interface PrimInput extends PrimOptions {
  /** Scripts hosted on this prim. */
  readonly scripts?: ReadonlyArray<ScriptInput>
  /** Non-script inventory items (notecards, textures, ...). */
  readonly inventory?: ReadonlyArray<InventoryItem>
  /** Named inventory objects described with the same prim/script fixture syntax. */
  readonly objects?: Readonly<Record<string, ObjectInput>>
}

export interface ObjectInput extends Omit<LinksetInput, 'world' | 'region' | 'owner' | 'startParameter' | 'startString'> {
  /**
   * Save the object as one taken from the world: its scripts have already run once, so a rez
   * runs only `on_rez`. What they logged in that first run is left out of the rezzed copy.
   */
  readonly started?: boolean
}

export interface LinksetInput extends LinksetOptions {
  readonly prims: ReadonlyArray<PrimInput>
  /** Region position of the root prim. */
  readonly position?: Vector
  /** Permission auto-grant rule inherited by scripts and inventory objects that don't set their own. */
  readonly autoGrantPermissions?: AutoGrantPermissions
  /** `outdatedDialogs` setting inherited by scripts and inventory objects that don't set their own. */
  readonly outdatedDialogs?: OutdatedDialogs
  /** Memory-limit setting inherited by scripts and inventory objects that don't set their own; overrides the world's. */
  readonly memoryLimit?: boolean
  /** Experience inherited by scripts in this linkset that don't set their own. */
  readonly experience?: Experience
  /**
   * Linkset Data in the store before any script runs, without a `linkset_data` event.
   * A string is an unprotected value; `{ value, password }` is a protected one.
   */
  readonly linksetData?: Readonly<Record<string, string | LinksetDataInput>>
}

export interface LinksetDataInput {
  readonly value: string
  readonly password?: string
}

export interface LoadedLinkset {
  readonly linkset: Linkset
  readonly prims: ReadonlyArray<Prim>
  /**
   * Flat name → Script lookup across all prims. A name used in more than one prim throws when read;
   * look it up in `scriptsByPrim` instead.
   */
  readonly scripts: Readonly<Record<string, Script>>
  /** Name → Script lookup for each prim, in link order. */
  readonly scriptsByPrim: ReadonlyArray<Readonly<Record<string, Script>>>
}

/** Settings a linkset passes to its scripts and inventory objects that don't set their own. */
interface Inherited {
  readonly autoGrantPermissions?: AutoGrantPermissions | undefined
  readonly outdatedDialogs?: OutdatedDialogs | undefined
  readonly memoryLimit?: boolean | undefined
}

async function buildScript(
  prim: Prim,
  input: ScriptInput,
  numbered = false,
  inherited: Inherited = {},
  linksetExp?: Experience,
): Promise<Script> {
  const {
    source: src,
    name: invName,
    language,
    functions,
    autoGrantPermissions: ownAutoGrant,
    outdatedDialogs: ownOutdated,
    experience: ownExperience,
    memoryLimit: ownMemoryLimit,
    coverageAs,
    ...rest
  } = input
  const { source, filename } = await readSource(src)
  const ast = parseLslOrSlua(source, filename, languageWith(language, typeof src === 'string' ? src : src.filename, coverageAs), functions)
  const autoGrantPermissions = ownAutoGrant ?? inherited.autoGrantPermissions
  const outdatedDialogs = ownOutdated ?? inherited.outdatedDialogs
  const experience = ownExperience ?? linksetExp
  const memoryLimit = ownMemoryLimit ?? inherited.memoryLimit
  const given = invName ?? rest.scriptName
  const inventoryName = numbered
    ? prim.freeInventoryName(given ?? filename.split('/').pop()!.replace(/\.(lsl|luau?)$/i, ''))
    : given
  if (numbered && !inventoryName) throw new Error('addScript: the script name has no ASCII characters')

  const s = createScript(ast, source, {
    ...rest,
    ...(await readCoverageAs(coverageAs)),
    filename,
    host: prim,
    ...(functions !== undefined ? { functions } : {}),
    ...(autoGrantPermissions !== undefined ? { autoGrantPermissions } : {}),
    ...(outdatedDialogs !== undefined ? { outdatedDialogs } : {}),
    ...(experience ? { experience } : {}),
    ...(memoryLimit !== undefined ? { memoryLimit } : {}),
    ...(inventoryName !== undefined ? { scriptName: inventoryName } : {}),
  })
  const item = prim.inventory.find((it) => it.script === s)
  if (item) item.name = s.scriptName
  return s
}

/**
 * Add a script to a prim as its owner does by dropping it in: existing scripts
 * receive `changed(CHANGED_INVENTORY)`, then the new script runs `state_entry`
 * unless `running` is false. Duplicate names get a number appended, and a script
 * deleted by a `changed` handler is returned dead.
 */
export async function addScript(prim: Prim, input: ScriptInput, opts: { running?: boolean } = {}): Promise<Script> {
  if (prim.linkset?.dead) throw new Error('addScript: the object no longer exists')
  const script = await buildScript(prim, input, true)
  prim.dropScript(script, opts)
  return script
}

const LINKSET_OPTION_KEYS = [
  'owner',
  'startUnixTime',
  'world',
  'region',
  'startParameter',
  'startString',
  'animesh',
] as const satisfies ReadonlyArray<keyof LinksetOptions>

/** Build a multi-prim, multi-script Linkset for tests; `scripts` keys by inventory name. */
export async function loadLinkset(input: LinksetInput): Promise<LoadedLinkset> {
  return build(input)
}

async function savedObject(definition: ObjectInput, holder: Prim, maker?: string, inherited: Inherited = {}) {
  const { started, ...input } = definition
  if (!started) return withMaker((await build(input, maker, inherited, undefined, holder)).linkset, maker)
  // A started object ran in the rezzer's region, beside the prim that holds it, under the owner who took it.
  const rezzer = holder.linkset!
  const { world, region } = rezzer
  const placed = {
    ...input,
    position: input.position ?? { ...holder.regionPosition() },
    ...(maker !== undefined && { owner: maker }),
    ...(world && { world }),
    ...(region !== undefined && { region }),
  }
  const object = withMaker((await build(placed, maker, inherited, rezzer)).linkset, maker)
  object.startAll()
  const taken = object.copy()
  object.remove()
  return taken
}

const LINKSET_DATA_BYTES = 131072
const PROTECTED_PAIR_BYTES = 32

function seedLinksetData(linkset: Linkset, data: Readonly<Record<string, string | LinksetDataInput>>) {
  let used = 0
  for (const [key, entry] of Object.entries(data)) {
    const { value, password = '' } = typeof entry === 'string' ? { value: entry } : entry
    if (key === '') throw new Error('loadLinkset: linksetData has an empty key')
    if (value === '') throw new Error(`loadLinkset: linksetData key '${key}' has an empty value`)
    used += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8') + (password === '' ? 0 : PROTECTED_PAIR_BYTES)
    if (used > LINKSET_DATA_BYTES) {
      throw new Error(`loadLinkset: linksetData key '${key}' does not fit in the ${LINKSET_DATA_BYTES}-byte store (${used - LINKSET_DATA_BYTES} bytes over)`)
    }
    linkset.linksetData.set(key, { value, password })
  }
}

function withMaker(object: Linkset, maker?: string) {
  if (maker !== undefined) for (const prim of object.prims) prim.madeBy ??= maker
  return object
}

async function build(
  input: LinksetInput,
  inheritedMaker?: string,
  inherited: Inherited = {},
  rezzer?: Linkset,
  holder?: Prim,
): Promise<LoadedLinkset> {
  const { prims: primInputs, position, autoGrantPermissions: ownAutoGrant, outdatedDialogs: ownOutdated, experience: linksetExp, memoryLimit: ownMemoryLimit } = input
  const linksetOpts: Record<string, unknown> = {}
  for (const key of LINKSET_OPTION_KEYS) {
    const value = input[key]
    if (value !== undefined) linksetOpts[key] = value
  }
  const maker = inheritedMaker ?? (linksetOpts['owner'] as string | undefined)
  const linksetInherited: Inherited = {
    autoGrantPermissions: ownAutoGrant ?? inherited.autoGrantPermissions,
    outdatedDialogs: ownOutdated ?? inherited.outdatedDialogs,
    memoryLimit: ownMemoryLimit ?? inherited.memoryLimit,
  }
  const linkset = new Linkset(linksetOpts as LinksetOptions, rezzer)
  seedLinksetData(linkset, input.linksetData ?? {})
  // Object.create(null) avoids prototype keys ('toString', 'constructor', …) tripping the duplicate checks.
  const scripts: Record<string, Script> = Object.create(null) as Record<string, Script>
  const scriptsByPrim: Record<string, Script>[] = []
  const shared = new Set<string>()
  const prims: Prim[] = []

  for (const primInput of primInputs) {
    const { scripts: scriptInputs, inventory, objects } = primInput
    const prim = new Prim(primInput)
    linkset.addPrim(prim)
    if (prims.length === 0 && position) prim.params.position = position
    prims.push(prim)
    for (const item of inventory ?? []) prim.placeInventory(item)

    for (const [name, definition] of Object.entries(objects ?? {})) {
      const object = await savedObject(definition, holder ?? prim, maker, linksetInherited)
      if (!object.prims.length) throw new Error(`loadLinkset: inventory object '${name}' has no prims`)
      prim.placeInventory(makeInventoryItem({ name, type: InventoryType.OBJECT, key: object.prims[0]!.key, object }))
    }

    const own: Record<string, Script> = Object.create(null) as Record<string, Script>
    scriptsByPrim.push(own)
    for (const sInput of scriptInputs ?? []) {
      const s = await buildScript(prim, sInput, false, linksetInherited, linksetExp)
      if (s.scriptName in own) {
        throw new Error(`loadLinkset: duplicate script name '${s.scriptName}' in one prim; a prim's inventory names are unique`)
      }
      own[s.scriptName] = s
      if (s.scriptName in scripts) shared.add(s.scriptName)
      else scripts[s.scriptName] = s
    }
  }
  for (const name of shared) {
    Object.defineProperty(scripts, name, {
      enumerable: true,
      get() {
        throw new Error(`loadLinkset: script name '${name}' is in more than one prim; read it from scriptsByPrim`)
      },
    })
  }
  return { linkset, prims, scripts, scriptsByPrim }
}
