# Linksets and worlds

## `loadLinkset(input)` → `Promise<LoadedLinkset>`

For tests that exercise more than one script — sibling scripts in the same
prim, or scripts spread across a multi-prim linkset — use `loadLinkset`.
Every script shares one virtual clock, one Linkset Data store, and one
`link_message` bus, so `llMessageLinked`, `linkset_data`, `llGetTime`,
`llResetOtherScript`, and `llSetScriptState` all behave as they do in-world.

```ts
import { loadLinkset } from '@rezless/vitest'

const { linkset, prims, scripts } = await loadLinkset({
  prims: [
    {
      name: 'Root',
      scripts: [
        { source: './counter.lsl', name: 'counter' },
        { source: { source: peekerSource, filename: 'peeker.lsl' }, name: 'peeker' },
      ],
      inventory: [
        // notecards, textures, … addressable via llGetInventory* / llGetNotecardLine
        // makeInventoryItem({ name, type, creator }): creator is what llGetInventoryCreator
        //   returns, NULL_KEY by default. An object in `objects` reads its root prim's creator
      ],
    },
    {
      name: 'Display',
      creator: 'eeee-ffff-...',         // optional, who made the prim, read by llGetCreator and OBJECT_CREATOR;
                                        //   the owner by default. Prims of objects in contents keep it when rezzed
      mesh: { faces: 8 },               // optional, makes the prim a mesh with 1 to 8 faces
      scripts: [{ source: './display.lsl', name: 'display' }],
    },
  ],
})

linkset.startAll()                      // start every script together, as resetting them all does
scripts['counter'].fire('touch_start', { num_detected: 1 })
expect(scripts['display'].text?.text).toBe('count: 1')

// Linkset-wide helpers
linkset.advanceTime(1_000)              // shared clock; every script's timers advance together
linkset.deliverChat({ channel: 0, name: 'Alice', key: 'k', message: 'hi' })
linkset.touch(2, { face: 0, st: { x: 0.5, y: 0.5, z: 0 }, hold: 1_500, avatar: { key: 'k', name: 'Alice' } })
                                        // click link 2; reaches the scripts Second Life would
                                        //   deliver it to, honouring llPassTouches. A held click
                                        //   raises `touch` every 2000/45 ms in LSL and every
                                        //   1000/45 ms in SLua until the release, and
                                        //   a script stopped at the release keeps getting `touch`
                                        //   until that avatar's next click; `pos`, `normal` and
                                        //   `binormal` set the other llDetectedTouch* values
linkset.press(2, { avatar: { key: 'k', name: 'Alice' } })
linkset.release({ key: 'k' })           // hold a click until its release, to overlap avatars'
                                        //   clicks in any order; advance time to run the events
linkset.linkedMessages                  // [{ target, num, str, id, time }]: every llMessageLinked across the linkset; time is virtual ms
linkset.clearLinkedMessages()
linkset.clock.now                       // current virtual time in ms
linkset.clock.pendingEvents()           // snapshot of queued one-shot events:
                                        //   [{ at, target, event, payload }, ...]
```

`linkset.startAll()` starts every script that hasn't started yet in one
batch, as resetting all of an object's scripts does in Second Life, then runs
their `state_entry` handlers. Each running script gets the link messages the
others send from `state_entry`, after its own `state_entry`. A stopped script
runs `state_entry` when it is set running, also when it is started with `start()`.
Starting scripts one at a time with `start()` works differently: a link
message sent before a script starts never reaches it, as in Second Life.
Neither does any other event raised at a script before it starts, such as
linkset data, a touch or a collision, and no handler runs before
`state_entry`. A test may still touch a loaded script it never started, or
`fire` an event at it, which starts it first, unless it is a copy's script
waiting for `copy.startAll`.
A duplicated object starts its scripts over a few frames, in an order that
changes from copy to copy, so a script can miss the messages sent by scripts
that started before it. To test that, pass the scripts to start:
`linkset.startAll([scripts['display']])`, `linkset.advanceTime(22)`, then
`linkset.startAll()` for the rest. For a copy, make it with
`linkset.duplicate(offset, { startScripts: false })` and start its scripts the
same way with `copy.startAll`. An object
rezzed from inventory runs all its scripts' `on_rez` handlers together, so
each script gets the link messages the others send from `on_rez`.

`scripts` is a flat name → `Script` lookup keyed by inventory name; duplicate
names across prims throw to prevent silent overwrites. Each `Script` is the
same handle described in [API](api.md#script-handle), so all matchers, mocks, and inspectors keep
working — they're just scoped to one script in a larger system.

Chat a script sends reaches matching `listen` handlers in other prims, named
and keyed after the sending prim. `llWhisper`, `llSay` and `llShout` reach
prims within 10, 20 and 100 m of the sending prim, and so do its
`DEBUG_CHANNEL` errors, which are said. A prim's errors stop after 8 in 16
seconds: the next one is replaced by `Too many errors... dropping further
messages until the flood stops`, and later errors are dropped for at least 16
seconds, and for as long as they keep coming about every 2 seconds or faster. The
periods start every 16 seconds of the clock rather than at a prim's first
error, so how a burst comes out depends on where in a period it starts. A
seated avatar's errors count for the avatar, apart from the seat's, and a worn
object that teleports or crosses into another region starts afresh there and
finds its old count when it comes back. The owner's copy of a prim's error in
`s.chat` is cut so that the prim's name and the text come to 1151 bytes;
listeners hear all of it.
`llRegionSay` reaches every prim in the region. `llRegionSayTo` reaches only the prim with the target key, or, when
targeting an avatar on a nonzero channel, matching listens in every attachment
that avatar wears in the sender's region. Channel 0 to an avatar reaches no
script. A prim never hears its own chat, and `llOwnerSay` and
`llInstantMessage` never trigger a `listen`.

## Editing a prim's contents

These calls act as the object's owner editing its contents. Each one sends
`changed(CHANGED_INVENTORY)` to the running scripts in that prim. When no
script in a child prim handles `changed` in its current state, the root's
scripts get the event instead. No other prim hears of it.

```ts
prims[0].addInventory(makeInventoryItem({ name: 'Notes', type: InventoryType.NOTECARD }))
prims[0].replaceInventory('Notes', { notecardLines: ['new text'] })  // saved: same name, key of the new text
prims[0].renameInventory('Notes', 'Settings')                        // a taken name becomes 'Settings 2'
prims[0].removeInventory('Settings')                                 // a removed script stops
prims[0].removeInventory('a', 'b')                                   // deleted together: one event
prims[0].removeInventory('Wood')                                     // faces showing it go back to plywood
prims[0].removeInventory('Dance')                                    // a playing animation goes on

const door = await addScript(prims[1], { source: 'door.lsl', name: 'door' })  // dropped in: runs state_entry
await addScript(prims[1], { source: 'spare.lsl' }, { running: false })        // dropped in, not running
prims[1].replaceInventory('door', {})                                         // recompiled: resets, new key
prims[1].renameInventory('door', 'gate')                                      // keeps running and its state
```

`addScript` takes a script as `loadLinkset` does and returns it, stopped when
`running` is false; the script is not added to the `scripts` map `loadLinkset`
returned. It is not `prim.addScript`, which places a script with no event.
`prim.dropScript(script)` does the same for a script already built on the prim.

The other scripts hear of a new or recompiled script before it runs, and it
gets no event of its own. Until their `changed` handlers end or sleep, the
script is not there for them: a link message to it is lost, and
`llSetScriptState` on it says it could not find the script. A script added as
not running, or recompiled while stopped, runs `state_entry` once
`llSetScriptState` starts it. Recompiling keeps the script's code; to change
the code, remove the script and add another. A script that nothing has run yet
is not reset by a recompile.

A renamed script gets the event like the others; `llGetScriptName` returns the
new name, while `script.scriptName` keeps the name the script was loaded with.
Renaming inside a prim could not be probed, so those details are assumptions.

A script that has not started yet, or is stopped, gets no event, so items added
before `start()` set the object up quietly. A script busy in a handler, including one
whose mock makes the edit, gets the event when the handler ends, and edits made meanwhile are merged into one or
two events. Like `linkset.touch`, an edit runs the handlers it starts to their
end and delivers any other event that is due.

`addInventory` and `addScript` append a number to a name the prim already
holds (`Notes`, `Notes 1`); `addInventory` returns the stored item. The other
three throw for a name the prim does not hold. `llRemoveInventory` from a
script sends no event.

`prim.placeInventory(item)` puts an item in place with no event, for arranging
an object after its scripts have started.

## Rezzing inventory objects

Give a prim named object definitions through `objects`, then inspect the new
linksets in its World:

```ts
const world = new World()
world.addRegion('Test', { x: 0, y: 0 })
const rezzer = await loadLinkset({
  world, region: 'Test',
  prims: [{
    objects: {
      payload: { prims: [{ name: 'Payload', scripts: [{
        name: 'receiver', source: './receiver.lsl',
      }] }] },
    },
    scripts: [{ name: 'rezzer', source: './rezzer.lsl' }],
  }],
})
rezzer.scripts['rezzer'].start()
const rezzed = world.linksets.filter(object => object !== rezzer.linkset)
expect(rezzed[0].allScripts()[0].global('start')).toBe(42)
```

Here `rezzer.lsl` calls `llRezAtRoot("payload", llGetPos() + <0,0,2>,
ZERO_VECTOR, ZERO_ROTATION, 42)` and `receiver.lsl` stores
`llGetStartParameter()` in its `on_rez` handler. Each rez gets fresh prim keys,
and the rezzing prim receives `object_rez` with the new root key. An inventory
item made with `makeInventoryItem({ name, type: InventoryType.OBJECT, object:
savedLinkset })` supplies an existing linkset instead of an inline definition.
Either way, `llGetInventoryCreator` on the item reads the creator of the
object's root prim, and an item made without a `permMask` takes its next-owner
mask from the root prim. Given to another owner, the item's base and owner masks
are cut to that mask, so an object whose root has no next-owner copy arrives
no-copy and a rez uses it up.

An object definition's scripts haven't run yet, so a rez runs each one's
`state_entry` (or SLua top level) and then `on_rez`. Add `started: true` to save
it as an object taken from the world instead: its scripts run once with real
builtins when the definition loads, owned by the rezzer's owner, keeping the
globals, state, listens and timers that leaves, and a rez then runs only
`on_rez`. That first run happens in the rezzer's region, at the rezzer's
position unless the definition gives one, so region reads such as
`llGetRegionName` see that region. Its chat reaches the region, objects it rezzes
stay there, and the region's clock moves on by the time it takes. The object is
then taken, so it joins the world's `removedLinksets` and only its rezzed
copies remain. What the first run logged doesn't appear in them.

```ts
payload: { started: true, prims: [/* … */] }
```

Give the definition `linksetData` to have Linkset Data in place before that
first run, so a script reading its setup at the top level or in `state_entry`
sees it. Every copy rezzed from the saved object starts with that data, and an
entry too big for the 131072-byte store throws when the definition loads.

```ts
payload: { started: true, linksetData: { pos: '<1, 2, 3>', token: { value: 'x', password: 'pw' } }, prims: [/* … */] }
```

A linkset you load and start yourself works the same way: save
`loaded.linkset.copy()` in an item made with `makeInventoryItem`, after mocking
or driving its scripts as the test needs.

Give an object definition an `experience` to compile its scripts with one, so
the rezzed copy can use experience functions such as
`llRequestExperiencePermissions` and `llAttachToAvatarTemp`:

```ts
payload: { experience: new Experience({ name: 'Quest' }), prims: [/* … */] }
```

A script's own `experience` wins over the object's. The object's experience
doesn't reach the objects in its own prims' contents. `loadLinkset` takes the
same option for its own scripts, and it doesn't reach the objects either.

`llRezObject`, `llRezAtRoot` and `llRezObjectWithParams` apply the measured
size-dependent reach, placement and parameter rules. `llDerezObject` removes an
object, marks it temporary, or saves it back into its source inventory item.
An inventory item that isn't an object rezzes nothing and says nothing, though
`llRezObjectWithParams` still returns a key; a notecard that was never saved
fails like a missing object. Only the prim whose script rezzed a copyable
object can derez it, also after that prim is unlinked, and `OBJECT_REZZER_KEY`
reads that prim's key. Saved objects retain script globals, LSL state, listeners and timers.
Save objects between handlers; suspended handler continuations are not restored.

`llGetVel` reads initial velocity unless a physics fixture overrides it;
`OBJECT_VELOCITY` reads initial velocity. `llGetForce` defaults to the
force requested through `REZ_ACCEL`. Force, sound and no-entry flags are
captured requests; physical motion, contacts and audio are not simulated.
`REZ_SOUND` sets the new root's attached sound and `REZ_SOUND_COLLIDE` its
collision sound, read back with `PRIM_COLLISION_SOUND`. Each takes the name of a
sound in the rezzer, or a key when no item has that name, with the volume
clamped to 0..1. Only the last of each counts. `""` leaves the sound the object
was saved with. Any other name, or `NULL_KEY`, says `Could not find sound` and
rezzes nothing. A rule `llRezObjectWithParams` can't read (an unknown rule id,
a missing value or one of the wrong type) tells the owner which one and rezzes
nothing; scripts don't hear it. The
collision flags act on collisions a test fires. An object rezzed with
`REZ_FLAG_DIE_ON_COLLIDE` is deleted at its first collision, with an object, an
avatar or the ground, before its handler runs and whatever its collision
filter; one that detects volume is not deleted. `REZ_FLAG_NO_COLLIDE_OWNER` hides
collisions with the owner. `REZ_FLAG_NO_COLLIDE_FAMILY` on either of two objects
rezzed by one object, from any of its prims, hides their collisions with each
other, and on a rezzer or an object it rezzed hides their collisions with each
other. An object rezzed by a child prim stays family with the old root, with the
root's objects and with that prim after the prim is unlinked. A hidden collision
deletes nothing.
An object rezzed with `REZ_FLAG_DIE_ON_NO_REZZER`, or one that sets
`STATUS_DIE_ON_NO_REZZER`, is deleted when the object that rezzed it dies, is
taken or is detached, or its wearer logs off. A no-copy one goes back to its
owner's inventory instead and is listed in `world.returnedLinksets`. A script
reset keeps the status. Taking the object and rezzing it again, duplicating it
or wearing it clears it, and a worn object can't set it.
`llGetStatus` reads this bit before every other flag in a mask.
Temporary objects expire after exactly 60 seconds of virtual time, without
simulator cleanup jitter. Clearing temporary status cancels expiry; re-enabling
it starts a new countdown. Setting it true again keeps the current deadline.
Derez and `llDie` remove objects from `world.linksets`.
`world.removedLinksets` lists every object deleted from the world, in the order
they went, so a test can read what a short-lived object did after it died:

```ts
const [died] = world.removedLinksets
expect(died.allScripts()[0].chat.map(c => c.text)).toContain('last words')
```

A derez, `llDie`, a take, temporary expiry, a collision death and the detach of
a temporary attachment all add to it. Each listed object is `dead` and keeps
its scripts' logs. An object linked into another leaves `world.linksets`
without being listed, because its prims and scripts carry on in the object it
joined.

## Several objects in a world

To test chat between separate objects, put their linksets in a `World`. Each
region has a name and the global position of its south-west corner; regions
are 256 m squares. `position` is the root prim's position in its region.

```ts
import { loadLinkset, World } from '@rezless/vitest'

const world = new World({ startUnixTime: 1_700_000_000 })
world.addRegion('Callida', { x: 256768, y: 194560 })
world.addRegion('Opportuna', { x: 256768, y: 194816 })

const door = await loadLinkset({ world, region: 'Callida', position: { x: 5, y: 250, z: 25 }, prims: [...] })
const remote = await loadLinkset({ world, region: 'Opportuna', position: { x: 5, y: 3, z: 25 }, prims: [...] })

remote.prims[0].params.position = { x: 5, y: 20, z: 25 } // move it
door.linkset.advanceTime(1_000)                           // advances the whole world
```

Every linkset in a world shares the world's clock, so advancing time on any
script or linkset runs every script's events in time order. Whisper, say and
shout cross region borders; `llRegionSay` and `llRegionSayTo` stay in the
sender's region.

`world.restartRegion(name)` restarts a region: every script in it loses its
URLs and gets `changed(CHANGED_REGION_START)`, and keeps its state.

`linkset.moveToRegion(name, position)` moves a rezzed object into another region
of the world, with its root at `position` in that region's coordinates. Its
scripts pause for 75 ms: `llGetTime`, timers, repeating sensors and sleeps stand
still, and events wait. Then they carry on with their state, without their URLs, and get
`changed(CHANGED_REGION)` after the events already queued. A script that puts
its object's root more than 1 m past the region's edge, with `llSetPos`,
`llSetRegionPos` or a `PRIM_POSITION` or `PRIM_POS_LOCAL` rule, crosses the same
way 50 ms after the root first goes past, when the world has a region there. If the script puts
the root back within 1 m before then, the object stays. With no region there, the
object goes off-world and leaves the world, as the region returns it to its owner.
Keyframed motion that takes the root more than 1 m past the edge does the same:
the object crosses 50 ms later and its motion plays on in the new region, or it
goes off-world. A looping motion that crosses starts its later cycles where the
cycle it crossed in ends.
An object rezzed more than 1 m past the edge does the same: it is rezzed there in
the rezzer's region, gets `on_rez` there, and then crosses or goes off-world.
Avatars seated on a crossing object go with it. Their attachments' scripts lose
their URLs too and get `changed(CHANGED_REGION)` after the object's scripts.
The region they leave keeps reading them for a while, as after a teleport.

A third argument to `addRegion` sets what scripts read about the region:
`flags`, `agentCount`, `fps` (a finite number from 0, default 45),
`timeDilation` (from 0.0 to 1.0, default 1.0), `simStats` (by `SIM_STAT_*` number), `env` (by `llGetEnv` name),
`dayLength` and `dayOffset` in seconds (default a
four-hour day offset by 57600 s), and `sunRotation` and `moonRotation`, each a
rotation or a function of the fraction of the day gone (default a morning
sun with the moon opposite), `ground` (a height, or a function giving the
height at each whole-metre grid point from -1 to 256; default 22 m), `water` (default 20 m) and
`wind` (a vector, or a function of x and y) and `scriptDanger` (a boolean, or a function of x and y; default false). `llEdgeOfWorld` treats the world's other regions as
the neighbours. A linkset outside a world is alone in a region named
`Rezless`.

```ts
world.addRegion('Sandbox', { x: 256000, y: 256000 }, { flags: REGION_FLAG_SANDBOX, agentCount: 3 })
```

`world.setRegionTimeDilation(name, value)` changes a region's time dilation
during a test, from 0.0 to 1.0.
`world.setRegionFps(name, value)` changes the frame rate (a finite number from
0) that `llGetRegionFPS` and `SIM_STAT_PHYSICS_FPS` report.
`llGetEnv("frame_number")` keeps the frames
already counted and counts on at the new rate. Neither setter changes the
other value.

`environment` supplies `llGetEnvironment` result tuples by parameter number:

```ts
world.addRegion('Sandbox', { x: 0, y: 0 }, {
  environment: { [SKY_GAMMA]: [2.5], [WATER_FOG]: [{ x: 0, y: 0.1, z: 0.2 }, 16, 0.25] },
})
```

Unspecified parameters use fixed samples measured on Aditi. Sun and moon
rotations and directions come from `sunRotation` and `moonRotation`, including
when their other tuple values are supplied through `environment`.
`ENVIRONMENT_DAYINFO` follows `dayLength`, `dayOffset` and the virtual clock.
Lighting and cloud samples stay fixed as time advances.

Scripts change the environment like this:

- **`llSetEnvironment`** works on the region for an owner listed in `estateManagers`,
  or on a parcel for its owner, once that parcel has its own environment. The
  overrides are in `region.environmentChanges` (or `parcel.environmentChanges`),
  by track. The z of the position picks the track from the `SKY_TRACKS`
  altitudes, and -1 means every track.
- **`llReplaceEnvironment`** applies a settings item from the prim's inventory:
  `makeInventoryItem({ name, type: InventoryType.SETTING, environment: { environment, sunRotation } })`.
  Replacing a parcel's environment gives the parcel its own copy of the region's.
- **`llSetAgentEnvironment`** and **`llReplaceAgentEnvironment`** need the
  script's `Experience`, allowed on the land and accepted by the agent. They
  record what the viewer was told in `script.viewerRequests`.
- **`llModifyLand`** writes `LAND_LEVEL` and `LAND_REVERT` edits over `ground`
  in `region.terrainEdits`, on parcels the owner owns while the owner is in the
  region. The ground reads and `llCastRay` see these edits. The other actions
  change nothing, because the wiki doesn't say how much they move the land.
- **`llSetGroundTexture`** records rules in `region.groundTextures` for an
  estate manager, up to 4 calls every 2 minutes.

```ts
world.addRegion('Sandbox', { x: 0, y: 0 }, { estateManagers: [owner] })
world.addParcel({ region: 'Sandbox', owner })
```

Second Life's responses when a script has rights follow the wiki; they
haven't been checked in-world. Throttles other than the ground texture one
aren't modelled.

`loadScript` continues to work for single-script tests; under the hood it
auto-allocates a 1-prim/1-script linkset, so existing tests are unaffected.
