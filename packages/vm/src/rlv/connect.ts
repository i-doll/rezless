import { connectViewer } from '../viewer.js'
import { rekeyRlvAttachment, retainRlvAttachment } from './attachments.js'
import { canRlvEnterMouselook, changeRlvFov, getRlvCameraControlPose, getRlvCameraPosition, getRlvFov, seatedCameraPosition, setRlvCameraPosition } from './camera.js'
import { playAvatarGesture, sendAvatarChat } from './chat-actions.js'
import { dispatchViewerCommand } from './commands.js'
import { attemptAvatarDrop, attemptAvatarDuplicate, attemptAvatarEdit, attemptAvatarRez, attemptAvatarTake } from './edit.js'
import { userChangeAvatarGroup } from './group.js'
import { attemptAvatarMovement } from './movement.js'
import { captureRlvInventoryOffer } from './offers.js'
import { attemptAvatarBuy, attemptAvatarPay, setObjectSale } from './pay.js'
import { acceptsRlvPermissions } from './permissions.js'
import { createViewerState } from './profiles.js'
import { attemptAvatarIM, deliverAvatarReceivedIM, deliverObjectReceivedChat, deliverObjectReceivedIM } from './received.js'
import { cancelPendingGroundSit, cancelPendingSit, cancelSeatRequests, groundSitAfterStand, leaveRegionSeatRequests, returnStandtpAvatar, teleportPendingGroundSit, userSitAvatar, userSitAvatarOnGround, userStandAvatar } from './sit.js'
import { attemptUserTeleport } from './teleport.js'
import { attemptAvatarTouch } from './touch.js'
import { offerTeleport, requestTeleport, respondTeleportOffer, respondTeleportRequest } from './tpoffers.js'

connectViewer({
  createState: createViewerState,

  objectChat: deliverObjectReceivedChat,
  objectCommand: dispatchViewerCommand,
  objectIM: deliverObjectReceivedIM,
  avatarIM: deliverAvatarReceivedIM,
  inventoryOffered: captureRlvInventoryOffer,
  attachmentRekeyed: rekeyRlvAttachment,
  attachmentRetained: retainRlvAttachment,

  acceptsPermissions: acceptsRlvPermissions,
  mayEnterMouselook: canRlvEnterMouselook,
  fieldOfView: getRlvFov,
  changeFieldOfView: changeRlvFov,
  setCameraPosition: setRlvCameraPosition,
  seatedCameraPosition,
  cameraPosition: getRlvCameraPosition,
  cameraControlPose: getRlvCameraControlPose,

  sit: userSitAvatar,
  sitOnGround: userSitAvatarOnGround,
  stand: userStandAvatar,
  stoodUp: groundSitAfterStand,
  returnAfterStand: returnStandtpAvatar,
  cancelSit: cancelPendingSit,
  cancelGroundSit: cancelPendingGroundSit,
  cancelSeatRequests,
  teleportedDuringGroundSit: teleportPendingGroundSit,
  leavingRegion: leaveRegionSeatRequests,

  pay: attemptAvatarPay,
  buy: attemptAvatarBuy,
  setSale: setObjectSale,
  changeGroup: userChangeAvatarGroup,
  move: attemptAvatarMovement,
  edit: attemptAvatarEdit,
  rez: attemptAvatarRez,
  take: attemptAvatarTake,
  drop: attemptAvatarDrop,
  duplicate: attemptAvatarDuplicate,
  touch: attemptAvatarTouch,
  chat: sendAvatarChat,
  gesture: playAvatarGesture,
  sendIM: attemptAvatarIM,
  teleport: attemptUserTeleport,
  requestTeleport,
  respondTeleportRequest,
  offerTeleport,
  respondTeleportOffer,
})
