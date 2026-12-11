import { describe, it, expect, vi, afterEach } from 'vitest'
import { parse } from '@rezless/parser'
import { Script } from '../src/script.js'
import { Prim } from '../src/prim.js'
import { mergeReports } from '../src/coverage.js'

const ORIGINAL = `integer USES_PROPS = FALSE;
default {
    state_entry() {
        if (USES_PROPS) llSay(0, "props");
        else llSay(0, "plain");
    }
}
`

afterEach(() => {
  vi.restoreAllMocks()
})

function lsl(source: string, options: ConstructorParameters<typeof Script>[1] = {}): Script {
  const { script: ast } = parse(source, 'edited.lsl')
  return new Script(ast, { filename: 'edited.lsl', source, coverage: true, ...options })
}

describe('coverageAs (LSL)', () => {
  it('reports an edited copy under the original file, with its hits on the original lines', () => {
    const edited = ORIGINAL.replace('FALSE', 'TRUE')
    const s = lsl(edited, { coverageAs: { filename: 'scripts/props.lsl', source: ORIGINAL } })
    s.start()
    const r = s.coverage!
    expect(r.filename).toBe('scripts/props.lsl')
    expect(r.source).toBe(ORIGINAL)
    expect(r.branches.find((b) => b.line === 4)!.hits).toEqual([1, 0])
    expect(r.statements.filter((st) => st.line === 4 && st.kind === 'ExpressionStatement')[0]!.hits).toBe(1)
    expect(r.functions.find((f) => f.name === 'state_entry')!.hits).toBe(1)
    expect(r.states.find((st) => st.name === 'default')!.hits).toBe(1)
  })

  it('merges with a run of the original, so both branches count', () => {
    const original = lsl(ORIGINAL, { filename: 'scripts/props.lsl' })
    original.start()
    const copy = lsl(ORIGINAL.replace('FALSE', 'TRUE'), { coverageAs: { filename: 'scripts/props.lsl', source: ORIGINAL } })
    copy.start()
    const merged = mergeReports([original.coverage!, copy.coverage!])
    expect(merged.branches.find((b) => b.line === 4)!.hits).toEqual([1, 1])
    expect(merged.statements.filter((st) => st.hits === 0)).toEqual([])
  })

  it('counts items on an edited line that sit where the original has them', () => {
    const original = `default {
    state_entry() {
        llSay(0, "a");
    }
}
`
    const edited = original.replace('llSay(0, "a");', 'llSay(0, "a"); llSay(0, "b");')
    const s = lsl(edited, { coverageAs: { filename: 'o.lsl', source: original } })
    s.start()
    const r = s.coverage!
    // The added second statement has no counterpart in the original; the first still counts.
    expect(r.statements.filter((st) => st.line === 3).map((st) => st.hits)).toEqual([1])
    expect(r.functions[0]!.hits).toBe(1)
  })

  it('merges the branch of an if line the edit only added a comment to', () => {
    const original = lsl(ORIGINAL, { filename: 'o.lsl' })
    original.start()
    const edited = ORIGINAL.replace('FALSE', 'TRUE').replace('llSay(0, "props");', 'llSay(0, "props"); // copy')
    const copy = lsl(edited, { coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    copy.start()
    expect(mergeReports([original.coverage!, copy.coverage!]).branches.find((b) => b.line === 4)!.hits).toEqual([1, 1])
  })

  it('merges the branch of an if line the edit indented by one space', () => {
    const original = lsl(ORIGINAL, { filename: 'o.lsl' })
    original.start()
    const edited = ORIGINAL.replace('FALSE', 'TRUE').replace('        if (USES_PROPS)', '         if (USES_PROPS)')
    const copy = lsl(edited, { coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    copy.start()
    expect(copy.coverage!.branches.find((b) => b.line === 4)!.hits).toEqual([1, 0])
    expect(mergeReports([original.coverage!, copy.coverage!]).branches.find((b) => b.line === 4)!.hits).toEqual([1, 1])
  })

  it('pairs two branches on one line in order', () => {
    const twoOnALine = `integer A = FALSE;
integer B = FALSE;
default {
    state_entry() {
        if (A) llSay(0, "a"); if (B) llSay(0, "b");
    }
}
`
    const original = lsl(twoOnALine, { filename: 'two.lsl' })
    original.start()
    const edited = twoOnALine.replace('A = FALSE', 'A = TRUE').replace('        if (A)', '          if (A)').replace('; if (B)', ';   if (B)')
    const copy = lsl(edited, { coverageAs: { filename: 'two.lsl', source: twoOnALine } })
    copy.start()
    const merged = mergeReports([original.coverage!, copy.coverage!])
    expect(merged.branches.filter((b) => b.line === 5).map((b) => b.hits)).toEqual([[1, 1], [0, 2]])
  })

  it('keeps its own report and warns once when the line count differs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edited = ORIGINAL.replace('default {', '\ndefault {')
    const s = lsl(edited, { filename: 'longer.lsl', coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    s.start()
    const r = s.coverage!
    expect(r.filename).toBe('longer.lsl')
    expect(r.source).toBe(edited)
    expect(r.functions.find((f) => f.name === 'state_entry')!.hits).toBe(1)
    lsl(edited, { filename: 'longer.lsl', coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    expect(warn.mock.calls).toEqual([['coverageAs: longer.lsl has 8 lines but o.lsl has 7, so longer.lsl keeps its own coverage report']])
  })

  it('refuses an original that does not parse', () => {
    expect(() => lsl(ORIGINAL, { coverageAs: { filename: 'o.lsl', source: ORIGINAL.replace('default {', 'default') } })).toThrow(/o\.lsl/)
  })

  it('loads a copy with a different line count without a warning when coverage is off', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = lsl(`// note\n${ORIGINAL}`, { filename: 'quiet.lsl', coverage: false, coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    s.start()
    expect(s.coverage).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('counts a copy rezzed into another prim under the original', () => {
    const s = lsl(ORIGINAL.replace('FALSE', 'TRUE'), { coverageAs: { filename: 'o.lsl', source: ORIGINAL } })
    s.start()
    const other = new Prim({ key: '22222222-2222-2222-2222-222222222222', name: 'Other' })
    s.linkset.addPrim(other)
    const copy = s.copyTo(other, { fresh: true })
    copy.start()
    expect(copy.coverage!.filename).toBe('o.lsl')
    expect(s.coverage!.branches[0]!.hits).toEqual([2, 0])
  })
})

const SLUA_ORIGINAL = `local USES_PROPS = false
if USES_PROPS then
  ll.OwnerSay("props")
else
  ll.OwnerSay("plain")
end
`

describe('coverageAs (SLua)', () => {
  it('reports an edited copy under the original file', () => {
    const edited = SLUA_ORIGINAL.replace('false', 'true')
    const s = Script.fromSlua(edited, { filename: 'edited.luau', coverage: true, coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL } })
    s.start()
    const r = s.coverage!
    expect(r.language).toBe('slua')
    expect(r.filename).toBe('props.luau')
    expect(r.source).toBe(SLUA_ORIGINAL)
    expect(r.statements.find((st) => st.line === 3)!.hits).toBe(1)
    expect(r.statements.find((st) => st.line === 5)!.hits).toBe(0)
    // Line 1 is the edited line; its statement still sits where the original's does.
    expect(r.statements.find((st) => st.line === 1)!.hits).toBe(1)
  })

  it('merges the branch of an if line the edit only added a comment to', () => {
    const original = Script.fromSlua(SLUA_ORIGINAL, { filename: 'props.luau', coverage: true })
    original.start()
    const edited = SLUA_ORIGINAL.replace('false', 'true').replace('if USES_PROPS then', 'if USES_PROPS then -- copy')
    const copy = Script.fromSlua(edited, { coverage: true, coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL } })
    copy.start()
    expect(mergeReports([original.coverage!, copy.coverage!]).branches.find((b) => b.line === 2)!.hits).toEqual([1, 1])
  })

  it('merges the branch of an if line the edit indented by one space', () => {
    const original = Script.fromSlua(SLUA_ORIGINAL, { filename: 'props.luau', coverage: true })
    original.start()
    const edited = SLUA_ORIGINAL.replace('false', 'true').replace('if USES_PROPS then', ' if USES_PROPS then')
    const copy = Script.fromSlua(edited, { coverage: true, coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL } })
    copy.start()
    expect(mergeReports([original.coverage!, copy.coverage!]).branches.find((b) => b.line === 2)!.hits).toEqual([1, 1])
  })

  it('pairs two branches on one line in order', () => {
    const twoOnALine = 'local a, b = false, false\nif a then ll.OwnerSay("a") end if b then ll.OwnerSay("b") end\n'
    const original = Script.fromSlua(twoOnALine, { filename: 'two.luau', coverage: true })
    original.start()
    const edited = twoOnALine.replace('false, false', 'true, false').replace('if a then', '  if a then').replace('end if b', 'end   if b')
    const copy = Script.fromSlua(edited, { coverage: true, coverageAs: { filename: 'two.luau', source: twoOnALine } })
    copy.start()
    const merged = mergeReports([original.coverage!, copy.coverage!])
    expect(merged.branches.filter((b) => b.line === 2).map((b) => b.hits)).toEqual([[1, 1], [0, 2]])
  })

  it('counts a fresh copy in another prim under the original', () => {
    const s = Script.fromSlua(SLUA_ORIGINAL.replace('false', 'true'), { coverage: true, coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL } })
    s.start()
    const other = new Prim({ key: '22222222-2222-2222-2222-222222222222', name: 'Other' })
    s.linkset.addPrim(other)
    s.copyTo(other, { fresh: true }).start()
    expect(s.coverage!.statements.find((st) => st.line === 3)!.hits).toBe(2)
  })

  it('keeps the mapping across ll.ResetScript', () => {
    const original = 'local USES_PROPS = false\nif USES_PROPS then ll.OwnerSay("props") end\nLLEvents:on("touch_start", function() ll.ResetScript() end)\n'
    const s = Script.fromSlua(original.replace('false', 'true'), { coverage: true, coverageAs: { filename: 'props.luau', source: original } })
    s.start()
    s.fire('touch_start', { num_detected: 1, detected: [{ key: 'a', name: 'A' }] })
    const r = s.coverage!
    expect(r.filename).toBe('props.luau')
    expect(r.branches.find((b) => b.line === 2)!.hits).toEqual([2, 0])
  })

  it('merges with a run of the original', () => {
    const original = Script.fromSlua(SLUA_ORIGINAL, { filename: 'props.luau', coverage: true })
    original.start()
    const copy = Script.fromSlua(SLUA_ORIGINAL.replace('false', 'true'), {
      filename: 'edited.luau',
      coverage: true,
      coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL },
    })
    copy.start()
    const merged = mergeReports([original.coverage!, copy.coverage!])
    expect(merged.branches.find((b) => b.line === 2)!.hits).toEqual([1, 1])
    expect(merged.statements.find((st) => st.line === 3)!.hits).toBe(1)
    expect(merged.statements.find((st) => st.line === 5)!.hits).toBe(1)
  })

  it('keeps its own report when the line count differs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edited = `-- added\n${SLUA_ORIGINAL}`
    const s = Script.fromSlua(edited, { filename: 'longer.luau', coverage: true, coverageAs: { filename: 'props.luau', source: SLUA_ORIGINAL } })
    s.start()
    const r = s.coverage!
    expect(r.filename).toBe('longer.luau')
    expect(r.source).toBe(edited)
    expect(r.statements.find((st) => st.line === 6)!.hits).toBe(1)
    expect(warn).toHaveBeenCalledWith('coverageAs: longer.luau has 7 lines but props.luau has 6, so longer.luau keeps its own coverage report')
  })
})
