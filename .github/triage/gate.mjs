// Decides whether this event starts a triage run, and for which issue.
import { api, event, paginate, repo, setOutput } from './github.mjs'
import { decideStart, parseList } from './lib.mjs'

const eventName = process.env.GITHUB_EVENT_NAME
const payload = event()
const authors = parseList(process.env.TRIAGE_AUTHORS)
const maintainer = process.env.TRIAGE_MAINTAINER
if (!maintainer) throw new Error('TRIAGE_MAINTAINER is not set')

let issueEvents = []
if (eventName === 'issues' && payload.action === 'labeled' && Number.isInteger(payload.issue?.number)) {
  issueEvents = await paginate(`/repos/${repo()}/issues/${payload.issue.number}/events`, 1000)
}

const decision = decideStart({ eventName, payload, issueEvents, authors, maintainer })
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
