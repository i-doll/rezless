import * as fs from 'node:fs'
import * as path from 'node:path'
import type { Script, CoverageReport } from '@rezless/vm'

const liveScripts = new Set<Script>()
let exitHookInstalled = false

export function isCoverageEnabled(): boolean {
  return process.env['LSL_COVERAGE'] === '1'
}

export function defaultDumpDir(): string {
  return process.env['LSL_COVERAGE_DIR'] ?? path.join(process.cwd(), '.rezless-coverage')
}

export function writeWorkerDump(reports: ReadonlyArray<CoverageReport>, dir = defaultDumpDir()): void {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`)
  fs.writeFileSync(file, JSON.stringify(reports))
}

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  /* istanbul ignore next -- process 'exit' fires after V8 collects worker coverage */
  process.on('exit', () => {
    const reports = drainSnapshots()
    if (reports.length === 0) return
    try {
      writeWorkerDump(reports)
    } catch {
      // Exit handlers must not throw.
    }
  })
}

export function registerScript(script: Script): void {
  installExitHook()
  liveScripts.add(script)
}

/** Pull a coverage snapshot from every registered Script and clear the registry. */
export function drainSnapshots(): CoverageReport[] {
  const out: CoverageReport[] = []
  for (const s of liveScripts) {
    const r = s.coverage
    if (r) out.push(r)
  }
  liveScripts.clear()
  return out
}

/** Read every per-worker JSON dump written in `dir`, skipping malformed entries. */
export function readWorkerDumps(
  dir = defaultDumpDir(),
  onError?: (file: string, err: Error) => void,
): CoverageReport[] {
  if (!fs.existsSync(dir)) return []
  const out: CoverageReport[] = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    const full = path.join(dir, name)
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as CoverageReport[]
      for (const r of parsed) out.push(r)
    } catch (e) {
      onError?.(full, e as Error)
    }
  }
  return out
}

export function clearWorkerDumps(dir = defaultDumpDir()): void {
  if (!fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      fs.unlinkSync(path.join(dir, name))
    } catch {
      /* ignore */
    }
  }
}
