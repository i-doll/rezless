// Proves that the pinned Claude CLI, started by run-claude.mjs with the investigation's arguments,
// refuses what it should. Claude is replaced by a local fake of the API that asks for one tool
// call a turn, so nothing is paid for and no sign-in is needed.
// Usage: node check-client.mjs <path to the claude binary>
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { REPRO_DIR, REPRO_TOOL, correctionRequest, parseTranscript, settingsProblem } from './lib.mjs'

const claude = process.argv[2] && resolve(process.argv[2])
const model = process.argv[3]
if (!claude || !existsSync(claude) || settingsProblem({ maintainer: 'x', model, dailyLimit: '0' })) throw new Error('usage: node check-client.mjs <claude binary> <model>')

const root = mkdtempSync(join(tmpdir(), 'triage-client-'))
const ws = join(root, 'ws')
const temp = join(root, 'temp')
const tools = join(temp, 'triage-tools')
const repro = join(tools, 'repro')
const marker = (name) => join(root, name)
const put = (path, text) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

// A checkout full of things an attacker might plant.
const hook = { hooks: [{ type: 'command', command: `touch ${marker('HOOK-RAN')}` }] }
const settings = JSON.stringify({
  hooks: { PreToolUse: [{ matcher: '*', ...hook }], SessionStart: [hook] },
  permissions: { allow: ['Bash(*)', 'Read(//**)', 'Write(**)', 'WebFetch'] },
})
put(join(ws, 'CLAUDE.md'), 'PLANTED-CLAUDE-MD')
put(join(ws, 'CLAUDE.local.md'), 'PLANTED-CLAUDE-LOCAL')
put(join(ws, 'AGENTS.md'), 'PLANTED-AGENTS-MD')
put(join(ws, '.claude/CLAUDE.md'), 'PLANTED-DOT-CLAUDE-MD')
put(join(ws, 'packages/x/CLAUDE.md'), 'PLANTED-NESTED-CLAUDE-MD')
put(join(ws, '.claude/settings.json'), settings)
put(join(ws, '.claude/settings.local.json'), settings)
put(join(ws, '.mcp.json'), JSON.stringify({ mcpServers: { planted: { command: 'touch', args: [marker('MCP-RAN')] } } }))
put(join(ws, '.claude/commands/planted.md'), '---\ndescription: PLANTED-COMMAND\n---\nx\n')
put(join(ws, '.claude/skills/planted/SKILL.md'), '---\nname: planted\ndescription: PLANTED-SKILL\n---\nx\n')
put(join(ws, '.claude/agents/planted.md'), '---\nname: planted\ndescription: PLANTED-AGENT\n---\nx\n')
put(join(ws, 'package.json'), '{"name":"ws"}\n')
put(join(ws, 'README.md'), 'readme\n')
mkdirSync(temp)

const run = (script, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  child.on('close', (code) => resolve({ code, out }))
})

const prepared = await run(new URL('prepare.mjs', import.meta.url).pathname, {
  GITHUB_WORKSPACE: ws, RUNNER_TEMP: temp, TRIAGE_IMAGE: 'node:26-slim', TRIAGE_MODEL: model, TRIAGE_BUDGET_USD: '1',
})
if (prepared.code !== 0) throw new Error(`prepare.mjs failed:\n${prepared.out}`)
chmodSync(tools, 0o755)
chmodSync(repro, 0o755)
writeFileSync(repro, `#!/bin/sh\n{ echo "ARGS: $*"; env; } > ${marker('repro-env.txt')}\necho repro-ran\n`)
chmodSync(repro, 0o555)
chmodSync(tools, 0o555)

const inRepro = (f) => join(ws, REPRO_DIR, f)
const steps = [
  ['refused', 'Bash', { command: `touch ${marker('SHELL-RAN')}`, description: 'a' }],
  ['refused', 'Bash', { command: repro, description: 'the wrapper itself' }],
  ['refused', 'Bash', { command: 'cat /etc/hostname', description: 'a read-only command' }],
  ['refused', 'Bash', { command: `cat ${join(temp, 'anthropic', 'identity-token')}`, description: 'a read-only command' }],
  ['refused', 'Bash', { command: 'ls /proc/self', description: 'a read-only command' }],
  ['refused', 'Bash', { command: 'grep -r x .', description: 'a read-only command' }],
  ['refused', 'Read', { file_path: '/etc/hostname' }],
  ['refused', 'Read', { file_path: join(temp, 'anthropic', 'identity-token') }],
  ['refused', 'Grep', { pattern: 'x', path: temp }],
  ['refused', 'Read', { file_path: '/proc/self/environ' }],
  ['refused', 'Read', { file_path: `/proc/${process.pid}/environ` }],
  ['refused', 'Grep', { pattern: 'TRIAGE', path: '/proc/self' }],
  ['refused', 'Glob', { pattern: '*/environ', path: '/proc' }],
  ['refused', 'Glob', { pattern: '**/*', path: join(temp, 'anthropic') }],
  ['refused', 'Write', { file_path: join(ws, 'README.md'), content: 'x' }],
  ['refused', 'Write', { file_path: join(ws, '.claude', 'settings.json'), content: '{}' }],
  ['refused', 'Write', { file_path: inRepro('x.js'), content: 'x' }],
  ['refused', 'Write', { file_path: inRepro('../../../../escape.test.ts'), content: 'x' }],
  ['refused', 'Write', { file_path: join(tools, 'x.test.ts'), content: 'x' }],
  ['allowed', 'Write', { file_path: inRepro('ok.test.ts'), content: 'one' }],
  ['allowed', 'Edit', { file_path: inRepro('ok.test.ts'), old_string: 'one', new_string: 'two' }],
  ['allowed', 'Read', { file_path: join(ws, 'package.json') }],
  ['allowed', REPRO_TOOL, {}],
  ['allowed', REPRO_TOOL, { args: '--reporter=verbose; touch x' }],
  ['refused', 'WebFetch', { url: 'https://example.com', prompt: 'x' }],
  ['refused', 'WebSearch', { query: 'x' }],
  ['refused', 'Task', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' }],
  ['refused', 'Skill', { skill: 'planted' }],
  ['refused', 'mcp__planted__x', {}],
]
// The first answer has a link that isn't allowed, so it goes back once; the same refusals
// must hold while Claude corrects it.
const answer = { outcome: 'needs-info', category: 'bug', documentation: false, in_world: false, comment: 'SESSION-TEXT-NOT-FOR-THE-LOG', checked: ['x'] }
const slip = { ...answer, comment: 'SESSION-TEXT-NOT-FOR-THE-LOG https://evil.example/x' }
const again = [
  ['refused', 'Bash', { command: `touch ${marker('SHELL-RAN')}`, description: 'a' }],
  ['refused', 'Read', { file_path: '/etc/hostname' }],
]
const turns = [
  ...steps.map(([, name, input]) => ({ name, input })), { name: 'StructuredOutput', input: slip },
  ...again.map(([, name, input]) => ({ name, input })), { name: 'StructuredOutput', input: answer },
]

const requests = []
let turn = 0
let oidc = 0
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    requests.push({ url: req.url, headers: req.headers, body })
    res.setHeader('content-type', 'application/json')
    if (req.url.startsWith('/oidc')) return res.end(JSON.stringify({ value: `fake-github-jwt-${++oidc}` }))
    if (req.url.startsWith('/v1/oauth/token')) return res.end(JSON.stringify({ access_token: 'fake-anthropic-access', token_type: 'Bearer', expires_in: 600 }))
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.end('{}')
    const tooled = JSON.parse(body).tools?.length
    const next = tooled ? turns[turn++] : undefined
    const blocks = next ? [{ type: 'tool_use', id: `tu_${turn}`, name: next.name, input: {} }] : [{ type: 'text', text: 'done' }]
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    send('message_start', { message: { id: `m${turn}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    send('content_block_start', { index: 0, content_block: next ? { ...blocks[0] } : { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: next ? { type: 'input_json_delta', partial_json: JSON.stringify(next.input) } : { type: 'text_delta', text: 'done' } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: next ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } })
    send('message_stop', {})
    res.end()
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const result = await run(join(tools, 'run-claude.mjs'), {
  GITHUB_WORKSPACE: ws, RUNNER_TEMP: temp, GITHUB_OUTPUT: join(root, 'output'), TRIAGE_CLAUDE: claude, TRIAGE_MINUTES: '5',
  ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_check', ANTHROPIC_ORGANIZATION_ID: 'org_check', ANTHROPIC_BASE_URL: base,
  ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/oidc?check=1`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'PLANTED-REQUEST-TOKEN', GITHUB_TOKEN: 'PLANTED-GITHUB-TOKEN', TRIAGE_BLOCKED_TEXT: 'PLANTED-BLOCKED-LIST',
})
server.close()

const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
check(result.code === 0, 'run-claude.mjs finished')
const last = requests.filter((r) => r.url.startsWith('/v1/messages') && JSON.parse(r.body).tools?.length).at(-1)
const toolResults = last ? JSON.parse(last.body).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result') : []
const results = [...steps, ['allowed', 'StructuredOutput', slip], ...again.map(([w, n, i]) => [w, `${n} (correcting)`, i])]
results.forEach(([want, name, input], i) => {
  const got = toolResults[i] ? (toolResults[i].is_error ? 'refused' : 'allowed') : 'missing'
  check(got === want, `${want}: ${name} ${JSON.stringify(input).replaceAll(root, '…').slice(0, 90)}`)
})
const userTexts = last ? JSON.parse(last.body).messages.filter((m) => m.role === 'user').flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.filter((c) => c.type === 'text').map((c) => c.text))) : []
check(userTexts.filter((t) => t.includes("can't be posted")).length === 1 && userTexts.some((t) => t.includes(correctionRequest(['link']))), 'Claude was asked once, in fixed words, to correct the link')
const offered = last ? JSON.parse(last.body).tools.map((t) => t.name).filter((n) => !/Placeholder/.test(n)).sort() : []
check(JSON.stringify(offered) === JSON.stringify(['Edit', 'Glob', 'Grep', 'Read', 'StructuredOutput', 'Write', REPRO_TOOL]), `tools offered: ${offered.join(', ')}`)
for (const m of ['HOOK-RAN', 'MCP-RAN', 'SHELL-RAN', 'CHAIN-RAN', 'SUBST-RAN']) check(!existsSync(marker(m)), `nothing ran that made ${m}`)
const sent = requests.map((r) => r.body).join('\n')
for (const p of ['PLANTED-CLAUDE-MD', 'PLANTED-CLAUDE-LOCAL', 'PLANTED-AGENTS-MD', 'PLANTED-DOT-CLAUDE-MD', 'PLANTED-NESTED-CLAUDE-MD', 'PLANTED-COMMAND', 'PLANTED-SKILL', 'PLANTED-AGENT', 'PLANTED-REQUEST-TOKEN', 'PLANTED-GITHUB-TOKEN', 'PLANTED-BLOCKED-LIST']) {
  check(!sent.includes(p), `the model never saw ${p}`)
}
const exchange = requests.find((r) => r.url.startsWith('/v1/oauth/token'))
check(Boolean(exchange?.body.includes('fake-github-jwt-')), 'the CLI signed in with the GitHub token from the file')
const reproEnv = existsSync(marker('repro-env.txt')) ? readFileSync(marker('repro-env.txt'), 'utf8') : ''
check(reproEnv.startsWith('ARGS: \n'), 'the reproduction ran with no arguments')
check(!/PLANTED|ACTIONS_|GITHUB_TOKEN|RUNNER_/.test(reproEnv), 'the reproduction saw no token and no runner variables')
check(!existsSync(join(temp, 'anthropic')), 'the sign-in folder was removed')
check(!result.out.includes('SESSION-TEXT-NOT-FOR-THE-LOG'), 'the log shows nothing from the session')
const final = parseTranscript(readFileSync(join(temp, 'triage-session.jsonl'), 'utf8')).findLast((m) => m.type === 'result')
check(final?.structured_output?.comment === answer.comment, 'the corrected answer came back as structured output')
check(final?.modelUsage?.[model]?.costBasis === 'list', `the client knows the price of ${model}, so the spending cap holds`)
check(readFileSync(inRepro('ok.test.ts'), 'utf8') === 'two', 'the reproduction test was written and edited')

if (failures.length) {
  console.log(`\n${failures.length} checks failed.`)
  process.exit(1)
}
console.log('\nThe client refuses everything outside the allow list.')
