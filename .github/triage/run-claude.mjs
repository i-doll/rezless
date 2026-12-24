// Runs the Claude CLI for one investigation. The CLI gets a made-up environment: no GitHub
// token, no way to ask GitHub for a sign-in token, and a home folder of its own. A separate
// process keeps the GitHub sign-in token fresh in a file the CLI reads and its tools can't.
// The session goes to a file in RUNNER_TEMP; the log shows only its cost and length.
// An answer withheld only for its formatting goes back to Claude once, with the reason in
// fixed words; an answer the text check stops never does, and Claude isn't told about it.
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setOutput } from './github.mjs'
import { correctable, correctionRequest, finalAnswer, plan, reasonWords, summarise } from './lib.mjs'

const temp = process.env.RUNNER_TEMP
const tools = join(temp, 'triage-tools')
const claude = process.env.TRIAGE_CLAUDE && resolve(process.env.TRIAGE_CLAUDE)
const minutes = Number(process.env.TRIAGE_MINUTES)
if (!claude || !existsSync(claude)) throw new Error('TRIAGE_CLAUDE is not the client')
if (!(minutes > 0)) throw new Error('TRIAGE_MINUTES is not a number')

const args = JSON.parse(readFileSync(join(tools, 'claude-args.json'), 'utf8'))
const prompt = readFileSync(join(tools, 'prompt.md'), 'utf8')
const schema = JSON.parse(readFileSync(join(tools, 'schema.json'), 'utf8'))
const transcript = join(temp, 'triage-session.jsonl')

const secret = join(temp, 'anthropic')
rmSync(secret, { recursive: true, force: true })
mkdirSync(join(secret, 'home'), { recursive: true, mode: 0o700 })
const tokenFile = join(secret, 'identity-token')

const { TRIAGE_BLOCKED_TEXT: blockList, ...refresherEnv } = process.env
const refresher = spawn(process.execPath, [join(tools, 'oidc.mjs'), tokenFile], { env: refresherEnv, stdio: ['ignore', 'inherit', 'inherit'] })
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
  stdio: ['pipe', 'pipe', openSync(join(temp, 'triage-session.err'), 'w', 0o600)],
})
const say = (text) => child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`)
child.stdin.on('error', () => {})
say(prompt)

// The CLI counts turns per message, so the cap over both answers is kept here.
const maxTurns = Number(args[args.indexOf('--max-turns') + 1])
const turns = new Set()
let answers = 0
let corrected = false
const session = createWriteStream(transcript, { mode: 0o600 })
// Once Claude is stopped, nothing it sends after that is kept: no answer past a limit.
let stopped = false
const stop = () => {
  stopped = true
  child.kill('SIGTERM')
  setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
}
const onMessage = (m) => {
  if (m?.type === 'assistant' && m.message?.id) {
    turns.add(m.message.id)
    if (turns.size > maxTurns) return stop()
  }
  session.write(`${JSON.stringify(m)}\n`)
  if (m?.type !== 'result') return
  answers++
  if (answers === 1 && turns.size < maxTurns) {
    const p = plan({ schema, raw: finalAnswer([m]), current: [], mode: 'retriage', blockList })
    if (correctable(p)) {
      corrected = true
      console.log(`The answer can't be posted as it is (${reasonWords(p.reasons, blockList)}), so Claude was asked to correct it once.`)
      say(correctionRequest(p.reasons, blockList))
      return
    }
  }
  child.stdin.end()
}
let pending = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  pending += chunk
  if (pending.length > 64 * 1024 * 1024) return stop()
  let i
  while (!stopped && (i = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, i)
    pending = pending.slice(i + 1)
    let m
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    onMessage(m)
  }
})
const timer = setTimeout(stop, minutes * 60_000)
const code = await new Promise((r) => {
  child.on('error', (e) => r(`could not start: ${e.code}`))
  child.on('close', (c, signal) => r(signal ? `killed by ${signal}` : c))
})
clearTimeout(timer)
await new Promise((r) => session.end(r))
refresher.kill()
rmSync(secret, { recursive: true, force: true })

const s = summarise(readFileSync(transcript, 'utf8'))
console.log(`Claude finished (${code}): ${s.text}${corrected ? ', after one correction' : ''}`)
setOutput('transcript', transcript)
setOutput('corrected', corrected)
