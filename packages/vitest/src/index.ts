import './matchers.js'

export * from '@rezless/vm'
export { loadScript } from './loadScript.js'
export type { LoadScriptInput, InlineScriptInput } from './loadScript.js'
export { loadLinkset, addScript } from './loadLinkset.js'
export type {
  LinksetInput,
  PrimInput,
  ObjectInput,
  LinksetDataInput,
  ScriptInput,
  ScriptSource,
  InlineSource,
  LoadedLinkset,
} from './loadLinkset.js'

// LslCoverageReporter is intentionally kept out of the main entrypoint so test files
// don't pull in coverage report formatters; import it from '@rezless/vitest/reporter' in vitest.config.ts.

export {
  loadRlvPair,
  rlvExpectationFor,
  seedRlvInventory,
  setRlvViewerReady,
  resetRlvViewerSession,
  setRlvObjectAvailable,
} from './rlv.js'
export type { RlvFixture, RlvExpectation, RlvExpectations } from './rlv.js'
