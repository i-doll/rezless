import {request, result} from '@githubnext/projections-sdk/extractor'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

const DOC = 'docs/rlv-coverage.md'
const PROFILES = [
  {id: 'kokua', prefix: 'Kokua RLV'},
  {id: 'rlva', prefix: 'Firestorm RLVa'},
]

const decode = s => s
  .replace(/<br>/g, ' ')
  .replace(/<\/?code>/g, '')
  .replace(/&#124;/g, '|')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&')
  .trim()

if (!request.subjectExists(DOC)) result({entities: {}, missingInputs: [DOC]})
else {
  const entities = {}
  const relationships = []
  const contains = (from, to) => relationships.push({id: `contains:${from}->${to}`, kind: 'contains', from, to})

  for (const line of readFileSync(join(request.root, DOC), 'utf8').split('\n')) {
    const cells = line.split(' | ')
    if (!line.startsWith('| [') || cells.length < 5) continue
    const contract = cells[0].match(/^\| \[([^\]]+)\]/)[1]
    const profileText = cells[1].trim()
    const profile = PROFILES.find(p => profileText.startsWith(p.prefix))
    if (!profile) throw new Error(`Unknown profile in ${DOC}: ${profileText}`)
    const form = decode(cells[2])
    const support = cells[3].trim()
    const comparison = cells[4].trim()

    const profileId = `profile:${profile.id}`
    entities[profileId] ??= {kind: 'profile', label: profileText, data: {}, evidence: [{kind: 'file', source: DOC}]}
    const contractId = `${profile.id}/contract:${contract}`
    if (!entities[contractId]) {
      entities[contractId] = {kind: 'contract', label: contract, data: {comparison}, evidence: [{kind: 'file', source: DOC}]}
      contains(profileId, contractId)
    }
    const formId = `${profile.id}/form:${contract}:${form}`
    if (entities[formId]) throw new Error(`Duplicate RLV form row: ${formId}`)
    entities[formId] = {kind: support, label: form, data: {value: 1, contract, profile: profile.id}, evidence: [{kind: 'file', source: DOC}]}
    contains(contractId, formId)
  }

  result({schema: 'treemap/v0', entities, relationships})
}
