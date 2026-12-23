// Installs the scripts the investigation runs, the reproduction command, the prompt and the
// Claude arguments in RUNNER_TEMP/triage-tools, outside the checkout and read-only.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeArgs, REPRO_DIR } from './lib.mjs'

const here = (f) => new URL(f, import.meta.url)
const workspace = process.env.GITHUB_WORKSPACE
const tools = join(process.env.RUNNER_TEMP, 'triage-tools')
const repro = join(tools, 'repro')
const image = process.env.TRIAGE_IMAGE
if (!/^[\w./:@-]+$/.test(image ?? '')) throw new Error('TRIAGE_IMAGE is not set')

mkdirSync(tools, { recursive: true })
const install = (name, text, mode = 0o444) => {
  writeFileSync(join(tools, name), text)
  chmodSync(join(tools, name), mode)
}
for (const f of ['github.mjs', 'lib.mjs', 'oidc.mjs', 'repro-mcp.mjs', 'run-claude.mjs', 'vet.mjs', 'schema.json', 'unpack.sh']) {
  copyFileSync(here(f), join(tools, f))
  chmodSync(join(tools, f), 0o444)
}
install('repro', readFileSync(here('repro.sh'), 'utf8').replace('@WORKSPACE@', workspace).replace('@IMAGE@', image), 0o555)

const schema = JSON.parse(readFileSync(here('schema.json'), 'utf8'))
install('prompt.md', readFileSync(here('prompt.md'), 'utf8'))
const mcpConfig = join(tools, 'mcp.json')
install('mcp.json', JSON.stringify({ mcpServers: { triage: { type: 'stdio', command: process.execPath, args: [join(tools, 'repro-mcp.mjs'), repro] } } }))
const args = claudeArgs({ workspace, mcpConfig, model: process.env.TRIAGE_MODEL, budgetUsd: process.env.TRIAGE_BUDGET_USD, schema })
install('claude-args.json', JSON.stringify(args))
chmodSync(tools, 0o555)
mkdirSync(join(workspace, REPRO_DIR), { recursive: true })
console.log(args.slice(0, -2).join(' '))
