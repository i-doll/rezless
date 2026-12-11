import {request, result} from '@githubnext/projections-sdk/extractor'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

const SPECS = 'packages/vm/src/generated/functions.ts'
const BUILTINS = 'packages/vm/src/builtins/'

if (!request.subjectExists(SPECS)) result({entities: {}})
else {
  const read = path => readFileSync(join(request.root, path), 'utf8')

  const specs = new Map()
  for (const m of read(SPECS).matchAll(/^ {2}"(ll\w+)": \{ name: "\w+", returnType: "(\w+)", delay: ([\d.]+), status: "(\w+)"/gm))
    specs.set(m[1], {returnType: m[2], delay: Number(m[3]), status: m[4]})

  const owner = new Map()
  const modules = request.files()
    .filter(f => f.startsWith(BUILTINS) && /^[\w-]+\.ts$/.test(f.slice(BUILTINS.length)) && f !== `${BUILTINS}index.ts`)
    .sort()
  const list = s => s.split(',').map(n => n.trim().split(/\s+as\s+/).pop())
  const register = (name, file) => {
    if (!specs.has(name)) return
    if (owner.has(name) && owner.get(name) !== file) throw new Error(`${name} is registered from ${owner.get(name)} and ${file}`)
    owner.set(name, file)
  }

  // Older revisions name each builtin in index.ts imports; newer ones register every ll* export of each module.
  const index = `${BUILTINS}index.ts`
  const imports = request.files().includes(index)
    ? [...read(index).matchAll(/^import \{([^}]+)\} from '\.\/([\w-]+)\.js'/gm)]
    : []
  if (imports.some(m => /\bll[A-Z]/.test(m[1]))) {
    for (const [, names, mod] of imports) for (const name of list(names)) register(name, `${BUILTINS}${mod}.ts`)
  } else {
    for (const file of modules) {
      const source = read(file)
      const names = [
        ...[...source.matchAll(/^export (?:async )?(?:function|const|let) (ll\w+)/gm)].map(m => m[1]),
        ...[...source.matchAll(/^export const \[([^\]]+)\]/gm)].flatMap(m => list(m[1])),
        ...[...source.matchAll(/^export \{([^}]+)\} from/gm)].flatMap(m => list(m[1])),
      ]
      for (const name of names) register(name, file)
    }
  }

  const entities = {}
  for (const [name, spec] of specs) {
    const file = owner.get(name)
    entities[`fn:${name}`] = {
      kind: 'function',
      label: name,
      data: {module: file ? file.slice(BUILTINS.length) : null, ...spec},
      evidence: [{kind: 'file', source: file ?? SPECS}],
    }
  }

  result({schema: 'graph/v0', entities, relationships: []})
}
