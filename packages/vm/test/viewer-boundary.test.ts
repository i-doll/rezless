import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'
import { describe, expect, it } from 'vitest'

const src = fileURLToPath(new URL('../src/', import.meta.url))

function fromSrc(path: string) {
  return relative(src, path).replaceAll(sep, '/')
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

// Under verbatimModuleSyntax the compiler erases only `import type` and `export type`.
function runtimeSpecifiers(source: string) {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = node.arguments
      if (specifier && ts.isStringLiteralLike(specifier)) found.push(specifier.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true))
  return found
}

function runtimeImports(file: string) {
  return runtimeSpecifiers(readFileSync(file, 'utf8'))
    .filter(s => s.startsWith('.')).map(s => resolve(dirname(file), s))
}

describe('viewer boundary', () => {
  it('keeps runtime imports from rlv/ out of the core', () => {
    const offenders = sourceFiles(src)
      .map(fromSrc)
      .filter(file => !file.startsWith('rlv/') && file !== 'index.ts')
      .flatMap(file => runtimeImports(join(src, file)).map(fromSrc)
        .filter(target => target.startsWith('rlv/'))
        .map(target => `${file} -> ${target}`))
    expect(offenders).toEqual([])
  })

  it('counts the imports the compiler keeps and skips the ones it erases', () => {
    expect(runtimeSpecifiers(`import type { A } from './rlv/a.js'
export type { B } from './rlv/b.js'
export interface Options { readonly c: import('./rlv/c.js').C }
export type Id = string
import { type D } from './rlv/d.js'
export { type E } from './rlv/e.js'
const glob = '/*'
import {
  f, // don't route it
} from './rlv/f.js'
import './rlv/g.js'
export * from './rlv/h.js'
export const i = () => import(\`./rlv/i.js\`)
f()`)).toEqual(['./rlv/d.js', './rlv/e.js', './rlv/f.js', './rlv/g.js', './rlv/h.js', './rlv/i.js'])
  })

  it('connects the RLV viewer when the package loads', () => {
    const imports = runtimeImports(join(src, 'index.ts')).map(fromSrc)
    expect(imports).toContain('rlv/connect.js')
  })
})
