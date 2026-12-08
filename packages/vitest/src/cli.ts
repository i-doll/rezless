#!/usr/bin/env node
import * as path from 'node:path'
import { renderConsoleSummary } from './format/console.js'
import { aggregateReports } from './coverage-aggregate.js'
import { clearWorkerDumps, defaultDumpDir, readWorkerDumps } from './coverage-registry.js'
import { splitByLanguage, writeCoverage } from './coverage-write.js'

interface Options {
  outputDir: string
  sluaOutputDir: string
  dumpDir: string
  keepDumps: boolean
  silent: boolean
  includeFixtures: boolean
}

function parseArgs(argv: ReadonlyArray<string>): Options {
  const opts: Options = {
    outputDir: path.join(process.cwd(), 'coverage', 'lsl'),
    sluaOutputDir: path.join(process.cwd(), 'coverage', 'slua'),
    dumpDir: defaultDumpDir(),
    keepDumps: false,
    silent: false,
    includeFixtures: false,
  }
  const requireValue = (flag: string, i: number): string => {
    const v = argv[i + 1]
    if (v === undefined) {
      process.stderr.write(`rezless-coverage: ${flag} requires a value\n${USAGE}`)
      process.exit(2)
    }
    return v
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    switch (a) {
      case '--output':
      case '-o':
        opts.outputDir = requireValue(a, i++)
        break
      case '--slua-output':
        opts.sluaOutputDir = requireValue(a, i++)
        break
      case '--dump-dir':
        opts.dumpDir = requireValue(a, i++)
        break
      case '--keep-dumps':
        opts.keepDumps = true
        break
      case '--silent':
        opts.silent = true
        break
      case '--include-fixtures':
      case '--include-inline':
        opts.includeFixtures = true
        break
      case '-h':
      case '--help':
        process.stdout.write(USAGE)
        process.exit(0)
        break
      default:
        process.stderr.write(`unknown argument: ${a}\n${USAGE}`)
        process.exit(2)
    }
  }
  return opts
}

const USAGE = `Usage: rezless-coverage [options]

  Render LSL and SLua coverage artifacts from per-worker JSON dumps left
  behind by a test run that ran under LSL_COVERAGE=1. LSL and SLua scripts
  go to separate directories, so each can be its own coverage component.

Options:
  -o, --output <dir>      Output directory for LSL scripts (default: coverage/lsl)
      --slua-output <dir> Output directory for SLua scripts (default: coverage/slua)
      --dump-dir <dir>    Where to look for *.json dumps
                          (default: $LSL_COVERAGE_DIR or .rezless-coverage)
      --keep-dumps        Don't delete dumps after rendering
      --include-fixtures  Include reports for synthetic filenames
                          ("<inline>", names without a path, or paths that
                          don't exist on disk). Off by default — fixtures
                          are usually throwaway test scripts.
      --silent            Suppress the console summary
  -h, --help              Show this help

Workflow:
  Add '@rezless/vitest/coverage-setup' to setupFiles in vitest.config.ts, then:
  LSL_COVERAGE=1 pnpm test
  pnpm exec rezless-coverage
`

function main(): void {
  const opts = parseArgs(process.argv.slice(2))

  const dumps = readWorkerDumps(opts.dumpDir, (full, err) => {
    process.stderr.write(`rezless-coverage: skipping malformed dump ${full}: ${err.message}\n`)
  })
  if (dumps.length === 0) {
    process.stderr.write(
      `rezless-coverage: no dumps found in ${opts.dumpDir}.\n` +
        '  Did you run your tests with LSL_COVERAGE=1? Without LslCoverageReporter,\n' +
        "  that also needs '@rezless/vitest/coverage-setup' in your Vitest setupFiles.\n",
    )
    process.exit(1)
  }

  const merged = aggregateReports(dumps, { includeFixtures: opts.includeFixtures })
  if (merged.length === 0) {
    const hint = opts.includeFixtures
      ? '\n'
      : '\n  All collected reports look like test fixtures (no real on-disk path).\n' +
        '  Re-run with --include-fixtures to keep them.\n'
    process.stderr.write(`rezless-coverage: no coverable scripts after filtering.${hint}`)
    process.exit(1)
  }

  const { lsl, slua } = splitByLanguage(merged)
  const written = [
    ...(lsl.length > 0 ? writeCoverage(opts.outputDir, lsl) : []),
    ...(slua.length > 0 ? writeCoverage(opts.sluaOutputDir, slua) : []),
  ]

  if (!opts.silent) {
    process.stdout.write('\n' + renderConsoleSummary(merged))
    process.stdout.write('\n' + written.map((file) => `Wrote ${file}\n`).join(''))
  }

  if (!opts.keepDumps) clearWorkerDumps(opts.dumpDir)
}

main()
