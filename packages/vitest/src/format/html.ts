import type { CoverageReport } from '@rezless/vm'
import { countMetrics, coverageTitle, lineHitMap, metricKeysFor, sumMetrics, type MetricKey, type ReportMetrics } from './metrics.js'

const METRIC_LABELS: Record<MetricKey, string> = {
  statements: 'Statements',
  branches: 'Branches',
  functions: 'Functions',
  states: 'States',
}

interface Labels {
  title: string
  keys: ReadonlyArray<MetricKey>
}

interface SummaryRow {
  filename: string
  slug: string
  metrics: ReportMetrics
}

export function renderHtml(reports: ReadonlyArray<CoverageReport>): Map<string, string> {
  const out = new Map<string, string>()
  const summary: SummaryRow[] = []
  const slugCounts = new Map<string, number>()
  const labels: Labels = { title: coverageTitle(reports), keys: metricKeysFor(reports) }

  for (const r of reports) {
    const base = slugFor(r.filename)
    const n = slugCounts.get(base) ?? 0
    slugCounts.set(base, n + 1)
    const slug = n === 0 ? base : `${base}-${n}`
    const metrics = countMetrics(r)
    out.set(`${slug}.html`, renderFile(r, metrics, labels))
    summary.push({ filename: r.filename, slug, metrics })
  }

  out.set('index.html', renderIndex(summary, labels))
  out.set('style.css', STYLE_CSS)
  return out
}

function pct(hit: number, total: number): { text: string; cls: string } {
  if (total === 0) return { text: 'n/a', cls: 'na' }
  const v = (hit / total) * 100
  return { text: `${v.toFixed(1)}%`, cls: v >= 90 ? 'good' : v >= 60 ? 'medium' : 'bad' }
}

function page(title: string, header: string, main: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <header>
    ${header}
  </header>
  <main>
    ${main}
  </main>
</body>
</html>
`
}

function renderIndex(rows: ReadonlyArray<SummaryRow>, { title, keys }: Labels): string {
  const total = sumMetrics(rows.map((r) => r.metrics))
  const metricCells = (m: ReportMetrics, withFrac: boolean) =>
    keys.map((k) => {
      const p = pct(m[k].hit, m[k].total)
      return `<td class="${p.cls}">${p.text}${withFrac ? ` <span class="frac">${m[k].hit}/${m[k].total}</span>` : ''}</td>`
    }).join('\n      ')

  const totalRow = `<tr class="totals">
      <th>All files</th>
      ${metricCells(total, false)}
    </tr>`
  const fileRows = rows
    .map(
      (r) => `<tr>
        <td><a href="${esc(r.slug)}.html">${esc(r.filename)}</a></td>
        ${metricCells(r.metrics, true)}
      </tr>`,
    )
    .join('\n')

  return page(
    title,
    `<h1>${title}</h1>`,
    `<table class="summary">
      <thead>
        <tr>
          <th>File</th>
          ${keys.map((k) => `<th>${METRIC_LABELS[k]}</th>`).join('\n          ')}
        </tr>
      </thead>
      <tbody>
        ${totalRow}
        ${fileRows}
      </tbody>
    </table>`,
  )
}

function renderFile(r: CoverageReport, sum: ReportMetrics, { title, keys }: Labels): string {
  const lineHits = lineHitMap(r)
  const lineBranchPartial = new Set<number>()
  for (const b of r.branches) {
    if (b.hits[0] === 0 || b.hits[1] === 0) lineBranchPartial.add(b.line)
  }

  const rendered = r.source
    .split('\n')
    .map((text, i) => {
      const lineNo = i + 1
      const hits = lineHits.get(lineNo)
      let cls = 'noncode'
      let countLabel = ''
      if (hits !== undefined) {
        cls = hits > 0 ? (lineBranchPartial.has(lineNo) ? 'partial' : 'hit') : 'miss'
        countLabel = String(hits)
      }
      return `<tr class="${cls}"><td class="ln">${lineNo}</td><td class="ct">${countLabel}</td><td class="src">${esc(text) || '&nbsp;'}</td></tr>`
    })
    .join('\n')

  const meta = keys.map((k) => {
    const p = pct(sum[k].hit, sum[k].total)
    return `<li>${METRIC_LABELS[k]} <span class="${p.cls}">${p.text}</span> <span class="frac">${sum[k].hit}/${sum[k].total}</span></li>`
  }).join('\n      ')

  return page(
    `${esc(r.filename)} — ${title}`,
    `<h1><a href="index.html">${title}</a> &raquo; ${esc(r.filename)}</h1>
    <ul class="meta">
      ${meta}
    </ul>`,
    `<table class="source">
      <tbody>
        ${rendered}
      </tbody>
    </table>`,
  )
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function slugFor(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'inline'
}

const STYLE_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fff;
  --fg: #111;
  --muted: #666;
  --hit: #c8e6c9;
  --miss: #ffcdd2;
  --partial: #fff59d;
  --noncode: transparent;
  --frac: #888;
  --good: #2e7d32;
  --medium: #f9a825;
  --bad: #c62828;
  --na: #888;
  --link: #1565c0;
  --border: #e0e0e0;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1a1a1a;
    --fg: #e0e0e0;
    --muted: #999;
    --hit: #1b3a1f;
    --miss: #3a1b1b;
    --partial: #3a361b;
    --frac: #777;
    --good: #66bb6a;
    --medium: #ffd54f;
    --bad: #ef5350;
    --na: #888;
    --link: #64b5f6;
    --border: #333;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
header {
  border-bottom: 1px solid var(--border);
  padding: 16px 24px;
}
header h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
header h1 a { color: var(--link); text-decoration: none; }
header h1 a:hover { text-decoration: underline; }
.meta { list-style: none; padding: 0; margin: 0; display: flex; gap: 24px; flex-wrap: wrap; color: var(--muted); }
.meta li { font-size: 13px; }
main { padding: 16px 24px; }
table.summary { border-collapse: collapse; width: 100%; }
table.summary th, table.summary td { padding: 8px 12px; text-align: left; border-bottom: 1px solid var(--border); }
table.summary th { font-weight: 600; font-size: 12px; text-transform: uppercase; color: var(--muted); }
table.summary td a { color: var(--link); text-decoration: none; }
table.summary td a:hover { text-decoration: underline; }
table.summary tr.totals { font-weight: 600; background: rgba(0, 0, 0, 0.03); }
@media (prefers-color-scheme: dark) {
  table.summary tr.totals { background: rgba(255, 255, 255, 0.05); }
}
.frac { color: var(--frac); font-size: 11px; }
.good { color: var(--good); }
.medium { color: var(--medium); }
.bad { color: var(--bad); }
.na { color: var(--na); }
table.source {
  border-collapse: collapse;
  width: 100%;
  font: 13px/1.5 ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
table.source td { padding: 0 8px; vertical-align: top; }
table.source td.ln { width: 4em; text-align: right; color: var(--muted); user-select: none; }
table.source td.ct { width: 4em; text-align: right; color: var(--muted); user-select: none; }
table.source td.src { white-space: pre; }
table.source tr.hit { background: var(--hit); }
table.source tr.miss { background: var(--miss); }
table.source tr.partial { background: var(--partial); }
table.source tr.noncode { background: var(--noncode); }
`
