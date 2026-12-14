import { describe, it, expect } from 'vitest'
import { loadScript } from '../src/index.js'

const said = async (source: string, language?: 'slua') => {
  const s = await loadScript(language ? { source, language, filename: 'test.luau' } : { source })
  s.start()
  return s.chat.map((c) => c.text)
}

// In JavaScript '\t' is a tab and '\\t' the two characters \ and t, so each source below holds
// real tabs where a script typed one.
describe('tabs in LSL string literals', () => {
  it('reads a typed tab as four spaces and keeps a tab made at run time', async () => {
    // In-world (main grid, Mono, Second Life Server 2026-10-21.39669442371, 2026-12-14): the
    // typed tab gave "6 a%20%20%20%20b" and "a" + llChar(9) + "b" gave "3 a%09b". Aditi, SLua
    // Tideland, Mono, two runs, 2026-12-14, source uploaded byte for byte: the same, with two
    // typed tabs 8 spaces and a typed tab beside \t 8 spaces.
    // The same source compiled to Luau on Aditi kept the typed tab ("3 a%09b", two tabs "2
    // %09%09") while \t still gave four spaces; rezless runs LSL as Mono.
    const out = await said(`string r(string s) { return (string)llStringLength(s) + " " + llEscapeURL(s); }
default {
\tstate_entry() {
\t\tllOwnerSay(r("a\tb"));
\t\tllOwnerSay(r("\t\t"));
\t\tllOwnerSay(r("a\\tb"));
\t\tllOwnerSay(r("a" + llChar(9) + "b"));
\t\tllOwnerSay(r("x\t\\ty"));
\t}
}`)
    expect(out).toEqual([
      '6 a%20%20%20%20b',
      '8 %20%20%20%20%20%20%20%20',
      '6 a%20%20%20%20b',
      '3 a%09b',
      '10 x%20%20%20%20%20%20%20%20y',
    ])
  })
})

describe('tabs outside LSL string literals', () => {
  it('reads typed tabs between tokens, as indentation and around a call as whitespace', async () => {
    // In-world: this script compiled and said "957W x=39 ab" (Aditi, SLua Tideland, Mono, two
    // runs, 2026-12-14, uploaded byte for byte).
    const out = await said(`integer\tf(integer\ta,\tinteger\tb)\t{\treturn\ta\t*\t10\t+\tb;\t}
default
{
\tstate_entry()
\t{
\t\tinteger\tx\t=\t5;
\t\tx\t+=\tf\t(\t3\t,\t4\t)\t;
\t\tllOwnerSay\t(\t"957W x="\t+\t(string)x\t+\t" " + llEscapeURL("a" + "b")\t)\t;
\t}
}`)
    expect(out).toEqual(['957W x=39 ab'])
  })
})

describe('tabs in SLua string literals', () => {
  it('keeps a typed tab in every kind of string, as \\t and string.char(9) do', async () => {
    // In-world: Aditi, SLua Tideland, two runs, 2026-12-14, source uploaded byte for byte:
    // every case said "3 3 a%09b".
    const out = await said(
      `local function r(s) return tostring(ll.StringLength(s)) .. " " .. tostring(#s) .. " " .. ll.EscapeURL(s) end
ll.OwnerSay(r("a\tb"))
ll.OwnerSay(r('a\tb'))
ll.OwnerSay(r([[a\tb]]))
ll.OwnerSay(r([==[a\tb]==]))
ll.OwnerSay(r("a\\tb"))
ll.OwnerSay(r("a" .. string.char(9) .. "b"))`,
      'slua',
    )
    expect(out).toEqual(Array(6).fill('3 3 a%09b'))
  })
})
