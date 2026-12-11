import type { CoverageReport } from '@rezless/vm'

export interface MetricCount {
  hit: number
  total: number
}

export interface ReportMetrics {
  statements: MetricCount
  branches: MetricCount
  functions: MetricCount
  states: MetricCount
}

export const METRIC_KEYS = ['statements', 'branches', 'functions', 'states'] as const

export type MetricKey = (typeof METRIC_KEYS)[number]

function isSlua(reports: ReadonlyArray<CoverageReport>): boolean {
  return reports.length > 0 && reports.every((r) => r.language === 'slua')
}

/** SLua has no states, so its reports leave out the States column. */
export function metricKeysFor(reports: ReadonlyArray<CoverageReport>): ReadonlyArray<MetricKey> {
  return isSlua(reports) ? METRIC_KEYS.filter((k) => k !== 'states') : METRIC_KEYS
}

export function coverageTitle(reports: ReadonlyArray<CoverageReport>): string {
  return isSlua(reports) ? 'SLua coverage' : 'LSL coverage'
}

export function countMetrics(r: CoverageReport): ReportMetrics {
  return {
    statements: { hit: r.statements.filter((s) => s.hits > 0).length, total: r.statements.length },
    branches: {
      hit: r.branches.reduce((a, b) => a + (b.hits[0] > 0 ? 1 : 0) + (b.hits[1] > 0 ? 1 : 0), 0),
      total: r.branches.length * 2,
    },
    functions: { hit: r.functions.filter((f) => f.hits > 0).length, total: r.functions.length },
    states: { hit: r.states.filter((s) => s.hits > 0).length, total: r.states.length },
  }
}

export function sumMetrics(list: ReadonlyArray<ReportMetrics>): ReportMetrics {
  const total: ReportMetrics = {
    statements: { hit: 0, total: 0 },
    branches: { hit: 0, total: 0 },
    functions: { hit: 0, total: 0 },
    states: { hit: 0, total: 0 },
  }
  for (const m of list) {
    for (const k of METRIC_KEYS) {
      total[k].hit += m[k].hit
      total[k].total += m[k].total
    }
  }
  return total
}

export function lineHitMap(r: CoverageReport): Map<number, number> {
  const map = new Map<number, number>()
  for (const s of r.statements) map.set(s.line, Math.max(map.get(s.line) ?? 0, s.hits))
  return map
}

export function functionLabel(fn: CoverageReport['functions'][number]): string {
  return fn.kind === 'event' ? `${fn.state ?? ''}::${fn.name}` : fn.name
}
