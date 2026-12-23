// Saves the issue being triaged, and a list of the repository's other issues, as data files
// for Claude to read. Issue text is never put into the prompt or a shell command.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, event, paginate, repo } from './github.mjs'

const BODY_CHARS = 2000
const number = Number(process.env.TRIAGE_ISSUE)
if (!Number.isInteger(number) || number < 1) throw new Error('TRIAGE_ISSUE is not an issue number')
const out = process.argv[2]
if (!out) throw new Error('usage: fetch-issue.mjs <directory>')

const payload = event()
// For an issues event, the text is what the event carried, so a later edit can't change the run.
const issue = payload.issue?.number === number ? payload.issue : await api(`/repos/${repo()}/issues/${number}`)
if (issue.pull_request) throw new Error(`#${number} is a pull request`)

const labels = (l) => (l ?? []).map((x) => x.name)
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'issue.json'), JSON.stringify({
  number: issue.number,
  title: issue.title,
  author: issue.user?.login,
  state: issue.state,
  created_at: issue.created_at,
  labels: labels(issue.labels),
  body: issue.body ?? '',
}, null, 2))

// Other issues' bodies are kept only when a maintainer or listed author wrote them, so
// anyone else's text reaches Claude only through a title.
const trusted = new Set([process.env.TRIAGE_MAINTAINER, ...String(process.env.TRIAGE_AUTHORS ?? '').split(/[\s,]+/)].filter(Boolean).map((a) => a.toLowerCase()))
const others = (await paginate(`/repos/${repo()}/issues?state=all&sort=created&direction=desc`, 3000))
  .filter((i) => !i.pull_request && i.number !== number)
  .map((i) => JSON.stringify({
    number: i.number,
    title: i.title,
    state: i.state,
    state_reason: i.state_reason,
    created_at: i.created_at,
    labels: labels(i.labels),
    body: trusted.has(i.user?.login?.toLowerCase()) ? (i.body ?? '').slice(0, BODY_CHARS) : '(not shown)',
  }))
writeFileSync(join(out, 'issues.jsonl'), others.join('\n') + '\n')
console.log(`Saved #${number} and ${others.length} other issues.`)
