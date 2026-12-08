import { expect } from 'vitest'
import { NULL_KEY, type Script } from '@rezless/vm'

interface MatcherResult {
  pass: boolean
  message: () => string
  actual?: unknown
  expected?: unknown
}

function isScript(value: unknown): value is Script {
  return (
    typeof value === 'object' &&
    value !== null &&
    'chat' in value &&
    'currentState' in value &&
    'callsOf' in value
  )
}

function scriptMatcher<A extends unknown[]>(
  fn: (script: Script, ...args: A) => MatcherResult,
): (received: unknown, ...args: A) => MatcherResult {
  return (received, ...args) =>
    isScript(received)
      ? fn(received, ...args)
      : { pass: false, message: () => `expected a Script, received ${typeof received}` }
}

expect.extend({
  toHaveSaid: scriptMatcher((script, channel: number, text: string) => {
    const matched = script.chat.some((c) => c.channel === channel && c.text === text)
    return {
      pass: matched,
      message: () =>
        matched
          ? `expected script not to have said ${JSON.stringify(text)} on channel ${channel}`
          : `expected script to have said ${JSON.stringify(text)} on channel ${channel}\n  actual chat: ${JSON.stringify(script.chat, null, 2)}`,
      actual: script.chat,
      expected: { channel, text },
    }
  }),

  toBeInState: scriptMatcher((script, name: string) => {
    const pass = script.currentState === name
    return {
      pass,
      message: () =>
        pass
          ? `expected script not to be in state '${name}'`
          : `expected script to be in state '${name}', actual: '${script.currentState}'`,
      actual: script.currentState,
      expected: name,
    }
  }),

  toHaveCalledFunction: scriptMatcher((script, name: string, ...args: unknown[]) => {
    const calls = script.callsOf(name)
    if (calls.length === 0) {
      return {
        pass: false,
        message: () => `expected script to have called ${name}, but it was never called`,
      }
    }
    if (args.length === 0) {
      return {
        pass: true,
        message: () => `expected script not to have called ${name}`,
      }
    }
    const matched = calls.some(
      (c) =>
        c.args.length === args.length &&
        c.args.every((a, i) => Object.is(a, args[i]) || JSON.stringify(a) === JSON.stringify(args[i])),
    )
    return {
      pass: matched,
      message: () =>
        matched
          ? `expected script not to have called ${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`
          : `expected script to have called ${name}(${args.map((a) => JSON.stringify(a)).join(', ')})\n  actual calls: ${JSON.stringify(calls, null, 2)}`,
      actual: calls,
      expected: { name, args },
    }
  }),

  toHaveSentHTTP: scriptMatcher((script, expected: { url?: string; method?: string; body?: string }) => {
    const reqs = script.httpRequests
    const matched = reqs.some(
      (r) =>
        (expected.url === undefined || r.url === expected.url) &&
        (expected.method === undefined || r.method === expected.method) &&
        (expected.body === undefined || r.body === expected.body),
    )
    return {
      pass: matched,
      message: () =>
        matched
          ? `expected script not to have sent HTTP ${JSON.stringify(expected)}`
          : `expected script to have sent HTTP ${JSON.stringify(expected)}\n  actual requests: ${JSON.stringify(reqs, null, 2)}`,
      actual: reqs,
      expected,
    }
  }),

  toHaveListened: scriptMatcher(
    (script, channel: number, filter?: { name?: string; key?: string; message?: string }) => {
      const matched = script.listens.some(
        (l) =>
          l.active &&
          l.channel === channel &&
          (filter?.name === undefined || l.name === filter.name) &&
          (filter?.key === undefined ||
            l.key === filter.key ||
            (filter.key === '' && (l.key === '' || l.key === NULL_KEY))) &&
          (filter?.message === undefined || l.message === filter.message),
      )
      return {
        pass: matched,
        message: () =>
          matched
            ? `expected script not to have listened on channel ${channel}`
            : `expected script to have listened on channel ${channel}${filter ? ` with filter ${JSON.stringify(filter)}` : ''}\n  actual listens: ${JSON.stringify(script.listens, null, 2)}`,
        actual: script.listens,
        expected: { channel, filter },
      }
    },
  ),
})

interface CustomMatchers<R = unknown> {
  toHaveSaid(channel: number, text: string): R
  toBeInState(name: string): R
  toHaveCalledFunction(name: string, ...args: unknown[]): R
  toHaveSentHTTP(expected: { url?: string; method?: string; body?: string }): R
  toHaveListened(channel: number, filter?: { name?: string; key?: string; message?: string }): R
}

declare module 'vitest' {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>
    extends CustomMatchers<R> {}
}
