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

const START = 'default { state_entry() { llOwnerSay("START " + (string)llGetUsedMemory()); } }'

/**
 * What a script with a name of so many letters starts with, if that name is the longest for which its file fits in its
 * blocks: one letter more must take another block, in-world and here. So two readings tell the size to the byte.
 */
async function fits(letters: number, source: (name: string) => string): Promise<number> {
  const [used, more] = await Promise.all([letters, letters + 1].map(async (n) => {
    const s = await loadScript({ source: source('q'.repeat(n)) })
    s.start()
    return Number(s.chat[0]!.text.replace('START ', ''))
  }))
  expect(more! - used!).toBe(512)
  return used!
}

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

  // A rule at a time, each with the letters of a global's name that `fits` asks for. `Q` is that global where it matters
  // which one it is.
  const variables = (n: number, type = 'integer', name = 'x') => repeat(`${type} ${name}#;`, n).replace(/(\D)0+(?=\d)/g, '$1')
  const each = (n: number, text: (i: number) => string, by = '\n') => Array.from({ length: n }, (_, i) => text(i)).join(by)
  const parameters = (n: number) => each(n, (i) => `integer x${i}`, ',')
  const FIVE = 'integer five(string s, float x, integer i, key k, float y) { return 1; } integer two(string s, float y) { return 1; }'
  it.each([
    // In-world the 257th local has the first one's place, and the two are one variable. Past 252 variables, a function
    // that can pause doesn't compile there.
    ['257 locals', 153, `f() { ${variables(257)} ${repeat('x256 = x255;', 200)} }`, 5420],
    ['261 locals', 301, `f() { ${variables(261)} ${repeat('x256 = x257; x258 = x259; x260 = x255;', 60)} }`, 5420],
    ['515 locals', 41, `f() { ${variables(515)} ${repeat('x512 = x511; x514 = x300;', 60)} }`, 5932],
    ['locals of other types after 256', 460, `f() { ${variables(256)} vector v; rotation r; string s; list l; key k; ${repeat('v.x = 1.0; v = <1.0, 2.0, 3.0>; s += "a"; l = l + [1]; k = s; r.s = v.y; ++x7;', 20)} }`, 7980],
    ['126 locals in 8 functions', 176, each(8, (i) => `f${i}() { ${variables(i + 1, 'float', 'y')} ${variables(125 - i)} }`), 7980],
    ['127 locals in 8 functions', 128, each(8, (i) => `f${i}() { ${variables(i + 1, 'float', 'y')} ${variables(126 - i)} }`), 7980],
    ['127 parameters in 8 functions', 388, each(8, (i) => `f${i}(${parameters(126 - i)}, ${each(i + 1, (k) => `float y${k}`, ', ')}) { }`), 11564],
    ['128 parameters in 8 functions', 319, each(8, (i) => `f${i}(${parameters(127 - i)}, ${each(i + 1, (k) => `float y${k}`, ', ')}) { }`), 11564],
    ['300 parameters', 127, `f(${parameters(300)}) { ${repeat('x299 = x298;', 50)} }`, 7468],
    ['127 locals and a pause', 325, `f() { ${variables(127)} llSay(0, ""); }`, 9516],
    ['252 locals and a pause', 339, `f() { ${variables(252)} llSay(0, ""); }`, 15148],
    ['globals set in 31 bytes', 142, 'float Q = 1; float b = 2;', 3372],
    ['globals set in 33 bytes', 116, 'integer Q; integer b; float c = 1;', 3380],
    ['globals set in 62 bytes', 76, 'integer Q; string b; string c; float d; string e;', 3430],
    ['globals set in 64 bytes', 56, 'integer Q; integer b; integer c; integer d; integer e; integer f; float g;', 3396],
    ['a key that starts empty', 43, 'f() { key k; }', 3372],
    ['a name used again in a block', 459, `f(integer x) { ${repeat('{ float x = 1.0; x = x + 1; } x = x + 1;', 40)} }`, 5420],
    ['globals of names that the file holds', 88, 'integer Pop; integer UThread; integer IsSaveDue; integer IsRestoring; integer mscorlib; integer LslLibrary;', 3396],
    ['globals of names that a call brings', 159, 'integer Peek; integer Resume; integer IsSaving; integer f() { return 1; } g() { f(); }', 3892],
    ['40 texts of 63 letters', 313, `f() { string s; ${each(40, (i) => `s = "${String(i).padEnd(63, 'x')}";`)} }`, 9004],
    ['40 texts of 64 letters', 193, `f() { string s; ${each(40, (i) => `s = "${String(i).padEnd(64, 'x')}";`)} }`, 9004],
    ['a text of 8,191 letters', 120, `string a = "${'x'.repeat(8191)}"; string b = "x";`, 36176],
    ['a text of 8,192 letters', 116, `string a = "${'x'.repeat(8192)}"; string b = "x";`, 36178],
    ['a text of 8,192 letters beside one of 65', 496, `string a = "${'x'.repeat(8192)}"; string b = "${'x'.repeat(65)}";`, 36818],
    // A function that can pause gets a class of its own. One that gives a value hands it over when it goes on.
    ['a function calls another', 447, `f() { } g() { ${repeat('f();', 40)} } h(float a, float b, float c) { }`, 5932],
    ['a function calls others for a value', 438, `integer fi() { return 1; } float ff() { return 1.0; } string fs() { return "a"; } key fk() { return "a"; } vector fv() { return <1.0, 2.0, 3.0>; } rotation fr() { return <1.0, 2.0, 3.0, 4.0>; } list fl() { return [1]; } g() { ${repeat('fi(); ff(); fs(); fk(); fv(); fr(); fl();', 20)} }`, 12588],
    ['a function calls one for a float', 206, 'float f() { return 1.0; } g() { f(); }', 3884],
    ['a function calls one for a text', 210, 'string f() { return "a"; } g() { f(); }', 3884],
    ['functions of 0 to 9 parameters that can pause', 501, each(10, (n) => repeat(`f${n}_#(${parameters(n)}) { llResetTime(); }`, 6)), 36140],
    ['the same for an integer', 462, each(10, (n) => repeat(`integer f${n}_#(${parameters(n)}) { return llGetUnixTime(); }`, 6)), 39212],
    ['the same for a text', 498, each(10, (n) => repeat(`string f${n}_#(${parameters(n)}) { return llGetObjectName(); }`, 6)), 38700],
    ['functions of 0 to 7 locals that can pause', 261, each(32, (i) => `integer f${i}() { ${variables(i >> 2)} ${'-1; '.repeat(i % 4)}return llAbs(1); }`), 20780],
    ['one for an integer', 197, 'integer f() { return llGetUnixTime(); } g(float a) { }', 3884],
    ['one for a float', 237, 'float f() { return llGetTime(); }', 3884],
    ['28 functions that can pause', 376, repeat('f#() { llResetTime(); }', 28), 13100],
    ['29 functions that can pause', 33, repeat('f#() { llResetTime(); }', 29), 13100],
    ['30 functions that can pause', 206, repeat('f#() { llResetTime(); }', 30), 13612],
    ['both ways return', 254, repeat('f#(integer x) { if (x) return; else return; }', 32), 16172],
    ['three ways return', 254, repeat('f#(integer x) { if (x) return; else if (x == 1) return; else return; }', 32), 17708],
    ['both ways return in blocks', 126, repeat('f#(integer x) { x = 1; { x = 2; if (x) { x = 3; return; } else { return; } } }', 32), 17196],
    ['one way returns', 222, repeat('f#(integer x) { if (x) x = 1; else return; } g#(integer x) { if (x) return; else x = 1; }', 32), 7980],
    // A jump back is a place to pause, also the one over an `else` that ends the function.
    ['a jump back', 254, repeat('f#(integer x) { @a; if (x) jump a; }', 32), 16172],
    ['two jumps back to one label', 254, repeat('f#(integer x) { @a; if (x) jump a; if (x == 1) jump a; }', 32), 17708],
    ['a jump on and one back', 254, repeat('f#(integer x) { @b; if (x) jump a; @a; if (x) jump b; }', 32), 16684],
    ['400 jumps on', 263, `f(integer x) { ${repeat('if (x) jump a;', 400)} @a; }`, 9516],
    ['while and for', 243, `f(integer x) { ${repeat('while (x) x = 1; for (x = 2; x; ++x) x = 3;', 40)} }`, 9004],
    ['do, while a key', 457, `f(key k) { ${repeat('do ; while (k);', 60)} }`, 6956],
    ['do, while a value of another type', 87, `f(integer i, float x, string s, vector v, rotation r, list l) { ${repeat('do ; while (i); do ; while (x); do ; while (s); do ; while (v); do ; while (r); do i = 1; while (l);', 20)} }`, 12076],
    // What is on the stack when a function pauses is kept in hidden variables, shared by type.
    ['a part of a local is set', 501, `f() { vector v; rotation r; ${repeat('v.x = llFrand(1.0); r.s = llFrand(1.0);', 100)} }`, 17196],
    ['a part of a parameter is set', 163, `f(vector v, rotation r) { ${repeat('v.x = llFrand(1.0); r.s = llFrand(1.0);', 100)} }`, 18732],
    ['a part of a global is set', 413, `vector g; f() { ${repeat('g.x = llFrand(1.0);', 200)} }`, 19764],
    ['parts of two globals are set', 69, `vector g; rotation h; f() { ${repeat('g.x = h.y = llFrand(1.0);', 60)} }`, 10564],
    ['a part of a global is set, with more on the stack', 413, `rotation g; integer h(float a, float b) { return 1; } f() { ${repeat('g.s = llFrand(1.0) + llFrand(2.0); g.x = h(llFrand(1.0), llFrand(2.0));', 100)} }`, 39228],
    ['five types, then one', 109, `${FIVE} f(string s, float x, integer i, key k) { five(s, x, i, k, llFrand(1.0)); ${repeat('two(s, llFrand(1.0));', 100)} }`, 16172],
    ['five types and a part of a global, then one', 447, `vector g; ${FIVE} f(string s, float x, integer i, key k) { g.x = five(s, x, i, k, llFrand(1.0)); ${repeat('g.x = llFrand(1.0);', 100)} }`, 13108],
    ['a list', 291, `f(integer i, list l) { ${repeat('l = [i, 1.0, llGetOwner(), llGetPos(), "a", llGetTime()];', 60)} }`, 18220],
    ['what a float comes from', 264, `float y; g(float a, float b) { } ${['1', '1.5', 'x', '-x', '++x', 'x++', 'x = 1', 'x += 1', 'x * i', 'i * x', '(float)i', '(float)s', 'v.x', '++v.x', 'v.x++', 'v.x = 1', 'v * v', 'y', '++y', 'y = 1'].map((e, i) => `f${i}(float x, integer i, string s, vector v) { g(1.5, llFrand(1.0)); g(${e}, llFrand(1.0)); }`).join('\n')}`, 20268],
    ['what an integer comes from', 175, `integer z; g(integer a, integer b) { } ${['1', 'i', '-i', '!i', '~i', '++i', 'i++', 'i = 1', 'i += 1', 'i *= 2', 'i == 1', 'x == 1.0', 'x < 1.0', 'i >= 1', 's == "a"', 's != "a"', 'k == k', 'k != s', 'v == v', 'v != v', 'r == r', 'l == l', 'l != l', 'i && i', 'i || i', 'i & 1', '(s == "a") & 1', '(s == "a") | i', '(s == "a") ^ 1', '~(s == "a")', 'i << 1', '(integer)x', '(integer)s', 'z', '++z', 'z = 1'].map((e, i) => `f${i}(integer i, float x, string s, key k, vector v, rotation r, list l) { g(1, llAbs(1)); g(${e}, llAbs(1)); }`).join('\n')}`, 37164],
    ['a list and a comparison of texts', 345, `f(integer i, string s, list l) { ${repeat('l = [i, llGetOwner()]; i = llAbs(i) + (s == "a");', 60)} }`, 13100],
    ['a comparison of texts after &&', 368, `f(integer i, string s) { ${repeat('i = llAbs(i) && (s == "a"); i = llAbs(i) || (s == "a");', 60)} }`, 13100],
    // An integer beside a float or a vector is made a float, so the type of what stands before it matters.
    ['parts of a local count', 529, `f() { vector v; rotation r; ${repeat('v.x++; ++v.y; r.s--; --r.z;', 120)} }`, 21292],
    ['parts of a global count', 421, `vector g; rotation h; f() { ${repeat('g.x++; ++g.y; h.s--; --h.z;', 120)} }`, 27972],
    ['numbers and operators', 356, `f(float x) { integer i; float y; ${repeat('y = i - x; y = x - i; y = x / i; y = i / x; y = i * x; y = x * i; y = x - y; y = x / y; y = i + x; y = x + i; i = i - 3; i = i / 3; i = i % 3; y = x * y;', 40)} }`, 11052],
    ['a number after a number', 255, `f(float x) { integer i; float y; ${repeat('y = x - i - 2; y = i * x - 2; y = i + x - 2; y = x + i + 2; y = i / x * 2; i = i - 3 - 2; i = i + 3 * 2; y = 1 + x + 2; y = 1.5 * 2; y = PI * 2;', 60)} }`, 16172],
    ['a number after a vector', 240, `f(vector v, rotation r, float x) { integer i; float y; ${repeat('v = v * x * 2; v = v * r * 2; y = v * v * 2; v = v / r / 2; v = (v + v) * 2; v = v % v * 2; v = x * v * 2; v = (v - v) / i; v = <1.0, 2.0, 3.0> * 2; v = ZERO_VECTOR * 2;', 60)} }`, 24876],
    ['a number after another operator', 350, `f(float x) { integer i; float y; ${repeat('i = (i << 2) * 2; i = (i >> 1) - 2; i = (i & 3) - 2; i = (i | 3) / 2; i = (x < 1.0) * 2; i = (i == 2) - 2; y = x * ((i ^ 5) + 2); i = (i && i) * 2;', 60)} }`, 14124],
    ['a number after a sign', 209, `f(float x, vector v) { integer i; float y; ${repeat('y = (-x) * 2; i = (-i) * 2; i = (!i) * 2; i = (~i) - 2; v = (-v) * 2; y = x * -i; y = (-i) * x;', 60)} }`, 10028],
    ['a number after a change', 516, `f(float x, vector v) { integer i; float y; ${repeat('v = (x *= 2) * v; y = (x = 1) * 2; y = (x += 1.5) * 2; y = (x *= 2) * 2; y = x++ * 2; y = --x * 2; i = (i = 3) * 2; i = i++ * 2; y = (float)i * 2; i = (integer)x * 2;', 60)} }`, 18732],
    ['a number after a list or a text', 220, `f(list l, string s, float x) { integer i; ${repeat('l = l + i + 2; l = i + l + 2; l = l + l + 2; l = s + l + 2; l = x + l + 2; l = [1] + x + 2; s = s + s + (string)2; i = (l == l) * 2; i = (s != s) - 2;', 60)} }`, 21804],
    ['a number after a call', 301, `float h() { return 1.0; } f() { integer i; float y; vector v; ${repeat('y = h() * 2; y = llFrand(1.0) * 2; i = llGetNumberOfPrims() * 2; v = llGetPos() * 2; y = llGetPos() * v * 2;', 60)} }`, 22828],
    ['a number beside a row in brackets', 338, `f(vector v, integer i, float x) { float y; ${repeat('y = i + (x * v * v) + 2; y = i + (v * v * 2); v = v * (i * x * 2); y = i - (x * i + 2); y = i * (2 - x - i); y = x + (i + i * 2); i = i + (i - i * 2);', 60)} }`, 18220],
    ['lists compared', 214, `f(list l) { integer i; ${repeat('i = l == l; i = l != l; i = l == []; i = l != [];', 40)} }`, 6444],
    ['a float made an integer', 70, `f(float x) { integer i; ${repeat('i = (integer)x;', 40)} }`, 3884],
    ['a text made an integer', 68, `f(string s) { integer i; ${repeat('i = (integer)s;', 40)} }`, 3884],
    ['a key made a text', 35, `f(key k) { string s; ${repeat('s = (string)k;', 40)} }`, 3884],
    // The value of `integer *= float` is an integer that counts as a float. A function that uses it can't run.
    ['integer *= float', 516, `integer g; f(float x) { integer i; ${repeat('i *= x; i *= 2.5; g *= x; i *= i;', 120)} }`, 12588],
    ['its value as a number', 174, `f(integer i, float x, vector v) { ${repeat('x = i *= 2.5; v = (i *= 2.5) * v; llSleep(i *= 2.5);', 60)} }`, 12076],
    ['its value as a text and as a condition', 80, `f(integer i, string s) { ${repeat('s = (string)(i *= 2.5); if (i *= 2.5) ;', 60)} }`, 8492],
    ['its value in a list', 527, `f(integer i, list l) { ${repeat('l = [1]; l = [i *= 2.5];', 60)} }`, 8492],
    ['its value added to a list', 200, `f(integer i, list l) { ${repeat('l = [1]; l = l + (i *= 2.5); l = (list)(i *= 2.5);', 60)} }`, 10540],
    ['its value with a sign, compared and multiplied', 256, `f(integer i, float x) { ${repeat('x = -(i *= 2.5); x = (i *= 2.5) * 2; i = (i *= 2.5) == 1; i = (i *= 2.5) < x;', 60)} }`, 13100],
    ['print', 50, `f(integer i, float x, string s, key k, vector v, rotation r, list l) { ${repeat('print(i); print(x); print(s); print(k); print(v); print(r); print(l);', 40)} }`, 15148],
    ['an operator beside a print', 56, `f(integer i, float x, string s, vector v, list l) { ${repeat('i = print(3) + 1; i = 2 * print(4); x = print(1.5) + 1 + 2; i = print(1.5) + 1 == 2; x = 1 * print(1.5); x *= print(2); i *= print(2); i = 2 == print(1.5); i = 2 != print(4); s = print("a") + "b"; v = 2 * print(v); l = [1] + print(l); l += print(l); print(3) + 1;', 20)} }`, 20268],
    ['an operator beside a print and a pause', 46, `integer g(integer a, integer b) { return 1; } integer h(vector a, float b) { return 1; } f(float x, vector v) { ${repeat('x = llFrand(1.0) * print(2); x = print(1) * llFrand(1.0); g(v != print(v), llAbs(1)); g(1 == print(2), llAbs(1)); h(-(2 * print(v)), llFrand(1.0)); h((2 * print(v)) + v, llFrand(1.0));', 20)} }`, 21292],
  ])('%s', async (_, letters, body, bytes) => {
    const named = /\bQ\b/.test(body) ? body : `integer Q; ${body}`
    expect(await fits(letters, (name) => `${named.replace(/\bQ\b/, name)} ${START}`)).toBe(bytes)
  })

  // In-world (main grid, Mono, 2026-12-14) a script with a label name twice in one function doesn't load. Here a jump goes
  // to the last label of its name, as in SLua, so it is one back only if no such label follows.
  it.each([
    ['above and in a block below', 'f#() { @a; jump a; { @a; } }', 'f#() { @b; jump a; @a; }'],
    ['in the block before and below', 'f#() { { @a; } { jump a; @a; } }', 'f#() { { @b; } { jump a; @a; } }'],
    ['twice above', 'f#(integer x) { @a; { @a; if (x) jump a; } }', 'f#(integer x) { @b; { @a; if (x) jump a; } }'],
    ['below one jump and above another', 'f#(integer x) { @a; if (x) jump a; { @a; } if (x) jump a; }', 'f#(integer x) { @b; if (x) jump a; @a; if (x) jump b; }'],
  ])('a label name twice: %s', async (_, twice, once) => {
    const size = (fn: string) => reading(`${repeat(fn, 32)} ${REPORT}`)
    expect(await size(twice)).toBe(await size(once))
  })

  // A function can only change the state after an `if`.
  it.each([
    ['integer', '1', 139, 4396],
    ['float', '1.0', 327, 4908],
    ['string', '""', 487, 4908],
    ['key', '""', 209, 4908],
    ['vector', '<1.0, 2.0, 3.0>', 327, 5932],
    ['rotation', 'ZERO_ROTATION', 463, 6444],
    ['list', '[]', 435, 4908],
  ])('a change of state in a function that gives a value: %s', async (type, value, letters, bytes) => {
    const fn = `${type} h(integer x) { ${repeat('if (x) state two;', 40)} return ${value}; }`
    expect(await fits(letters, (name) => `integer ${name}; ${fn} ${START} state two { state_entry() { } }`)).toBe(bytes)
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
