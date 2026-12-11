import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { loadScript, loadLinkset } from '../src/index.js'
import { aggregateReports } from '../src/coverage-aggregate.js'

const ORIGINAL = `integer USES_PROPS = FALSE;
default {
    state_entry() {
        if (USES_PROPS) llSay(0, "props");
        else llSay(0, "plain");
    }
}
`

function materialize(name: string, body: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lslcov-as-')), name)
  fs.writeFileSync(file, body)
  return file
}

describe('coverageAs', () => {
  it('merges an edited copy loaded with loadScript into the original file', async () => {
    const file = materialize('props.lsl', ORIGINAL)
    const original = await loadScript({ source: ORIGINAL, filename: file, coverage: true })
    original.start()
    const copy = await loadScript({ source: ORIGINAL.replace('FALSE', 'TRUE'), coverage: true, coverageAs: file })
    copy.start()
    const out = aggregateReports([original.coverage!, copy.coverage!])
    expect(out).toHaveLength(1)
    expect(out[0]!.filename).toBe(file)
    expect(out[0]!.branches[0]!.hits).toEqual([1, 1])
  })

  it('counts an edited copy in a linkset toward the original file', async () => {
    const file = materialize('props.lsl', ORIGINAL)
    const { scripts } = await loadLinkset({
      prims: [{ name: 'Root', scripts: [{ source: { source: ORIGINAL.replace('FALSE', 'TRUE') }, name: 'props', coverage: true, coverageAs: file }] }],
    })
    scripts['props']!.start()
    const [report] = aggregateReports([scripts['props']!.coverage!])
    expect(report!.filename).toBe(file)
    expect(report!.branches[0]!.hits).toEqual([1, 0])
  })

  it('maps an SLua copy onto its original', async () => {
    const source = 'local USES_PROPS = false\nif USES_PROPS then\n  ll.OwnerSay("props")\nend\n'
    const file = materialize('props.luau', source)
    const copy = await loadScript({ source: source.replace('false', 'true'), language: 'slua', coverage: true, coverageAs: file })
    copy.start()
    expect(copy.coverage!.filename).toBe(file)
    expect(copy.coverage!.statements.find((s) => s.line === 3)!.hits).toBe(1)
  })

  it('runs an inline copy of an SLua file as SLua without a language', async () => {
    const source = 'local USES_PROPS = false\nif USES_PROPS then\n  ll.OwnerSay("props")\nend\n'
    const file = materialize('props.luau', source)
    const edited = source.replace('false', 'true')
    const copy = await loadScript({ source: edited, coverage: true, coverageAs: file })
    expect(copy.language).toBe('slua')
    const { scripts } = await loadLinkset({ prims: [{ name: 'Root', scripts: [{ source: { source: edited }, name: 'props', coverageAs: file }] }] })
    expect(scripts['props']!.language).toBe('slua')
    // A filename or language of its own still decides.
    const lsl = await loadScript({ source: ORIGINAL, filename: 'copy.lsl', coverageAs: materialize('props.luau', ORIGINAL) })
    expect(lsl.language).toBe('lsl')
  })

  it('refuses an edit that adds a line', async () => {
    const file = materialize('props.lsl', ORIGINAL)
    await expect(loadScript({ source: `// note\n${ORIGINAL}`, coverageAs: file })).rejects.toThrow(/coverageAs: the source has 8 lines but .*props\.lsl has 7/)
  })
})
