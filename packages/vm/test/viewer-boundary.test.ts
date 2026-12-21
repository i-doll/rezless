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

function isTypeOnly(statement: string) {
  if (/^(import|export)\s+type\b/.test(statement)) return true
  const named = /^(?:import|export)\s*\{([^}]*)\}\s*from/.exec(statement)
  if (!named) return false
  const specifiers = named[1]!.split(',').map(s => s.trim()).filter(Boolean)
  return specifiers.length > 0 && specifiers.every(s => s.startsWith('type '))
}

function runtimeImports(file: string) {
  const text = readFileSync(file, 'utf8')
  const found: string[] = []
  const statements = /^\s*((?:import|export)\b[^;'"]*?(?:from\s*)?['"]([^'"]+)['"])/gm
  for (const [, statement, specifier] of text.matchAll(statements)) {
    if (!isTypeOnly(statement!.trim())) found.push(specifier!)
  }
  for (const [, specifier] of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(specifier!)
  return found.filter(s => s.startsWith('.')).map(s => resolve(dirname(file), s))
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

  it('connects the RLV viewer when the package loads', () => {
    const imports = runtimeImports(join(src, 'index.ts')).map(target => relative(src, target))
    expect(imports).toContain('rlv/connect.js')
  })
})
