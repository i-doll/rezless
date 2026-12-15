import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript, World } from '../src/index.js'
import type { LslValue, Script } from '../src/index.js'

// Measured in Second Life (Mono, 2026-10-30), issue #115. The in-world probe
// scripts weren't kept, so the calibration scripts below rebuild them from
// their descriptions. In-world (main grid, Mono, 2026-12-14): their numbers,
// read again with these exact scripts by a second object that heard channel
// 7357. code-size.test.ts has many more.

async function run(source: string, options: { memoryLimit?: boolean } = {}) {
  const s = await loadScript({ source, ...options })
  s.start()
  return s
}

/** Numbers the script said on channel 7357, in order. */
function reports(s: { chat: ReadonlyArray<{ channel: number; text: string }> }): number[] {
  return s.chat.filter((c) => c.channel === 7357).map((c) => Number(c.text.replace(/^used /, '')))
}

const REPORT = 'llSay(7357, "used " + (string)llGetUsedMemory());'
const repeat = (line: string, n: number) =>
  Array.from({ length: n }, (_, i) => line.replaceAll('#', String(i))).join('\n')
const withBase = (globals: string, body: string, handlers = '', states = '') =>
  `${globals}\ndefault { state_entry() { ${body} ${REPORT} } ${handlers} }\n${states}`
const EMPTY_HANDLERS = [
  'touch_start(integer n) {}',
  'touch(integer n) {}',
  'touch_end(integer n) {}',
  'timer() {}',
  'listen(integer c, string n, key k, string m) {}',
  'on_rez(integer p) {}',
  'changed(integer c) {}',
  'attach(key id) {}',
  'sensor(integer n) {}',
  'no_sensor() {}',
].join('\n')

// [description, script, llGetUsedMemory measured in-world, tolerance]
const CODE_CALIBRATION: ReadonlyArray<readonly [string, string, number, number]> = [
  ['minimal reporting script', 'default { state_entry() { llSay(7357, (string)llGetUsedMemory()); } }', 3364, 0],
  ['report with a string concatenation', withBase('', ''), 3364, 0],
  ['+25 x = x + 1;', withBase('', `integer x; ${repeat('x = x + 1;', 25)}`), 3876, 0],
  ['+50 x = x + 1;', withBase('', `integer x; ${repeat('x = x + 1;', 50)}`), 3876, 0],
  ['+100 x = x + 1;', withBase('', `integer x; ${repeat('x = x + 1;', 100)}`), 4388, 0],
  ['+200 x = x + 1;', withBase('', `integer x; ${repeat('x = x + 1;', 200)}`), 5412, 0],
  ['+100 if (x) x = 2;', withBase('', `integer x; ${repeat('if (x) x = 2;', 100)}`), 4900, 0],
  // It reports after the 100 calls. A handler that has been paused holds 28 bytes more, which rezless doesn't count.
  ['+100 llSay(0, "a");', withBase('', repeat('llSay(0, "a");', 100)), 7488, 28],
  ['+10 empty functions', withBase(repeat('f#() {}', 10), ''), 3876, 0],
  ['+10 empty states', withBase('', '', '', repeat('state s# { state_entry() {} }', 10)), 3876, 0],
  ['+10 small functions', withBase(repeat('integer f#(integer a) { return a + 1; }', 10), ''), 3876, 0],
  ['+10 empty event handlers', withBase('', '', EMPTY_HANDLERS), 3876, 0],
  ['+1153-char string literal', withBase('', `llSay(0, "${'a'.repeat(1153)}");`), 5924, 0],
  ['+10 vector globals', withBase(repeat('vector v#;', 10), ''), 3996, 0],
  ['+10 rotation globals', withBase(repeat('rotation r#;', 10), ''), 4036, 0],
  ['+10 list globals [1, 2, 3]', withBase(repeat('list g# = [1, 2, 3];', 10), ''), 5308, 0],
]

describe('script memory: code and baseline', () => {
  it.each(CODE_CALIBRATION)('%s', async (_, source, measured, tolerance) => {
    const s = await run(source)
    const [used] = reports(s)
    expect(Math.abs(used! - measured)).toBeLessThanOrEqual(tolerance)
  })
})

/** Memory taken inside a call to a user function, beyond what the script starts with, as the in-world probes read it. */
async function insideCall(signature: string, body: string, call: string): Promise<number> {
  const s = await loadScript({ source: `${signature} { ${body} ${REPORT} } default { state_entry() { ${call} } }` })
  const start = s.usedMemory
  s.start()
  return reports(s)[0]! - start
}

/** Memory taken by running `change` in state_entry, with `globals` declared. */
async function cost(globals: string, change: string): Promise<number> {
  const s = await run(`
    ${globals}
    default {
      state_entry() {
        integer before = llGetUsedMemory();
        ${change}
        llSay(7357, (string)(llGetUsedMemory() - before));
      }
    }
  `)
  return reports(s)[0]!
}

describe('script memory: values', () => {
  // In-world (main grid, Mono, 2026-12-14): the globals' fields take a multiple of 8 bytes in all, so one
  // integer adds 8 and two add 8. The key's text takes the code into its next block of 512.
  it.each([
    ['integer', 'integer g;', 8],
    ['two integers', 'integer g; integer h;', 8],
    ['float', 'float g;', 8],
    ['vector', 'vector g;', 16],
    ['rotation', 'rotation g;', 16],
    ['unset key', 'key g;', 8],
    ['key with 36 characters', 'key g = "a0b1c2d3-0000-1111-2222-333344445555";', 8 + 512],
    ['empty string', 'string g;', 22],
    ['10-character string', 'string g = "abcdefghij";', 42],
    ['empty list', 'list g;', 44],
    ['[1, 2, 3]', 'list g = [1, 2, 3];', 96],
  ])('starting globals: %s', async (_, decl, bytes) => {
    const started = async (globals: string) => {
      const s = await run(`${globals}\ndefault { state_entry() { llOwnerSay("MEM 00000 " + (string)llGetUsedMemory()); } }`)
      return Number(s.chat[0]!.text.replace('MEM 00000 ', ''))
    }
    expect((await started(decl)) - (await started(''))).toBe(bytes)
  })

  it('counts a list once when other globals start as the same list', async () => {
    // In-world (main grid, Mono, 2026-12-14): this script, from Tailslide's tests (MIT), read 4536. That is 148
    // bytes for the globals: 24 for the fields, 88 for foo's list and 36 for the empty one.
    const s = await run(`
      list foo = [1, 2, 3];
      list bar = foo;
      list baz = bar;
      list empty;
      list empty_copy = empty;
      default { state_entry() { llOwnerSay("MEM 00000 " + (string)llGetUsedMemory()); } }
      state original { state_entry() { llOwnerSay((string)baz + (string)empty_copy); } }
    `)
    expect(s.chat[0]!.text).toBe('MEM 00000 4536')
  })

  it('a script rezzed from inventory starts with as much as the same script loaded alone', async () => {
    const source = `
      list g = [1, 2, 3];
      list same = g;
      list words = ["a", "a"];
      default { state_entry() { ${REPORT} } }
    `
    const alone = await run(source)
    const world = new World()
    world.addRegion('R', { x: 0, y: 0 })
    const { scripts } = await loadLinkset({
      world,
      region: 'R',
      prims: [{
        objects: { thing: { prims: [{ name: 'thing', scripts: [{ name: 's', source: { source } }] }] } },
        scripts: [{ name: 'rezzer', source: { source: 'default { state_entry() { llRezObject("thing", llGetPos(), ZERO_VECTOR, ZERO_ROTATION, 0); } }' } }],
      }],
    })
    scripts['rezzer']!.start()
    world.clock.advance(1000)
    const rezzed = world.linksets.find((l) => l.prims[0]!.name === 'thing')!.prims[0]!.scripts[0]!
    expect(reports(rezzed)).toEqual(reports(alone))
  })

  it('a copy of a script asleep in a handler holds as much as the original', async () => {
    // The list counts its string once. Counted 30 times, it would pass the limit.
    const { linkset, scripts } = await loadLinkset({
      prims: [{
        scripts: [{
          name: 's',
          memoryLimit: true,
          source: { source: `
            list words = [${Array(30).fill(`"${'a'.repeat(1000)}"`).join()}];
            default { touch_start(integer n) { list l = words; llSleep(10); } }
          ` },
        }],
      }],
    })
    const s = scripts['s']!
    s.start()
    linkset.clock.schedule(s, linkset.clock.now, 'touch_start', { num_detected: 1 })
    linkset.advanceTime(1000)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  it('a global string grows by 2 bytes a character', async () => {
    expect(await cost('string g;', 'g = "abcdefghij";')).toBe(20)
    expect(await cost('string g;', `g = "${'a'.repeat(1024)}";`)).toBe(2048)
  })

  it('a global key costs nothing beyond its reference, whatever it holds', async () => {
    expect(await cost('key g;', 'g = llGenerateKey();')).toBe(0)
    expect(await cost('key g;', `g = "${'a'.repeat(1024)}";`)).toBe(0)
  })

  it.each([
    ['integer', '[1]', 16],
    ['float', '[1.5]', 16],
    ['vector', '[<1, 2, 3>]', 24],
    ['rotation', '[<1, 2, 3, 4>]', 28],
    ['1-character string', '["a"]', 20],
    ['100-character string', `["${'a'.repeat(100)}"]`, 218],
    ['1024-character string', `["${'a'.repeat(1024)}"]`, 2066],
    ['36-character key', '[(key)"a0b1c2d3-0000-1111-2222-333344445555"]', 102],
    ['36-character string', '["a0b1c2d3-0000-1111-2222-333344445555"]', 90],
  ])('a list element: %s', async (_, element, bytes) => {
    expect(await cost('list g;', `g = ${element};`)).toBe(bytes)
  })

  it('counts every element of a list, 16 bytes per integer', async () => {
    expect(await cost('list g;', 'integer i; for (i = 0; i < 300; i++) g += [i];')).toBe(300 * 16)
  })

  // In-world (main grid, Mono, 2026-12-14): a list written out has room for 1, 2, 4, 8 and so on items, 4 bytes each.
  it.each([
    ['2 integers', 'g = [1, 2];', 32],
    ['5 integers', 'g = [1, 2, 3, 4, 5];', 92],
  ])('counts the room of a list written out: %s', async (_, change, bytes) => {
    expect(await cost('list g;', change)).toBe(bytes)
  })

  it('setting a starting list to the same items again changes nothing', async () => {
    // In-world (main grid, Mono, 2026-12-14): 0.
    expect(await cost('list g = [1, 2, 3];', 'g = [1, 2, 3];')).toBe(0)
  })

  it('clearing a list gives its memory back at once', async () => {
    // In-world (main grid, Mono, 2026-12-14): -52. A list that starts with 3 items has room for 4.
    expect(await cost('list g = [1, 2, 3];', 'g = [];')).toBe(-52)
  })

  it('a local string counts, a local key only through its frame', async () => {
    expect(await cost('', `string s = "${'a'.repeat(1024)}";`)).toBe(2066)
    expect(await cost('', 'key k = llGenerateKey();')).toBe(0)
  })

  it('a local list counts while it is in scope', async () => {
    const s = await run(`
      default {
        state_entry() {
          integer before = llGetUsedMemory();
          {
            list l = [1, 2, 3];
            llSay(7357, (string)(llGetUsedMemory() - before));
          }
          llSay(7357, (string)(llGetUsedMemory() - before));
        }
      }
    `)
    // In-world (main grid, Mono, 2026-12-14): 52 more than an empty list in its place, which takes 40. It has room for 4.
    expect(reports(s)).toEqual([92, 0])
  })

  it('a shrunk global string gives its memory back at once', async () => {
    const s = await run(`
      string g = "abcdefghij";
      integer before;
      default {
        state_entry() {
          before = llGetUsedMemory();
          g = "";
          llSay(7357, (string)(llGetUsedMemory() - before));
        }
        touch_start(integer n) {
          llSay(7357, (string)(llGetUsedMemory() - before));
        }
      }
    `)
    s.fire('touch_start', { num_detected: 1 })
    expect(reports(s)).toEqual([-20, -20])
  })
})

// Second Life counts a list once, however many variables hold it. In-world (main grid, Mono, 2026-12-14): what each change
// took, read in the event after it.
describe('script memory: lists that variables share', () => {
  const A = `"${'a'.repeat(100)}"`
  const B = `"${'b'.repeat(100)}"`

  async function taken(globals: string, change: string): Promise<number> {
    const s = await run(`
      ${globals}
      default {
        touch_start(integer n) { ${change} }
        touch_end(integer n) { llSay(7357, (string)llGetUsedMemory()); }
      }
    `)
    for (const event of ['touch_end', 'touch_start', 'touch_end'] as const) s.fire(event, { num_detected: 1 })
    const [before, after] = reports(s)
    return after! - before!
  }

  it.each([
    ['two globals start with one list, and one is cleared', 'list a = [1, 2, 3]; list b = a;', 'a = [];', 36],
    ['two globals start with one list, and both are cleared', 'list a = [1, 2, 3]; list b = a;', 'a = []; b = [];', -16],
    ['a list is given to another global', 'list a; list b = [1, 2, 3, 4, 5];', 'a = b;', -36],
    ['a list moves to another global', 'list a; list b = [1, 2, 3, 4, 5];', 'a = b; b = [];', 0],
    ['a list written out is given to another global', 'list a; list b;', 'b = [1, 2, 3, 4, 5]; a = b;', 56],
    ['a list from a library call is given to another global', 'list a; list b;', 'a = llCSV2List("aaaaaaaaaa,bbbbbbbbbb,cccccccccc"); b = a;', 78],
    ['a list comes back from a function', `list a = [${A}, ${A}, ${A}, ${A}]; list b; list same(list l) { return l; }`, 'b = same(a);', -36],
    ['a list is set to itself', `list a = [${A}, ${A}, ${A}, ${A}, ${A}];`, 'a = a;', 0],
    ['two lists start with one text, and one is cleared', `list a = [${A}]; list b = [${A}];`, 'a = [];', -16],
    ['a text that a list started with is written out', `list a = [${A}]; list b;`, `b = [${A}];`, 218],
    ['a library call gives texts that a list started with', 'list a = ["1", "0"]; list b;', 'b = llCSV2List("1,1,1,1,1");', 100],
    ['llListSort copies the texts', `list a = [${B}, ${A}, ${B}, ${A}];`, 'a = llListSort(a, 1, TRUE);', 428],
    ['llListSortStrided copies the texts', `list a = [${A}, ${A}, ${A}, ${A}];`, 'a = llListSortStrided(a, 1, 0, TRUE);', 642],
    ['llListRandomize copies the texts', `list a = [${A}, ${A}, ${A}, ${A}];`, 'a = llListRandomize(a, 1);', 642],
    ['llList2ListStrided copies the texts', `list a = [${A}, ${B}, ${A}, ${B}];`, 'a = llList2ListStrided(a, 0, -1, 2);', -8],
  ])('%s', async (_, globals, change, bytes) => {
    expect(await taken(globals, change)).toBe(bytes)
  })

  // A list from llList2List that holds a vector gets a vector of its own, and still holds the texts it was made from.
  it('keeps the texts in a list that a library function made with a vector in it', async () => {
    const slice = (item: string) => taken(`list a; list b = [${A}, ${B}, ${A}, ${item}];`, 'a = llList2List(b, 0, 3);')
    const alone = (item: string) => taken(`list a; list b = [${item}];`, 'a = llList2List(b, 0, 0);')
    const vector = '<1.0, 2.0, 3.0>'
    expect((await slice(vector)) - (await slice('7'))).toBe((await alone(vector)) - (await alone('7')))
  })

  it('keeps the types in a list that a library function made with a vector in it', async () => {
    const s = await run(`list l; default { state_entry() {
      l = llGetObjectDetails(llGetKey(), [OBJECT_OWNER, OBJECT_POS]);
      llOwnerSay((string)llGetListEntryType(l, 0) + " " + (string)llGetListEntryType(l, 1)); } }`)
    expect(s.chat.map((c) => c.text)).toEqual(['4 5']) // TYPE_KEY, TYPE_VECTOR
  })

  // A text counts for each variable that holds it.
  it.each([
    ['a text is given to another global', `string a; string b = ${A};`, 'a = b;', 200],
    ['a text moves to another global', `string a; string b = ${A};`, 'a = b; b = "";', 0],
    ['two globals start with one text, and one is cleared', `string a = ${A}; string b = ${A};`, 'a = "";', -200],
  ])('%s', async (_, globals, change, bytes) => {
    expect(await taken(globals, change)).toBe(bytes)
  })

  // The lists these make hold the texts they were made from. In-world each also has room for more items, 4 bytes for
  // each, which rezless doesn't count.
  it.each([
    ['an item added', `list a = [${A}, ${A}, ${A}, ${A}, ${A}];`, 'a += ["x"];', 72, 16],
    ['an item added in front', `list a = [${A}, ${A}, ${A}, ${A}];`, 'a = "x" + a;', 80, 15],
    ['two lists added', `list a; list b = [${A}, ${B}];`, 'a = b + [];', 72, 16],
    ['llList2List', `list a; list b = [${A}, ${B}, ${A}, ${B}];`, 'a = llList2List(b, 0, 2);', 16, 1],
    ['llDeleteSubList', `list a = [${A}, ${A}, ${A}, ${B}];`, 'a = llDeleteSubList(a, 0, 0);', 0, 1],
    ['llListInsertList', `list a = [${A}, ${A}, ${A}, ${B}];`, 'a = llListInsertList(a, ["x"], 1);', 32, 3],
    ['llListReplaceList', `list a = [${A}, ${A}, ${A}, ${B}];`, 'a = llListReplaceList(a, ["x"], 0, 0);', 16, 0],
  ])('keeps the texts: %s', async (_, globals, change, bytes, room) => {
    expect(await taken(globals, change)).toBe(bytes - 4 * room)
  })

  // In-world (main grid, Mono, 2026-12-14): what a local or a parameter held while its function slept, beyond an empty
  // list or string in its place.
  const FIVE = 'list g = [1, 2, 3, 4, 5];'
  const WORDS = `list g = [${A}, ${A}, ${A}];`
  const SAY = 'llSay(7357, (string)(llGetUsedMemory() - before));'
  it.each([
    ['a list of its own', FIVE, 'list l = [1, 2, 3, 4, 5];', 'list l = [];', 92],
    ['the list of a global', FIVE, 'list l = g;', 'list l = [];', -36],
    ['a list that its global has given up', FIVE, 'list l = g; g = [];', 'list l = [];', 0],
    ['the list of another local', FIVE, 'list l = [1, 2, 3, 4, 5]; list m = l;', 'list l = []; list m = [];', 56],
    ['a starting list of equal texts', WORDS, 'list l = g;', 'list l = [];', -36],
    ['a text of its own', `string g = ${A};`, `string l = ${A} + (string)1;`, 'string l = "";', 202],
    ['the text of a global, which counts again', `string g = ${A};`, 'string l = g;', 'string l = "";', 200],
  ])('a local holds %s', async (_, globals, holds, empty, bytes) => {
    const held = async (body: string) => reports(await run(`integer before; ${globals} default { state_entry() { before = llGetUsedMemory(); ${body} ${SAY} } }`))[0]!
    expect((await held(holds)) - (await held(empty))).toBe(bytes)
  })

  // In-world (main grid, Mono, 2026-12-14): a list from a library function is a new one, also when the stride doesn't fit
  // and it comes back as it was. There it has room for one item more, 4 bytes that rezless doesn't count.
  it.each([
    ['llListSort', FIVE, 'llListSort(g, 2, TRUE)', 84],
    ['llListSortStrided', FIVE, 'llListSortStrided(g, 2, 0, TRUE)', 84],
    ['llListRandomize', FIVE, 'llListRandomize(g, 2)', 84],
    ['llListSort, with the texts copied', WORDS, 'llListSort(g, 2, TRUE)', 658],
    ['llListRandomize, with the texts copied', WORDS, 'llListRandomize(g, 2)', 658],
    ['llListSort, of a list that no variable holds', WORDS, 'llListSort(g + [], 2, TRUE)', 658],
    ['llListSortStrided, of a list that no variable holds', WORDS, 'llListSortStrided(g + [], 2, 0, TRUE)', 658],
    ['llListRandomize, of a list that no variable holds', WORDS, 'llListRandomize(g + [], 2)', 658],
  ])('a local holds an unchanged list from %s', async (_, globals, call, bytes) => {
    const held = async (list: string) => reports(await run(`integer before; ${globals} default { state_entry() { before = llGetUsedMemory(); list l = ${list}; ${SAY} } }`))[0]!
    expect((await held(call)) - (await held('[]'))).toBe(bytes - 4)
  })

  it.each(['llListSort(g, 5, TRUE)', 'llListSortStrided(g, 5, 0, TRUE)', 'llListRandomize(g, 5)'])('%s keeps the items and their types', async (call) => {
    const s = await run(`
      list g;
      default { state_entry() {
        g = [(key)"a0b1c2d3-0000-1111-2222-333344445555", "a", 1, 2.5, <1.0, 2.0, 3.0>, <1.0, 2.0, 3.0, 4.0>];
        list l = ${call};
        integer i;
        for (i = 0; i < llGetListLength(l); ++i) llSay(0, (string)llGetListEntryType(l, i) + " " + llList2String(l, i));
      } }
    `)
    expect(s.chat.map((c) => c.text)).toEqual([
      '4 a0b1c2d3-0000-1111-2222-333344445555', '3 a', '1 1', '2 2.500000',
      '5 <1.000000, 2.000000, 3.000000>', '6 <1.000000, 2.000000, 3.000000, 4.000000>',
    ])
  })

  it.each([
    ['a list of its own', FIVE, '[1, 2, 3, 4, 5]', 92],
    ['the list of a global', FIVE, 'g', -36],
  ])('a parameter holds %s', async (_, globals, argument, bytes) => {
    const held = async (arg: string) => reports(await run(`integer before; ${globals} f(list l) { ${SAY} } default { state_entry() { before = llGetUsedMemory(); f(${arg}); } }`))[0]!
    expect((await held(argument)) - (await held('[]'))).toBe(bytes)
  })

  // In-world (main grid, Mono, 2026-12-14): these scripts started at this many bytes and ran to the end. They would pass
  // the limit if their list counted again for each variable that holds it, or each text in it for itself.
  const TEXTS = `list words = [${Array(30).fill(`"${'a'.repeat(1000)}"`).join()}];`
  const INTEGERS = `list ints = [${Array.from({ length: 1500 }, (_, i) => i).join()}];`
  const F = 'integer f(list l) { llSleep(0.5); return llGetListLength(l); }'
  it.each([
    ['texts in a local', TEXTS, 'list l = words; llSleep(0.5); if (l == []) words = l;', 8110],
    ['texts in a parameter', `${TEXTS} ${F}`, 'f(words);', 8622],
    ['texts set to themselves', TEXTS, 'words = words;', 8110],
    ['texts and one item more', TEXTS, 'words += ["x"];', 8110],
    ['integers in a local', INTEGERS, 'list l = ints; llSleep(0.5); if (l == []) ints = l;', 52640],
    ['integers in a parameter', `${INTEGERS} ${F}`, 'f(ints);', 53152],
    ['integers in two parameters', `${INTEGERS} ${F} integer h(list l) { return f(l); }`, 'h(ints);', 53664],
    ['integers in another global', `list other; ${INTEGERS}`, 'other = ints;', 52676],
  ])('a long list fits: %s', async (_, globals, body, start) => {
    const s = await loadScript({
      source: `
        ${globals}
        default {
          state_entry() {
            llOwnerSay("START " + (string)llGetUsedMemory());
            ${body}
            llOwnerSay("ENDED " + (string)llGetUsedMemory());
          }
        }
      `,
      memoryLimit: true,
    })
    s.start()
    s.advanceTime(1000)
    expect(s.chat.map((c) => c.text)).toEqual([`START ${start}`, expect.stringMatching(/^ENDED /)])
  })

  // In-world (main grid, Mono, 2026-12-14): Stack-Heap Collision, as the two lists don't fit.
  it('an unchanged list from llListSort collides where the list of the global fits', async () => {
    const s = await loadScript({
      source: `${INTEGERS} default { state_entry() { list l = llListSort(ints, 1501, TRUE); llSleep(0.5); if (l == []) ints = l; } }`,
      memoryLimit: true,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
  })

  // A test may give one array twice and change it, and a vector in it, later. The script gets a new list each time, which
  // stays as it is.
  it.each<[string, (s: Script, array: LslValue[]) => void]>([
    ['an event', (s, array) => s.fire('http_response', { request_id: '', status: 200, metadata: array, body: '' })],
    ['a mock', (s, array) => {
      s.mock('llGetAgentList', () => array)
      s.fire('touch_start', { num_detected: 1 })
    }],
    ['setGlobal', (s, array) => {
      s.setGlobal(s.global('gave') ? 'b' : 'a', array)
      s.setGlobal('gave', 1)
    }],
  ])('a script has a list of its own from %s', async (_, give) => {
    const given = async (...arrays: LslValue[][]) => {
      const s = await run(`
        list a;
        list b;
        integer gave;
        take(list l) { if (gave) b = l; else a = l; gave = 1; }
        default {
          touch_start(integer n) { take(llGetAgentList(0, [])); }
          http_response(key id, integer status, list metadata, string body) { take(metadata); }
        }
      `)
      for (const array of arrays) give(s, array)
      return s
    }
    const vector = { x: 1, y: 2, z: 3 }
    const array: LslValue[] = ['x', vector]
    const s = await given(array, array)
    array.push('y')
    vector.x = 9
    const kept = ['x', { x: 1, y: 2, z: 3 }]
    expect([s.global('a'), s.global('b')]).toEqual([kept, kept])
    expect(s.usedMemory).toBe((await given(['x', { x: 1, y: 2, z: 3 }], ['x', { x: 1, y: 2, z: 3 }])).usedMemory)
  })

  it('a mock that only passes a library function on changes nothing', async () => {
    const held = async (mocked: boolean) => {
      const s = await run(`list a = [${A}, ${A}]; default { touch_start(integer n) { list l = llList2List(a, 0, 0); ${REPORT} } }`)
      if (mocked) s.mock('llList2List', (ctx) => ctx.callOriginal())
      s.fire('touch_start', { num_detected: 1 })
      return reports(s)
    }
    expect(await held(true)).toEqual(await held(false))
  })

  it.each([
    ['first', 0],
    ['last', 1],
  ])('a mock that returns the %s of two results from a library function changes nothing', async (_, pick) => {
    const held = async (mocked: boolean) => {
      const s = await run(`list a = [${A}, ${A}]; default { touch_start(integer n) { list l = llList2List(a, 0, -1); ${REPORT} } }`)
      if (mocked) s.mock('llList2List', (ctx) => [ctx.callOriginal(), ctx.callOriginal()][pick])
      s.fire('touch_start', { num_detected: 1 })
      return reports(s)
    }
    expect(await held(true)).toEqual(await held(false))
  })

  it('a list a mock was given is not one the library function made, even after it ran twice', async () => {
    // A stride that doesn't divide the list makes llListSort hand back the list it was given.
    const held = async (calls: number) => {
      const s = await run(`list a = [${A}, ${A}]; default { touch_start(integer n) { list l = llListSort(a, 3, TRUE); ${REPORT} } }`)
      s.mock('llListSort', (ctx, given) => {
        for (let i = 0; i < calls; i++) ctx.callOriginal()
        return given[0]!
      })
      s.fire('touch_start', { num_detected: 1 })
      return reports(s)
    }
    expect(await held(2)).toEqual(await held(0))
  })

  it('a list that llListSort hands back to a mock is a new one for the script', async () => {
    const held = async (mocked: boolean) => {
      const s = await run(`${WORDS} default { touch_start(integer n) { list l = llListSort(${mocked ? '[1]' : 'g'}, 2, TRUE); ${REPORT} } }`)
      if (mocked) s.mock('llListSort', (ctx) => ctx.callOriginal(s.global('g'), 2, 1))
      s.fire('touch_start', { num_detected: 1 })
      return reports(s)[0]! - s.usedMemory
    }
    expect(await held(true)).toBe(await held(false))
  })

  it('a list with a hole in it, from a mock, fails where it is assigned', async () => {
    const s = await loadScript({ source: 'default { state_entry() { list l; l = llGetObjectDetails(llGetKey(), [OBJECT_NAME]); } }' })
    s.mock('llGetObjectDetails', () => [undefined as never])
    expect(() => s.start()).toThrow("Cannot use 'in' operator")
  })

  it('a reset script takes what it took at first', async () => {
    const s = await run(`list a = [${A}]; list b = a; default { touch_start(integer n) { b = []; } }`)
    const first = s.usedMemory
    s.fire('touch_start', { num_detected: 1 })
    s.reset()
    expect(s.usedMemory).toBe(first)
  })

  it('after a collision the globals hold, and take, what they did before it', async () => {
    const s = await loadScript({
      source: `
        list a = [1, 2, 3];
        list b = a;
        default { touch_start(integer n) { llSetMemoryLimit(llGetUsedMemory() + 50); b = [1, 2, 3, 4]; } }
      `,
      memoryLimit: true,
    })
    s.start()
    const before = s.usedMemory
    expect(() => s.fire('touch_start', { num_detected: 1 })).toThrow('Stack-Heap Collision')
    expect(s.global('b')).toEqual([1, 2, 3])
    expect(s.usedMemory).toBe(before)
    s.setGlobal('b', [])
    expect(s.usedMemory).toBe(before + 36)
  })
})

describe('script memory: a copy of a script', () => {
  const A = `"${'a'.repeat(100)}"`
  const BIG = `[${Array.from({ length: 1500 }, (_, i) => i).join()}]`

  /** A script that has run `change`, and its object. */
  async function changed(globals: string, change: string, handlers = '') {
    const source = `${globals} default { touch_start(integer n) { ${change} } ${handlers} }`
    const { linkset, scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', memoryLimit: true, source: { source } }] }] })
    const s = scripts['s']!
    s.start()
    s.fire('touch_start', { num_detected: 1 })
    return { linkset, s }
  }

  // In-world (main grid, Mono, 2026-12-14): each of these read the same before its object was taken and after it was
  // rezzed.
  it.each([
    ['a list it started with', 'list a = [1, 2, 3, 4, 5];', ''],
    ['a list it wrote out', 'list a;', 'a = [1, 2, 3, 4, 5];'],
    ['a list it added to', 'list a;', 'integer i; for (; i < 20; ++i) a += [i];'],
    ['one text five times in a list', `list a = [${A}, ${A}, ${A}, ${A}, ${A}];`, ''],
    ['one text in two lists', `list a = [${A}]; list b = [${A}];`, ''],
    ['one list in two globals', 'list a = [1, 2, 3]; list b = a;', ''],
  ])('holds as much as the original: %s', async (_, globals, change) => {
    const { linkset, s } = await changed(globals, change)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  it.each([
    ['a list it wrote out moves to another global', 'list a; list b;', 'a = [1, 2, 3, 4, 5];', 'b = a; a = [];'],
    ['one of two globals gives up their list', 'list a = [1, 2, 3]; list b = a;', '', 'a = [];'],
    ['one of two lists gives up their text', `list a = [${A}]; list b = [${A}];`, '', 'a = [];'],
  ])('a change takes as much as in the original: %s', async (_, globals, change, next) => {
    const { linkset, s } = await changed(globals, change, `touch_end(integer n) { ${next} }`)
    const copy = linkset.copy().allScripts()[0]!
    for (const script of [s, copy]) script.fire('touch_end', { num_detected: 1 })
    expect(copy.usedMemory).toBe(s.usedMemory)
  })

  it.each([
    ['a list, to an earlier global', `list a; list b = ${BIG};`, 'a = b; b = [];'],
    ['a list, to a later global', `list b = ${BIG}; list a;`, 'a = b; b = [];'],
    ['a string', `string a; string b = "${'b'.repeat(10000)}";`, 'b = ""; integer i; a = "a"; for (; i < 14; ++i) a += a;'],
  ])('fits when most of the memory has moved to another global: %s', async (_, globals, change) => {
    const { linkset, s } = await changed(globals, change)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  it('fits when most of the memory moved to another global before the event it is asleep in', async () => {
    const { linkset, s } = await changed(`list a; list b = ${BIG};`, 'a = b; b = [];', 'touch_end(integer n) { llSleep(10); }')
    linkset.clock.schedule(s, linkset.clock.now, 'touch_end', { num_detected: 1 })
    linkset.advanceTime(1000)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  /** A script asleep in a handler that has run `change`, and its object. */
  async function asleep(globals: string, change: string, next = '', last = '') {
    const source = `${globals} default { touch_start(integer n) { ${change} llSleep(10.0); ${next} llSleep(10.0); ${last} llSleep(10.0); } }`
    const { linkset, scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', source: { source } }] }] })
    const s = scripts['s']!
    s.start()
    const first = s.global('a')
    linkset.clock.schedule(s, linkset.clock.now, 'touch_start', { num_detected: 1 })
    linkset.advanceTime(500)
    return { linkset, s, first }
  }

  // Each handler's local holds a list that a global holds or held, and a test may set a global while the handler sleeps.
  it.each<[string, string, string, (s: Script, first: LslValue) => void, string]>([
    ['a local and a global share a list', 'list a;', 'a = [1]; list l = a;', () => {}, 'a = [];'],
    ['the global was set to an equal list', 'list a = [1];', 'list l = a;', (s) => s.setGlobal('a', [1]), 'a = [];'],
    ['a global was set to another one’s equal list', 'list a = [1]; list b = a; list c = [1];', 'list l = a;', (s) => s.setGlobal('b', s.global('c')), 'a = [];'],
    ['so was one declared before the global that shares', 'list b; list a = [1]; list c = [1];', 'b = a; list l = a;', (s) => s.setGlobal('b', s.global('c')), 'b = []; c = [];'],
    ['so was one while another local holds that list', 'list a = [1]; list b = a; list c = [1];', 'list l = a; list m = c;', (s) => s.setGlobal('b', s.global('c')), 'b = []; c = [];'],
    ['a library function left the list of a global unchanged', 'list a = [1, 2, 3];', 'list l = llListSort(a, 2, TRUE);', () => {}, 'a = [];'],
    ['a library function left a list the handler made unchanged', 'list a;', 'a = [1, 2, 3]; list l = llListSort(a, 2, TRUE);', () => {}, 'a = [];'],
    ['a global was set back to the list it started with', 'list a = [1];', 'list l = a; a = [];', (s, first) => s.setGlobal('a', first), 'a = [];'],
  ])('holds as much as the original when it is asleep in a handler: %s', async (_, globals, change, set, next) => {
    const { linkset, s, first } = await asleep(globals, change, next)
    set(s, first)
    const copy = linkset.copy()
    const used = [linkset, copy, copy.copy()].map((object) => {
      const script = object.allScripts()[0]!
      const asleep = script.usedMemory
      object.advanceTime(10_000)
      return [asleep, script.usedMemory]
    })
    expect(used).toEqual([used[0], used[0], used[0]])
  })

  it('holds as much as the original when it is asleep in the second of two events that bring one array', async () => {
    const { linkset, s } = await changed('list kept;', '', 'http_response(key id, integer status, list metadata, string body) { if (kept == []) kept = metadata; else llSleep(10.0); }')
    const response = { request_id: '', status: 200, metadata: [1, 2, 3], body: '' }
    s.fire('http_response', response)
    linkset.clock.schedule(s, linkset.clock.now, 'http_response', response)
    linkset.advanceTime(1000)
    expect(s.handlerEvent).toBe('http_response')
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  it('holds as much as the original when a test could not set a global while the handler slept', async () => {
    const { linkset, s } = await changed('list a;', '', 'touch_end(integer n) { llSleep(10.0); a = [1]; list l = a; llSleep(10.0); }')
    linkset.clock.schedule(s, linkset.clock.now, 'touch_end', { num_detected: 1 })
    linkset.advanceTime(1000)
    expect(() => s.setGlobal('a', Array<number>(5000).fill(1))).toThrow('Stack-Heap Collision')
    linkset.advanceTime(10_000)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  it('holds as much as the original when a mock gave back the list of a global', async () => {
    const source = 'list a = [1, 2, 3]; default { touch_start(integer n) { list l = llGetAgentList(0, []); llSleep(10.0); } }'
    const { linkset, scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', source: { source } }] }] })
    const s = scripts['s']!
    s.mock('llGetAgentList', () => s.global('a'))
    s.start()
    linkset.clock.schedule(s, linkset.clock.now, 'touch_start', { num_detected: 1 })
    linkset.advanceTime(1000)
    expect(linkset.copy().allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })

  /** Have the globals `a` and `b` swap their lists. */
  const swap = (s: Script) => {
    const a = s.global('a')
    s.setGlobal('a', s.global('b'))
    s.setGlobal('b', a)
    return a
  }

  // What a test does in the first sleep and in the second, when the copy is made.
  it.each<[string, string, string, (s: Script) => LslValue | void, string, (s: Script, seen: LslValue) => void, string]>([
    ['two equal lists stay two', 'list a; list b; list c;', 'a = [1]; b = a; c = [1];', (s) => s.setGlobal('b', s.global('c')), '', () => {}, 'a = [];'],
    ['one list stays one', 'list a; list c = [1]; list b;', 'list l = c; b = [1];', (s) => s.setGlobal('b', s.global('c')), '', () => {}, 'c = [];'],
    ['two equal lists swap, and a local holds one', 'list a; list b;', 'a = [1]; b = [1]; list l = a;', swap, '', () => {}, 'a = [];'],
    ['one local holds one before they swap, another after', 'list a; list b;', 'a = [1]; b = [1]; list l = a;', swap, 'list m = a;', () => {}, 'a = []; b = [];'],
    ['they swap back', 'list a; list b;', 'a = [1]; b = [1]; list l = a;', swap, 'list m = a;', swap, 'a = [];'],
    ['an argument holds one', 'list a; list b; integer nap() { llSleep(10.0); llSleep(10.0); return 0; } f(list l, integer n) { a = []; llSleep(10.0); }', 'a = [1]; b = [1]; f(a, nap());', swap, '', () => {}, ''],
    ['two locals hold one that no global holds any more', 'list a; list b;', 'a = [1]; list l = a;', (s) => s.setGlobal('b', s.global('a')), 'list m = b; a = []; b = [];', () => {}, ''],
    ['a local takes a new list', 'list a;', 'a = [1];', (s) => s.setGlobal('a', [1, 2, 3]), 'list l = a;', () => {}, 'a = [];'],
    ['a local takes a longer text', 'string a;', '', (s) => s.setGlobal('a', 'aaaaaaaaaa'), 'string t = a;', () => {}, 'a = "";'],
    ['a list comes back that only a local holds', 'list a; list b;', 'a = [1];', (s) => s.global('a'), 'list l = a; a = [];', (s, seen) => s.setGlobal('b', seen), 'b = [];'],
    ['a list comes back that only an argument holds', 'list a; list b; integer nap() { llSleep(10.0); a = []; llSleep(10.0); return 0; } f(list l, integer n) { llSleep(10.0); }', 'a = [1]; f(a, nap());', (s) => s.global('a'), '', (s, seen) => s.setGlobal('b', seen), ''],
  ])('holds as much as the original when a test sets globals in an earlier sleep: %s', async (_, globals, change, first, next, second, last) => {
    const { linkset, s } = await asleep(globals, change, next, last)
    const seen = first(s)
    linkset.advanceTime(10_000)
    second(s, seen!)
    const copy = linkset.copy()
    const used = [linkset, copy, copy.copy()].map((object) => {
      const script = object.allScripts()[0]!
      const asleep = script.usedMemory
      object.advanceTime(10_000)
      return [asleep, script.usedMemory]
    })
    expect(used).toEqual([used[0], used[0], used[0]])
  })

  it('holds as much as the original when a test sets a global to a list from before the handler', async () => {
    const sleeping = 'llSleep(10.0); a = [1]; list l = a; c = [1]; llSleep(10.0); a = []; c = []; llSleep(10.0);'
    const { linkset, s } = await changed('list a; list b; list c;', 'a = [1];', `touch(integer n) { a = []; } touch_end(integer n) { ${sleeping} }`)
    const before = s.global('a')
    s.fire('touch', { num_detected: 1 })
    linkset.clock.schedule(s, linkset.clock.now, 'touch_end', { num_detected: 1 })
    linkset.advanceTime(500)
    s.setGlobal('b', before)
    linkset.advanceTime(10_000)
    const copy = linkset.copy()
    const used = [linkset, copy].map((object) => {
      const script = object.allScripts()[0]!
      const asleep = script.usedMemory
      object.advanceTime(10_000)
      return [asleep, script.usedMemory]
    })
    expect(used[1]).toEqual(used[0])
  })

  it('holds as much as the original when a mock sets globals', async () => {
    const source = 'list a; list b; default { touch_start(integer n) { a = [1]; b = [1]; list l = a; llResetTime(); list m = a; llSleep(10.0); a = []; b = []; llSleep(10.0); } }'
    const { linkset, scripts } = await loadLinkset({ prims: [{ scripts: [{ name: 's', source: { source } }] }] })
    const s = scripts['s']!
    s.mock('llResetTime', () => void swap(s))
    s.start()
    linkset.clock.schedule(s, linkset.clock.now, 'touch_start', { num_detected: 1 })
    linkset.advanceTime(500)
    const copy = linkset.copy()
    for (const object of [linkset, copy]) object.advanceTime(10_000)
    expect(copy.allScripts()[0]!.usedMemory).toBe(s.usedMemory)
  })
})

describe('script memory: stack', () => {
  it('keeps the stack high-water mark until the next event', async () => {
    const s = await run(`
      integer before;
      f(integer d) { if (d) f(d - 1); }
      default {
        state_entry() {
          before = llGetUsedMemory();
          f(9);
          llSay(7357, (string)(llGetUsedMemory() - before));
        }
        touch_start(integer n) {
          llSay(7357, (string)(llGetUsedMemory() - before));
        }
      }
    `)
    s.fire('touch_start', { num_detected: 1 })
    expect(reports(s)).toEqual([10 * 50, 0])
  })

  it.each([
    ['integer', 4],
    ['float', 4],
    ['key', 4],
    ['vector', 12],
    ['rotation', 16],
    ['string', 18],
    ['list', 40],
  ])('a function local %s costs %i bytes', async (type, bytes) => {
    const locals = Array.from({ length: 60 }, (_, i) => `${type} a${i};`).join(' ')
    expect((await insideCall('f()', locals, 'f();')) - (await insideCall('f()', '', 'f();'))).toBe(60 * bytes)
  })

  it('a parameter costs its type’s size', async () => {
    const both = await insideCall('f(vector v, rotation r)', '', 'f(ZERO_VECTOR, ZERO_ROTATION);')
    expect(both - (await insideCall('f()', '', 'f();'))).toBe(28)
  })

  it('bare recursion collides at a depth of 1200 to 1250', async () => {
    const s = await loadScript({
      source: `
        integer depth;
        f(integer d) { depth = d; f(d + 1); }
        default { state_entry() { f(1); } }
      `,
      memoryLimit: true,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    expect(s.global('depth')).toBeGreaterThanOrEqual(1200)
    expect(s.global('depth')).toBeLessThanOrEqual(1250)
  })
})

describe('script memory: Stack-Heap Collision', () => {
  // The padding brings this script's own use to that of the in-world probe.
  const GROW = `
    string pad = "${'p'.repeat(1114)}";
    list l;
    integer n;
    integer used;
    default {
      state_entry() {
        llSetMemoryLimit(16384);
        while (TRUE) {
          l += [n];
          n++;
          used = llGetUsedMemory();
        }
      }
    }
  `

  it('a list of distinct integers reaches 510 elements under a 16 KiB limit', async () => {
    const s = await loadScript({ source: GROW, memoryLimit: true })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    expect(s.global('n')).toBe(510)
    expect(s.global('used')).toBe(16378)
  })

  it('reports the error on DEBUG_CHANNEL and stops the script', async () => {
    const s = await loadScript({ source: GROW, scriptName: 'grower', memoryLimit: true })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    expect(s.chat).toMatchObject([
      { channel: 2147483647, text: 'Object [script:grower] Script run-time error', type: 'say' },
      { channel: 2147483647, text: 'Stack-Heap Collision', type: 'say' },
    ])
    expect(s.running).toBe(false)
  })

  it('allows an exact fit to the limit and collides on the next allocation', async () => {
    const s = await loadScript({
      source: `
        list l;
        integer n;
        default {
          state_entry() {
            llSetMemoryLimit(llGetUsedMemory() + 32);
            for (; 1;) {
              l += [n];
              n++;
            }
          }
        }
      `,
      memoryLimit: true,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    expect(s.global('n')).toBe(2)
  })

  it('a script whose code alone passes the limit collides on its first event', async () => {
    const s = await loadScript({
      source: `default { state_entry() { llSay(0, "${'x'.repeat(33000)}"); } }`,
      memoryLimit: true,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    expect(s.running).toBe(false)
  })

  it('a crashed script ignores fired events until it runs again', async () => {
    const s = await loadScript({
      source: `
        list l;
        integer touches;
        default {
          state_entry() { llSetMemoryLimit(llGetUsedMemory() + 32); for (; 1;) l += [0]; }
          touch_start(integer n) { touches++; }
        }
      `,
      memoryLimit: true,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
    s.fire('touch_start', { num_detected: 1 })
    expect(s.global('touches')).toBe(0)
  })

  it('a script that collides while loading leaves its prim untouched', async () => {
    const sibling = await loadScript({ source: 'default { link_message(integer s, integer n, string m, key k) {} }' })
    await expect(
      loadScript({
        source: `string big = "${'x'.repeat(20000)}"; default { state_entry() {} }`,
        host: sibling.host,
        memoryLimit: true,
      }),
    ).rejects.toThrow('Stack-Heap Collision')
    expect(sibling.host.scripts).toEqual([sibling])
  })

  it('an event whose parameters collide gives them back', async () => {
    const s = await loadScript({
      source: `
        default {
          state_entry() { ${REPORT} llSetMemoryLimit(llGetUsedMemory() + 100); }
          listen(integer c, string n, key k, string m) {}
          touch_start(integer n) { ${REPORT} }
        }
      `,
      memoryLimit: true,
    })
    s.start()
    const before = s.state.memory.used
    expect(() => s.fire('listen', { channel: 0, name: 'n'.repeat(30), id: '', msg: 'm'.repeat(200) })).toThrow(
      'Stack-Heap Collision',
    )
    s.state.memory.releaseStack()
    expect(s.state.memory.used).toBe(before)
  })

  it('a jump into a block whose locals collide gives them back', async () => {
    // Of two labels with one name, a jump goes to the last, so this one skips two declarations.
    const s = await loadScript({
      source: `
        default {
          touch_start(integer n) {
            llSetMemoryLimit(llGetUsedMemory() + 20);
            @on;
            jump on;
            { string a; string b; @on; }
          }
        }
      `,
      memoryLimit: true,
    })
    s.start()
    const before = s.usedMemory
    expect(() => s.fire('touch_start', { num_detected: 1 })).toThrow('Stack-Heap Collision')
    expect(s.usedMemory).toBe(before)
  })

  it('a reset rebuilds the globals at the default limit', async () => {
    // In-world (Mono, Aditi, 2026-11-14): llSetMemoryLimit(40000) -> 1, then llResetScript() -> state_entry read
    // llGetMemoryLimit() 65536. So globals that no longer fit a lowered limit are rebuilt at 65536.
    const s = await loadScript({
      source: `
        string g = "${'x'.repeat(2000)}";
        default { state_entry() { g = ""; llSetMemoryLimit(llGetUsedMemory() + 100); } }
      `,
      memoryLimit: true,
    })
    s.start()
    s.reset()
    expect(s.running).toBe(true)
    expect(s.chat.filter((c) => c.channel === 2147483647)).toEqual([])
  })

  it('a reset gives back the last event’s stack before rebuilding globals', async () => {
    const s = await loadScript({
      source: `
        string g = "${'x'.repeat(6000)}";
        f(integer d) { if (d > 0) f(d - 1); }
        default { state_entry() { g = ""; f(850); } }
      `,
      memoryLimit: true,
    })
    s.start()
    expect(() => s.reset()).not.toThrow()
    expect(s.running).toBe(true)
  })

  it('jumping out of a nested block gives back that block’s locals', async () => {
    const s = await run(`
      integer i;
      default {
        state_entry() {
          @again;
          {
            list l = [1, 2, 3];
            i++;
            if (i < 1000) jump again;
          }
          ${REPORT}
        }
      }
    `)
    expect(s.running).toBe(true)
    expect(reports(s)[0]).toBeLessThan(5000)
  })

  it('recursion past the host stack is a Stack-Heap Collision too', async () => {
    const s = await loadScript({
      source: 'f() { f(); } default { state_entry() { f(); } }',
      memoryLimit: false,
    })
    expect(() => s.start()).toThrow('Stack-Heap Collision')
  })

  it('only crashes when memoryLimit is on', async () => {
    const source = `
      list l;
      default {
        state_entry() {
          integer i;
          for (i = 0; i < 5000; i++) l += [i];
          llSay(7357, (string)llGetFreeMemory());
        }
      }
    `
    const s = await run(source)
    expect(s.running).toBe(true)
    expect(reports(s)[0]).toBeLessThan(0)
    const strict = await loadScript({ source, memoryLimit: true })
    expect(() => strict.start()).toThrow('Stack-Heap Collision')
  })
})

describe('script memory: limit functions', () => {
  async function limits(calls: string) {
    const s = await run(`
      default {
        state_entry() {
          ${calls}
        }
      }
    `)
    return reports(s)
  }

  it('starts at a 65536 limit, with free memory = limit - used', async () => {
    const [limit, used, free] = await limits(`
      llSay(7357, (string)llGetMemoryLimit());
      llSay(7357, (string)llGetUsedMemory());
      llSay(7357, (string)llGetFreeMemory());
    `)
    expect(limit).toBe(65536)
    expect(free).toBe(65536 - used!)
  })

  it.each([
    ['16384', 1, 16384],
    ['65536', 1, 65536],
    ['llGetUsedMemory() + 100', 1, null],
    ['65537', 0, 65536],
    ['llGetUsedMemory() - 1', 0, 65536],
    ['0', 0, 65536],
    ['-1', 0, 65536],
  ])('llSetMemoryLimit(%s)', async (arg, result, limit) => {
    const [ok, after, used] = await limits(`
      llSay(7357, (string)llSetMemoryLimit(${arg}));
      llSay(7357, (string)llGetMemoryLimit());
      llSay(7357, (string)llGetUsedMemory());
    `)
    expect(ok).toBe(result)
    expect(after).toBe(limit ?? used! + 100)
  })

  it('llGetSPMaxMemory reports the peak use while profiling', async () => {
    const [peak, used] = await limits(`
      llScriptProfiler(PROFILE_SCRIPT_MEMORY);
      list l = [1, 2, 3, 4, 5];
      l = [];
      llScriptProfiler(PROFILE_NONE);
      list m = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      m = [];
      llSay(7357, (string)llGetSPMaxMemory());
      llSay(7357, (string)llGetUsedMemory());
    `)
    // At the peak l held 5 integers and had room for 8; now l and m are both empty.
    expect(peak! - used!).toBe(5 * 12 + 8 * 4 - 40)
  })

  it('a reset gives back and recreates the globals', async () => {
    const s = await run(`
      list g = [1, 2, 3];
      default { state_entry() { g += [4]; ${REPORT} } }
    `)
    s.reset()
    const [first, second] = reports(s)
    expect(second).toBe(first)
  })
})
