import type { BuiltinImpl, CallContext } from '../runtime.js'
import { viewer } from '../viewer.js'
import {
  PERMISSION_ATTACH, PERMISSION_CHANGE_JOINTS, PERMISSION_CHANGE_LINKS, PERMISSION_CHANGE_PERMISSIONS, PERMISSION_CONTROL_CAMERA,
  PERMISSION_DEBIT, PERMISSION_GAME_CONTROL, PERMISSION_OVERRIDE_ANIMATIONS, PERMISSION_PRIVILEGED_LAND_ACCESS,
  PERMISSION_RELEASE_OWNERSHIP, PERMISSION_RETURN_OBJECTS, PERMISSION_SILENT_ESTATE_MANAGEMENT, PERMISSION_TAKE_CONTROLS,
  PERMISSION_TELEPORT, PERMISSION_TRACK_CAMERA, PERMISSION_TRIGGER_ANIMATION,
} from '../generated/constants.js'
import { sayError } from './debug.js'
import { isNonNullKey, sameKey } from './helpers.js'

/**
 * A permission request. `answered` is true once its dialog has been answered or can no longer
 * be honoured, and for a request that was granted without one. A dialog raised before the object
 * went into inventory or was handed to another avatar by
 * `llAttachToAvatarTemp` reads true, but its first answer is still handled as an
 * outdated one. A
 * dialog left unanswered stays on the avatar's screen: while the object stays rezzed, Second Life
 * acts on its answer whenever the script is waiting for one.
 */
export interface PermissionRequestEntry {
  readonly agent: string
  readonly permissions: number
  answered: boolean
}

/**
 * Which requests the simulator grants without a dialog: `'sl'` follows Second
 * Life, `'none'` grants nothing, and a function decides per request. A viewer
 * under `@acceptpermission` still answers what the simulator leaves.
 */
export type AutoGrantPermissions = 'sl' | 'none' | ((request: { agent: string, permissions: number }) => boolean)

/**
 * Whether a test's answer to an outdated permission dialog warns (`'warn'`), stays silent
 * (`'allow'`) or fails (`'throw'`). The answer does nothing in every case.
 */
export type OutdatedDialogs = 'allow' | 'warn' | 'throw'

const SITTER_PERMISSIONS = PERMISSION_TAKE_CONTROLS | PERMISSION_TRIGGER_ANIMATION | PERMISSION_TRACK_CAMERA |
  PERMISSION_CONTROL_CAMERA | PERMISSION_GAME_CONTROL
const WEARER_PERMISSIONS = SITTER_PERMISSIONS | PERMISSION_ATTACH | PERMISSION_OVERRIDE_ANIMATIONS

/** The bits only the object's owner can grant. Asking anyone else for one of them is refused. */
const OWNER_ONLY_PERMISSIONS = PERMISSION_DEBIT | PERMISSION_RELEASE_OWNERSHIP | PERMISSION_CHANGE_LINKS | PERMISSION_CHANGE_JOINTS |
  PERMISSION_CHANGE_PERMISSIONS | PERMISSION_SILENT_ESTATE_MANAGEMENT | PERMISSION_RETURN_OBJECTS | PERMISSION_PRIVILEGED_LAND_ACCESS

/** The bits a request can carry: 1 to 12 and 14 to 20. Second Life drops the rest before it decides anything. */
const REQUESTABLE_PERMISSIONS = 0x1fdffe

function grantedOnObject(ctx: CallContext, agent: string): number | null {
  const { linkset } = ctx
  if (linkset.attachment && sameKey(linkset.attachment.avatar, agent)) return WEARER_PERMISSIONS
  const seated = linkset.world?.avatars.some(avatar => sameKey(avatar.key, agent) && avatar.sittingOn?.linkset === linkset)
  return seated ? SITTER_PERMISSIONS : null
}

/** Whether `agent` is an avatar in a world (or owner/valid non-prim key outside a world). */
function isAvatar(ctx: CallContext, agent: string): boolean {
  const { linkset } = ctx
  if (linkset.world) return linkset.world.avatars.some(avatar => sameKey(avatar.key, agent))
  if (sameKey(linkset.owner, agent)) return true
  return isNonNullKey(agent) && !linkset.peers.some(l => l.prims.some(prim => sameKey(prim.key, agent)))
}

/**
 * Request runtime permissions from `agent`; auto-granted on seated/worn objects when all
 * requested bits are automatic, or by autoGrant/RLV rules.
 */
export const llRequestPermissions: BuiltinImpl = (ctx, args) => {
  const agent = (args[0] as string | undefined) ?? ''
  const permissions = ((args[1] as number | undefined) ?? 0) & REQUESTABLE_PERMISSIONS
  const mode = ctx.state.permissions.autoGrant ?? ctx.linkset.world?.autoGrantPermissions ?? 'sl'
  // Requests for 0 permissions never open a dialog, so autoGrant only runs for non-zero requests.
  const covered = grantedOnObject(ctx, agent)
  const automatic = mode === 'sl' || permissions === 0
    ? covered !== null && (permissions & ~covered) === 0
    : mode !== 'none' && mode({ agent, permissions })
  if (!automatic && covered === null && !isAvatar(ctx, agent)) {
    sayError(ctx, 'Unable to find specified agent to request permissions.')
    return undefined
  }
  const group = ctx.linkset.world?.sensorProperties.get(ctx.linkset)?.group
  const deeded = !!group && sameKey(group, ctx.linkset.owner)
  if (!automatic && (permissions & OWNER_ONLY_PERMISSIONS) && !deeded && !sameKey(agent, ctx.linkset.owner)) {
    sayError(ctx, 'Script asking non-owner for run time permissions only owner can grant')
    return undefined
  }
  if (!automatic && (permissions & PERMISSION_ATTACH) && covered === null && ctx.linkset.attachment) {
    sayError(ctx, 'Attachment cannot request permissions to attach')
    return undefined
  }
  if (ctx.linkset.attachment?.temporary && (permissions & PERMISSION_TELEPORT)) {
    sayError(ctx, 'Temporary attachments cannot request runtime permissions to teleport')
    return undefined
  }
  if (permissions === 0 && !automatic) return undefined
  if ((permissions & PERMISSION_CONTROL_CAMERA) && covered === null && !automatic) {
    sayError(ctx, 'Camera control currently only supported for attachments and objects on which you are sitting.')
    return undefined
  }
  const avatar = ctx.linkset.world?.avatars.find(avatar => sameKey(avatar.key, agent))
  const answered = automatic || (!!avatar && viewer().acceptsPermissions(avatar, ctx.linkset, permissions))
  const { requests } = ctx.state.permissions
  if (answered) {
    // The reason belongs to what ended the wait; a grant after that leaves it.
    if (ctx.state.permissions.waiting) ctx.state.permissions.endedBy = 'a later request was granted without a dialog'
    ctx.state.permissions.waiting = false
    ctx.state.permissions.granted = permissions
    ctx.state.permissions.agent = agent
    if (!(permissions & PERMISSION_TAKE_CONTROLS)) ctx.state.controls.taken = null
    ctx.state.clock.schedule(ctx.state.clock.now, 'run_time_permissions', { perm: permissions })
  } else ctx.state.permissions.waiting = true
  requests.push({ agent, permissions, answered })
  return undefined
}

export const llGetPermissions: BuiltinImpl = (ctx) => ctx.state.permissions.granted

/** Key of the agent for the last answered permission request (kept after a denial). */
export const llGetPermissionsKey: BuiltinImpl = (ctx) => ctx.state.permissions.agent
