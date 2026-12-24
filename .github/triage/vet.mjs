// Runs in the investigate job after Claude, with no AI. Reads Claude's answer from the session
// file, so the raw answer never leaves this job: the post job gets the answer only when it may
// be posted, and otherwise only the word "blocked", fixed reason codes and entry numbers.
import { readFileSync } from 'node:fs'
import { setOutput, summary } from './github.mjs'
import { NO_BLOCK_LIST, finalAnswer, parseTranscript, plan, planWithheld } from './lib.mjs'

const schema = JSON.parse(readFileSync(new URL('schema.json', import.meta.url), 'utf8'))
let messages = []
try {
  messages = parseTranscript(readFileSync(process.env.TRIAGE_TRANSCRIPT, 'utf8'))
} catch {
  messages = []
}
const second = messages.filter((m) => m?.type === 'result')[1]
// Claude was asked to correct an answer that was already withheld, and no corrected answer came.
const unanswered = process.env.TRIAGE_CORRECTED === 'true' && !finalAnswer([second])
const p = unanswered
  ? planWithheld({ current: [], mode: 'retriage', reasons: ['stopped'] })
  : plan({ schema, raw: finalAnswer(messages), current: [], mode: 'retriage', blockList: process.env.TRIAGE_BLOCKED_TEXT })
if (p.failed) {
  console.log(p.log === NO_BLOCK_LIST ? NO_BLOCK_LIST : 'Nothing was posted: the answer was missing or malformed.')
  process.exit(1)
}
if (p.action === 'post') {
  console.log('The answer may be posted.')
  setOutput('verdict', 'post')
  setOutput('result', JSON.stringify(p.result))
} else {
  // p.log names the reasons in fixed words, with entry numbers and the list's own entries.
  console.log(p.log)
  summary(p.log)
  setOutput('verdict', 'blocked')
  setOutput('reason', p.reasons.join(','))
}
