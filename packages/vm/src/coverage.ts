import type { Script as Ast, Statement, SourceLocation } from '@rezless/parser'

/** SLua statement kinds, as the SLua instrumenter names them. */
export type SluaStatementKind =
  | 'local' | 'assign' | 'compound-assign' | 'expression' | 'if' | 'while' | 'repeat' | 'for' | 'for-in'
  | 'return' | 'break' | 'continue' | 'function' | 'local-function' | 'do'

export type StatementKind = Statement['kind'] | SluaStatementKind

export interface StatementInfo {
  readonly id: number
  readonly line: number
  readonly col: number
  readonly kind: StatementKind
}

/**
 * LSL's `if` and loops, plus SLua's: `repeat`, generic `for-in`, the left
 * side of `and` / `or` (true or false) and if-then-else expressions.
 */
export type BranchKind = 'if' | 'while' | 'do-while' | 'for' | 'repeat' | 'for-in' | 'and' | 'or' | 'if-expression'

export interface BranchInfo {
  readonly id: number
  readonly line: number
  readonly col: number
  readonly kind: BranchKind
  /** False when the AST has no `else` arm — the implicit-else outcome still
   *  counts toward branch coverage when the test ever evaluates false. */
  readonly hasElse: boolean
}

export type FunctionKind = 'function' | 'event'

export interface FunctionInfo {
  readonly id: number
  readonly name: string
  readonly line: number
  readonly col: number
  readonly kind: FunctionKind
  /** State name for events; undefined for free functions. */
  readonly state?: string
}

export interface StateInfo {
  readonly id: number
  readonly name: string
  readonly line: number
  readonly col: number
}

export interface CoveragePlan {
  readonly filename: string
  readonly source: string
  readonly statements: ReadonlyArray<StatementInfo>
  readonly branches: ReadonlyArray<BranchInfo>
  readonly functions: ReadonlyArray<FunctionInfo>
  readonly states: ReadonlyArray<StateInfo>
}

export interface StatementHit extends StatementInfo {
  readonly hits: number
}

export interface BranchHit extends BranchInfo {
  /**
   * `[trueHits, falseHits]` — count of times the conditional expression
   * evaluated truthy / falsy, respectively. For `if`, true means consequent
   * taken, false means alternate (or implicit-else) taken. For `while` /
   * `for`, true means another iteration started, false means the loop
   * exited. **For `do-while`, the body always runs at least once before
   * the test is evaluated**, so a single-pass do-while produces `[0, 1]`
   * (zero true outcomes, one false outcome that ended the loop) even
   * though the body executed once — body-entered counts live in statement
   * coverage on the body, not branch coverage on the loop.
   *
   * SLua: `repeat` counts its `until` condition, so true means the loop
   * ended. A numeric or generic `for` counts true for each iteration
   * started and false when it ran out; leaving by `break` or `return` is
   * neither. `and`/`or` count each term that can short-circuit, by whether
   * the term was truthy.
   */
  readonly hits: readonly [number, number]
}

export interface FunctionHit extends FunctionInfo {
  readonly hits: number
}

export interface StateHit extends StateInfo {
  readonly hits: number
}

export interface CoverageReport {
  /** 'slua' for an SLua script; absent for LSL. */
  readonly language?: 'slua'
  readonly filename: string
  readonly source: string
  readonly statements: ReadonlyArray<StatementHit>
  readonly branches: ReadonlyArray<BranchHit>
  readonly functions: ReadonlyArray<FunctionHit>
  readonly states: ReadonlyArray<StateHit>
}

/**
 * Walks an AST and enumerates every coverable item.
 * Coverage IDs are `loc.offset` — stable across the lifetime of a single
 * parse, unique within a file, and cheap to use as Map keys.
 */
export function buildCoveragePlan(
  ast: Ast,
  filename: string,
  source: string,
): CoveragePlan {
  const statements: StatementInfo[] = []
  const branches: BranchInfo[] = []
  const functions: FunctionInfo[] = []
  const states: StateInfo[] = []

  const pushBranch = (s: Statement, kind: BranchKind, hasElse = false): void => {
    branches.push({ id: s.loc.offset, line: s.loc.line, col: s.loc.col, kind, hasElse })
  }

  const walkStatement = (s: Statement): void => {
    statements.push({
      id: s.loc.offset,
      line: s.loc.line,
      col: s.loc.col,
      kind: s.kind,
    })
    switch (s.kind) {
      case 'BlockStatement':
        for (const inner of s.body) walkStatement(inner)
        return
      case 'IfStatement':
        pushBranch(s, 'if', s.alternate !== null)
        walkStatement(s.consequent)
        if (s.alternate) walkStatement(s.alternate)
        return
      case 'WhileStatement':
        pushBranch(s, 'while')
        walkStatement(s.body)
        return
      case 'DoWhileStatement':
        pushBranch(s, 'do-while')
        walkStatement(s.body)
        return
      case 'ForStatement':
        pushBranch(s, 'for')
        walkStatement(s.body)
        return
      default:
        return
    }
  }

  for (const fn of ast.functions) {
    functions.push({
      id: fn.loc.offset,
      name: fn.name,
      line: fn.loc.line,
      col: fn.loc.col,
      kind: 'function',
    })
    walkStatement(fn.body)
  }

  for (const state of ast.states) {
    states.push({
      id: state.loc.offset,
      name: state.name,
      line: state.loc.line,
      col: state.loc.col,
    })
    for (const handler of state.handlers) {
      functions.push({
        id: handler.loc.offset,
        name: handler.name,
        line: handler.loc.line,
        col: handler.loc.col,
        kind: 'event',
        state: state.name,
      })
      walkStatement(handler.body)
    }
  }

  return { filename, source, statements, branches, functions, states }
}

/**
 * Per-script hit counter. Lives on `ScriptState.coverage` when coverage is
 * enabled; otherwise the field is null and hooks short-circuit.
 *
 * Counts are kept in plain Maps keyed by `loc.offset`. State coverage is
 * keyed by state name — state changes name targets, not offsets.
 */
export class CoverageCollector {
  readonly plan: CoveragePlan
  private readonly statementHits = new Map<number, number>()
  private readonly branchHits = new Map<number, [number, number]>()
  private readonly functionHits = new Map<number, number>()
  private readonly stateHits = new Map<string, number>()
  /** An empty report on the original file when this script is an edited copy of it (`coverageAs`). */
  reportAs: CoverageReport | null = null

  constructor(plan: CoveragePlan) {
    this.plan = plan
    for (const b of plan.branches) {
      this.branchHits.set(b.id, [0, 0])
    }
  }

  private bump<K>(map: Map<K, number>, key: K): void {
    map.set(key, (map.get(key) ?? 0) + 1)
  }

  hitStatement(loc: SourceLocation): void {
    this.bump(this.statementHits, loc.offset)
  }

  hitBranch(loc: SourceLocation, taken: boolean): void {
    const pair = this.branchHits.get(loc.offset)
    if (!pair) return
    if (taken) pair[0]++
    else pair[1]++
  }

  hitFunction(loc: SourceLocation): void {
    this.bump(this.functionHits, loc.offset)
  }

  hitState(name: string): void {
    this.bump(this.stateHits, name)
  }

  /** Frozen snapshot suitable for serialization or assertions. */
  snapshot(): CoverageReport {
    const statements = this.plan.statements.map((s) => ({
      ...s,
      hits: this.statementHits.get(s.id) ?? 0,
    }))
    const branches = this.plan.branches.map((b) => {
      const pair = this.branchHits.get(b.id) ?? [0, 0]
      return { ...b, hits: [pair[0], pair[1]] as readonly [number, number] }
    })
    const functions = this.plan.functions.map((f) => ({
      ...f,
      hits: this.functionHits.get(f.id) ?? 0,
    }))
    const states = this.plan.states.map((s) => ({
      ...s,
      hits: this.stateHits.get(s.name) ?? 0,
    }))
    return {
      filename: this.plan.filename,
      source: this.plan.source,
      statements,
      branches,
      functions,
      states,
    }
  }
}

/**
 * Merge multiple reports for the same filename into one. Used by the Vitest
 * reporter when the same script is loaded across multiple tests in a run:
 * planes match, hit counts union (sum).
 *
 * Throws if reports disagree on filename or plan shape — that signals a
 * source change mid-run, which should fail loudly rather than be glossed.
 */
export function mergeReports(reports: ReadonlyArray<CoverageReport>): CoverageReport {
  if (reports.length === 0) {
    throw new Error('mergeReports: empty input')
  }
  const head = reports[0]!
  for (const r of reports) {
    if (r.filename !== head.filename) {
      throw new Error(`mergeReports: filename mismatch ${head.filename} vs ${r.filename}`)
    }
    if (
      r.statements.length !== head.statements.length ||
      r.branches.length !== head.branches.length ||
      r.functions.length !== head.functions.length ||
      r.states.length !== head.states.length
    ) {
      throw new Error(`mergeReports: plan size mismatch for ${head.filename}`)
    }
  }
  const sumHits = <T extends { readonly hits: number }>(
    select: (r: CoverageReport) => ReadonlyArray<T>,
  ): T[] => select(head).map((entry, i) => ({
    ...entry,
    hits: reports.reduce((acc, r) => acc + select(r)[i]!.hits, 0),
  }))

  const branches = head.branches.map((b, i) => {
    let t = 0
    let f = 0
    for (const r of reports) {
      t += r.branches[i]!.hits[0]
      f += r.branches[i]!.hits[1]
    }
    return { ...b, hits: [t, f] as readonly [number, number] }
  })
  return {
    ...(head.language ? { language: head.language } : {}),
    filename: head.filename,
    source: head.source,
    statements: sumHits((r) => r.statements),
    branches,
    functions: sumHits((r) => r.functions),
    states: sumHits((r) => r.states),
  }
}

/** Where an edited copy of a script reports its coverage: the file it was copied from. */
export interface CoverageAs {
  readonly filename: string
  readonly source: string
}

function lines(source: string): string[] {
  return source.split(/\r\n|\r|\n/)
}

function lineCount(source: string): number {
  const all = lines(source)
  return all.at(-1) === '' ? all.length - 1 : all.length
}

const warnedCoverageAs = new Set<string>()

/**
 * Whether a copy named `filename` with `source` can report as `target`: only
 * when both have the same number of lines, so lines match one for one.
 * Otherwise it warns once per pair of files and the copy keeps its own report.
 */
export function coverageAsFits(filename: string, source: string, target: CoverageAs): boolean {
  const have = lineCount(source)
  const want = lineCount(target.source)
  if (have === want) return true
  const pair = `${filename}\0${target.filename}`
  if (!warnedCoverageAs.has(pair)) {
    warnedCoverageAs.add(pair)
    console.warn(`coverageAs: ${filename} has ${have} lines but ${target.filename} has ${want}, so ${filename} keeps its own coverage report`)
  }
  return false
}

/**
 * Moves the hits in `from`, a report on an edited copy, onto `onto`, an empty
 * report on the original. Items pair up by line and kind, in column order
 * among the items of that kind on that line, ignoring columns and text; an
 * item the copy has no counterpart for counts nothing.
 */
export function mapCoverage(from: CoverageReport, onto: CoverageReport): CoverageReport {
  const carry = <T extends { readonly line: number; readonly col: number }, H>(
    source: ReadonlyArray<T & { readonly hits: H }>,
    target: ReadonlyArray<T & { readonly hits: H }>,
    key: (e: T) => string,
  ) => {
    const ranked = (items: ReadonlyArray<T & { readonly hits: H }>) => {
      const seen = new Map<string, number>()
      return new Map(
        [...items].sort((a, b) => a.col - b.col).map((e) => {
          const group = `${e.line}:${key(e)}`
          const n = seen.get(group) ?? 0
          seen.set(group, n + 1)
          return [e, `${group}:${n}`] as const
        }),
      )
    }
    const targetKeys = ranked(target)
    const hits = new Map([...ranked(source)].map(([e, k]) => [k, e.hits]))
    return target.map((e) => ({ ...e, hits: hits.get(targetKeys.get(e)!) ?? e.hits }))
  }
  return {
    ...(onto.language ? { language: onto.language } : {}),
    filename: onto.filename,
    source: onto.source,
    statements: carry(from.statements, onto.statements, (s) => s.kind),
    branches: carry(from.branches, onto.branches, (b) => b.kind),
    functions: carry(from.functions, onto.functions, (f) => `${f.kind}:${f.name}`),
    states: carry(from.states, onto.states, (s) => s.name),
  }
}
