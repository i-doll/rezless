import { describe, it, expect } from 'vitest'
import { loadScript } from '../src/index.js'

// LSL integers are 32-bit two's complement, so a float between -1 and 0 converts to a
// plain 0. Each case turns the integer back into a float, where a negative zero would
// print as "-0.000000" (https://wiki.secondlife.com/wiki/Typecast,
// https://wiki.secondlife.com/wiki/LlList2Integer).

describe('float-to-integer conversion gives 0, never a negative zero', () => {
  it('in LSL', async () => {
    const s = await loadScript({
      source: `
        float neg = -0.5;
        float negZero = -0.0;
        default {
          state_entry() {
            llSay(1, (string)((float)((integer)neg)));
            llSay(1, (string)((float)((integer)negZero)));
            llSay(1, (string)((float)llList2Integer([-0.5], 0)));
            llSay(1, (string)((float)llList2Integer([-0.0], 0)));
            llSay(1, (string)((float)((integer)"-0")));
            llSay(1, (string)((float)llList2Integer(["-0"], 0)));
          }
        }
      `,
    })
    s.start()
    expect(s.chat.filter((c) => c.channel === 1).map((c) => c.text)).toEqual(Array(6).fill('0.000000'))
  })

  it('in SLua', async () => {
    const s = await loadScript({
      language: 'slua',
      filename: 'test.luau',
      source: `
        local neg = -0.5
        local negZero = -0.0
        ll.Say(1, tostring(ll.List2Float({ll.List2Integer({neg}, 1)}, 1)))
        ll.Say(1, tostring(ll.List2Float({ll.List2Integer({negZero}, 1)}, 1)))
        ll.Say(1, tostring(1 / ll.List2Integer({neg}, 1)))
        ll.Say(1, tostring(1 / ll.List2Integer({negZero}, 1)))
        ll.Say(1, tostring(1 / llcompat.List2Integer({neg}, 0)))
        ll.Say(1, tostring(1 / llcompat.List2Integer({negZero}, 0)))
      `,
    })
    s.start()
    expect(s.chat.filter((c) => c.channel === 1).map((c) => c.text)).toEqual(['0', '0', 'inf', 'inf', 'inf', 'inf'])
  })
})
