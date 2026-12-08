import type { CoverageReport } from '@rezless/vm'
import { METRIC_KEYS, countMetrics, sumMetrics, type ReportMetrics } from './metrics.js'

function pct(hit: number, total: number): string {
  return total === 0 ? '  n/a  ' : `${((hit / total) * 100).toFixed(1)}%`.padStart(7)
}

function formatRow(label: string, m: ReportMetrics, fileColW: number): string {
  return [label.padEnd(fileColW), ...METRIC_KEYS.map((k) => pct(m[k].hit, m[k].total))].join(' | ')
}

export function renderConsoleSummary(reports: ReadonlyArray<CoverageReport>): string {
  if (reports.length === 0) return 'No LSL coverage collected.\n'
  const rows = reports.map((r) => ({ filename: r.filename, metrics: countMetrics(r) }))
  const total = sumMetrics(rows.map((r) => r.metrics))
  const fileColW = Math.max(...rows.map((r) => r.filename.length), 'all files'.length, 'File'.length)
  const header = ['File'.padEnd(fileColW), ...['Stmts', 'Branch', 'Fns', 'States'].map((h) => h.padEnd(7))].join(' | ')
  const sep = '-'.repeat(header.length)
  return [
    'LSL coverage',
    sep,
    header,
    sep,
    ...rows.map((r) => formatRow(r.filename, r.metrics, fileColW)),
    sep,
    formatRow('all files', total, fileColW),
    sep,
    '',
  ].join('\n')
}
