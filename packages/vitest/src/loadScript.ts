import { readFile } from 'node:fs/promises'
import { parse, LslParseError } from '@rezless/parser'
import { Script, typecheck } from '@rezless/vm'
import type { ScriptOptions } from '@rezless/vm'
import { isCoverageEnabled, registerScript } from './coverage-registry.js'

export interface CoverageAsInput {
  /**
   * Path of the file this source is an edited copy of: its coverage counts
   * toward that file. A copy with a different line count keeps its own report.
   */
  readonly coverageAs?: string
}

export interface InlineScriptInput extends Omit<ScriptOptions, 'coverageAs'>, CoverageAsInput {
  /** Script source code as a string. */
  readonly source: string
  /** Optional virtual filename for diagnostics; defaults to "<inline>". */
  readonly filename?: string
  /**
   * 'slua' runs the source as SLua (Luau, in SLua's own VM); default 'lsl',
   * or 'slua' when the filename ends in .lua or .luau.
   */
  readonly language?: 'lsl' | 'slua'
}

export type LoadScriptInput = string | InlineScriptInput

export async function readSource(
  src: string | { readonly source: string; readonly filename?: string },
): Promise<{ source: string; filename: string }> {
  if (typeof src === 'string') return { source: await readFile(src, 'utf8'), filename: src }
  return { source: src.source, filename: src.filename ?? '<inline>' }
}

/** Read the file `coverageAs` names, for ScriptOptions.coverageAs. */
export async function readCoverageAs(path: string | undefined): Promise<Pick<ScriptOptions, 'coverageAs'>> {
  return path === undefined ? {} : { coverageAs: { filename: path, source: await readFile(path, 'utf8') } }
}

/** The language of an inline copy with no filename comes from the file it reports coverage as. */
export function languageWith(
  language: 'lsl' | 'slua' | undefined,
  filename: string | undefined,
  coverageAs: string | undefined,
): 'lsl' | 'slua' | undefined {
  if (language !== undefined || filename !== undefined || coverageAs === undefined) return language
  return /\.luau?$/i.test(coverageAs) ? 'slua' : undefined
}

export function parseLslOrSlua(
  source: string,
  filename: string,
  language: 'lsl' | 'slua' | undefined,
  functions?: ScriptOptions['functions'],
): ReturnType<typeof parse>['script'] | null {
  if (language === 'slua' || (language === undefined && /\.luau?$/i.test(filename))) return null
  const { script, diagnostics } = parse(source, filename)
  const errors = diagnostics.filter((d) => d.severity === 'error')
  if (errors.length === 0) errors.push(...typecheck(script, filename, functions))
  if (errors.length > 0) throw new LslParseError(errors)
  return script
}

export function createScript(
  ast: ReturnType<typeof parseLslOrSlua>,
  source: string,
  options: Omit<ScriptOptions, 'source'>,
): Script {
  const coverage = options.coverage ?? isCoverageEnabled()
  const opts: ScriptOptions = { ...options, source, coverage }
  const script = ast ? new Script(ast, opts) : Script.fromSlua(source, opts)
  if (coverage) registerScript(script)
  return script
}

/**
 * Parse and instantiate an LSL or SLua script ready for testing.
 * Pass a file path to load from disk, or `{ source, ...options }` for an inline string.
 *
 * Coverage activates when `coverage: true` is set, the Vitest coverage reporter
 * is enabled, or `LSL_COVERAGE=1` is in the env. A `.lua`/`.luau` file or
 * `language: 'slua'` runs in SLua (throwing `SluaCompileError` on compile error);
 * LSL parse and type errors throw `LslParseError`.
 */
export async function loadScript(input: LoadScriptInput): Promise<Script> {
  if (typeof input === 'string') {
    const { source, filename } = await readSource(input)
    return createScript(parseLslOrSlua(source, filename, undefined), source, { filename })
  }
  const { source, language, filename = '<inline>', functions, coverageAs, ...rest } = input
  const lang = languageWith(language, input.filename, coverageAs)
  return createScript(parseLslOrSlua(source, filename, lang, functions), source, {
    ...rest,
    ...(await readCoverageAs(coverageAs)),
    filename,
    ...(functions !== undefined ? { functions } : {}),
  })
}
