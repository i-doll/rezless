import './rlv/connect.js'
export { Script } from './script.js'
export { SluaCompileError, SluaRuntimeError } from './slua/engine.js'
export { ScriptError } from './script-error.js'
export { typecheck } from './typecheck.js'
export type { FunctionSignature, ScriptOptions } from './script.js'
export type { SwallowedRules } from './rule-lists.js'
export { CoverageCollector, buildCoveragePlan, mergeReports } from './coverage.js'
export type {
  CoverageAs,
  CoveragePlan,
  CoverageReport,
  StatementInfo,
  StatementHit,
  StatementKind,
  BranchInfo,
  BranchHit,
  BranchKind,
  FunctionInfo,
  FunctionHit,
  FunctionKind,
  StateInfo,
  StateHit,
} from './coverage.js'
export { Linkset } from './linkset.js'
export type { LinksetOptions, TouchOptions, RezRecord, Attachment } from './linkset.js'
export type { RezHold, RezFilter, RezHoldOptions } from './rez-hold.js'
export { World } from './world.js'
export type { AvatarDestination, AvatarSitResponse, RayOptions, RayHit, WorldOptions, ParcelEffect, ParcelMedia, WorldParcelOptions, ParcelBounds, Parcel, WorldObjectOptions, WorldAvatarOptions, WorldAvatar, WorldEntity, SensorObjectProperties, RegionCorner, RegionSettings, Region, SkyRotation, EnvironmentAsset, EnvironmentChanges } from './world.js'
export { Prim } from './prim.js'
export { Experience } from './experience.js'
export type { ExperienceOptions } from './experience.js'
export type { ExperienceRequestEntry } from './builtins/experience.js'
export type { AutoGrantPermissions, OutdatedDialogs, PermissionRequestEntry } from './builtins/permissions.js'
export type { PrimOptions, PrimMediaParams, PrimParticleState, AttachedSound, SoundTrigger, PrimSoundState } from './prim.js'
export { InventoryType, makeInventoryItem } from './inventory.js'
export type { Character, CharacterCommand, NavigationResults } from './builtins/pathfinding.js'
export type { TakenControls } from './builtins/controls.js'
export type { Camera } from './builtins/camera.js'
export { BUILT_IN_ANIMATIONS, BUILT_IN_ANIMATION_LENGTHS } from './builtins/animation.js'
export type { AnimationState } from './builtins/animation.js'
export type { InventoryItem, InventoryTypeValue, PermMask } from './inventory.js'
export type {
  BuiltinImpl,
  CallContext,
  CallEntry,
  ChatEntry,
  ChatType,
  ScriptState,
} from './runtime.js'
export type { SentEmail, SentTargetedEmail, IncomingEmail, IncomingEmailInit } from './builtins/email.js'
export type { LslType, LslValue, Vector, Rotation } from './values/types.js'
export {
  ZERO_VECTOR,
  ZERO_ROTATION,
  NULL_KEY,
  defaultValueFor,
} from './values/types.js'
export { BUILTIN_SPECS } from './generated/functions.js'
export type { BuiltinSpec, BuiltinName, ParamSpec } from './generated/functions.js'
export { EVENT_SPECS } from './generated/events.js'
export type { EventSpec, EventName, EventPayloads } from './generated/events.js'
export * from './generated/constants.js'
export { CONSTANT_TABLE } from './generated/constants_table.js'
export type { ConstantEntry } from './generated/constants_table.js'
export type { CombatAvatar } from './builtins/damage.js'

export type { InventoryOffer } from './builtins/give.js'
export type { ViewerRequest } from './builtins/viewer.js'

export type { CollisionFilter, CollisionSound } from './builtins/collision.js'

export type { TeleportRequest } from './builtins/sit.js'
export type { GameControlInput } from './builtins/game-control.js'

export type { PhysicsState, PhysicsRequest, PhysicsRequestName } from './builtins/physics.js'

export type { VehicleSettings, VehicleRequest, VehicleRequestName } from './builtins/vehicles.js'

export { RLV_PROFILES } from './rlv/profiles.js'
export { getRlvFov, changeRlvFov, getRlvCameraPosition, getRlvCameraLimits, setRlvCameraOrigins, setRlvCameraPreset } from './rlv/camera.js'
export type { RlvCameraLimits, RlvCameraPreset } from './rlv/camera.js'
export type { RlvProfile, ViewerProfile, ViewerConfig, ViewerState, ViewerAlert, RlvReference, RlvDiagnostic, RlvReply, RlvCommandRecord } from './rlv/profiles.js'
export { RLV_MANIFEST } from './rlv/manifest.js'
export type { RlvCommandContract, RlvCommandForm, RlvCommandProfile, RlvEvidence, RlvComparison, RlvSupportDepth } from './rlv/manifest.js'

export { classifyRlvUnsupported } from './rlv/parser.js'
export type { RlvCommandFields, RlvCommandOutcome, RlvParameterKind, RlvParsedCommand } from './rlv/parser.js'

export { isValidReplyChannel, sendViewerReply } from './rlv/reply.js'
export { getRlvCommands, getRlvCommandCoverage } from './rlv/getcommand.js'
export { getRlvStatus } from './rlv/restrictions.js'
export type { RlvRestriction } from './rlv/restrictions.js'

export { RlvInventory, getRlvInventoryList, RLV_WEARABLE_TYPES } from './rlv/inventory.js'
export type { RlvInventoryConfig, RlvInventoryEntry, RlvWornAttachment, RlvWearableType } from './rlv/inventory.js'

export { RLV_ATTACHMENT_POINTS, RLVA_ATTACHMENT_SETTINGS, getRlvAttachmentReply, setRlvAttachmentBridge } from './rlv/attachments.js'
export { sendAvatarChat, avatarChatLog, playAvatarGesture, avatarGestureLog } from './rlv/chat-actions.js'
export type { AvatarChatAction, AvatarChatVolume, AvatarGesture, AvatarGestureAction } from './rlv/chat-actions.js'

export { attemptViewerDetach, attemptViewerAttach } from './rlv/detach.js'
export type { RlvDetachOutcome } from './rlv/detach.js'

export { RlvSession } from './rlv/session.js'
export type { RlvStartupPhase } from './rlv/session.js'

export type { RlvTeleportAction } from './rlv/teleport.js'
export type { RlvForceWearItemResult, RlvForceWearOutcome, RlvForceRemoveItemResult, RlvForceRemoveOutcome } from './rlv/forcewear.js'

export { attemptRlvWearable } from './rlv/outfit.js'
export type { RlvWearableActionOutcome } from './rlv/outfit.js'
export { respondRlvInventoryOffer } from './rlv/offers.js'
export type { RlvInventoryOfferDecision, RlvInventoryOfferResult } from './rlv/offers.js'

export { getRlvViewerState } from './rlv/viewstate.js'
export type { RlvViewerContext, RlvViewerEffect, RlvRenderParameters } from './rlv/viewstate.js'

export { receivedChatLog, receivedIMLog, attemptAvatarIM, avatarIMLog } from './rlv/received.js'
export type { ReceivedChat, ReceivedChatSpeaker, ReceivedIM, AvatarIMAction } from './rlv/received.js'

export { userTeleportLog, userTeleportRestrictions } from './rlv/teleport.js'
export type { UserTeleportKind, UserTeleportAction } from './rlv/teleport.js'
export { checkAvatarTouch, attemptAvatarTouch, avatarTouchLog } from './rlv/touch.js'
export type { AvatarTouchAction, AvatarTouchOptions, AvatarTouchPermission } from './rlv/touch.js'

export { attemptAvatarDrop, attemptAvatarDuplicate, attemptAvatarEdit, attemptAvatarRez, attemptAvatarTake, avatarDropLog, avatarDuplicateLog, avatarEditLog, avatarRezLog, avatarTakeLog } from './rlv/edit.js'
export type { AvatarDropAction, AvatarDuplicateAction, AvatarEditAction, AvatarRezAction, AvatarTakeAction, AvatarTakeOptions } from './rlv/edit.js'
export { teleportOfferLog, teleportRequestLog } from './rlv/tpoffers.js'
export type { TeleportOffer, TeleportOfferDecision, AvatarTeleportRequest } from './rlv/tpoffers.js'

export { avatarMovementLog, getAvatarMovementState } from './rlv/movement.js'
export type { AvatarMovement, AvatarMovementAction, AvatarMovementState } from './rlv/movement.js'
export type { MovementKey } from './avatar-motion.js'
export type { WalkAvatarOptions } from './avatar-moves.js'

export { RlvEnvironment } from './rlv/environment.js'
export type { RlvEnvironmentConfig, RlvEnvironmentSky, RlvEnvironmentPreset } from './rlv/environment.js'
export type { RlvDebugSettingsConfig } from './rlv/debug.js'

export type { AvatarGroup, GroupReturnPower } from './rlv/group.js'

export { attemptAvatarPay, attemptAvatarBuy, setObjectSale, avatarPayLog, avatarBuyLog } from './rlv/pay.js'
export type { AvatarPayAction, AvatarPayOptions, AvatarBuyAction, ObjectSale } from './rlv/pay.js'
