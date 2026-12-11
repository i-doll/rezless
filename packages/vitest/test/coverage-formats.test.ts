import { describe, it, expect } from 'vitest'
import { parse } from '@rezless/parser'
import { Script } from '@rezless/vm'
import { renderLcov } from '../src/format/lcov.js'
import { renderIstanbul } from '../src/format/istanbul.js'
import { renderConsoleSummary } from '../src/format/console.js'
import { renderHtml } from '../src/format/html.js'
import { renderSummary } from '../src/format/summary.js'

function load(source: string, filename = '/tmp/x.lsl'): Script {
  const { script: ast } = parse(source, filename)
  return new Script(ast, { filename, source, coverage: true })
}

const SAMPLE = `
integer doubled(integer x) { return x * 2; }
integer untouched(integer x) { return x + 1; }
default {
  state_entry() {
    if (1) llSay(0, "yes");
    else llSay(0, "no");
    llSay(0, (string)doubled(2));
  }
}
state idle {
  state_entry() {}
}
`

function fixtureReport() {
  const s = load(SAMPLE)
  s.start()
  return s.coverage!
}

describe('LCOV writer', () => {
  it('emits SF / FN / FNDA / DA / BRDA / end_of_record records', () => {
    const lcov = renderLcov([fixtureReport()], '/tmp')
    expect(lcov).toMatch(/^SF:x\.lsl/m)
    expect(lcov).toMatch(/FN:\d+,doubled/)
    expect(lcov).toMatch(/FNDA:1,doubled/)
    expect(lcov).toMatch(/FNDA:0,untouched/)
    expect(lcov).toMatch(/^DA:\d+,\d+/m)
    expect(lcov).toMatch(/^BRDA:\d+,\d+,0,/m)
    expect(lcov).toMatch(/^BRDA:\d+,\d+,1,/m)
    expect(lcov).toMatch(/^FNF:\d+/m)
    expect(lcov).toMatch(/^FNH:\d+/m)
    expect(lcov).toMatch(/^LF:\d+/m)
    expect(lcov).toMatch(/^LH:\d+/m)
    expect(lcov).toMatch(/^end_of_record/m)
  })

  it('counts the if-true branch as taken and false as missed', () => {
    const lcov = renderLcov([fixtureReport()])
    // The fixture has a single `if (1) ...`, so the true branch is taken
    // (count > 0) and the false branch is missed (count = 0).
    const brda = lcov.split('\n').filter((l) => l.startsWith('BRDA:'))
    const taken = brda.filter((l) => /,0,[1-9]/.test(l))
    const missed = brda.filter((l) => l.endsWith(',1,0'))
    expect(taken.length).toBeGreaterThan(0)
    expect(missed.length).toBeGreaterThan(0)
  })

  it('event handlers get state-qualified names', () => {
    const lcov = renderLcov([fixtureReport()])
    expect(lcov).toMatch(/FN:\d+,default::state_entry/)
    expect(lcov).toMatch(/FN:\d+,idle::state_entry/)
  })

  it('renders absolute filenames relative to rootDir as POSIX paths', () => {
    const s = load(SAMPLE, '/repo/examples/coverage/voter.lsl')
    s.start()
    const lcov = renderLcov([s.coverage!], '/repo')
    expect(lcov).toMatch(/^SF:examples\/coverage\/voter\.lsl$/m)
    expect(lcov).not.toMatch(/^SF:\//m)
  })

  it('passes synthetic / slash-free filenames through unchanged', () => {
    const inline = load(SAMPLE, '<inline>')
    inline.start()
    const handRolled = load(SAMPLE, 'a.lsl')
    handRolled.start()
    const lcov = renderLcov([inline.coverage!, handRolled.coverage!], '/repo')
    expect(lcov).toMatch(/^SF:<inline>$/m)
    expect(lcov).toMatch(/^SF:a\.lsl$/m)
  })
})

describe('Istanbul writer', () => {
  it('produces a well-formed coverage object per file', () => {
    const out = renderIstanbul([fixtureReport()])
    const file = out['/tmp/x.lsl']!
    expect(file.path).toBe('/tmp/x.lsl')
    expect(Object.keys(file.statementMap).length).toBeGreaterThan(0)
    expect(Object.keys(file.fnMap).length).toBeGreaterThan(0)
    expect(Object.keys(file.branchMap).length).toBe(1) // one if
    // every entry in s/f/b matches an entry in *Map
    for (const k of Object.keys(file.s)) expect(file.statementMap[k]).toBeDefined()
    for (const k of Object.keys(file.f)) expect(file.fnMap[k]).toBeDefined()
    for (const k of Object.keys(file.b)) {
      expect(file.branchMap[k]).toBeDefined()
      expect(file.b[k]!.length).toBe(2)
    }
  })

  it('marks the untouched function with hits=0', () => {
    const out = renderIstanbul([fixtureReport()])
    const file = out['/tmp/x.lsl']!
    const untouched = Object.entries(file.fnMap).find(([, v]) => v.name === 'untouched')!
    const hits = file.f[untouched[0]]!
    expect(hits).toBe(0)
  })
})

describe('Console summary writer', () => {
  it('lists each file plus an "all files" total row', () => {
    const r = fixtureReport()
    const text = renderConsoleSummary([r])
    expect(text).toContain('LSL coverage')
    expect(text).toContain('/tmp/x.lsl')
    expect(text).toContain('all files')
    expect(text).toContain('Stmts')
    expect(text).toContain('Branch')
    expect(text).toContain('Fns')
    expect(text).toContain('States')
  })

  it('handles the empty case', () => {
    expect(renderConsoleSummary([])).toContain('No LSL coverage')
  })

  it('header, separator, and data rows are all the same width', () => {
    const text = renderConsoleSummary([fixtureReport()])
    // Drop the title line and any blank trailing line; everything else is
    // either a separator or a row of the table and must be the same width.
    const lines = text
      .split('\n')
      .filter((l) => l.length > 0 && l !== 'LSL coverage')
    const widths = new Set(lines.map((l) => l.length))
    expect(widths.size).toBe(1)
  })
})

describe('Console summary by language', () => {
  const SLUA = 'local function f() return 1 end\nif ll.GetLinkNumber() > 0 then f() end'

  function sluaReport(filename = '/tmp/y.luau') {
    const s = Script.fromSlua(SLUA, { filename, source: SLUA, coverage: true })
    s.start()
    return s.coverage!
  }

  it('prints an LSL-only summary exactly as before', () => {
    expect(renderConsoleSummary([fixtureReport()])).toMatchInlineSnapshot(`
      "LSL coverage
      --------------------------------------------------
      File       | Stmts   | Branch  | Fns     | States 
      --------------------------------------------------
      /tmp/x.lsl |   60.0% |   50.0% |   50.0% |   50.0%
      --------------------------------------------------
      all files  |   60.0% |   50.0% |   50.0% |   50.0%
      --------------------------------------------------
      "
    `)
  })

  it('heads an SLua-only summary "SLua coverage", without the States column', () => {
    const text = renderConsoleSummary([sluaReport()])
    expect(text.split('\n')[0]).toBe('SLua coverage')
    expect(text).not.toContain('LSL coverage')
    expect(text).not.toContain('States')
    expect(text).toContain('/tmp/y.luau')
    const widths = new Set(text.split('\n').filter((l) => l.length > 0 && l !== 'SLua coverage').map((l) => l.length))
    expect(widths.size).toBe(1)
  })

  it('prints a mixed run as an LSL section then an SLua section, each with only its own files', () => {
    const lsl = fixtureReport()
    const text = renderConsoleSummary([sluaReport(), lsl])
    const [lslPart, sluaPart] = text.split('SLua coverage')
    expect(lslPart).toBe(renderConsoleSummary([lsl]) + '\n')
    expect('SLua coverage' + sluaPart).toBe(renderConsoleSummary([sluaReport()]))
  })
})

describe('HTML writer', () => {
  it('emits index.html, style.css, and one page per file', () => {
    const r = fixtureReport()
    const out = renderHtml([r])
    expect(out.has('index.html')).toBe(true)
    expect(out.has('style.css')).toBe(true)
    // Slug derives from the filename — `/tmp/x.lsl` becomes underscores.
    const fileEntry = [...out.keys()].find((k) => k.endsWith('.lsl.html'))
    expect(fileEntry).toBeDefined()
    expect(out.size).toBe(3)
  })

  it('marks hit lines with class="hit" and miss lines with class="miss"', () => {
    const r = fixtureReport()
    const out = renderHtml([r])
    const detail = [...out.entries()].find(([k]) => k.endsWith('.lsl.html'))![1]
    expect(detail).toMatch(/<tr class="hit">/)
    // Fixture has `else llSay(0, "no")` which never runs (test=1 always true)
    // — so at least one row should be a miss.
    expect(detail).toMatch(/<tr class="miss">/)
  })

  it('index links to per-file detail pages', () => {
    const r = fixtureReport()
    const out = renderHtml([r])
    const index = out.get('index.html')!
    const detailKey = [...out.keys()].find((k) => k.endsWith('.lsl.html'))!
    expect(index).toContain(`href="${detailKey}"`)
    expect(index).toContain('/tmp/x.lsl')
    expect(index).toContain('All files')
  })

  it('escapes HTML in source content', () => {
    const r = fixtureReport()
    const out = renderHtml([r])
    const detail = [...out.entries()].find(([k]) => k.endsWith('.lsl.html'))![1]
    // Original `(string)doubled(2)` should be escaped, not raw.
    expect(detail).toContain('(string)doubled(2)')
    expect(detail).not.toContain('<script>')
  })

  it('a per-file entry named "total" cannot shadow the aggregate', () => {
    // The summary uses 'total' as a magic key for the aggregate row. If a
    // user ever loads a fixture with filename 'total' and includeFixtures
    // is on, the aggregate must still survive (last-writer-wins puts
    // total after the spread).
    const a = load('default { state_entry() { llSay(0, "a"); } }', 'total')
    a.start()
    const b = load('default { state_entry() {} }', '/real.lsl')
    b.start()
    const summary = renderSummary([a.coverage!, b.coverage!])
    // Aggregate covers BOTH scripts: a has 2 statements (block + ExprStmt)
    // both hit, b has 1 (block) hit. So total.statements.covered === 3.
    expect(summary.total.statements.covered).toBe(3)
    expect(summary.total.statements.total).toBe(3)
  })

  it('disambiguates filenames that slug to the same string', () => {
    const a = load('default { state_entry() { llSay(0, "a"); } }', '/a/b/x.lsl')
    a.start()
    const b = load('default { state_entry() { llSay(0, "b"); } }', '/a_b/x.lsl')
    b.start()
    // Both filenames produce base slug `a_b_x.lsl` — without the
    // disambiguator, the second detail page would silently overwrite the
    // first. The fix appends `-1` to the second.
    const out = renderHtml([a.coverage!, b.coverage!])
    const detailKeys = [...out.keys()].filter(
      (k) => k.endsWith('.html') && k !== 'index.html',
    )
    expect(detailKeys.length).toBe(2)
    expect(new Set(detailKeys).size).toBe(2)
    // Both files have content distinct to their source.
    const [first, second] = detailKeys.map((k) => out.get(k)!)
    expect(first).not.toBe(second)
    // Index links both filenames, each to a different page.
    const index = out.get('index.html')!
    expect(index).toContain('/a/b/x.lsl')
    expect(index).toContain('/a_b/x.lsl')
    for (const k of detailKeys) expect(index).toContain(`href="${k}"`)
  })

  it('titles SLua reports "SLua coverage" and leaves out the States column', async () => {
    const s = Script.fromSlua('ll.Say(0, "<hi>")', { filename: '/tmp/y.luau', source: 'll.Say(0, "<hi>")', coverage: true })
    s.start()
    const out = renderHtml([s.coverage!])
    const index = out.get('index.html')!
    const detail = [...out.entries()].find(([k]) => k.endsWith('.luau.html'))![1]
    expect(index).toContain('<title>SLua coverage</title>')
    expect(index).toContain('<h1>SLua coverage</h1>')
    expect(index).not.toContain('States')
    expect(detail).toContain('<title>/tmp/y.luau — SLua coverage</title>')
    expect(detail).toContain('<a href="index.html">SLua coverage</a>')
    expect(detail).not.toContain('States')
    expect(detail).not.toContain('LSL coverage')
  })

  it('keeps the LSL title and States column for LSL reports', () => {
    const out = renderHtml([fixtureReport()])
    const index = out.get('index.html')!
    expect(index).toContain('<title>LSL coverage</title>')
    expect(index).toContain('<th>States</th>')
  })
})

describe('Istanbul writer with SLua', () => {
  it('names and/or and if-expression branches as Istanbul does', async () => {
    const { loadScript } = await import('../src/index.js')
    const s = await loadScript({
      language: 'slua',
      filename: '/tmp/y.luau',
      coverage: true,
      source: 'local a = ll.GetLinkNumber() > 0 and 1 or 2\nlocal b = if a == 1 then "x" else "y"\nwhile ll.GetLinkNumber() > 0 do end',
    })
    s.start()
    const file = renderIstanbul([s.coverage!])['/tmp/y.luau']!
    expect(Object.values(file.branchMap).map((b) => b.type).sort()).toEqual(['binary-expr', 'binary-expr', 'cond-expr', 'loop'])
  })
})
