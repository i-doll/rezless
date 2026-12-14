import { describe, it, expect } from 'vitest'
import { loadLinkset, loadScript, World } from '../src/index.js'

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
            default { touch_start(integer n) { llSleep(10); } }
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
    expect(reports(s)).toEqual([88, 0])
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
    // At the peak l held 5 integers; now l and m are both empty.
    expect(peak! - used!).toBe(5 * 16 - 40)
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
