import type { SourceLocation, Diagnostic } from './diagnostics.js'

export type TokenKind =
  | 'integer'
  | 'float'
  | 'string'
  | 'identifier'
  | 'keyword'
  | 'lparen'
  | 'rparen'
  | 'lbrace'
  | 'rbrace'
  | 'lbracket'
  | 'rbracket'
  | 'comma'
  | 'semi'
  | 'dot'
  | 'colon'
  | 'at'
  // Operators kept as raw text so the parser can disambiguate unary/binary/assignment.
  | 'op'
  | 'eof'

export interface Token {
  readonly kind: TokenKind
  readonly text: string
  readonly loc: SourceLocation
  /** For 'integer'/'float'/'string' tokens, the parsed value. */
  readonly value?: number | string
}

const KEYWORDS = new Set([
  // types (also valid as identifiers in cast expressions; parser disambiguates)
  'integer',
  'float',
  'string',
  'key',
  'vector',
  'rotation',
  'quaternion',
  'list',
  // control flow + structure
  'default',
  'state',
  'if',
  'else',
  'while',
  'do',
  'for',
  'return',
  'jump',
  'print',
  // reserved, never valid as a name
  'event',
])

const PUNCT_MAP: Record<string, TokenKind> = {
  '(': 'lparen',
  ')': 'rparen',
  '{': 'lbrace',
  '}': 'rbrace',
  '[': 'lbracket',
  ']': 'rbracket',
  ',': 'comma',
  ';': 'semi',
  '.': 'dot',
  ':': 'colon',
  '@': 'at',
}

// Multi-char operators recognised early; single-char fall back to 'op'.
const MULTI_OPS = [
  '<<=',
  '>>=',
  '<<',
  '>>',
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
] as const

const SINGLE_OPS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^', '~'])

export function lex(
  source: string,
  filename: string,
): { tokens: Token[]; diagnostics: Diagnostic[] } {
  const tokens: Token[] = []
  const diagnostics: Diagnostic[] = []
  let i = 0
  let line = 1
  let col = 1

  function loc(): SourceLocation {
    return { line, col, offset: i }
  }

  function advance(n = 1): void {
    for (let k = 0; k < n; k++) {
      const ch = source[i++]
      if (ch === '\n') {
        line++
        col = 1
      } else {
        col++
      }
    }
  }

  function pushErr(message: string, at: SourceLocation): void {
    diagnostics.push({ severity: 'error', message, filename, loc: at })
  }

  function readWhile(pred: (c: string) => boolean): string {
    let out = ''
    while (i < source.length && pred(source[i]!)) {
      out += source[i]
      advance()
    }
    return out
  }

  while (i < source.length) {
    const ch = source[i]!
    const start = loc()

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance()
      continue
    }

    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') advance()
      continue
    }

    if (ch === '/' && source[i + 1] === '*') {
      advance(2)
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        advance()
      }
      if (i >= source.length) {
        pushErr('unterminated block comment', start)
      } else {
        advance(2)
      }
      continue
    }

    // SL turns \n into newline, and \t or a typed tab into four spaces; L"..." keeps the opening quote.
    if (ch === '"' || (ch === 'L' && source[i + 1] === '"')) {
      let value = ''
      if (ch === 'L') {
        advance()
        value = '"'
      }
      advance()
      while (i < source.length && source[i] !== '"') {
        const c = source[i]!
        if (c === '\\') {
          advance()
          const esc = source[i]
          if (esc === undefined) break
          if (esc === 'n') value += '\n'
          else if (esc === 't' || esc === '\t') value += '    '
          else value += esc
          advance()
        } else {
          value += c === '\t' ? '    ' : c
          advance()
        }
      }
      if (i >= source.length) {
        pushErr('unterminated string literal', start)
      } else {
        advance()
      }
      tokens.push({
        kind: 'string',
        text: source.slice(start.offset, i),
        loc: start,
        value,
      })
      continue
    }

    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1] ?? ''))) {
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        let s = `${ch}${source[i + 1]}`
        advance(2)
        const digits = readWhile((c) => /[0-9a-fA-F]/.test(c))
        s += digits
        // Emit 0 on bare 0x so downstream code never sees NaN.
        if (!digits) {
          pushErr('malformed hex literal — expected at least one hex digit after 0x', start)
          tokens.push({ kind: 'integer', text: s, loc: start, value: 0 })
        } else {
          tokens.push({ kind: 'integer', text: s, loc: start, value: integerValue(s) })
        }
        continue
      }
      let isFloat = false
      let s = readWhile(isDigit)
      if (source[i] === '.') {
        isFloat = true
        s += '.'
        advance()
        s += readWhile(isDigit)
      }
      // Require a following digit before treating 'e'/'E' as an exponent (`1e;` is int + ident).
      if (source[i] === 'e' || source[i] === 'E') {
        let j = i + 1
        if (source[j] === '+' || source[j] === '-') j++
        if (j < source.length && isDigit(source[j]!)) {
          isFloat = true
          s += source[i]
          advance()
          if (source[i] === '+' || source[i] === '-') {
            s += source[i]
            advance()
          }
          s += readWhile(isDigit)
        }
      }
      // Suffix 'f'/'F' only applies to floats with a decimal point (`1e5f` stays float + ident).
      let text = s
      if (s.includes('.') && (source[i] === 'f' || source[i] === 'F')) {
        text += source[i]
        advance()
      }
      tokens.push({
        kind: isFloat ? 'float' : 'integer',
        text,
        loc: start,
        value: isFloat ? Math.fround(Number.parseFloat(s)) : integerValue(s),
      })
      continue
    }

    if (isIdStart(ch)) {
      const s = readWhile(isIdCont)
      const kind: TokenKind = KEYWORDS.has(s) ? 'keyword' : 'identifier'
      tokens.push({ kind, text: s, loc: start })
      continue
    }

    if (PUNCT_MAP[ch]) {
      tokens.push({ kind: PUNCT_MAP[ch], text: ch, loc: start })
      advance()
      continue
    }

    const multi = MULTI_OPS.find((op) => source.startsWith(op, i))
    if (multi) {
      tokens.push({ kind: 'op', text: multi, loc: start })
      advance(multi.length)
      continue
    }
    if (SINGLE_OPS.has(ch)) {
      tokens.push({ kind: 'op', text: ch, loc: start })
      advance()
      continue
    }

    // SLua's lexer skips a character it doesn't know; warn rather than fail.
    diagnostics.push({ severity: 'warning', message: `ignored unexpected character '${ch}'`, filename, loc: start })
    advance()
  }

  tokens.push({ kind: 'eof', text: '', loc: loc() })
  return { tokens, diagnostics }
}

// Second Life reads an integer literal above 0xFFFFFFFF as -1 and wraps
// smaller ones to a signed 32-bit value. `digits` is decimal or `0x` hex.
function integerValue(digits: string): number {
  const n = BigInt(digits)
  return n > 0xffffffffn ? -1 : Number(BigInt.asIntN(32, n))
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}
function isIdStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
}
function isIdCont(ch: string): boolean {
  return isIdStart(ch) || isDigit(ch)
}
