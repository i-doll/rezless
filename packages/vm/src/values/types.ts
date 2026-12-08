/** LSL runtime value types (raw JS values paired with `LslType` in `EvalResult`). */

export type LslType =
  | 'integer'
  | 'float'
  | 'string'
  | 'key'
  | 'vector'
  | 'rotation'
  | 'list'
  | 'void'

export interface Vector {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface Rotation {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly s: number
}

export type LslValue =
  | number
  | string
  | Vector
  | Rotation
  | ReadonlyArray<LslValue>

export interface EvalResult {
  readonly value: LslValue
  readonly type: LslType
}

export const ZERO_VECTOR: Vector = Object.freeze({ x: 0, y: 0, z: 0 })
export const ZERO_ROTATION: Rotation = Object.freeze({ x: 0, y: 0, z: 0, s: 1 })
export const NULL_KEY = '00000000-0000-0000-0000-000000000000'

export function defaultValueFor(type: LslType): LslValue | undefined {
  switch (type) {
    case 'integer':
    case 'float': return 0
    case 'string': return ''
    case 'key': return NULL_KEY
    case 'vector': return ZERO_VECTOR
    case 'rotation': return ZERO_ROTATION
    case 'list': return []
    case 'void': return undefined
  }
}

export function defaultEvalFor(type: LslType): EvalResult {
  return { value: defaultValueFor(type) ?? 0, type }
}

/** Truncate a JS number to LSL's 32-bit signed integer semantics (NaN/Infinity → 0). */
export const toInt32 = (n: number): number => n | 0

const isTuple = (v: LslValue): v is Vector | Rotation =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && 'x' in v && 'y' in v && 'z' in v

export const isVector = (v: LslValue): v is Vector => isTuple(v) && !('s' in v)

export const isRotation = (v: LslValue): v is Rotation => isTuple(v) && 's' in v

/** Round a JS number to LSL's 32-bit float. A NaN is returned as it is, keeping its sign. */
export const toFloat32 = (n: number) => (n === n ? Math.fround(n) : n)

export function vec(x: number, y: number, z: number): Vector {
  return Object.freeze({ x: toFloat32(x), y: toFloat32(y), z: toFloat32(z) })
}

export function rot(x: number, y: number, z: number, s: number): Rotation {
  return Object.freeze({ x: toFloat32(x), y: toFloat32(y), z: toFloat32(z), s: toFloat32(s) })
}

/** Round a float, vector or rotation that was computed in doubles to 32-bit components. */
export function toFloat32Value(value: LslValue, type: LslType): LslValue {
  switch (type) {
    case 'float':
      return toFloat32(value as number)
    case 'vector': {
      const v = value as Vector
      return vec(v.x, v.y, v.z)
    }
    case 'rotation': {
      const r = value as Rotation
      return rot(r.x, r.y, r.z, r.s)
    }
    default:
      return value
  }
}
