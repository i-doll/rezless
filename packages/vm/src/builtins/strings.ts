import type { BuiltinImpl } from '../runtime.js'
import { decodeUtf8Lenient } from './base64.js'
import { num, str } from './helpers.js'
import { monoToLower, monoToUpper } from '../values/mono-case.js'
import { STRING_TRIM_HEAD, STRING_TRIM_TAIL } from '../generated/constants.js'

export const llStringLength: BuiltinImpl = (_ctx, args) => [...str(args[0])].length

export const llSubStringIndex: BuiltinImpl = (_ctx, args) => {
  const src = str(args[0])
  const idx = src.indexOf(str(args[1]))
  // Spread counts code points. `slice` returns a string, so this is not an array copy.
  // oxlint-disable-next-line no-useless-spread
  return idx < 0 ? -1 : [...src.slice(0, idx)].length
}

export const llGetSubString: BuiltinImpl = (_ctx, args) =>
  sliceString(str(args[0]), num(args[1]), num(args[2]), false)

export const llDeleteSubString: BuiltinImpl = (_ctx, args) =>
  sliceString(str(args[0]), num(args[1]), num(args[2]), true)

export const llInsertString: BuiltinImpl = (_ctx, args) => {
  const chars = [...str(args[0])]
  const safe = Math.min(Math.max(num(args[1]), 0), chars.length)
  return chars.slice(0, safe).join('') + str(args[2]) + chars.slice(safe).join('')
}

export const llStringTrim: BuiltinImpl = (_ctx, args) => {
  let s = str(args[0])
  const flags = num(args[1])
  if (flags & STRING_TRIM_HEAD) s = s.replace(/^[\t\n\v\f\r ]+/, '')
  if (flags & STRING_TRIM_TAIL) s = s.replace(/[\t\n\v\f\r ]+$/, '')
  return s
}

export const llToLower: BuiltinImpl = (_ctx, args) => monoToLower(str(args[0]))
export const llToUpper: BuiltinImpl = (_ctx, args) => monoToUpper(str(args[0]))

export const llReplaceSubString: BuiltinImpl = (_ctx, args) => {
  const src = str(args[0]), pattern = str(args[1]), replacement = str(args[2]), count = num(args[3])
  if (!pattern) return src
  if (count === 0) return src.split(pattern).join(replacement)
  if (count > 0) {
    let remaining = count, result = '', rest = src
    while (remaining-- > 0) {
      const idx = rest.indexOf(pattern)
      if (idx < 0) break
      result += rest.slice(0, idx) + replacement
      rest = rest.slice(idx + pattern.length)
    }
    return result + rest
  }
  let n = -count, result = src
  while (n-- > 0) {
    const idx = result.lastIndexOf(pattern)
    if (idx < 0) break
    result = result.slice(0, idx) + replacement + result.slice(idx + pattern.length)
  }
  return result
}

export const llEscapeURL: BuiltinImpl = (_ctx, args) => {
  let out = ''
  for (const byte of Buffer.from(str(args[0]), 'utf8')) {
    const isAlnum = (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)
    out += isAlnum ? String.fromCharCode(byte) : '%' + byte.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

export const llUnescapeURL: BuiltinImpl = (_ctx, args) => {
  const src = str(args[0])
  const bytes: number[] = []
  let i = 0
  while (i < src.length) {
    if (src[i] !== '%') {
      bytes.push(...Buffer.from(String.fromCodePoint(src.codePointAt(i)!), 'utf8'))
      i += src.codePointAt(i)! > 0xffff ? 2 : 1
      continue
    }
    if (i + 2 >= src.length) break
    const hex = src.slice(i + 1, i + 3)
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) return ''
    bytes.push(parseInt(hex, 16))
    i += 3
  }
  const nul = bytes.indexOf(0)
  return decodeUtf8Lenient(Uint8Array.from(nul < 0 ? bytes : bytes.slice(0, nul)))
}

function resolveIndex(i: number, length: number): number {
  return i < 0 ? length + i : i
}

function sliceString(src: string, start: number, end: number, remove: boolean): string {
  const chars = [...src]
  const len = chars.length
  const a = resolveIndex(start, len)
  const b = resolveIndex(end, len)
  const b1 = Math.max(b + 1, 0)
  if (!remove) {
    return a <= b
      ? chars.slice(Math.max(a, 0), b1).join('')
      : chars.slice(0, b1).join('') + chars.slice(Math.min(a, len)).join('')
  }
  return a <= b
    ? chars.slice(0, Math.max(a, 0)).join('') + chars.slice(b1).join('')
    : chars.slice(b1, Math.min(a, len)).join('')
}

export const llOrd: BuiltinImpl = (_ctx, args) => {
  const chars = [...str(args[0])]
  return chars[resolveIndex(num(args[1]), chars.length)]?.codePointAt(0) ?? 0
}

export const llChar: BuiltinImpl = (_ctx, args) => {
  const code = num(args[0])
  if (code === 0) return ''
  if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
  return String.fromCodePoint(code)
}

export const llHash: BuiltinImpl = (_ctx, args) => {
  let h = 0
  for (const ch of str(args[0])) h = (Math.imul(h, 65599) + ch.codePointAt(0)!) | 0
  return h
}
