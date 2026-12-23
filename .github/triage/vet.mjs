// Runs in the investigate job after Claude, with no AI. Reads Claude's answer from the session
// file, so the raw answer never leaves this job: the post job gets the answer only when it may
// be posted, and otherwise only the word "blocked".
import { readFileSync } from 'node:fs'
import { setOutput } from './github.mjs'
import { NO_BLOCK_LIST, PERSON_HAS_TO_LOOK, finalAnswer, parseTranscript, plan } from './lib.mjs'

const schema = JSON.parse(readFileSync(new URL('schema.json', import.meta.url), 'utf8'))
let raw = ''
try {
  raw = finalAnswer(parseTranscript(readFileSync(process.env.TRIAGE_TRANSCRIPT, 'utf8')))
} catch {
  raw = ''
}

const p = plan({ schema, raw, current: [], mode: 'retriage', blockList: process.env.TRIAGE_BLOCKED_TEXT })
if (p.failed) {
  console.log(p.log === NO_BLOCK_LIST ? NO_BLOCK_LIST : 'Nothing was posted: the answer was missing or malformed.')
  process.exit(1)
}
if (p.action === 'post') {
  console.log('The answer may be posted.')
  setOutput('verdict', 'post')
  setOutput('result', JSON.stringify(p.result))
} else {
  console.log(PERSON_HAS_TO_LOOK)
  setOutput('verdict', 'blocked')
}
