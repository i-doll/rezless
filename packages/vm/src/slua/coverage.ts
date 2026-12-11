import { CoverageCollector } from '../coverage.js'
import type { BranchKind, CoverageAs, CoveragePlan, CoverageReport, StatementKind } from '../coverage.js'
import { SluaEngine } from './engine.js'
import type { SluaHost, SluaPlanEntry } from './engine.js'

/**
 * Coverage for an SLua script. The VM counts statements, branch outcomes and
 * function entries through the instrumentation its compiler step adds; this
 * collector sums those counts over every VM instance the script has had
 * (each llResetScript starts a new one, and copies share their original's
 * collector).
 */
export class SluaCoverage extends CoverageCollector {
  private engines: SluaEngine[] = []
  private readonly retired: Counts

  constructor(entries: ReadonlyArray<SluaPlanEntry>, filename: string, source: string) {
    super(planFrom(entries, filename, source))
    this.retired = zeroCounts(this.plan)
  }

  /** Count `engine`'s hits from now on. */
  attach(engine: SluaEngine): void {
    this.engines.push(engine)
  }

  /** Stop following `engine`, keeping the hits it has counted. */
  retire(engine: SluaEngine): void {
    // Once only: a dead script can be marked dead again, or reset.
    if (!this.engines.includes(engine)) return
    this.engines = this.engines.filter((e) => e !== engine)
    addCounts(this.retired, engine.hits())
  }

  override snapshot(): CoverageReport {
    const counts = {
      statements: [...this.retired.statements],
      branches: [...this.retired.branches],
      functions: [...this.retired.functions],
    }
    // Every VM counts into arrays the plan's size.
    for (const e of this.engines) addCounts(counts, e.hits())
    const { statements, branches, functions } = counts
    const { plan } = this
    return Object.freeze({
      language: 'slua' as const,
      filename: plan.filename,
      source: plan.source,
      statements: plan.statements.map((s) => ({ ...s, hits: statements[s.id]! })),
      branches: plan.branches.map((b) => ({
        ...b,
        hits: [branches[b.id * 2]!, branches[b.id * 2 + 1]!] as const,
      })),
      functions: plan.functions.map((f) => ({ ...f, hits: functions[f.id]! })),
      states: [],
    })
  }
}

interface Counts {
  readonly statements: number[]
  readonly branches: number[]
  readonly functions: number[]
}

function zeroCounts(plan: CoveragePlan): Counts {
  const zeros = (n: number) => Array.from({ length: n }, () => 0)
  return { statements: zeros(plan.statements.length), branches: zeros(plan.branches.length * 2), functions: zeros(plan.functions.length) }
}

function add(into: number[], from: ArrayLike<number>): void {
  for (let i = 0; i < from.length; i++) into[i]! += from[i]!
}

function addCounts(into: Counts, from: { statements: ArrayLike<number>; branches: ArrayLike<number>; functions: ArrayLike<number> }): void {
  add(into.statements, from.statements)
  add(into.branches, from.branches)
  add(into.functions, from.functions)
}

function planFrom(entries: ReadonlyArray<SluaPlanEntry>, filename: string, source: string): CoveragePlan {
  const at = (e: SluaPlanEntry) => ({ id: e.id, line: e.line, col: e.col })
  return {
    filename,
    source,
    statements: entries.filter((e) => e.t === 's').map((e) => ({ ...at(e), kind: e.kind as StatementKind })),
    branches: entries
      .filter((e) => e.t === 'b')
      .map((e) => ({ ...at(e), kind: e.kind as BranchKind, hasElse: e.else })),
    functions: entries
      .filter((e) => e.t === 'f')
      .map((e) => ({
        ...at(e),
        name: e.name,
        kind: e.kind === 'event' ? ('event' as const) : ('function' as const),
        ...(e.kind === 'event' ? { state: 'LLEvents' } : {}),
      })),
    states: [],
  }
}

/** An empty report on `target`'s SLua source, to map an edited copy's hits onto. */
export function sluaCoverageAs(target: CoverageAs): CoverageReport {
  // Compiling runs none of the script; the VM only reads the time while it starts up.
  const engine = new SluaEngine({ unixTime: () => 0 } as SluaHost, target.filename, target.source, true)
  return new SluaCoverage(engine.plan, target.filename, target.source).snapshot()
}
