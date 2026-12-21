import { describe, it, expect } from 'vitest'
import { LslParseError } from '@rezless/parser'
import { loadLinkset, addScript, loadScript } from '../src/index.js'
import { EOF, InventoryType, makeInventoryItem, World, type FunctionSignature } from '@rezless/vm'

describe('multi-script linkset', () => {
  describe('LSD broadcast', () => {
    it('writer script publishes; reader script receives linkset_data event', async () => {
      const writer = `
        default {
          state_entry() { llSetTimerEvent(0); }
          touch_start(integer n) {
            llLinksetDataWrite("greeting", "hello");
          }
        }
      `
      const reader = `
        integer received = 0;
        string lastKey = "";
        default {
          linkset_data(integer action, string name, string value) {
            received = received + 1;
            lastKey = name;
          }
        }
      `
      const { linkset, scripts } = await loadLinkset({
        prims: [
          {
            name: 'P1',
            scripts: [
              { source: { source: writer, filename: 'writer.lsl' }, name: 'writer' },
              { source: { source: reader, filename: 'reader.lsl' }, name: 'reader' },
            ],
          },
        ],
      })
      scripts['writer']!.start()
      scripts['reader']!.start()
      scripts['writer']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(100)
      // The writer also receives the event (LSL broadcasts to writer too).
      expect(scripts['reader']!.global('received')).toBe(1)
      expect(scripts['reader']!.global('lastKey')).toBe('greeting')
      expect(linkset.linksetData.get('greeting')?.value).toBe('hello')
    })
  })

  describe('link_message fan-out', () => {
    it('LINK_ALL_OTHERS delivers to other prims with correct sender_num', async () => {
      const sender = `
        default {
          state_entry() {}
          touch_start(integer n) {
            llMessageLinked(LINK_ALL_OTHERS, 42, "ping", "");
          }
        }
      `
      const receiver = `
        integer gotNum = 0;
        integer gotSender = 0;
        string gotStr = "";
        default {
          link_message(integer sender, integer num, string str, key id) {
            gotSender = sender;
            gotNum = num;
            gotStr = str;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            name: 'Root',
            scripts: [
              { source: { source: receiver, filename: 'r1.lsl' }, name: 'r1' },
            ],
          },
          {
            name: 'Child',
            scripts: [
              { source: { source: sender, filename: 'sender.lsl' }, name: 'sender' },
              { source: { source: receiver, filename: 'r2.lsl' }, name: 'r2' },
            ],
          },
        ],
      })
      scripts['r1']!.start()
      scripts['r2']!.start()
      scripts['sender']!.start()
      scripts['sender']!.fire('touch_start', { num_detected: 1 })
      scripts['sender']!.advanceTime(100)
      // r1 in prim 1 receives from prim 2.
      expect(scripts['r1']!.global('gotSender')).toBe(2)
      expect(scripts['r1']!.global('gotNum')).toBe(42)
      expect(scripts['r1']!.global('gotStr')).toBe('ping')
      // r2 in prim 2 (same prim as sender) does NOT receive — LINK_ALL_OTHERS excludes the calling prim.
      expect(scripts['r2']!.global('gotNum')).toBe(0)
    })

    it('LINK_THIS delivers to siblings in the same prim including caller', async () => {
      const sender = `
        default {
          state_entry() {}
          touch_start(integer n) {
            llMessageLinked(LINK_THIS, 7, "self", "");
          }
        }
      `
      const receiver = `
        integer gotNum = 0;
        default {
          link_message(integer sender, integer num, string str, key id) {
            gotNum = num;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            name: 'P1',
            scripts: [
              { source: { source: sender, filename: 's.lsl' }, name: 's' },
              { source: { source: receiver, filename: 'r.lsl' }, name: 'r' },
            ],
          },
        ],
      })
      scripts['s']!.start()
      scripts['r']!.start()
      scripts['s']!.fire('touch_start', { num_detected: 1 })
      scripts['s']!.advanceTime(100)
      expect(scripts['r']!.global('gotNum')).toBe(7)
    })
  })

  describe('link addressing', () => {
    it('llGetNumberOfPrims and llGetLinkNumber report linkset shape', async () => {
      const probe = `
        integer myLink = 0;
        integer total = 0;
        string root = "";
        string second = "";
        default {
          state_entry() {
            myLink = llGetLinkNumber();
            total = llGetNumberOfPrims();
            root = llGetLinkName(1);
            second = llGetLinkName(2);
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          { name: 'Root', scripts: [{ source: { source: probe, filename: 'a.lsl' }, name: 'a' }] },
          { name: 'Child', scripts: [{ source: { source: probe, filename: 'b.lsl' }, name: 'b' }] },
        ],
      })
      scripts['a']!.start()
      scripts['b']!.start()
      expect(scripts['a']!.global('myLink')).toBe(1)
      expect(scripts['a']!.global('total')).toBe(2)
      expect(scripts['a']!.global('root')).toBe('Root')
      expect(scripts['a']!.global('second')).toBe('Child')
      expect(scripts['b']!.global('myLink')).toBe(2)
    })

    // In-world: link 0 in a linkset is NULL_KEY from the root and the root prim from a child.
    it('llGetLinkKey(0) / llGetLinkName(0) in a multi-prim linkset', async () => {
      const probe = `
        string k = "unset";
        string n = "unset";
        default { state_entry() { k = (string)llGetLinkKey(0); n = llGetLinkName(0); } }
      `
      const { linkset, scripts } = await loadLinkset({
        prims: [
          { name: 'Root', scripts: [{ source: { source: probe, filename: 'a.lsl' }, name: 'a' }] },
          { name: 'Child', scripts: [{ source: { source: probe, filename: 'b.lsl' }, name: 'b' }] },
        ],
      })
      scripts['a']!.start()
      scripts['b']!.start()
      expect(scripts['a']!.global('k')).toBe('00000000-0000-0000-0000-000000000000')
      expect(scripts['a']!.global('n')).toBe('00000000-0000-0000-0000-000000000000')
      expect(scripts['b']!.global('k')).toBe(linkset.prims[0]!.key)
      expect(scripts['b']!.global('n')).toBe('Root')
    })

    it('lone prim reports linkNumber 0 and 1 prim', async () => {
      const probe = `
        integer myLink = 9;
        integer total = 0;
        default { state_entry() { myLink = llGetLinkNumber(); total = llGetNumberOfPrims(); } }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      scripts['p']!.start()
      expect(scripts['p']!.global('myLink')).toBe(0)
      expect(scripts['p']!.global('total')).toBe(1)
    })
  })

  describe('inventory introspection', () => {
    it('loadLinkset propagates inventory name as scriptName so llGetScriptName matches', async () => {
      const probe = `
        string mine = "";
        default { state_entry() { mine = llGetScriptName(); } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: probe, filename: 'inline.lsl' }, name: 'CustomName' },
            ],
          },
        ],
      })
      scripts['CustomName']!.start()
      expect(scripts['CustomName']!.global('mine')).toBe('CustomName')
    })

    it('llGetInventoryNumber(INVENTORY_SCRIPT) matches scripts in prim', async () => {
      const probe = `
        integer count = 0;
        string first = "";
        default { state_entry() {
          count = llGetInventoryNumber(INVENTORY_SCRIPT);
          first = llGetInventoryName(INVENTORY_SCRIPT, 0);
        } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: probe, filename: 'a.lsl' }, name: 'a' },
              { source: { source: probe, filename: 'b.lsl' }, name: 'b' },
            ],
          },
        ],
      })
      scripts['a']!.start()
      expect(scripts['a']!.global('count')).toBe(2)
      expect(scripts['a']!.global('first')).toBe('a')
    })

    it('llGetInventoryAcquireTime returns ISO 8601 UTC string', async () => {
      const probe = `
        string ts = "";
        default { state_entry() { ts = llGetInventoryAcquireTime("memo"); } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [
              {
                name: 'memo',
                type: 7,
                key: '00000000-0000-0000-0000-000000000123',
                creator: '00000000-0000-0000-0000-000000000000',
                description: '',
                acquireTimeMs: 1712668508000, // 2024-04-09T13:15:08Z
                permMask: { base: 0, owner: 0, group: 0, everyone: 0, next: 0 },
              },
            ],
            scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }],
          },
        ],
      })
      scripts['p']!.start()
      expect(scripts['p']!.global('ts')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
      expect(scripts['p']!.global('ts')).toBe('2024-04-09T13:15:08Z')
    })

    it('llGetNotecardLine returns EOF past the end', async () => {
      const probe = `
        string past = "";
        key kPast;
        default {
          state_entry() {
            kPast = llGetNotecardLine("memo", 99);
          }
          dataserver(key id, string data) {
            if (id == kPast) past = data;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [
              makeInventoryItem({ name: 'memo', type: InventoryType.NOTECARD, notecardLines: ['only line'] }),
            ],
            scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }],
          },
        ],
      })
      scripts['p']!.start()
      scripts['p']!.advanceTime(1000)
      expect(scripts['p']!.global('past')).toBe(EOF)
    })

    // In-world: once a dataserver read has cached the probe notecard, llGetNotecardLineSync line 0
    // is "line0" and past the end is EOF.
    it('llGetNotecardLineSync returns the line at once, or EOF past the end', async () => {
      const probe = `
        string first = "";
        string past = "";
        default {
          state_entry() { llGetNumberOfNotecardLines("memo"); }
          dataserver(key q, string d) {
            first = llGetNotecardLineSync("memo", 0);
            past = llGetNotecardLineSync("memo", 1);
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [makeInventoryItem({ name: 'memo', type: InventoryType.NOTECARD, notecardLines: ['line0'] })],
            scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }],
          },
        ],
      })
      scripts['p']!.start()
      scripts['p']!.advanceTime(1000)
      expect(scripts['p']!.global('first')).toBe('line0')
      expect(scripts['p']!.global('past')).toBe(EOF)
    })

    // In-world: llGetNotecardLineSync("nope5", 0) says "Could not find notecard 'nope5'." and returns NAK.
    it('llGetNotecardLineSync on a missing notecard says an error and returns NAK', async () => {
      const probe = `
        string got = "";
        default { state_entry() { got = llGetNotecardLineSync("nope5", 0); } }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      expect(p.global('got')).toBe('\n\x15\n')
      expect(p.chat).toMatchObject([
        { channel: 2147483647, text: "Could not find notecard 'nope5'.", type: 'say' },
      ])
    })

    // In-world: llGetInventoryPermMask("nope3", MASK_OWNER) -> "No item named 'nope3'.";
    // llGetInventoryAcquireTime("nope4") -> "No item named 'nope4'.".
    it('llGetInventoryPermMask and llGetInventoryAcquireTime say an error for a missing item', async () => {
      const probe = `
        integer m = 9;
        string t = "x";
        default {
          state_entry() {
            m = llGetInventoryPermMask("nope3", MASK_OWNER);
            t = llGetInventoryAcquireTime("nope4");
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      expect(p.global('m')).toBe(0)
      expect(p.global('t')).toBe('')
      expect(p.chat).toMatchObject([
        { channel: 2147483647, text: "No item named 'nope3'.", type: 'say' },
        { channel: 2147483647, text: "No item named 'nope4'.", type: 'say' },
      ])
    })

    // In-world: llSetScriptState("nope6", FALSE) -> "Could not find script 'nope6'.";
    // llResetOtherScript("nope7") -> "Could not find script 'nope7'" (no full stop).
    it('llSetScriptState and llResetOtherScript say an error for a missing script', async () => {
      const probe = `
        default {
          state_entry() {
            llSetScriptState("nope6", FALSE);
            llResetOtherScript("nope7");
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      expect(p.chat).toMatchObject([
        { channel: 2147483647, text: "Could not find script 'nope6'.", type: 'say' },
        { channel: 2147483647, text: "Could not find script 'nope7'", type: 'say' },
      ])
    })

    // In-world: llGetInventoryKey("nope") then llGetInventoryCreator("nope") gave one error.
    it('llGetInventoryCreator says an error for a missing item; llGetInventoryKey and llGetInventoryType stay silent', async () => {
      const probe = `
        key k;
        key c;
        integer t;
        default {
          state_entry() {
            k = llGetInventoryKey("nope");
            c = llGetInventoryCreator("nope");
            t = llGetInventoryType("nope");
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      expect(p.global('k')).toBe('00000000-0000-0000-0000-000000000000')
      expect(p.global('c')).toBe('00000000-0000-0000-0000-000000000000')
      expect(p.global('t')).toBe(-1)
      expect(p.chat).toMatchObject([{ channel: 2147483647, text: "No item named 'nope'.", type: 'say' }])
    })

    // https://wiki.secondlife.com/wiki/LlGetInventoryCreator
    // In-world: a script i doll made, a Library script and a script another avatar made, dropped in
    // one prim -> i doll's key, NULL_KEY and the other maker's key (Aditi, SLua Tideland, 2026-11-24).
    describe('script creator', () => {
      const probe = `
        key mine;
        key other;
        default {
          state_entry() {
            mine = llGetInventoryCreator(llGetScriptName());
            other = llGetInventoryCreator("other");
          }
        }
      `
      const maker = 'c0ffee00-0000-4000-8000-000000000001'

      it('is NULL_KEY by default, as for a Library script', async () => {
        const { scripts } = await loadLinkset({
          owner: 'a0000000-0000-4000-8000-000000000001',
          prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
        })
        scripts['p']!.start()
        expect(scripts['p']!.global('mine')).toBe('00000000-0000-0000-0000-000000000000')
      })

      it('is the creator a loadLinkset script names', async () => {
        const { scripts } = await loadLinkset({
          prims: [{ scripts: [
            { source: { source: probe, filename: 'p.lsl' }, name: 'p', creator: maker },
            { source: { source: 'default { state_entry() {} }', filename: 'other.lsl' }, name: 'other', creator: 'b0000000-0000-4000-8000-000000000002' },
          ] }],
        })
        scripts['p']!.start()
        expect(scripts['p']!.global('mine')).toBe(maker)
        expect(scripts['p']!.global('other')).toBe('b0000000-0000-4000-8000-000000000002')
      })

      it('is the creator a script added with addScript names', async () => {
        const { prims } = await loadLinkset({ prims: [{}] })
        const s = await addScript(prims[0]!, { source: { source: probe, filename: 'p.lsl' }, name: 'p', creator: maker })
        expect(s.global('mine')).toBe(maker)
      })

      it('is the creator loadScript names, for SLua too', async () => {
        const s = await loadScript({ source: 'mine = ll.GetInventoryCreator(ll.GetScriptName())', filename: 'p.luau', creator: maker })
        s.start()
        expect(s.global('mine')).toBe(maker)
      })

      it('stays on a copy of the object', async () => {
        const { linkset } = await loadLinkset({
          prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p', creator: maker }] }],
        })
        const copy = linkset.copy()
        copy.allScripts()[0]!.start()
        expect(copy.allScripts()[0]!.global('mine')).toBe(maker)
      })

      // In-world: saving new source over another maker's script in the prim kept that maker as its
      // creator (Aditi, SLua Tideland, 2026-11-24).
      it('stays when the script is saved again', async () => {
        const { prims, scripts } = await loadLinkset({
          prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p', creator: maker }] }],
        })
        prims[0]!.replaceInventory('p', {})
        scripts['p']!.start()
        expect(scripts['p']!.global('mine')).toBe(maker)
      })
    })

    // In-world: llGetScriptState("nope") gives "Could not find script 'nope'." and returns 0.
    it('llGetScriptState on a missing script says an error and returns 0', async () => {
      const probe = `
        integer st = 9;
        default { state_entry() { st = llGetScriptState("nope"); } }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      expect(p.global('st')).toBe(0)
      expect(p.chat).toMatchObject([{ channel: 2147483647, text: "Could not find script 'nope'.", type: 'say' }])
    })

    // In-world: a missing notecard says an error and fires no dataserver event; the key is still returned.
    it.each([
      ['llGetNotecardLine("nope", 0)'],
      ['llGetNumberOfNotecardLines("nope")'],
    ])('%s on a missing notecard says an error and fires no dataserver event', async (call) => {
      const probe = `
        integer events = 0;
        key k;
        default {
          state_entry() { k = ${call}; }
          dataserver(key id, string data) { events = events + 1; }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }] }],
      })
      const p = scripts['p']!
      p.start()
      p.advanceTime(1000)
      expect(p.global('events')).toBe(0)
      expect(p.global('k')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      expect(p.global('k')).not.toBe('00000000-0000-0000-0000-000000000000')
      expect(p.chat).toMatchObject([
        { channel: 2147483647, text: "Could not find notecard 'nope'.", type: 'say' },
      ])
    })

    // In-world: dataserver events reach every script in the prim, not only the requester.
    it('delivers notecard dataserver events to every script in the prim', async () => {
      const requester = `default { state_entry() { llGetNotecardLine("memo", 0); } }`
      const sibling = `
        string got = "";
        default { dataserver(key id, string data) { got = data; } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [
              makeInventoryItem({ name: 'memo', type: InventoryType.NOTECARD, notecardLines: ['hello'] }),
            ],
            scripts: [
              { source: { source: requester, filename: 'req.lsl' }, name: 'req' },
              { source: { source: sibling, filename: 'sib.lsl' }, name: 'sib' },
            ],
          },
        ],
      })
      scripts['sib']!.start()
      scripts['req']!.start()
      scripts['req']!.advanceTime(1000)
      expect(scripts['sib']!.global('got')).toBe('hello')
    })

    it('respondToDataserver delivers to every script in the prim', async () => {
      const requester = `default { state_entry() { llRequestAgentData(NULL_KEY, DATA_NAME); } }`
      const sibling = `
        string got = "";
        default { dataserver(key id, string data) { got = data; } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: requester, filename: 'req.lsl' }, name: 'req' },
              { source: { source: sibling, filename: 'sib.lsl' }, name: 'sib' },
            ],
          },
        ],
      })
      scripts['sib']!.start()
      scripts['req']!.start()
      scripts['req']!.respondToLastDataserver('Alice')
      expect(scripts['sib']!.global('got')).toBe('Alice')
    })

    // In-world: llGetInventoryName walks items alphabetically, not in insertion order.
    it('llGetInventoryName returns items in alphabetical order', async () => {
      const probe = `
        list names;
        default { state_entry() {
          integer i;
          for (i = 0; i < llGetInventoryNumber(INVENTORY_ALL); i++)
            names += llGetInventoryName(INVENTORY_ALL, i);
        } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [
              makeInventoryItem({ name: 'zeta', type: InventoryType.NOTECARD }),
              makeInventoryItem({ name: 'alpha', type: InventoryType.TEXTURE }),
            ],
            scripts: [{ source: { source: probe, filename: 'm.lsl' }, name: 'm' }],
          },
        ],
      })
      scripts['m']!.start()
      expect(scripts['m']!.global('names')).toEqual(['alpha', 'm', 'zeta'])
    })

    // Measured in-world: case-insensitive, digit runs compare as numbers (shorter run first), and
    // non-ASCII characters are dropped from item names.
    it('llGetInventoryName sorts case-insensitively with numeric digit runs', async () => {
      const probe = `
        list names;
        default { state_entry() {
          integer i;
          for (i = 0; i < llGetInventoryNumber(INVENTORY_NOTECARD); i++)
            names += llGetInventoryName(INVENTORY_NOTECARD, i);
        } }
      `
      const notecards = ['Banana', 'apple', 'Cherry', '_date', '10 fig', '9 egg', 'a10', 'a2', 'A3', 'a1b', 'a01', 'a-z', 'a z', 'aZ', 'éclair']
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: notecards.map((name) => makeInventoryItem({ name, type: InventoryType.NOTECARD })),
            scripts: [{ source: { source: probe, filename: 'm.lsl' }, name: 'm' }],
          },
        ],
      })
      scripts['m']!.start()
      expect((scripts['m']!.global('names') as string[]).join('|')).toBe(
        '9 egg|10 fig|_date|a z|a-z|a1b|a2|A3|a01|a10|apple|aZ|Banana|Cherry|clair',
      )
    })

    it('llGetInventoryName puts a name before longer names it prefixes', async () => {
      const probe = `
        string first;
        default { state_entry() { first = llGetInventoryName(INVENTORY_NOTECARD, 0); } }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: ['apple', 'app'].map((name) => makeInventoryItem({ name, type: InventoryType.NOTECARD })),
            scripts: [{ source: { source: probe, filename: 'm.lsl' }, name: 'm' }],
          },
        ],
      })
      scripts['m']!.start()
      expect(scripts['m']!.global('first')).toBe('app')
    })

    // Measured in Second Life, 2026-10-30: notecards abc, ABC, Abc, apple, app, App and a script
    // created as "éscript" list as ABC|Abc|abc|App|app|apple|rz_q|script.
    it('llGetInventoryName breaks case-only ties uppercase first', async () => {
      const probe = `
        list names;
        default { state_entry() {
          integer i;
          for (i = 0; i < llGetInventoryNumber(INVENTORY_NOTECARD); i++)
            names += llGetInventoryName(INVENTORY_NOTECARD, i);
        } }
      `
      const notecards = ['abc', 'ABC', 'Abc', 'apple', 'app', 'App']
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: notecards.map((name) => makeInventoryItem({ name, type: InventoryType.NOTECARD })),
            scripts: [{ source: { source: probe, filename: 'm.lsl' }, name: 'm' }],
          },
        ],
      })
      scripts['m']!.start()
      expect((scripts['m']!.global('names') as string[]).join('|')).toBe('ABC|Abc|abc|App|app|apple')
    })

    it('drops non-ASCII characters from script names too', async () => {
      const probe = `
        string me; string listed;
        default { state_entry() {
          me = llGetScriptName();
          listed = llGetInventoryName(INVENTORY_SCRIPT, 0);
        } }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: probe, filename: 'm.lsl' }, name: 'éscript' }] }],
      })
      const s = Object.values(scripts)[0]!
      s.start()
      expect(s.global('me')).toBe('script')
      expect(s.global('listed')).toBe('script')
    })

    it('llGetNotecardLine reads notecard inventory via dataserver', async () => {
      const probe = `
        string got = "";
        key reqKey = NULL_KEY;
        default {
          state_entry() {
            reqKey = llGetNotecardLine("memo", 1);
          }
          dataserver(key id, string data) {
            if (id == reqKey) got = data;
          }
        }
      `
      // Built via the public makeInventoryItem helper; exercises the
      // default-fill paths so users don't have to spell out every field.
      // Pass `key` through to keep the refactor value-preserving with the
      // earlier inline-object form of this test.
      const memo = makeInventoryItem({
        name: 'memo',
        type: InventoryType.NOTECARD,
        key: '00000000-0000-0000-0000-000000000123',
        notecardLines: ['line zero', 'line one', 'line two'],
      })
      const { scripts } = await loadLinkset({
        prims: [
          {
            inventory: [memo],
            scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }],
          },
        ],
      })
      scripts['p']!.start()
      scripts['p']!.advanceTime(1000)
      expect(scripts['p']!.global('got')).toBe('line one')
    })

    it.each([
      ['llGetNotecardLine', 'llGetNotecardLine("memo", 0);'],
      ['llGetNumberOfNotecardLines', 'llGetNumberOfNotecardLines("memo");'],
    ])('%s schedules dataserver after the throttle delay (issue #32)', async (_name, call) => {
      // Each builtin must schedule its dataserver event after the documented
      // throttle delay, not at the pre-call clock — otherwise the queued
      // event timestamp ends up earlier than the next instruction's clock,
      // inverting LSL's wall-clock ordering.
      const probe = `
        default {
          state_entry() {
            ${call}
            llOwnerSay("snapshot");
          }
        }
      `
      const { linkset, scripts } = await loadLinkset({
        prims: [
          {
            inventory: [
              {
                name: 'memo',
                type: 7,
                key: '00000000-0000-0000-0000-000000000123',
                creator: '00000000-0000-0000-0000-000000000000',
                description: '',
                acquireTimeMs: 0,
                permMask: { base: 0, owner: 0, group: 0, everyone: 0, next: 0 },
                notecardLines: ['only line'],
              },
            ],
            scripts: [{ source: { source: probe, filename: 'p.lsl' }, name: 'p' }],
          },
        ],
      })
      let snapshotNow = -1
      let dataserverAt = -1
      scripts['p']!.mock('llOwnerSay', (ctx) => {
        snapshotNow = ctx.state.clock.now
        const ev = linkset.clock.pendingEvents().find((e) => e.event === 'dataserver')
        dataserverAt = ev ? ev.at : -1
        return undefined
      })
      scripts['p']!.start()
      expect(dataserverAt).toBeGreaterThanOrEqual(snapshotNow)
    })
  })

  describe('script control', () => {
    it('llSetScriptState pauses event delivery to a sibling', async () => {
      const writer = `
        integer counter = 0;
        default {
          touch_start(integer n) {
            counter = counter + 1;
            llLinksetDataWrite("k", (string)counter);
          }
        }
      `
      const reader = `
        integer received = 0;
        default {
          linkset_data(integer action, string name, string value) { received += 1; }
        }
      `
      const controller = `
        default {
          touch_start(integer n) {
            llSetScriptState("reader", FALSE);
          }
        }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: writer, filename: 'w.lsl' }, name: 'writer' },
              { source: { source: reader, filename: 'r.lsl' }, name: 'reader' },
              { source: { source: controller, filename: 'c.lsl' }, name: 'controller' },
            ],
          },
        ],
      })
      scripts['writer']!.start()
      scripts['reader']!.start()
      scripts['controller']!.start()
      scripts['writer']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(100)
      expect(scripts['reader']!.global('received')).toBe(1)
      scripts['controller']!.fire('touch_start', { num_detected: 1 })
      scripts['writer']!.fire('touch_start', { num_detected: 1 })
      // Reader is paused, so it shouldn't have received the second event.
      expect(scripts['reader']!.global('received')).toBe(1)
      // In-world: a linkset_data event raised while the script was stopped
      // never arrived after llSetScriptState(TRUE) (Aditi, SLua Tideland,
      // 2026-11-13).
      scripts['reader']!.running = true
      scripts['reader']!.resumeParked()
      linkset.drainQueue()
      expect(scripts['reader']!.global('received')).toBe(1)
      scripts['writer']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(100)
      expect(scripts['reader']!.global('received')).toBe(2)
    })

    it('llResetOtherScript reinitialises a sibling on the next drain', async () => {
      const sibling = `
        integer counter = 0;
        default {
          touch_start(integer n) { counter = counter + 1; }
        }
      `
      const controller = `
        default {
          touch_start(integer n) {
            llResetOtherScript("sibling");
          }
        }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: controller, filename: 'c.lsl' }, name: 'controller' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['controller']!.start()
      scripts['sibling']!.fire('touch_start', { num_detected: 1 })
      scripts['sibling']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['sibling']!.global('counter')).toBe(2)
      scripts['controller']!.fire('touch_start', { num_detected: 1 })
      // The reset is scheduled, not synchronous — drain to apply it.
      linkset.drainQueue()
      expect(scripts['sibling']!.global('counter')).toBe(0)
    })

    // In-world: B's 1 s timer ticked at 1,2,3,4; paused at 4.0, resumed at 9.1 -> a tick at 9.1, then every 1 s.
    it('llSetScriptState resume fires one catch-up tick at once, then the usual cadence', async () => {
      const sibling = `
        integer ticks = 0;
        float last;
        default {
          state_entry() { llSetTimerEvent(1.0); }
          timer() { ticks = ticks + 1; last = llGetTime(); }
        }
      `
      const driver = `
        integer on = TRUE;
        default { touch_start(integer n) { on = !on; llSetScriptState("sibling", on); } }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: driver, filename: 'd.lsl' }, name: 'driver' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['driver']!.start()
      linkset.advanceTime(4000)
      expect(scripts['sibling']!.global('ticks')).toBe(4)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(5100)
      expect(scripts['sibling']!.global('ticks')).toBe(4)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['sibling']!.global('ticks')).toBe(5)
      expect(scripts['sibling']!.global('last')).toBeCloseTo(9.1)
      linkset.advanceTime(999)
      expect(scripts['sibling']!.global('ticks')).toBe(5)
      linkset.advanceTime(1)
      expect(scripts['sibling']!.global('ticks')).toBe(6)
      expect(scripts['sibling']!.global('last')).toBeCloseTo(10.1)
    })

    it('llSetScriptState resume does not flood catch-up ticks after a long pause', async () => {
      const sibling = `
        integer ticks = 0;
        default {
          state_entry() { llSetTimerEvent(1.0); }
          timer() { ticks = ticks + 1; }
        }
      `
      const driver = `default { touch_start(integer n) { llSetScriptState("sibling", TRUE); } }`
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: driver, filename: 'd.lsl' }, name: 'driver' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['driver']!.start()
      linkset.advanceTime(2500)
      expect(scripts['sibling']!.global('ticks')).toBe(2)
      scripts['sibling']!.running = false
      linkset.advanceTime(100_000)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['sibling']!.global('ticks')).toBe(3)
      linkset.advanceTime(500)
      expect(scripts['sibling']!.global('ticks')).toBe(3)
      linkset.advanceTime(700)
      expect(scripts['sibling']!.global('ticks')).toBe(4)
    })

    it('llSetScriptState resume keeps the timer phase when no tick was missed', async () => {
      const sibling = `
        integer ticks = 0;
        default {
          state_entry() { llSetTimerEvent(1.0); }
          timer() { ticks = ticks + 1; }
        }
      `
      const driver = `
        integer on = TRUE;
        default { touch_start(integer n) { on = !on; llSetScriptState("sibling", on); } }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: driver, filename: 'd.lsl' }, name: 'driver' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['driver']!.start()
      linkset.advanceTime(200)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(300)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      linkset.advanceTime(499)
      expect(scripts['sibling']!.global('ticks')).toBe(0)
      linkset.advanceTime(1)
      expect(scripts['sibling']!.global('ticks')).toBe(1)
    })

    // In-world: llResetOtherScript on a paused script is ignored; after resume its globals
    // are kept and no state_entry runs. Link messages sent while it is paused are never delivered.
    it('a paused sibling ignores llResetOtherScript and drops link messages', async () => {
      const sibling = `
        integer entries;
        integer messages;
        integer touches;
        default {
          state_entry() { entries++; }
          link_message(integer s, integer n, string m, key k) { messages++; }
          touch_start(integer n) { touches++; }
        }
      `
      const driver = `
        default {
          touch_start(integer n) {
            llSetScriptState("sibling", FALSE);
            llMessageLinked(LINK_THIS, 1, "", "");
            llMessageLinked(LINK_THIS, 2, "", "");
            llResetOtherScript("sibling");
            llSetScriptState("sibling", TRUE);
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: driver, filename: 'd.lsl' }, name: 'driver' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['driver']!.start()
      scripts['sibling']!.fire('touch_start', { num_detected: 1 })
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      scripts['driver']!.advanceTime(1000)
      expect(scripts['sibling']!.global('touches')).toBe(1)
      expect(scripts['sibling']!.global('entries')).toBe(1)
      expect(scripts['sibling']!.global('messages')).toBe(0)
    })

    // In-world: the sibling counted to 2; the driver's llResetOtherScript then llSetScriptState FALSE
    // left llGetScriptState at 0; after llSetScriptState TRUE the sibling's state_entry said its counter
    // was 0, and it still read 0 (Aditi, SLua Tideland, 2026-11-23).
    it('llResetOtherScript then pausing the sibling still resets it, and it stays paused', async () => {
      const sibling = `
        integer counter = 0;
        default {
          state_entry() { llSay(0, "entry " + (string)counter); }
          touch_start(integer n) { counter = counter + 1; }
        }
      `
      const driver = `
        integer done;
        default {
          touch_start(integer n) {
            if (done) { llSetScriptState("sibling", TRUE); llSay(0, "resumed"); return; }
            llResetOtherScript("sibling");
            llSetScriptState("sibling", FALSE);
            done = TRUE;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: sibling, filename: 's.lsl' }, name: 'sibling' },
              { source: { source: driver, filename: 'd.lsl' }, name: 'driver' },
            ],
          },
        ],
      })
      scripts['sibling']!.start()
      scripts['driver']!.start()
      scripts['sibling']!.fire('touch_start', { num_detected: 1 })
      scripts['sibling']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['sibling']!.global('counter')).toBe(2)
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['sibling']!.global('counter')).toBe(0)
      expect(scripts['sibling']!.running).toBe(false)
      expect(scripts['sibling']!.chat.map((c) => c.text)).toEqual(['entry 0'])
      scripts['driver']!.fire('touch_start', { num_detected: 1 })
      scripts['driver']!.advanceTime(1000)
      expect(scripts['sibling']!.running).toBe(true)
      expect(scripts['sibling']!.global('counter')).toBe(0)
      expect(scripts['sibling']!.chat.map((c) => c.text)).toEqual(['entry 0', 'entry 0'])
      expect(scripts['driver']!.chat.map((c) => c.text)).toEqual(['resumed'])
    })

    it('llGetScriptState reflects running flag', async () => {
      const probe = `
        integer beforeStop = 0;
        integer afterStop = 0;
        default {
          state_entry() {
            beforeStop = llGetScriptState("other");
            llSetScriptState("other", FALSE);
            afterStop = llGetScriptState("other");
          }
        }
      `
      const noop = `default { state_entry() { } }`
      const { scripts } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: probe, filename: 'p.lsl' }, name: 'p' },
              { source: { source: noop, filename: 'o.lsl' }, name: 'other' },
            ],
          },
        ],
      })
      scripts['p']!.start()
      scripts['other']!.start()
      expect(scripts['p']!.global('beforeStop')).toBe(1)
      expect(scripts['p']!.global('afterStop')).toBe(0)
    })
  })

  describe('llDie', () => {
    it('llDie marks every script in the linkset as dead', async () => {
      const dier = `default { touch_start(integer n) { llDie(); } }`
      const peer = `
        integer ticks = 0;
        default {
          state_entry() { llSetTimerEvent(0.1); }
          timer() { ticks = ticks + 1; }
        }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [{ source: { source: dier, filename: 'd.lsl' }, name: 'dier' }],
          },
          {
            scripts: [{ source: { source: peer, filename: 'p.lsl' }, name: 'peer' }],
          },
        ],
      })
      scripts['dier']!.start()
      scripts['peer']!.start()
      linkset.advanceTime(250)
      expect(scripts['peer']!.global('ticks')).toBeGreaterThan(0)
      const ticksBefore = scripts['peer']!.global('ticks') as number
      scripts['dier']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['dier']!.dead).toBe(true)
      expect(scripts['peer']!.dead).toBe(true)
      // No further timer fires after death.
      linkset.advanceTime(5000)
      expect(scripts['peer']!.global('ticks')).toBe(ticksBefore)
    })
  })

  describe('loadLinkset', () => {
    it('throws on a script name repeated in one prim', async () => {
      const src = `default { state_entry() {} }`
      await expect(
        loadLinkset({
          prims: [{
            scripts: [
              { source: { source: src, filename: 'a.lsl' }, name: 'shared' },
              { source: { source: src, filename: 'b.lsl' }, name: 'shared' },
            ],
          }],
        }),
      ).rejects.toThrow(/duplicate script name 'shared' in one prim/)
    })

    it('loads the same script name in different prims, each running in its own prim', async () => {
      const src = `default { touch_start(integer n) { llSay(0, (string)llGetLinkNumber()); } }`
      const { linkset, scripts, scriptsByPrim } = await loadLinkset({
        prims: [
          { scripts: [{ source: { source: src, filename: 'a.lsl' }, name: 'Button Handler' }, { source: { source: 'default { state_entry() {} }', filename: 'root.lsl' }, name: 'root' }] },
          { scripts: [{ source: { source: src, filename: 'b.lsl' }, name: 'Button Handler' }] },
        ],
      })
      linkset.startAll()
      const [rootButton, childButton] = [scriptsByPrim[0]!['Button Handler']!, scriptsByPrim[1]!['Button Handler']!]
      expect(rootButton).not.toBe(childButton)
      expect(rootButton.host).toBe(linkset.prims[0])
      expect(childButton.host).toBe(linkset.prims[1])
      expect(scripts['root']).toBe(scriptsByPrim[0]!['root'])
      expect(() => scripts['Button Handler']).toThrow(/'Button Handler' is in more than one prim; read it from scriptsByPrim/)
      expect(Object.keys(scripts).sort()).toEqual(['Button Handler', 'root'])
      linkset.touch(2)
      expect(childButton).toHaveSaid(0, '2')
      expect(rootButton).not.toHaveSaid(0, '2')
    })

    it('llSetScriptState by name stops only the script in the caller\'s prim', async () => {
      const worker = `integer ticks; default { state_entry() { llSetTimerEvent(1.0); } timer() { ++ticks; } }`
      const stopper = `default { touch_start(integer n) { llSetScriptState("worker", FALSE); } }`
      const { linkset, scriptsByPrim } = await loadLinkset({
        prims: [
          { scripts: [{ source: { source: worker, filename: 'w0.lsl' }, name: 'worker' }, { source: { source: stopper, filename: 's.lsl' }, name: 'stopper' }] },
          { scripts: [{ source: { source: worker, filename: 'w1.lsl' }, name: 'worker' }] },
        ],
      })
      linkset.startAll()
      linkset.touch(1)
      linkset.advanceTime(5000)
      expect(scriptsByPrim[0]!['worker']!.running).toBe(false)
      expect(scriptsByPrim[1]!['worker']!.running).toBe(true)
      expect(scriptsByPrim[1]!['worker']!.global('ticks')).toBeGreaterThan(0)
    })
  })

  describe('llSleep frame quantum', () => {
    it('llSleep(0) and negative values are no-ops', async () => {
      const src = `
        float zeroAdvance = -1.0;
        float negAdvance = -1.0;
        default {
          state_entry() { llResetTime(); }
          touch_start(integer n) {
            float t0 = llGetTime();
            llSleep(0.0);
            zeroAdvance = llGetTime() - t0;
            float t1 = llGetTime();
            llSleep(-1.0);
            negAdvance = llGetTime() - t1;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: src, filename: 'p.lsl' }, name: 'p' }] }],
      })
      scripts['p']!.start()
      scripts['p']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['p']!.global('zeroAdvance') as number).toBe(0)
      expect(scripts['p']!.global('negAdvance') as number).toBe(0)
    })

    it('llSleep(0.001) is rounded up to one server frame', async () => {
      const src = `
        float advance = 0.0;
        default {
          state_entry() { llResetTime(); }
          touch_start(integer n) {
            float t0 = llGetTime();
            llSleep(0.001);
            advance = llGetTime() - t0;
          }
        }
      `
      const { scripts } = await loadLinkset({
        prims: [{ scripts: [{ source: { source: src, filename: 'p.lsl' }, name: 'p' }] }],
      })
      scripts['p']!.start()
      scripts['p']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['p']!.global('advance') as number).toBeCloseTo(1 / 45, 5)
    })
  })

  describe('shared clock', () => {
    it('llGetTime in two scripts agrees after advanceTime', async () => {
      const src = `
        float t = 0.0;
        default {
          state_entry() { llResetTime(); }
          touch_start(integer n) { t = llGetTime(); }
        }
      `
      const { scripts, linkset } = await loadLinkset({
        prims: [
          {
            scripts: [
              { source: { source: src, filename: 'a.lsl' }, name: 'a' },
              { source: { source: src, filename: 'b.lsl' }, name: 'b' },
            ],
          },
        ],
      })
      scripts['a']!.start()
      scripts['b']!.start()
      linkset.advanceTime(2500)
      scripts['a']!.fire('touch_start', { num_detected: 1 })
      scripts['b']!.fire('touch_start', { num_detected: 1 })
      expect(scripts['a']!.global('t')).toBeCloseTo(2.5)
      expect(scripts['b']!.global('t')).toBeCloseTo(2.5)
    })
  })
})

describe('llResetOtherScript and state changes', () => {
  it('a pending reset survives a state change in the target', async () => {
    const { scripts } = await loadLinkset({
      prims: [
        {
          scripts: [
            {
              name: 'a',
              source: {
                source: `
                  default { link_message(integer s, integer n, string m, key k) { state two; } }
                  state two { state_entry() { } }
                `,
              },
            },
            {
              name: 'b',
              source: {
                source: `
                  default {
                    touch_start(integer n) {
                      llMessageLinked(LINK_THIS, 0, "", "");
                      llResetOtherScript("a");
                    }
                  }
                `,
              },
            },
          ],
        },
      ],
    })
    scripts.a!.start()
    scripts.b!.start()
    scripts.b!.fire('touch_start', { num_detected: 1 })
    expect(scripts.a!.currentState).toBe('default')
  })
})

describe('event queue cap with a stopped script', () => {
  it('keeps the events queued before the stop and drops the newer overflow', async () => {
    const { scripts } = await loadLinkset({
      prims: [
        {
          scripts: [
            {
              name: 'reader',
              source: {
                source: `
                  integer first; integer second;
                  default {
                    linkset_data(integer a, string n, string v) {
                      if (v == "1") first++; else second++;
                    }
                  }
                `,
              },
            },
            {
              name: 'sender',
              source: {
                source: `
                  default {
                    state_entry() {
                      integer i;
                      for (i = 0; i < 64; i++) llLinksetDataWrite("a" + (string)i, "1");
                      llSetScriptState("reader", FALSE);
                      llSetTimerEvent(1.0);
                    }
                    timer() {
                      llSetTimerEvent(0);
                      llSetScriptState("reader", TRUE);
                      integer i;
                      for (i = 0; i < 64; i++) llLinksetDataWrite("b" + (string)i, "2");
                    }
                  }
                `,
              },
            },
          ],
        },
      ],
    })
    scripts.reader!.start()
    scripts.sender!.start()
    scripts.sender!.advanceTime(5_000)
    expect(scripts.reader!.global('first')).toBe(64)
    expect(scripts.reader!.global('second')).toBe(0)
  })
})

describe('script input getters, synchronous inline options, and error precedence', () => {
  it('reads prototype-getter custom function signatures in loadLinkset and addScript', async () => {
    class ProtoScriptInput {
      constructor(
        public readonly source: { source: string; filename: string },
        public readonly name: string,
      ) {}
      get functions(): Record<string, FunctionSignature> {
        return { extAnswer: { params: [], returns: 'integer' } }
      }
    }
    const src = 'integer res; default { touch_start(integer n) { res = extAnswer(); } }'
    const input = new ProtoScriptInput({ source: src, filename: 'proto.lsl' }, 'proto')
    const { prims, scripts } = await loadLinkset({
      experience: { name: 'exp' } as never,
      prims: [{ scripts: [input] }],
    })
    scripts.proto!.mock('extAnswer', () => 42)
    scripts.proto!.start()
    scripts.proto!.fire('touch_start', { num_detected: 1 })
    expect(scripts.proto!.global('res')).toBe(42)

    const added = await addScript(prims[0]!, new ProtoScriptInput({ source: src, filename: 'added.lsl' }, 'added'))
    added.mock('extAnswer', () => 99)
    added.fire('touch_start', { num_detected: 1 })
    expect(added.global('res')).toBe(99)
  })

  it('captures inline loadScript options before awaiting caller mutations', async () => {
    const inline: {
      source: string
      filename?: string
      language?: 'lsl' | 'slua'
      scriptName?: string
      functions?: Record<string, FunctionSignature>
    } = {
      source: 'integer res; default { state_entry() { res = extSync(); } }',
      filename: 'sync.lsl',
      language: 'lsl',
      scriptName: 'initial-name',
      functions: { extSync: { params: [], returns: 'integer' } },
    }
    const promise = loadScript(inline)
    inline.language = 'slua'
    inline.scriptName = 'mutated-name'
    const script = await promise
    script.mock('extSync', () => 7)
    script.start()
    expect(script.scriptName).toBe('initial-name')
    expect(script.global('res')).toBe(7)
  })

  it('reads an own enumerable functions getter once in inline loadScript', async () => {
    let reads = 0
    const script = await loadScript({
      source: 'integer res; default { state_entry() { res = extOnce(); } }',
      filename: 'once.lsl',
      get functions(): Record<string, FunctionSignature> {
        reads++
        return reads === 1 ? { extOnce: { params: [], returns: 'integer' } } : {}
      },
    })
    script.mock('extOnce', () => 11)
    script.start()
    expect(reads).toBe(1)
    expect(script.global('res')).toBe(11)
  })

  it('reports LslParseError before ASCII-empty inventory name error in addScript', async () => {
    const { prims } = await loadLinkset({ prims: [{ name: 'P1' }] })
    await expect(
      addScript(prims[0]!, { source: { source: 'default { bad syntax' }, name: '猫' }),
    ).rejects.toThrow(LslParseError)
    await expect(
      addScript(prims[0]!, { source: { source: 'default { state_entry() {} }' }, name: '猫' }),
    ).rejects.toThrow(/no ASCII characters/)
  })

  it('captures first loadLinkset script options synchronously and reads source once', async () => {
    let sourceReads = 0
    const scriptInput: {
      readonly source: { source: string; filename: string }
      name: string
      language: 'lsl' | 'slua'
      functions: Record<string, FunctionSignature>
    } = {
      get source() {
        sourceReads++
        return { source: 'integer res; default { state_entry() { res = extLinksetSync(); } }', filename: 'ls-sync.lsl' }
      },
      name: 'initial-ls',
      language: 'lsl',
      functions: { extLinksetSync: { params: [], returns: 'integer' } },
    }
    const promise = loadLinkset({ experience: { name: 'exp' } as never, prims: [{ scripts: [scriptInput] }] })
    scriptInput.language = 'slua'
    scriptInput.name = 'mutated-ls'
    const { scripts } = await promise
    expect(sourceReads).toBe(1)
    expect(scripts['mutated-ls']).toBeUndefined()
    scripts['initial-ls']!.mock('extLinksetSync', () => 13)
    scripts['initial-ls']!.start()
    expect(scripts['initial-ls']!.global('res')).toBe(13)
  })

  it('reads nested inventory object autoGrantPermissions getter once', async () => {
    let reads = 0
    const { prims } = await loadLinkset({
      autoGrantPermissions: 'none',
      prims: [
        {
          objects: {
            own: {
              get autoGrantPermissions(): 'sl' | 'none' {
                reads++
                return reads === 1 ? 'sl' : 'none'
              },
              prims: [{ scripts: [{ name: 'child', source: { source: 'default { state_entry() {} }' } }] }],
            },
            inherited: {
              prims: [{ scripts: [{ name: 'child', source: { source: 'default { state_entry() {} }' } }] }],
            },
          },
        },
      ],
    })
    expect(reads).toBe(1)
    expect(prims[0]!.inventory.find((it) => it.name === 'own')!.object!.allScripts()[0]!.autoGrantPermissions).toBe('sl')
    expect(prims[0]!.inventory.find((it) => it.name === 'inherited')!.object!.allScripts()[0]!.autoGrantPermissions).toBe(
      'none',
    )
  })

  it('reads world, region, and owner getters once in loadLinkset', async () => {
    let worldReads = 0
    let regionReads = 0
    let ownerReads = 0
    const firstOwner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const otherOwner = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const { linkset, prims } = await loadLinkset({
      get world() {
        worldReads++
        const w = new World()
        w.addRegion('home', { x: 0, y: 0 })
        return w
      },
      get region() {
        regionReads++
        return regionReads === 1 ? 'home' : 'missing'
      },
      get owner() {
        ownerReads++
        return ownerReads === 1 ? firstOwner : otherOwner
      },
      prims: [
        {
          objects: {
            nested: { prims: [{ name: 'N1' }] },
          },
        },
      ],
    })
    expect(worldReads).toBe(1)
    expect(regionReads).toBe(1)
    expect(ownerReads).toBe(1)
    expect(linkset.world!.linksets).toContain(linkset)
    expect(linkset.clock).toBe(linkset.world!.clock)
    expect(linkset.region).toBe('home')
    expect(linkset.owner).toBe(firstOwner)
    const nested = prims[0]!.inventory.find((it) => it.name === 'nested')!.object!
    expect(nested.prims[0]!.madeBy).toBe(firstOwner)
  })

  it('invokes class-based fixture option getters on the fixture receiver (supporting private fields)', async () => {
    class PrivateFieldFixture {
      #owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      #start = 42
      #reads = 0
      readonly prims = [{ name: 'Root' }]
      get owner(): string {
        this.#reads++
        return this.#owner
      }
      get startParameter(): number {
        this.#reads++
        return this.#start
      }
      get readCount(): number {
        return this.#reads
      }
    }
    const fixture = new PrivateFieldFixture()
    const { linkset } = await loadLinkset(fixture)
    expect(linkset.owner).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    expect(linkset.startParameter).toBe(42)
    expect(fixture.readCount).toBe(2)
  })
})
