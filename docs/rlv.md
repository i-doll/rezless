# RLV/RLVa viewer fixtures

The [RLV/RLVa coverage matrix](rlv-coverage.md) lists delivered command
forms, profile versions, support depths, test references, and explicit
exclusions. A generator builds it from the command manifest, and a test checks
that it matches. The [paired viewer example](../examples/rlv/README.md) runs one
LSL source against both profiles with version detection, two controllers,
status, cleanup, and named channel-policy differences. Run it from the
repository root without a build:

```sh
pnpm exec vitest run examples/rlv/paired-viewers.test.ts
```

Avatar-initiated touches use `world.attemptAvatarTouch(avatar, prim, options)`.
Allowed actions deliver normal linkset touch events; blocked actions return a reason
and deliver none. `checkAvatarTouch` exposes the same permission check without event
delivery. Touch restrictions cover world objects, attachments and HUDs, with
profile-specific distance limits and UUID exceptions. `touchthis:<root-uuid>` locks
a target linkset, including HUDs. `touchme` overrides every touch restriction for
its issuing object; Kokua requires a root issuer and Firestorm accepts any prim
in that linkset. RLVa checks `interact` before touch grants for user clicks;
Kokua applies it to world touches after `touchme`.

Editor selection uses `world.attemptAvatarEdit(avatar, prim)` and inventory drops
use `world.attemptAvatarRez(avatar, itemId, position)`. The paired fixture exposes
`edit` and `rez`, with frozen `editActions` and `rezActions` histories. Edit outcomes
include deciding root UUID grants or denials and category locks. Kokua supports
`edit_sec` and issuer-scoped exceptions under `permissive`; RLVa does not.
`interact` blocks inventory drops and user click sitting in both profiles. HUD
touches bypass it. Kokua also blocks direct editing of non-HUD objects; RLVa allows
direct editor selection. Inventory rezzing requires a saved object definition, and a no-copy item leaves inventory when rezzed.

`world.attemptAvatarTake(avatar, prim, { copy, offset })` takes an object the avatar owns into
inventory, or a copy of it, as the avatar's viewer allows; the fixture exposes `take` and
`takeActions`. The result's `object` is the saved object. Take Copy of an object the owner
can't copy, because a prim of it or anything in a prim's contents is no-copy, returns
`unsupported` with reason `no-copy` and leaves the object in place; a plain Take still takes it.
Another avatar may take a copy of an object whose prims and contents everyone may copy; the copy
is theirs, with next-owner permissions, and an item in its contents that they can't both copy and
transfer no longer lets everyone copy it. The original's scripts get `changed(CHANGED_OWNER)`, or one
`changed(CHANGED_LINK | CHANGED_OWNER)` when the copy stood up an avatar sitting on it. No
viewer offers Take for the object its avatar sits on. Firestorm RLVa offers neither Take nor
Take Copy under `interact`, or when the prim's center is past the `fartouch` reach and the
clicked point, `offset` from that center, is more than 1.5 m away. Those come before the
refusals for another owner's object, for the seat on a Take, and for `no-copy` on a Take Copy.
RLVa refuses a copy of the seat under `unsit`, after `no-copy`, and a take under `rez`, `edit`
or an edit lock on the object. Kokua refuses a take under `rez`.

`world.attemptAvatarDrop(avatar, linkset, position)` drops a worn object with the viewer's
Drop, and `world.attemptAvatarDuplicate(avatar, prim, offset, clicked)` copies an object with its
Duplicate; the fixture exposes `drop`, `duplicate`, `dropActions` and `duplicateActions`.
Firestorm RLVa refuses a Drop for a locked attachment and under `rez` or `interact`, and a
Duplicate under `interact`, and under `rez`, `edit`, an edit lock on the object, or `unsit`
for the object its avatar sits on. Under `fartouch` it selects the object for Duplicate with
the same reach as Take, `clicked` being the clicked point from the prim's center. Kokua refuses a Drop for a locked attachment and under
`rez`, and a Duplicate of an object it can't edit.
`linkset.copy()` and `llDerezObject` are the simulator's side and take no notice of the viewer.

`linkset.duplicate(offset)` is a shift-drag copy, or with an `offset` the viewer's Duplicate:
a new object at the original's place plus `offset`, for an object in the world that its owner
may copy. The region leaves the copy's last script out of its count. The copy's scripts start from the top with `state_entry` and no `on_rez` (a
stopped script stays stopped until a test or script starts it). They all start
together, unless the test passes `{ startScripts: false }`; then each waits
until the test passes it to `copy.startAll`. The copy of a crashed script runs
when a test or script sets it running, except an SLua script, whose copy runs
only if a test or script stopped and started it again, or took and rezzed or
wore it from inventory, since the crash. An avatar sitting on the original stays
there.
`linkset.dropFromAvatar(position)` drops a worn object to the ground, at `position` or where
its wearer stands. It keeps its key and its scripts' state, they get `attach(NULL_KEY)`, the
region counts its scripts again, its inventory item is gone, and RLV restrictions it set stay
in force. Its scripts lose controls and camera control and keep their other permissions. A
temporary attachment has no item to drop, so it stays worn. Like `attachToAvatar`, it applies
no viewer refusals such as RLV attachment locks.


`acceptpermission` answers complete covered `llRequestPermissions` requests and
records them as answered before delivering `run_time_permissions`. Kokua covers
controls, animation while sitting, and attach permission from owned objects,
including worn objects. Firestorm covers controls and attach permission from
owned objects that are not already attachments. Requests with any other bits
stay pending for `grantPermissions` or `denyPermissions`. Activation applies to
all requesting objects; UUID options do not create exceptions. The simulator's
own grants to a sitter or a wearer come first and apply with or without the
rule; set `s.autoGrantPermissions = 'none'` to see the viewer's replies alone.
Alternate auto-attach settings are outside this contract.

Optional per-avatar RLV and RLVa fixtures expose immutable per-prim restriction
snapshots for no-option `detach`, `sendchat`, `sit`, `unsit`, `tploc`, and `tplm`.
Explicit user actions enforce the seating rules. Attachment locks enforce explicit viewer detach and attach attempts. Named `detach` locks block removal in both profiles and adding in RLVa; `addattach` and `remattach` lock adding and removal globally or by point. Bare, point and root-UUID force detach honor every issuer lock. Kokua resolves child UUIDs to the root; RLVa accepts them as no-ops. RLVa also removes point groups (`head`, `torso`, `arms`, `legs`, `hud`) when no shared folder matches; Kokua treats those names as folder paths. RLVa `hud` selects viewer group 8 and excludes screen HUD points. Root self-detach
respects every issuer lock; child self-detach resolves the attachment in Kokua
and is inert in RLVa. Simulator detach remains separate. Locked inventory attachments recover at their
original point: Kokua delays and replaces occupants; RLVa adds after inventory
saving or its watchdog timeout. `tploc` constrains location travel; `tplm` enforces landmark travel. Explicit user landmark and map actions record deciding restrictions and outcomes. Avatar teleport offers support acceptance, decline, tplure exceptions and accepttp automatic acceptance. Teleport requests enforce tprequest and accepttprequest, and send ordinary offers when accepted. `emote` extends safe emotes; `redirchat` and `rediremote` route avatar chat to allowed option channels with profile-specific filtering and volume. Public `sendchat` filtering rewrites speech and emotes per profile and blocks DEBUG_CHANNEL. `sendchannel_except` denies listed private channels; RLVa requires its no-option activation switch. Avatar chat supports whisper, say and shout with matching script and avatar hearing ranges. Public `chatshout`, `chatwhisper` and `chatnormal` transform volume per profile and retain requested and delivered volumes. Prepared gesture actions record playback outcomes and enforce `sendgesture` before emitting chat through the avatar chat rules. Explicit avatar chat actions enforce `sendchannel`,
its numeric exceptions, `sendchannel_sec`, and this family's `permissive` scope.
The viewer logs denied attempts; simulator chat builtins stay independent.
`World.attemptAvatarIM` records sender IM actions, enforcing `sendim`, `sendimto`,
`startim` and `startimto` with UUID exceptions and secure issuer scope. Start locks
block new conversations; send locks deliver the default blocked notice. Existing
and incoming conversations permit replies under start locks. Firestorm also
supports secure targeted aliases. Recipient receive restrictions still apply.
Frozen `receivedIMLog` snapshots expose delivered object IMs and avatar IMs.
`World.sendAvatarIM` applies `recvim`, `recvimfrom`, UUID exceptions and secure
issuer scope to online avatar IMs; `llInstantMessage` object deliveries bypass
these filters. Kokua replaces restricted text with `...`; Firestorm displays
`*** IM blocked by your viewer`.
Frozen per-avatar `receivedChatLog` snapshots expose received local chat and emotes.
Receive restrictions apply speaker exceptions and targeted denials per profile,
without changing simulator listens or the sender's action record. `getstatus` and `getstatusall` reply with stored
rules using profile-specific separators, substring filters and UUID ordering.
RLVa `getcommand` discovers implemented manifest forms with substring, type and
separator options, in RLVa's dictionary order. Environment and debug settings and
overlay and sphere modifiers stay out of discovery, as in RLVa. Frozen form metadata distinguishes state-only restrictions
from enforced replies; unsupported forms stay out of discovery. Command logs
expose unsupported outcomes without adding wire acknowledgements.
`getattach` reads current attachment point occupancy, including HUDs, using
the canonical 55-point table. RLVa also supports occupied point names and group
filters through `getattachnames`, `getaddattachnames` and `getremattachnames`; Kokua leaves those queries unsupported.
`notify` registers emitter-scoped restriction notifications with substring filters.
Both profiles deliver avatar-origin messages; aliases, duplicate operations and
clear ordering follow the selected viewer profile.
Kokua fixtures accept a per-avatar `blacklist` of wire names, with `%f` entries
for force commands. `versionnumbl` and filtered `getblacklist` expose it. Ignored
adds still notify; force commands have no effect. RLVa uses `rlvaNoSetEnv` to
disable `setenv` add/remove separately and has neither blacklist query.
Environment force/query forms use a per-avatar `environment` fixture for sky
settings, named presets and daytime samples. `setenv` locks changes from other
issuers. Vector formats, legacy aliases, numeric ranges and daytime replies
follow the selected profile. `avatar.viewer.environment.sky` exposes a frozen
snapshot; asset loading and rendering remain external.
Unsupported effects keep their diagnostics under either setting.
See the [paired viewer fixtures](../packages/vitest/README.md#paired-rlvrlva-fixtures)
for profile differences and lifecycle behavior.
Force `sit`, `sitground` and `unsit` update World seating 10 simulator frames (222 ms) of virtual time
after the command (the grid took 8 to 11 frames, mostly 10) and expose action outcomes in the viewer
command log. Until then the issuing script, `getsitid` and the rest of the message see the old
seat, so tests must step virtual time after an RLV force sit or stand before reading the seat. A ground sit from a seat stands the
avatar first and lands on the ground after a further short delay. A viewer or RLV teleport in that delay lands the ground sit at once at a destination in the same region; after a script teleport within the region it lands there after its delay. A teleport to another region drops it. `getsitid` reports the object root, null standing, or the avatar
UUID for RLVa ground sitting. rezless supports profile-specific force lock checks;
explicit simulator sit responses supply surface poses at any same-region distance
and timed autopilot outcomes. A refused response stands the avatar up from another object it sits on and changes nothing else.
User sit/stand attempts have no issuer exemption. `sittp[:distance]` combines
numeric limits by minimum, defaults to 1.5 m, and rejects the exact boundary.
Distances use the clicked point in global coordinates, including the optional
region-axis offset. Both profiles accept hexadecimal prefixes and explicit non-finite
values. Kokua accepts numeric overflow and underflow; RLVa rejects them. Kokua
ignores NaN in its minimum; RLVa retains modifier ordering, including NaN. Simulator `llSitOnLink` and `llUnSit` bypass viewer locks.
`standtp` returns after standing or simulator unsitting, using a viewer sit origin.
Kokua also saves the position on a new rule and requires direct parcel routing;
RLVa rejects seated object-sit requests and ignores zero global origins. Return
travel bypasses teleport locks and sends normal changes to worn scripts.

Camera fixtures support `setcam_fov=force`, `getcam_fov`, aggregated
`setcam_fovmin/max` restrictions and their queries. `changeRlvFov(avatar, radians)`
attempts a user lens change; `getRlvFov(avatar)` reads its effective angle.
Enabled profiles share this lens with permission-gated `llGetCameraFOV` reads,
and a FOV passed to `script.setCamera` is a user lens change.
RLVa uses three-decimal replies and empty unset bounds; Kokua uses six decimals
and zoom-derived bounds. Camera distance bounds and their `camdist*` aliases
clamp permission-gated pose reads. RLVa also supports camera-origin bounds and
`getcam_avdist`; Kokua supports `getcam_zoom*`. The `camzoom*` aliases constrain
the lens with profile-specific directions. `setRlvCameraOrigins` supplies joint
and camera-origin positions, and `getRlvCameraLimits` exposes effective bounds
and RLVa's `setcam_avdist` silhouette threshold. Rendering is outside this fixture.

Camera unlocking locks (`setcam_unlock` and `camunlock`) reset the camera to
an avatar-following rear view in both profiles. Firestorm RLVa 2.4.2 also
supports `setcam`, `setcam_mouselook`, `setcam_eyeoffset`,
`setcam_eyeoffsetscale` and `setcam_focusoffset`. Exclusive `setcam` control
selects one issuer for distance and FOV limits and rejects competing force
changes. Offset restrictions use first-added precedence; force offsets require issuers to
release all offset restrictions. Empty offset restrictions and all
focus-offset restrictions fail; focus-offset force commands accept slash-separated
vectors. Entry into the override preset copies the rear-view defaults,
resetting all controls, including the triggering value. Subsequent offset
changes apply to the active preset. Kokua RLV
2.09.35.00 keeps these additional forms unsupported.

`setRlvCameraPreset(avatar, { origin?, eye?, focus?, scale? })` supplies explicit
head/joint and rear-preset inputs. Defaults are avatar position, eye
`-3/0/0.75`, focus `1/0/1` and scale `1`. Offsets follow avatar rotation;
seated camera offsets take precedence. Camera position and rotation reads and
HUD projection share the effective pose and distance limits. Tracking reads
still require `PERMISSION_TRACK_CAMERA`. The first global RLVa mouselook
lock clears `AGENT_MOUSELOOK`, even for a nonprimary issuer. Subsequent entry
checks the primary issuer and camera minimum. Additional nonprimary locks do
not repeat the initial exit; removal does not restore mouselook.
Skeleton animation, camera lag, smoothing and collision are outside this fixture.

`attachall`, `attachallover` and `attachalloverorreplace` wear recursive shared folders,
with `addoutfitall` and `addoutfitallover` aliases. Kokua also accepts
`addoutfitalloverorreplace`. `detachall` removes folder contents recursively;
`remoutfit:<folder>` removes direct folder attachments and clothing.
Hidden and folded folders follow the selected profile, with per-item outcomes. Direct
`attach`, `attachover` and `attachoverorreplace` also wear clothing and replace
bodyparts. Seed item links with `linkTargetId`: worn state uses the target ID,
while per-item results identify the selected link. Existing layer, attachment,
folder and shared-wear locks apply. RLVa follows one eligible folder-link target
level; Kokua keeps folder links unsupported.

`attachthis` and its `over`, `overorreplace` and recursive `attachallthis` forms
select shared folders from the issuing attachment, a named attachment point,
a clothing layer or a worn object UUID. `detachthis` and `detachallthis` remove
the selected folder contents. Point and layer selectors include every worn item.
Existing wear, removal, lock and folder-prefix rules apply. The `addoutfitthis`
and `addoutfitallthis` aliases follow the same behavior; their `overorreplace`
variants are available only in Kokua. Kokua resolves child prims to their root;
RLVa child prims have no inventory item identity and select no folder.


`seedRlvInventory` supplies a per-avatar inventory tree with stable IDs, parent
relations and an explicit shared root. `getinv` returns direct folder names with
profile-specific path matching and visibility filters.

`findfolder` and `findfolders` search the shared inventory with profile-specific
traversal, hidden-folder and separator rules. `getpath` and `getpathnew` query
existing worn attachment paths through optional `wornAttachments` item-to-root
mappings in `seedRlvInventory`. They observe attachment changes without spawning
or wearing objects. Clothing and bodypart layer selectors read `wornWearables`
in fixture worn-item order, returning the first shared folder for `getpath` or
all shared folders for `getpathnew`, including duplicates. RLVa collapses folded
folders and omits leading empty shared-root paths; Kokua preserves them.

RLV/RLVa outfit reads include `getoutfit` and `getinvworn`. RLVa also answers
`getoutfitnames`, `getaddoutfitnames` and `getremoutfitnames` using worn layers
and active clothing locks; Kokua leaves these queries unsupported. Seed wearable layers
and worn item IDs with `seedRlvInventory`; inventory replies combine clothing
with mapped live attachments. The manifest describes profile differences and
direct folded-folder queries. These reads do not wear or
remove items. See the outfit fixture documentation in `packages/vitest/README.md`.

Viewer fixtures expose opt-in `dropNext(predicate?)`, `answerNext(text, predicate?)`,
`hold()` and `release(count?)` controls on `avatar.viewer`. Tests can suppress or
replace matching query replies and defer replies and forced inventory actions
without mocking `llOwnerSay`. Release schedules held work in send order; see the
[vitest viewer documentation](../packages/vitest/README.md) for predicates, counts
and listener lifetime behavior.

Viewer fixtures also support explicit startup and session reset. Not-ready viewers
retain commands; Kokua can bypass retention for version requests, while RLVa can
flush version queries during its misc startup phase. Virtual-time collection
separates known and never-resolved issuers, and completed RLVa detach clears rules
immediately. Tests can supply viewer object-list membership independently of range
or region. Kokua also supports its legacy frame counter (first pass after 200
eligible frames, then every frame), with a configurable virtual frame rate.
Its time mode can delay the initial collection wait until the avatar de-clouds
plus a delay, or a visibility timeout. Defaults retain the 10-second time
schedule and ignore visibility. RLVa keeps its 30-second schedule. Session reset
cancels retained work and undelivered viewer replies.

Force `tpto` resolves global or named-region coordinates through explicit World
regions and records requested destinations, resulting avatar state and refusals.
Kokua truncates coordinates and ignores the supplied angle; RLVa preserves
fractions and supports radian facing. RLVa accepts hexadecimal and non-finite
coordinate scans; global coordinates use double precision and named-region
coordinates use float precision. Angles accept hexadecimal prefixes and explicit
non-finite values; numeric angle overflow and underflow fail in RLVa. Kokua
converts hexadecimal and non-finite coordinates to zero. Its overflowing integer
coordinates remain inspectably unsupported. Teleport lock and issuer-exemption behavior
is profile specific. An accepted move lands 220 ms after the command, and a later
`tpto` replaces one still on its way. Moves stand normally without granting simulator permissions. Worn objects follow
the avatar into the new region, keep hearing its viewer and get `changed`
events: at the landing for a move within the region, and 640 ms after the avatar leaves for a move to another region.
Forced location travel applies parcel landing points and facing, anywhere routing,
and diversion from blocked parcels to the nearest available location in the region.
If no location is available, travel refuses before standing. Parcel owners and
configured estate owners/managers bypass routing. Final heights use the region's bilinear terrain with a fixed 0.975 m settled
clearance. rezless excludes collision geometry, telehubs, and camera pose.

RLV/RLVa force removal covers direct shared-folder attachments with
`@detach:<path>=force` and selected or all clothing layers with
`@remoutfit[:<layer>]=force`. Bodyparts remain worn and every controller's
removal locks apply. The viewer command log exposes per-item results in
`removeResults`. Global and named `addoutfit`/`remoutfit` locks also apply to
the paired fixture's explicit `attemptWearable(itemId, wear)` clothing action.
`sharedwear`, `unsharedwear`, `sharedunwear`, and `unsharedunwear` additionally
lock explicit user clothing and mapped attachment actions by shared inventory
ancestry, including replacement of protected attachments. The paired fixture
documentation describes folded-folder and issuer-precedence differences.


Resolve captured avatar `llGiveInventoryList` offers with
`respondRlvInventoryOffer(avatar, offer, { accept, allowSharedRouting })` from
`@rezless/vitest`. Offers stay pending until the test resolves them. Shared
routing requires `allowSharedRouting: true`; omitted or false accepts into
ordinary inventory, and `accept: false` adds nothing. The inventory fixture's
`forbidGiveToRlv` setting also prevents shared routing. Acceptance appends
frozen item metadata and queues profile-specific notify messages without wearing
content. See the vitest inventory offer documentation for root and path
differences.

`getRlvViewerState(avatar, { target?, distance?, hud? })` returns a frozen array
of viewer restriction effects, each with `behaviour`, `support`, `restricted`,
and frozen `rules` containing options, exceptions and issuing prims. Omit the
context for the default target policy; provide an avatar UUID for name exceptions
or an exact prim UUID for hover text, distance in metres for nametags, and
`hud: true/false` for HUD/world hover text. Unsupported effects have
`restricted: null`. The query covers inventory, location/maps, names/nametags,
nearby lists, hover text, self visibility, note/script/texture viewing and
transparent/wireframe controls. It reports restriction policy independently of
current window openness or rendered pixels. The next snapshot reflects removal,
clear, and session cleanup.

Firestorm RLVa 2.4.2 applies UUID exceptions, self exemptions, strict issuer
checks and the smallest nametag distance (strictly inside the boundary).
Kokua RLV 2.09.35.00 shares name and nametag UUID exceptions for name censoring;
nametag hiding has no exception and also follows name hiding with the default
settings. Its self visibility, transparent/wireframe controls, strict nametag
forms and nametag distance modifiers remain inspectably unsupported.

Camera render effects share `getRlvViewerState`, which exposes texture
replacement, overlay alpha/texture/tint and touch blocking, and sphere
mode/origin/distance/value/param configuration as frozen `parameters`. Firestorm
keeps independent sphere issuers and selects overlay hierarchies; Kokua combines
spheres by mode and leaves overlays unsupported. See the
[render effect contract](../packages/vitest/README.md#camera-render-effects).


RLV avatar movement inputs use `world.attemptAvatarMovement(avatar, action)`
(or paired-fixture `move`), returning allowed/blocked outcomes and deciding
restrictions. Flight updates `AGENT_FLYING`; run locks stop the corresponding
viewer modes, with profile-specific clearing behavior. RLVa additionally
supports jump restrictions and forced flight. `getRlvViewerState` exposes hover
adjustment and RLVa idle policy; rezless does not simulate jump physics or
automatic away timers. See the vitest RLV movement documentation.

Debug commands use per-avatar `viewer.debugSettings` initial values and
`avatar.viewer.debugSettings` state. Both profiles enforce the `setdebug` lock
against other issuers and permit writes to AvatarSex and
RenderResolutionDivisor. RLVa additionally exposes the read-only AspectRatio
query. See the vitest debug settings documentation for defaults, conversion
rules and permission-setting queries.

Group fixtures use `avatar.group` as the active UUID and `avatar.groups` for
membership names and optional roles. `setgroup` locks explicit user activation
through `world.userChangeAvatarGroup(avatar, key)`. Forced changes update the
same group read by `llSameGroup` and sensors; `getgroup` replies with the active
name or `none`. Name matching, issuer exemptions and throttling follow each
profile. See the vitest group documentation.

Folder restrictions `attachthis`, `attachallthis`, `detachthis`, `detachallthis`
and their `_except` forms constrain user inventory actions and force wear/removal.
Node and subtree locks share the existing clothing and attachment checks;
exceptions grant only their issuer's locks. The paired fixture documentation
covers profile selector and exception precedence differences.

RLV payment fixtures expose `world.attemptAvatarPay` and
`world.attemptAvatarBuy`, with frozen action logs and explicit root sale information
from `world.setObjectSale`. RLVa `pay` blocks avatar payments, while `buy` blocks
object payments and original, copy or contents purchase requests. Kokua keeps
both commands unsupported. An allowed object payment goes to the owner and runs the
paid prim's `money` handlers, or the root's when the prim has none running. Pass
`{ menu: true }` to pay through the Pay menu. On a rezzed object, the viewer offers the Pay menu only when the prim or its
root has a running money handler; otherwise the payment is `unsupported` with
reason `not-payable`. A payment to an attachment goes to its wearer and runs its
handlers as on a rezzed object, while the Pay menu on an attachment pays the
wearer as an avatar, checked by `pay`, with no money event; the viewer does not
offer the Pay menu on the avatar's own attachment. Under RLVa, the viewer also
blocks the Pay menu on an avatar or its attachment while `shownames` hides that
avatar's name. Purchases capture
requests without money events. Balances, settlement and purchase inventory delivery are outside the fixture.

## Giving an object to another owner

A test can give an object away, or sell a copy of it, with the avatar calls alone: the owner
takes the object or a copy, the test puts the saved object it returns into the new owner's
inventory, and the new owner rezzes it. `attemptAvatarTake` returns the saved object as
`take.object` and adds no item to the owner's inventory.

```ts
const take = world.attemptAvatarTake(owner, linkset.prims[0]!) // { copy: true } for a copy sale
seedRlvInventory(buyer, { sharedRootId: null, entries: [
  { id: 'item', kind: 'item', parentId: null, name: 'furniture', object: take.object!, assetType: 'object' },
] })
const rezzed = world.attemptAvatarRez(buyer, 'item', { x: 10, y: 10, z: 20 }).object!
rezzed.advanceTime(100)
```

A take removes the object from the world; with `{ copy: true }` the original
stays, and rezless refuses a copy of an object the owner cannot copy with reason
`no-copy`. The rezzed object has new keys and belongs to the buyer: its scripts
get `on_rez(0)`, then a `changed` event with `CHANGED_OWNER` set, and hold no
permissions. When the owner rezzes the saved object themselves, its scripts keep
their permissions and no `changed` event carries `CHANGED_OWNER`. Other events
come as they do for any take and rez. A seat someone sat on when it was taken
gets `changed` with `CHANGED_LINK` after `on_rez`, in the same event as
`CHANGED_OWNER` for the buyer, and a Take Copy of a physical object that is
still settling can give the original a `moving_end`.

`seedRlvInventory` replaces the avatar's whole inventory fixture, so if the test seeded the buyer
before, pass that configuration again with the item added to its entries. Giving the item this
way applies no next-owner permissions: set `take.object!.prims[0]!.permMask` to the masks the
buyer should get. The take and the rez go through the avatars' viewers, so RLV restrictions can refuse them
(the rez under `rez` or `interact`); the result's `status` is then `blocked`.

A copyable item stays in the buyer's inventory for later rezzes. A no-copy item
leaves the buyer's inventory when the buyer rezzes it, so a second rez returns
`unsupported` with reason `item`. The item is no-copy when the buyer cannot copy
it, one of the object's prims, or anything in a prim's contents. An item seeded
with its own masks (`content`) applies them to the rezzed object. When the saved
object belongs to someone other than the avatar rezzing it, the item's base and
owner masks limit each prim's, and every prim gets the item's next-owner mask.
When its owner rezzes the item, each prim keeps its own base and owner masks,
even when the item is no-copy because of something in its contents. The owner's
own item gives every prim its next-owner mask when `content.nextOwnerEdited` is
set, as when the owner changed the item's next-owner permissions in inventory,
and the root prim's next-owner mask otherwise, as for an item left as taken or a
Take Copy of another avatar's object. Wearing the item with an RLV command
applies its masks the same way, and the worn prims keep them through a detach
and a later rez. An item seeded without its own masks leaves every prim's masks
as they were saved.
