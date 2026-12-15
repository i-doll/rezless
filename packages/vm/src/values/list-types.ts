import type { LslType, LslValue, Rotation, Vector } from './types.js'
import { toFloat32 } from './types.js'
import { boxedArray, boxedMap } from './nan.js'
import type { WrittenConstant } from '../rule-lists.js'

/**
 * LSL list elements keep their own type, but list values here are plain JS
 * arrays, so a key and a string with the same text (or an integer and a
 * float with the same value) look identical. This side table records the
 * element types of lists the script and the builtins build. Lists from
 * elsewhere (test inputs, mocks) have no entry, and their element types are
 * unknown.
 */
const elementTypes = new WeakMap<ReadonlyArray<LslValue>, ReadonlyArray<LslType | undefined>>()

/**
 * Build a list whose elements have the given LSL types. A list element is a
 * runtime error, as in SL, where `[x]` with a list `x` compiles but halts.
 */
export function typedList(
  values: LslValue[],
  types: ReadonlyArray<LslType | undefined>,
): ReadonlyArray<LslValue> {
  if (types.includes('list')) throw new Error('Lists may not contain lists')
  if (types.some((t) => t !== undefined)) elementTypes.set(values, types)
  return values
}

/**
 * Build a list from values the script computed: like `typedList`, but a
 * float element, which may be a double temporary, is stored as float32.
 */
export function scriptList(
  values: LslValue[],
  types: ReadonlyArray<LslType | undefined>,
): ReadonlyArray<LslValue> {
  return typedList(boxedMap(values, (v, i) => (types[i] === 'float' ? toFloat32(v as number) : v)), types)
}

/** The recorded element types of `list`, or undefined if none were recorded. */
export function listElementTypes(list: ReadonlyArray<LslValue>): ReadonlyArray<LslType | undefined> | undefined {
  return elementTypes.get(list)
}

/** Build a list whose elements all have the same LSL type. */
export function uniformList(values: LslValue[], type: LslType): ReadonlyArray<LslValue> {
  return typedList(values, values.map(() => type))
}

/** The recorded LSL type of `list[index]`, or undefined if unknown. */
export function listElementType(list: ReadonlyArray<LslValue>, index: number): LslType | undefined {
  return elementTypes.get(list)?.[index]
}

/** What an element of a list from an SLua script was in Lua, where LSL's type doesn't say. */
export type LuaKind = 'number' | 'boolean' | undefined

/**
 * Lists an SLua script passed. A Lua number arrives as an LSL integer or
 * float and a boolean as an integer, but SLua still tells them apart.
 */
const luaKinds = new WeakMap<ReadonlyArray<LslValue>, ReadonlyArray<LuaKind>>()

/** Record what the elements of a list an SLua script passed were in Lua. */
export function markLuaList(list: ReadonlyArray<LslValue>, kinds: ReadonlyArray<LuaKind>): ReadonlyArray<LslValue> {
  luaKinds.set(list, kinds)
  return list
}

/**
 * `list` as the functions that hand an SLua list back read it: every Lua
 * number, whole or not, as a 32-bit float. Other lists come back as they are.
 */
export function luaNumbersAsFloats(list: ReadonlyArray<LslValue>): ReadonlyArray<LslValue> {
  const kinds = luaKinds.get(list)
  if (!kinds) return list
  const values = boxedMap(list, (v, i) => (kinds[i] === 'number' ? toFloat32(v as number) : v))
  const types = values.map((_, i) => (kinds[i] === 'number' ? 'float' : listElementType(list, i)))
  return markLuaList(typedList(values, types), kinds)
}

/** What `list[index]` was in Lua: a number, a boolean, or neither (or `list` isn't from SLua). */
export function luaKind(list: ReadonlyArray<LslValue>, index: number): LuaKind {
  return luaKinds.get(list)?.[index]
}

/** What SLua's `ll` hands back for an element of a list result, where LSL's type doesn't say. */
export type LuaResultKind = 'boolean' | 'uuid' | 'string' | undefined

const luaResultKinds = new WeakMap<ReadonlyArray<LslValue>, ReadonlyArray<LuaResultKind>>()

/**
 * Record which elements of a list a builtin returns reach an SLua script
 * as a boolean (an LSL integer that is TRUE or FALSE), as a uuid (an LSL
 * string that names an asset by key) or as a string (an LSL key that holds
 * an item's name).
 */
export function markLuaResult(list: ReadonlyArray<LslValue>, kinds: ReadonlyArray<LuaResultKind>): ReadonlyArray<LslValue> {
  if (kinds.some((k) => k !== undefined)) luaResultKinds.set(list, kinds)
  return list
}

/** What `list[index]` of a builtin's result is in SLua, if not what its LSL type says. */
export function luaResultKind(list: ReadonlyArray<LslValue>, index: number): LuaResultKind {
  return luaResultKinds.get(list)?.[index]
}

/** Type of `list[index]` as a rule or selector reads it (alias of `listElementType`). */
export const ruleElementType = listElementType

/**
 * Which elements of a list are texts that a global's list started with. Second Life counts such a text once, in however
 * many lists it stands. A list made by adding, cutting, inserting or replacing elements has the same texts, one made by
 * sorting or shuffling has copies, and a text the script writes out again is another one.
 */
const startingTexts = new WeakMap<ReadonlyArray<LslValue>, ReadonlyArray<boolean>>()

function setStartingTexts(list: ReadonlyArray<LslValue>, texts: ReadonlyArray<boolean> | undefined): void {
  if (texts?.includes(true)) startingTexts.set(list, texts)
}

/** Record that a global starts with `list`. */
export function markStartingTexts(list: ReadonlyArray<LslValue>): void {
  const types = elementTypes.get(list)
  setStartingTexts(list, list.map((v, i) => typeof v === 'string' && types?.[i] !== 'key'))
}

/** Which elements of `list` are texts that a global's list started with, or undefined if none are. */
export function startingTextsOf(list: ReadonlyArray<LslValue>): ReadonlyArray<boolean> | undefined {
  return startingTexts.get(list)
}

/**
 * Which elements of a list the script wrote as the name of a constant, and on which line. Kept only for scripts that
 * check their rule lists, and carried wherever the element goes when lists are added, cut or copied.
 */
const writtenConstants = new WeakMap<ReadonlyArray<LslValue>, ReadonlyArray<WrittenConstant | undefined>>()

/** Record which elements of `list` the script wrote as the name of a constant. */
export function markWrittenConstants(list: ReadonlyArray<LslValue>, constants: ReadonlyArray<WrittenConstant | undefined>): void {
  if (constants.some((c) => c !== undefined)) writtenConstants.set(list, constants)
}

/** Which elements of `list` the script wrote as the name of a constant, or undefined if none are known. */
export function writtenConstantsOf(list: ReadonlyArray<LslValue>): ReadonlyArray<WrittenConstant | undefined> | undefined {
  return writtenConstants.get(list)
}

/** Record on `list` the constants written for the elements of `src` it was made from, `src[indexes[i]]` being `list[i]`. */
export function pickWrittenConstants(list: ReadonlyArray<LslValue>, src: ReadonlyArray<LslValue>, indexes: ReadonlyArray<number>): void {
  const constants = writtenConstants.get(src)
  if (constants) markWrittenConstants(list, indexes.map((i) => constants[i]))
}

/** How many elements a list has room for in Second Life, where that is known. */
const rooms = new WeakMap<ReadonlyArray<LslValue>, number>()

/** Record that `list` has room for `room` elements. */
export function setListRoom(list: ReadonlyArray<LslValue>, room: number): void {
  rooms.set(list, room)
}

/** How many elements `list` has room for, as far as is known. */
export function listRoom(list: ReadonlyArray<LslValue>): number {
  return rooms.get(list) ?? list.length
}

/** `list.slice(start, end)`, keeping element types and starting texts. */
export function sliceList(list: ReadonlyArray<LslValue>, start: number, end?: number): ReadonlyArray<LslValue> {
  const types = elementTypes.get(list)
  const slice = typedList(list.slice(start, end), types ? types.slice(start, end) : [])
  setStartingTexts(slice, startingTexts.get(list)?.slice(start, end))
  const constants = writtenConstants.get(list)
  if (constants) markWrittenConstants(slice, constants.slice(start, end))
  return slice
}

/** Concatenate lists, keeping element types and starting texts. */
export function concatLists(...lists: ReadonlyArray<LslValue>[]): ReadonlyArray<LslValue> {
  const values = boxedArray<LslValue>()
  const types: (LslType | undefined)[] = []
  for (const list of lists) {
    const t = elementTypes.get(list)
    for (let i = 0; i < list.length; i++) {
      values.push(list[i]!)
      types.push(t?.[i])
    }
  }
  const all = typedList(values, types)
  if (lists.some((list) => startingTexts.has(list))) {
    setStartingTexts(all, lists.flatMap((list) => startingTexts.get(list) ?? list.map(() => false)))
  }
  if (lists.some((list) => writtenConstants.has(list))) {
    markWrittenConstants(all, lists.flatMap((list) => writtenConstants.get(list) ?? list.map(() => undefined)))
  }
  return all
}

/**
 * `value` as the script's own, so that nothing a test or a mock does to its array or object afterwards reaches the
 * script: a list is new, and so is a vector or a rotation, on its own or in the list.
 */
export function ownValue(value: LslValue): LslValue {
  return Array.isArray(value) ? newList(value) : ownObject(value)
}

/** A list of its own with the elements of `list` and their types. Its texts are copies. */
export function newList(list: ReadonlyArray<LslValue>): ReadonlyArray<LslValue> {
  const copy = typedList(boxedMap(list, ownObject), elementTypes.get(list) ?? [])
  const constants = writtenConstants.get(list)
  if (constants) writtenConstants.set(copy, constants)
  return copy
}

/**
 * A list that a library function made, with vectors and rotations of its own. It may hold one that a prim's or the
 * world's record holds, and a later change to that record mustn't reach the script. The copy keeps what this file
 * records for the list, its texts included. Any other value comes back as it is.
 */
export function withOwnObjects(value: LslValue): LslValue {
  if (!Array.isArray(value) || !value.some(isObject)) return value
  const copy = typedList(boxedMap(value, ownObject), elementTypes.get(value) ?? [])
  for (const records of [luaKinds, luaResultKinds, startingTexts, rooms, writtenConstants] as WeakMap<ReadonlyArray<LslValue>, unknown>[]) {
    if (records.has(value)) records.set(copy, records.get(value))
  }
  return copy
}

const isObject = (value: LslValue): value is Vector | Rotation =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A copy of a vector or rotation. Spreading it keeps a NaN's sign, which structuredClone would drop. */
function ownObject(value: LslValue): LslValue {
  return isObject(value) ? { ...value } : value
}
