import type { CoverageReport } from '@rezless/vm'
import { countMetrics, sumMetrics, type MetricCount, type ReportMetrics } from './metrics.js'

export interface MetricSummary {
  readonly total: number
  readonly covered: number
  readonly skipped: 0
  readonly pct: number
}

export interface FileSummary {
  readonly statements: MetricSummary
  readonly branches: MetricSummary
  readonly functions: MetricSummary
  readonly states: MetricSummary
}

export interface CoverageSummary {
  readonly total: FileSummary
  readonly [filename: string]: FileSummary
}

function metric({ hit, total }: MetricCount): MetricSummary {
  const pct = total === 0 ? 100 : (hit / total) * 100
  return { total, covered: hit, skipped: 0, pct: Number(pct.toFixed(2)) }
}

function toFileSummary(m: ReportMetrics): FileSummary {
  return {
    statements: metric(m.statements),
    branches: metric(m.branches),
    functions: metric(m.functions),
    states: metric(m.states),
  }
}

export function renderSummary(reports: ReadonlyArray<CoverageReport>): CoverageSummary {
  const out: { [filename: string]: FileSummary } = {}
  const all: ReportMetrics[] = []
  for (const r of reports) {
    const m = countMetrics(r)
    all.push(m)
    out[r.filename] = toFileSummary(m)
  }
  // Spread `out` before `total` so a file named "total" cannot shadow the aggregate.
  return { ...out, total: toFileSummary(sumMetrics(all)) }
}
