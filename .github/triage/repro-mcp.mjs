// The one command Claude may run, as an MCP server on stdio: run_reproduction takes no input and
// runs the reproduction wrapper. Claude gets no shell, so this is all it can start.
// Usage: node repro-mcp.mjs <path to the installed repro command>
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const repro = process.argv[2]
if (!repro) throw new Error('usage: node repro-mcp.mjs <repro>')

const tool = {
  name: 'run_reproduction',
  description: 'Runs every test file in packages/vitest/test/triage-repro in a container with no network, and returns the output. Takes no input.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)

function run() {
  return new Promise((resolve) => {
    const child = spawn(repro, [], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const take = (d) => { out = (out + d).slice(-30_000) }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('error', (e) => resolve({ text: `could not run: ${e.code}`, failed: true }))
    child.on('close', (code) => resolve({ text: out || `(no output, exit ${code})`, failed: code !== 0 }))
  })
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined) return
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'triage', version: '1.0.0' } } })
  } else if (msg.method === 'tools/list') {
    send({ id: msg.id, result: { tools: [tool] } })
  } else if (msg.method === 'tools/call' && msg.params?.name === tool.name) {
    const r = await run()
    send({ id: msg.id, result: { content: [{ type: 'text', text: r.text }], isError: r.failed } })
  } else if (msg.method === 'ping') {
    send({ id: msg.id, result: {} })
  } else {
    send({ id: msg.id, error: { code: -32601, message: 'not supported' } })
  }
})
