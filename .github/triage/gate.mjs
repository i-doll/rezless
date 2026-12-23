// Decides whether this event starts a triage run, and for which issue.
import { api, event, paginate, repo, setOutput } from './github.mjs'
import { decideStart, parseList, settingsProblem } from './lib.mjs'

const maintainer = process.env.TRIAGE_MAINTAINER
const problem = settingsProblem({ maintainer, model: process.env.TRIAGE_MODEL })
if (problem) {
  console.log(`Stopped: ${problem}.`)
  process.exit(1)
}
const eventName = process.env.GITHUB_EVENT_NAME
const payload = event()
const authors = parseList(process.env.TRIAGE_AUTHORS)

const dailyLimit = Number(process.env.TRIAGE_DAILY_LIMIT)
if (!(dailyLimit >= 0)) throw new Error('TRIAGE_DAILY_LIMIT is not a number')

let issueEvents = []
let authorIssues = []
if (eventName === 'issues' && payload.action === 'labeled' && Number.isInteger(payload.issue?.number)) {
  issueEvents = await paginate(`/repos/${repo()}/issues/${payload.issue.number}/events`, 1000)
}
const author = payload.issue?.user?.login
if (eventName === 'issues' && payload.action === 'opened' && typeof author === 'string' && authors.some((a) => a.toLowerCase() === author.toLowerCase())) {
  authorIssues = await api(`/repos/${repo()}/issues?creator=${encodeURIComponent(author)}&state=all&sort=created&direction=desc&per_page=100`)
}

const decision = decideStart({ eventName, payload, issueEvents, authorIssues, authors, maintainer, dailyLimit })
if (decision.run && eventName === 'workflow_dispatch') {
  const issue = await api(`/repos/${repo()}/issues/${decision.issue}`)
  if (issue.pull_request) Object.assign(decision, { run: false, reason: 'that number is a pull request' })
}

console.log(`${decision.run ? 'Triage' : 'No triage'}: ${decision.reason}.`)
setOutput('run', decision.run)
if (decision.run) {
  setOutput('issue', decision.issue)
  setOutput('post', decision.post)
  setOutput('mode', decision.mode)
}
