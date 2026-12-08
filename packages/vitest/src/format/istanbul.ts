import type { CoverageReport } from '@rezless/vm'
import { functionLabel } from './metrics.js'

interface Pos {
  line: number
  column: number
}

interface Span {
  start: Pos
  end: Pos
}

export interface IstanbulFileCoverage {
  path: string
  statementMap: Record<string, Span>
  fnMap: Record<string, { name: string; decl: Span; loc: Span; line: number }>
  branchMap: Record<string, { line: number; type: string; locations: Span[] }>
  s: Record<string, number>
  f: Record<string, number>
  b: Record<string, [number, number]>
}

const BRANCH_TYPES: Record<string, string> = {
  if: 'if',
  and: 'binary-expr',
  or: 'binary-expr',
  'if-expression': 'cond-expr',
}

function locAt(item: { line: number; col: number }): Span {
  const pos = { line: item.line, column: Math.max(0, item.col - 1) }
  return { start: pos, end: pos }
}

export function renderIstanbul(
  reports: ReadonlyArray<CoverageReport>,
): Record<string, IstanbulFileCoverage> {
  const out: Record<string, IstanbulFileCoverage> = {}
  for (const r of reports) {
    const statementMap: IstanbulFileCoverage['statementMap'] = {}
    const s: Record<string, number> = {}
    r.statements.forEach((stmt, i) => {
      statementMap[String(i)] = locAt(stmt)
      s[String(i)] = stmt.hits
    })

    const fnMap: IstanbulFileCoverage['fnMap'] = {}
    const f: Record<string, number> = {}
    r.functions.forEach((fn, i) => {
      const span = locAt(fn)
      fnMap[String(i)] = { name: functionLabel(fn), decl: span, loc: span, line: fn.line }
      f[String(i)] = fn.hits
    })

    const branchMap: IstanbulFileCoverage['branchMap'] = {}
    const b: Record<string, [number, number]> = {}
    r.branches.forEach((br, i) => {
      const span = locAt(br)
      branchMap[String(i)] = {
        line: br.line,
        type: BRANCH_TYPES[br.kind] ?? 'loop',
        locations: [span, span],
      }
      b[String(i)] = [br.hits[0], br.hits[1]]
    })

    out[r.filename] = { path: r.filename, statementMap, fnMap, branchMap, s, f, b }
  }
  return out
}
