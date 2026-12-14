import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { LslValue } from '../values/types.js'
import { NULL_KEY, ZERO_VECTOR } from '../values/types.js'
import { faceIndices, numberOfSides, rejectGltfOverrides, renderMaterialKey, setGltfOverrides, textureKey, textureName, materialName, sitFlagsOf } from '../prim-params.js'
import { sayError, sayOwnerError } from './debug.js'
import { num, rotOf, str, vecOf } from './helpers.js'
import { physicsSwitched } from './motion.js'
import { raisePrimChanged, setPrimParamWithChanged } from '../prim-changed.js'
import { uniformList } from '../values/list-types.js'
import type { Prim } from '../prim.js'
import { isPrim, type Linkset } from '../linkset.js'
import {
  ALL_SIDES, CHANGED_COLOR, CHANGED_SCALE, DENSITY, FRICTION, GRAVITY_MULTIPLIER,
  LINK_ROOT, LINK_THIS, PRIM_CLICK_ACTION, PRIM_OMEGA, PRIM_POSITION, PRIM_RENDER_MATERIAL,
  PRIM_ROTATION, PRIM_ROT_LOCAL, PRIM_SIT_FLAGS, PRIM_SIT_TARGET, PRIM_SIZE, RESTITUTION,
  STATUS_BLOCK_GRAB, STATUS_BLOCK_GRAB_OBJECT, STATUS_DIE_AT_EDGE, STATUS_DIE_AT_NO_ENTRY, STATUS_DIE_ON_NO_REZZER,
  STATUS_PHANTOM, STATUS_PHYSICS, STATUS_RETURN_AT_EDGE, STATUS_ROTATE_X, STATUS_ROTATE_Y,
  STATUS_ROTATE_Z, STATUS_SANDBOX,
} from '../generated/constants.js'

const hasFace = (prim: Prim, face: number): boolean => face >= 0 && face < prim.params.faces.length

function linkPrim(linkset: Linkset, sender: number, link: number): Prim | undefined {
  return link < 0 && link !== LINK_THIS ? undefined : linkset.resolveTargets(sender, link)[0]
}

function faceGetter<T extends LslValue>(fallback: T, read: (prim: Prim, face: number) => T): BuiltinImpl {
  return (ctx, args) => {
    const face = Math.max(0, num(args[0], 0) | 0)
    return hasFace(ctx.prim, face) ? read(ctx.prim, face) : fallback
  }
}

export const llSetPos: BuiltinImpl = (ctx, args) => {
  ctx.prim.setPrimParam(PRIM_POSITION, [vecOf(args[0])], 0)
  return undefined
}
export const llGetPos: BuiltinImpl = (ctx) => ctx.prim.regionPosition()
export const llGetLocalPos: BuiltinImpl = (ctx) => ctx.prim.params.position
export const llGetRootPosition: BuiltinImpl = (ctx) => (ctx.linkset.prims[0] ?? ctx.prim).regionPosition()

export const llSetRot: BuiltinImpl = (ctx, args) => {
  ctx.prim.setPrimParam(PRIM_ROTATION, [rotOf(args[0])], 0)
  return undefined
}
export const llSetLocalRot: BuiltinImpl = (ctx, args) => {
  ctx.prim.setPrimParam(PRIM_ROT_LOCAL, [rotOf(args[0])], 0)
  return undefined
}
export const llGetRot: BuiltinImpl = (ctx) => ctx.prim.getPrimParam(PRIM_ROTATION, [], 0)!.values[0]
export const llGetLocalRot: BuiltinImpl = (ctx) => ctx.prim.params.rotation
export const llGetRootRotation: BuiltinImpl = (ctx) => {
  const root = ctx.linkset.prims[0] ?? ctx.prim
  return root.getPrimParam(PRIM_ROTATION, [], 0)!.values[0]
}

export const llSetScale: BuiltinImpl = (ctx, args) => {
  setPrimParamWithChanged(ctx.prim, PRIM_SIZE, [vecOf(args[0])], 0)
  return undefined
}
export const llGetScale: BuiltinImpl = (ctx) => ctx.prim.params.size

export const llScaleByFactor: BuiltinImpl = (ctx, args) => {
  const factor = num(args[0], 1)
  if (!Number.isFinite(factor) || factor <= 0) return 0
  for (const p of ctx.linkset.prims) {
    const s = p.params.size
    p.params.size = { x: s.x * factor, y: s.y * factor, z: s.z * factor }
    raisePrimChanged(p, CHANGED_SCALE)
  }
  if (factor !== 1) ctx.linkset.recountScripts()
  return 1
}
export const llGetMaxScaleFactor: BuiltinImpl = (ctx) => {
  const prims = ctx.linkset.prims
  const sizes = prims.map((p) => Math.max(p.params.size.x, p.params.size.y, p.params.size.z))
  const offsets = prims.slice(1).map(({ params: { position: v } }) => Math.hypot(v.x, v.y, v.z))
  return 64 / Math.max(...sizes, ...offsets)
}
export const llGetMinScaleFactor: BuiltinImpl = (ctx) =>
  Math.max(...ctx.linkset.prims.map((p) => 0.01 / Math.min(p.params.size.x, p.params.size.y, p.params.size.z)))
export const llGetNumberOfSides: BuiltinImpl = (ctx) => numberOfSides(ctx.prim.params.shape)
export const llGetLinkNumberOfSides: BuiltinImpl = (ctx, args) => {
  const prim = linkPrim(ctx.linkset, ctx.prim.linkNumber, num(args[0]) | 0)
  return prim ? numberOfSides(prim.params.shape) : 0
}

export const llSetColor: BuiltinImpl = (ctx, args) => llSetLinkColor(ctx, [LINK_THIS, ...args])
export const llGetColor: BuiltinImpl = (ctx, args) => {
  const face = num(args[0], 0) | 0
  const faces = ctx.prim.params.faces
  if (face < 0) {
    if (faces.length === 0) return { x: 1, y: 1, z: 1 }
    let x = 0, y = 0, z = 0
    for (const { color: c } of faces) { x += c.x; y += c.y; z += c.z }
    return { x: x / faces.length, y: y / faces.length, z: z / faces.length }
  }
  return face >= faces.length ? { x: 1, y: 1, z: 1 } : faces[face]!.color
}

export const llSetAlpha: BuiltinImpl = (ctx, args) => llSetLinkAlpha(ctx, [LINK_THIS, ...args])
export const llGetAlpha: BuiltinImpl = (ctx, args) => {
  const face = num(args[0], 0) | 0
  const faces = ctx.prim.params.faces
  if (face < 0) return faces.length === 0 ? 1 : faces.reduce((a, f) => a + f.alpha, 0)
  return face >= faces.length ? 1 : faces[face]!.alpha
}

export const llSetTexture: BuiltinImpl = (ctx, args) => llSetLinkTexture(ctx, [LINK_THIS, ...args])
export const llGetTexture = faceGetter<string>(NULL_KEY, (p, f) => textureName(p, p.params.faces[f]!.texture))
export const llGetTextureOffset = faceGetter(ZERO_VECTOR, (p, f) => p.params.faces[f]!.textureOffsets)
export const llGetTextureScale = faceGetter(ZERO_VECTOR, (p, f) => p.params.faces[f]!.textureRepeats)
export const llGetTextureRot = faceGetter(0, (p, f) => p.params.faces[f]!.textureRotation)

export const llScaleTexture: BuiltinImpl = (ctx, args) => {
  const u = num(args[0]), v = num(args[1]), face = num(args[2], ALL_SIDES) | 0
  for (const f of faceIndices(ctx.prim.params, face)) ctx.prim.params.faces[f]!.textureRepeats = { x: u, y: v, z: 0 }
  return undefined
}
export const llOffsetTexture: BuiltinImpl = (ctx, args) => {
  const u = num(args[0]), v = num(args[1]), face = num(args[2], ALL_SIDES) | 0
  for (const f of faceIndices(ctx.prim.params, face)) ctx.prim.params.faces[f]!.textureOffsets = { x: u, y: v, z: 0 }
  return undefined
}
export const llRotateTexture: BuiltinImpl = (ctx, args) => {
  const angle = num(args[0]), face = num(args[1], ALL_SIDES) | 0
  for (const f of faceIndices(ctx.prim.params, face)) ctx.prim.params.faces[f]!.textureRotation = angle
  return undefined
}

/** Colouring a seated avatar's link changes nothing, but the root's scripts still get CHANGED_COLOR. */
function raiseSitterColorChanged(ctx: CallContext, link: number): void {
  if (ctx.linkset.linksFrom(ctx.prim, link).sitter) raisePrimChanged(ctx.linkset.prims[0]!, CHANGED_COLOR)
}

export const llSetLinkColor: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, color = vecOf(args[1]), face = num(args[2], ALL_SIDES) | 0
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) {
    for (const f of faceIndices(p.params, face)) p.params.faces[f]!.color = { x: color.x, y: color.y, z: color.z }
    raisePrimChanged(p, CHANGED_COLOR)
  }
  raiseSitterColorChanged(ctx, link)
  return undefined
}
export const llSetLinkAlpha: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, alpha = num(args[1], 1), face = num(args[2], ALL_SIDES) | 0
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) {
    for (const f of faceIndices(p.params, face)) p.params.faces[f]!.alpha = alpha
    raisePrimChanged(p, CHANGED_COLOR)
  }
  raiseSitterColorChanged(ctx, link)
  return undefined
}
export const llSetLinkTexture: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, name = str(args[1]), face = num(args[2], ALL_SIDES) | 0
  const key = textureKey(ctx.prim, name)
  if (key === null || key === NULL_KEY) {
    sayError(ctx, `Could not find texture '${name}'.`)
    ctx.sleep(1000)
    return undefined
  }
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) {
    for (const f of faceIndices(p.params, face)) p.params.faces[f]!.texture = key
  }
  return undefined
}

export const llSetTextureAnim: BuiltinImpl = (ctx, args) => llSetLinkTextureAnim(ctx, [LINK_THIS, ...args])
export const llSetLinkTextureAnim: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0
  const anim = {
    mode: num(args[1]) | 0, face: num(args[2]) | 0,
    sizex: num(args[3]) | 0, sizey: num(args[4]) | 0,
    start: num(args[5]), length: num(args[6]), rate: num(args[7]),
  }
  // Texture animation reaches seated avatars, like link sound calls.
  for (const target of ctx.linkset.linksWithSitters(ctx.prim, link)) {
    if (isPrim(target)) target.params.textureAnim = { ...anim }
    else target.textureAnim = { ...anim }
  }
  return undefined
}
// Kept distinct (not an alias) so call-log telemetry and mocks key on function identity.
export const llSetLinkTextureAnimOverrideMe: BuiltinImpl = (ctx, args) => llSetLinkTextureAnim(ctx, args)

export const llSetLinkGLTFOverrides: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, face = num(args[1]) | 0, params = args[2] as ReadonlyArray<LslValue>
  const error = rejectGltfOverrides(params)
  if (error !== null) {
    sayOwnerError(ctx, error)
    return undefined
  }
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) {
    for (const f of faceIndices(p.params, face)) {
      const fa = p.params.faces[f]!
      if (fa.renderMaterial !== NULL_KEY) setGltfOverrides(fa.gltf, params)
    }
  }
  return undefined
}

export const llSetLinkRenderMaterial: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, material = str(args[1]), face = num(args[2], ALL_SIDES) | 0
  const key = material === '' ? null : renderMaterialKey(ctx.prim, material)
  if (key === null) {
    sayError(ctx, `Could not find render material '${material}'.`)
    return undefined
  }
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) {
    setPrimParamWithChanged(p, PRIM_RENDER_MATERIAL, [face, material], 0, ctx.prim)
  }
  return undefined
}
export const llIsLinkGLTFMaterial: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0
  const lone = ctx.linkset.prims.length === 1 && link === LINK_ROOT
  const prim = linkPrim(ctx.linkset, ctx.prim.linkNumber, lone ? LINK_THIS : link)
  const faces = prim ? faceIndices(prim.params, num(args[1]) | 0) : []
  return faces.length > 0 && faces.every((f) => prim!.params.faces[f]!.renderMaterial !== NULL_KEY) ? 1 : 0
}
export const llSetRenderMaterial: BuiltinImpl = (ctx, args) =>
  llSetLinkRenderMaterial(ctx, [LINK_THIS, args[0] ?? '', args[1] ?? ALL_SIDES])
export const llGetRenderMaterial = faceGetter<string>(NULL_KEY, (p, f) => materialName(p, p.params.faces[f]!.renderMaterial))

export const llSetStatus: BuiltinImpl = (ctx, args) => {
  const physical = !!(ctx.prim.statusFlags & STATUS_PHYSICS)
  ctx.prim.setStatus(num(args[0]) | 0, num(args[1]) !== 0)
  physicsSwitched(ctx.linkset, physical)
  return undefined
}
// Reads only the first matching flag in priority order; remaining bits are ignored.
const STATUS_READ_ORDER = [
  STATUS_DIE_ON_NO_REZZER, STATUS_DIE_AT_NO_ENTRY, STATUS_BLOCK_GRAB_OBJECT, STATUS_DIE_AT_EDGE, STATUS_RETURN_AT_EDGE, STATUS_BLOCK_GRAB,
  STATUS_SANDBOX, STATUS_ROTATE_Z, STATUS_ROTATE_Y, STATUS_ROTATE_X, STATUS_PHANTOM, STATUS_PHYSICS,
]
export const llGetStatus: BuiltinImpl = (ctx, args) => {
  const flag = num(args[0]) | 0
  const first = STATUS_READ_ORDER.find((f) => (flag & f) !== 0)
  return first !== undefined && (ctx.prim.statusFlags & first) !== 0 ? 1 : 0
}
export const llSetLinkStatus: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, flag = num(args[1]) | 0, value = num(args[2]) !== 0
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) p.setStatus(flag, value)
  return undefined
}

export const llSetClickAction: BuiltinImpl = (ctx, args) => {
  ctx.prim.setPrimParam(PRIM_CLICK_ACTION, [num(args[0]) | 0], 0)
  return undefined
}

export const llTargetOmega: BuiltinImpl = (ctx, args) => {
  ctx.prim.setPrimParam(PRIM_OMEGA, [vecOf(args[0]), num(args[1]), num(args[2])], 0)
  return undefined
}

export const llSetPhysicsMaterial: BuiltinImpl = (ctx, args) => {
  const mask = num(args[0]) | 0
  const m = ctx.prim.params.physicsMaterial
  let failed = false
  const inRange = (v: number, lo: number, hi: number): boolean => {
    const ok = v >= lo && v <= hi
    if (!ok) failed = true
    return ok
  }
  if (mask & GRAVITY_MULTIPLIER && inRange(num(args[1], 1), -1, 28)) m.gravityMultiplier = num(args[1], 1)
  if (mask & RESTITUTION && inRange(num(args[2]), 0, 1)) m.restitution = num(args[2])
  if (mask & FRICTION && inRange(num(args[3]), 0, 255)) m.friction = num(args[3])
  if (mask & DENSITY && inRange(num(args[4], 1000), 1, 22587)) m.density = num(args[4], 1000)
  if (failed) sayError(ctx, 'ERROR: Failed to set material properties.')
  return undefined
}
export const llGetPhysicsMaterial: BuiltinImpl = (ctx) => {
  const m = ctx.prim.params.physicsMaterial
  return uniformList([m.gravityMultiplier, m.restitution, m.friction, m.density], 'float')
}

export const llPassCollisions: BuiltinImpl = (ctx, args) => {
  ctx.prim.params.passCollisions = num(args[0]) | 0
  return undefined
}
export const llPassTouches: BuiltinImpl = (ctx, args) => {
  ctx.prim.params.passTouches = num(args[0]) | 0
  return undefined
}

export const llSitTarget: BuiltinImpl = (ctx, args) => llLinkSitTarget(ctx, [LINK_THIS, ...args])
export const llLinkSitTarget: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, offset = vecOf(args[1]), rot = rotOf(args[2])
  const enabled = !(offset.x === 0 && offset.y === 0 && offset.z === 0)
  ctx.linkset.onePrim(ctx.prim, link)?.setPrimParam(PRIM_SIT_TARGET, [enabled ? 1 : 0, offset, rot], 0)
  return undefined
}

export const llSetLinkSitFlags: BuiltinImpl = (ctx, args) => {
  const link = num(args[0]) | 0, flags = num(args[1]) | 0
  for (const p of ctx.linkset.resolveTargets(ctx.prim.linkNumber, link)) p.setPrimParam(PRIM_SIT_FLAGS, [flags], 0)
  return undefined
}
export const llGetLinkSitFlags: BuiltinImpl = (ctx, args) => {
  const prim = ctx.linkset.onePrim(ctx.prim, num(args[0]) | 0)
  return prim ? sitFlagsOf(prim.params) : 0
}
