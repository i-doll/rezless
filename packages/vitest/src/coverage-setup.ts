import { afterAll } from 'vitest'
import { drainSnapshots, isCoverageEnabled, writeWorkerDump } from './coverage-registry.js'

// Vitest stops workers without firing process 'exit' hooks, so each test file
// drains its snapshots here in afterAll.
afterAll(() => {
  const reports = drainSnapshots()
  if (reports.length === 0 || !isCoverageEnabled()) return
  try {
    writeWorkerDump(reports)
  } catch {
    // Best-effort: afterAll failures must not fail tests.
  }
})
