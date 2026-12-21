import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const rlv = join(src, 'rlv')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

// verbatimModuleSyntax keeps `import { type X }` as a runtime import, so only the keyword form is type-only.
function runtimeSpecifiers(source: string) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\w])\/\/.*$/gm, '$1')
  const found: string[] = []
  const statements = /^\s*(?:import(?!\s*\()|export)(\s+type\b)?[^;'"]*?(?:from\s*)?['"]([^'"]+)['"]/gm
  for (const [, type, specifier] of code.matchAll(statements)) if (!type) found.push(specifier!)
  const dynamic = /\bimport\(\s*['"]([^'"]+)['"]\s*\)(?!\s*\.\s*(?!then\b|catch\b|finally\b)\w)/g
  for (const [, specifier] of code.matchAll(dynamic)) found.push(specifier!)
  return found
}

function runtimeImports(file: string) {
  return runtimeSpecifiers(readFileSync(file, 'utf8'))
    .filter(s => s.startsWith('.')).map(s => resolve(dirname(file), s))
}

describe('viewer boundary', () => {
  it('keeps runtime imports from rlv/ out of the core', () => {
    const offenders = sourceFiles(src)
      .filter(file => !file.startsWith(rlv + '/') && relative(src, file) !== 'index.ts')
      .flatMap(file => runtimeImports(file)
        .filter(target => target.startsWith(rlv + '/'))
        .map(target => `${relative(src, file)} -> ${relative(src, target)}`))
    expect(offenders).toEqual([])
  })

  it('finds runtime imports the way the compiler emits them', () => {
    expect(runtimeSpecifiers(`import type { A } from './a.js'
export type { B } from './b.js'
import { type C } from './c.js'
export { type D } from './d.js'
import {
  e, // don't route it
} from './e.js'
import './f.js'
export * from './g.js'
type H = import('./h.js').H
const i = await import('./i.js')
import('./j.js').then(() => {})`)).toEqual(['./c.js', './d.js', './e.js', './f.js', './g.js', './i.js', './j.js'])
  })

  it('connects the RLV viewer when the package loads', () => {
    const imports = runtimeImports(join(src, 'index.ts')).map(target => relative(src, target))
    expect(imports).toContain('rlv/connect.js')
  })
})
