import type { CoverageReport } from '@rezless/vm'
import { splitByLanguage } from '../coverage-write.js'
import { countMetrics, coverageTitle, metricKeysFor, sumMetrics, type MetricKey, type ReportMetrics } from './metrics.js'

const HEADERS: Record<MetricKey, string> = { statements: 'Stmts', branches: 'Branch', functions: 'Fns', states: 'States' }

function pct(hit: number, total: number): string {
  return total === 0 ? '  n/a  ' : `${((hit / total) * 100).toFixed(1)}%`.padStart(7)
}

function formatRow(label: string, m: ReportMetrics, keys: ReadonlyArray<MetricKey>, fileColW: number): string {
  return [label.padEnd(fileColW), ...keys.map((k) => pct(m[k].hit, m[k].total))].join(' | ')
}

function renderSection(reports: ReadonlyArray<CoverageReport>): string {
  const keys = metricKeysFor(reports)
  const rows = reports.map((r) => ({ filename: r.filename, metrics: countMetrics(r) }))
  const total = sumMetrics(rows.map((r) => r.metrics))
  const fileColW = Math.max(...rows.map((r) => r.filename.length), 'all files'.length, 'File'.length)
  const header = ['File'.padEnd(fileColW), ...keys.map((k) => HEADERS[k].padEnd(7))].join(' | ')
  const sep = '-'.repeat(header.length)
  return [
    coverageTitle(reports),
    sep,
    header,
    sep,
    ...rows.map((r) => formatRow(r.filename, r.metrics, keys, fileColW)),
    sep,
    formatRow('all files', total, keys, fileColW),
    sep,
    '',
  ].join('\n')
}

export function renderConsoleSummary(reports: ReadonlyArray<CoverageReport>): string {
  if (reports.length === 0) return 'No LSL coverage collected.\n'
  const { lsl, slua } = splitByLanguage(reports)
  return [lsl, slua]
    .filter((group) => group.length > 0)
    .map(renderSection)
    .join('\n')
}
