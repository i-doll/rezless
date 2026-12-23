// Saves the issue being triaged, its earlier comments, and a list of the repository's other
// issues, as data files for Claude to read. Issue text is never put into the prompt, a shell
// command or the log.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, event, graphql, paginate, repo } from './github.mjs'
import { commentsData, parseList } from './lib.mjs'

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

const maintainer = process.env.TRIAGE_MAINTAINER
const authors = parseList(process.env.TRIAGE_AUTHORS)

// GraphQL, because only it says whether a comment is hidden. Read from the newest back, so
// the newest are there even when an issue has more comments than are read.
const COMMENTS = `query($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      comments(last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { isMinimized createdAt body author { login __typename } editor { login __typename } }
      }
    }
  }
}`
const [owner, name] = repo().split('/')
let nodes = []
let before = null
let complete = false
for (let page = 0; page < 5; page++) {
  const comments = (await graphql(COMMENTS, { owner, name, number, before })).repository?.issue?.comments
  if (!comments || !Array.isArray(comments.nodes)) throw new Error(`could not read the comments of #${number}`)
  nodes = [...comments.nodes, ...nodes]
  if (!comments.pageInfo?.hasPreviousPage) {
    complete = true
    break
  }
  before = comments.pageInfo.startCursor
  if (typeof before !== 'string' || !before) throw new Error(`could not page through the comments of #${number}`)
}
const comments = commentsData({ nodes, complete, maintainer, authors, reporter: issue.user?.login })
writeFileSync(join(out, 'comments.json'), JSON.stringify(comments, null, 2))

// Other issues' bodies are kept only when a maintainer or listed author wrote them, so
// anyone else's text reaches Claude only through a title.
const trusted = new Set([maintainer, ...authors].filter(Boolean).map((a) => a.toLowerCase()))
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
console.log(`Saved #${number} with ${comments.comments.length} of its comments, and ${others.length} other issues.`)
