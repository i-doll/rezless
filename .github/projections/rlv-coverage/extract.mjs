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

  for (const line of readFileSync(join(request.root, DOC), 'utf8').split('\n')) {
    const cells = line.split(' | ')
    if (!line.startsWith('| [') || cells.length < 5) continue
    const contract = cells[0].match(/^\| \[([^\]]+)\]/)[1]
    const profileText = cells[1].trim()
    const profile = PROFILES.find(p => profileText.startsWith(p.prefix))
    if (!profile) throw new Error(`Unknown profile in ${DOC}: ${profileText}`)
    const form = decode(cells[2])
    const comparison = cells[4].trim()

    const id = `form:${contract}:${form}`
    const entity = entities[id] ??= {
      kind: 'form',
      label: form,
      data: {contract, kokua: null, rlva: null, comparison},
      evidence: [{kind: 'file', source: DOC}],
    }
    if (entity.data[profile.id] !== null) throw new Error(`Duplicate RLV form row: ${profile.id} ${id}`)
    entity.data[profile.id] = cells[3].trim()
    if (entity.data.comparison !== comparison) entity.data.comparison = `${entity.data.comparison}; ${comparison}`
  }

  result({schema: 'graph/v0', entities, relationships: []})
}
