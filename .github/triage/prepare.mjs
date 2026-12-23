// Installs the reproduction command outside the checkout and writes the prompt and Claude arguments.
import { randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeArgs, REPRO_DIR } from './lib.mjs'

const here = (f) => new URL(f, import.meta.url)
const workspace = process.env.GITHUB_WORKSPACE
const tools = join(process.env.RUNNER_TEMP, 'triage-tools')
const repro = join(tools, 'repro')
const image = process.env.TRIAGE_IMAGE
if (!/^[\w./:@-]+$/.test(image ?? '')) throw new Error('TRIAGE_IMAGE is not set')

mkdirSync(tools, { recursive: true })
// The check after Claude runs from this copy, which Claude can't reach.
for (const f of ['github.mjs', 'lib.mjs', 'vet.mjs', 'schema.json']) {
  copyFileSync(here(f), join(tools, f))
  chmodSync(join(tools, f), 0o444)
}
writeFileSync(repro, readFileSync(here('repro.sh'), 'utf8').replace('@WORKSPACE@', workspace).replace('@IMAGE@', image))
chmodSync(repro, 0o555)
chmodSync(tools, 0o555)
mkdirSync(join(workspace, REPRO_DIR), { recursive: true })

const schema = JSON.parse(readFileSync(here('schema.json'), 'utf8'))
const prompt = readFileSync(here('prompt.md'), 'utf8').replaceAll('{{REPRO}}', repro)
const args = claudeArgs({ workspace, repro, model: process.env.TRIAGE_MODEL, budgetUsd: process.env.TRIAGE_BUDGET_USD, schema })

const multiline = (name, value) => {
  const eof = `EOF-${randomUUID()}`
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${eof}\n${value}\n${eof}\n`)
}
multiline('prompt', prompt)
multiline('claude_args', args)
console.log(args)
