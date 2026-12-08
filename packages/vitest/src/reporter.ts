import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderConsoleSummary } from './format/console.js'
import { splitByLanguage, writeCoverage, type CoverageWriteOptions } from './coverage-write.js'
import { isCoverageEnabled, readWorkerDumps, clearWorkerDumps } from './coverage-registry.js'
import { aggregateReports, type AggregateOptions } from './coverage-aggregate.js'

/** When the reporter should activate. */
export type ReporterMode = 'auto' | 'always' | 'never'

export interface LslCoverageReporterOptions extends CoverageWriteOptions, AggregateOptions {
  /**
   * Activation policy:
   *   - 'auto' (default): activate when Vitest's own coverage flag is on
   *     (i.e. `vitest run --coverage` or `coverage.enabled: true` in
   *     `vitest.config.ts`), or when `LSL_COVERAGE=1` is in the env.
   *   - 'always': activate every run regardless of the coverage flag.
   *   - 'never': stay dormant. Useful for conditional config.
   */
  readonly mode?: ReporterMode
  /** Output directory for LSL scripts; defaults to `<vitest reportsDirectory>/lsl` (or `coverage/lsl`). */
  readonly outputDir?: string
  /** Output directory for SLua scripts; defaults to `<vitest reportsDirectory>/slua` (or `coverage/slua`). */
  readonly sluaOutputDir?: string
  /** Skip the end-of-run console table. */
  readonly disableConsole?: boolean
}

interface VitestLike {
  config?: {
    coverage?: { enabled?: boolean; reportsDirectory?: string }
    setupFiles?: string[] | string
  }
  projects?: ReadonlyArray<{
    config?: { setupFiles?: string[] | string }
    vitenode?: unknown
  }>
}

function coverageSetupFilePath(): string {
  return fileURLToPath(new URL('./coverage-setup.js', import.meta.url))
}

/**
 * Vitest custom reporter for LSL script coverage.
 *
 * In its default `mode: 'auto'`, the reporter stays dormant unless Vitest's
 * `--coverage` flag is enabled or `LSL_COVERAGE=1` is set. When active, it
 * enables collection in test workers (`LSL_COVERAGE=1`), reads per-worker dumps
 * at end-of-run, and writes LSL reports into `<outputDir>` and SLua reports
 * into `<sluaOutputDir>` (`lcov.info`, `coverage-final.json`,
 * `coverage-summary.json`, `html/`) plus a console summary table.
 *
 * Wire it up once in `vitest.config.ts`:
 *
 *   import { LslCoverageReporter } from '@rezless/vitest/reporter'
 *   export default defineConfig({
 *     test: {
 *       reporters: ['default', new LslCoverageReporter()],
 *     },
 *   })
 */
export class LslCoverageReporter {
  private readonly opts: LslCoverageReporterOptions
  private outputDir: string | undefined
  private sluaOutputDir: string | undefined
  private active = false

  constructor(opts: LslCoverageReporterOptions = {}) {
    this.opts = opts
    this.outputDir = opts.outputDir
    this.sluaOutputDir = opts.sluaOutputDir
  }

  onInit(vitest?: VitestLike): void {
    this.active = this.shouldActivate(vitest)
    if (!this.active) return

    const reportsDir = vitest?.config?.coverage?.reportsDirectory ?? path.join(process.cwd(), 'coverage')
    this.outputDir ??= path.join(reportsDir, 'lsl')
    this.sluaOutputDir ??= path.join(reportsDir, 'slua')

    process.env['LSL_COVERAGE'] = '1'
    // Inject coverage-setup.js because Vitest stops workers without firing process 'exit' hooks.
    this.injectSetupFile(vitest)
    clearWorkerDumps()
  }

  private injectSetupFile(vitest: VitestLike | undefined): void {
    if (!vitest) return
    const setupPath = coverageSetupFilePath()
    const addTo = (target: { setupFiles?: string[] | string } | undefined): void => {
      if (!target) return
      const current = target.setupFiles
      if (Array.isArray(current)) {
        if (!current.includes(setupPath)) current.push(setupPath)
      } else if (!current) {
        target.setupFiles = [setupPath]
      } else if (current !== setupPath) {
        target.setupFiles = [current, setupPath]
      }
    }
    addTo(vitest.config)
    for (const p of vitest.projects ?? []) addTo(p.config)
  }

  onTestRunEnd(): void {
    if (!this.active) return
    const dumps = readWorkerDumps()
    if (dumps.length === 0) {
      if (!this.opts.disableConsole) process.stdout.write('No LSL coverage collected.\n')
      // Clear any malformed dump files so future runs start clean.
      clearWorkerDumps()
      return
    }
    const merged = aggregateReports(dumps, this.opts)
    if (merged.length === 0) {
      if (!this.opts.disableConsole) {
        process.stdout.write(
          'No coverable LSL scripts after filtering — pass `includeFixtures: true` to keep test fixtures.\n',
        )
      }
      clearWorkerDumps()
      return
    }
    const { lsl, slua } = splitByLanguage(merged)
    const groups = [
      { label: 'LSL', dir: this.outputDir!, reports: lsl },
      { label: 'SLua', dir: this.sluaOutputDir!, reports: slua },
    ].filter((g) => g.reports.length > 0)
    for (const g of groups) writeCoverage(g.dir, g.reports, this.opts)

    if (!this.opts.disableConsole) {
      process.stdout.write('\n' + renderConsoleSummary(merged))
      if (!this.opts.disableHtml) {
        for (const g of groups) process.stdout.write(`\n${g.label} HTML report: ${path.join(g.dir, 'html', 'index.html')}\n`)
      }
    }
    clearWorkerDumps()
  }

  private shouldActivate(vitest: VitestLike | undefined): boolean {
    const mode = this.opts.mode ?? 'auto'
    if (mode !== 'auto') return mode === 'always'
    return Boolean(vitest?.config?.coverage?.enabled) || isCoverageEnabled()
  }
}
