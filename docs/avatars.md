# Avatars

## Avatar names and info

Add an avatar with `world.addAvatar({ region, key, username, displayName, name,
size, info, language, position, group, friends, visualParams })`. Only `region`
and `username` are required. `name` is the legacy sensor name. Returned avatars
are mutable, so a test can move them or change an `AGENT_*` mask between events.
`friends` accepts UUIDs and becomes a mutable `Set`. `visualParams` maps supported
numeric parameter IDs to values in `[0, 1]`; unset supported parameters read 0.
Size defaults to `<0.45, 0.6, 1.9>`, flags to 0, and shared language to empty.
Display name defaults to `name`, then `username`.

An avatar stands with its centre 0.975 m above the ground or the top of a solid
object, so over ground at 22 place it at z 22.975. By default rezless keeps the
position a test gives an avatar, even in the air, and the avatar walks along at
that height. Create the world with `new World({ placedAvatarsFall: true })` to
have an avatar on its feet fall from where `addAvatar` or a set `position` puts
it, as a teleported avatar does in Second Life. The fall starts one frame (22
ms) after the placement, so the position reads as set until the test advances
the clock that far. It lands on the terrain or a solid object below, and one
placed up to 0.1 m above its floor settles onto it. An avatar that flies or sits
keeps its place.

Avatars in rezless wear no attached prims, so an SLua script that sleeps and then
stands its sitter with `llUnSit`, `llBreakLink` or `llBreakAllLinks` goes on in
the same frame, and a link message it sends next runs before `changed`. In
Second Life a sitter wearing hundreds of attached prims, or a frame with much
other work, holds the caller into the next frame, and every script gets
`changed` first. Add the avatar with `standTakesFrame: true` to test that order.

`llGetObjectDetails` reads an attachment point from either the root or a child prim.
`OBJECT_TEMP_ATTACHED` is 1 only for the root of a temporary attachment; children
and normal attachments return 0. Rezzed objects return 0 for both attachment flags.
`llGetObjectPrimCount` reads 0 for any prim of a worn object, from its own
scripts and from other objects. `llGetNumberOfPrims` and `OBJECT_PRIM_COUNT`
still count its prims. In `attach(NULL_KEY)` a detached object still reads 0
from `llGetObjectPrimCount`, its prims from `OBJECT_PRIM_COUNT` and 0 from
`OBJECT_ATTACHED_POINT`. For other objects its key is gone by then.

`OBJECT_SERVER_COST` is half a point for each prim and a quarter for each
script the region counted when it last calculated the cost, capped at one point
per prim. Second Life recounts the scripts when the object rezzes or attaches
from inventory, when prims link or unlink, when an avatar sits or stands, when
the owner or a script removes a script, when a child prim moves or turns in the
object, and when a prim's size, shape, physics shape type, physics, or
temporary status changes, including `llDerezObject(id, DEREZ_MAKE_TEMP)`.
Turning a child prim with `llLookAt` or `llRotLookAt` does not trigger a
recount. Adding a script counts only the scripts already present, so a new box
with one script reads 0.5 until one of those changes and 0.75 after.
`loadLinkset` builds such a box, leaving its last script uncounted. Call
`linkset.recountScripts()` to get the value an object fresh from inventory
reads. A stopped script counts, and LSL and SLua scripts count the same. A
seated avatar reads the cost of the object it sits on, and 0 when it stands.
`PRIM_PHYSICS_SHAPE_TYPE` keeps its value when a script sets an unknown type,
or `PRIM_PHYSICS_SHAPE_NONE` on a root prim.

`llSetStatus` flags belong to the object. A script in any prim sets and reads
the same flags, and `PRIM_PHYSICS` and `PRIM_PHANTOM` read the same for every
link. A new object has `STATUS_ROTATE_X`, `STATUS_ROTATE_Y` and
`STATUS_ROTATE_Z` set, and `STATUS_CAST_SHADOWS` never reads as set. Linked
prims take the new root's flags. A prim unlinked from an object keeps its
physics and phantom flags and gets a new object's other flags.

`llGetObjectDetails` reads avatars in the caller's region. Position, rotation,
velocity and size use the live avatar fixture; a seated avatar reports its seat's
root and link number, and includes the seat in its mass. Supply resource totals
with `objectDetails`, for example `{ mass: 80, primCount: 5, scriptMemory: 131072 }`.
These totals include worn objects and remain explicit fixture values when
attachments change. Mass is in kilograms, script memory in bytes and script time
in seconds. Unset totals are zero except health 100, render weight -1, available
attachment slots 38 and animated slots 3. `groupTag` supplies the displayed group
tag; body shape uses `visualParams[80]` and hover height uses `movement.hoverOffset`.

`llGetDisplayName`, `llGetUsername`, `llName2Key`, `llGetAgentInfo`,
`llGetAgentLanguage`, `llGetAgentSize` and `llGetVisualParams` query avatars in
the script's region. `llRequestUserKey` searches all World avatar usernames and
answers every script in the prim through `dataserver`, with a UUID string or
`NULL_KEY`. An owner gets about 20 lookups per 10 seconds in each region, counted
over a sliding window. A call past that limit returns `NULL_KEY`, says an error
message on `DEBUG_CHANNEL`, and receives no answer; rezless refuses further
calls for the rest of that 10-second period and all of the next, and longer if
calls keep exceeding the limit.
`llGetAgentList` uses parcel fixtures for parcel scopes and rejects
nonempty options. `llIsFriend` reads fixture friendships; `llSameGroup` compares
the object's group with an avatar's active group, another object's group, or a
literal group UUID. A rezzed object is in the group set for it in
`world.sensorProperties`, and a worn object is in its wearer's active group.
`OBJECT_GROUP` and `llDetectedGroup` read the same group.

These fixtures do not simulate name caches, child agents, historical usernames,
lookup throttles, or physics and animation changes to info flags beyond seating.
Positive friendship, foreign-avatar groups, successful Resident-name lookup, and
multi-avatar parcel filtering follow the wiki and need another avatar for
in-world validation. In-world probes on Aditi in SLua Tideland on 2026-11-01
measured the single-avatar queries, name parsing, dataserver replies, visual
parameters, group changes, and standing/sitting/flying/type/away/busy flags.

## Sitting and teleporting

Use `world.sitAvatar(avatar, prim)` and `world.standAvatar(avatar)` to seed
simulator seating independently of viewer restrictions. Explicit user attempts
use `world.userSitAvatar(avatar, prim, offset?)` and `world.userStandAvatar(avatar)`;
both return whether rezless accepted the action. `avatar.sittingOn` identifies the occupied prim. A sitter is a
child of the object's root: it moves with the root and stays put when its seat
prim moves or a script edits the sit target, which affects only future sits. Deleting the object clears occupancy. Seating updates
`AGENT_SITTING` and `AGENT_ON_OBJECT`, clears movement bits, and fires
`changed(CHANGED_LINK)` throughout the object. The sit-target readers return
the avatar that took the sit target when it sat, for as long as it sits there,
even after a script changes or removes the sit target. An avatar that sat before
a script set the sit target never takes it. `llSitOnLink` requires an allowed
experience and an accepted avatar; `llUnSit` needs no runtime permission for a
sitter on its own object. Land ownership also permits unsitting other sitters.

`world.sitAvatar` seats the avatar regardless of sit flags. The wiki says
`SIT_FLAG_SCRIPTED_ONLY` leaves scripted sits open; in-world probing did not
measure that because `llSitOnLink` needs an experience.
`world.userSitAvatar(avatar, prim)` sends a viewer sit request, and Second Life
refuses it for `SIT_FLAG_SCRIPTED_ONLY`. The request takes the asked-for prim's
sit target when it is free and not scripted-only, and otherwise the first such
target in link order. With no sit target to take, one scripted-only prim
anywhere in the object refuses the request: the call returns `false` and no
script in that object gets an event. An avatar sitting on another object stands
up from it, and one sitting on the ground stays there. rezless refuses
`@sit:<key>=force` the same way.

A sit request on another prim of the object the avatar already sits on leaves
it where it was, as in Second Life: it stays on its prim, no script gets an
event, and the seat's scripts keep their controls and camera control.
`world.sitAvatar` still moves it.

One avatar holds a sit target. A sit request on an object whose sit targets
are all taken seats the avatar on the prim it asked for, where and within the
reach it would sit on a prim without a sit target (below), unless the object
has a scripted-only prim. An avatar seated beside a sit target never takes it
over when the avatar holding it stands. `world.sitAvatar` seats an avatar on a
prim other avatars sit on; when another avatar holds the prim's sit target, it
places the new sitter at the prim's centre or at the placement the test passes. rezless refuses a sit request that
would seat the avatar where another sitter already is with `CantSitNoRoom`, and
an avatar sitting on another object stands up from it. It seats the avatar at
its spot when the other sitter is anywhere else. Second Life, with another
sitter within about half a metre to the side or above, or 1.2 m below, refuses
the request or seats the avatar higher, lower, to one side or at the spot
itself. The result changes with the camera, the sitter's rotation, and from one
try to the next, and no known rule fits all cases.

A prim without a sit target is out of reach more than 8 m away, unless
`world.setSitResponse` gives it a response. Second Life's rule for that reach
is not known, and 8 m from the prim's centre is an approximation: it matches 70
of 113 requests measured with prims of several sizes, shapes, turns, and
heights, and 14 of 21 with prims tilted about X or Y. rezless refuses a sit
request on a prim out of reach as well, and again an avatar sitting on another
object stands up from it. A sit target seats the avatar at any distance in the
region.

A sit request seats the avatar on a prim without a sit target where Second
Life does on a box. rezless traces the line from a point 3 m behind the avatar
and 1.94 m above it to the prim's centre. Seen from above, it leaves the prim
through a side. The avatar sits 0.09 m out from that side, in line with where
the line first meets the prim, and 0.63 m above the prim's top. It sits
upright, facing out from that side, and `PRIM_POS_LOCAL` and `PRIM_ROT_LOCAL`
of its link read that spot. In Second Life this holds for boxes with an axis
vertical and upright cylinders; a cylinder more than 1% longer one way than
the other acts as the nine-sided polygon whose corners lie on its oval every
40 degrees round it, counted the way the oval is drawn from a circle
stretched along its axes, starting at +X. Spheres, tori, most prisms and tilted prims seat the avatar
elsewhere; rezless seats it on them by the same rule. The point 3 m behind
and 1.94 m above is where a viewer's camera rests:
`world.setAvatarCamera(avatar, position)` moves the camera to a region
position, and the line then starts there;
`world.setAvatarCamera(avatar)` and a teleport put it back. A click on the
prim, the `offset` of `world.userSitAvatar` from its centre in region axes as
a viewer sends it, moves the line's end from the centre to that spot on the
prim's surface: a click on a box's side seats the
avatar where the line first meets the box, and so does a click on a
cylinder's side. Where the line from above meets a box's or a cylinder's top
first, with or without a click, the avatar sits at a side, in line with the
spot where it met: rays across the top from that spot towards the camera,
away from it and towards the avatar each reach the edge, and the avatar sits
at the side or tangent there nearest the spot, facing out from it. Its
rotation gives its heading in the region in (-120, 240] degrees, and
`PRIM_ROT_LOCAL` reads that over the prim's rotation. Where two
are equally near, rezless takes the side towards the camera, then the one
away from it; Second Life follows no fixed order there. Second Life refuses
some clicks low on a side of some box sizes, depending on the camera's angle,
and rezless seats them. Clicks on spheres seat the avatar elsewhere in Second
Life, and on a prism it can sit a few centimetres lower, or 0.5 m lower at an
end. `world.sitAvatar` without a
placement seats the avatar on the prim's sit target, or at its centre when it
has none.

`world.userSitAvatarOnGround(avatar)` is a ground sit from the viewer's own
menu. In RLVa it returns `false` under `@sit`, and under `@unsit` while the
avatar sits, on an object or on the ground; no other seating restriction
blocks it. From an object the avatar stands first and sits on the ground once
the region has stood it up; when `@standtp` sends it back to where it sat
from, it stays standing there. Kokua checks `@unsit` at once, and `@sit` and
`@interact` when it asks for the ground sit, after any stand. Every viewer
returns `false` while the avatar flies and isn't sitting, since its menu item
is disabled then.

`avatar.viewer.alerts` lists what the region had the viewer show, each with
`name`, `message` and the clock time `at`. A sit request refused for
`SIT_FLAG_SCRIPTED_ONLY` adds `CantSitNoSuitableSurface`, "There is no suitable
surface to sit on, try another spot.", unless the avatar sits on that object
or the message last showed 10 s ago or less. A request refused for a prim out
of reach adds nothing. A request refused because another sitter is at the
spot adds `CantSitNoRoom`, "No room to sit here, try another spot.".

A seated avatar is a link of the object, numbered after the prims. rezless
numbers multiple sitters in seating order, and later sitters move down a link
when an earlier one stands. The first other link of a lone prim with several
sitters is the first sitter. `llGetNumberOfPrims` counts it, `llGetObjectPrimCount` does not, and a
lone prim is link 1 instead of 0 while someone sits on it. `llGetLinkKey`,
`llGetLinkName`, `llGetObjectLinkKey` and `llGetLinkPrimitiveParams` read the
avatar at its link number. `llSetLinkPrimitiveParams(Fast)` moves the sitter
with `PRIM_POS_LOCAL`, `PRIM_ROT_LOCAL`, `PRIM_POSITION` and `PRIM_ROTATION`,
all relative to the root; any other rule on an avatar link does nothing and
ends the rule list. A new rotation reads back at once through `PRIM_ROT_LOCAL`,
but `PRIM_ROTATION`, `OBJECT_ROT` and the avatar's attachments show it 0.311 s
later. Until then they give the old local rotation times the root's current one.
On sitting down the old local rotation is the rotation the avatar stood at; on
moving to another seat, or when relinking gives the object another root, it is
the local rotation shown before. An avatar that stands faces the local rotation
it showed, not turned by the root. `LINK_SET`, `LINK_ALL_OTHERS`
and `LINK_ALL_CHILDREN` reach the prims only. Unlinking a prim stands everyone seated on the object; linking
keeps them seated where they are. Media set through an avatar link with
`llSetLinkMedia` stays with the avatar.

In most link-taking calls a link number below `LINK_THIS`, such as -5 or -100,
names the first link that is not the caller: link 2 from the root, the root
from a child, and the sitter from a lone prim someone sits on. Calls that take
`LINK_SET`, `LINK_ALL_OTHERS` and `LINK_ALL_CHILDREN` as groups of prims read
it that way. In-world probes in Second Life measured this behavior for `llMessageLinked` and the
calls that set prim parameters, colour, alpha, texture, material, and sit flags,
the link sound calls, `llSetLinkTextureAnim`, and `llLinkParticleSystem`. The
link sound calls and `llSetLinkTextureAnim` also reach seated avatars: the
three group flags take every sitter as well as their prims, and a link number
that names a sitter gives that avatar the sound or animation. Read them from
`world.avatars[i].sound` and `world.avatars[i].textureAnim`. Particles never
reach an avatar. Calls that take one
link (`llGetLinkKey`, `llGetLinkName`, `llGetLinkSitFlags`,
`llAvatarOnLinkSitTarget`, `llLinkSitTarget`, `llSetLinkCamera`, the link media
calls) read the three group flags as the first other link as well.
`llGetLinkPrimitiveParams` returns an empty list for the three flags, and a
`PRIM_LINK_TARGET` inside it takes one link, counted from the link the read
started on and not from the calling prim. `llGetLinkNumberOfSides`,
`llIsLinkGLTFMaterial` and `llGetObjectLinkKey` answer `LINK_THIS` and no other
negative number. `llBreakLink` reads `LINK_THIS` as the root and every other
negative number as link 2, whichever prim calls it.

Link 0 is the root when a child prim calls and names nothing when the root
calls. A lone prim is link 0 until an avatar sits on it. In-world probes
measured this rule for the calls above. `llGetObjectLinkKey` reads link 0 as the
root from any prim, `llBreakLink(0)` does nothing, and `llSitOnLink` keeps its
own rule, which needs an experience to measure. `llGetLinkSitFlags` and
`PRIM_SIT_FLAGS` report `SIT_FLAG_SIT_TARGET` while the prim has a sit target;
a script cannot set that bit. `PRIM_ALLOW_UNSIT` and `PRIM_SCRIPTED_SIT_ONLY`
are the matching bits of the sit flags. The link that the call named says any
media error: that prim, or the seated avatar from where it sits. The calling
script's `chat` keeps the error, with `from` set to that link's key when it is
not the script's own prim. Objects the avatar wears hear it from the avatar.

With `standtp=n`, user stand, force unsit, `llUnSit` and seat deletion return the
avatar to its saved global origin. Viewer object-sit requests save that origin;
Kokua also saves it when a new standtp rule is added. RLVa refuses another object
sit while seated under standtp and ignores a zero global origin. Kokua requires
direct parcel teleport routing. Return travel bypasses teleport restrictions,
preserves facing and delivers attachment teleport and region changes after virtual
time advances. Existing unsit checks still decide whether a viewer stand may begin.

`llSetAgentRot` requires animation permission and changes yaw. A rotation
requested while sitting applies when standing. `llTeleportAgent` and
`llTeleportAgentGlobalCoords` require teleport permission from the owner, or
an accepted experience. Holding someone else's teleport permission gets
"Script trying to teleport agent without current permission!". rezless ignores a target avatar outside
the region without an error. A non-owner who granted the permission
gets "Teleport LSL functions can only teleport the owner of the object."
Temporary attachments reject teleport calls and new
teleport-permission requests. Accepted teleports stand a sitter and move the avatar fixture.
Read attempts, including denials, through `s.teleportRequests`; `accepted`
means script checks passed, not confirmation from a remote simulator. Local
look-at vectors denote positions; cross-region vectors denote directions.
Map landmark asset UUIDs to `{ region, position }` in `world.landmarks`.
`llTeleportAgentHome` requires parcel ownership under both the script and target avatar and sleeps
five seconds. Supply `avatar.home` or the `addAvatar` option `home` to move to
a virtual destination; without it, rezless records an authorized home request
without moving the avatar.

`world.logOffAvatar(avatar)` logs an avatar off. A seat it sits on gets
`changed(CHANGED_LINK)` and its sit target becomes free again; scripts that hold
permissions for the avatar keep them. Its worn objects return to its inventory
without an `attach` event, and rezless deletes temporary attachments.
Its viewer session ends as on a relog, so RLV restrictions and pending replies
clear, and at logon the viewer starts up again according to its `viewer` options.
Until it logs on, scripts read it as no avatar at all: empty names, a zero
size, `llGetObjectDetails` `[]`, no `llGetAgentList` entry, and nothing for a
sensor. `llRequestAgentData(key, DATA_ONLINE)` about it answers `"0"` by itself
0.15 s after the call, and `"1"` once it has logged on again; for an avatar
that has never logged off, the test still answers.
`world.logOnAvatar(avatar, { region?, position? })` brings it back where it
logged off, or at the requested region and position. It falls to the ground as
after a teleport and does not sit again. Two seconds later, rezless reattaches
its worn objects: each script gets `on_rez(0)` and then `attach`, with its
variables and permissions kept, and every prim gets a new key. Each returns
`false` when the avatar is already logged off or on. `linkset.attachToAvatar`
throws for an avatar that is logged off.
`world.avatars` lists only the avatars that are logged on, and
`world.loggedOffAvatars` the others, in the order they logged off.
`world.avatarByKey(key)` finds an avatar in either list, ignoring the case of
the key, and returns `undefined` for a key it does not know.

Sitting plays `sit`, or `sit_ground_constrained` on the ground. On a sit
target the avatar's local position is the target offset plus `<0, 0, 0.4>`,
less `llRot2Up(rotation) * 0.05` for the target rotation: 0.35 m above an
unturned target. Sensors, touches, `OBJECT_POS` and the avatar's link read that
position.

The model does not simulate other avatar skeleton offsets, occupied avatar links in
prim counts, parcel access/routing, group land powers, teleport throttles,
viewer smoothing, or network failures.
Successful forced seating needs an experience-enabled parcel for in-world
validation. In-world probes did not test cross-region or real home teleport
success because i Doll must stay in SLua Tideland.

## Moving by held keys

`world.holdKeys(avatar, keys)` holds movement keys down for an avatar, the way its viewer does, until `world.releaseKeys(avatar, keys?)` lets them go (all of them when `keys` is left out). The keys are `"forward"`, `"back"`, `"left"`, `"right"`, `"turnLeft"`, `"turnRight"`, `"up"` and `"down"`. `world.heldKeys(avatar)` lists the ones held. `world.setFlying(avatar, on)` presses the viewer's Fly or Stop Flying button; RLV `@fly` restrictions refuse it as they refuse `world.attemptAvatarMovement(avatar, "fly")`, and it returns the same action record.

Step the clock with `world.advanceTime(ms)`, which works in a world with no linksets, or with `advanceTime` on any linkset or script in the world; `world.clock.advance(ms)` moves the time without moving the avatar. As the clock steps, rezless moves the avatar and keeps `llGetAnimation`, the `AGENT_WALKING`, `AGENT_CROUCHING`, `AGENT_FLYING` and `AGENT_IN_AIR` flags, the avatar's position and its velocity (`OBJECT_VELOCITY`, and `llGetVel` in anything it wears) in step, frame by frame. The speeds and timings are fixed values measured in Second Life:

- **Walking.** A direction key walks the avatar at 3.2 m/s in that direction relative to where it faces, diagonals included, reading "Walking" with `AGENT_WALKING`. When the keys come up it slows evenly and reads "Standing" 0.42 s later, about 0.67 m on. With always-run on (`AGENT_ALWAYS_RUN`, from `world.attemptAvatarMovement(avatar, "alwaysrun")`) it sets off at 5.13 m/s instead and reads "Running" after 0.25 s.
- **Settling.** A walk that used back, left or right settles once it stops, crouched or running too: it reads "Turning Left" or "Turning Right", playing `turnleft` or `turnright`, without `AGENT_WALKING`. Settling doesn't change the avatar's heading. After a walk back it reads "Turning Left" from 0.6 s after the keys come up, for 0.8 s. After a walk with a side key it reads the turn away from that key, from about when it comes to rest: for 0.85 s with back held too, 0.65 s alone and 0.4 s with forward. A forward walk started before a walk back's settling shows reads "Turning Left" for 0.25 s once it rests. Scripts get no `control` event from any of it. Pressing a movement key that moves the avatar, flying, sitting or a teleport ends it.
- **Turning.** The turning keys turn the avatar at 90°/s. Scripts see the turn start 0.6 s after the press and end 0.5 s after the release, so a 2 s press turns it about 171°. A standing avatar reads "Turning Left" or "Turning Right" from 0.75 s after the press until 0.22 s after the release.
- **Crouching.** Down on the ground reads "Crouching" with `AGENT_CROUCHING` until it comes up. With a direction key as well the avatar creeps for 0.71 s, then reads "CrouchWalking" with both flags at 2 m/s; letting go reads "Walking" while it slows.
- **Jumping.** A press of up reads "PreJumping" for 0.65 s, then "Jumping" with `AGENT_IN_AIR`, leaving the ground at 8.82 m/s under 9.8 m/s² gravity: about 3.97 m up and 1.8 s in the air. It then reads "Landing" for 0.65 s and "Standing". Each press jumps once, but up still held 0.52 s after the press flies instead, as RLV restrictions allow, climbing "Hovering Up". A direction key held through the jump walks on during "PreJumping", pushes the avatar toward 5 m/s in the air and walks on at once after landing.
- **Flying.** Taking off from the ground reads "Hovering Up" for 0.36 s and rises 2.65 m, then "Hovering". Up and down climb toward 16 m/s ("Hovering Up") and sink toward 23 m/s ("Hovering Down"), never below the ground. A direction key flies toward 16 m/s, reading "FlyingSlow" until 9 m/s and "Flying" after; letting go coasts down, "FlyingSlow" below 4 m/s and "Hovering" below 2 m/s. Flying sets `AGENT_IN_AIR` throughout. Down held at the ground lands the avatar 0.3 s after it gets there, reading "Landing", unless it flies faster than 4 m/s.
- **Falling.** Stopping flight in the air reads "Falling Down" with `AGENT_IN_AIR` and falls under gravity to the ground, whether the Stop Flying button, an RLV restriction or command, or `world.attemptAvatarMovement(avatar, "land")` stopped it. Landing below 11.6 m/s reads "Landing" for 0.65 s, below 16.4 m/s "Soft Landing" for 1.4 s, and faster "Standing Up" for 2.8 s. RLV's forced fly takes off as the Fly button does; `world.attemptAvatarMovement(avatar, "fly")` only sets `AGENT_FLYING`.
- **Walking off an edge.** A walker keeps to its floor going down as long as that takes no more than 3.6 m/s downward: down a 44° slope walking, or a 30° slope running. Where the floor drops away faster, at an edge or down a steeper slope, the avatar falls under the same gravity from the moment its centre passes the edge. For its first 0.3 s in the air it keeps reading what it read on the ground ("Walking", "Running" or "CrouchWalking") and moves on as on the ground: at its walking or running speed, or slowing to a stop if the keys came up. From 0.3 s it reads "Striding" with `AGENT_IN_AIR` and without `AGENT_WALKING` and `AGENT_CROUCHING`, and a crouch-walk goes on at walking speed. Second Life flickers between "Striding" and "Walking" every other frame here; rezless reads "Striding" throughout. From 0.55 s it reads "Falling Down", and from then a direction key pushes it across toward 14.4 m/s, picking up about 5 m/s in 2.5 s; without one it keeps its speed. A drop of up to about 0.4 m ends before any of this shows, and the avatar reads "Walking" all the way down. A fall that ends before "Falling Down" walks on, slows or stands as on the ground; an avatar that comes to rest in the air stands only once it lands. Below 11.6 m/s a fall that read "Falling Down" lands "Landing" for a moment, then walks on with a direction key held, or reads "Walking" with `AGENT_WALKING` at rest for 0.1 s and then "Standing"; faster falls onto level ground land "Soft Landing" or "Standing Up" as other falls do. Down held from before "Falling Down" doesn't crouch the avatar after landing, even if it comes up and goes down again in the air; only a press after landing crouches. Down first pressed during "Falling Down" crouches as the avatar lands. An avatar getting ready to jump when it crosses an edge falls still reading "PreJumping", without `AGENT_IN_AIR`, and its jump adds 8.82 m/s upward to the speed it is falling at.

An avatar on the terrain or on the top of a solid object, one that is neither phantom nor volume detect, stands 0.975 m above it, over the region's `ground`, under the `water` as on land. As it walks it keeps to that floor up any slope of the terrain and down a floor that drops away no faster than the limit above; `llGetVel` shows it moving up or down the slope. Where the floor drops away faster, it walks off the edge. It climbs an object's surface up to 80° steep walking, 84° running and 70° crouch-walking, slowing as the surface steepens: walking, it goes about 2.5 m/s across a 30° surface, 1.2 m/s across a 55° one and 0.35 m/s across a 75° one; running, about 3.9, 1.7 and 0.5 m/s. Climbing across the fall line it keeps that speed along its path, and a jump while climbing leaves at it. Running up a surface 40° or steeper reads "Walking". It steps up onto an object's top up to 0.75 m above its feet, walking, running or crouch-walking, rising in place while a key pushes it on; running, it reads "Walking" as it goes up. Let go partway up, it drops back to the floor. An avatar standing higher, on an object rezless doesn't model, keeps its height as it walks, unless the world has `placedAvatarsFall`. Falls, jumps from the terrain or an object, and flights brought down with down held land on the terrain or on the top of a solid object, standing as high above it as above the terrain. A phantom or volume detect object lets the avatar fall through. An object that rises under an avatar, standing or walking, lifts it. Keyframed motion carries it at its height, as Second Life does at up to 10 m/s, with `llGetVel` reading the object's speed. When the rise stops, the avatar goes on up at that speed and falls back onto the object; when the object is derezzed, the avatar goes on up the same way and falls to whatever is below. Second Life throws it less high, about 1 m after a 5 m/s rise and 3 to 3.3 m after a 10 m/s one. A walker on a keyframed object keeps its walking speed in rezless; in Second Life it slows to about 1.6 m/s and its animation state flickers between walking, standing and turning. An object moved up in steps, as `llSetPos` moves it, pushes the avatar back out of it: the avatar rises behind it, further behind the faster it rises and never faster than 1 m/s, and a walker walks on. Once the object's top is more than about 0.3 m above the avatar's centre, the avatar falls through it. Steps of up to 0.2 m every 0.2 s carry it; steps of 0.25 m and more leave it further behind with each one until it drops through. A child prim moved up in steps pushes a walking or turning avatar the same way but passes through one standing still, which keeps its height. While Second Life pushes an avatar up in steps of 0.1 m or more, it shows a slower `llGetVel` than the avatar rises at, after 1.5 to 2.3 s it reads "Walking", "Striding" or "Falling Down" with the matching flags, and a walker stops moving across. When the steps stop, a standing avatar settles up to 0.1 m short of the top. rezless shows no vertical speed while it pushes, keeps the avatar's state and settles it on the top. Worn objects hear `moving_start` once a rising object starts to carry or push the avatar, and `moving_end` once it comes to rest, after any throw has landed; a child prim passing up through a standing avatar sends neither. Second Life sends that `moving_start` sooner, and while it pushes an avatar up in steps it can also send `moving_end` and `moving_start` again before the avatar comes to rest. An avatar on its feet falls, or steps down, onto what is under it once the object it stands on is deleted, moved away, lowered, turned from under it, made phantom or made thinner, whether it is standing still, crouching, turning or walking. It reads "Standing" (or what it read), then "Striding" with `AGENT_IN_AIR` and "Falling Down", and lands, as a walk off an edge does; Second Life also reads "Walking" now and then from 0.3 to 0.6 s. An avatar standing or crouching in place keeps its state for the first 0.35 s, so a 0.5 m drop leaves it standing or crouched, and a crouching one stands once a longer fall lands. An avatar landing from a fall falls on in the same way: "Landing" gives way to the drop at once, while "Soft Landing" and "Standing Up" play on as it falls, then it reads "Falling Down" if it is still in the air. Keyframed motion down carries it at its height and the object's speed, as Second Life does at up to 10 m/s, and carries it across with the object too, with `llGetVel` reading the object's speed, but doesn't turn it with an object that turns. Carried across into a fixed object too high to step onto, it passes through at its height. Only the motion's own travel carries the avatar: an object a script moves while its motion starts, or while it is paused, leaves the avatar behind. Worn objects hear `moving_start` a frame after an avatar at rest starts down and `moving_end` a frame after it lands, even for a step down of 0.1 m. Second Life avatars fell at about 9 m/s² in these falls, so a fall that lands "Soft Landing" just over 11.6 m/s in rezless can land "Landing" there. In Second Life, an avatar that `llGetAgentInfo` reports with `AGENT_AUTOMATED` kept its height, standing still, above an object made phantom, made thinner or lowered as a child prim; rezless doesn't model that. An avatar placed in the air with no floor under it keeps its height, unless the world has `placedAvatarsFall`. A worn `llMoveToTarget` that lifts an avatar on its feet more than 0.5 m above its floor holds it in the air, reading "Falling Down" with `AGENT_IN_AIR`, until it lets go, even where a new target brings it lower. There its turning keys turn it, up held for about half a second or the Fly button flies it from where it hangs, and its other keys don't move it. A flying avatar that stops flying while a worn target pulls it is held the same way, and so is one the pull carries off an edge or catches as it falls. Its worn objects hear `moving_end` once it hangs within about 2 mm of the target. Once the last worn target lets go, the avatar falls and lands, and if it was still on its way up it rises on for a moment first; its worn objects hear `moving_start` as it falls and `moving_end` as it lands, or as it hangs still again if a target catches it on the way down. Lifted more than 0.1 m and up to 0.5 m, it stands where the target holds it and stays there once let go; lifted 0.1 m or less, it settles back onto its floor. Where it holds or drops the avatar doesn't depend on how the clock is stepped. Second Life reads "Walking" and "Striding" in turn, with `AGENT_IN_AIR` on and off, while it holds an avatar from about 0.5 to 1 m up or pulls one off an edge at its floor's height; rezless reads "Falling Down" there. About 0.45 m up, Second Life sometimes drops the avatar once let go and sometimes leaves it standing. Walking into an object's side, a surface too steep to climb or a top too high to step onto isn't modelled: the avatar walks on through the object at its height. In Second Life it stops against the object, or climbs a surface a little too steep part of the way and slides back off. Pathfinding and walking into another region aren't modelled either; the avatar stops at the region edge. Second Life also lands a fall onto a steep slope in its own way, which rezless doesn't model.

Scripts holding `PERMISSION_TAKE_CONTROLS` from the avatar get `control` events from the same keys: the press, one event per agent update (every 42 ms) while a key stays down, and the release. Keys a script took with `pass_on` FALSE don't move the avatar. `s.sendControl(level)` still sends controls directly without moving anyone. Worn objects hear `moving_start` 0.22 s after the avatar sets off and `moving_end` 0.12 s after it comes to rest. A sit or teleport stops the movement and sets the avatar's velocity to zero, even one the test set: a seated avatar reads zero, and a teleported one reads zero when it arrives. Keys still held keep sending `control` events and move the avatar again once it stands or arrives. Logging off lets go of every key.

Double-tapping a direction key runs only when a viewer setting allows it, and then runs as always-run does, so a test turns on always-run instead.

### Moves by goal

`world.walkAvatar(avatar, to, { run? })`, `world.flyAvatar(avatar, to)` and `world.jumpAvatar(avatar)` play out a whole move by pressing and releasing the keys above at the right times, so scripts see the same states, flags, position, velocity and `control` events as when a test holds those keys itself. `to` is a position in the avatar's region. Each returns a promise that resolves once the move is over. Nothing moves until the clock does, so advance the clock past the move with `world.advanceTime(ms)`, then `await` it.

- **`walkAvatar`** stops flying first if the avatar flies and waits until it stands. It holds a turning key until the avatar faces `to`, then holds forward and lets go so the avatar comes to rest on `to`, within a few millimetres. With `run` it turns always-run on for the walk and off again after it, unless it was already on; if always-run is refused, it walks. The avatar slows over 0.67 m walking and 1.08 m running once forward comes up, so it doesn't walk to a target closer than that. Only the horizontal position counts; the avatar follows its floor. A walk that crosses an edge falls and comes to rest where the fall leaves it, short of or past `to`, and resolves once the avatar stands after landing. A coasting avatar doesn't step up onto anything, and once forward has taken it up a step it coasts the whole way on from the top. So for a `to` less than half that coast past a step's edge, it stops at the foot of the step instead.
- **`flyAvatar`** presses the Fly button if the avatar walks and waits until the take-off ends. It turns to face `to`, then holds forward and up or down together, letting go of each so the avatar coasts to a hover at `to`. A key only takes effect at the next frame, so the avatar stops within about 0.25 m of `to` across and 0.4 m up or down. It never aims below the ground or a solid object under `to`.
- **`jumpAvatar`** waits until the avatar stands still, then taps up for 0.1 s, short of the hold that flies, and resolves once the avatar stands again.

A helper throws at once if the avatar isn't in the world, sits, holds keys already or is on another helper's move. Its promise rejects if the avatar can't fly or jump, for example under an RLV `@fly` or `@jump` restriction or, for a jump, while it flies. It also rejects if, during the move, the avatar sits down, is teleported or logs off, or takes off or stops flying against the move. It lets go of its keys first, and turns always-run off again if it turned it on. Before it starts, a helper waits until a turn made by hand, or the settling after a walk, has played out.

### Pushing an avatar

`world.pushAvatar(avatar, change)` changes the avatar's velocity by `change`, in m/s in the region frame, the way a shove or a push from `llPushObject` does in Second Life. The avatar's movement plays it out from its next frame, so nothing moves until the clock does, and pushes made at the same moment add up. Give the speed the push should add, not an impulse: Second Life's first readings after a push are a little lower, because the speed has already faded by the time a script reads it. Held keys stay held. Scripts' own `llPushObject` calls on an avatar still don't move it.

- **Standing.** A push across slides the avatar over its floor, reading "Standing" with no new flags, and fades by about a sixth every 0.05 s until it stops 0.4 s after the push: about 0.2 m for each m/s of the push. From 0.35 s until it stops it reads "Walking" with `AGENT_WALKING`. A second push adds to what is left of the first, and the slide stops 0.4 s after the second. An avatar turning on the spot slides the same way reading "Walking" with `AGENT_WALKING`, and shows its turn again once it stops. A push across an avatar slowing from a walk or a run adds to the slowing in the same way. Second Life reads "Turning Left" and "Turning Right" for up to 0.6 s after a slide stops; rezless reads "Standing". A crouching avatar keeps reading "Crouching" and slides as a standing one does; Second Life slides it about twice as far and reads "CrouchWalking" from about 0.3 s in.
- **Walking and running.** While a direction key moves the avatar, it takes half of a push along, against or across it for one frame, then goes on at its own pace and heading: a 5 m/s push across moves a walker or runner about 0.06 m aside.
- **Up.** A push up throws the avatar off its floor without "PreJumping". It reads what it read on the ground for 0.3 s, then "Striding" with `AGENT_IN_AIR`, and "Falling Down" from 0.55 s. Gravity brings it down onto the terrain or the solid object under it, and it lands as from a jump: "Landing" for 0.65 s, or walking or running on if a direction key is held. A walker or runner goes on at its pace as it rises. The push adds to a climb or descent along a slope, and to the speed of a floor that carries the avatar up or down, which it lands back on. A push across that comes with the push up, or comes before "Falling Down", fades as on the floor and is gone once the avatar falls. A hop that lands within 0.55 s stands again without "Falling Down". Second Life throws the avatar less high than its speed would take it, about 1 m for a 5 m/s push where rezless rises 1.28 m, and up to about 0.75 m above a floor rising under it. It reads "Walking" and "Striding" in turn now and then before "Falling Down", which it reads from about 0.7 s. It fades a push across made during the throw faster than on the floor, and a little of it lasts through the fall. A runner it lands reads "Landing" for about 0.2 s and all but stops, under 0.4 m/s, before it runs on. Second Life throws a walker climbing a slope much higher than the sum: 5 m/s up on a walker climbing a 25° ramp at 1.27 m/s rose at 10.6 m/s.
- **In the air.** A push on an avatar jumping or falling adds to the velocity it has, and the jump or fall goes on from there. An avatar still moving across when it lands stops where it lands. After a jump pushed 5 m/s across, Second Life showed one sample of "Landing" and slid the avatar on about 1 m reading "Walking".
- **Landing.** A push on an avatar reading "Landing", after a fall, a jump, a throw or a teleport, ends the landing and moves the avatar as if it stood. Second Life slid an avatar pushed 5 m/s across at the start of its "Landing" 0.99 m, as a standing one, but only 0.25 m when the push came a quarter of a second in; rezless slides it the full way whenever the push comes.
- **Flying.** A push on a flying avatar coasts out as a flight does when its keys come up: hovering, it goes about 1.3 m for a 5 m/s push and keeps reading "Hovering". A push up during a take-off ends its climb, and the flight coasts on from the sum.
- **Ignored.** A push doesn't move an avatar that sits, or one getting ready to jump.

Worn objects hear `moving_start` and `moving_end` around the motion. Second Life sends `moving_start` sooner after a push, and sometimes sends another pair as the avatar comes to rest. An avatar that isn't in the world isn't pushed.

## Avatar animations

Use `s.setAnimationState(avatar, "Standing")` to register an avatar and choose its locomotion state. `s.getPlayingAnimations(avatar)` returns the same UUIDs as `llGetAnimationList`. Scripts in the same region of a `World` share animation state, or scripts in the same linkset when the test supplies no world. Animation state survives script reset and removal. Permission-granted animation calls also register their target avatar, initially standing.

`BUILT_IN_ANIMATIONS` maps the name of each built-in animation to its key, both in lowercase. `BUILT_IN_ANIMATION_LENGTHS` maps the name of each built-in that ends by itself to its length in milliseconds; a built-in missing from it loops. Import both from `@rezless/vitest` or `@rezless/vm`. One `advanceTime` call by the unrounded length, from when the animation started, ends it:

```ts
import { BUILT_IN_ANIMATIONS, BUILT_IN_ANIMATION_LENGTHS } from '@rezless/vitest'

const dance = BUILT_IN_ANIMATIONS.get('dance1')!
s.fire('touch_start', { num_detected: 1, detected: [{ key: avatar }] }) // the script, granted PERMISSION_TRIGGER_ANIMATION, calls llStartAnimation("dance1")
expect(s.getPlayingAnimations(avatar)).toContain(dance)
s.advanceTime(BUILT_IN_ANIMATION_LENGTHS.get('dance1')!)
expect(s.getPlayingAnimations(avatar)).not.toContain(dance)
```

`llGetAnimation` reports locomotion, even while a script plays another animation. Overrides change the animation used for that state. Playback records animation UUIDs, without blending or priorities. A built-in animation ends by itself after its length as measured in Second Life, from 0.58 s (`prejump`) to 12.6 s (`stretch`), and then leaves `llGetAnimationList` and `s.getPlayingAnimations` for every script. Starting it again while it plays keeps its first end; starting it after it ends plays it in full again; `llStopAnimation` takes it out at once. The same holds when locomotion or an override plays it: `land` leaves 0.6 s into "Landing" while `llGetAnimation` still reads "Landing", and a one-shot a script already started keeps its first end when the state starts it. These built-ins loop and play until a script stops them: `aim_l_bow`, `aim_r_bazooka`, `aim_r_handgun`, `aim_r_rifle`, `away`, `busy`, `crouch`, `crouchwalk`, `dead`, `falldown`, `female_walk`, `fly`, `flyslow`, `hold_l_bow`, `hold_r_bazooka`, `hold_r_handgun`, `hold_r_rifle`, `hold_throw_r`, `hover`, `hover_down`, `hover_up`, `jump`, `motorcycle_sit`, `run`, `sit`, `sit_female`, `sit_generic`, `sit_ground`, `sit_ground_constrained`, `sit_to_stand`, `sleep`, `stand`, `stride`, `surf`, `turn_180`, `turnleft`, `turnright`, `type`, `walk`. `stand_1` to `stand_4` also play until stopped here; in Second Life they leave at times that vary with the region's own standing animation. Inventory animations also play until stopped. Tests set a locomotion state by hand with `setAnimationState`, or play one out by holding movement keys (see [Moving by held keys](#moving-by-held-keys)). In a world, sitting and standing set it as well: "Sitting" on an object, "Sitting on Ground" on the ground. Standing up, the avatar reads `AGENT_IN_AIR` and "Striding" for 50 ms, then "Standing"; after a stand from an object it also reads `AGENT_WALKING` and "Walking" from 350 to 480 ms. When rezless deletes the seat under it, it reads as gone from the region for 22 ms, then `AGENT_IN_AIR` and "Striding" until 270 ms, then "Standing". After a teleport, from a seat or not, it reads `AGENT_IN_AIR` and "Falling Down" for 600 ms, then "Landing" for 250 ms, then "Standing"; a flying avatar keeps "Hovering". An avatar that arrives from another region reads without `AGENT_ATTACHMENTS` and `AGENT_SCRIPTED` for its first 350 ms there. A flying avatar that sits down with no sit pilot keeps `AGENT_FLYING` for 320 ms; if it stands up in that time it reads "Hovering Up" until the flag clears, or "Hovering" after a teleport, then falls as after a teleport. A ground sit keeps `AGENT_FLYING`, and standing up from it reads "Hovering Up" for 60 ms, then "Hovering". With no state recorded, an avatar in the region reads its `llGetAgentInfo` flags: "Sitting", "Sitting on Ground", "Hovering" when flying, otherwise "Standing". An avatar of the world in another region reads "", except for the first 200 ms after it teleports out, when the region it left still reads it as "Init", with its size and without its sitting, walking and in-air flags. The region keeps it in `llGetAgentList` 22 ms longer, in the parcel scopes by the parcel it left from. After that the region still reads its names (`llKey2Name`, `llGetUsername`, `llGetDisplayName`), `llGetVisualParams`, `llSameGroup`, `llGetAttachedList` "NOT ON REGION" and most `llGetObjectDetails` fields, with its scripts and attachments gone, while the avatar is in a region that shares an edge with it (live position, rotation and velocity), and for about 50 s after it goes further. A list asking for `OBJECT_POS` then reads [] unless the region last saw the avatar next door, where it keeps that position. `OBJECT_VELOCITY` reads zero from the "Init" reads on, except while the avatar is next door. `llName2Key` finds any avatar the region knows, keeps finding one that has teleported out of it after the other reads lose it (measured to 7 minutes, with no end seen), and finds a sitter through the frame a dying seat hides it. A teleport takes the avatar's state with it.

When a worn object detaches, by its own script or by the viewer, or an object is deleted or taken, the animations its scripts started stop 250 ms later. The detaching scripts still read them in `llGetAnimationList` in their `attach(NULL_KEY)`. An animation they start there keeps playing, unless it was playing already: then it stops with the rest. An animation that two objects both started stops when either of them goes. The avatar's locomotion and sit animations stay, and an avatar far from the object in the same region keeps playing what it started, as does one that goes to another region and comes back. A wearer who logs off loses every animation scripts started, and they are still gone when it logs back on. Animations its worn objects started on other avatars stop too, as they do when one of those objects detaches.

Use `world.addParcel({ region, bounds, owner, ...settings })` to configure parcel
reads. Bounds use region coordinates with `min` inclusive and `max` exclusive;
omitting bounds covers the region. Later parcels take precedence in overlaps.
Queries clamp x/y to the region edges and ignore z. Parcel details include
`name`, `description`, `group`, `area`, `flags`, `seeAvatars`, `landingPoint`,
`landingLookAt` and `tpRouting`. `maxPrims` and `primCounts` by `PARCEL_COUNT_*`
category are explicit fixture values; VM objects do not change land impact.
Capacity budgets may include fractions; queries truncate after aggregation.
Same-owner totals include only parcels in the caller's region. `primOwners`
maps owner UUIDs to land impact. Only the parcel owner can read it or `musicURL`.
On group-owned land (`owner` equal to `group`), a group member's object also
sees the `llGetParcelPrimOwners` strides its owner's role `powers` allow, while
the owner is in the region. `returnGroupOwned` shows the group's own stride,
`returnGroupSet` shows the owners listed in the parcel's `groupSetOwners`, and
`returnNonGroup` shows every other owner. Roles come from the avatar's `groups`
fixture. Without a parcel fixture, land is unowned
with empty strings and zero land impact.

Each configured parcel has an `effects` log. Entries contain `function`, `args`,
`source` prim key, `owner`, virtual `time` in milliseconds, `accepted`, and any
immediate `result`. rezless records both refused and accepted requests. Acceptance
means the fixture's permission and argument checks passed, not that an external
transaction completed. Requests without a parcel fixture have no persistent log.

`llSetParcelMusicURL` updates `musicURL` for the land owner; subsequent reads see
it. `llParcelMediaCommandList` updates shared `media` settings for owner calls,
and `llParcelMediaQuery` reads them with LSL types. Agent-targeted media commands
stay in the log without changing shared settings. Playback has no renderer.
rezless records ban/pass list edits and ejections without simulating access or
moving avatars. It records object returns without deleting objects or changing
fixture land-impact counts; accepted return requests report zero objects returned.

`llSetParcelForSale` requires owner-granted `PERMISSION_PRIVILEGED_LAND_ACCESS`
and stores validated options in `parcel.sale`. Set `inEscrow: true` on a parcel
fixture to refuse a sale. Region `estateManagers` lists the UUIDs allowed to
submit `llManageEstateAccess` requests. These requests do not model estate-wide
list propagation or throttling. `llTransferOwnership` records an offer to an
avatar fixture in the same region without changing ownership or inventory.
rezless does not model attachment and object transfer/copy permissions here.

Both money functions require `PERMISSION_DEBIT` granted by the object owner;
asking anyone else for it fails with a debug error. They record requests and
keep no balance. `llGiveMoney` always returns zero and says the measured debug
error for missing debit, a bad destination or an amount below 1.
`llTransferLindenDollars` returns a request key and queues `transaction_result`:
success for the owner or a World avatar, `LINDENDOLLAR_ENTITYDOESNOTEXIST` for a
known object, and the measured error for missing debit or invalid arguments.
A transfer to any other key stays pending. Tests can supply its result with
`s.fire('transaction_result', { id, success, data })`.

In-world probes on Aditi in SLua Tideland on 2026-11-01 measured the refusals,
errors, return codes, and forced delays. Successful mutations and offers follow
the wiki because land/estate rights were unavailable and the probe account could
not run parcel edits, returns, ejections, payments, or ownership transfers, and
did not request debit permission in-world. Group return-power reads follow the
wiki because no group with return powers on group-owned land was available to
measure them.
