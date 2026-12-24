// Posts the triage result: one comment and the labels. Runs no AI and nothing from the
// investigation. It gets the answer only when the investigate job's check passed it, and
// validates and checks it again before posting.
import { readFileSync } from 'node:fs'
import { api, paginate, repo, summary } from './github.mjs'
import { ALLOWED_LABELS, NO_BLOCK_LIST, blockEntries, plan, planWithheld } from './lib.mjs'

const number = Number(process.env.TRIAGE_ISSUE)
if (!Number.isInteger(number) || number < 1) throw new Error('TRIAGE_ISSUE is not an issue number')
const post = process.env.TRIAGE_POST === 'true'
const mode = process.env.TRIAGE_MODE
const verdict = process.env.TRIAGE_VERDICT
const schema = JSON.parse(readFileSync(new URL('schema.json', import.meta.url), 'utf8'))

const blockList = process.env.TRIAGE_BLOCKED_TEXT
if (!blockEntries(blockList).length) {
  console.log(NO_BLOCK_LIST)
  process.exit(1)
}

const issue = await api(`/repos/${repo()}/issues/${number}`)
const current = issue.labels
let result
if (verdict === 'blocked') result = planWithheld({ current, mode, blockList, reasons: String(process.env.TRIAGE_REASON ?? '').split(',') })
else if (verdict === 'post') result = plan({ schema, raw: process.env.TRIAGE_RESULT ?? '', current, mode, blockList })
else throw new Error('TRIAGE_VERDICT is not set')

console.log(result.log)
const changes = [...result.add.map((l) => `+${l}`), ...result.remove.map((l) => `-${l}`)].join(' ') || 'none'
const title = `### Triage of #${number}${post ? '' : ' (dry run, nothing posted)'}`
if (result.action === 'post') summary(`${title}\n\nLabels: ${changes}\n\n${result.comment}`)
else summary(`${title}\n\n${result.log}${result.action === 'labels-only' ? `\n\nLabels: ${changes}` : ''}`)
if (result.failed) process.exit(1)
if (!post) process.exit(0)

const existing = new Set((await paginate(`/repos/${repo()}/labels`, 500)).map((l) => l.name))
for (const l of result.add) {
  if (!ALLOWED_LABELS.includes(l) || !existing.has(l)) throw new Error(`label ${l} is not on the fixed list or does not exist`)
}
if (result.action === 'post') {
  await api(`/repos/${repo()}/issues/${number}/comments`, { method: 'POST', body: { body: result.comment } })
}
if (result.add.length) {
  await api(`/repos/${repo()}/issues/${number}/labels`, { method: 'POST', body: { labels: result.add } })
}
for (const l of result.remove) {
  // Someone may have removed it in the meantime.
  await api(`/repos/${repo()}/issues/${number}/labels/${encodeURIComponent(l)}`, { method: 'DELETE', allow404: true })
}
console.log(`Labels: ${changes}`)
