import * as path from 'node:path'
import type { CoverageReport } from '@rezless/vm'
import { functionLabel, lineHitMap } from './metrics.js'

function sourcePath(filename: string, rootDir: string): string {
  if (!path.isAbsolute(filename)) return filename
  return path.relative(rootDir, filename).split(path.sep).join('/')
}

/** Render an LCOV `lcov.info` document, making absolute filenames relative to `rootDir`. */
export function renderLcov(
  reports: ReadonlyArray<CoverageReport>,
  rootDir: string = process.cwd(),
): string {
  const out: string[] = []
  for (const r of reports) {
    out.push(`SF:${sourcePath(r.filename, rootDir)}`)
    for (const fn of r.functions) out.push(`FN:${fn.line},${functionLabel(fn)}`)
    for (const fn of r.functions) out.push(`FNDA:${fn.hits},${functionLabel(fn)}`)
    out.push(`FNF:${r.functions.length}`)
    out.push(`FNH:${r.functions.filter((fn) => fn.hits > 0).length}`)

    const lines = [...lineHitMap(r).entries()].sort((a, b) => a[0] - b[0])
    for (const [line, hits] of lines) out.push(`DA:${line},${hits}`)

    let brHit = 0
    for (const b of r.branches) {
      const [t, f] = b.hits
      out.push(`BRDA:${b.line},${b.id},0,${t}`)
      out.push(`BRDA:${b.line},${b.id},1,${f}`)
      if (t > 0) brHit++
      if (f > 0) brHit++
    }
    out.push(`BRF:${r.branches.length * 2}`)
    out.push(`BRH:${brHit}`)
    out.push(`LF:${lines.length}`)
    out.push(`LH:${lines.filter(([, hits]) => hits > 0).length}`)
    out.push('end_of_record')
  }
  return out.join('\n') + '\n'
}
