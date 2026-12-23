// Keeps a fresh GitHub OIDC token in a file for the Claude CLI's token exchange. GitHub's tokens
// last about five minutes and each may be exchanged once; the CLI reads the file again whenever it
// renews its Anthropic token, so this rewrites it every four minutes until it is stopped.
// Usage: node oidc.mjs <file>. Exits once the first token is written if --once is given.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const [file, once] = [process.argv[2], process.argv[3] === '--once']
const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL
const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
if (!file || !url || !bearer) throw new Error('needs a file and the id-token permission')

async function write() {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${url}&audience=${encodeURIComponent('https://api.anthropic.com')}`, { headers: { authorization: `bearer ${bearer}` } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const { value } = await res.json()
      if (typeof value !== 'string' || !value) throw new Error('no token in the answer')
      writeFileSync(`${file}.new`, value, { mode: 0o600 })
      renameSync(`${file}.new`, file)
      return
    } catch (e) {
      if (attempt >= 5) throw e
      await new Promise((r) => setTimeout(r, attempt * 2000))
    }
  }
}

mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
chmodSync(dirname(file), 0o700)
await write()
if (!once) {
  setInterval(() => write().catch((e) => console.log(`Could not renew the GitHub token: ${e.message}`)), 4 * 60 * 1000)
}
