import { readFileSync } from 'node:fs'
import { parse } from '@rezless/parser'
import { describe, it, expect } from 'vitest'
import { Script } from '@rezless/vm'
import type { FunctionSignature } from '@rezless/vm'
import { loadScript } from '../src/index.js'

/**
 * llGetUsedMemory() in a script's first line, as Second Life answered it.
 *
 * In-world: main grid, LSL Mono, 2026-12-14, Second Life Server 2026-10-21.39669442371. Each
 * script ran alone in a box, and each number is one reading. Memory goes up in blocks of 512
 * bytes, so the scripts repeat what they measure: with 513 copies of a statement, one byte more
 * or less for each is a block.
 */
const measured = JSON.parse(readFileSync(new URL('./fixtures/code-size.json', import.meta.url), 'utf8')) as {
  /** [statement, copies of it in one function, bytes] */
  statements: Array<[string, number, number]>
  /** [function, copies of it, bytes] */
  functions: Array<[string, number, number]>
  /** [calls with something on the stack under them, bytes], in 64 functions */
  stacks: Array<[string, number]>
  /** [event, letters in the name of a global, which put the size in the middle of a block, bytes], in 300 states */
  events: Array<[string, number, number]>
  /** [a script of this repository, bytes] */
  files: Array<[string, number]>
}

const REPORT = 'default { state_entry() { llOwnerSay("MEM 00000 " + (string)llGetUsedMemory()); } }'

/** `n` copies of `text`, each `#` in them the copy's number. */
const repeat = (text: string, n: number): string =>
  Array.from({ length: n }, (_, i) => text.replaceAll('#', String(i).padStart(4, '0'))).join('\n')

async function reading(source: string): Promise<number> {
  const s = await loadScript({ source })
  s.start()
  return Number(s.chat[0]!.text.replace('MEM 00000 ', ''))
}

describe('the memory an LSL script starts with', () => {
  it.each(measured.statements)('%s x%i', async (statement, copies, bytes) => {
    expect(await reading(`
      integer gi; float gf; string gs; key gk; vector gv; rotation gr; list gl;
      test() {
        integer i; integer j; float f; string s; key k; vector v; rotation r; list l;
        float h; string t; vector w; rotation q; list m; key n;
        ${repeat(statement, copies)}
      }
      ${REPORT}
    `)).toBe(bytes)
  })

  // A function can only change the state after an `if`.
  it.each([
    ['rotation', 'ZERO_ROTATION', 13, 4900],
    ['key', 'NULL_KEY', 55, 5924],
    ['vector', 'ZERO_VECTOR', 17, 5412],
  ])('a function that gives a %s and changes the state', async (type, value, copies, bytes) => {
    const said = 'llOwnerSay("ENDED " + (string)llGetUsedMemory());'
    const s = await loadScript({
      source: `
        ${type} f(integer x) { ${repeat('if (x) state two;', copies)} return ${value}; }
        default { state_entry() { llOwnerSay("START " + (string)llGetUsedMemory()); f(0); ${said} } }
        state two { state_entry() { ${said} } }
      `,
    })
    s.start()
    expect(s.chat[0]!.text).toBe(`START ${bytes}`)
  })

  it.each(measured.functions)('%s x%i', async (fn, copies, bytes) => {
    expect(await reading(`
      integer z; integer gi;
      void0() { }
      integer integer0() { return 0; }
      string string0() { return ""; }
      ${repeat(fn, copies)}
      ${REPORT}
    `)).toBe(bytes)
  })

  it.each(measured.stacks)('functions that pause: %s', async (calls, bytes) => {
    expect(await reading(`
      integer z; integer gi; float gf; string gs; vector gv; list gl;
      gI(integer a, integer b) { }
      gF(float a, integer b) { }
      gS(string a, integer b) { }
      gK(key a, integer b) { }
      gV(vector a, integer b) { }
      gR(rotation a, integer b) { }
      gL(list a, integer b) { }
      ${repeat(`p#() {
        integer i; integer j; float f; float h; string s; key k; key n; vector v; vector w; rotation r; list l;
        ${calls}
      }`, 64)}
      ${REPORT}
    `)).toBe(bytes)
  })

  it.each(measured.events)('%s', async (event, letters, bytes) => {
    expect(await reading(`
      integer z${'y'.repeat(letters - 1)};
      ${REPORT}
      ${repeat(`state s# { ${event} { } }`, 300)}
    `)).toBe(bytes)
  })

  // Each was measured whole but idle: its default state renamed, with one in front that only reports.
  // json-reader/whitespace-and-writes.lsl is left out. It read 15136 in-world, 6 bytes more than here:
  // it has a tab in a string, which Second Life makes four spaces. So is experience-kv/visitor-counter.lsl,
  // which wasn't measured: it has a global of the name the old default state gets.
  it.each(measured.files)('%s', async (file, bytes) => {
    const source = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')
    const at = parse(source, file).script.states[0]!.loc.offset
    const idle = `state original${source.slice(at + 'default'.length)}`.replace(/\bstate\s+default\b/g, 'state original')
    expect(await reading(`${source.slice(0, at)}${REPORT}\n${idle}`)).toBe(bytes)
  })

  // A test can declare functions that the LSL definitions lack. Each counts like one of Second Life's with a name as long
  // and the same types.
  const DECLARED: ReadonlyArray<readonly [string, FunctionSignature, string]> = [
    ['llSetText', { params: ['string', 'vector', 'float'] }, '#("", ZERO_VECTOR, 1);'],
    ['llSubStringIndex', { returns: 'integer', params: ['string', 'string'] }, 'f = #("", "") + 1.5;'],
    ['llVecDist', { returns: 'float', params: ['vector', 'vector'] }, 'f = 2 - #(ZERO_VECTOR, ZERO_VECTOR);'],
    ['llGetSubString', { returns: 'string', params: ['string', 'integer', 'integer'] }, 's = "" + #("", 0, 1);'],
    ['llGetOwnerKey', { returns: 'key', params: ['key'] }, 'k = #("");'],
    ['llRot2Fwd', { returns: 'vector', params: ['rotation'] }, 'v = #(ZERO_ROTATION) * 2;'],
    ['llEuler2Rot', { returns: 'rotation', params: ['vector'] }, 'r = #(ZERO_VECTOR) / ZERO_ROTATION;'],
    ['llCSV2List', { returns: 'list', params: ['string'] }, 'l = #("") + 1;'],
  ]
  const calling = (name: string, statement: string) => `
    default { state_entry() { float f; string s; key k; vector v; rotation r; list l; ${repeat(statement.replaceAll('#', name), 513)} } }
  `
  it.each(DECLARED)('counts a declared function like %s', async (name, signature, statement) => {
    const declared = `x${name.slice(1)}`
    const known = await loadScript({ source: calling(name, statement) })
    const s = await loadScript({ source: calling(declared, statement), functions: { [declared]: signature } })
    expect(s.usedMemory).toBe(known.usedMemory)
  })

  it('counts a script again when it is given other functions', () => {
    const { script } = parse(calling('xlSetText', '#("", ZERO_VECTOR, 1);'), 'declared.lsl')
    const started = (params: FunctionSignature['params']) => new Script(script, { functions: { xlSetText: { params } } }).usedMemory
    expect(started(['string', 'vector', 'float']) - started(['string', 'vector', 'integer'])).toBe(512)
  })

  it('counts a row of 1500 operators without running out of stack', async () => {
    const sum = Array(1500).fill('1').join(' + ')
    const s = await loadScript({ source: `default { state_entry() { llOwnerSay((string)(${sum})); } }` })
    s.start()
    expect(s.chat[0]!.text).toBe('1500')
  })
})
