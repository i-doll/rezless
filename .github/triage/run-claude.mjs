// Runs the Claude CLI for one investigation. The CLI gets a made-up environment: no GitHub
// token, no way to ask GitHub for a sign-in token, and a home folder of its own. A separate
// process keeps the GitHub sign-in token fresh in a file the CLI reads and its tools can't.
// The session goes to a file in RUNNER_TEMP; the log shows only its cost and length.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setOutput } from './github.mjs'
import { summarise } from './lib.mjs'

const temp = process.env.RUNNER_TEMP
const tools = join(temp, 'triage-tools')
const claude = process.env.TRIAGE_CLAUDE && resolve(process.env.TRIAGE_CLAUDE)
const minutes = Number(process.env.TRIAGE_MINUTES)
if (!claude || !existsSync(claude)) throw new Error('TRIAGE_CLAUDE is not the client')
if (!(minutes > 0)) throw new Error('TRIAGE_MINUTES is not a number')

const args = JSON.parse(readFileSync(join(tools, 'claude-args.json'), 'utf8'))
const prompt = readFileSync(join(tools, 'prompt.md'), 'utf8')
const transcript = join(temp, 'triage-session.jsonl')

const secret = join(temp, 'anthropic')
rmSync(secret, { recursive: true, force: true })
mkdirSync(join(secret, 'home'), { recursive: true, mode: 0o700 })
const tokenFile = join(secret, 'identity-token')

const refresher = spawn(process.execPath, [join(tools, 'oidc.mjs'), tokenFile], { stdio: ['ignore', 'inherit', 'inherit'] })
for (let i = 0; i < 300 && !existsSync(tokenFile); i++) {
  if (refresher.exitCode !== null) throw new Error('could not get a GitHub sign-in token')
  await new Promise((r) => setTimeout(r, 100))
}
if (!existsSync(tokenFile)) throw new Error('timed out waiting for a GitHub sign-in token')

const pass = ['ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_ORGANIZATION_ID', 'ANTHROPIC_SERVICE_ACCOUNT_ID', 'ANTHROPIC_WORKSPACE_ID', 'ANTHROPIC_BASE_URL']
const env = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: join(secret, 'home'),
  LANG: 'C.UTF-8',
  ...Object.fromEntries(pass.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  ANTHROPIC_IDENTITY_TOKEN_FILE: tokenFile,
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MCP_TIMEOUT: '30000',
  MCP_TOOL_TIMEOUT: '330000',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
}

const child = spawn(claude, args, {
  cwd: process.env.GITHUB_WORKSPACE,
  env,
  stdio: ['pipe', openSync(transcript, 'w', 0o600), openSync(join(temp, 'triage-session.err'), 'w', 0o600)],
})
child.stdin.on('error', () => {})
child.stdin.end(prompt)
const timer = setTimeout(() => child.kill('SIGTERM'), minutes * 60_000)
const code = await new Promise((r) => {
  child.on('error', (e) => r(`could not start: ${e.code}`))
  child.on('close', (c, signal) => r(signal ? `killed by ${signal}` : c))
})
clearTimeout(timer)
refresher.kill()
rmSync(secret, { recursive: true, force: true })

const s = summarise(readFileSync(transcript, 'utf8'))
console.log(`Claude finished (${code}): ${s.text}`)
setOutput('transcript', transcript)
