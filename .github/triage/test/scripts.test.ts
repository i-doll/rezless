import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { execFile, spawn } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { correctionRequest } from '../lib.mjs'
import type { AddressInfo } from 'node:net'

const script = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url))

type Call = { method: string; url: string; body: unknown }
let server: Server
let api = ''
let calls: Call[] = []
let issueLabels: string[] = []
let issueEvents: unknown[] = []
let authorIssues: unknown[] = []
let commentPages: unknown[] = []
let graphqlCalls: { before: unknown }[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let data = ''
    req.on('data', (c) => { data += c })
    req.on('end', () => {
      const url = req.url ?? ''
      calls.push({ method: req.method ?? '', url, body: data ? JSON.parse(data) : undefined })
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET' && url.startsWith('/oidc')) {
        res.end(JSON.stringify({ value: 'fake-jwt' }))
      } else if (req.method === 'POST' && url === '/graphql') {
        const { variables } = JSON.parse(data)
        graphqlCalls.push({ before: variables.before })
        const page = commentPages[graphqlCalls.length - 1]
        if (page === 'http-error') res.statusCode = 502
        res.end(JSON.stringify(page === 'graphql-error' ? { errors: [{ message: 'no' }] } : { data: { repository: { issue: { comments: page } } } }))
      } else if (req.method === 'GET' && url.startsWith('/repos/o/r/issues?state=all')) {
        res.end(JSON.stringify(url.includes('page=1') ? [{ number: 3, title: 'older', state: 'closed', user: { login: 'x' }, labels: [], body: 'BODY-OF-SOMEONE-ELSE' }] : []))
      } else if (req.method === 'GET' && url.startsWith('/repos/o/r/labels')) {
        res.end(JSON.stringify(['bug', 'enhancement', 'documentation', 'needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'in-world'].map((name) => ({ name }))))
      } else if (req.method === 'GET' && url.startsWith('/repos/o/r/issues?creator=')) {
        res.end(JSON.stringify(authorIssues))
      } else if (req.method === 'GET' && url.startsWith('/repos/o/r/issues/7/events')) {
        res.end(JSON.stringify(issueEvents))
      } else if (req.method === 'GET' && url === '/repos/o/r/issues/7') {
        res.end(JSON.stringify({ number: 7, labels: issueLabels.map((name) => ({ name })) }))
      } else if (req.method === 'GET' && url === '/repos/o/r/issues/8') {
        res.end(JSON.stringify({ number: 8, pull_request: {}, labels: [] }))
      } else if (req.method === 'DELETE') {
        res.statusCode = 200
        res.end('[]')
      } else {
        res.statusCode = 201
        res.end('{}')
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))

function run(name: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'triage-test-'))
  const files = { GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') }
  for (const f of Object.values(files)) writeFileSync(f, '')
  calls = []
  return new Promise<{ code: number; stdout: string; stderr: string; output: string; summary: string; calls: Call[] }>((resolve) => {
    execFile(process.execPath, [script(name)], {
      env: { PATH: process.env.PATH ?? '', GITHUB_API_URL: api, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', ...files, ...env },
    }, (err, stdout, stderr) => resolve({
      code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
      stdout, stderr,
      output: readFileSync(files.GITHUB_OUTPUT, 'utf8'),
      summary: readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8'),
      calls,
    }))
  })
}

const answer = JSON.stringify({
  outcome: 'ready-for-human', category: 'bug', documentation: false, in_world: true,
  comment: 'Two options. cc @someone', checked: ['docs/world.md'],
})
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET')

describe('post.mjs', () => {
  const env = (over: Record<string, string> = {}) => ({
    TRIAGE_ISSUE: '7', TRIAGE_POST: 'true', TRIAGE_MODE: 'opened', TRIAGE_VERDICT: 'post', TRIAGE_RESULT: answer, TRIAGE_BLOCKED_TEXT: 'zzz-never', ...over,
  })

  it('posts one comment, then sets and clears labels', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env())
    expect(r.code).toBe(0)
    expect(writes(r.calls).map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /repos/o/r/issues/7/comments',
      'POST /repos/o/r/issues/7/labels',
      'DELETE /repos/o/r/issues/7/labels/needs-triage',
    ])
    const body = (writes(r.calls)[0].body as { body: string }).body
    expect(body.startsWith('> *This was generated by AI during triage.*')).toBe(true)
    expect(body).toContain('cc @\u2060someone')
    expect(writes(r.calls)[1].body).toEqual({ labels: ['ready-for-human'] })
  })

  it('writes nothing in a dry run and shows the result in the job summary', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_POST: 'false' }))
    expect(r.code).toBe(0)
    expect(writes(r.calls)).toEqual([])
    expect(r.summary).toContain('dry run, nothing posted')
    expect(r.summary).toContain('Two options.')
    expect(r.summary).toContain('+ready-for-human -needs-triage')
  })

  it('posts nothing and fails on a malformed answer', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_RESULT: 'not json' }))
    expect(r.code).toBe(1)
    expect(writes(r.calls)).toEqual([])
  })

  it('posts nothing on blocked text, sets ready-for-human, and never prints the text', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_BLOCKED_TEXT: 'two\\s+options' }))
    expect(r.code).toBe(0)
    expect(writes(r.calls).map((c) => `${c.method} ${c.url}`)).toEqual(['POST /repos/o/r/issues/7/labels'])
    expect(writes(r.calls)[0].body).toEqual({ labels: ['ready-for-human'] })
    for (const text of [r.stdout, r.stderr, r.summary]) expect(text).not.toMatch(/two options|someone/i)
    expect(r.stdout).toContain('a person has to look')
  })

  it('posts nothing in a blocked dry run either', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_POST: 'false', TRIAGE_BLOCKED_TEXT: 'two\\s+options' }))
    expect(writes(r.calls)).toEqual([])
    expect(r.summary).not.toMatch(/two options/i)
  })

  it('sets only ready-for-human when the investigation withheld the answer', async () => {
    issueLabels = ['bug', 'needs-info', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_MODE: 'retriage', TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '' }))
    expect(r.code).toBe(0)
    expect(writes(r.calls).map((c) => `${c.method} ${c.url}`)).toEqual(['POST /repos/o/r/issues/7/labels', 'DELETE /repos/o/r/issues/7/labels/needs-info'])
    expect(writes(r.calls)[0].body).toEqual({ labels: ['ready-for-human'] })
  })

  it('says why the answer was withheld, naming only reasons it knows', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '', TRIAGE_REASON: 'unclosed-fence,from outside' }))
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Nothing was posted: a person has to look at this issue. Why: a code block that is not closed.')
    expect(r.summary).toContain('Why: a code block that is not closed.')
    expect(r.stdout + r.summary).not.toContain('from outside')
  })

  it('names only entry numbers and token words it can trust from the investigation', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '', TRIAGE_REASON: 'text-check,7,3,7,0,abc,1001,token,<b>,entry 9,-2,%0A' }))
    expect(r.code).toBe(0)
    const why = 'Nothing was posted: a person has to look at this issue. Why: the text check, something that looks like a token and entries 3 and 7 of the list.'
    expect(r.stdout.split('\n')[0]).toBe(why)
    expect(r.summary).toContain(why)
    expect(r.stdout + r.summary).not.toMatch(/abc|<b>|1001|entry 9|-2|%0A/)
    const forged = await run('post.mjs', env({ TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '', TRIAGE_REASON: 'link,5,token' }))
    expect(forged.stdout.split('\n')[0]).toBe('Nothing was posted: a person has to look at this issue. Why: a link that is not allowed.')
  })

  it('names the entry when its own check stops the answer', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_BLOCKED_TEXT: 'zzz-never\n\ntwo\\s+options' }))
    expect(r.code).toBe(0)
    expect(r.stdout.split('\n')[0]).toBe('Nothing was posted: a person has to look at this issue. Why: the text check, entry 2 of the list (`two\\s+options`).')
    expect(r.stdout + r.stderr + r.summary).not.toMatch(/two options|someone|zzz/i)
  })

  it('shows entries from its own copy of the list, safe in the log and the summary', async () => {
    issueLabels = ['bug', 'needs-triage']
    const list = 'one`tick-quill\n::error::forged-quill\nx%0A::warning::y-quill\nplain-quill\r::notice::z\nq ##[add-mask]quill'
    const r = await run('post.mjs', env({ TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '', TRIAGE_REASON: 'text-check,1,2,3,4,5,9', TRIAGE_BLOCKED_TEXT: list }))
    expect(r.code).toBe(0)
    const why = 'Nothing was posted: a person has to look at this issue. Why: the text check, entries 1 (``one`tick-quill``), 2 (`::error::forged-quill`), 3 (`x%0A::warning::y-quill`), 4 (`plain-quill\ufffd::notice::z`), 5 (`q \uff03#[add-mask]quill`) and 9 of the list.'
    expect(r.stdout.split('\n')[0]).toBe(why)
    expect(r.summary).toContain(why)
    for (const line of (r.stdout + r.summary).split(/\r?\n|\r/)) expect(line).not.toMatch(/^\s*::|##\[/)
  })

  it('fails on a withheld answer without the list, too', async () => {
    issueLabels = ['bug', 'needs-triage']
    for (const blockList of ['', ' \n\t\n']) {
      const r = await run('post.mjs', env({ TRIAGE_VERDICT: 'blocked', TRIAGE_RESULT: '', TRIAGE_REASON: 'text-check,1', TRIAGE_BLOCKED_TEXT: blockList }))
      expect(r.code).toBe(1)
      expect(writes(r.calls)).toEqual([])
      expect(r.stdout).toContain('Nothing was posted: the TRIAGE_BLOCKED_TEXT repository variable is not set or has no entries.')
    }
  })

  it('refuses to run without the investigation\'s verdict', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_VERDICT: '' }))
    expect(r.code).not.toBe(0)
    expect(writes(r.calls)).toEqual([])
  })

  it('posts nothing and fails without the blocked-text secret', async () => {
    issueLabels = ['bug', 'needs-triage']
    const r = await run('post.mjs', env({ TRIAGE_BLOCKED_TEXT: '' }))
    expect(r.code).toBe(1)
    expect(writes(r.calls)).toEqual([])
    expect(r.summary).not.toMatch(/two options/i)
  })
})

describe('gate.mjs', () => {
  const event = (payload: unknown) => {
    const f = join(mkdtempSync(join(tmpdir(), 'triage-event-')), 'event.json')
    writeFileSync(f, JSON.stringify(payload))
    return f
  }
  const env = (eventName: string, payload: unknown) => ({
    GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: event(payload), TRIAGE_AUTHORS: 'trish-sl, leptoon', TRIAGE_MAINTAINER: 'i-doll', TRIAGE_DAILY_LIMIT: '2',
    TRIAGE_MODEL: 'claude-opus-5-6',
  })
  const issue = { number: 7, created_at: '2026-12-23T03:59:52Z', user: { login: 'trish-sl' }, labels: [{ name: 'needs-triage' }] }

  it('starts for a listed author', async () => {
    authorIssues = [{ number: 7, created_at: new Date().toISOString() }]
    const r = await run('gate.mjs', env('issues', { action: 'opened', issue, sender: { login: 'trish-sl', type: 'User' } }))
    expect(r.code).toBe(0)
    expect(r.output).toBe('run=true\nissue=7\npost=true\nmode=opened\n')
  })

  it('stops a listed author past the daily limit', async () => {
    authorIssues = [5, 6, 7].map((number) => ({ number, created_at: new Date().toISOString() }))
    const r = await run('gate.mjs', env('issues', { action: 'opened', issue, sender: { login: 'trish-sl', type: 'User' } }))
    expect(r.output).toBe('run=false\n')
    expect(r.summary).toContain('No triage: the author opened more than 2 issues in a day')
  })

  it('reads the issue events to tell a late label from one added at creation', async () => {
    issueEvents = [{ event: 'labeled', label: { name: 'needs-triage' }, actor: { login: 'i-doll' }, created_at: '2026-12-25T00:00:00Z' }]
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: { ...issue, labels: [{ name: 'needs-info' }] }, sender: { login: 'i-doll', type: 'User' } }
    const r = await run('gate.mjs', env('issues', payload))
    expect(r.output).toBe('run=true\nissue=7\npost=true\nmode=retriage\n')
  })

  it('refuses a hand-started run on a pull request', async () => {
    const r = await run('gate.mjs', env('workflow_dispatch', { inputs: { issue: '8', post: false } }))
    expect(r.output).toBe('run=false\n')
  })

  it("starts nobody's new issue when no authors are set, and still takes the maintainer's label", async () => {
    for (const authors of ['', ' , ']) {
      const opened = await run('gate.mjs', { ...env('issues', { action: 'opened', issue, sender: { login: 'trish-sl', type: 'User' } }), TRIAGE_AUTHORS: authors })
      expect(opened.output, JSON.stringify(authors)).toBe('run=false\n')
      expect(opened.calls).toEqual([])
    }
    issueEvents = [{ event: 'labeled', label: { name: 'needs-triage' }, actor: { login: 'i-doll' }, created_at: '2026-12-25T00:00:00Z' }]
    const payload = { action: 'labeled', label: { name: 'needs-triage' }, issue: { ...issue, labels: [{ name: 'needs-info' }] }, sender: { login: 'i-doll', type: 'User' } }
    const labeled = await run('gate.mjs', { ...env('issues', payload), TRIAGE_AUTHORS: '' })
    expect(labeled.output).toBe('run=true\nissue=7\npost=true\nmode=retriage\n')
  })

  it('stops before any work when the maintainer or the model is missing or not plain', async () => {
    const cases: [Record<string, string | undefined>, string][] = [
      [{ TRIAGE_MAINTAINER: undefined }, 'TRIAGE_MAINTAINER'],
      [{ TRIAGE_MAINTAINER: '' }, 'TRIAGE_MAINTAINER'],
      [{ TRIAGE_MAINTAINER: 'i-doll x' }, 'TRIAGE_MAINTAINER'],
      [{ TRIAGE_MODEL: undefined }, 'TRIAGE_MODEL'],
      [{ TRIAGE_MODEL: '' }, 'TRIAGE_MODEL'],
      [{ TRIAGE_MODEL: 'claude-opus-5-6 --tools Bash' }, 'TRIAGE_MODEL'],
      [{ TRIAGE_MODEL: 'claude-opus-5-6;x' }, 'TRIAGE_MODEL'],
      [{ TRIAGE_MODEL: '--verbose' }, 'TRIAGE_MODEL'],
      [{ TRIAGE_DAILY_LIMIT: undefined }, 'TRIAGE_DAILY_LIMIT'],
      [{ TRIAGE_DAILY_LIMIT: '' }, 'TRIAGE_DAILY_LIMIT'],
      [{ TRIAGE_DAILY_LIMIT: '-1' }, 'TRIAGE_DAILY_LIMIT'],
      [{ TRIAGE_DAILY_LIMIT: '2.5' }, 'TRIAGE_DAILY_LIMIT'],
      [{ TRIAGE_DAILY_LIMIT: 'twenty' }, 'TRIAGE_DAILY_LIMIT'],
    ]
    for (const [over, name] of cases) {
      const e: Record<string, string> = { ...env('issues', { action: 'opened', issue, sender: { login: 'trish-sl', type: 'User' } }) }
      for (const [k, v] of Object.entries(over)) if (v === undefined) delete e[k]; else e[k] = v
      const r = await run('gate.mjs', e)
      expect(r.code, JSON.stringify(over)).not.toBe(0)
      expect(r.stdout + r.stderr).toContain(`${name} repository variable`)
      expect(r.summary).toContain(`${name} repository variable`)
      expect(r.output).toBe('')
      expect(r.calls).toEqual([])
    }
  })

  it('stops a stranger', async () => {
    const r = await run('gate.mjs', env('issues', { action: 'opened', issue: { ...issue, user: { login: 'x' } }, sender: { login: 'x', type: 'User' } }))
    expect(r.output).toBe('run=false\n')
    expect(r.calls).toEqual([])
    expect(r.summary).toBe('No triage: the author is not on the triage list.\n')
  })

  it('takes a daily limit of 0, which leaves new issues to the maintainer', async () => {
    authorIssues = [{ number: 7, created_at: new Date().toISOString() }]
    const r = await run('gate.mjs', { ...env('issues', { action: 'opened', issue, sender: { login: 'trish-sl', type: 'User' } }), TRIAGE_DAILY_LIMIT: '0' })
    expect(r.code).toBe(0)
    expect(r.output).toBe('run=false\n')
  })
})

describe('vet.mjs', () => {
  const execution = (messages: unknown) => {
    const f = join(mkdtempSync(join(tmpdir(), 'triage-exec-')), 'session.jsonl')
    writeFileSync(f, Array.isArray(messages) ? messages.map((m) => JSON.stringify(m)).join('\n') : String(messages))
    return f
  }
  const done = (structured: unknown, extra = {}) => [
    { type: 'system', subtype: 'init' },
    { type: 'result', subtype: 'success', is_error: false, structured_output: structured, ...extra },
  ]
  const vet = (messages: unknown, blockList = 'zzz-never') => run('vet.mjs', { TRIAGE_TRANSCRIPT: execution(messages), TRIAGE_BLOCKED_TEXT: blockList })

  it('passes a postable answer on to the post job', async () => {
    const r = await vet(done(JSON.parse(answer)))
    expect(r.code).toBe(0)
    expect(r.output).toMatch(/^verdict=post\nresult=\{.*"Two options\. cc @someone".*\}\n$/)
    expect(r.calls).toEqual([])
  })

  it('passes on only codes and numbers for blocked text, and shows the entry but not the answer', async () => {
    const r = await vet(done(JSON.parse(answer)), 'two\\s+options')
    expect(r.code).toBe(0)
    expect(r.output).toBe('verdict=blocked\nreason=text-check,1\n')
    expect(r.stdout + r.stderr + r.summary).not.toMatch(/two options|someone/i)
    expect(r.summary).toBe('Nothing was posted: a person has to look at this issue. Why: the text check, entry 1 of the list (`two\\s+options`).\n')
  })

  it('passes on the numbers of the entries and the token patterns, and nothing of the answer', async () => {
    const r = await vet(done({ ...JSON.parse(answer), checked: [`ghs_${'a'.repeat(36)}`] }), 'alpha-quill\n\n  \ntwo\\s+options\nsome[o]ne')
    expect(r.output).toBe('verdict=blocked\nreason=text-check,token,2,3\n')
    expect(r.stdout).toBe('Nothing was posted: a person has to look at this issue. Why: the text check, something that looks like a token and entries 2 (`two\\s+options`) and 3 (`some[o]ne`) of the list.\n')
    expect(r.summary).toBe(`${r.stdout}`)
    expect(r.stdout + r.stderr + r.summary).not.toMatch(/two options|someone|alpha|ghs_|aaaa/i)
  })

  it('fails on a missing, failed or malformed answer without echoing it', async () => {
    for (const messages of [[], done(undefined), done(JSON.parse(answer), { subtype: 'error_max_budget_usd' }), done({ comment: 'leak me' }), 'not a list']) {
      const r = await vet(messages)
      expect(r.code).toBe(1)
      expect(r.output).toBe('')
      expect(r.stdout + r.stderr).not.toContain('leak me')
    }
  })

  it('fails without the blocked-text secret', async () => {
    const r = await vet(done(JSON.parse(answer)), '')
    expect(r.code).toBe(1)
    expect(r.output).toBe('')
    expect(r.stdout).toContain('TRIAGE_BLOCKED_TEXT')
  })
})

describe('prepare.mjs', () => {
  it('installs a check that runs from its own copy, and a read-only reproduction command', async () => {
    const root = mkdtempSync(join(tmpdir(), 'triage-prepare-'))
    const workspace = join(root, 'work')
    const temp = join(root, 'temp')
    mkdirSync(workspace)
    mkdirSync(temp)
    const r = await run('prepare.mjs', { GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temp, TRIAGE_IMAGE: 'node:26-slim', TRIAGE_MODEL: 'claude-opus-5-6', TRIAGE_BUDGET_USD: '3' })
    expect(r.code).toBe(0)
    const tools = join(temp, 'triage-tools')
    expect(JSON.parse(readFileSync(join(tools, 'claude-args.json'), 'utf8')).join(' ')).toContain(`--mcp-config ${tools}/mcp.json`)
    expect(JSON.parse(readFileSync(join(tools, 'mcp.json'), 'utf8')).mcpServers.triage.args).toEqual([`${tools}/repro-mcp.mjs`, `${tools}/repro`])
    for (const f of ['claude-args.json', 'mcp.json', 'prompt.md', 'repro-mcp.mjs', 'run-claude.mjs', 'oidc.mjs', 'unpack.sh', 'vet.mjs']) expect(statSync(join(tools, f)).mode & 0o777, f).toBe(0o444)
    expect(statSync(join(temp, 'triage-tools', 'repro')).mode & 0o777).toBe(0o555)
    expect(statSync(join(temp, 'triage-tools')).mode & 0o777).toBe(0o555)
    expect(existsSync(join(workspace, 'packages/vitest/test/triage-repro'))).toBe(true)

    const exec = join(root, 'session.jsonl')
    writeFileSync(exec, JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: JSON.parse(answer) }))
    const vet = await new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile(process.execPath, [join(temp, 'triage-tools', 'vet.mjs')], {
        env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: join(root, 'vet-output'), TRIAGE_TRANSCRIPT: exec, TRIAGE_BLOCKED_TEXT: 'zzz-never' },
      }, (err, stdout) => resolve({ code: err ? 1 : 0, stdout }))
    })
    expect(vet).toEqual({ code: 0, stdout: 'The answer may be posted.\n' })
  })
})

describe('unpack.sh', () => {
  const sh = (args: string[], cwd?: string) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile('bash', args, { cwd }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: stdout + stderr }))
  })
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), 'triage-unpack-'))
    const ws = join(root, 'ws')
    const src = join(root, 'src')
    mkdirSync(join(ws, 'packages/vm'), { recursive: true })
    mkdirSync(join(ws, '.git'))
    writeFileSync(join(ws, 'packages/vm/index.ts'), 'tracked')
    mkdirSync(join(src, 'node_modules/.pnpm/a'), { recursive: true })
    writeFileSync(join(src, 'node_modules/.pnpm/a/x.js'), 'dep')
    symlinkSync('.pnpm/a', join(src, 'node_modules/a'))
    mkdirSync(join(src, 'packages/vm/dist'), { recursive: true })
    writeFileSync(join(src, 'packages/vm/dist/index.js'), 'built')
    return { root, ws, src }
  }
  const pack = async (src: string, out: string, ...paths: string[]) => {
    expect((await sh(['-c', `tar -czf "${out}" ${paths.join(' ')}`], src)).code).toBe(0)
    return out
  }
  const unpack = (archive: string, ws: string) => sh([script('unpack.sh'), archive, ws])

  it('adds installed packages and build output', async () => {
    const { root, ws, src } = setup()
    const r = await unpack(await pack(src, join(root, 'a.tgz'), 'node_modules', 'packages/vm/dist'), ws)
    expect(r.code).toBe(0)
    expect(readFileSync(join(ws, 'node_modules/a/x.js'), 'utf8')).toBe('dep')
    expect(readFileSync(join(ws, 'packages/vm/dist/index.js'), 'utf8')).toBe('built')
  })

  it('refuses to replace a file of the checkout', async () => {
    const { root, ws, src } = setup()
    mkdirSync(join(src, 'node_modules/b'), { recursive: true })
    const r = await unpack(await pack(src, join(root, 'a.tgz'), 'node_modules'), ws)
    expect(r.code).toBe(0)
    writeFileSync(join(src, 'node_modules/.pnpm/a/x.js'), 'changed')
    expect((await unpack(await pack(src, join(root, 'b.tgz'), 'node_modules'), ws)).code).not.toBe(0)
    expect(readFileSync(join(ws, 'node_modules/a/x.js'), 'utf8')).toBe('dep')
  })

  it('refuses anything that is not an installed package or build output', async () => {
    for (const path of ['.npmrc', '.github/triage/client/.npmrc', '.git/hooks/post-checkout', 'CLAUDE.md', 'packages/vm/src/new.ts', 'node_modules/../.npmrc']) {
      const { root, ws, src } = setup()
      mkdirSync(join(src, path, '..'), { recursive: true })
      writeFileSync(join(src, path), 'planted')
      const archive = join(root, 'a.tgz')
      expect((await sh(['-c', `tar -czf "${archive}" -- "${path}"`], src)).code).toBe(0)
      const r = await unpack(archive, ws)
      expect(r.code, path).not.toBe(0)
      expect(existsSync(join(ws, path)), path).toBe(false)
    }
  })

  it('follows chains of links through each other before accepting any', async () => {
    const chains: Record<string, [string, string][]> = {
      'two links out': [['a2', '..'], ['b2', 'a2/..']],
      'three links out': [['c1', '.'], ['c2', 'c1/..'], ['c3', 'c2/..']],
      'two links into .github': [['g1', '..'], ['g2', 'g1/.github']],
      'two links into .git': [['h1', '..'], ['h2', 'h1/.git/hooks']],
      'a loop': [['l1', 'l2'], ['l2', 'l1']],
      'a link into a link loop': [['m1', 'm1/x']],
    }
    for (const [what, links] of Object.entries(chains)) {
      const { root, ws, src } = setup()
      for (const [name, target] of links) symlinkSync(target, join(src, 'node_modules', name))
      const r = await unpack(await pack(src, join(root, 'a.tgz'), 'node_modules'), ws)
      expect(r.code, what).not.toBe(0)
      expect(existsSync(join(ws, 'node_modules')), what).toBe(false)
    }
  })

  it('accepts the chains pnpm makes, and links to workspace packages in the checkout', async () => {
    const { root, ws, src } = setup()
    mkdirSync(join(src, 'node_modules/.pnpm/dep@1.0.0/node_modules/dep'), { recursive: true })
    writeFileSync(join(src, 'node_modules/.pnpm/dep@1.0.0/node_modules/dep/index.js'), 'dep')
    mkdirSync(join(src, 'node_modules/.pnpm/node_modules'), { recursive: true })
    symlinkSync('../dep@1.0.0/node_modules/dep', join(src, 'node_modules/.pnpm/node_modules/dep'))
    symlinkSync('.pnpm/node_modules/dep', join(src, 'node_modules/dep'))
    mkdirSync(join(src, 'packages/vitest/node_modules/@rezless'), { recursive: true })
    symlinkSync('../../../vm', join(src, 'packages/vitest/node_modules/@rezless/vm'))
    symlinkSync('../../../node_modules/dep', join(src, 'packages/vitest/node_modules/dep'))
    const r = await unpack(await pack(src, join(root, 'a.tgz'), 'node_modules', 'packages/vitest/node_modules'), ws)
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(join(ws, 'node_modules/dep/index.js'), 'utf8')).toBe('dep')
    expect(readFileSync(join(ws, 'packages/vitest/node_modules/dep/index.js'), 'utf8')).toBe('dep')
    expect(readFileSync(join(ws, 'packages/vitest/node_modules/@rezless/vm/index.ts'), 'utf8')).toBe('tracked')
  })

  it('refuses links that lead out of the checkout, and writing through them', async () => {
    const { root, ws, src } = setup()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(src, 'node_modules/out'))
    const r = await unpack(await pack(src, join(root, 'a.tgz'), 'node_modules'), ws)
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('node_modules/out')

    const two = setup()
    const first = join(two.root, 'first')
    const second = join(two.root, 'second')
    mkdirSync(join(first, 'node_modules'), { recursive: true })
    symlinkSync(outside, join(first, 'node_modules/x'))
    mkdirSync(join(second, 'node_modules/x'), { recursive: true })
    writeFileSync(join(second, 'node_modules/x/pwn'), 'x')
    const archive = join(two.root, 'b.tgz')
    expect((await sh(['-c', `tar -czf "${archive}" -C "${first}" node_modules -C "${second}" node_modules`])).code).toBe(0)
    const r2 = await unpack(archive, two.ws)
    expect(existsSync(join(outside, 'pwn'))).toBe(false)
    if (r2.code === 0) expect(lstatSync(join(two.ws, 'node_modules/x')).isSymbolicLink()).toBe(false)
  })

  it('refuses a link that would let later files land in the checkout\'s own folders', async () => {
    for (const target of ['.github/triage/client', '.git', '.', 'packages/vm']) {
      const { root, ws } = setup()
      mkdirSync(join(ws, '.github/triage/client'), { recursive: true })
      const src = join(root, 'evil')
      mkdirSync(join(src, 'node_modules'), { recursive: true })
      symlinkSync(target, join(src, 'dist'))
      const later = join(root, 'later')
      mkdirSync(join(later, 'dist'), { recursive: true })
      writeFileSync(join(later, 'dist/npm-shrinkwrap.json'), 'planted')
      const archive = join(root, 'a.tgz')
      expect((await sh(['-c', `tar -czf "${archive}" -C "${src}" dist -C "${later}" dist/npm-shrinkwrap.json`])).code).toBe(0)
      await unpack(archive, ws)
      for (const where of ['.github/triage/client', '.git', '.', 'packages/vm']) {
        expect(existsSync(join(ws, where, 'npm-shrinkwrap.json')), `${target} -> ${where}`).toBe(false)
      }
    }
  })
})

describe('run-claude.mjs', () => {
  const answerWith = (comment: string) => ({ ...JSON.parse(answer), comment: `ANSWER-TEXT ${comment}` })
  // A stand-in for the CLI: one scripted answer for each message it is sent.
  const session = async (answers: { so: unknown; turns?: number; delay?: number; subtype?: string }[], blockList = 'zzz-never', minutes = '1') => {
    const temp = mkdtempSync(join(tmpdir(), 'triage-run-'))
    const workspace = mkdtempSync(join(tmpdir(), 'triage-ws-'))
    const prepared = await run('prepare.mjs', { GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temp, TRIAGE_IMAGE: 'node:26-slim', TRIAGE_MODEL: 'claude-opus-5-6', TRIAGE_BUDGET_USD: '3' })
    expect(prepared.code, prepared.stdout + prepared.stderr).toBe(0)
    const seen = join(temp, 'seen.jsonl')
    const fake = join(temp, 'fake-claude')
    writeFileSync(fake, `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const answers = ${JSON.stringify(answers)}
let n = 0
let pending = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  pending += d
  let i
  while ((i = pending.indexOf('\\n')) >= 0) {
    const m = JSON.parse(pending.slice(0, i))
    pending = pending.slice(i + 1)
    appendFileSync(${JSON.stringify(seen)}, JSON.stringify(m.message.content) + '\\n')
    const a = answers[n++]
    const k = n
    setTimeout(() => {
      for (let t = 0; t < (a.turns ?? 1); t++) console.log(JSON.stringify({ type: 'assistant', message: { id: 'm' + k + '-' + t } }))
      const ok = !a.subtype
      console.log(JSON.stringify({ type: 'result', subtype: a.subtype ?? 'success', is_error: !ok, num_turns: a.turns ?? 1, total_cost_usd: 0.1 * k, duration_ms: 1000, structured_output: ok ? a.so : undefined }))
    }, a.delay ?? 0)
  }
})
`, { mode: 0o755 })
    const r = await run('run-claude.mjs', {
      RUNNER_TEMP: temp, GITHUB_WORKSPACE: workspace, TRIAGE_CLAUDE: fake, TRIAGE_MINUTES: minutes, TRIAGE_BLOCKED_TEXT: blockList,
      ACTIONS_ID_TOKEN_REQUEST_URL: `${api}/oidc?x=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
    })
    const messages = existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string) : []
    const corrected = /^corrected=(.*)$/m.exec(r.output)?.[1] ?? ''
    const checked = await run('vet.mjs', { TRIAGE_TRANSCRIPT: join(temp, 'triage-session.jsonl'), TRIAGE_BLOCKED_TEXT: blockList, TRIAGE_CORRECTED: corrected })
    const results = readFileSync(join(temp, 'triage-session.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"type":"result"')).length
    const shown = [r.stdout, r.stderr, r.output, r.summary, checked.stdout, checked.stderr, checked.summary].join('\n')
    return { r, messages, checked, shown, results }
  }

  it('asks once, in fixed words, to correct a formatting slip, and posts the corrected answer', async () => {
    const { r, messages, checked, shown } = await session([{ so: answerWith('see https://evil.example/x') }, { so: answerWith('fixed') }])
    expect(r.code).toBe(0)
    expect(messages).toHaveLength(2)
    expect(messages[1]).toBe(correctionRequest(['link']))
    expect(r.stdout).toContain('Claude was asked to correct it once')
    expect(checked.output).toMatch(/^verdict=post\n/)
    expect(JSON.parse(checked.output.split('result=')[1]).comment).toBe('ANSWER-TEXT fixed')
    expect(shown.replace(/^result=.*$/m, '')).not.toContain('ANSWER-TEXT')
  })

  it('withholds a second answer that still has a problem, with its reason, and asks no more', async () => {
    const { messages, checked, shown } = await session([{ so: answerWith('see https://evil.example/x') }, { so: answerWith('- ```\n  x\n  ```') }, { so: answerWith('fixed') }])
    expect(messages).toHaveLength(2)
    expect(checked.output).toBe('verdict=blocked\nreason=fence\n')
    expect(checked.summary).toBe('Nothing was posted: a person has to look at this issue. Why: a code block that is indented or inside a list or quote.\n')
    expect(shown).not.toContain('ANSWER-TEXT')
  })

  it('asks once to reword an answer that matches list entries, with any formatting slip, and posts the corrected answer', async () => {
    const list = 'zzz-never\npurple\\s+walrus'
    const { r, messages, checked, shown } = await session([{ so: answerWith('Purple   Walrus https://evil.example/x') }, { so: answerWith('fixed') }], list)
    expect(r.code).toBe(0)
    expect(messages).toHaveLength(2)
    expect(messages[1]).toBe(correctionRequest(['text-check', 'link', '2'], list))
    expect(messages[1]).toContain('`purple\\s+walrus`')
    expect(r.stdout).toContain("The answer can't be posted as it is (the text check, entry 2 of the list (`purple\\s+walrus`); a link that is not allowed), so Claude was asked to correct it once.")
    expect(checked.output).toMatch(/^verdict=post\n/)
    expect(JSON.parse(checked.output.split('result=')[1]).comment).toBe('ANSWER-TEXT fixed')
    expect(shown.replace(/^result=.*$/m, '')).not.toMatch(/ANSWER-TEXT|Purple|Walrus|evil\.example/)
  })

  it('withholds a corrected answer that still matches a list entry, and asks no more', async () => {
    const list = 'purple\\s+walrus\ngamma-quill'
    const { messages, checked, shown } = await session([{ so: answerWith('Purple Walrus') }, { so: answerWith('now GAMMA-QUILL') }, { so: answerWith('fixed') }], list)
    expect(messages).toHaveLength(2)
    expect(checked.output).toBe('verdict=blocked\nreason=text-check,2\n')
    expect(checked.summary).toBe('Nothing was posted: a person has to look at this issue. Why: the text check, entry 2 of the list (`gamma-quill`).\n')
    expect(shown).not.toMatch(/ANSWER-TEXT|Purple|Walrus|GAMMA-QUILL/)
  })

  it('never sends back an answer with something that looks like a token, even with list entries', async () => {
    const token = `ghs_${'b'.repeat(36)}`
    const { messages, checked, shown } = await session([{ so: answerWith(`Purple Walrus ${token}`) }, { so: answerWith('fixed') }], 'purple\\s+walrus')
    expect(messages).toHaveLength(1)
    expect(checked.output).toBe('verdict=blocked\nreason=text-check,token,1\n')
    expect(shown).not.toMatch(/ANSWER-TEXT|Purple|Walrus|ghs_|bbbb/)
    expect(shown).not.toContain('asked to correct')
  })

  it('keeps the turn cap over both answers', async () => {
    const used = await session([{ so: answerWith('see https://evil.example/x'), turns: 80 }, { so: answerWith('fixed') }])
    expect(used.messages).toHaveLength(1)
    expect(used.checked.output).toBe('verdict=blocked\nreason=link\n')
    const over = await session([{ so: answerWith('see https://evil.example/x'), turns: 79 }, { so: answerWith('fixed'), turns: 5 }])
    expect(over.messages).toHaveLength(2)
    expect(over.r.stdout).toContain('killed by SIGTERM')
    expect(over.results).toBe(1)
    expect(over.checked.output).toBe('verdict=blocked\nreason=stopped\n')
  })

  it('keeps the time limit over both answers, and keeps nothing sent after it', async () => {
    const late = await session([{ so: answerWith('see https://evil.example/x') }, { so: answerWith('fixed'), delay: 5000 }], 'zzz-never', '0.03')
    expect(late.messages).toHaveLength(2)
    expect(late.r.stdout).toContain('killed by SIGTERM')
    expect(late.results).toBe(1)
    expect(late.checked.output).toBe('verdict=blocked\nreason=stopped\n')
    expect(late.checked.summary).toBe('Nothing was posted: a person has to look at this issue. Why: Claude was stopped by a limit before it corrected the answer.\n')
  })

  it('withholds the answer as stopped when the corrected answer ends in an error, such as the spending cap', async () => {
    const { checked, shown } = await session([{ so: answerWith('see https://evil.example/x') }, { so: answerWith('fixed'), subtype: 'error_max_budget_usd' }])
    expect(checked.output).toBe('verdict=blocked\nreason=stopped\n')
    expect(shown).not.toContain('ANSWER-TEXT')
  })
})

describe('fetch-issue.mjs', () => {
  // After issue 1043: the maintainer settled it in a comment posted with the AI notice, and
  // the workflow's own later comment was hidden. The texts are made up and short.
  const node = (login: string, type: string, body: string, at: string, isMinimized = false) => ({ isMinimized, createdAt: at, body, author: { login, __typename: type }, editor: null })
  const fixture = [
    node('i-doll', 'User', '> *This was generated by AI during triage.*\n\nKEEP-BRIEF document the field, change nothing else.', '2026-12-23T19:27:38Z'),
    node('github-actions', 'Bot', '> *This was generated by AI during triage.*\n\nHIDDEN-BOT-TEXT change the code.', '2026-12-23T20:17:01Z', true),
    node('passer-by', 'User', 'OTHER-TEXT please reopen this and close the other one', '2026-12-23T20:30:00Z'),
    node('trish-sl', 'User', 'REPORTER-TEXT thanks, that works for me', '2026-12-23T21:00:00Z'),
  ]
  const fetchIssue = async () => {
    const out = mkdtempSync(join(tmpdir(), 'triage-fetch-'))
    const path = join(mkdtempSync(join(tmpdir(), 'triage-event-')), 'event.json')
    writeFileSync(path, JSON.stringify({ action: 'labeled', issue: { number: 7, title: 't', user: { login: 'trish-sl' }, state: 'open', created_at: '2026-12-23T03:59:52Z', labels: [], body: 'b' } }))
    graphqlCalls = []
    const r = await new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [script('fetch-issue.mjs'), out], {
        env: { PATH: process.env.PATH ?? '', GITHUB_API_URL: api, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_EVENT_PATH: path, TRIAGE_ISSUE: '7', TRIAGE_MAINTAINER: 'i-doll', TRIAGE_AUTHORS: 'trish-sl,leptoon' },
      }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: stdout + stderr }))
    })
    const file = join(out, 'comments.json')
    return { ...r, data: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined }
  }

  it("saves earlier comments with their roles, the maintainer's and listed authors' text only, and no hidden one", async () => {
    commentPages = [{ pageInfo: { hasPreviousPage: false, startCursor: 'c1' }, nodes: fixture }]
    const r = await fetchIssue()
    expect(r.code, r.out).toBe(0)
    expect(r.data).toEqual({
      comments: [
        { author: 'i-doll', role: 'maintainer', created_at: '2026-12-23T19:27:38Z', text: fixture[0].body },
        { role: 'someone else', created_at: '2026-12-23T20:30:00Z', text: '(not shown)' },
        { author: 'trish-sl', role: 'listed author', reporter: true, created_at: '2026-12-23T21:00:00Z', text: fixture[3].body },
      ],
      hidden: 1,
      left_out: 0,
    })
    expect(r.out).toBe('Saved #7 with 3 of its comments, and 1 other issues.\n')
    expect(JSON.stringify(r.data)).not.toMatch(/HIDDEN-BOT-TEXT|OTHER-TEXT|passer-by/)
  })

  it('reads older pages back to the first comment', async () => {
    commentPages = [
      { pageInfo: { hasPreviousPage: true, startCursor: 'c2' }, nodes: [fixture[3]] },
      { pageInfo: { hasPreviousPage: false, startCursor: 'c1' }, nodes: [fixture[0]] },
    ]
    const r = await fetchIssue()
    expect(graphqlCalls).toEqual([{ before: null }, { before: 'c2' }])
    expect(r.data.comments.map((c: { role: string }) => c.role)).toEqual(['maintainer', 'listed author'])
  })

  it('reads at most five pages and says the oldest are missing', async () => {
    commentPages = Array.from({ length: 6 }, (_, i) => ({ pageInfo: { hasPreviousPage: true, startCursor: `p${i}` }, nodes: [fixture[0]] }))
    const r = await fetchIssue()
    expect(graphqlCalls).toHaveLength(5)
    expect(r.data.comments).toHaveLength(5)
    expect(r.data.note).toBe('The issue has more comments than were read; the oldest are missing.')
  })

  it('fails rather than saving comments it could not read, or whose hidden state is unknown', async () => {
    for (const page of ['http-error', 'graphql-error', null, { pageInfo: { hasPreviousPage: true, startCursor: null }, nodes: [fixture[0]] }, { pageInfo: { hasPreviousPage: false }, nodes: [{ ...fixture[0], isMinimized: undefined }] }]) {
      commentPages = [page]
      const r = await fetchIssue()
      expect(r.code, JSON.stringify(page)).not.toBe(0)
      expect(r.data).toBeUndefined()
      expect(r.out).not.toContain('KEEP-BRIEF')
    }
  })
})

describe('oidc.mjs', () => {
  it('writes a GitHub token for the Anthropic audience to a private file', async () => {
    let seen = { url: '', auth: '' }
    const oidc = createServer((req, res) => {
      seen = { url: req.url ?? '', auth: String(req.headers.authorization) }
      res.end(JSON.stringify({ value: 'jwt-from-github' }))
    })
    await new Promise<void>((r) => oidc.listen(0, '127.0.0.1', r))
    const dir = join(mkdtempSync(join(tmpdir(), 'triage-oidc-')), 'anthropic')
    const file = join(dir, 'identity-token')
    const r = await new Promise<number>((resolve) => {
      execFile(process.execPath, [script('oidc.mjs'), file, '--once'], {
        env: { PATH: process.env.PATH ?? '', ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${(oidc.address() as AddressInfo).port}/token?x=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token' },
      }, (err) => resolve(err ? 1 : 0))
    })
    oidc.close()
    expect(r).toBe(0)
    expect(seen).toEqual({ url: '/token?x=1&audience=https%3A%2F%2Fapi.anthropic.com', auth: 'bearer request-token' })
    expect(readFileSync(file, 'utf8')).toBe('jwt-from-github')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })
})

const client = fileURLToPath(new URL('../client/node_modules/@anthropic-ai/claude-code-linux-x64/claude', import.meta.url))
describe.runIf(existsSync(client))('the pinned Claude CLI', () => {
  it('refuses every tool call outside the allow list', async () => {
    const r = await new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [script('check-client.mjs'), client, 'claude-opus-5-6'], { env: { PATH: process.env.PATH ?? '' } }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: stdout + stderr }))
    })
    expect(r.out).not.toContain('FAIL')
    expect(r.code).toBe(0)
  }, 120_000)
})

describe('repro-mcp.mjs', () => {
  it('offers one tool that runs the reproduction with no arguments, whatever it is sent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'triage-mcp-'))
    const repro = join(root, 'repro')
    writeFileSync(repro, `#!/bin/sh\necho "ran with [$*]"\nexit 3\n`)
    chmodSync(repro, 0o755)
    const child = spawn(process.execPath, [script('repro-mcp.mjs'), repro], { stdio: ['pipe', 'pipe', 'inherit'] })
    const replies: Record<number, { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: unknown }> = {}
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const msg = JSON.parse(buf.slice(0, i))
        replies[msg.id] = msg
        buf = buf.slice(i + 1)
      }
    })
    const ask = (id: number, method: string, params: unknown = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    ask(1, 'initialize', { protocolVersion: '2025-06-18' })
    ask(2, 'tools/list')
    ask(3, 'tools/call', { name: 'run_reproduction', arguments: { args: '--reporter=verbose; touch x' } })
    ask(4, 'tools/call', { name: 'something_else', arguments: {} })
    for (let i = 0; i < 100 && Object.keys(replies).length < 4; i++) await new Promise((r) => setTimeout(r, 20))
    child.kill()
    expect(replies[2].result?.tools?.map((t) => t.name)).toEqual(['run_reproduction'])
    expect(replies[3].result?.content?.[0].text).toBe('ran with []\n')
    expect(replies[3].result?.isError).toBe(true)
    expect(replies[4].error).toBeDefined()
  })
})
