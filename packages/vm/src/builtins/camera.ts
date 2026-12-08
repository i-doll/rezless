import type { BuiltinImpl, CallContext } from '../runtime.js'
import type { WorldAvatar } from '../world.js'
import { getRlvFov, getRlvCameraControlPose, getRlvCameraPosition, seatedCameraPosition } from '../rlv/camera.js'
import { rotateVector } from '../values/ops.js'
import { llAxes2Rot } from './math.js'
import { getOrInit, sameKey } from './helpers.js'
import type { LslValue, Rotation, Vector } from '../values/types.js'
import { NULL_KEY, vec, ZERO_ROTATION, ZERO_VECTOR } from '../values/types.js'
import { sayOwnerError } from './debug.js'
import { PERMISSION_CONTROL_CAMERA, PERMISSION_TRACK_CAMERA } from '../generated/constants.js'

/** The permission agent's camera, as llGetCamera* report it. */
export interface Camera {
  pos: Vector
  rot: Rotation
  fov: number
  aspect: number
}

/** In-world, the headless viewer's lens read 1.047198 (60 degrees) and 1.4242. */
export function defaultCamera(): Camera {
  return { pos: ZERO_VECTOR, rot: ZERO_ROTATION, fov: Math.fround(Math.PI / 3), aspect: Math.fround(1.4242) }
}

const tracking = (ctx: CallContext) => (ctx.state.permissions.granted & PERMISSION_TRACK_CAMERA) !== 0
const controlling = (ctx: CallContext) => (ctx.state.permissions.granted & PERMISSION_CONTROL_CAMERA) !== 0

function rotationFromForward(ctx: CallContext, direction: Vector): Rotation | undefined {
  const length = Math.hypot(direction.x, direction.y, direction.z)
  if (length === 0) return undefined
  const forward = vec(direction.x / length, direction.y / length, direction.z / length)
  const horizontal = Math.hypot(forward.x, forward.y)
  const left = horizontal === 0 ? vec(0, 1, 0) : vec(-forward.y / horizontal, forward.x / horizontal, 0)
  const up = vec(-forward.z * left.y, forward.z * left.x, forward.x * left.y - forward.y * left.x)
  return llAxes2Rot(ctx, [forward, left, up]) as Rotation
}

function seatedCamera(ctx: CallContext, avatar: WorldAvatar | undefined): Pick<Camera, 'pos' | 'rot'> | null {
  const pos = avatar ? seatedCameraPosition(avatar) : undefined
  if (!pos) return null
  const { eye, at } = avatar!.sittingCamera!
  const direction = rotateVector({ x: at.x - eye.x, y: at.y - eye.y, z: at.z - eye.z }, avatar!.sittingOn!.regionRotation())
  return { pos, rot: rotationFromForward(ctx, direction)! }
}

/** Pose shared by camera reads and consumers such as HUD projection. */
export function effectiveCamera(ctx: CallContext): Camera {
  const avatar = ctx.linkset.world?.avatars.find((a) => sameKey(a.key, ctx.state.permissions.agent))
  const rlv = avatar && avatar.viewer.profile !== 'disabled'
  const lens = rlv ? { fov: getRlvFov(avatar) } : {}
  const control = rlv ? getRlvCameraControlPose(avatar) : undefined
  const pose = { ...ctx.state.camera, ...seatedCamera(ctx, avatar), ...lens }
  if (rlv) pose.pos = getRlvCameraPosition(avatar, control?.pos ?? pose.pos)
  if (control) {
    const rot = rotationFromForward(ctx, vec(control.focus.x - pose.pos.x, control.focus.y - pose.pos.y, control.focus.z - pose.pos.z))
    if (rot) pose.rot = rot
  }
  return pose
}

function track(ctx: CallContext, what: string): boolean {
  if (tracking(ctx)) return true
  if (ctx.state.permissions.agent !== NULL_KEY) {
    sayOwnerError(ctx, `Script trying to get camera ${what} but PERMISSION_TRACK_CAMERA permission not set!`)
  }
  return false
}

export const llGetCameraPos: BuiltinImpl = (ctx) => (track(ctx, 'position') ? effectiveCamera(ctx).pos : ZERO_VECTOR)
export const llGetCameraRot: BuiltinImpl = (ctx) => (track(ctx, 'rotation') ? effectiveCamera(ctx).rot : ZERO_ROTATION)
export const llGetCameraFOV: BuiltinImpl = (ctx) => (track(ctx, 'FOV') ? effectiveCamera(ctx).fov : 0)
export const llGetCameraAspect: BuiltinImpl = (ctx) => (track(ctx, 'aspect') ? ctx.state.camera.aspect : 0)

export const llSetCameraParams: BuiltinImpl = (ctx, args) => {
  if (!controlling(ctx)) {
    sayOwnerError(ctx, 'Script trying to set camera parameters but PERMISSION_CONTROL_CAMERA permission not set!')
    return undefined
  }
  const rules = (args[0] as ReadonlyArray<LslValue> | undefined) ?? []
  const camera = getOrInit(ctx.prim.scriptedCameras, ctx.state.permissions.agent.toLowerCase(), () => new Map())
  for (let i = 0; i + 1 < rules.length; i += 2) {
    const rule = rules[i]
    if (typeof rule === 'number') camera.set(rule, rules[i + 1]!)
  }
  return undefined
}

export const llClearCameraParams: BuiltinImpl = (ctx) => {
  if (ctx.state.permissions.agent === NULL_KEY) {
    sayOwnerError(ctx, 'Script trying to clear camera parameters but PERMISSION_CONTROL_CAMERA permission not set!')
    return undefined
  }
  // Requires a held permission key (not necessarily PERMISSION_CONTROL_CAMERA); releases only that avatar's
  // camera on this prim (any script in the prim may clear it) once permission is requested again after reset.
  ctx.prim.scriptedCameras.delete(ctx.state.permissions.agent.toLowerCase())
  return undefined
}

export const llSetCameraEyeOffset: BuiltinImpl = (ctx, args) => {
  ctx.prim.cameraEyeOffset = { ...(args[0] as Vector) }
  return undefined
}

export const llSetCameraAtOffset: BuiltinImpl = (ctx, args) => {
  ctx.prim.cameraAtOffset = { ...(args[0] as Vector) }
  return undefined
}

export const llForceMouselook: BuiltinImpl = (ctx, args) => {
  ctx.prim.forceMouselook = (args[0] as number) !== 0
  return undefined
}

export const llSetLinkCamera: BuiltinImpl = (ctx, args) => {
  // Negative links except LINK_THIS (including LINK_SET and LINK_ALL_CHILDREN) pick the first other link; seated avatars keep no offsets.
  const target = ctx.linkset.onePrim(ctx.prim, args[0] as number)
  if (target) {
    target.cameraEyeOffset = { ...(args[1] as Vector) }
    target.cameraAtOffset = { ...(args[2] as Vector) }
  }
  return undefined
}
