import type { LslValue } from './values/types.js'
import { CONSTANT_TABLE } from './generated/constants_table.js'
import { RULE_FAMILIES } from './generated/rule-families.js'
import { PRIM_LINK_TARGET, PRIM_TYPE } from './generated/constants.js'
import { checkPrimRule, isPerFaceRule, isPrimRule, primGetRuleCheck, writePrimParamSlots } from './prim-params.js'
import { listElementType } from './values/list-types.js'
import { rezRuleFails, rezRuleParams } from './builtins/rez.js'
import { httpOptionParams } from './builtins/http.js'
import { groundTextureRule } from './builtins/ground.js'
import { environmentRuleParams } from './builtins/environment.js'
import { parcelMediaParams } from './builtins/land.js'

/** What happens when a rule list holds one of its function's rule constants where a rule reads a value. */
export type SwallowedRules = 'allow' | 'warn' | 'throw'

/** A list element the script wrote as the name of a constant, and the line it is on. */
export interface WrittenConstant {
  readonly name: string
  readonly line: number
}

/** A rule constant read as a value of the rule before it. */
export interface SwallowedRule {
  readonly rule: string
  readonly constant: string
  readonly line: number
}

/**
 * How a function reads its rule list: the family its rules belong to, which
 * argument holds the list, and how many values the rule at `at` reads, or
 * undefined where the function stops reading.
 */
interface RuleList {
  readonly family: string
  readonly arg: number
  readonly params: (list: ReadonlyArray<LslValue | undefined>, at: number) => number | undefined
  /** Whether the rule at `at`, all of whose values are known, ends the call with an error, so nothing after it is read. */
  readonly fails?: (list: ReadonlyArray<LslValue>, at: number) => boolean
}

/** Whether `list[at]` is an integer, as the functions read a rule: a float with a whole value is not one. */
const integer = (list: ReadonlyArray<LslValue | undefined>, at: number): boolean =>
  typeof list[at] === 'number' && (listElementType(list as ReadonlyArray<LslValue>, at) ?? 'integer') === 'integer'
const pairs = (family: string, arg: number): RuleList => ({ family, arg, params: () => 1 })
/** Pairs read by a function that stops at the first rule it doesn't know. */
const strictPairs = (name: string, arg: number): RuleList => ({
  family: name,
  arg,
  params: (list, at) => (integer(list, at) && family(name).byValue.has(list[at]!) ? 1 : undefined),
})
const known = (family: string, arg: number, params: (rule: number) => number | undefined): RuleList => ({
  family,
  arg,
  params: (list, at) => (integer(list, at) ? params(list[at] as number) : undefined),
})

const setPrim = (arg: number): RuleList => ({
  family: 'PrimParam',
  arg,
  params: (list, at) => {
    if (!integer(list, at)) return undefined
    const rule = list[at] as number
    if (rule === PRIM_LINK_TARGET) return 1
    if (rule === PRIM_TYPE && !integer(list, at + 1)) return undefined
    return writePrimParamSlots(rule, list as ReadonlyArray<LslValue>, at + 1) ?? undefined
  },
  fails: (list, at) => checkPrimRule(list, at, 1)?.ends ?? false,
})

const getPrim = (arg: number): RuleList => ({
  ...known('PrimParam', arg, (rule) => (!isPrimRule(rule) ? undefined : rule === PRIM_LINK_TARGET || isPerFaceRule(rule) ? 1 : 0)),
  fails: (list, at) => primGetRuleCheck(list, at) !== 'ok',
})

/** Every function that reads a list as rules, and how. */
const RULE_LISTS: Readonly<Record<string, RuleList>> = {
  llRezObjectWithParams: { ...known('RezParam', 1, rezRuleParams), fails: rezRuleFails },
  llSetPrimitiveParams: setPrim(0),
  llSetLinkPrimitiveParams: setPrim(1),
  llSetLinkPrimitiveParamsFast: setPrim(1),
  llGetPrimitiveParams: getPrim(0),
  llGetLinkPrimitiveParams: getPrim(1),
  llParticleSystem: pairs('ParticleParam', 0),
  llLinkParticleSystem: pairs('ParticleParam', 1),
  llSetCameraParams: pairs('CameraParam', 0),
  llHTTPRequest: { family: 'HTTPRequestParam', arg: 1, params: (list, at) => (typeof list[at] === 'number' ? httpOptionParams(list[at]) : 0) },
  llCastRay: strictPairs('RayCastParam', 2),
  llSetPrimMediaParams: strictPairs('PrimMediaParam', 1),
  llSetLinkMedia: strictPairs('PrimMediaParam', 2),
  llCreateCharacter: pairs('CharacterParam', 0),
  llUpdateCharacter: pairs('CharacterParam', 0),
  llSetKeyframedMotion: strictPairs('KeyframedMotionParam', 1),
  llGetAttachedListFiltered: strictPairs('AttachedListFilterParam', 1),
  llGiveAgentInventory: strictPairs('GiveAgentInventoryParam', 3),
  llSetParcelForSale: strictPairs('ParcelSaleParam', 1),
  llSetLinkGLTFOverrides: strictPairs('GLTFOverride', 2),
  llSetGroundTexture: known('GroundTextureParam', 0, (rule) => groundTextureRule(rule)?.length),
  llSetEnvironment: known('EnvironmentParam', 1, environmentRuleParams),
  llSetAgentEnvironment: known('EnvironmentParam', 2, environmentRuleParams),
  llParcelMediaCommandList: known('ParcelMediaCommand', 0, parcelMediaParams),
}

interface Family {
  readonly names: ReadonlySet<string>
  readonly byValue: ReadonlyMap<LslValue, string>
}

const families = new Map<string, Family>()

function family(name: string): Family {
  let found = families.get(name)
  if (!found) {
    const names = RULE_FAMILIES[name]!
    found = { names: new Set(names), byValue: new Map(names.map((n) => [CONSTANT_TABLE[n]!.value as LslValue, n])) }
    families.set(name, found)
  }
  return found
}

/** The argument of `fn` that holds its rule list, or undefined if `fn` reads no rule list. */
export function ruleListArg(fn: string): number | undefined {
  return Object.hasOwn(RULE_LISTS, fn) ? RULE_LISTS[fn]!.arg : undefined
}

/**
 * Walk the rule list `fn` was given as `fn` reads it, and find each value
 * slot that holds one of `fn`'s own rule constants as the script wrote it.
 * `list` holds undefined for a value that isn't known before the script
 * runs; the walk stops there if it needs that value to go on.
 */
export function swallowedRules(
  fn: string,
  list: ReadonlyArray<LslValue | undefined>,
  written: ReadonlyArray<WrittenConstant | undefined>,
): SwallowedRule[] {
  const shape = RULE_LISTS[fn]!
  const { names, byValue } = family(shape.family)
  const found: SwallowedRule[] = []
  for (let at = 0; at < list.length; ) {
    if (list[at] === undefined) break
    const params = shape.params(list, at)
    if (params === undefined) break
    const rule = integer(list, at) ? byValue.get(list[at]!) : undefined
    for (let i = at + 1; rule !== undefined && i <= at + params && i < list.length; i++) {
      const constant = written[i]
      if (constant && names.has(constant.name)) found.push({ rule, constant: constant.name, line: constant.line })
    }
    const span = list.slice(at, at + 1 + params)
    if (shape.fails && !span.includes(undefined) && shape.fails(list as ReadonlyArray<LslValue>, at)) break
    at += 1 + params
  }
  return found
}

/** What rezless says about a rule constant `fn` reads as a value. */
export function swallowedRuleMessage(fn: string, filename: string, swallowed: SwallowedRule): string {
  return `${filename}:${swallowed.line}: ${fn} reads ${swallowed.constant} as a value of ${swallowed.rule}, not as a rule; ${swallowed.rule} may be missing a value`
}
