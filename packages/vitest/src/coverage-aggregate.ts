import * as fs from 'node:fs'
import { mergeReports, type CoverageReport } from '@rezless/vm'

export interface AggregateOptions {
  /**
   * Include reports for synthetic filenames (`<inline>`, names without a
   * path separator, or paths that don't exist on disk). Defaults to false
   * since these are almost always throwaway test fixtures.
   */
  readonly includeFixtures?: boolean
}

function isRealFile(filename: string): boolean {
  if (filename === '<inline>' || (!filename.includes('/') && !filename.includes('\\'))) return false
  try {
    return fs.statSync(filename).isFile()
  } catch {
    return false
  }
}

/**
 * Group reports by `(filename, source)`, summing hits for identical scripts and
 * appending `#<n>` when distinct scripts still share a filename.
 */
export function aggregateReports(
  dumps: ReadonlyArray<CoverageReport>,
  opts: AggregateOptions = {},
): CoverageReport[] {
  const filtered = (opts.includeFixtures ?? false) ? dumps : dumps.filter((r) => isRealFile(r.filename))

  const byKey = new Map<string, CoverageReport[]>()
  for (const r of filtered) {
    // Include source so distinct scripts under the same filename keep separate coverage plans.
    const key = `${r.filename}\0${r.source}`
    let list = byKey.get(key)
    if (!list) {
      list = []
      byKey.set(key, list)
    }
    list.push(r)
  }

  const seen = new Map<string, number>()
  const merged = [...byKey.values()].map((list) => {
    const report = list.length === 1 ? list[0]! : mergeReports(list)
    const n = seen.get(report.filename) ?? 0
    seen.set(report.filename, n + 1)
    return n === 0 ? report : { ...report, filename: `${report.filename}#${n}` }
  })

  return merged.sort((a, b) => a.filename.localeCompare(b.filename))
}
