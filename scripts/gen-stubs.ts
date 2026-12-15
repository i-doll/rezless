#!/usr/bin/env tsx
/**
 * Code generator: parses vendor/lsl_definitions.yaml and emits typed TS files for the VM.
 *
 * Outputs under packages/vm/src/generated/:
 *   - constants.ts       — every constant exported as a typed TS value
 *   - constants_table.ts — CONSTANT_TABLE keyed by name with LslType tags
 *   - functions.ts       — BUILTIN_SPECS metadata array for every function
 *   - events.ts          — EVENT_SPECS + EventPayloads mapped type for every event
 *   - rule-families.ts   — RULE_FAMILIES: the rule constants of each list a function reads as rules
 *
 * And under packages/parser/src/generated/:
 *   - event-names.ts — EVENT_NAMES set; event names are reserved words in LSL
 *
 * Source of truth: secondlife/lsl-definitions (MIT, vendored at vendor/lsl_definitions.yaml).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DEFS_PATH = resolve(ROOT, 'vendor/lsl_definitions.yaml')
const OUT_DIR = resolve(ROOT, 'packages/vm/src/generated')
const PARSER_OUT_DIR = resolve(ROOT, 'packages/parser/src/generated')

// ---- YAML loading ----

type RawArguments = Array<
  Record<
    string,
    { type: string; 'index-semantics'?: boolean; 'bool-semantics'?: boolean; 'slua-type'?: string; 'param-semantics'?: string }
  >
>

interface RawFunction {
  arguments?: RawArguments
  return?: string
  sleep?: number
  'mono-sleep'?: number
  deprecated?: unknown
  'god-mode'?: boolean
  'slua-removed'?: boolean
  'index-semantics'?: boolean
  'bool-semantics'?: boolean
}

interface RawEvent {
  arguments?: RawArguments
  'slua-removed'?: boolean
}

/**
 * Arguments the definitions mark as 1-based in SLua that Second Life takes 0-based. In-world:
 * ll.FindNotecardTextSync(nc, "o", 1, 0, {}) skips the first match, and a start of 0 returns them all.
 */
const SLUA_ZERO_BASED: Record<string, ReadonlyArray<string>> = { llFindNotecardTextSync: ['start'] }

/**
 * How SLua's `ll` table changes a function or event from LSL, as a TS object
 * literal, or '' when it doesn't: removed entirely, or an integer argument or
 * result that is a 0-based index (1-based in SLua) or a boolean. Boolean
 * arguments are listed for events only: a function takes a boolean for any
 * integer argument that isn't a 1-based index.
 */
function sluaLiteral(
  args: RawArguments | undefined,
  flags: { removed?: boolean; returnIndex?: boolean; returnBool?: boolean; event?: boolean; zeroBased?: ReadonlyArray<string> },
): string {
  const indexParams: number[] = []
  const boolParams: number[] = []
  const stringParams: number[] = []
  ;(args ?? []).flatMap((a) => Object.entries(a)).forEach(([name, p], i) => {
    if (p['index-semantics'] && !flags.zeroBased?.includes(name)) indexParams.push(i)
    if (flags.event && p['bool-semantics']) boolParams.push(i)
    // A key parameter SLua passes as a plain string (link_message's id).
    if (p.type === 'key' && p['slua-type'] === 'string') stringParams.push(i)
  })
  const parts: string[] = []
  if (flags.removed) parts.push('removed: true')
  if (flags.returnIndex) parts.push('returnIndex: true')
  if (flags.returnBool) parts.push('returnBool: true')
  if (indexParams.length) parts.push(`indexParams: [${indexParams.join(', ')}]`)
  if (boolParams.length) parts.push(`boolParams: [${boolParams.join(', ')}]`)
  if (stringParams.length) parts.push(`stringParams: [${stringParams.join(', ')}]`)
  return parts.length ? `, slua: { ${parts.join(', ')} }` : ''
}

interface RawConstant {
  type: string
  value?: string | number
  deprecated?: unknown
  'member-of'?: string[]
  private?: boolean
}

interface RawDefs {
  functions: Record<string, RawFunction>
  events: Record<string, RawEvent>
  constants: Record<string, RawConstant>
}

function loadDefs(): RawDefs {
  return parse(readFileSync(DEFS_PATH, 'utf8')) as RawDefs
}

function formatParams(list: ReadonlyArray<{ name: string; type: string }>): string {
  return list.map((p) => `{ name: ${JSON.stringify(p.name)}, type: ${JSON.stringify(p.type)} }`).join(', ')
}

function interpretLslEscapes(s: string): string {
  return s.replace(
    /\\(?:([ntr\\"])|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\})/g,
    (_m, esc: string | undefined, hex: string | undefined, uni: string | undefined) => {
      if (esc === 'n') return '\n'
      if (esc === 't') return '\t'
      if (esc === 'r') return '\r'
      if (esc) return esc
      if (hex) return String.fromCharCode(Number.parseInt(hex, 16))
      return String.fromCodePoint(Number.parseInt(uni!, 16))
    },
  )
}

// ---- Type mapping ----

const KNOWN_TYPES = new Set(['integer', 'float', 'string', 'key', 'vector', 'rotation', 'list'])

function normType(t: string | undefined): string {
  if (!t || t === 'void') return 'void'
  if (KNOWN_TYPES.has(t)) return t
  throw new Error(`gen-stubs: unknown LSL type "${t}"`)
}

// ---- Constant value parsing ----

function parseConstantValue(type: string, value: string | number | undefined): string | null {
  if (value === undefined) return null
  const v = String(value).trim()
  switch (type) {
    case 'integer': {
      // hex like 0x10 or signed decimals
      if (/^-?0x[0-9a-fA-F]+$/.test(v)) return v
      if (/^-?\d+$/.test(v)) return v
      return null
    }
    case 'float': {
      // strip trailing 'f' if present (e.g. "3.14f")
      const cleaned = v.replace(/f$/i, '')
      if (Number.isFinite(Number(cleaned))) return cleaned
      return null
    }
    case 'string':
    case 'key': {
      // Interpret LSL escapes (`\n`, `\t`, `\xHH`, ...) before stringifying.
      return JSON.stringify(interpretLslEscapes(v))
    }
    case 'vector':
    case 'rotation': {
      // Format: <x, y, z> or <x, y, z, s>
      const m = v.match(/^<\s*([^>]+)\s*>$/)
      if (!m || !m[1]) return null
      const parts = m[1].split(',').map((p) => p.trim().replace(/f$/i, ''))
      if (type === 'vector' && parts.length === 3) {
        const [x, y, z] = parts
        return `Object.freeze({ x: ${x}, y: ${y}, z: ${z} })`
      }
      if (type === 'rotation' && parts.length === 4) {
        const [x, y, z, s] = parts
        return `Object.freeze({ x: ${x}, y: ${y}, z: ${z}, s: ${s} })`
      }
      return null
    }
    case 'list':
      return null // rare; skip
    default:
      return null
  }
}

function tsConstantType(type: string): string {
  switch (type) {
    case 'integer':
    case 'float':
      return 'number'
    case 'string':
    case 'key':
      return 'string'
    case 'vector':
      return 'Vector'
    case 'rotation':
      return 'Rotation'
    default:
      return 'never'
  }
}

// ---- Code emitters ----

const HEADER = `// AUTO-GENERATED by scripts/gen-stubs.ts — do not edit by hand.
// Source: vendor/lsl_definitions.yaml (secondlife/lsl-definitions, MIT).
// Run \`pnpm gen\` to regenerate.

`

// Names that are hand-written in packages/vm/src/values/types.ts. We keep
// them in CONSTANT_TABLE (so script.ts runtime resolution still finds them)
// but skip them in constants.ts to avoid an export-name collision when the
// public barrel re-exports both files.
const CORE_TYPE_CONSTANTS = new Set(['ZERO_VECTOR', 'ZERO_ROTATION', 'NULL_KEY'])

function params(args: RawArguments | undefined): { name: string; type: string }[] {
  return (args ?? []).flatMap((a) =>
    Object.entries(a).map(([name, p]) => ({ name, type: normType(p.type) })),
  )
}

function emitConstants(defs: RawDefs): {
  constantsTs: string
  tableTs: string
  count: number
} {
  const lines: string[] = []
  const floatNames: string[] = []
  const keyNames: string[] = []
  const usedTypes = new Set<string>()
  for (const [name, c] of Object.entries(defs.constants)) {
    const type = normType(c.type)
    const val = parseConstantValue(type, c.value)
    if (val === null) continue
    const tsType = tsConstantType(type)
    if (tsType === 'never') continue
    if (type === 'float') floatNames.push(name)
    if (type === 'key') keyNames.push(name)
    if (!CORE_TYPE_CONSTANTS.has(name)) {
      if (tsType === 'Vector' || tsType === 'Rotation') usedTypes.add(tsType)
      const status = c.deprecated ? '/** @deprecated */ ' : ''
      lines.push(`${status}export const ${name}: ${tsType} = ${val}`)
    }
  }
  lines.sort()
  floatNames.sort()
  keyNames.sort()
  const typeImport = usedTypes.size > 0
    ? `import type { ${[...usedTypes].sort().join(', ')} } from '../values/types.js'\n\n`
    : ''
  const keySetLine = keyNames.length > 0
    ? `const KEY_NAMES = new Set([${keyNames.map((n) => JSON.stringify(n)).join(', ')}])\n`
    : ''
  const keyBranch = keyNames.length > 0 ? "KEY_NAMES.has(name) ? 'key' : 'string'" : "'string'"
  return {
    constantsTs: HEADER + typeImport + lines.join('\n') + '\n',
    tableTs:
      HEADER +
      `import type { LslType, Vector, Rotation } from '../values/types.js'
import { NULL_KEY, ZERO_ROTATION, ZERO_VECTOR } from '../values/types.js'
import * as CONSTANTS from './constants.js'

export interface ConstantEntry {
  readonly type: LslType
  readonly value: number | string | Vector | Rotation
}

const FLOAT_NAMES = new Set([${floatNames.map((n) => JSON.stringify(n)).join(', ')}])
${keySetLine}
function typeOf(name: string, value: ConstantEntry['value']): LslType {
  if (typeof value === 'number') return FLOAT_NAMES.has(name) ? 'float' : 'integer'
  if (typeof value === 'string') return ${keyBranch}
  return 's' in value ? 'rotation' : 'vector'
}

const ALL_VALUES: Record<string, ConstantEntry['value']> = {
  ...CONSTANTS,
  NULL_KEY,
  ZERO_ROTATION,
  ZERO_VECTOR,
}

/**
 * Every LSL constant exported by name with its type tag, so the
 * VM can pre-load them into a base environment scope visible to all scripts.
 */
export const CONSTANT_TABLE: Record<string, ConstantEntry> = Object.fromEntries(
  Object.entries(ALL_VALUES)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => [name, { type: typeOf(name, value), value }]),
)
`,
    count: lines.length,
  }
}

function emitFunctions(defs: RawDefs): string {
  const lines: string[] = []
  for (const [name, f] of Object.entries(defs.functions)) {
    const ret = normType(f.return)
    // Mirrors LL's Mono bindings, which sleep for mono-sleep and fall back to sleep.
    const delay = f['mono-sleep'] ?? f.sleep ?? 0
    const status = f['god-mode'] ? 'godmode' : f.deprecated ? 'deprecated' : 'normal'
    const paramsLit = formatParams(params(f.arguments))
    const slua = sluaLiteral(f.arguments, {
      removed: f['slua-removed'],
      returnIndex: f['index-semantics'],
      returnBool: f['bool-semantics'],
      zeroBased: SLUA_ZERO_BASED[name],
    })
    lines.push(
      `  ${JSON.stringify(name)}: { name: ${JSON.stringify(name)}, returnType: ${JSON.stringify(ret)}, delay: ${delay}, status: ${JSON.stringify(status)}, params: [${paramsLit}]${slua} },`,
    )
  }
  const body = lines.sort().join('\n')
  return (
    HEADER +
    `import type { LslType } from '../values/types.js'

export interface ParamSpec {
  readonly name: string
  readonly type: LslType
}

/**
 * How SLua's \`ll\` table differs from LSL for a function: removed, integer
 * arguments (by position) that are 0-based indexes (1-based in SLua), or an
 * integer result that is such an index or a boolean.
 */
export interface SluaSpec {
  readonly removed?: boolean
  readonly returnIndex?: boolean
  readonly returnBool?: boolean
  readonly indexParams?: ReadonlyArray<number>
  /** Key parameters SLua passes as plain strings. */
  readonly stringParams?: ReadonlyArray<number>
}

export interface BuiltinSpec {
  readonly name: string
  readonly returnType: LslType
  /** Documented per-call delay in seconds (LSL throttles). */
  readonly delay: number
  readonly status: 'normal' | 'deprecated' | 'godmode'
  readonly params: ReadonlyArray<ParamSpec>
  readonly slua?: SluaSpec
}

export const BUILTIN_SPECS = {
${body}
} as const satisfies Record<string, BuiltinSpec>

export type BuiltinName = keyof typeof BUILTIN_SPECS
`
  )
}

function emitEvents(defs: RawDefs): string {
  const entries = Object.entries(defs.events).map(([name, e]) => ({
    name,
    params: params(e.arguments),
    slua: sluaLiteral(e.arguments, { removed: e['slua-removed'], event: true }),
  }))
  entries.sort((a, b) => a.name.localeCompare(b.name))

  const specs = entries
    .map((e) => `  ${JSON.stringify(e.name)}: { name: ${JSON.stringify(e.name)}, params: [${formatParams(e.params)}]${e.slua} },`)
    .join('\n')

  return (
    HEADER +
    `import type { LslType, Vector, Rotation } from '../values/types.js'

export interface EventParamSpec {
  readonly name: string
  readonly type: LslType
}

export interface EventSpec {
  readonly name: string
  readonly params: ReadonlyArray<EventParamSpec>
  /** How SLua delivers this event differently: removed, boolean parameters, or keys passed as strings. */
  readonly slua?: {
    readonly removed?: boolean
    readonly boolParams?: ReadonlyArray<number>
    readonly stringParams?: ReadonlyArray<number>
  }
}

export const EVENT_SPECS = {
${specs}
} as const satisfies Record<string, EventSpec>

export type EventName = keyof typeof EVENT_SPECS

type GeneratedEventPayloads = {
  [E in EventName]: {
    readonly [P in (typeof EVENT_SPECS)[E]['params'][number] as P['name']]: {
      integer: number
      float: number
      string: string
      key: string
      vector: Vector
      rotation: Rotation
      list: ReadonlyArray<unknown>
      void: unknown
    }[P['type']]
  }
}

/** Typed payload for each event. Used by Script.fire() so callers get IDE help. */
export interface EventPayloads extends GeneratedEventPayloads {}
`
  )
}

function emitEventNames(defs: RawDefs): string {
  const names = Object.keys(defs.events).sort((a, b) => a.localeCompare(b))

  return `${HEADER}export const EVENT_NAMES: ReadonlySet<string> = new Set([
${names.map((n) => `  ${JSON.stringify(n)},`).join('\n')}
])
`
}

/** The constants of each group a function's list argument names as its rules (`param-semantics`), by group. */
function emitRuleFamilies(defs: RawDefs): string {
  const families = new Set(
    Object.values(defs.functions).flatMap((f) =>
      (f.arguments ?? []).flatMap((a) => Object.values(a).flatMap((p) => p['param-semantics'] ?? [])),
    ),
  )
  const lines = [...families].sort().map((family) => {
    const members = Object.entries(defs.constants).filter(([, c]) => c['member-of']?.includes(family))
    // A private constant that shares its value with a public member (PSYS_SRC_OBJ_REL_MASK) isn't a rule of its own.
    const names = members
      .filter(([, c]) => !c.private || !members.some(([, other]) => !other.private && Number(other.value) === Number(c.value)))
      .map(([name]) => name)
      .sort()
    return `  ${family}: [${names.map((n) => JSON.stringify(n)).join(', ')}],`
  })
  return `${HEADER}export const RULE_FAMILIES: Readonly<Record<string, ReadonlyArray<string>>> = {
${lines.join('\n')}
}
`
}

// ---- Main ----

function main(): void {
  const defs = loadDefs()
  mkdirSync(OUT_DIR, { recursive: true })
  mkdirSync(PARSER_OUT_DIR, { recursive: true })

  const { constantsTs, tableTs, count } = emitConstants(defs)
  const functionsTs = emitFunctions(defs)
  const eventsTs = emitEvents(defs)

  writeFileSync(resolve(OUT_DIR, 'constants.ts'), constantsTs)
  writeFileSync(resolve(OUT_DIR, 'constants_table.ts'), tableTs)
  writeFileSync(resolve(OUT_DIR, 'functions.ts'), functionsTs)
  writeFileSync(resolve(OUT_DIR, 'events.ts'), eventsTs)
  writeFileSync(resolve(OUT_DIR, 'rule-families.ts'), emitRuleFamilies(defs))
  writeFileSync(resolve(PARSER_OUT_DIR, 'event-names.ts'), emitEventNames(defs))

  const functions = Object.keys(defs.functions).length
  const events = Object.keys(defs.events).length
  console.log(`gen-stubs: wrote ${count} constants, ${functions} functions, ${events} events`)
}

main()
