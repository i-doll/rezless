import type { InventoryOffer } from './builtins/give.js'
import type { Linkset } from './linkset.js'
import type { Prim } from './prim.js'
import type { ChatType } from './runtime.js'
import type { Vector } from './values/types.js'
import type { World, WorldAvatar } from './world.js'
import type { AvatarChatAction, AvatarChatVolume, AvatarGesture, AvatarGestureAction } from './rlv/chat-actions.js'
import type { AvatarDropAction, AvatarDuplicateAction, AvatarEditAction, AvatarRezAction, AvatarTakeAction, AvatarTakeOptions } from './rlv/edit.js'
import type { AvatarMovement, AvatarMovementAction } from './rlv/movement.js'
import type { AvatarBuyAction, AvatarPayAction, AvatarPayOptions, ObjectSale } from './rlv/pay.js'
import type { ViewerConfig, ViewerState } from './rlv/profiles.js'
import type { AvatarIMAction } from './rlv/received.js'
import type { UserTeleportAction, UserTeleportKind } from './rlv/teleport.js'
import type { AvatarTouchAction, AvatarTouchOptions } from './rlv/touch.js'
import type { AvatarTeleportRequest, TeleportOffer, TeleportOfferDecision } from './rlv/tpoffers.js'

export interface Viewer {
  createState(config?: ViewerConfig): ViewerState

  objectChat(linkset: Linkset, prim: Prim, type: ChatType, channel: number, text: string, to?: string): void
  objectCommand(linkset: Linkset, prim: Prim, text: string): void
  objectIM(linkset: Linkset, prim: Prim, recipient: string, text: string): void
  avatarIM(world: World, sender: WorldAvatar, recipient: string, text: string): void
  inventoryOffered(world: World, offer: InventoryOffer): void
  attachmentRekeyed(linkset: Linkset, previous: readonly string[]): void
  attachmentRetained(linkset: Linkset): void

  acceptsPermissions(avatar: WorldAvatar, requester: Linkset, permissions: number): boolean
  mayEnterMouselook(avatar: WorldAvatar): boolean
  fieldOfView(avatar: WorldAvatar): number
  changeFieldOfView(avatar: WorldAvatar, radians: number): number
  setCameraPosition(avatar: WorldAvatar, position?: Vector): void
  seatedCameraPosition(avatar: WorldAvatar): Vector | undefined
  cameraPosition(avatar: WorldAvatar, position?: Vector): Vector
  cameraControlPose(avatar: WorldAvatar): { pos: Vector; focus: Vector } | undefined

  sit(world: World, avatar: WorldAvatar, prim: Prim, offset?: Vector): boolean
  sitOnGround(world: World, avatar: WorldAvatar): boolean
  stand(world: World, avatar: WorldAvatar): boolean
  stoodUp(world: World, avatar: WorldAvatar): void
  returnAfterStand(world: World, avatar: WorldAvatar): void
  cancelSit(avatar: WorldAvatar): void
  cancelGroundSit(avatar: WorldAvatar): void
  cancelSeatRequests(avatar: WorldAvatar, sameRegion: boolean): void
  teleportedDuringGroundSit(avatar: WorldAvatar, sameRegion: boolean): void
  leavingRegion(avatar: WorldAvatar): void

  pay(world: World, avatar: WorldAvatar, target: Prim | WorldAvatar, amount: number, options?: AvatarPayOptions): AvatarPayAction
  buy(world: World, avatar: WorldAvatar, prim: Prim): AvatarBuyAction
  setSale(world: World, prim: Prim, sale: ObjectSale | null): void
  changeGroup(avatar: WorldAvatar, key: string): boolean
  move(world: World, avatar: WorldAvatar, action: AvatarMovement): AvatarMovementAction
  edit(world: World, avatar: WorldAvatar, prim: Prim): AvatarEditAction
  rez(world: World, avatar: WorldAvatar, itemId: string, position: Vector): AvatarRezAction
  take(world: World, avatar: WorldAvatar, prim: Prim, options?: AvatarTakeOptions): AvatarTakeAction
  drop(world: World, avatar: WorldAvatar, linkset: Linkset, position?: Vector): AvatarDropAction
  duplicate(world: World, avatar: WorldAvatar, prim: Prim, offset?: Vector, clicked?: Vector): AvatarDuplicateAction
  touch(world: World, avatar: WorldAvatar, prim: Prim, options?: AvatarTouchOptions): AvatarTouchAction
  chat(world: World, avatar: WorldAvatar, channel: number, message: string, volume?: AvatarChatVolume): AvatarChatAction
  gesture(world: World, avatar: WorldAvatar, gesture: AvatarGesture): AvatarGestureAction
  sendIM(world: World, sender: WorldAvatar, recipient: string, message: string): AvatarIMAction
  teleport(world: World, avatar: WorldAvatar, kind: UserTeleportKind, destination: Vector): UserTeleportAction
  requestTeleport(world: World, requester: WorldAvatar, recipient: WorldAvatar): AvatarTeleportRequest
  respondTeleportRequest(world: World, avatar: WorldAvatar, request: AvatarTeleportRequest, decision: TeleportOfferDecision): AvatarTeleportRequest
  offerTeleport(world: World, sender: WorldAvatar, recipient: WorldAvatar, destination: Vector): TeleportOffer
  respondTeleportOffer(world: World, avatar: WorldAvatar, offer: TeleportOffer, decision: TeleportOfferDecision): TeleportOffer
}

let connected: Viewer | undefined

export function connectViewer(implementation: Viewer) {
  connected = implementation
}

export function viewer(): Viewer {
  if (!connected) throw new Error('No viewer is connected: import @rezless/vm from its package entry point')
  return connected
}
