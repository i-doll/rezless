import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  HEADER, NO_BLOCK_LIST, PERSON_HAS_TO_LOOK,
  checkText, claudeArgs, decideStart, neutralise, parseResult, plan, planLabels, validateSchema,
} from '../lib.mjs'

const schema = JSON.parse(readFileSync(new URL('../schema.json', import.meta.url), 'utf8'))
const config = { authors: ['trish-sl', 'leptoon'], maintainer: 'i-doll' }
const created = '2026-12-23T03:59:52Z'
const user = (login: string) => ({ login, type: 'User' })
const issue = (labels: string[] = ['bug', 'needs-triage'], author = 'trish-sl') => ({
  number: 7, user: user(author), created_at: created, labels: labels.map((name) => ({ name })),
})
const labeledEvent = (at: string, actor = 'i-doll') => ({ event: 'labeled', label: { name: 'needs-triage' }, actor: { login: actor }, created_at: at })

const answer = (over: Record<string, unknown> = {}) => ({
  outcome: 'ready-for-agent', category: 'bug', documentation: false, in_world: false,
  comment: '## Agent Brief\n\nFix it.', checked: ['packages/vm: read the avatar code'], ...over,
})

describe('who may start a run', () => {
  it('starts on an issue opened by a listed author, in any letter case', () => {
    const d = decideStart({ eventName: 'issues', payload: { action: 'opened', issue: issue([], 'Trish-SL'), sender: user('Trish-SL') }, ...config })
    expect(d).toMatchObject({ run: true, issue: 7, post: true, mode: 'opened' })
  })

  it('ignores an issue opened by anyone else', () => {
    const d = decideStart({ eventName: 'issues', payload: { action: 'opened', issue: issue([], 'stranger'), sender: user('stranger') }, ...config })
    expect(d.run).toBe(false)
  })

  it('ignores a listed author\'s issue that already has a state label', () => {
    const d = decideStart({ eventName: 'issues', payload: { action: 'opened', issue: issue(['ready-for-human']), sender: user('trish-sl') }, ...config })
    expect(d.run).toBe(false)
  })

  it('leaves the maintainer\'s own issues to the label, so they are triaged once', () => {
    const d = decideStart({ eventName: 'issues', payload: { action: 'opened', issue: issue([], 'i-doll'), sender: user('i-doll') }, ...config })
    expect(d.run).toBe(false)
  })

  it('ignores bots', () => {
    const d = decideStart({ eventName: 'issues', payload: { action: 'opened', issue: issue([], 'leptoon'), sender: { login: 'leptoon', type: 'Bot' } }, ...config })
    expect(d.run).toBe(false)
  })

  it('ignores needs-triage added by anyone but the maintainer, as the templates do for every reporter', () => {
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: issue([], 'stranger'), sender: user('stranger') }
    const d = decideStart({ eventName: 'issues', payload, issueEvents: [labeledEvent('2026-12-23T03:59:54Z', 'stranger')], ...config })
    expect(d.run).toBe(false)
  })

  it('ignores other labels the maintainer adds', () => {
    const payload = { action: 'labeled', label: { name: 'bug' }, issue: issue(), sender: user('i-doll') }
    expect(decideStart({ eventName: 'issues', payload, ...config }).run).toBe(false)
  })

  it('starts when the maintainer opens an issue with the label', () => {
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: issue(['bug', 'needs-triage'], 'i-doll'), sender: user('i-doll') }
    const d = decideStart({ eventName: 'issues', payload, issueEvents: [labeledEvent('2026-12-23T03:59:54Z')], ...config })
    expect(d).toMatchObject({ run: true, mode: 'opened', post: true })
  })

  it('skips the maintainer\'s issue opened with a state label', () => {
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: issue(['needs-triage', 'ready-for-agent'], 'i-doll'), sender: user('i-doll') }
    const d = decideStart({ eventName: 'issues', payload, issueEvents: [labeledEvent('2026-12-23T03:59:54Z')], ...config })
    expect(d.run).toBe(false)
  })

  it('re-triages when the maintainer adds the label later, whatever state labels the issue has', () => {
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: issue(['bug', 'needs-info', 'needs-triage']), sender: user('i-doll') }
    const events = [labeledEvent('2026-12-23T03:59:54Z', 'trish-sl'), labeledEvent('2026-12-24T10:00:00Z')]
    expect(decideStart({ eventName: 'issues', payload, issueEvents: events, ...config })).toMatchObject({ run: true, mode: 'retriage' })
  })

  it('takes a hand-started run\'s issue and post choice, and defaults to a dry run', () => {
    expect(decideStart({ eventName: 'workflow_dispatch', payload: { inputs: { issue: '12', post: true } }, ...config }))
      .toMatchObject({ run: true, issue: 12, post: true, mode: 'retriage' })
    expect(decideStart({ eventName: 'workflow_dispatch', payload: { inputs: { issue: '12' } }, ...config }).post).toBe(false)
    expect(decideStart({ eventName: 'workflow_dispatch', payload: { inputs: { issue: '12; rm -rf /' } }, ...config }).run).toBe(false)
    expect(decideStart({ eventName: 'workflow_dispatch', payload: { inputs: { issue: '0' } }, ...config }).run).toBe(false)
  })

  it('ignores other events', () => {
    expect(decideStart({ eventName: 'issue_comment', payload: {}, ...config }).run).toBe(false)
    expect(decideStart({ eventName: 'issues', payload: { action: 'edited', issue: issue(), sender: user('trish-sl') }, ...config }).run).toBe(false)
  })
})

describe('schema validation', () => {
  it('accepts a complete answer', () => {
    expect(parseResult(schema, JSON.stringify(answer()))).toEqual({ result: answer() })
  })

  it('rejects text that is not JSON', () => {
    expect(parseResult(schema, 'Here is my triage: ...').errors).toEqual(['the answer is not JSON'])
  })

  it('rejects missing fields, unknown outcomes, extra properties and wrong types', () => {
    const { outcome: _, ...noOutcome } = answer()
    expect(parseResult(schema, JSON.stringify(noOutcome)).errors).toEqual(['$: missing outcome'])
    expect(parseResult(schema, JSON.stringify(answer({ outcome: 'close' }))).errors?.[0]).toMatch(/\$\.outcome: not one of/)
    expect(parseResult(schema, JSON.stringify(answer({ labels: ['wontfix'] }))).errors).toEqual(['$: unexpected property labels'])
    expect(parseResult(schema, JSON.stringify(answer({ in_world: 'yes' }))).errors).toEqual(['$.in_world: expected a boolean'])
    expect(parseResult(schema, JSON.stringify([answer()])).errors).toEqual(['$: expected an object'])
  })

  it('does not echo an unexpected property name that could carry text', () => {
    const errors = parseResult(schema, JSON.stringify({ ...answer(), 'say this in public': 1 })).errors
    expect(errors).toEqual(['$: unexpected property (not shown)'])
  })

  it('caps the comment and lists', () => {
    expect(parseResult(schema, JSON.stringify(answer({ comment: 'x'.repeat(20001) }))).errors).toEqual(['$.comment: longer than 20000'])
    expect(parseResult(schema, JSON.stringify(answer({ comment: '   ' }))).errors).toEqual(['$.comment: shorter than 1'])
    expect(parseResult(schema, JSON.stringify(answer({ checked: Array(41).fill('a') }))).errors).toEqual(['$.checked: more than 40 items'])
  })

  it('needs the original issue for a duplicate', () => {
    expect(parseResult(schema, JSON.stringify(answer({ outcome: 'duplicate' }))).errors?.[0]).toMatch(/duplicate_of/)
    expect(parseResult(schema, JSON.stringify(answer({ outcome: 'duplicate', duplicate_of: [3] }))).result).toBeDefined()
    expect(parseResult(schema, JSON.stringify(answer({ outcome: 'duplicate', duplicate_of: [1.5] }))).errors).toEqual(['$.duplicate_of[0]: expected an integer'])
  })

  it('refuses schema keywords it does not implement', () => {
    expect(() => validateSchema({ type: 'number' }, 1)).toThrow(/not supported/)
  })
})

describe('label rules', () => {
  const labels = (...names: string[]) => names.map((name) => ({ name }))

  it('sets category, ready-for-agent and in-world, and clears needs-triage', () => {
    expect(planLabels({ result: answer({ category: 'enhancement', in_world: true }), current: labels('bug', 'needs-triage'), mode: 'opened' }))
      .toEqual({ add: ['enhancement', 'ready-for-agent', 'in-world'], remove: ['bug', 'needs-triage'] })
  })

  it('adds documentation when asked and never removes it', () => {
    expect(planLabels({ result: answer({ documentation: true }), current: labels('bug', 'needs-triage'), mode: 'opened' }))
      .toEqual({ add: ['ready-for-agent', 'documentation'], remove: ['needs-triage'] })
    expect(planLabels({ result: answer(), current: labels('bug', 'documentation'), mode: 'opened' }).remove).toEqual([])
  })

  it('sends a possible duplicate and a decision to a person, without in-world', () => {
    expect(planLabels({ result: answer({ outcome: 'duplicate', duplicate_of: [3], in_world: true }), current: labels('bug', 'needs-triage'), mode: 'opened' }))
      .toEqual({ add: ['ready-for-human'], remove: ['needs-triage'] })
    expect(planLabels({ result: answer({ outcome: 'needs-info' }), current: labels('needs-triage'), mode: 'opened' }))
      .toEqual({ add: ['bug', 'needs-info'], remove: ['needs-triage'] })
  })

  it('never labels an issue duplicate', () => {
    const { add } = planLabels({ result: answer({ outcome: 'duplicate', duplicate_of: [3] }), current: [], mode: 'opened' })
    expect(add).not.toContain('duplicate')
  })

  it('keeps a state label the maintainer set while an opened run was working', () => {
    expect(planLabels({ result: answer({ outcome: 'needs-info', category: 'enhancement' }), current: labels('bug', 'ready-for-human', 'needs-triage'), mode: 'opened' }))
      .toEqual({ add: [], remove: ['needs-triage'] })
  })

  it('replaces the state label on a re-triage', () => {
    expect(planLabels({ result: answer(), current: labels('bug', 'needs-info', 'needs-triage'), mode: 'retriage' }))
      .toEqual({ add: ['ready-for-agent'], remove: ['needs-info', 'needs-triage'] })
  })

  it('only adds ready-for-human when the text is blocked, and keeps needs-triage', () => {
    expect(planLabels({ result: answer(), current: labels('bug', 'needs-triage'), mode: 'opened', blocked: true }))
      .toEqual({ add: ['ready-for-human'], remove: [] })
  })
})

describe('neutralising text', () => {
  it('turns @names into code so nobody is notified', () => {
    expect(neutralise('Thanks @trish-sl, see @i-doll/maintainers.')).toBe('Thanks `@trish-sl`, see `@i-doll/maintainers`.')
    expect(neutralise('@leptoon first\n(@someone)')).toBe('`@leptoon` first\n(`@someone`)')
  })

  it('leaves e-mail addresses, code spans and fenced code alone', () => {
    expect(neutralise('mail a@b.com or run `@detach=n`')).toBe('mail a@b.com or run `@detach=n`')
    const fenced = 'before @x\n```lsl\nllOwnerSay("@sit:<key>=force");\n```\nafter @y'
    expect(neutralise(fenced)).toBe('before `@x`\n```lsl\nllOwnerSay("@sit:<key>=force");\n```\nafter `@y`')
  })

  it('escapes HTML and turns off images', () => {
    expect(neutralise('<img src=x> and ![t](https://example.com/p.png)')).toBe('&lt;img src=x> and !\\[t](https://example.com/p.png)')
    expect(neutralise('<details><summary>@x</summary>')).toBe('&lt;details>&lt;summary>`@x`&lt;/summary>')
  })

  it('keeps references to this repository and blocks references to others', () => {
    expect(neutralise('Like #1022 and https://github.com/i-doll/rezless/issues/1022.')).toBe('Like #1022 and https://github.com/i-doll/rezless/issues/1022.')
    expect(neutralise('See other/repo#5 and https://github.com/other/repo/issues/5')).toBe('See `other/repo#5` and `https://github.com/other/repo/issues/5`')
    expect(neutralise('i-doll/rezless#5')).toBe('i-doll/rezless#5')
  })
})

describe('blocked text', () => {
  it('blocks a match, as a regular expression or as plain text', () => {
    expect(checkText('this mentions Forbidden Word here', 'forbidden\\s+word')).toBe('blocked')
    expect(checkText('a [bracket( in text', 'other\n[bracket(')).toBe('blocked')
  })

  it('passes text with no match', () => {
    expect(checkText('an ordinary triage comment', 'forbidden\nalso-forbidden')).toBe('ok')
  })

  it('refuses to judge without the list', () => {
    expect(checkText('anything', undefined)).toBe('no-list')
    expect(checkText('anything', '')).toBe('no-list')
    expect(checkText('anything', '\n  \n')).toBe('no-list')
  })

  it('blocks text that looks like a credential', () => {
    expect(checkText(`token ghs_${'a'.repeat(36)}`, 'zzz')).toBe('blocked')
    expect(checkText('eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmZvbyJ9.sig', 'zzz')).toBe('blocked')
  })
})

describe('the post plan', () => {
  const current = [{ name: 'bug' }, { name: 'needs-triage' }]
  const run = (raw: string, blockList: string | undefined = 'zzz-never') => plan({ schema, raw, current, mode: 'opened', blockList })

  it('posts one comment with the AI notice first and the sources folded away', () => {
    const p = run(JSON.stringify(answer({ comment: 'Hi @trish-sl' })))
    expect(p.action).toBe('post')
    expect(p.comment.split('\n')[0]).toBe(HEADER)
    expect(p.comment).toContain('Hi `@trish-sl`')
    expect(p.comment).toContain('<details><summary>What this is based on</summary>')
    expect(p).toMatchObject({ add: ['ready-for-agent'], remove: ['needs-triage'] })
  })

  it('posts nothing and fails on a malformed answer', () => {
    const p = run('{"outcome": "ready-for-agent"')
    expect(p).toMatchObject({ action: 'nothing', add: [], remove: [], failed: true })
  })

  it('posts nothing, sets ready-for-human and logs only that a person has to look, on a match', () => {
    const p = run(JSON.stringify(answer({ comment: 'something secret-ish' })), 'secret-ish')
    expect(p).toMatchObject({ action: 'labels-only', add: ['ready-for-human'], remove: [], log: PERSON_HAS_TO_LOOK })
    expect(p.comment).toBeUndefined()
  })

  it('checks the sources list too', () => {
    expect(run(JSON.stringify(answer({ checked: ['secret-ish file'] })), 'secret-ish').action).toBe('labels-only')
  })

  it('posts nothing when the list is missing', () => {
    for (const blockList of [undefined, '', '\n']) {
      expect(plan({ schema, raw: JSON.stringify(answer()), current, mode: 'opened', blockList })).toMatchObject({ action: 'nothing', log: NO_BLOCK_LIST, failed: true })
    }
  })
})

describe('Claude arguments', () => {
  const base = { workspace: '/w/rezless', repro: '/t/triage-tools/repro', model: 'claude-opus-5-5', budgetUsd: '3', schema }

  it('is a strict allow list with nothing loaded from the checkout', () => {
    const args = claudeArgs(base)
    expect(args).toContain('--permission-mode dontAsk --permission-prompts none')
    expect(args).toContain('--restricted')
    expect(args).toContain('--tools Read,Grep,Glob,Write,Edit,Bash')
    expect(args).toContain("--allowedTools 'Read,Grep,Glob,Write(//w/rezless/packages/vitest/test/triage-repro/*.test.ts),Edit(//w/rezless/packages/vitest/test/triage-repro/*.test.ts),Bash(/t/triage-tools/repro),StructuredOutput'")
    expect(args).toContain('--setting-sources user --strict-mcp-config --disable-slash-commands')
    expect(args).toContain('--max-budget-usd 3')
    expect(args).toContain('--model claude-opus-5-5')
  })

  it('quotes the schema for the action\'s argument parser', () => {
    const args = claudeArgs({ ...base, schema: { description: "it's" } })
    expect(args.endsWith(`--json-schema '{"description":"it'\\''s"}'`)).toBe(true)
  })

  it('refuses values that would change the command', () => {
    expect(() => claudeArgs({ ...base, model: 'x --dangerously-skip-permissions' })).toThrow()
    expect(() => claudeArgs({ ...base, repro: '/t/repro *' })).toThrow()
    expect(() => claudeArgs({ ...base, budgetUsd: 'lots' })).toThrow()
    expect(() => claudeArgs({ ...base, budgetUsd: '500' })).toThrow()
  })
})
