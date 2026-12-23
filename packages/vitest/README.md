# rezless

A **Vitest-style test framework for LSL** (Linden Scripting Language).

Tests run in milliseconds, in-process, with a virtual clock and mockable
`ll*` calls — no Second Life or OpenSim dependency.

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { loadScript, vm } from '@rezless/vitest'
import type { Script } from '@rezless/vitest'

describe('greeter.lsl', () => {
  let s: Script
  beforeEach(async () => {
    s = await loadScript('./greeter.lsl')
  })

  it('greets a toucher by name', () => {
    s.start()
    s.fire('touch_start', {
      num_detected: 1,
      detected: [{ key: 'aaa-...', name: 'Alice' }],
    })
    expect(s).toHaveSaid(0, 'Hello, Alice!')
  })

  it('reminds after 60s of silence', () => {
    s.start()
    s.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'Alice' }] })
    expect(s).toBeInState('waiting')
    s.advanceTime(60_000)
    expect(s).toHaveSaid(0, 'Anyone there?')
  })
})
```

## Why

Up to now, the only way to test an LSL script has been to rez it
in-world and exercise it by hand. rezless gives you a real type-checked
TypeScript / Vitest experience with deterministic time, mockable `ll*`
calls, and rich assertions over chat output, state transitions, HTTP
requests, and script globals.

## Packages

| Package | Purpose |
|---|---|
| `@rezless/parser` | Hand-written recursive-descent LSL parser |
| `@rezless/vm` | Tree-walking LSL interpreter, SLua VM (WebAssembly), virtual clock, dispatch |
| `@rezless/vitest` | `loadScript()` + custom matchers |

## Install

### Use it from another project

```sh
pnpm add -D @rezless/vitest vitest
# or: npm i -D @rezless/vitest vitest
```

`vitest` is a peer dependency. Then in your test file:

```ts
import { loadScript } from '@rezless/vitest'
```

### Develop on rezless itself

```sh
pnpm install
pnpm gen          # regenerate ll* stub tables from vendor/lsl_definitions.yaml
pnpm gen:case     # regenerate the llToLower/llToUpper tables from vendor/UnicodeData-2.1.5.txt
pnpm typecheck
pnpm build        # per-package tsc emit
pnpm test
```

## API

### `loadScript(input)` → `Promise<Script>`

```ts
await loadScript('./script.lsl')
await loadScript({
  source: `default { state_entry() { llSay(0, "hi"); } }`,
  filename: 'inline.lsl',         // optional, used in diagnostics
  randomSeed: 42,                 // optional; default derives from prim key + script name; also seeds math.random
  owner: 'aaaa-bbbb-...',         // optional, NULL_KEY default
  startUnixTime: 1700000000,      // optional, Unix time when the virtual clock starts, default 0
  startParameter: 42,             // optional, the start parameter the object was rezzed with, default 0
  startString: 'hello',           // optional, the start string the object was rezzed with, default ""
  objectKey: 'cccc-dddd-...',     // optional, derived from filename
  objectName: 'StarterCube',      // optional, "Object" default
  scriptName: 'greeter',          // optional, derived from filename
  creator: 'eeee-ffff-...',       // optional, the key llGetInventoryCreator returns for the script, NULL_KEY default. Also a loadLinkset and addScript script option
  autoGrantPermissions: 'none',   // optional: 'sl', 'none' or (request) => boolean; default is the world's setting. Also a loadLinkset option, per linkset and per script
  outdatedDialogs: 'allow',       // optional: 'warn' (default), 'allow' or 'throw' when a test answers a permission dialog the script no longer waits for; default is the world's setting. Also a loadLinkset option, per linkset and per script
  functions: {                    // optional, unlisted functions you'll mock
    llNewThing: { returns: 'integer', params: ['string'] },
  },
  stubs: 'warn',                  // optional: 'allow' (default), 'warn' or 'throw' when the script calls a stubbed function
  swallowedRules: 'throw',        // optional: 'warn' (default), 'allow' or 'throw' when a rule list holds one of its function's rule constants where a rule reads a value (see rule lists)
  memoryLimit: true,              // optional: true crashes the script with a Stack-Heap Collision when it uses more memory than its limit, by rezless's count (see script memory). Default: the world's setting, false unless the world sets it. Also a loadLinkset option, per linkset, per inventory object and per script
  experience: new Experience({ name: 'Quest' }), // optional: compile the script with an experience; scripts given the same one share its key-value store. Also a loadLinkset option, per linkset, per inventory object and per script
})
```

Parse errors and type errors SL would refuse to compile (such as `!` on a key) throw `LslParseError` with `file:line:col` location info.

Calls to functions that aren't built in or defined by the script fail to load, as they do in Second Life. If the script calls a function the LSL definitions don't list yet, declare it in `functions` and give it an implementation with `s.mock`.

### Experience key-value controls

An `Experience` shares its store and request controls across every script given
that instance. Without controls, key-value calls apply immediately and schedule
`dataserver` answers at the current virtual time.

```ts
const experience = new Experience()
experience.failNext(17) // next key-value request answers "0,17" without changing the store
experience.failNext(1, (request) =>
  request.source === 'read_key_value' && request.args[0] === 'score',
) // fail the next matching request; other requests proceed normally

experience.hold()
// Start or drive scripts using this experience: operations and answers now wait.
experience.release(1) // apply and answer the oldest request; keep holding new requests
s.advanceTime(100)    // dispatch its dataserver event
experience.release() // apply and answer all remaining requests, then resume automatic answers
s.advanceTime(100)
```

`failNext` accepts a positive integer XP_ERROR code and an optional predicate over
`{ key, source, args }`, using the same source names and arguments as
`s.dataserverRequests`. Failures are selected when a request arrives; the first
matching failure is consumed once. A held failed request never applies its store
operation. A held successful request reads or changes the store when released,
so competing checked updates see earlier released writes and can answer `0,15`
(`XP_ERROR_RETRY_UPDATE`). `release(count)` accepts a nonnegative integer and
releases at most that many requests in arrival order. Until release, their
`dataserverRequests` entries have `fulfilled: false`. Release schedules answers
at each requesting script's current virtual time; advance each affected linkset
by a frame or more to dispatch them to the scripts in its prim.

### `Script` handle

```ts
// Drive events
s.start()                                       // run state_entry of default
s.fire(eventName, payload)                      // payload binds to handler params by spec name
s.advanceTime(ms)                               // advance virtual clock by exactly ms; runs everything due by then
s.deliverChat({ channel, name, key, message })  // fire `listen` on matching active listens
s.respondToHttp(key, { status, body })          // fire `http_response` for a captured llHTTPRequest
s.respondToLastHttp({ status, body })           // same, for the most recent
s.sendHttpRequest(url, { method, headers, body }) // fire `http_request` on a URL from llRequestURL; returns { key, response }
s.grantUrls() / s.denyUrls()                    // grant (default) or deny later llRequestURL / llRequestSecureURL calls
s.deliverEmail({ from, subject, message })      // queue mail on the prim for llGetNextEmail; false when the queue is full
s.respondToDataserver(key, value)               // fire `dataserver` for a captured llRequest*
s.respondToLastDataserver(value)                // same, for the most recent
s.grantPermissions(perms?, request?)            // answer the latest waiting llRequestPermissions, or the dialog of the given entry of s.permissionRequests; fires `run_time_permissions` when the script is waiting for that dialog; answering a dialog it no longer waits for does nothing and warns (see s.outdatedDialogs)
s.denyPermissions(request?)                     // answer it with No
s.grantExperiencePermissions()                  // accept the latest llRequestExperiencePermissions; fires `experience_permissions`
s.denyExperiencePermissions(reason?)            // decline it; fires `experience_permissions_denied` (XP_ERROR_NOT_PERMITTED by default)
s.answerDialog(text, { name? })                 // answer the latest llDialog / llTextBox as its avatar; fires `listen`
s.sendControl(level)                            // the permission agent holds exactly these CONTROL_* bits; fires `control`
s.sendGameControl(agent, { mode?, buttons?, axes?, modeButtons?, modeAxes? }) // the avatar's controller state, as its viewer sends it
s.setCamera({ pos?, rot?, fov?, aspect? })      // set the camera llGetCameraPos / Rot / FOV / Aspect report
s.setAnimationState(avatar, "Standing")          // register an avatar in this region and set its locomotion state
s.mock(name, impl)                              // override any ll* function (real or stubbed) per-test
s.unmock(name)                                  // remove the mock, so calls reach the real function or stub again
s.reset()                                       // the owner's Reset: re-init globals, default state, state_entry; a handler still running stops at its next call; a crashed script runs again if it is set running, a stopped one waits for its start

// Inspect
s.currentState                                  // current LSL state name
s.now                                           // virtual time in ms
s.timerInterval                                 // configured llSetTimerEvent interval (sec, 0 = unset)
s.running                                       // false while paused via llSetScriptState, or after a run-time error
                                                // setting it false drops events fired at the script; setting it true delivers what was already queued
                                                // setting a crashed script running, as the Running checkbox does, leaves it down
s.crashed                                       // true after a run-time error, until a reset, a save of the script or a rez brings it back
s.global(name)                                  // read a script global
s.setGlobal(name, value)                        // seed a script global
s.chat                                          // [{ channel, text, type, to?, from?, time }, ...]; time is virtual ms
s.calls                                         // [{ name, args, returned }, ...]
                                                // args as the script passed them: an SLua ll index stays 1-based
                                                // (a mock still gets LSL's 0-based index)
s.callsOf(name)                                 // filter call log by ll* name
s.httpRequests                                  // [{ key, url, method, body, headers, mimetype, ... }]
s.urls                                          // URLs the script holds from llRequestURL / llRequestSecureURL
s.emails                                        // [{ address, subject, message, time }] sent with llEmail
s.targetedEmails                                // [{ target, subject, message, time }] sent with llTargetedEmail
s.inbox                                         // mail queued on the prim, oldest first
s.dataserverRequests                            // [{ key, source, args, fulfilled }]
s.permissionRequests                            // [{ agent, permissions, answered }]
s.autoGrantPermissions = 'none'                 // 'sl' (default), 'none', or (request) => boolean: which requests the simulator grants itself
s.outdatedDialogs = 'allow'                     // 'warn' (default), 'allow' or 'throw': whether answering a dialog the script no longer waits for warns, stays silent or fails
s.experience                                    // the Experience the script was given, or null
s.experienceRequests                            // [{ agent, answered }] from llRequestExperiencePermissions
s.teleportRequests                              // teleport attempts, including denials, with time and destination
s.dialogs                                       // [{ kind, agent, message, buttons, channel, objectKey, time, answered }]; time is virtual ms
s.controls                                      // llTakeControls arguments: { controls, accept, passOn } or null
s.cameraParams                                  // ReadonlyMap of llSetCameraParams rule -> value
s.getPlayingAnimations(avatar)                   // snapshot of playing animation UUIDs, sorted by UUID
s.listens                                       // [{ handle, channel, name, key, message, active }]
s.linkedMessages                                // [{ target, num, str, id, time }] sent by THIS script; time is virtual ms
s.clearLinkedMessages()                         // drop captured llMessageLinked entries
s.linksetData                                   // ReadonlyMap<string, { value, password }> (shared LSD store)
s.seedLinksetData(entries)                      // pre-populate LSD without firing events
                                                // (loadLinkset({ linksetData }) and object definitions take
                                                //   { key: value | { value, password } }, in the store before any script runs)
s.text                                          // current llSetText: { text, color, alpha } or null
s.objectDesc                                    // current llSetObjectDesc value
s.touchText, s.sitText                          // llSetTouchText / llSetSitText text, first 9 bytes, "" if unset
s.payPrice                                      // { price, buttons } the Pay dialog gets (four buttons), or null
s.memoryLimit                                   // memory limit in bytes, as llGetMemoryLimit reads it
s.usedMemory                                    // bytes in use now, as llGetUsedMemory would read them; reading it changes nothing
s.dead                                          // true once its object is deleted or the script removed; llDie in a worn object leaves it false
s.wakeAt                                        // virtual ms a sleeping handler wakes at, or undefined when idle

// Multi-script context (auto-allocated for single-script tests)
s.host                                          // the Prim instance hosting this script
s.linkset                                       // the Linkset (shared clock, LSD, link_message bus)
s.scriptName                                    // inventory name; backs llGetScriptName
s.inventoryOffers                               // item snapshots, targets, folder names and root paths
s.viewerRequests                                // URL/map arguments and floater rejection results
s.setAgentInRegion(key, present = true)          // region-presence override, shared across its scripts
```

`start`, `fire`, `reset`, `deliverChat`, `grantPermissions` and the `respondTo*` calls return only after the handlers they started have finished; if one sleeps, the clock moves to its wake time while the other scripts keep running.

Recurring events created during those handlers do not extend the synchronous call forever. Use `advanceTime` to continue their handlers.

A script runs one queued event per simulator frame (1/45 s), as in Second Life: its next event or timer tick runs a frame after its previous handler ended, and in LSL a `changed` right after a `changed`, or a tick right after a tick, waits two frames. A timer ticks on the first frame on or after its time, counting frames from when it was set or last ticked: a 0.1 s timer set in a handler ticks at 0.111 s, 0.2 s, 0.311 s and so on. An event a handler raises, such as a link message, chat or a change, runs a frame later at the earliest. The calls above move the clock on, a frame per event, until the script they deliver to has run as many handlers as it had events waiting, the delivered one included; advance time to run what comes after. An event that `llMinEventDelay` holds back stays queued until you advance time past the delay. This is a breaking change: before, queued events ran one after another at the same instant.

`advanceTime(ms)` stops the clock exactly `ms` later, so a handler still sleeping at that point stays asleep and carries on during a later `advanceTime`. This is a breaking change: before, one call ran the whole sleep.

A sleep or a builtin's forced delay ends on the first simulator frame on or after it falls due, counting from the call: `llSleep(0.25)` wakes 0.267 s later, and the 0.1 s delay of `llRezObject` takes 0.111 s. This is a breaking change: before, a sleep ended at exactly the time asked for.

A mock can take time like a builtin delay by calling `ctx.sleep(ms)`; the script pauses after the mock returns until the first frame on or after `ms` has passed.

A handler that only computes takes no time unless a mock says so. Call `ctx.busy(ms)` in a mock to keep the script busy in its handler for that long after the mock returns, as a loop that never sleeps does; `llGetTime` moves on and other scripts run meanwhile.

```ts
s.mock('llOwnerSay', (ctx) => { ctx.busy(10_000); return undefined }) // this call spins for 10 s
```

Events that come up while a handler is busy wait for it and run in the order they came up. A `changed`, touch, `timer`, `sensor` or `game_control` event that comes up while one of its kind already waits is held back and merged as in a sleep, and the merged event runs after the others. The first contact's `collision_start`, first `collision` and `collision_end` run where they came up; its later `collision` events are held, and then its `collision_end` is held too. A later contact is held whole and merged with what is held, also through a sleep that follows, and its `collision_start` runs ahead of the held `collision` and `collision_end`. A change held in that sleep runs ahead of the held contact. A `collision_start` from an object that is already in a held `collision` is dropped. A land collision or target event that comes up while one of its kind already waits is dropped. A handler that sleeps instead holds back every such event. An object taken or copied while its handler is busy carries the handler on busy after it is rezzed. On the Aditi grid an empty `for` loop took about 0.2 s per 100,000 rounds in LSL (Mono) and about 0.24 s in SLua.

A mock that throws `ScriptError` raises an error in the script at the call. In SLua it is a Lua error that `pcall` and `xpcall` catch; uncaught, it crashes the script as any SLua run-time error does. In LSL it crashes the script with a run-time error that says the message. Unlike other crashes, this one doesn't throw from the call that ran the script (`start()`, `fire()`, `advanceTime()`), so a test can check what the script did after it. Any other exception from a mock reaches the test.

```ts
import { ScriptError } from '@rezless/vitest'

const s = await loadScript({ source: 'xpcall(function() ll.OwnerSay(ll.GetRegionName()) end, function(e) print("handled " .. e) end)', filename: 'm.luau', language: 'slua' })
s.mock('llGetRegionName', () => { throw new ScriptError('no region') })
s.start()
s.printed // ['handled lua_script:1: no region']
```

`s.mock` returns a function that removes that mock, as `s.unmock` does; if the function has been mocked again since, the newer mock stays. Inside a mock, `ctx.callOriginal()` runs the function the mock replaced, with the same arguments, or with the ones you pass, and returns its result. Its delays and its effect on the script are the same as when the script calls it.

```ts
let failed = false
s.mock('llGetRegionTimeDilation', (ctx) => {
  if (failed) return ctx.callOriginal()
  failed = true
  throw new ScriptError('stalled') // fails once, then answers as the region does
})
const restore = s.mock('llOwnerSay', (ctx) => { ctx.busy(1000); return ctx.callOriginal() })
restore()
```

### `loadLinkset(input)` → `Promise<LoadedLinkset>`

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
                                        //   `binormal` set the other llDetectedTouch* values.
                                        //   When the clicking avatar (the owner if `avatar` is
                                        //   left out) is in the object's World, llDetectedPos,
                                        //   Rot, Vel, Type and Group read it as it was at the
                                        //   click, and in touch_end at the release; `pos`, `rot`,
                                        //   `vel`, `type` or `group` in `avatar` replace them for
                                        //   the whole click. Type is 5 while the avatar sits on an
                                        //   object and 3 otherwise. Group is 1 when the avatar's
                                        //   active group is the object's (from
                                        //   `world.sensorProperties`, or the wearer's active group
                                        //   for a worn object), also when neither has one
linkset.press(2, { avatar: { key: 'k', name: 'Alice' } })
linkset.release({ key: 'k' })           // hold a click until its release, to overlap avatars'
                                        //   clicks in any order; advance time to run the events.
                                        //   A click released while its avatar is logged off
                                        //   raises no touch_end: its scripts keep getting `touch`
                                        //   until that avatar's next click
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

To test a rezzed object that turns up late, as on a lagging region, hold the
rezzes of the rezzing object with `linkset.holdRezzes()`, or only those of one
item with `linkset.holdRezzes('prop')` (or a test on the item name). A held rez
call returns as usual, and a no-copy item leaves inventory, but the object, its
`state_entry` and `on_rez` and the rezzer's `object_rez` wait until you call
`release()` on the hold. Then they come as time moves on, in the order a rez
that wasn't held gives. The rez call's 0.1 s delay is long over by then, so the
script that called it gets `object_rez` as the rezzer's other scripts do: after
the object's `state_entry` and before its `on_rez`. A rez that is never released
never turns up.

```ts
const hold = linkset.holdRezzes('prop')
// The menu picks pose A, and the seat rezzes its prop.
scripts['seat'].fire('link_message', { sender_num: 1, num: 1, str: 'A', id: NULL_KEY })
world.standAvatar(avatar)       // the sitter stands before the prop turns up
hold.release()
linkset.advanceTime(1000)       // object_rez finds no sitter, and the seat derezzes the prop
```

To test an object that turns up on time but whose scripts start late, pass
`{ scriptsOnly: true }`: `linkset.holdRezzes('prop', { scriptsOnly: true })`.
The object is there at the rez call, with its `OBJECT_REZ_TIME` set then, and
the rezzer gets `object_rez` as usual. The object's `state_entry` and `on_rez`
wait for `release()`, and events that reach its scripts before then run after
its `on_rez`. A held script's timer counts from the release.

`scripts` is a flat name → `Script` lookup keyed by inventory name; duplicate
names across prims throw to prevent silent overwrites. Each `Script` is the
same handle described above, so all matchers, mocks, and inspectors keep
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
listeners hear all of it. The errors of `llSetPrimitiveParams`
and its link variants, and of the pathfinding calls made with no character, go
to the owner only: they are in `s.chat`, but no script hears them. `llRegionSay` reaches every prim in the
region. `llRegionSayTo` reaches only the prim with the target key, or, when
targeting an avatar on a nonzero channel, matching listens in every attachment
that avatar wears in the sender's region. Channel 0 to an avatar reaches no
script. A prim never hears its own chat, and `llOwnerSay` and
`llInstantMessage` never trigger a `listen`.

#### Editing a prim's contents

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

#### Rezzing inventory objects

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
taken or detached, or goes into another region, or that object's wearer logs
off or goes into another region, as long as it is in the region its rezzer
left. One in another region at that moment stays. A no-copy one goes back to
its owner's inventory (the Lost And Found folder in Second Life) instead and is
listed in `world.returnedLinksets`. A script
reset keeps the status. Taking the object and rezzing it again, duplicating it
or wearing it clears it, and a worn object can't set it.
`llGetStatus` reads this bit before every other flag in a mask.
Temporary objects expire after exactly 60 seconds of virtual time, without
simulator cleanup jitter. Clearing temporary status cancels expiry; re-enabling
it starts a new countdown. Setting it true again keeps the current deadline.
Derez and `llDie` remove objects from `world.linksets`. `llDie` does nothing
in a worn object, temporary or not, including in its `attach` handler as it is
worn or detached into inventory: the object stays where it is and its scripts
run on. Detach it with `llDetachFromAvatar` instead. In the `attach` handler
that a drop raises, the object is on the ground and `llDie` deletes it.

#### Several objects in a world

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
world.advanceTime(1_000)                                  // advances the whole world
```

Every linkset in a world shares the world's clock, so `world.advanceTime(ms)`,
or advancing time on any script or linkset in it, runs every script's events and
the avatars' movement in time order. `world.advanceTime` also works in a world
with no linksets. Whisper, say and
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

### Custom matchers

```ts
expect(s).toHaveSaid(0, 'hello')
expect(s).toBeInState('waiting')
expect(s).toHaveCalledFunction('llSetTimerEvent', 60.0)
expect(s).toHaveSentHTTP({ url: '...', method: 'POST', body: '...' })
expect(s).toHaveListened(7, { key: ownerKey })
```

### Avatar names and info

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
script the region counted when it last worked the cost out, and never more
than one point for each prim. Second Life counts the scripts again when the
object is rezzed or worn from inventory, when prims are linked or unlinked,
when an avatar sits down on it or stands up, when a script is removed, when a
child prim moves or turns in the object, and when a prim's size, shape,
physics shape type, physics or temporary status changes, including
`llDerezObject(id, DEREZ_MAKE_TEMP)`. `llLookAt` and `llRotLookAt` turning a
child prim do not count again. When a script is added it counts the
scripts that were there before. So a new box with one script reads 0.5 until
one of those changes, and 0.75 after. An object built
with `loadLinkset` is such a box: its last script is not counted. Call
`linkset.recountScripts()` for the value an object fresh from inventory reads.
A stopped script counts, and LSL and SLua scripts count the same. A seated
avatar reads the cost of the object it sits on, and 0 when it stands.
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
over a sliding window. A call past that returns `NULL_KEY`, says an error message
on `DEBUG_CHANNEL` and gets no answer, and calls stay refused for the rest of that
10-second period and all of the next, longer if calls keep going past the limit.
`llGetAgentList` uses parcel fixtures for parcel scopes and rejects
nonempty options. `llIsFriend` reads fixture friendships; `llSameGroup` compares
the object's group with an avatar's active group, another object's group, or a
literal group UUID. A rezzed object is in the group set for it in
`world.sensorProperties`, and a worn object is in its wearer's active group.
`OBJECT_GROUP` and `llDetectedGroup` read the same group.

These fixtures do not simulate name caches, child agents, historical usernames,
lookup throttles, or physics and animation changes to info flags beyond seating. Positive
friendship, foreign-avatar groups, successful Resident-name lookup and
multi-avatar parcel filtering follow the wiki and need another avatar for
in-world validation. The single-avatar queries, name parsing, dataserver replies,
visual parameters, group changes and standing/sitting/flying/type/away/busy flags
were measured on Aditi in SLua Tideland on 2026-11-01.

### Avatar chat

`world.sendAvatarChat(avatar, channel, message, volume?)` makes a World avatar
say `message` on any channel, as a person typing `/5 cleanup` would. Listens
hear it with the avatar's name and key, and its `listen` events run before the
call returns. `volume` is `whisper`, `say` (the default) or `shout`.

```ts
world.sendAvatarChat(bob, 5, 'cleanup')
world.sendAvatarChat(bob, 0, 'hello', 'shout')
```

On channel 0 and positive channels, whisper reaches 10 m, say 20 m and shout
100 m from the avatar. On a negative channel the volume is ignored: the chat
reaches 20 m and is cut to 254 bytes. Both cross region borders. Objects the
avatar wears always hear it. With the `rlva` viewer profile, text over 1023
bytes arrives as several messages, as Firestorm sends it: each piece ends before
the last space that fits, or else at a character boundary, and that space starts
the next piece. `deliveredParts` on the returned record lists them. The `rlv`
(Kokua) and `disabled` profiles send the text as one message. The call returns a
record of what was sent; RLV restrictions can block or change the chat (see
Paired RLV/RLVa fixtures). These ranges and splits were measured on the Aditi beta grid in
SLua Tideland on 2026-11-23.

### Sitting and teleporting

Use `world.sitAvatar(avatar, prim)` and `world.standAvatar(avatar)` to simulate
viewer seating. `avatar.sittingOn` identifies the occupied prim. A sitter is a
child of the object's root: it moves with the root and stays put when its seat
prim moves or the sit target is edited, which only affects future sits. Deleting the object clears occupancy. Seating updates
`AGENT_SITTING` and `AGENT_ON_OBJECT`, clears movement bits, and fires
`changed(CHANGED_LINK)` throughout the object. The sit-target readers return
the avatar that took the sit target when it sat, for as long as it sits there,
even after the sit target is changed or removed. An avatar that sat before the
sit target was set never takes it. `llSitOnLink` requires an allowed
experience and an accepted avatar; `llUnSit` needs no runtime permission for a
sitter on its own object. Land ownership also permits unsitting other sitters.

`world.sitAvatar` seats the avatar whatever the sit flags say. The wiki says
`SIT_FLAG_SCRIPTED_ONLY` leaves scripted sits open; that was not measured,
because `llSitOnLink` needs an experience. `world.userSitAvatar(avatar, prim)`
is a viewer's sit request, and Second Life refuses it for
`SIT_FLAG_SCRIPTED_ONLY`. The request takes the asked-for prim's sit target
when it is free and not scripted-only, and otherwise the first such one in
link order. With no sit target to take, one scripted-only
prim anywhere in the object refuses it: the call returns `false` and no script
in that object gets an event. An avatar sitting on another object stands up
from it, and one sitting on the ground stays there. `@sit:<key>=force` is
refused the same way.

One avatar holds a sit target. A sit request on an object whose sit targets
are all taken seats the avatar on the prim it asked for, where and within the
reach it would sit on a prim without a sit target (below), unless the object
has a scripted-only prim. An avatar seated beside a sit target never takes it
over when the avatar holding it stands. `world.sitAvatar` seats an avatar on a
prim other avatars sit on; when the prim's sit target is taken, at the prim's
centre or at the placement it is given. rezless refuses a sit request that
would seat the avatar where another sitter already is with `CantSitNoRoom`, and
an avatar sitting on another object stands up from it. It seats the avatar at
its spot when the other sitter is anywhere else. Second Life, with another
sitter within about half a metre to the side or above, or 1.2 m below, refuses
the request or seats the avatar higher, lower, to one side or at the spot
itself. The result changes with the camera, the sitter's rotation and from one
try to the next, and no rule found yet fits it.

A prim without a sit target is out of reach more than 8 m away, unless
`world.setSitResponse` gives it a response. Second Life's rule for that reach
is not known, and 8 m from the prim's centre is an approximation: it gets 70
of 113 requests measured with prims of several sizes, shapes, turns and
heights right, and 14 of 21 with prims tilted about X or Y. A sit request on a
prim out of reach is refused too, and again an avatar sitting on another
object stands up from it. A sit target seats the avatar at any distance in the
region.

A sit request seats the avatar on a prim without a sit target where Second
Life does on a box. Take the line from a point 3 m behind the avatar and
1.94 m above it to the prim's centre. Seen from above, it leaves the prim
through a side. The avatar sits 0.09 m out from that side, in line with where
the line first meets the prim, and 0.63 m above the prim's top. It sits
upright, facing out from that side, and `PRIM_POS_LOCAL` and `PRIM_ROT_LOCAL`
of its link read that spot. In Second Life this holds for boxes and round
cylinders with an axis vertical. Spheres, tori, most prisms, cylinders with an
oval top and tilted prims seat the avatar elsewhere; rezless seats it on them
by the same rule. The point 3 m behind and 1.94 m above is where a
viewer's camera rests: `world.setAvatarCamera(avatar, position)` moves the
camera to a region position, and the line then starts there;
`world.setAvatarCamera(avatar)` and a teleport put it back. A click on the
prim, the `offset` of `world.userSitAvatar` from its centre in region axes as
a viewer sends it, moves the line's end from the centre to that spot on the
prim's surface: a click on a box's side seats the
avatar where the line first meets the box, and so does a click on a
cylinder's side. Where the line from above meets a box's top first, with or
without a click, the avatar sits at a side, in line with the spot where it
met: rays across the top from that spot towards the camera, away
from it and towards the avatar each reach a side, and the avatar sits at the
one nearest the spot. Where two are equally near, rezless takes the side
towards the camera, then the one away from it; Second Life follows no fixed
order there. Second Life refuses some clicks low on a side, depending on the
camera's angle and the prim's size, and rezless seats them. Clicks on a
cylinder's top and on spheres seat the avatar elsewhere in Second Life, and
on a prism it can sit about 2.5 cm lower. `world.sitAvatar` without a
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

A seated avatar is a link of the object, numbered after the prims. Several
sitters are numbered in seating order, and later sitters move down a link when
an earlier one stands. The first other link of a lone prim with several
sitters is the first sitter. `llGetNumberOfPrims` counts it, `llGetObjectPrimCount` does not, and a
lone prim is link 1 instead of 0 while someone sits on it. `llGetLinkKey`,
`llGetLinkName`, `llGetObjectLinkKey` and `llGetLinkPrimitiveParams` read the
avatar at its link number. `llSetLinkPrimitiveParams(Fast)` moves the sitter
with `PRIM_POS_LOCAL`, `PRIM_ROT_LOCAL`, `PRIM_POSITION` and `PRIM_ROTATION`,
all relative to the root; any other rule on an avatar link does nothing and
ends the rule list. `LINK_SET`, `LINK_ALL_OTHERS` and `LINK_ALL_CHILDREN` reach
the prims only. Unlinking a prim stands everyone seated on the object; linking
keeps them seated where they are. Media set through an avatar link with
`llSetLinkMedia` stays with the avatar.

In most link-taking calls a link number below `LINK_THIS`, such as -5 or -100,
names the first link that is not the caller: link 2 from the root, the root
from a child, and the sitter from a lone prim someone sits on. Calls that take
`LINK_SET`, `LINK_ALL_OTHERS` and `LINK_ALL_CHILDREN` as groups of prims read
it that way. That was measured in Second Life for `llMessageLinked` and the
calls that set prim parameters, colour, alpha, texture, material and sit flags,
the link sound calls, `llSetLinkTextureAnim` and `llLinkParticleSystem`. The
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
calls. A lone prim is link 0 until an avatar sits on it. That was measured for
the calls above. `llGetObjectLinkKey` reads link 0 as the root from any
prim, `llBreakLink(0)` does nothing, and `llSitOnLink` keeps its own rule, which
needs an experience to measure. `llGetLinkSitFlags` and
`PRIM_SIT_FLAGS` report `SIT_FLAG_SIT_TARGET` while the prim has a sit target;
a script cannot set that bit. `PRIM_ALLOW_UNSIT` and `PRIM_SCRIPTED_SIT_ONLY`
are the matching bits of the sit flags. A media error is said by the link the
call named: that prim, or the seated avatar from where it sits. The calling
script's `chat` keeps the error, with `from` set to that link's key when it is
not the script's own prim. Objects the avatar wears hear it from the avatar.

`llSetAgentRot` requires animation permission and changes yaw. A rotation
requested while sitting applies when standing. `llTeleportAgent` and
`llTeleportAgentGlobalCoords` require teleport permission from the owner, or
an accepted experience. Holding someone else's teleport permission gets
"Script trying to teleport agent without current permission!". An avatar out of
the region is passed over without a word. A non-owner who granted the permission
gets "Teleport LSL functions can only teleport the owner of the object."
Temporary attachments reject teleport calls and new
teleport-permission requests. Accepted teleports stand a sitter and move the avatar fixture.
Read attempts, including denials, through `s.teleportRequests`; `accepted`
means script checks passed, not confirmation from a remote simulator. Local
look-at vectors denote positions; cross-region vectors denote directions.
Map landmark asset UUIDs to `{ region, position }` in `world.landmarks`.
`llTeleportAgentHome` requires parcel ownership under both the script and target avatar and sleeps
five seconds. Supply `avatar.home` or the `addAvatar` option `home` to move to
a virtual destination; without it an authorized home request is recorded only.

`world.logOffAvatar(avatar)` logs an avatar off. A seat it sits on gets
`changed(CHANGED_LINK)` and its sit target is free again; scripts that hold
permissions for the avatar keep them. Its worn objects go back to its
inventory without an `attach` event, and temporary attachments are deleted.
Its viewer session ends as on a relog, so RLV restrictions and pending replies
go, and at logon the viewer starts up again as its `viewer` options say.
Until it logs on, scripts read it as no avatar at all: empty names, a zero
size, `llGetObjectDetails` `[]`, no `llGetAgentList` entry and nothing for a
sensor. `llRequestAgentData(key, DATA_ONLINE)` about it answers `"0"` by itself
0.15 s after the call, and `"1"` once it has logged on again; for an avatar
that has never logged off, the test still answers.
`world.logOnAvatar(avatar, { region?, position? })` brings it back
where it logged off, or where you say. It falls to the ground as after a
teleport and does not sit again. Two seconds later its worn objects are worn
again: each script gets `on_rez(0)` and then `attach`, with its variables and
permissions kept, and every prim has a new key. Each returns `false` when the
avatar is already logged off or on. `linkset.attachToAvatar` throws for an
avatar that is logged off.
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
validation. Cross-region and real
home success were not probed because i Doll must stay in SLua Tideland.

### Avatar animations

Use `s.setAnimationState(avatar, "Standing")` to register an avatar and choose its locomotion state. `s.getPlayingAnimations(avatar)` returns the same UUIDs as `llGetAnimationList`. Animation state is shared by scripts in the same region of a `World`, or the same linkset when no world is supplied. It survives script reset and removal. Permission-granted animation calls also register their target avatar, initially standing.

`BUILT_IN_ANIMATIONS` maps the name of each built-in animation to its key, both in lowercase. `BUILT_IN_ANIMATION_LENGTHS` maps the name of each built-in that ends by itself to its length in milliseconds; a built-in missing from it loops. Import both from `@rezless/vitest` or `@rezless/vm`. One `advanceTime` call by the unrounded length, from when the animation started, ends it:

```ts
import { BUILT_IN_ANIMATIONS, BUILT_IN_ANIMATION_LENGTHS } from '@rezless/vitest'

const dance = BUILT_IN_ANIMATIONS.get('dance1')!
s.fire('touch_start', { num_detected: 1, detected: [{ key: avatar }] }) // the script, granted PERMISSION_TRIGGER_ANIMATION, calls llStartAnimation("dance1")
expect(s.getPlayingAnimations(avatar)).toContain(dance)
s.advanceTime(BUILT_IN_ANIMATION_LENGTHS.get('dance1')!)
expect(s.getPlayingAnimations(avatar)).not.toContain(dance)
```

`llGetAnimation` reports locomotion, even while a script plays another animation. Overrides change the animation used for that state. Playback records animation UUIDs, without blending or priorities. A built-in animation ends by itself after its length as measured in Second Life, from 0.58 s (`prejump`) to 12.6 s (`stretch`), and then leaves `llGetAnimationList` and `s.getPlayingAnimations` for every script. Starting it again while it plays keeps its first end; starting it after it ends plays it in full again; `llStopAnimation` takes it out at once. The same holds when locomotion or an override plays it: `land` leaves 0.6 s into "Landing" while `llGetAnimation` still reads "Landing", and a one-shot a script already started keeps its first end when the state starts it. These built-ins loop and play until a script stops them: `aim_l_bow`, `aim_r_bazooka`, `aim_r_handgun`, `aim_r_rifle`, `away`, `busy`, `crouch`, `crouchwalk`, `dead`, `falldown`, `female_walk`, `fly`, `flyslow`, `hold_l_bow`, `hold_r_bazooka`, `hold_r_handgun`, `hold_r_rifle`, `hold_throw_r`, `hover`, `hover_down`, `hover_up`, `jump`, `motorcycle_sit`, `run`, `sit`, `sit_female`, `sit_generic`, `sit_ground`, `sit_ground_constrained`, `sit_to_stand`, `sleep`, `stand`, `stride`, `surf`, `turn_180`, `turnleft`, `turnright`, `type`, `walk`. `stand_1` to `stand_4` also play until stopped here; in Second Life they leave at times that vary with the region's own standing animation. Inventory animations also play until stopped. Tests drive locomotion changes explicitly with `setAnimationState`. In a world, sitting and standing set it as well: "Sitting" on an object, "Sitting on Ground" on the ground. Standing up, the avatar reads `AGENT_IN_AIR` and "Striding" for 50 ms, then "Standing"; after a stand from an object it also reads `AGENT_WALKING` and "Walking" from 350 to 480 ms. After a teleport, from a seat or not, it reads `AGENT_IN_AIR` and "Falling Down" for 600 ms, then "Landing" for 250 ms, then "Standing". An avatar that arrives from another region reads without `AGENT_ATTACHMENTS` and `AGENT_SCRIPTED` for its first 350 ms there. A flying avatar that sits down with no sit pilot keeps `AGENT_FLYING` for 320 ms; if it stands up in that time it reads "Hovering Up" until the flag clears, or "Hovering" after a teleport, then falls as after a teleport. With no state recorded, an avatar in the region reads its `llGetAgentInfo` flags: "Sitting", "Sitting on Ground", "Hovering" when flying, otherwise "Standing". An avatar of the world in another region reads "", and a teleport takes the avatar's state with it.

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
immediate `result`. Both refused and accepted requests are recorded. Acceptance
means the fixture's permission and argument checks passed, not that an external
transaction completed. Requests without a parcel fixture have no persistent log.

`llSetParcelMusicURL` updates `musicURL` for the land owner; subsequent reads see
it. `llParcelMediaCommandList` updates shared `media` settings for owner calls,
and `llParcelMediaQuery` reads them with LSL types. Agent-targeted media commands
stay in the log without changing shared settings. Playback has no renderer.
Ban/pass list edits and ejections are recorded without simulating access or
moving avatars. Object returns are recorded without deleting objects or changing
fixture land-impact counts; accepted return requests report zero objects returned.

`llSetParcelForSale` requires owner-granted `PERMISSION_PRIVILEGED_LAND_ACCESS`
and stores validated options in `parcel.sale`. Set `inEscrow: true` on a parcel
fixture to refuse a sale. Region `estateManagers` lists the UUIDs allowed to
submit `llManageEstateAccess` requests. These requests do not model estate-wide
list propagation or throttling. `llTransferOwnership` records an offer to an
avatar fixture in the same region without changing ownership or inventory.
Attachment and object transfer/copy permissions are not modeled.

Both money functions require `PERMISSION_DEBIT` granted by the object owner;
asking anyone else for it fails with a debug error. They record requests and
keep no balance. `llGiveMoney` always returns zero and says the measured debug
error for missing debit, a bad destination or an amount below 1.
`llTransferLindenDollars` returns a request key and queues `transaction_result`:
success for the owner or a World avatar, `LINDENDOLLAR_ENTITYDOESNOTEXIST` for a
known object, and the measured error for missing debit or invalid arguments.
A transfer to any other key stays pending. Tests can supply its result with
`s.fire('transaction_result', { id, success, data })`.

Refusals, errors, return codes and forced delays were measured on Aditi in
SLua Tideland on 2026-11-01. Successful mutations and offers follow the wiki;
land/estate rights were unavailable, and actual parcel edits, returns, ejections,
payments and ownership transfers were prohibited. No debit permission was
requested in-world. Group return-power reads follow the wiki; no group with
return powers on group-owned land was available to measure them.

### Paired RLV/RLVa fixtures

The [coverage matrix](../../docs/rlv-coverage.md) lists each delivered command
form for Kokua RLV 2.09.35.00 and Firestorm RLVa 2.4.2, with support depth,
comparison and test references. It also lists unsupported commands, settings,
recovery, rendering and inventory variants. Its generator reads `RLV_MANIFEST`;
the documentation test fails if the published matrix drifts.

The [paired viewer example](../../examples/rlv/README.md) runs one LSL file
against both profiles, with two independent controller objects, status queries,
scoped cleanup and named negative-channel expectations. It checks omitted and
explicitly disabled viewers with the same source too.

Run these commands from the repository root. The root Vitest configuration
uses workspace source aliases, so no build or development server is required.
A fresh checkout can use `pnpm install --frozen-lockfile --ignore-scripts`.

```sh
# Runnable paired example and manifest/document synchronization.
pnpm exec vitest run examples/rlv/paired-viewers.test.ts packages/vitest/test/rlv-coverage-doc.test.ts
# Focused detection, restrictions, status, actions and channel-policy integration.
pnpm exec vitest run packages/vitest/test/rlv-profiles.test.ts packages/vitest/test/rlv-version.test.ts packages/vitest/test/rlv-restrictions.test.ts packages/vitest/test/rlv-status.test.ts packages/vitest/test/rlv-sendchannel.test.ts packages/vitest/test/rlv-channels.test.ts
# Disabled-viewer regressions, including the end-to-end relay fixture.
pnpm exec vitest run examples/rlv/paired-viewers.test.ts packages/vitest/test/rlv-profiles.test.ts packages/vitest/test/rlv-status.test.ts packages/vitest/test/rlv-relay.test.ts -t 'disabled|inert'
# Every viewer integration suite.
pnpm exec vitest run packages/vitest/test/rlv-*.test.ts
# Update the generated matrix after a manifest change.
pnpm exec tsx scripts/rlv-coverage.ts
```

Select `viewer: { profile: 'rlva' }` for Firestorm or
`viewer: { profile: 'rlv' }` for Kokua on `World.addAvatar`.
Inspect `avatar.viewer.restrictions.snapshot()` for per-prim rules,
`avatar.viewer.commandLog` for query and forced-action outcomes, and
`avatar.viewer.diagnostics` for unsupported forms. Explicit avatar actions have
separate results, such as `fixture.chatActions` and `fixture.teleportActions`.
`enforced` applies only to the operation and options in the coverage contract.
`state-only` means a stored rule has no corresponding action enforcement.
Version replies and command discovery never prove complete conformance.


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

Viewer emulation is opt-in per avatar through
`world.addAvatar({ username, region, viewer: { profile: 'rlv' } })`.
Omitting `viewer`, or selecting `disabled`, leaves script chat and avatar behavior
unchanged. `avatar.viewer.reference` identifies the implementation and viewer version;
`avatar.viewer.diagnostics` belongs to that avatar alone. The reference versions
are Kokua RLV 2.09.35.00 and Firestorm RLVa 2.4.2.

`loadRlvPair({ source })` loads the same LSL into separate Worlds for `rlv` and
`rlva`. Each fixture exposes `world`, `avatar`, and `script`. Scripts are not
started, so tests can seed state before calling `script.start()`.

```ts
import { loadRlvPair, rlvExpectationFor, type RlvExpectations } from '@rezless/vitest'

const pair = await loadRlvPair({ source: `
  integer replies;
  default {
    state_entry() { llListen(42, "", NULL_KEY, ""); llOwnerSay("@version=42"); }
    listen(integer channel, string name, key id, string message) { ++replies; }
  }
` })
const expectations: RlvExpectations<number> = {
  shared: { kind: 'expected', value: 1 },
}
for (const profile of ['rlv', 'rlva'] as const) {
  const { script } = pair[profile]
  script.start()
  script.advanceTime(1000)
  const result = rlvExpectationFor(expectations, profile)
  if (result.kind !== 'expected') throw new Error(result.reason)
  expect(script.global('replies')).toBe(result.value)
}
```

The relay integration test runs the same MIT-licensed LSL relay and controller
fixtures under both profiles and disabled mode. The relay description contains
one authorized controller object UUID; an empty value denies all senders. The
controller description contains the wearer UUID and relay UUID, separated by a
comma. Only detach add/remove and fixed-channel status queries are allowed.
The fixtures use relay protocol 1.100 framing, per-command acknowledgements,
version and release. Pong receives no acknowledgement; recovery and optional
meta-commands remain outside the fixture. An `ok` confirms relay acceptance even
when the viewer is disabled or rejects a negative reply channel. Query results
travel from the avatar through the relay to the controller on a separate channel.
Release clears the relay issuer's rules and preserves unrelated issuers.

For divergent cases, replace `shared` with named `rlv` and `rlva` expectations.
An expectation can instead be `{ kind: 'unsupported', reason }`. These are
inspectable data; the helper does not skip tests or turn unsupported cases
into successful assertions.

Single or comma-separated `version`, `versionnew` and `versionnum` queries on profile-valid channels
(excluding DEBUG_CHANNEL) now queue avatar replies through normal listen matching.
Replies can reach the issuing prim and other listening prims or linksets; they use
the owner avatar's UUID and name. Script chat capture still contains the original
`llOwnerSay` messages only. `avatar.viewer.commandLog` records each command's
`sourcePrim`, status and optional `{ channel, text }` reply. Unsupported forms
also produce `avatar.viewer.diagnostics`; disabled viewers record neither.

Batches execute in order, skip empty comma entries, and continue after a failed
token. Each record preserves the token as `command` with one leading `@` and
exposes normalized `parsed` fields (`behaviour`, `option`, `parameter`, `kind`)
when the grammar accepts it. Status distinguishes `applied`, `replied`, `malformed`, and
`unsupported`. Parameter kinds are `add`, `remove`, `clear`, `force`, `query`,
and `unknown`; classification alone never applies restrictions or force effects.
Only a leading `@` in owner chat activates dispatch. Numeric channel parameters
accept decimal prefixes, including a sign and leading whitespace.

Kokua RLV `2.09.35.00` reports API `2093500` even for `versionnum:impl` and unknown options.
Firestorm RLVa `2.4.2` reports API `3040300`, implementation `2040213` for `:impl`, and an empty
reply for unknown numeric options. Both string queries ignore options. Kokua's
string suffix is the fixed fixture viewer version `26.4.0`.

`avatar.viewer.restrictions.snapshot()` returns a frozen array of frozen rules,
optionally filtered by emitter prim UUID with `.snapshot(sourcePrim)`. Each rule has
`sourcePrim`, `behaviour`, `option`, canonical `rule`, and `support`. The no-option
`tplm` form has `state-only` support. Its action is not enforced, and its command-log
status remains `unsupported` for action effects. No-option `sendchat` is enforced
by explicit avatar chat actions. No-option `tploc` is enforced for forced location travel. Seating
forms `sit`, `unsit` and numeric `sittp[:distance]` have
`enforced` support for explicit user actions and log `applied`. Diagnostics
distinguish updated state from unsupported forms.

No-option `detach` has `enforced` support. `fixture.attemptDetach(attachment)`
attempts to remove an attachment worn by the fixture avatar; omitting the argument
selects the fixture script's attachment. `attemptViewerDetach(avatar, linkset)`
exposes the same action directly. Both return `allowed`, `blocked`, or `no-op`.
Root and child locks protect the whole attachment until the last relevant issuer
removes its rule. Allowed fixture actions remove the attachment immediately;
advance its clock to deliver queued `attach(NULL_KEY)` events.

`@detachme=force` respects all root and child locks, including the issuer's own.
Kokua resolves child emitters to the containing attachment and ignores options.
RLVa child self-detach is inert even unlocked; nonempty options fail. An allowed
force command queues simulator completion after the LSL handler yields, so an
immediate `llGetAttached` still reads the prior point. Accepted viewer work
survives removal of the issuing script and ends when the linkset is removed. Command-log status is
`enforced`, with an `allowed`, `blocked`, `no-op`, or `failed-option` outcome.
Lock add/remove commands use `applied`. `llDetachFromAvatar` remains a separate
simulator action and bypasses viewer locks, retaining its root/permission checks.
Named-point locks and bare `detach=force` are described under attachment point
locks. Locked inventory attachments use the recovery lifecycle described below. Direct shared-folder removal and its nostrip
checks are described under Force removal and clothing actions.

Rules use emitter prim UUIDs, so scripts on one prim share state and separate
prims remain independent. `n`/`add` and `y`/`rem` are aliases. Duplicates and absent
removes do not change state. `@clear`, `@clear=`, and `@clear=<substring>` affect
only that emitter. Filters match canonical rule text, including options.
Kokua retains unknown wire names and options with `unsupported` effects. Firestorm
stores those no-option forms, notification registrations and the sendchannel forms below; other families
and option forms remain unsupported. Neither profile stores query or force parameters.

The `sendchannel` family has `enforced` support through explicit avatar actions.
`fixture.sendChat(channel, message, volume?)` or
`world.sendAvatarChat(avatar, channel, message, volume?)` sends avatar chat from
the current avatar position. Volume is `whisper`, `say` or `shout`, defaulting
to `say`, with hearing ranges of 10, 20 and 100 m through normal listener matching
across regions. Public chat also reaches avatar received-chat records at that range.
A negative channel reaches 20 m across regions whatever the volume. These actions support every
signed 32-bit channel. Other channels return `unsupported`; automatic query reply
channel policy is separate. `sendchannel` blocks negative channels too. RLVa
ignores negative channel exceptions; Kokua matches them literally. RLVa splits text over 1023 bytes
into several messages (see Avatar chat); other payload limits beyond the
negative-channel 254 bytes are outside this action fixture.

```ts
const pair = await loadRlvPair({ source: `integer heard; default {
  state_entry() {
    llListen(42, "", llGetOwner(), "");
    llOwnerSay("@sendchannel=n,sendchannel:42=add");
  }
  listen(integer channel, string name, key id, string message) { ++heard; }
}` })
for (const fixture of Object.values(pair)) {
  fixture.script.start()
  expect(fixture.sendChat(42, 'allowed').status).toBe('sent')
  expect(fixture.sendChat(43, 'denied').status).toBe('blocked')
  expect(fixture.script.global('heard')).toBe(1)
  expect(fixture.chatActions.at(-1)?.reason).toBe('sendchannel')
}
```

Ordinary `sendchannel` accepts an exception from any prim. `sendchannel_sec`
requires every secure issuer to grant its own exception. `permissive=n` extends
that requirement to every restricting issuer; removing it restores ordinary
cross-prim exceptions. Both ordinary and secure option forms grant exceptions.
RLVa accepts positive numeric option prefixes; Kokua matches the literal decimal
channel text. Channel 0 bypasses sendchannel restrictions. Other command families
are not affected by this fixture's permissive evaluation.

No-option `sendchat` filters channel 0 with the profile's default OOC and
ellipsis settings. Ordinary speech becomes `...`; `((OOC))` and short slash
gestures pass. Safe emotes truncate at twenty units or a period-based limit. Kokua counts
UTF-8 bytes. RLVa counts characters but uses the period's UTF-8 byte offset
to set the shorter limit. Kokua accepts colon poses and discards text
before an embedded `/me`. RLVa additionally filters question marks in emotes.
Both block DEBUG_CHANNEL under `sendchat`. Other private channels remain
independent. Gesture expansion and alternate settings are outside this action fixture.

`emote=n` removes the safe-emote length and sentence limits under `sendchat`;
forbidden punctuation still becomes ellipsis. `redirchat:<channel>=n` and
`rediremote:<channel>=n` suppress the original public message and send one copy
per issuer and option to every allowed target. Each target respects `sendchannel`
and `sendchannel_except`. Frozen action records include `redirected` entries
with channel, message, volume, delivery status and denying restrictions. No target
receiving the message means status `blocked`; the reason names the redirect family.

Kokua redirects OOC and gestures under its default settings. Its `sendchat`
filter runs before `rediremote` unless `redirchat` is active. With `redirchat`,
unredirected emotes receive punctuation checks without truncation. Redirects retain
the transformed volume. Nonempty unusable channel options suppress public chat
without sending a copy. RLVa redirects before `sendchat`, leaves OOC and short
slash gestures public, and sends redirects as shouts with a 1023-byte UTF-8 limit.
It rejects unusable channel options and blocks DEBUG_CHANNEL for the matching
redirect family. Both support add/remove aliases and issuer-scoped clear.
Payload limits for Kokua, gesture expansion and alternate settings are outside
this redirection contract.

`sendchannel_except:<channel>` is an additional channel denial and overrides
`sendchannel` exceptions. Kokua checks literal decimal channel text directly.
RLVa accepts positive numeric prefixes and activates its exclusion list only
while a no-option `sendchannel_except=n` rule exists. The switch and list entries
may come from different issuers. RLVa also supports `sendchannel_except_sec`: every
secure issuer must list the channel before it is denied. With `permissive=n`,
every activating issuer must list it. Kokua leaves the secure form unsupported.
Public chat and automatic replies are unaffected.

No-option `chatshout` converts public shouts to say, `chatwhisper` converts
public whispers to say, and `chatnormal` converts public say and shout to whisper.
Kokua applies `chatwhisper`, then `chatshout`, then `chatnormal`. RLVa applies `chatnormal` first and performs only one transformation.
With both `chatwhisper` and `chatnormal`, a requested whisper stays whisper in
Kokua and becomes say in RLVa. Private channels bypass these restrictions.
The delivered volume determines both script and avatar hearing range.
Nonempty options and secure aliases remain unsupported.

Action records retain the requested `volume`; sent actions also include
`deliveredVolume`. Volume changes keep status `sent`, and active volume rules
appear in `restrictions`. `reason` continues to describe text filtering or denial.
Successful action records include `deliveredMessage`; `message` retains the
original attempt. Rewritten actions have reason `sendchat` and status `sent`.
Blocked DEBUG_CHANNEL actions have reason `sendchat` and no delivered message.

Supported restriction commands have command-log status `applied`. Frozen
`fixture.chatActions` snapshots, also available through `avatarChatLog(avatar)`,
retain every attempted channel, message, status and denying restrictions with
issuer UUIDs. A denied action creates no listener event or synthetic chat notice.
Script `llSay` and `llRegionSay` output and automatic viewer query replies remain
independent of this action policy.

`@notify:<channel>[;<filter>]=n|add` registers restriction notifications;
`y|rem` removes the issuing prim's exact wire registration. Different prims may
subscribe independently. Identical adds do not duplicate registrations. Substring
filters match rule names and options, excluding the parameter suffix. Messages
start with `/` and contain no issuer UUID. They enter ordinary LSL `listen`
events as avatar-origin replies, using the query reply channel, range and length
policy independently of sendchannel restrictions.

Kokua normalizes notification suffixes to `=n` and `=y`, suppresses duplicate adds
and reports absent removals. Firestorm preserves aliases, including the first
stored alias when an add is repeated, and reports failed external add/remove
commands. Kokua sends `/clear[:filter]` before removing matching rules, then sends
individual `=y` notices while subscriptions remain. Firestorm removes matching
rules before notifying remaining subscribers of `/clear[:filter]`; internal
individual removals stay silent. Missing-emitter collection follows those clear
sequences. Subscriptions persist through script reset and removal and are collected
with other rules when their emitter disappears. Collection notifications retain
the original viewer identity if the emitter changes owner.

Both profiles accept numeric channel prefixes. RLVa requires a positive channel
other than DEBUG_CHANNEL and at most one filter field; empty filters are accepted.
Kokua also delivers on negative channels and DEBUG_CHANNEL, skips empty semicolon
fields and uses the first nonempty filter field. Zero and nonnumeric channels
never deliver. Kokua retains invalid wire registrations for inspection.
Inventory-offer notifications are described under Inventory offer decisions.
Clothing, attachment and seating action notifications remain outside this
fixture. Successful registration commands have `applied` status;
unsupported forms remain visible in command logs and diagnostics.

Script reset, state changes, and script removal preserve rules. Missing prims lose
their rules on virtual-time viewer collection. RLVa distinguishes known and
never-resolved issuers; Kokua collects all missing issuers on its maintenance
pass. Startup phases and collection settings are described under Viewer sessions.
Linking and unlinking keep rules associated with their emitter UUID.

`@getstatus[:<filter>[;<separator>]]=<channel>` replies with the calling prim's
stored rules. `@getstatusall` includes every emitter. Both use substring filters
on canonical rule text, including options, and prefix each match with the
separator. No matches produce one empty reply. Rules retain insertion order
within a prim; avatar-wide replies visit prim UUIDs in ascending order and retain
duplicates across prims. Removing and re-adding a rule puts it last in that prim.

The default separator is `/`, including an explicitly empty separator. Kokua
keeps everything after the first semicolon as the separator; Firestorm uses only
the second field and ignores later fields. For `@getstatus:;a;b=<channel>` with
one stored `sit` rule, Kokua returns `a;bsit` and Firestorm returns `asit`.
Queries report only stored rules and do not extend restriction support.
`getRlvStatus(profile, avatar.viewer.restrictions, option?, sourcePrim?)` from
`@rezless/vm` returns the same untruncated wire string for assertions or other
query handlers. Omit `sourcePrim` to include all prims. Snapshots retain their
separate inspection order.

`seedRlvInventory(avatar, { sharedRootId, entries })` replaces one avatar's
inventory fixture. Each entry has a stable `id`, `parentId` (or `null`), `name`
and `kind` (`folder` or `item`). Entry order defines direct-child order. The
shared root is explicit; `null` means absent even if a folder is named `#RLV`.
The same configuration can be supplied as `viewer.inventory` to `world.addAvatar`.
Re-seeding retains detached objects and their script state while their item IDs
remain in the new entries. An explicit `wornAttachments` mapping can associate
an existing detached object with an item by root key, or replace that item's
previous root mapping. Removing an item also drops its remembered object.
`avatar.viewer.inventory.snapshot()` returns frozen copies. Duplicate IDs,
missing or non-folder parents, invalid shared roots and cycles are rejected
without replacing the previous fixture. Ordinary inventory can be seeded
outside the shared root. Prim contents remain separate. Inventory offers append content only after an explicit acceptance.
Folder `folded: true` supplies the effective RLVa folded-folder state, including
legacy naming; automatic naming and attachment-point inference are outside this fixture.

`@getinv[:<path>]=<channel>` returns direct folder names through the existing
reply queue and channel policy. Names retain fixture order, casing, commas and
duplicates. Items, empty names and dot-prefixed names are omitted. An absent
shared root, missing path or empty folder produces one empty message.

Both profiles match paths without case sensitivity and prefer exact names over
partial names. RLVa chooses the first exact duplicate and permits explicit
hidden paths. Its listings also omit slash-bearing and effectively folded folders.
Kokua excludes hidden paths, chooses the last exact duplicate, strips pipe suffixes
from path segments, and matches the longest span of a slash-bearing folder name.
Empty slash segments are ignored; a slash-only path selects the root for RLVa
and yields an empty result for Kokua. Neither profile escapes the shared tree.
`getRlvInventoryList(profile, avatar.viewer.inventory, path?)` returns the
untruncated result from `@rezless/vm`. Inventory links, live fetching and
automatic naming remain unsupported. `getinvworn` and direct attachment wear
have separate contracts below.

`@getattach[:<point>]=<channel>` reads existing live linkset attachments for the
owning avatar, using the attachment avatar rather than the object's owner.
Without a point it returns 56 characters: a reserved `0`, then occupancy bits
for attachment IDs 1 through 55. Multiple objects at one point produce one bit.
Named queries return `1` or `0`; invalid names produce an empty reply. RLVa
records `outcome: 'failed-option'` on that reply; Kokua has no option failure. `root`
aliases `avatar center`. HUD names use `center`, `top`, and so on, without a
`hud ` prefix. Attach and detach fixtures through `linkset.attachToAvatar` and
`linkset.detachFromAvatar`; replies observe the current state. HUDs appear in
these queries even though `llGetAttachedList` omits them.

Only RLVa supports `@getattachnames[:<group>]=<channel>`. It returns capitalized,
comma-separated occupied point names once each in attachment-ID order. Empty
occupancy produces an empty reply. Groups are `head`, `torso`, `arms`, `legs`
and `hud`; unknown options include all points. The `hud` filter uses viewer
group 8, which contains Jaw and newer skeleton points. HUD points themselves
use group 9 and are included when querying all points.

`RLV_ATTACHMENT_POINTS` exposes the frozen canonical table.
`getRlvAttachmentReply(linkset, avatar.viewer, behaviour, option?)` returns the
untruncated text, or `undefined` for unsupported queries. `setRlvAttachmentBridge(
avatar.viewer, rootKey)` identifies an existing valid Firestorm bridge fixture;
pass `undefined` to clear it. RLVa excludes this object only at Center 2. Kokua
counts it normally. No bridge is synthesized or inferred from an object's name.
`RLVA_ATTACHMENT_SETTINGS.hideLockedAttachments` is fixed at the reference
default `false`, so self-locked attachments remain visible. Lock-filter setting
overrides, `getaddattachnames` and `getremattachnames` remain outside the
query forms. Attachment lock enforcement has a separate contract.

`RLV_MANIFEST` schema version 3 lists covered forms, reference implementation
versions, files and symbols, and wiki comparisons. Query support marked `enforced`
means a reply is delivered; version reporting does not imply support for other
commands or viewer actions. Per-object compatibility settings remain outside the covered forms.

Object replies use the avatar UUID, name and current position. Positive replies
reach listeners within 100 m across region boundaries, including the issuing prim.
Kokua accepts signed nonzero channels; its negative replies use dialog delivery
within 20 m, across region boundaries too. RLVa rejects negative channels, zero
and DEBUG_CHANNEL. Kokua permits DEBUG_CHANNEL and delivers it through the shout path.
Rejected channels do not produce an empty reply; valid queries with empty results do.

`sendViewerReply(linkset, avatar, channel, message)` from `@rezless/vm` exposes the
same delivery policy to fixtures and future query handlers. It returns the attempted
`{ channel, text }` reply, or `undefined` for rejection or a disabled viewer. Kokua
cuts raw UTF-8 bytes at 1,023 for positive channels and 254 for negative channels;
incomplete characters become U+FFFD in VM strings. RLVa keeps complete characters
within 1,023 bytes. Query replies produce one message, without splitting. Ordinary
script chat uses its existing routing and limits.


### Viewer editing and inventory rezzing

`fixture.edit(prim)` opens the editor through the profile's edit permissions.
`world.attemptAvatarEdit(avatar, prim)` exposes the same action. Outcomes are
`opened`, `blocked`, or `unsupported`, with a reason and deciding restrictions.
`fixture.editActions` returns frozen action records. Root UUID options to `edit`
grant access to the whole linkset; `editobj:<root-uuid>` denies it. Child UUIDs do
not target the root. `editworld` and `editattach` independently deny world and
attached objects, including HUDs for `editattach`.

Kokua RLV 2.09.35.00 supports `edit_sec`. Each secure issuer must grant its own
exception, and `permissive=n` extends that rule to ordinary edit locks. Firestorm
RLVa 2.4.2 rejects `edit_sec` and keeps edit exceptions permissive. Kokua's
`interact` blocks direct editing of non-HUD targets; RLVa's direct editor check
allows it. Editor selection has no touch-distance check.

`fixture.rez(itemId, position)` and `world.attemptAvatarRez(avatar, itemId, position)`
drop a saved inventory object into the avatar's current region. `rez` and
`interact` block drops in both profiles. Outcomes are `rezzed`, `blocked`, or
`unsupported`, with deciding restrictions and the created `object` on success.
`fixture.rezActions` records attempts. Seed an object definition through an inventory
entry's `object` and `assetType: 'object'`. Allowed drops create fresh keys, retain
saved script state and queue `on_rez(0)`. Copyable inventory items stay available, and
a no-copy item leaves inventory when it is rezzed. Missing object definitions return `unsupported`.
Parcel build permissions, land capacity and simulator placement are outside this
fixture. The supplied position is the new root position.

`fixture.take(prim, { copy, offset })` and `world.attemptAvatarTake(avatar, prim, { copy, offset })` take
an object the avatar owns into inventory, or a copy of it. Outcomes are `taken`, `blocked`
or `unsupported`, with deciding restrictions and the saved `object` on success;
`fixture.takeActions` records attempts. A taken object leaves the world, and an avatar
sitting on the object is stood up either way. Worn objects, a take of an object of another
owner, a copy of one that everyone may not copy (prims and contents), a copy of one the owner
can't copy (a prim or anything in a prim's contents), and a take of the seat the avatar sits on
are `unsupported`: no viewer offers that Take. A copy taken by another avatar is theirs, with
next-owner permissions, and an item in its contents that they can't both copy and transfer no
longer lets everyone copy it. The original's scripts get `changed(CHANGED_OWNER)`, or one
`changed(CHANGED_LINK | CHANGED_OWNER)` when the copy stood up an avatar sitting on it. The
refusals follow the viewers' menu code. Firestorm RLVa 2.4.2 blocks both under `interact`, and
under `fartouch` when the prim's center is past the reach and the clicked point (`offset` from
that center, along the region's axes) is more than 1.5 m away. Those come before the refusals
for another owner's object, for the seat on a Take, and for `no-copy` on a Take Copy. RLVa
blocks a copy of the seat its avatar sits on under `unsit`, after `no-copy`, and a take under
`rez`, under `edit` (even with an exception for the object) and under an edit lock on the
object. Kokua RLV 2.09.35.00 blocks a take under `rez` and has no check on a copy. `linkset.copy()` and `llDerezObject` are the simulator's side
and take no notice of the viewer's restrictions.

`fixture.drop(attachment, position)` and `world.attemptAvatarDrop(avatar, linkset, position)`
drop a worn object with the viewer's Drop (the fixture's own object by default), and
`fixture.duplicate(prim, offset, clicked)` and `world.attemptAvatarDuplicate(avatar, prim, offset, clicked)` copy
an object with its Duplicate. Outcomes are `dropped` or `duplicated`, `blocked` or
`unsupported`, recorded in `fixture.dropActions` and `fixture.duplicateActions`. A Drop needs
an attachment with an inventory item, so not a temporary one; a Duplicate needs an object in
the world that the avatar owns and may copy. Firestorm RLVa blocks a Drop for a locked
attachment (`detach` from the object itself, `detach` or `remattach` on its point, folder
locks) and under `rez` or `interact`. It blocks a Duplicate under `interact`, and under `rez`,
`edit`, an edit lock on the object, an object it can't edit while one of those or `unsit` is
set, or `unsit` for the object its avatar sits on; `editworld` alone, `sittp` and `standtp`
leave it on. Under `fartouch` it selects the object only when the prim's center is within reach
or the clicked point (`clicked`, from that center) is within 1.5 m, as for Take. Kokua blocks a Drop for a locked attachment and under `rez`, and a Duplicate of an
object it can't edit.

`linkset.duplicate(offset)` is a shift-drag copy, or with an `offset` the viewer's Duplicate:
a new object at the original's place plus `offset`, for an object in the world that its owner
may copy. The region leaves the copy's last script out of its count. The copy's scripts start from the top with `state_entry` and no `on_rez` (a stopped
script stays stopped until it is started). They all start together, unless the test passes `{ startScripts: false }`; then each waits until the test passes it to `copy.startAll`. The copy of a crashed script runs when the script is set running, except an SLua one,
whose copy runs only if it was stopped and started again, or taken and rezzed or worn from inventory, since the crash. An avatar sitting on the original stays there.
`linkset.dropFromAvatar(position)` drops a worn object to the ground, at `position` or where
its wearer stands. It keeps its key and its scripts' state, they get `attach(NULL_KEY)`, the
region counts its scripts again, its inventory item is gone, and RLV restrictions it set stay
in force. Its scripts lose controls and camera control and keep their other permissions. A
temporary attachment has no item to drop, so it stays worn. Like `attachToAvatar`, it applies
no viewer refusals such as RLV attachment locks; `fixture.drop` does.

`interact` blocks user click sitting and inventory drops in both profiles. HUD
touches bypass it. RLVa applies it before `touchme`; Kokua applies it to world
touches after `touchme`, leaving attachment touch checks unchanged. Forced sitting
and simulator actions remain independent.



### Giving an object to another owner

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

A take removes the object from the world; with `{ copy: true }` the original stays, and a copy of
an object the owner can't copy is refused with reason `no-copy`. The rezzed
object has new keys and belongs to the buyer: its scripts get `on_rez(0)`, then a `changed` event
with `CHANGED_OWNER` set, and hold no permissions. When the owner rezzes the saved object
themselves, its scripts keep their permissions and no `changed` event carries `CHANGED_OWNER`.
Other events come as they do for any take and rez. A seat someone sat on when it was taken gets
`changed` with `CHANGED_LINK` after `on_rez`, in the same event as `CHANGED_OWNER` for the buyer,
and a Take Copy of a physical object that is still settling can give the original a `moving_end`.

`seedRlvInventory` replaces the avatar's whole inventory fixture, so if the test seeded the buyer
before, pass that configuration again with the item added to its entries. Giving the item this
way applies no next-owner permissions: set `take.object!.prims[0]!.permMask` to the masks the
buyer should get. The take and the rez go through the avatars' viewers, so RLV restrictions can refuse them
(the rez under `rez` or `interact`); the result's `status` is then `blocked`.

A copyable item stays in the buyer's inventory and can be rezzed again. A no-copy item leaves
their inventory when it is rezzed, so a second rez of it returns `unsupported` with reason
`item`. The item is no-copy when the buyer can't copy it, one of the object's prims, or anything in
a prim's contents. An item seeded with its own masks (`content`) applies them to the rezzed object.
When the saved object belongs to someone other than the avatar rezzing it, the item's base and
owner masks limit each prim's, and every prim gets the item's next-owner mask. Rezzed by its owner,
each prim keeps its own base and owner masks, even when the item is no-copy because of something in
its contents. The owner's own item gives every prim its next-owner mask when
`content.nextOwnerEdited` is set, as when the owner changed the item's next-owner permissions in
inventory, and the root prim's next-owner mask otherwise, as for an item left as taken or a Take
Copy of another avatar's object. Wearing the item with an RLV command applies its masks the same
way, and the worn prims keep them through a detach and a later rez. An item seeded without its own masks leaves every
prim's masks as they were saved.

### Avatar movement restrictions

`fixture.move(action)` and `world.attemptAvatarMovement(avatar, action)` accept
`fly`, `land`, `jump`, `alwaysrun`, `temprun` and `walk`. Results report `allowed`,
a denial reason and deciding restrictions; `fixture.movementActions` retains them.
Flight changes update `AGENT_FLYING` for `llGetAgentInfo`. Either run mode sets
`AGENT_ALWAYS_RUN`; walking or clearing the final active mode removes that bit. Jump records upward
input permission without simulating airborne motion. Seated avatars cannot take off.

Both profiles stop flight on `fly=n`. Firestorm RLVa 2.4.2 separately clears and
blocks always-run and temporary-run modes; `jump=n` blocks upward input while
grounded. Kokua RLV 2.09.35.00 clears both run modes under `temprun=n`, and under
`alwaysrun=n` when always-run is active. Removing locks never restores modes.
Only RLVa supports `fly[:true|false|0|1]=force`, exempting the issuing prim from
its own flight lock. Other issuers still block forced takeoff.

`getAvatarMovementState(avatar)` initializes mutable `avatar.movement` state.
An initial `AGENT_ALWAYS_RUN` info bit seeds always-run mode. Set the movement
fields explicitly when a fixture needs to distinguish temporary running.
`adjustheight` force changes its `hoverOffset`, clamped to -2 through 2 metres,
without moving the avatar. Relative `reference;scalar[;offset]` forms with a
nonzero scalar need an explicit `pelvisToFoot` skeleton distance. Kokua uses
integer-prefix centimetres and retains that fallback for a zero scalar; RLVa
accepts decimal numeric prefixes and validates every field. Set `hoverEnabled=false`
to model an RLVa region without hover support for a server-baked avatar.

`getRlvViewerState(avatar)` exposes `adjustheight`'s current hover offset and
RLVa's `allowidle` policy: a 1800-second idle threshold and preservation of away
state on away-animation completion. It does not run an idle timer or set
`AGENT_AWAY`. Kokua keeps `jump`, `allowidle` and forced flight unsupported.

### Viewer seating

Explicit user seating uses `fixture.userSit(prim, offset?)` and
`fixture.userStand()`. Both return a boolean and drain due events. World callers
can use `world.userSitAvatar(avatar, prim, offset?)` and
`world.userStandAvatar(avatar)`, then advance virtual time to deliver events.
These attempts enforce `interact`, `sit`, seated `unsit`, and `sittp[:distance]` without issuer
exemptions. The optional offset is a region-axis pick offset, independent of the
configured sit target. The minimum numeric distance applies, defaults to
1.5 m and excludes the exact boundary. Kokua compares signed limits; RLVa squares
the combined limit. Both profiles accept hexadecimal prefixes, infinity and NaN.
Kokua uses `atof` prefixes, invalid text means zero, numeric overflow becomes
infinity and underflow becomes zero. Its minimum starts at one million metres,
ignoring NaN and positive infinity. RLVa uses `stof` prefixes and rejects malformed
text and numeric overflow or underflow. Its sorted modifier list inserts equal or
unordered values before existing values. Removing a NaN rule cannot remove its
modifier by float equality; session reset clears it.
`world.sitAvatar`, `world.standAvatar`, `llSitOnLink` and `llUnSit` retain their
independent simulator behavior. Force-sit issuer rules remain profile specific.


`getsitid` uses the existing reply-channel policy. It returns the null UUID
standing and the linkset root UUID on an object, including child sit targets.
Firestorm RLVa 2.4.2 reports the avatar UUID during ground sitting; Kokua RLV
2.09.35.00 reports null on the ground. Query options are ignored.

`sit:<uuid>=force` seats the owner through World seating without granting script
permissions. It uses the requested free sit target, then the first free configured
target in link order. Objects must be live, unattached and in the avatar's region;
occupied seats and unknown targets leave the current seat intact. Neither viewer
imposes a distance cap on forced sits. Configured targets work throughout the
same region. Plain prims use explicit simulator responses for farther surfaces:

```ts
world.setSitResponse(seat, {
  position: { x: 0, y: -10.09, z: 0.88 }, // Prim-local final avatar position.
  rotation: { x: 0, y: 0, z: -Math.SQRT1_2, s: Math.SQRT1_2 },
  autopilot: { durationMs: 2000, success: true }, // Optional navigation outcome.
})
```

A response without `autopilot` seats immediately. Otherwise virtual time completes
the pilot before seating and `CHANGED_LINK`; failure leaves the avatar standing.
Already seated on the same linkset, the viewer bypasses autopilot. Command logs
record `pending` followed by the completion outcome. `world.cancelSitAutopilot(avatar)`
cancels the pilot. New accepted sits replace pending ones; session reset discards
them. Position, region and parent changes cancel outstanding pilots, including a
teleport back to the original coordinates. Completion rechecks occupancy and target
lifetime before seating.

`world.setSitResponse(seat, null)` refuses a request, and `undefined` restores the
default. Responses snapshot their inputs. Positions and rotations follow the seat
when it moves. Defaults retain configured sit targets and nearby plain-prim centre
poses within 8 m. Far plain prims without a response refuse with `world-constraint`
instead of `unsupported`. Simulator seating through `world.sitAvatar` bypasses
these viewer response fixtures. User attempts still check their clicked point
against `sittp` before accepting a response; forced sits bypass that restriction.
Pathfinding, automatic collision placement and avatar body offsets remain explicit
inputs rather than a simulated physics or avatar skeleton.

Force `sit`, `sitground` and `unsit` reach World seating 10 simulator frames (222 ms)
of virtual time after the command (the grid took 8 to 11 frames, mostly 10), and the command log
records `pending` first. Until then `getsitid`, later commands in the same message
and event, and `llGetAgentInfo` see the old seat, so step virtual time (250 ms is
enough) after an RLV force sit or stand before reading the seat. Lock checks run
at the command.

Empty and null-UUID sit requests ground sitting in RLVa and have no effect in
Kokua. `sitground=force` ground-sits in both profiles and ignores its option.
Ground sitting sets `AGENT_SITTING`, clears `AGENT_ON_OBJECT`, and removes an
existing object seat. From a seat, the avatar stands first, so the seat's
`CHANGED_LINK` handler reads it standing, and sits on the ground 300 ms later (the grid's delay varied between 0.265 and
0.53 s in seven runs over two sessions);
advance virtual time to finish it. The command log records `pending`, then the outcome. A later sit request drops it. Kokua checks
its sit locks again before that ground sit; RLVa does not. In RLVa a standtp return
replaces it, and RLVa then ground-sits the avatar at its next stand from an object. `unsit=force` stands the avatar. Successful object sit/stand
operations produce normal `CHANGED_LINK` events; ground sitting adds no object link.
A forced ground sit of a seated avatar is a stand followed by a ground sit, so the seat's
`changed` handler reads the avatar as standing, as in Second Life.

Object force sit obeys all no-option `sit` locks and, while already sitting, all
`unsit` locks. RLVa force unsit and ground sit exempt only the issuing prim;
Kokua force unsit and ground sit exempt no emitter, and its ground sit also obeys
an enforced `interact` lock. Force commands retain these checks independently of user attempts.

`standtp=n` returns the avatar after user stand, force unsit, `llUnSit`, or seat
deletion. Viewer object-sit requests from standing save the global return origin.
Kokua also saves the current position when a new rule is added, including while
seated; duplicate adds leave it intact. RLVa does not capture an origin when the
rule is added after sitting, and refuses object-sit requests while already seated
under `standtp`. RLVa ignores a zero global origin; Kokua can return there.

The return uses `World.teleportAvatar`, preserves facing, and sends the normal
`CHANGED_TELEPORT` and applicable `CHANGED_REGION` events to worn scripts. Advance
virtual time to complete it; a return to another region reaches worn scripts 640 ms
after the avatar leaves. A return already queued survives removal of the rule. Viewer session reset cancels
pending returns and clears saved origins.
Kokua returns only with direct parcel teleport routing, the default when no parcel
fixture is supplied. RLVa returns regardless of that setting. Return travel
bypasses `unsit`, `sittp`, `tploc`, `tplocal`, and `tplm`; these locks still govern
ordinary actions, including whether user stand or force unsit is accepted.
Login persistence and Kokua's optional standtp defeat setting are outside the fixture.

Inspect `avatar.viewer.commandLog` records with `status: 'action'`: `action`,
`actionOutcome` (`applied`, `unchanged`, `refused` or `pending`), requested `target`, resulting
`seat`, and an optional refusal `reason`. A force request logs `pending` and then
its outcome once the region answers. A teleport that overtakes it closes a sit as
`refused`, a stand as `unchanged`, and lands a ground sit at a destination in the
same region (`refused` for another region). Unsupported forms retain diagnostics.
The manifest includes `getsitid`, force `sit`/`sitground`/`unsit`, and add/remove
`sit`/`unsit`/`sittp`/`standtp` forms in command discovery.

### Command discovery and shared folder queries

`@getcommand[:<substring>[;<type>[;<separator>]]]=<channel>` is available in the
Firestorm RLVa 2.4.2 fixture. It lists implemented manifest forms, including
state-only restrictions, rather than the full viewer dictionary, in the
dictionary's order. Environment and debug settings and the overlay and sphere
modifiers are not dictionary entries, so they stay out of discovery. The default
and `any` type include add, force and reply forms; `add`, `force` and `reply`
select one type. Names match substrings. The separator defaults to `;`; an
explicit empty separator concatenates names. Extra fields are ignored and wire
options are lowercased. No matches and unknown types each deliver one empty
reply, but unknown types also record `invalid-option`. Replies use the existing
channel and length policy. Kokua RLV 2.09.35.00 has no discovery query handler;
its numeric query produces no reply, while add/remove follows generic wire-rule
storage with unsupported effects.

`getRlvCommandCoverage(profile)` from `@rezless/vm` returns frozen form snapshots
with `behaviour`, `type`, `option` and `support`. Manifest `commandForms` entries
are the discovery registry. Include each implemented form and give it its own
support depth; unsupported entries describe recognized forms without advertising
them. `getRlvCommands(profile, option?)` returns untruncated discovery text, or
`undefined` for Kokua. Discovery orders restrictions before force commands and
replies, and names within each type; separate forms can repeat a name.

Unsupported command-log records retain status `unsupported` and expose an
`outcome` for `unknown-behaviour`, `wrong-parameter-kind`, `unsupported-form` or
`invalid-channel`. Diagnostic details include the same outcome. Unknown means
absent from the profile's manifest registry, which does not model every viewer
command. Existing state-only restriction diagnostics and snapshots describe the
retained state separately. No failure acknowledgement is invented on the wire.

`seedRlvInventory` also accepts `wornAttachments: [{ itemId, rootKey }]`.
Each mapping identifies a seeded item and the root UUID of an existing linkset.
Items and roots must be unique; invalid mappings leave the previous fixture
intact. Seeding mappings does not attach objects. Queries read the current live
avatar attachment state, in attachment order, so detachment, reattachment and
point changes take effect immediately. Duplicate item names retain their identity.

`@findfolder:<criteria>=<channel>` returns one matching shared folder path;
`@findfolders:<criteria>=<channel>` returns all matching paths. All nonempty
`&&` terms must match the folder name without case sensitivity. Kokua traverses
children before their parent and takes the first match, skipping dot- and
tilde-prefixed subtrees. RLVa traverses parents first and picks the deepest
single match, with the first match winning ties. Its hidden, tilde-prefixed and
slash-bearing names do not match, but their descendants remain searchable.
Multiple results preserve traversal order and commas in names remain unescaped.
Kokua alone accepts a custom separator after a semicolon on `findfolders`.

`@getpath[:<selector>]=<channel>` and `@getpathnew[:<selector>]=<channel>`
accept a clothing/bodypart layer, an attachment point, an attachment object UUID,
or an empty selector for the issuer. Inventory UUIDs cannot select objects. Only paths under the explicit
shared root are exposed. `getpath` selects the first result; `getpathnew` lists
all paths with commas, including duplicate paths. Kokua retains empty positions
for point attachments without shared inventory items; RLVa omits those items.
RLVa collapses an effectively folded containing folder to its parent. These
fixtures cover modifiable attachments; no-mod folder-name inference, inventory
links and wear operations are outside these path-query fixtures.

Layer selectors read `wornWearables` in fixture order, representing wearable order
in Kokua and current-outfit item order in RLVa. Both skip clothing outside the
shared root before choosing the first `getpath` result. Empty layers and absent
shared roots reply with an empty string. All 17 clothing and bodypart layers are
recognized. Kokua preserves empty shared-root positions in `getpathnew`; RLVa
inserts commas only after a nonempty reply, omitting leading empty paths.
Invalid selectors reply empty, with `failed-option` in RLVa.


### Outfit and worn inventory queries

`seedRlvInventory(avatar, config)` accepts `wearableType` on item entries and
`wornWearables`, an array of those item IDs. Layers are `gloves`, `jacket`,
`pants`, `shirt`, `shoes`, `skirt`, `socks`, `underpants`, `undershirt`, `skin`,
`eyes`, `hair`, `shape`, `alpha`, `tattoo`, `physics` and `universal`.
Use `assetType: 'object'` for unworn object items; items in `wornAttachments`
also count as objects. Set `modifiable: false` for Kokua no-mod folder scoring.
IDs, layer names and wearable identity are validated before replacing a fixture.
Snapshots own their copies, and replacing a fixture immediately changes replies.

```ts
seedRlvInventory(avatar, {
  sharedRootId: 'root',
  entries: [
    { id: 'root', parentId: null, name: '#RLV', kind: 'folder' },
    { id: 'outfit', parentId: 'root', name: 'Outfit', kind: 'folder' },
    { id: 'shirt', parentId: 'outfit', name: 'Shirt', kind: 'item', wearableType: 'shirt' },
    { id: 'jacket', parentId: 'outfit', name: 'Jacket', kind: 'item', wearableType: 'jacket' },
  ],
  wornWearables: ['shirt'],
})
// @getoutfit:shirt=<channel> replies "1".
// @getinvworn:Outfit=<channel> replies "|20".
```

`getoutfit` returns 17 occupancy bits in the layer order above, without a
reserved prefix, or one bit for a named layer. Bodyparts are explicit fixtures;
an empty fixture has no implicit shape, skin, hair or eyes. Multiple worn items
in one layer still occupy one bit. Unshared worn wearables count too. Invalid
selectors return the full bitmap in Kokua RLV 2.09.35.00, or an empty reply with
`failed-option` in Firestorm RLVa 2.4.2. RLVa uses `RlvHideLockedLayers=false`;
lock-filter overrides are unsupported.

Firestorm RLVa 2.4.2 also supports the optionless queries
`@getoutfitnames=<channel>`, `@getaddoutfitnames=<channel>` and
`@getremoutfitnames=<channel>`. Replies are comma-separated lowercase layer
names in this order: shape, skin, hair, eyes, shirt, pants, shoes, socks,
jacket, gloves, undershirt, underpants, skirt, alpha, tattoo, physics, universal.
Each layer appears once. Empty results still deliver a reply; nonempty options
return an empty reply with `failed-option`. Kokua RLV 2.09.35.00 has no handlers
for these queries and leaves them inspectably unsupported.

`getoutfitnames` lists occupied layers, including bodyparts and unshared items.
`getaddoutfitnames` lists layers that allow either replacement or addition.
Global and named `addoutfit` locks exclude their layers. When a `remoutfit` lock
protects a worn layer, replacement is unavailable: bodyparts and physics cannot
add a second item, while other clothing can add only below 60 total worn clothing
items. A layer with no locked worn items remains replaceable, including at capacity.
`getremoutfitnames` lists layers with at least one removable worn clothing item.
Bodyparts never qualify. Every issuer's global and named `remoutfit` locks apply,
including the query issuer's own locks. Item and parent `nostrip` names are
case sensitive, with ancestry followed through folded folders. These queries use
the same explicit inventory and layer locks as the clothing actions; inventory
links and composite outfits remain outside the fixture. Folder removal locks also filter removal names and prevent replacement at clothing capacity.

`getinvworn` returns `|<direct><descendants>` for the selected folder, followed
by comma-separated child names and their codes. Each digit is 0 for no wearable
items, 1 for none worn, 2 for some worn, or 3 for all worn. Clothing, bodyparts
and objects count together. Only current live attachments for that avatar make
mapped object items worn. Ordinary nonwearable inventory does not count.
Kokua preserves fixture child order and ignores items directly under the shared
root. Its single no-mod object folders named with an attachment point use 10/30
codes and contribute to their parent's direct count, including hidden no-mod
folders. Normal hidden subtrees do not contribute.

RLVa orders immediate children by UUID, includes direct root items, and retains
slash names and unescaped commas in child listings. Effective `folded` child
folders with exactly one object contribute their direct items to the containing
folder instead of appearing as children. Folded clothing and bodyparts with
`nostrip` in the item or folded ancestry through the first non-folded parent do
not contribute.
Folded children with any other object
count do not contribute; normal hidden subtrees do not contribute. The fixture
uses `RLVaEnableSharedWear=true`; naming inference and setting overrides are
unsupported. A directly selected folded folder becomes the collection root in RLVa. Its
direct items count normally, including clothing marked `nostrip`, and its visible
children retain their own scores. Kokua retains its no-mod sentinel scoring for
the same fixture. Missing paths and absent shared roots send
empty replies. Both queries participate in RLVa `getcommand` discovery.

These queries do not perform wear/removal, baking or rendering. Item links count
target occupancy; gestures and folder-link occupancy are outside their covered forms.
`getpath` and `getpathnew` also query the folders of worn items on each layer.

### Viewer sessions

Viewer delivery controls are opt-in and shared by all scripts using an avatar.
They leave normal query and force-action handling unchanged until called:

```ts
avatar.viewer.dropNext(command => command.startsWith('@getinv='))
avatar.viewer.answerNext('', command => command.startsWith('@getpath'))
avatar.viewer.hold()
// Drive scripts: query replies and forced inventory actions wait in one queue.
avatar.viewer.release(1) // schedule the oldest delivery; keep holding new work
script.advanceTime(100)
avatar.viewer.release() // schedule everything remaining and resume automatic delivery
script.advanceTime(100)
```

`dropNext(predicate?)` suppresses one matching query reply;
`answerNext(text, predicate?)` replaces one with the supplied text. The predicate
receives the individual RLV command string, including `@`, option and channel.
Omitting it matches any query. Overrides stack in registration order: each query
consumes the first matching override, leaving nonmatching ones for later queries.
They are selected when the query arrives, before holding; forced actions and
restriction notifications do not consume them. Chosen text follows the profile's
reply length and channel rules. An empty `getpath` answer is an empty chat
message on the requested channel, with the avatar as speaker, without separators
or an added folder prefix.

`hold()` queues replies and forced inventory actions, including folder wear and
removal and `detachme`. `release(count)` accepts a nonnegative safe integer and schedules at most
that many deliveries in send order; zero does nothing, and an oversized count
drains the queue while continuing to hold new work. With no count, `release()`
drains it and resumes automatic delivery. New replies stay behind released work
until it dispatches. Released work runs on the scheduler,
never inside the handler that sent it. Advance a linkset in the world to dispatch
it. Query values and accepted force-action plans are captured when sent; the
queued actions apply when dispatched. Released replies use the listeners present
at delivery: reset scripts can hear them through a newly installed listener,
removed scripts cannot, and a removed listener receives nothing. Other listening
scripts can still hear the reply. Viewer session reset cancels held replies.
Accepted forced actions survive removal of their issuing script.

Viewers default to ready. Pass `viewer: { profile: 'rlva', ready: false }` to
`World.addAvatar`, or `viewer: { ready: false }` to `loadRlvPair`, to retain startup
commands. `setRlvViewerReady(avatar)` releases them in wire order. Command logs
record retention with `status: 'queued'` and record execution separately.
After release, advance the script's time by a frame or more to deliver queued LSL listener replies.

Kokua RLV 2.09.35.00 answers version queries during startup unless
`doNotQueueVersionRequests: false` is supplied. Firestorm RLVa 2.4.2 retains
incoming queries. `avatar.viewer.session.setStartupPhase('misc')` enables its
early version flush every 2000 virtual milliseconds, grouped as version,
versionnew, then versionnum. Other commands wait for readiness.

`setRlvObjectAvailable(avatar, primKey, false)` removes an issuer from the viewer
object list while leaving its simulator object intact. Pass `true` when the
viewer resolves it again. Distance and region changes alone preserve object
references. Deletion and taking an object out of the World make it unavailable.
RLVa checks every 30000 ms from the first restriction and stops on an empty
collection pass. Clearing the last rule preserves that deadline until the pass;
known missing issuers
expire on the next check, while never-resolved issuers expire on the twenty-first
miss. Completed detach immediately clears known RLVa attachment rules and notify
registrations. A locked inventory attachment that detaches anyway queues recovery
before those rules are cleared. Seed its item identity through `wornAttachments`;
no shared-folder placement is required. Unmapped and temporary attachments do
not recover. The original point takes precedence over inventory item naming.

Kokua RLV 2.09.35.00 waits 15000 virtual milliseconds after the last newly queued
item, then recovers items in queue order. Only one item per point is queued.
Recovery replaces occupants and bypasses add/remove locks. Pending recovery
pauses collection and retains incoming commands, with the configured version
query bypass. Failed recovery retries once elapsed whole seconds exceed 60;
new commands then pass through, while earlier retained work waits for success.
Successful recovery releases that work and preserves the recovered object's
restrictions and retained prim identities, including after a region change.

Firestorm RLVa 2.4.2 adds recovered items alongside existing occupants, bypassing
wear locks. `avatar.viewer.session.savedAttachment(itemId)` supplies an inventory
save acknowledgement; advance the clock by zero to complete its queued request.
A watchdog ticking every 10000 ms from the first pending detach requests recovery
once more than 15000 ms have elapsed, including after a failed acknowledged
attempt. Later failed watchdog requests retry after more than 30000 ms. Further
save acknowledgements can request recovery until the first watchdog attempt. Missing inventory items cancel
pending recovery. Commands continue during recovery, and cleared self restrictions
are not restored. The registered valid bridge is exempt.

Both profiles deliver `attach(NULL_KEY)` at point zero, followed on recovery by
`on_rez` and `attach(owner)` at the original point. Notify subscriptions receive
`/detached illegally <Point>` and `/reattached legally <Point>`. Viewer session
reset and avatar removal cancel recovery. Kokua reattach-delay setting overrides
are unsupported.

Kokua uses time-based maintenance after readiness. The default first wait and
interval are both 10000 ms. `initialGarbageCollectionAdditionalWait`, default
5000 ms, adds to a 5000 ms minimum. `garbageCollectionAdditionalInterval`, default
8000 ms, adds to a 2000 ms minimum. These additions must be finite and nonnegative.
`useNewGarbageCollectionTiming` defaults true. Set it false for the legacy frame
counter: the first collection runs after 200 eligible frames, then every frame
(the counter never resets). `garbageCollectionFramesPerSecond` maps virtual time
to viewer frames, defaults to 60 and must be finite and positive. Frames count
only while ready and not waiting for attachment recovery, even with no issuers.
Frame mode ignores the time and visibility settings.

Time mode defaults to `garbageCollectionIgnoreFirstFullyVisible=true`. Set it
false to delay scheduling until the avatar first de-clouds plus
`garbageCollectionFirstFullyVisibleDelay` (default 15000 ms), or until
`garbageCollectionFirstFullyVisibleTimeout` (default 45000 ms after readiness),
whichever comes first. `firstFullyVisibleAt` supplies the de-cloud moment in
milliseconds from session binding; absent means still clouded. This represents
the avatar becoming fully loaded, independently of whether it is hidden by a
restriction. The visibility gate and first collection use strict deadlines,
executed on the next virtual viewer frame; the initial 5000 ms plus configured
additional wait starts after the gate opens. Visibility times must be finite
and nonnegative. These settings do not change RLVa's collection schedule. All missing
Kokua issuers, including never-resolved or detached prims, expire on a maintenance
pass. Collection sends `/clear`, with individual removal notices only for Kokua.

`resetRlvViewerSession(avatar)` silently clears restrictions, registrations,
retained work and undelivered viewer replies, and returns to not-ready state.
Scripts and inventory retain simulator state. Script reset alone preserves viewer
rules. Commands sent again by scripts after a new session begins can reapply them.
The session binds its virtual clock on the first command; fixtures that need an
earlier origin can call `avatar.viewer.session.bind(linkset, avatar)` explicitly.
`loadRlvPair` binds each session when its fixture is created.

`tpto:<x>/<y>/<z>[;<angle>]=force` and
`tpto:<region>/<x>/<y>/<z>[;<angle>]=force` move the owner through explicit
`world.addRegion` fixtures. Region names resolve case-insensitively; global
coordinates use half-open 256 m region bounds. Unknown destinations refuse
without changing the avatar. An accepted move lands 220 ms after the command:
`fixture.teleportActions` logs it `pending`, then `applied` or `refused` with the
resulting state, and a later `tpto` replaces one still on its way, logging the
first `refused`. Entries carry requested global coordinates, resolved destinations
and refusal reasons. Successful moves stand the avatar with normal link events and
grant no script permissions. Worn objects move with the avatar: they report its
region, keep hearing its viewer replies and get `changed(CHANGED_TELEPORT)` on
arrival. When the region changes they get `CHANGED_TELEPORT | CHANGED_REGION` 640 ms
after the avatar leaves, as they do after viewer and script teleports. Simulator teleport builtins retain their permission and experience checks.

Kokua truncates coordinate prefixes to integers, discards empty slash fields and
pads missing global fields with zero. Supplied angles do not set facing. Global
moves temporarily exempt the issuer's bare `tploc`, `tplocal`, `unsit` and `sittp`
locks; named-region callbacks run with those locks restored. Remaining `tploc`
locks block every move. Same-region `tplocal` limits are inclusive. Named moves
with an angle preserve orientation and respect all `sittp` limits.

RLVa preserves fractional coordinates and uses an optional radian angle as the
horizontal facing direction. It accepts numeric angle prefixes and final-coordinate
suffixes, rejects malformed or empty angles, and ignores extra semicolon fields.
Moves below 256 m in XY obey strict XYZ `sittp` and `tplocal` limits; longer moves
obey `tploc`. The bare `tplocal` limit is 1.5 m and its maximum is 256 m. Only the
force issuer is exempt from lock-presence checks; competing distance modifiers
still use the global minimum. Foreign seated `unsit` blocks travel. `tplm` and UUID
`tploc` options do not grant exceptions for location teleports.

User landmark and map travel use `fixture.userTeleportLandmark(globalPosition)`
and `fixture.userTeleportMap(globalPosition)`; inspect immutable outcomes through
`fixture.userTeleportActions`. The World equivalents are
`world.userTeleportAvatarViaLandmark(avatar, globalPosition)` and
`world.userTeleportAvatarViaMap(avatar, globalPosition)`. Landmarks supply resolved
global coordinates and obey `tplm`, independently of `tploc` and local distance
limits. Map travel follows each profile's location policy described above, with
no issuer exemption. Both actions enforce seated `unsit`, record the deciding
restrictions, and reuse normal stand and worn-object events. The exported
`userTeleportRestrictions(world, avatar, kind, globalPosition)` returns the
applicable locks without moving the avatar. Unknown destinations and foreign
avatars refuse without changing state. Home travel and startup scheduling are
outside these actions.

Kokua coordinate fields use decimal integer prefixes, so hexadecimal and
non-finite fields become zero. Overflowing integer coordinates remain inspectably
unsupported. Its angles accept `atof` prefixes without changing facing. RLVa scans
global coordinates as doubles and named-region coordinates as floats, accepting
hexadecimal and non-finite values as well as overflow and underflow. Its angles
accept `stof` prefixes, including hexadecimal and explicit infinity or NaN, but
reject numeric overflow and underflow. Non-finite angles normalize to a zero
facing request and preserve orientation. World fixtures refuse non-finite
positions without changing avatar state. The `tplocal` cap maps NaN to 256 m.
Collision geometry and camera pose are outside the fixture.

### Force-wearing shared attachments

`attach`, `attachover` and `attachoverorreplace` accept a shared folder path
and `=force`. Give each object item an `object` definition from `loadLinkset`:

```ts
const cuff = await loadLinkset({ prims: [{ name: 'Cuff' }] })
seedRlvInventory(avatar, {
  sharedRootId: 'root',
  entries: [
    { id: 'root', parentId: null, name: '#RLV', kind: 'folder' },
    { id: 'cuffs', parentId: 'root', name: 'Cuffs', kind: 'folder' },
    { id: 'cuff', parentId: 'cuffs', name: 'Cuff (left hand)', kind: 'item',
      assetType: 'object', object: cuff.linkset },
  ],
})
// @attach:Cuffs=force copies the definition into the avatar's World at Left Hand.
```

Actions run when the issuing script yields, even if the issuing object is gone
by then. Kokua ignores a leading `#RLV/` in force folder paths; RLVa treats it
as a folder name. They preserve item IDs, copy
script state without granting permissions, and use the existing attachment
clock and events. Repeated wear keeps an already-worn object. Detaching and
wearing again reuses its saved state. Source definitions stay in inventory.
`getpath`, `getattach` and `getinvworn` read the resulting attachments.
Existing `wornAttachments` mappings can identify live fixtures without a definition.

Both profiles add for `attachover`. `attach` and `attachoverorreplace` replace
named points, except that a folder beginning with `+` makes them add.
Kokua RLV 2.09.35.00 always adds unnamed items at their saved point.
Firestorm RLVa 2.4.2 replaces at the saved point for unnamed items. Set
`sharedWear: false` in the inventory config to skip unnamed RLVa items.
New definitions default to Right Hand. RLVa keeps the last named replacement
per point and processes its pending requests in item UUID order; Kokua processes
items in fixture order.

Kokua uses the rightmost recognized parenthesised point in an item name.
RLVa trims the last parenthesised item text, then falls back to the legacy
folder point. A no-mod RLVa item prefers the folder point. For folded children,
set `folded: true` and provide exactly one object in RLVa. Kokua collects a
single no-mod object in a point-named child folder. Ordinary subfolders are
not traversed.

A named replacement cannot displace a no-option `detach=n` locked occupant.
Add still works. Unnamed RLVa replacement keeps locked occupants and removes
unlocked ones. Point and folder locks also constrain these actions.
Each command record exposes `wearResults` with item IDs, resolved points and
attached, already-worn, blocked, skipped or unsupported outcomes. Unsupported
contents or missing definitions do not prevent supported items from wearing.
Item links use `linkTargetId` as described below. Asset fetching remains unsupported.

### Blacklist fixtures

Pass `viewer: { blacklist: ['sit', 'unsit%f'] }` to `loadRlvPair`, or include
`blacklist` in the viewer configuration for `World.addAvatar`. Kokua ignores
blacklisted adds after notifying subscribers, and ignores force commands listed
with `%f`. Removes remain available and `notify` registrations are exempt.
`versionnumbl` appends the entries to the numeric version; `getblacklist` returns
them in order, optionally filtered by substring.

RLVa ignores that list and supports neither query. Its separate
`viewer: { rlvaNoSetEnv: true }` fixture returns `failed-disabled` for `setenv`
add/remove before callbacks. Ignored
commands have `status: 'ignored'` and `outcome: 'ignored-blacklist'` or
`'failed-disabled'`; commands without implemented effects retain diagnostics.

### Environment settings

Pass `viewer: { environment: { sky, sharedSky, fixed, presets, daytimeSkies } }`
to `loadRlvPair` or `World.addAvatar`. The avatar's `viewer.environment.sky`
returns a frozen snapshot. Each avatar starts with default sky settings and a
shared environment unless `fixed: true` is supplied. `setenv=n` locks environment
changes from other issuers; its own issuer can still use force commands.
Remove the lock with `setenv=y` or `clear`. `rlvaNoSetEnv` disables the RLVa lock
add/remove forms independently of environment force/query support. Kokua's
`debugSettings: { noSetEnv: true }` ignores environment lock adds and all
force changes, while queries remain available. With that setting off, Kokua
lock adds enable atmosphere shaders and temporarily remove/reapply the issuer's
own lock around a force command, including its restriction notifications.

`setenv_<setting>:<value>=force` changes sky settings and
`getenv_<setting>=<channel>` replies after the script yields. Supported settings
include atmosphere, clouds, lighting, sun/moon angles and texture UUIDs.
The [coverage matrix](../../docs/rlv-coverage.md) lists every supported alias.
Kokua accepts slash or semicolon vectors and replies with semicolons and six
significant digits. RLVa requires slash vectors and replies with slashes and
six decimals. Both parse scalar numeric prefixes; Kokua converts nonnumeric
input to zero. RLVa rejects it. Non-finite numeric values and float32 overflow are unsupported and leave sky
values unchanged. Scalar settings retain values outside UI slider
ranges except for clamped sun/moon elevation and Kokua's gamma mapping.

`sky` and `sharedSky` use setting names without the command prefix. Their values
are native sky values: ambient and sunlight colors scale by three, blue colors
by two, density multiplier by 0.001. Kokua haze density scales by four and cloud
scrolling adds ten. Glow size/focus use their command units; sun/moon angles use
radians. For example `sky: { starbrightness: 0.5, ambient: [0.3, 0.6, 0.9] }`
starts with ambient command values of `0.1/0.2/0.3`. Snapshots expose these same
fixture units. Sky defaults come from the default sky, independent of region
weather or elapsed simulator time.

`presets` entries contain `name`, `asset`, `type: 'sky' | 'daycycle'`,
`location: 'inventory' | 'library'` and `sky`. Kokua resolves names in the
inventory environment folder; RLVa resolves sky and daycycle names in the
library. Asset UUIDs select matching fixtures directly. An asset without a
matching fixture records `selectedAsset` and leaves sky values unchanged.
Asset fetching and sky rendering are external. Kokua `getenv_preset` and
`getenv_asset` return the last named preset; individual edits clear it.
Those queries are unsupported in RLVa.

RLVa `setenv_daytime` accepts zero through one. Supply `daytimeSkies` keyed by
fractional time to select a fixed sky sample; without a matching sample it leaves
the sky unchanged. Kokua's daytime form freezes the current sky without changing
the sun position. `setenv_daytime:-1=force` restores `sharedSky` in both profiles;
Kokua also accepts any negative time and `setenv_reset=force`.
RLVa daytime replies are `2.000000` for a fixed sky or `-1.000000` otherwise.
Kokua replies `-1` after individual edits, or `0`/`1` for a named preset according
to whether the sun is below/above the horizon. Kokua legacy east-angle and
sun-position queries return both values separated by a semicolon; RLVa returns
only the requested angle. These fixtures do not advance a daycycle clock.

### Force removal and clothing actions

`@detach:<shared-path>=force` removes mapped direct attachments and effective
folded attachment children. Ordinary nested folders and siblings survive.
`@remoutfit:<layer>=force` removes the selected clothing layer;
`@remoutfit=force` removes clothing across shared and unshared inventory.
Skin, eyes, hair and shape remain worn. Every issuer's detach and layer removal
locks apply, including locks issued by the force-command emitter.

Each command records frozen `removeResults` with inventory `itemId`, `outcome`
(`removed`, `not-worn`, `blocked`, `skipped` or `unsupported`) and an optional
reason. The aggregate outcome distinguishes allowed, blocked, no-op, partial,
failed-option and unsupported-form. These are fixture observations; no wire
acknowledgement is emitted. Query replies reflect completed removals after the
script yields. Attachment events follow the existing simulator lifecycle.

`fixture.attemptWearable(itemId, wear)` explicitly adds or removes a clothing
item and returns `allowed`, `blocked` or `no-op`. Global and named
`addoutfit`/`remoutfit` locks constrain those actions. Seeding inventory stays
unrestricted. Bodypart changes and replacement layering are outside this helper.

Kokua layer removal honors ancestor folder names containing `nostrip`, case
insensitively; item-name protection applies only to folder removal.
RLVa checks item and parent names case sensitively, walking through folded
parents. A registered valid RLVa bridge is protected. Folder removal results
follow seed order for Kokua and inventory ID order for RLVa.

Multiple-folder delimiters remain unsupported. Point-group removal is described below.
Mixed folder contents retain unsupported items and report each result.
Invalid layer/path force options are inert in Kokua and fail in RLVa.


### Attachment point locks and removal

`@detach:<point>=n|y` locks removal at that point in both profiles; Firestorm
RLVa 2.4.2 also locks adding there. Kokua RLV 2.09.35.00 allows adding at a
named detach-locked point. `@addattach[:<point>]=n|y` and
`@remattach[:<point>]=n|y` lock adding and removal respectively, with an empty
option applying globally. Canonical point names are case insensitive, and
`root` aliases Avatar Center. Locks remain independent for each issuer.

`attemptViewerAttach(avatar, object, point, replace = false)` attempts explicit
user wear at a canonical point from 1 through 55, returning `allowed`, `blocked`
or `no-op`. Replacement honors every occupant removal lock. The object must be
unworn, live, owned by that avatar and in the avatar's World and region.
`attemptViewerDetach` and `fixture.attemptDetach` enforce removal locks.
Seeding attachment state through `attachToAvatar` stays unrestricted.

`@detach[:<point|uuid|group>]=force` removes all removable attachments, attachments at
a named point, or one root UUID. `remattach` is a force synonym, including the
existing direct folder form. UUIDs identify world objects, rather than inventory
items. Kokua resolves a child UUID to its root; RLVa accepts a child UUID as a
no-op, leaving the attachment worn. Point and UUID options take precedence over folder paths. Force
removal checks every lock, nostrip protection and the registered RLVa bridge.
Unmapped attachment results use the root UUID as `itemId`. Removals finish after
the script yields, with normal attachment events. Point and all-point commands
select currently attached targets when received; pending wear requests in the
same command batch are not included.

RLVa recognizes `head`, `torso`, `arms`, `legs` and `hud` groups when no shared
folder matches the option. Each current occupant is checked independently for
removal protection. The `hud` selector uses viewer group 8, including Jaw and
newer skeleton points; it excludes screen HUD points in group 9. Empty groups
are successful no-ops. Kokua treats group names as shared-folder paths and does
nothing when the path is missing. Recursive `detachall` has no group selector.

RLVa `@getaddattachnames[:<group>]=<channel>` returns points that allow adding,
even when replacement is locked. `@getremattachnames[:<group>]=<channel>` returns
points with at least one force-removable occupant. Both use canonical capitalized
names, comma separators, attachment-ID order, and the group filters documented
for `getattachnames`. Empty results produce an empty reply. Kokua leaves these
queries inspectably unsupported. Both queries participate in RLVa `getcommand`.

### Inventory offer decisions

`respondRlvInventoryOffer(avatar, script.inventoryOffers[index], decision)` resolves
one captured `llGiveInventoryList` avatar offer. Giving leaves the offer pending.
The helper refuses a different recipient, a fabricated offer, or a second decision.
Single-item and `llGiveAgentInventory` offers return an inspectable `unsupported`
result; disabled viewer profiles remain inert.

```ts
import { respondRlvInventoryOffer } from '@rezless/vitest'

const result = respondRlvInventoryOffer(avatar, script.inventoryOffers[0]!, {
  accept: true,
  allowSharedRouting: true,
})
script.advanceTime(100) // Deliver queued notify messages to LSL listeners.
```

`accept: false` declines without adding inventory. Shared routing requires the
explicit `allowSharedRouting: true` opt-in. Omitted or false routes accepted content
to ordinary inventory. The inventory fixture setting `forbidGiveToRlv: true` also
prevents shared routing. These controls authorize inventory insertion under #RLV.
Acceptance never wears or attaches items.

Successful results include `folderId`, a destination `status` of
`accepted-in-shared` or `accepted-in-inventory`, and `routed` indicating whether
the shared path move and rename completed. Accepted item entries expose frozen
`content` containing delivery-time item metadata and transferred permissions.
Existing snapshots and worn state survive acceptance.

Kokua RLV 2.09.35.00 requires an existing shared root and reports the original
folder name for accepted or declined offers. Firestorm RLVa 2.4.2 creates a missing
root and reports the final shared path on acceptance. It reports ordinary acceptance
or decline only for case-sensitive `#RLV/~` offers. RLVa paths deeper than four
segments including #RLV stay at the initial destination without rename or acceptance
notice; `routed` is false. Kokua permits deeper paths. Both reuse exact
case-insensitive parents and create distinct leaf folders for duplicate offers.

### RLV/RLVa camera lens

`setcam_fov:<radians>=force` changes the enabled avatar viewer's lens.
`setcam_fovmin:<radians>=n|y` and `setcam_fovmax:<radians>=n|y` aggregate
the strongest bounds across prims. `getcam_fov`, `getcam_fovmin` and
`getcam_fovmax` use the normal profile reply-channel policy.

```ts
changeRlvFov(fixture.avatar, 0.8) // user attempt, clamped to active bounds
expect(getRlvFov(fixture.avatar)).toBeCloseTo(0.8)
```

The lens is per avatar, defaults to pi/3 and uses viewport aspect 1.4242.
For an enabled viewer, a FOV passed to `script.setCamera` is a user lens change
and stays within active limits. Position reads also obey active distance limits.
`llGetCameraFOV` reads the permission agent's lens only with
`PERMISSION_TRACK_CAMERA`; viewer commands never grant that permission.

| Case | Kokua RLV 2.09.35.00 | Firestorm RLVa 2.4.2 |
| --- | --- | --- |
| Query precision | Six decimals, exact halves to even | Three decimals, exact halves to even |
| Unset limits | `0.000001` / `-0.000001` | Empty strings |
| Empty force angle | Zero, clamped to physical minimum | Reset to pi/3 |
| Empty limit angle | 1.5 radians | Rejected |
| Invalid numeric text | Zero prefix conversion | Rejected; valid numeric prefixes accepted |
| Contradictory bounds | Collapse to minimum FOV | Below minimum selects minimum; otherwise above maximum selects maximum |
| Last limit removed | Keep current angle | Restore saved angle, or pi/3 if persistence was disabled before the first limit |
| Query option | Ignored | Empty reply with failed-option outcome |

Explicit `nan`/`inf` values follow each profile's float behavior. RLVa retains
a NaN limit modifier after its wire restriction is removed; limit queries can
therefore return `nan` with an empty restriction snapshot. Finite values added
later can mask it. Query-visible modifiers and active restrictions are distinct.
User lens changes update the angle without changing its persistence mode.
Keyboard and preference UI event delivery are outside scripted in-world probes;
user lens attempts use the same lens setter as forces. Rendering and window resizing are outside this fixture.

### RLV/RLVa camera distance

`setcam_avdistmin:<metres>=n|y` and `setcam_avdistmax:<metres>=n|y`, including
the older `camdistmin` and `camdistmax` names, constrain the camera position
around a joint reference. Bounds aggregate across issuers and release through
remove, clear and viewer collection. Mouselook bypasses position clamping.
`llGetCameraPos` still requires `PERMISSION_TRACK_CAMERA`. Viewer queries work
independently of simulator permissions.

```ts
setRlvCameraOrigins(fixture.avatar, {
  avatar: { x: 128, y: 128, z: 22 }, // viewer joint reference
  camera: { x: 124, y: 128, z: 24 }, // default camera origin
})
fixture.script.setCamera({ pos: { x: 118, y: 128, z: 24 } })
const limits = getRlvCameraLimits(fixture.avatar)
const position = getRlvCameraPosition(fixture.avatar)
```

References use region coordinates. The default joint reference is the avatar's
position. The default camera origin is the fixture position supplied through
`script.setCamera`. Skeleton transforms, collision and smoothing are outside
the fixture. `setRlvCameraOrigins(avatar, {})` clears both explicit references.
A camera exactly at its clamp reference has no direction to scale. A positive
minimum then produces non-finite coordinates through the profile clamp arithmetic;
supply a nonzero camera offset when asserting finite distance-limited poses.
Pose reads also apply the limits to seated camera offsets and HUD projection.

| Case | Kokua RLV 2.09.35.00 | Firestorm RLVa 2.4.2 |
| --- | --- | --- |
| Unset avatar distance queries | `-1000000.000000` / `750000.000000` | Empty strings |
| Bound reply precision | Six decimals | Three decimals |
| Contradictory distance bounds | Minimum collapses to maximum | Both modifiers retained, clamp maximum before minimum |
| Empty distance bound | 1.5 metres | Rejected |
| Current-distance query | Unsupported | `getcam_avdist`, measured from avatar position |
| Origin bounds | Unsupported | `setcam_origindistmin` / `setcam_origindistmax` |
| Origin bound queries | Unsupported | Unsupported |
| `camzoommin` / `camzoommax` | Minimum / maximum magnification | Minimum / maximum FOV using pi/3 divided by multiplier |
| Empty zoom multiplier | 1.5 | 1 |
| Zoom queries | `getcam_zoom`, `getcam_zoommin`, `getcam_zoommax` | Unsupported |

Removing a final RLVa zoom alias keeps the current lens. Unlike native FOV limits,
zoom aliases do not save or restore the user lens. They still count as active FOV
restrictions, so a native limit added while an alias is active retains the previous
saved baseline.

In RLVa, equal avatar distance bounds override origin bounds. Otherwise active
origin bounds take precedence over avatar bounds. Numeric prefixes, explicit
non-finite values and query options follow each profile's camera parsing policy.
Kokua caps the default maximum avatar distance at 750000 metres because of its
default drawing limits.

RLVa `setcam_avdist:<metres>=n|y` selects a silhouette threshold rather than
moving the camera. `getRlvCameraLimits(avatar).silhouetteDistance` exposes the
strongest threshold as viewer state. Kokua leaves this command inspectably
unsupported. Rendering silhouettes is outside the fixture.


### RLV/RLVa camera control

Camera unlocking locks (`setcam_unlock` and `camunlock`) reset the camera to
an avatar-following rear view in both profiles. Firestorm RLVa 2.4.2 also
supports `setcam`, `setcam_mouselook`, `setcam_eyeoffset`,
`setcam_eyeoffsetscale` and `setcam_focusoffset`. Exclusive `setcam` control
selects one issuer for distance and FOV limits and rejects competing force
changes. Offset restrictions use first-added precedence; force offsets require
all offset restrictions to be released. Empty offset restrictions and all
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

### Viewer UI restrictions

Use `getRlvViewerState(avatar, context?)` to assert on show/view restrictions.
It returns frozen effects with support depth, resolved `restricted` state and
issuer rules including options and exceptions. `restricted: null` identifies an
unsupported effect. See the [viewer-state query contract](../../docs/rlv.md)
for target UUID, distance and HUD/world context and profile differences.

```ts
const inventory = getRlvViewerState(fixture.avatar).find(effect => effect.behaviour === 'showinv')!
expect(inventory.restricted).toBe(true)
expect(inventory.rules[0]).toMatchObject({ sourcePrim: fixture.script.host.key, option: '' })
```

### Camera render effects

The same `getRlvViewerState` query includes `setcam_textures`, `setoverlay`,
`setoverlay_touch` and `setsphere`. Their `parameters` contain the replacement
`texture` UUID, `overlays`, or `spheres`. Each overlay includes its issuer,
`enabled` hierarchy selection, `alpha`, `texture`, `tint` and `blockTouch`.
Each sphere includes `mode`, `origin`, `param` (four components), `distmin`,
`distmax`, `distextend`, `valuemin`, `valuemax` and `tween`. Firestorm spheres
also identify `sourcePrim`; Kokua combines them by mode. All snapshots are frozen.

```ts
const sphere = getRlvViewerState(fixture.avatar).find(e => e.behaviour === 'setsphere')!
expect(sphere.parameters?.spheres?.[0]).toMatchObject({ mode: 0, distmax: 8 })
```

Both profiles support `setcam_textures` and `camtextures`. Firestorm selects the
first retained texture modifier and canonicalizes the alias. An unoptioned
Firestorm rule inserts the default texture as a modifier with the same insertion
priority as an explicit UUID, so a later UUID does not override it. Kokua selects the
last changed texture, including removals. An unoptioned rule uses the viewer's
default texture. Firestorm supports overlay alpha/texture/tint force modifiers
and touch blocking; these effects remain inspectably unsupported in Kokua.

Firestorm accepts up to six independent sphere issuers. Its local force
modifiers require an active base restriction from the same issuer; an empty
modifier restores its default. Kokua accepts sphere parameters as add/remove
restrictions and force aliases, including before activation, and clears those
parameters when that issuer removes `setsphere`. Kokua combines minimum distances,
origin, extension and tween, maximum values, multiplied blend RGB, maximum blur
kernel size or component-wise maxima according to mode. Negative numeric
parameters clamp to zero. `setsphere_color` remains unsupported in Kokua.
Tween values expose configured targets and duration; this query does not render
pixels or interpolate animations. `setoverlay_tween` remains unsupported.

### Implemented `ll*` functions

The real-impl set covers the most common use cases. Anything outside it
falls through to a typed stub that returns the documented default
and records the call. Use `s.mock(name, fn)` to provide your own
behaviour for any function the script under test calls. Builtin
function delays (e.g. the 0.2s delay on `llSetLinkPrimitiveParams`) are
honored centrally in the dispatcher. The sound calls, `llSetTexture`, `llSetLinkTexture`,
the rez calls and `llSetScriptState`, `llResetOtherScript` and
`llGetScriptState` take 1 s more when they can't find the item they name. Pass `stubs: 'warn'` or
`stubs: 'throw'` to `loadScript` to see when a test leans on a stub.

* **chat**: `llSay`, `llShout`, `llWhisper`, `llOwnerSay`
* **listen**: `llListen`, `llListenRemove`, `llListenControl`
* **dialogs**: `llDialog`, `llTextBox` — answer them with `s.answerDialog`; the answer reaches listens within 20 m of the prim that showed it, and a text box answer is cut to 254 bytes
* **time**: `llSetTimerEvent`, `llSleep` (other scripts keep running while one sleeps; timer ticks that fall due during a sleep give one tick at the wake, and the next keeps the schedule if that is still ahead and otherwise comes an interval after the wake), `llGetTime`, `llGetAndResetTime`, `llResetTime`, `llGetUnixTime`, `llGetTimestamp`, `llGetDate`, `llGetGMTclock`, `llGetWallclock` (US Pacific time), `llGetTimeOfDay` (seconds into the region's day) (start at `startUnixTime` and move with the virtual clock), `llGetRegionTimeDilation` (the region's `timeDilation`, or the value from `world.setRegionTimeDilation`; timers, sleeps and `llGetTime` keep full speed), `llMinEventDelay` (spaces out timer, touch and sensor events in whole simulator frames, counted from the frame it last let one through; every one that came up before then runs too, the timer tick first, a frame apart; a sensor result that waits is replaced by the sensor's next scan, and a timer that waits with it runs first; a held click's first `touch` is not delayed, and the next ones come a delay, rounded up to whole frames, after `touch_start` and after each other; touch events behind a delayed one wait for it, and other events don't; touch events that wait merge as clicks held back in a sleep do: one `touch_start`, `touch` and `touch_end` each, listing every avatar once, with each avatar's first click in `touch_start` and last click in `touch` and `touch_end`)
* **region**: `llGetRegionName`, `llGetRegionCorner`, `llGetRegionFlags`, `llGetRegionFPS` (the region's `fps`, or the value from `world.setRegionFps`), `llGetRegionAgentCount`, `llGetSimStats`, `llGetEnv`, `llGetSimulatorHostname`, `llEdgeOfWorld`, `llScriptDanger`
* **parcel effects and payments**: `llSetParcelMusicURL`, the six land ban/pass list functions, `llEjectFromLand`, `llReturnObjectsByID`, `llReturnObjectsByOwner`, `llSetParcelForSale`, `llManageEstateAccess`, `llParcelMediaCommandList`, `llParcelMediaQuery`, `llGiveMoney`, `llTransferLindenDollars`, `llTransferOwnership`. See the fixture and record-only limits above.
* **parcels**: `llGetParcelDetails`, `llGetParcelFlags`, `llGetParcelMaxPrims`, `llGetParcelPrimCount`, `llGetParcelPrimOwners`, `llGetParcelMusicURL`, `llGetLandOwnerAt`, `llOverMyLand`
* **object reads**: `llKey2Name`, `llGetObjectDetails`, `llGetObjectLinkKey`, `llGetObjectPrimCount`, `llGetObjectMass`, `llGetBoundingBox`, `llGetGeometricCenter` (any prim in the caller's region; `llKey2Name` returns local avatar legacy names; `llGetObjectDetails` also reads local avatars, including seated roots and avatar resource totals), `llGetObjectPermMask` (the base and owner masks ANDed over every prim's `permMask`, and the root prim's group, everyone and next-owner masks; a test can set `permMask` to make an object no-modify or restrict its next owner; linking, unlinking, gifts and remote script loads treat a linkset as no-modify when any of its prims is)
* **environment**: `llGetEnvironment` (region values configured by parameter number), `llSetEnvironment`, `llReplaceEnvironment`, `llSetAgentEnvironment`, `llReplaceAgentEnvironment`, `llGetDayLength`, `llGetDayOffset`, `llGetRegionDayLength`, `llGetRegionDayOffset`, `llGetRegionTimeOfDay` (seconds into the region's day, moving with the virtual clock), `llGetSunRotation`, `llGetSunDirection`, `llGetMoonRotation`, `llGetMoonDirection` and their `llGetRegion*` forms
* **ground, water and wind**: `llModifyLand` (levelling and reverting only) and `llSetGroundTexture`, `llGround` (interpolated between whole-metre heights), `llGroundNormal`, `llGroundSlope`, `llGroundContour`, `llWater` and `llWind`, read from the region's `ground`, `water` and `wind` settings
* **HTTP**: `llHTTPRequest`, `llHTTPResponse`, `llRequestURL`, `llRequestSecureURL`, `llReleaseURL`, `llGetFreeURLs` (20000 per region for rezzed objects; 38 per avatar, shared by everything it wears), `llGetHTTPHeader`, `llSetContentType` — send requests to a script's URL with `s.sendHttpRequest`; one it doesn't answer gets a 504 after 25 seconds. A script loses its URLs, with no event, when its object is rezzed, detached, worn into another region by a teleport or by an avatar seated on a crossing object, or moved into another region (`linkset.moveToRegion`, or a position past the region's edge), and when `world.restartRegion(name)` restarts its region; the restart also fires `changed(CHANGED_REGION_START)` at every script in the region. Requests to a lost URL get a 404. An object whose URLs don't fit in its wearer's free URLs can't be worn from the ground: it stays rezzed and keeps them. An object, rezzed or worn, that has made 4 URL requests in the last 3 seconds gets `URL_REQUEST_DENIED` for the next one, which takes no URL. Every request counts, granted or denied, from `llRequestURL` and `llRequestSecureURL` in any of the object's scripts. Linking keeps the root prim's count; prims unlinked from the root start with none
* **email**: `llEmail`, `llGetNextEmail`, `llTargetedEmail` (each send sleeps 20 seconds) — mail to `<key>@lsl.secondlife.com` reaches that prim's queue, which holds 101 mails; queue a test's mail with `s.deliverEmail`
* **pathfinding**: `llCreateCharacter`, `llUpdateCharacter`, `llDeleteCharacter`, `llEvade`, `llExecCharacterCmd`, `llFleeFrom`, `llNavigateTo`, `llPatrolPoints`, `llPursue`, `llWanderWithin`, `llGetClosestNavPoint`, `llGetStaticPath`. Inspect `s.character.options` for explicit requested configuration and `s.character.commands` for command history. The character belongs to the object and survives script resets. `s.pathUpdate(type)` sends an event with an empty reserved list to the root prim's scripts. Movement, capsule fitting, option clamping and navmesh baking are not simulated. Set fixed query answers with `s.setNavigationResults({ closestNavPoint: [point], staticPath: [start, end, 0] })`, or use `s.mock` for answers that depend on query arguments. Without fixtures, closest-point queries return `[]` and static-path queries return `[PU_FAILURE_INVALID_GOAL]`; an out-of-range static-path radius returns `[]`.
* **sound**: `llPlaySound`, `llLoopSound`, `llLoopSoundMaster`, `llLoopSoundSlave`, `llPlaySoundSlave`, `llTriggerSound`, `llTriggerSoundLimited`, `llStopSound`, `llPreloadSound`, `llAdjustSoundVolume`, `llSetSoundQueueing`, `llSetSoundRadius`, and the `llLinkPlaySound`, `llLinkStopSound`, `llLinkAdjustSoundVolume`, `llLinkSetSoundQueueing`, `llLinkSetSoundRadius` variants. Inspect `prims[i].sound` from `loadLinkset`, or `world.avatars[i].sound` for an avatar a link variant reached: `current` holds the last attached request or `null` after stop, `queueing` and `radius` hold settings, and `triggers` and `preloads` record one-shot requests. A name is looked up in the calling prim's inventory before it is taken as a UUID, and UUIDs work without inventory. An item of another type with that name makes the call fail. Volume records the documented 0–1 range, while radius records the requested value. Audio playback, duration, queue progression, synchronization and effective audibility limits are not simulated.
* **prim media**: `llSetPrimMediaParams`, `llGetPrimMediaParams`, `llClearPrimMedia`, `llSetLinkMedia`, `llGetLinkMedia`, and `llClearLinkMedia`. Inspect `prims[i].media`, a map from face number to values indexed by `PRIM_MEDIA_*` constants. Setters validate atomically and return simulator status codes. Getters return values in requested order; clearing removes the face entry. Permission masks and URL whitelists are stored and validated, but browser rendering and avatar interaction are not simulated. Media link calls select one prim, including the measured first-other-prim behavior of negative selectors other than `LINK_THIS`.
* **particles**: `llParticleSystem` and `llLinkParticleSystem`. Inspect `prims[i].particles` for the last accepted request, with its raw `rules` and resolved `texture` UUID. Empty lists and wrong value types clear it. Unknown rule ids, noninteger ids and trailing unpaired rules are silent. Texture names resolve in each target prim's inventory before they are taken as a UUID; missing names, and names of items of another type, use the default particle texture. Numeric values retain their requested magnitude. Viewer clamping, quantization, particle motion and rendering are not simulated.
* **linked**: `llMessageLinked` (full `LINK_THIS` / `LINK_SET` / `LINK_ALL_OTHERS` / `LINK_ALL_CHILDREN` / `LINK_ROOT` / specific-link routing across the linkset, with correct `sender_num`; a script with no `link_message` handler when the message is sent never gets it)
* **link info**: `llGetLinkNumber`, `llGetNumberOfPrims`, `llGetLinkKey`, `llGetLinkName`
* **link changes**: `llCreateLink`, `llBreakLink`, `llBreakAllLinks` (need `PERMISSION_CHANGE_LINKS` and an object its owner can modify, and `llCreateLink` a target with the same owner that the owner can modify too, or nothing happens; without the permission `llBreakLink` and `llBreakAllLinks` tell the owner so, and with it in an object its owner cannot modify they tell the owner "Unlink failed: no edit permissions."; in a worn object nothing breaks, and `llCreateLink` tells the owner "Attachments cannot link objects"; each raises `changed(CHANGED_LINK)` in the prims it touches; linked prims stay where they were, and the root keeps the linkset data; each joining prim takes the root's next-owner mask and keeps it after unlinking)
* **object animations**: `llStartObjectAnimation`, `llStopObjectAnimation`, `llGetObjectAnimationNames` (each prim keeps its own list; animations play only when the linkset is loaded with `animesh: true`)
* **avatar names and info**: `llGetDisplayName`, `llGetUsername`, `llName2Key`, `llRequestUserKey`, `llGetAgentInfo`, `llGetAgentLanguage`, `llGetAgentList`, `llGetAgentSize`, `llGetVisualParams`, `llIsFriend`, `llSameGroup`. Configure avatars with `world.addAvatar` as described above.
* **dataserver**: `llRequestAgentData`, `llRequestInventoryData` (`NULL_KEY` unless a landmark in the prim has the name), `llRequestSimulatorData`, `llRequestUsername`, `llRequestDisplayName`
* **combat**: `llDamage`, `llAdjustDamage`, `llSetDamage`, `llGetHealth`. Set `linkset.damageEnabled` for the object's parcel; it defaults to the region's damage flag. Damage reaches the root of an object, a world avatar in a region with the damage flag, or an avatar supplied with `s.setCombatAvatar(id, { health, damageEnabled, scripts })`. A world avatar's health is `objectDetails.health`, and the objects it wears receive its damage events. Hits on one target in the same moment arrive as one event with every hit in `num_detected`. Damage waits for every `on_damage` handler, including sleepers: a seated avatar's seat first, then what the avatar wears, before health changes and `final_damage` is queued. `llAdjustDamage` outside `on_damage` says an error on `DEBUG_CHANNEL`, as the main grid does. A lethal hit sends `on_death` to what the avatar wears and sets its health back to 100, and a damaged avatar regains one point every 6 seconds. Object health stays under script control through `PRIM_HEALTH`. Hits are never throttled, as measured on the main grid. Physics contacts and death teleports are not simulated.
* **rezzing**: `llRezObject`, `llRezAtRoot`, `llRezObjectWithParams`, `llDerezObject`, `llGetVel`, `llGetForce`. Supply inventory objects through a prim fixture's `objects` definitions and inspect rezzed linksets in `world.linksets`, as described above. In an attachment, a relative `REZ_POS` counts from the rezzing prim's place one level up: a child's offset in the attachment, or for the root the wearer's position plus the root's offset on its point turned by the wearer. A seated wearer's root counts from the avatar's place on its seat, so the object usually lands out of reach and nothing rezzes. A relative `REZ_ROT` turns by the prim's `llGetRot`.
* **sensors**: `llSensor`, `llSensorRepeat`, `llSensorRemove` fire `sensor` / `no_sensor` with detected data. Sensors find other loaded linksets and targets placed with `world.addObject({ region, name, position, scripted, active, physical })` or `world.addAvatar({ region, key, name, username, position })`. Targets also accept `owner`, `group`, `rotation` and `velocity`; returned targets can be moved between scans. `world.sensorProperties.set(linkset, { group, velocity, active })` supplies these properties for loaded linksets. Without an activity override, a loaded script with a timer, active listener or sleeping handler counts as active. Scans use exact name/key filters, a strict radius capped at 96 m, and the nearest 32 results. A repeating sensor also finds targets in other regions within its range, at positions in its own region's coordinates. A scan asks the other regions when it didn't just have their answer and more than 5.1 s have passed since it last asked (in-world, gaps of 5.0 to 5.22 s went either way), and the next scan reports their targets as they were when it asked, so a 2 s `llSensorRepeat` finds them on every third scan. Across the border `SCRIPTED` neither narrows nor widens the type mask. A sensor that crosses into another region, or is taken and rezzed again, still reports an answer it was owed; a rezzed copy also asks again on that scan. `llSensor` finds only its own region. Positive repeats use virtual time at the requested interval; simulator frame cadence and lag are not modeled. A sensor result that falls due with the script's timer tick runs after it. An LSL script in an object rezzed from inventory keeps its repeating sensor, its `llTarget` and `llRotTarget` targets, its listens and its timer, with the time that was left to the next scan or tick. The measured Aditi simulator returned no matches for `DAMAGEABLE`, including targets with damage handlers and health 100, so this VM does the same. Seated-avatar sensor geometry is not simulated. Sensors find no attachments, and a sensor in an attachment doesn't find its wearer. Its cone points along the prim's `llGetRot`.
* **raycasts**: `llCastRay` queries loaded prims and `world.addObject` / `world.addAvatar` fixtures in the same region. Prims use oriented boxes, and an avatar the convex hull measured for its height and pose: standing, sitting on an object or sitting on the ground; object fixtures accept `size` and `phantom`. Hits are nearest first, with the requested cap, rejection mask, phantom detection and data flags. Linked roots report link 0 and children their link number. Rays starting inside a box miss it; entry-face starts hit, and the endpoint is excluded. Terrain uses the region's bilinear `ground` grid. Supply a measured terrain index with `groundLinkNumber`, a number or `(x, y) => number`; its fixture default is 0. Actual prim/mesh shapes, simulator load errors and raycast quotas are not simulated. Rays pass through attachments.
* **detected**: `llDetectedKey`/`Name`/`Owner`/`Group`/`Pos`/`Rot`/`Vel`/`Type`/`LinkNumber`/`Grab`/`TouchPos`/`TouchFace`/`TouchST`/`TouchUV`/`TouchNormal`/`TouchBinormal`/`Rezzer`/`Damage`
* **math**: `llAbs`, `llFabs`, `llRound` (halves round up), `llCeil`, `llFloor`, `llPow`, `llSqrt`, `llSin`/`Cos`/`Tan`/`Asin`/`Acos`/`Atan2`, `llLog`/`Log10`, seeded `llFrand`, `llVecMag`/`Norm`/`Dist`, `llRot2Euler` (the same floats as Second Life for every rotation measured)/`Euler2Rot` (the same small turns, quarter turns and zeros as Second Life, and its turns for huge angles; some rotations differ in the last bits), `llRot2Fwd`/`Left`/`Up` (the same floats as Second Life for every rotation measured), `llRot2Axis`/`Angle`, `llAxisAngle2Rot`, `llRotBetween` (the same floats as Second Life for every pair measured), `llAngleBetween`, `llAxes2Rot`, `llLinear2sRGB`/`llsRGB2Linear`
* **string**: `llStringLength`, `llSubStringIndex`, `llGetSubString`, `llDeleteSubString`, `llInsertString`, `llStringTrim`, `llToLower`/`Upper`, `llReplaceSubString`, `llEscapeURL`/`UnescapeURL`
* **list**: `llGetListLength`, `llList2Integer`/`Float`/`String`/`Key`/`Vector`/`Rot`, `llList2List`, `llList2ListStrided`, `llList2ListSlice`, `llListRandomize` (seeded), `llDeleteSubList`, `llListInsertList`, `llListReplaceList`, `llListFindList`, `llListSort`, `llListSortStrided`, `llDumpList2String`, `llList2CSV`, `llCSV2List`, `llParseString2List`, `llParseStringKeepNulls`. `llList2CSV` and `llList2Json` print a NaN as `nan` or `-nan` by its sign bit, which floats keep through arithmetic, rotations and the math functions with Mono's signs. In SLua, `ll.List2Float` of `"-nan"` and the quaternion `/` and `+` give other signs than Second Life.
* **json**: `llJson2List`, `llJsonGetValue`, `llJsonSetValue`, `llJsonValueType`, `llList2Json` — full LSL JSON semantics including the FDDx-range type-tag sentinels (`JSON_OBJECT`/`ARRAY`/`NUMBER`/`STRING`/`NULL`/`TRUE`/`FALSE`/`INVALID`/`DELETE`), `JSON_APPEND`, empty members and array slots (`{"k":,}`, `[1,,2]`) that read as `JSON_INVALID` on `Get`/`Type`, duplicate-key collapse on `Set`, force-fit auto-creation of nested objects/arrays through deep specifier paths, and the kept-as-is rule for JSON-shaped strings in `llJsonSetValue` and `llList2Json`: text framed by matching brackets or double quotes is written as it is, however malformed inside. Malformed objects and arrays read as Second Life reads them: stray closers, unclosed brackets, loose numbers, keyless members and text that is not JSON.
* **identity**: `llGetOwner`, region-wide `llGetOwnerKey`, `llGetCreator`, `llGetKey`, `llGetObjectName`, `llSetObjectName`, `llGetScriptName`, seeded `llGenerateKey`
* **hash**: `llMD5String`, `llSHA1String`, `llSHA256String`, `llHMAC`
* **RSA**: `llSignRSA`, `llVerifyRSA` (sha1, sha224, sha256, sha384 or sha512; RSA keys only)
* **base64**: `llStringToBase64`/`Base64ToString`, `llIntegerToBase64`/`Base64ToInteger`, `llXorBase64`
* **object**: `llSetText`, `llSetObjectDesc`, `llGetObjectDesc`, `llSetTouchText`, `llSetSitText`, `llSetPayPrice` (stored on the prim for tests to read), `llDie` (kills every script in the linkset; does nothing in a worn object), `llResetScript`
* **inventory**: `llGetInventoryNumber`/`Name`/`Type`/`Key`/`Creator`/`Desc`/`AcquireTime`/`PermMask` against the host prim's inventory; notecards via `llGetNotecardLine` / `llGetNumberOfNotecardLines` (correct EOF / NAK semantics, ISO 8601 UTC acquire-time strings), by name or by asset key: a key finds a notecard held anywhere in the world, removed from its object, saved over with new text, or held by an object that is gone or was detached, a key that is not a readable notecard reads as EOF without an error, and the sync reads give NAK for any notecard, by name or by key, until a dataserver read has fetched it (`llGetNotecardLine` and `llGetNumberOfNotecardLines` fetch it at once, so a sync read right after them in the same event gives the line; `llFindNotecardTextCount` fetches it only once its answer is ready); `world.addNotecardAsset(key, lines)` supplies a notecard no prim holds, such as one in the owner's inventory, for scripts to read by key; regex search in notecards via `llFindNotecardTextSync` / `llFindNotecardTextCount`; a notecard item made with `hasEmbeddedItems: true` reads as one with no lines, as a notecard holding embedded items does in Second Life: 0 lines, EOF for every line, a search that counts matches in empty text and a sync search that finds nothing; `llRemoveInventory` (a script that removes itself halts at once; faces, maps and a sculpt that used a removed texture go back to their defaults, and faces lose a removed material)
* **giving inventory**: `llGiveInventory`, `llGiveInventoryList`, `llGiveAgentInventory`; inspect `s.inventoryOffers`. World prim recipients receive items and `changed(CHANGED_INVENTORY)` under the rule for editing a prim's contents: when no running script in a child prim handles `changed`, the root's scripts get it. A prim owned by someone else, or one its owner cannot modify, takes gifts only after a script in that prim calls `llAllowInventoryDrop(TRUE)`, scripts included, and its scripts get `CHANGED_ALLOWED_DROP`, which follows the same rule for a child prim. Gifts that land in such a prim in one frame, from inside the object or from other objects, give each script one `CHANGED_ALLOWED_DROP`; the giving script gets a second when another object's gift landed first. A gift to another owner gets the item's next-owner permissions; a no-transfer item is refused, and a no-copy item moves. List variants omit missing/no-copy items. Avatar offers are recorded without simulating acceptance or throttles. Attachment inventory restrictions and automatic child/recent avatar presence are not modeled.
* **remote script loading**: `llRemoteLoadScriptPin` copies an executable inventory script into a prim its owner can modify, with a matching nonzero PIN, including negative PINs. It replaces the same inventory name, discards saved state, starts running or stopped with the supplied start parameter, and sleeps three seconds. Running scripts in the receiving prim get `CHANGED_INVENTORY` under the rule for editing a prim's contents: a script that has not started yet, or is stopped, gets no event, and a script asleep in a handler gets it when the handler ends, where a load with a gift, or with an owner drop, during one sleep gives one event. When no other running script in a child prim handles `changed`, the root's scripts get the event instead; no other prim hears of it. The fresh copy gets no `changed`; it starts with `state_entry`, without `on_rez`. Reset clears its start parameter. Missing/wrong-type names, mismatched PINs, targets owned by someone else or no-modify for the owner, and self-loads report the measured errors. Unknown targets are silent. A no-copy script moves out of the loading prim. Passive script assets without an executable `Script` instance cannot be loaded.
* **viewer requests**: `llLoadURL`, `llMapDestination`, `llMapBeacon`; inspect `s.viewerRequests`. `llMapDestination` in a rezzed object reaches only the avatar who clicked it, once per click, or once more from each later `touch` and the `touch_end` of a held click. Outside a click it reaches nobody, so fire clicks with `linkset.touch`. In an attachment it reaches only the owner, and nobody when someone else clicked. `llMapBeacon` reaches the same avatars. Each avatar gets at most 4 maps and beacons in 4 s, from all objects together; calls past that say an error on `DEBUG_CHANNEL` and show nothing. A clicker who left the region before the call still gets the map, counted in the object's region; to model one who logged out, click with a key that isn't a World avatar and set `s.setAgentInRegion(key, false)`. Region presence reads World avatar fixtures, with the owner or current detected avatar as defaults; override it with `s.setAgentInRegion`. `llOpenFloater` records arguments and returns `-1`: the fixture cannot represent a Linden-owned privileged experience. Requests record viewer instructions; they do not open UI.
* **permissions**: `llRequestPermissions`, `llGetPermissions`, `llGetPermissionsKey` — answer requests with `s.grantPermissions` / `s.denyPermissions`. A request to an avatar sitting on the object or wearing it is granted at once, as in Second Life, when it asks only for controls, animation, camera tracking, camera control or game control; a wearer is also granted attach and animation overrides. One other bit leaves the whole request waiting. A request that was granted this way has nothing left to answer, so `s.grantPermissions()` after it throws. Set `s.autoGrantPermissions = 'none'` before the request to switch these grants off, or give it a function that decides per request; `new World({ autoGrantPermissions })` sets it for every script that has no setting of its own. `loadScript` takes it as an option, and `loadLinkset` takes it for the whole linkset (objects in its prims' contents included) and for each script. Copies of the script keep the setting, and a viewer under `@acceptpermission` still replies. Bits outside 1 to 12 and 14 to 20 are dropped from a request. A sitter or wearer who is asked for nothing gets `run_time_permissions(0)` whatever the setting, and anyone else gets no event. Second Life acts on the first answer only, Yes or No, and the script then stops waiting. The other dialogs stay on the avatar's screen: pass an entry of `s.permissionRequests` to answer one. Answering a dialog the script has stopped waiting for does nothing but use the dialog up (answering it again throws), unless the script has asked again since; then the answer is honoured, with the old dialog's bits, and the newer dialog is the one that does nothing. An automatic grant and a reset end the wait in the same way and leave the dialogs up. An answer that does nothing warns, naming the script, what the dialog asked for and why the script no longer waits for it. Pass `outdatedDialogs: 'allow'` to `loadScript`, `loadLinkset` or `new World()`, or set `s.outdatedDialogs = 'allow'`, to turn the warning off, or `'throw'` to fail the answer instead; copies of the script keep the setting. A viewer's `@acceptpermission` reply never warns. `s.grantPermissions()` without an entry throws when no request is waiting. A script loses controls and camera control, with no event, when its sitter stands, moves to another object or is unseated, when its attachment is dropped, and when its attachment is rezzed again after a detach; the other bits stay, and `s.cameraParams` is emptied because the camera goes back to the avatar. To the simulator an avatar sitting on the ground (`world.sitAvatarOnGround`) is a standing avatar for every object it does not wear: it grants only an attachment's request without a dialog, it refuses a request for camera control from any other object, and standing up from the ground takes nothing back and leaves every open dialog answerable. A viewer's `@acceptpermission` reply is separate: the Kokua profile answers an animation request while the avatar sits, on the ground too. Sitting a seated avatar on the ground stands it up from the seat first, so the seat's scripts lose what a stand takes. A request that includes `PERMISSION_CONTROL_CAMERA` to an avatar who is neither sitting on the object nor wearing it is refused whole when it is made, as in Second Life: the script hears "Camera control currently only supported for attachments and objects on which you are sitting." on `DEBUG_CHANNEL`, nothing waits to be answered, and what the script held stays. A script loaded with `loadScript` alone has no avatar to sit on it, so it always gets this refusal. To hold camera control in a test, seat an avatar on the object with `world.sitAvatar` or attach it; an `autoGrantPermissions` function that returns true also grants it. A request to a key that is not an avatar fails whatever it asks for, even nothing: the script hears "Unable to find specified agent to request permissions." on `DEBUG_CHANNEL`, no event fires and nothing waits to be answered (an `autoGrantPermissions` function that returns true still grants it). In a world the key has to be one of its avatars, in any region, or the wearer, so add the avatar with `world.addAvatar` before the script asks. Outside a world the script's owner counts as an avatar, and so does any other valid key except `NULL_KEY` and a prim's. When a sitter stands, or moves to another object, a script on the seat that holds permissions for that avatar stops waiting for its dialogs, and the permission key goes if nothing is left. A script that holds nothing for the avatar keeps waiting, and a request made while seated can then be granted after the stand, camera control included, as Second Life does. A dialog raised before the object went into inventory, by a detach or a take, is not honoured afterwards, even after the script asks again: answering it does nothing. After a take the dialog belongs to the taken object's script; the rezzed copy never made that request, so naming it there throws. The running scripts in a copy of an object, rezzed from a prim's contents (also after `llDerezObject`) or from an avatar's inventory, or worn from inventory, keep the permissions and permission key they held, and the controls they took, without the requests that were still waiting. A copy comes back without controls and camera control when it is rezzed or worn again after a detach, or was taken while the permission avatar sat on it. A copy rezzed or worn by a different owner starts with no permissions, even ones the new owner had granted, and its scripts get `changed(CHANGED_OWNER)` after `on_rez`, or after `attach` when it is worn. An object loaded without an owner counts as the rezzer's own. `llAttachToAvatarTemp` that hands the object to another avatar leaves every script in it with no permissions, and then gives each script `attach` and `changed(CHANGED_OWNER)`. A dialog raised before is not honoured afterwards, even after the script asks again: answering it does nothing. A request to anyone but the owner for a bit only the owner can grant (debit, release ownership, change links, change joints, change permissions, silent estate management, return objects, privileged land access) is refused, except from a group-deeded object (not measured), with "Script asking non-owner for run time permissions only owner can grant" on `DEBUG_CHANNEL`, and an attachment asking anyone but its wearer for attach permission hears "Attachment cannot request permissions to attach"; nothing waits to be answered and what the script held stays (an `autoGrantPermissions` function that returns true still grants either). A stand by one avatar leaves what a script holds for another, but a stand by the avatar it holds for ends its wait on a dialog sent to anyone. `world.attemptAvatarRez` does not rez an item that is worn. `linkset.copy()` of an object that is sat on stands the sitter up first, as taking the object or a copy of it does in Second Life; the scripts of the original get the stand's `changed(CHANGED_LINK)`, and those of the copy get one after `on_rez` each time that saved object is rezzed, or after `attach` when it is worn. An object loaded without an owner counts as the rezzer's own. When `llDerezObject` takes the object to inventory, its scripts that are running, not asleep and not in the middle of a handler run that event before the object goes. `linkset.copy({ world })`, which puts the copy in the world, leaves the sitter seated; the copy's scripts hold what a stand would leave. A running SLua script goes through inventory as its LSL twin does, and keeps its variables, event handlers, timers, listens and coroutines as well as its permissions. Code that was asleep when the object was copied, in `llSleep` or in a function's forced delay, finishes its sleep in the copy and runs to its end before `on_rez`, as in Second Life: an LSL handler with its locals and `llDetected*` data, and SLua code in a handler or at the script's top level. Time in inventory does not count towards the sleep, the original carries on as well when the copy was a Take Copy, and every object rezzed from the saved one finishes the sleep for itself. An LSL copy does not run the handler's earlier calls again: it takes what they returned from the original. Events that were waiting for the sleeping handler go into the copy too and run after `on_rez`, and before `attach` when the copy is worn; if the handler goes on to change state, they and the `on_rez` are dropped. A copy that comes out with 64 events waiting gets no `on_rez`. When the object is rezzed again while an `on_rez` from an earlier rez is still waiting, the earlier one runs first and the new one goes behind the events that were waiting. Not every event that comes up while a handler sleeps keeps the place it came in, as in Second Life. Chat, link messages, `dataserver`, `http_response`, `http_request`, `object_rez`, `run_time_permissions`, `linkset_data` and `attach` run in the order they came. `timer`, `sensor` and `no_sensor`, the target events (`at_target`, `not_at_target`, `at_rot_target`, `not_at_rot_target`), `land_collision_start`, `collision_start` and `collision`, the touch events, `changed`, `game_control`, and last `collision_end`, `land_collision` and `land_collision_end` are held back until the handler wakes, then go behind the events already waiting, in that order whatever order they came up in. An event of a kind that a wake has already released, and that still waits, stays held back until the handler ends, so a handler that sleeps several times gets at most two of each, and one `game_control`. At each wake, the first `land_collision` held back runs right after `changed`, the second right after `game_control`, and the others with `collision_end` and `land_collision_end`. `sensor` and `no_sensor` count as one kind here. A target event held back gives way to one of the other side of the same target kind, so the handler gets where the object was at the end of the sleep: an object that moved into a target and out again gets `not_at_target` and no `at_target`. A repeating sensor that scans several times during one sleep gives one event, from its last scan. Collisions held back together give one `collision_start`, one `collision` and one `collision_end`, each listing every object hit once, in the order they were first hit, with the last entry for an object hit more than once. Land collisions held back together give one `land_collision_start`, at most four `land_collision` and one `land_collision_end`, each reading where the prim is when it runs. Every two events other than `land_collision_start` that run after the wake ahead of the first `land_collision` take one of the four away, down to one, and a handler that sleeps there counts as two. A copy rezzed from an object taken while they wait counts its own events, `on_rez` among them. When the contact goes on past the wake, the script gets no live `land_collision` until one more has come than the held ones it ran. A reset or a state change ends that wait. A script reset while its object lies on the land gets a new `land_collision_start` ahead of its next `land_collision`; a state change gets none. The `changed` events held back together become one event with every change in it. Clicks during the sleep give one `touch_start`, one `touch` and one `touch_end`, each listing every avatar who clicked once: `touch_start` with each avatar's first click, in the order of those clicks, and `touch` and `touch_end` with each avatar's last click, in that order. While the `touch` handler itself sleeps, spins or waits out a call's delay, a held click raises no `touch`: the next one comes one repeat after it ends, and a release before then gives only `touch_end`. A click that comes and goes in that time raises no `touch`. While several avatars hold a click, each `touch` lists them all, in the order they pressed. In LSL, an avatar's first click pressed while another avatar's click is still held raises no `touch_start`, unless `touch_end` is running; its later clicks in that hold raise it. SLua raises it for every click. A click by another avatar while `touch_start` sleeps raises its `touch_start` behind that sleep's `touch_end`, and in LSL one pressed while `touch_end` sleeps runs ahead of the `touch` that waited. While one avatar's `touch` waits through a sleep, another avatar's held click adds no `touch` of its own; in LSL it joins the waiting `touch` when that came up after the first frame of the handler. A held click's `touch` that comes up while another handler sleeps or spins, after its `touch_start` ran, is not held back: it runs ahead of chat that came later. Clicks in a handler that spins and then sleeps run after the sleep. Each click pressed in the spin, and an avatar's second click, keeps its own `touch_start`, `touch` and `touch_end`, and so does a click only in the sleep by an avatar who didn't click in the spin. A `touch_end` that two releases merged into lists the avatars in the order they let go. When one avatar still holds a click from the spin at another avatar's click in the sleep and lets go first, the later click gets no `touch`. When the object is taken and rezzed, or detached and worn, while the handler sleeps after a spin, the clicks from the spin come through as clicks of their own: they run right after `on_rez`, then `attach` when the object is worn, then a listen that came after the take or the wear, then a click held back in the sleep. A click on the copy or on the worn object stays a click of its own. SLua runs each carried click last to first (`touch_end`, `touch`, `touch_start`), and a held-back click, or the same avatar's second click, as `touch_end` then `touch_start` with no `touch`. After a detach and wear, a land contact held in the sleep starts inside the first carried click, its `land_collision_start` ahead of that click's `touch_end`; after a take and wear it runs after `attach`, its first `land_collision` ahead of the held-back click. A click still held at the take or the detach stays stuck: its release raises no `touch_end`, and its `touch` keeps coming, every other frame in LSL and every frame in SLua, until the script is reset. A click that goes through inventory with the object, by a take and rez or a detach and wear, reads `llDetectedTouchFace` -1 afterwards and loses its surface point. A copy rezzed from a detached object's item has the time left on its timer that the object was detached with. A test that changes a global of a sleeping script with `setGlobal` can make the copy's handler take another path than the original's did; `copy()` throws when the copy's run no longer makes the calls the original made.
* **experiences**: `llGetExperienceDetails`, `llGetExperienceErrorMessage`, `llAgentInExperience`, `llRequestExperiencePermissions` (an agent who already accepted is granted at once; answer others with `s.grantExperiencePermissions` / `s.denyExperiencePermissions`), and the key-value store: `llCreateKeyValue`, `llReadKeyValue`, `llUpdateKeyValue`, `llDeleteKeyValue`, `llKeyCountKeyValue`, `llKeysKeyValue`, `llDataSizeKeyValue`, which answer through `dataserver` on every script in the prim with `1,<result>` or `0,<XP_ERROR_*>`. Without an experience they answer `0,5`. Seed or inspect the store with `experience.seed([['k', 'v']])` and `experience.store`; pass `allowedHere: false` for land that doesn't allow the experience.
* **game control**: `game_control`, `llGetGameControlMode`, `llGetGameControlModeAxes`, `llGetGameControlModeButtons`. `s.sendGameControl(agent, input)` stands for the avatar's viewer sending its controller state: action mode 0 to 4, canonical buttons and axes, and the mode's own buttons and axes (`modeButtons` defaults to `buttons`). Axis values run from -1 to 1, except cursor mode's pixel axes 2 and 3. When the state differs from what that viewer sent last, every running script in-world that holds `PERMISSION_GAME_CONTROL` from the avatar gets `game_control` with the canonical buttons and six canonical axes, in a seat, an attachment or any other object. An avatar starts at rest in avatar mode, so an all-zero first state raises nothing. Holding a state raises nothing more. Values arrive with the precision Second Life gives them, so 0.5 reads 0.500015. In a state with a `game_control` handler the three functions read the mode values of new input as soon as the input comes. The values last through state changes and resets, and go when the object goes through inventory (a detach and wear, or a take and rez); before the first input, and for any other key, they read `-1`, `0` and `[]`. Inside a `game_control` handler they read that event's values until the next `game_control` runs, unless the object goes through inventory during the handler. A script in a state with no `game_control` handler takes in no input there: it keeps reading what it read before, and the input sent meanwhile never raises an event. `sendGameControl` runs the handlers it starts up to their first sleep. Input that comes while a handler sleeps is held back until it wakes, after the touch events, `changed` and the first `land_collision` and before `collision_end`, and only the newest state runs, as one event, however many times the handler sleeps. When a `game_control` handler that slept then changes state, that event runs after `state_entry` in the next state that has a `game_control` handler, unless the object is detached or taken first. Input that waits for any other handler is dropped when that handler changes state. Input waiting for a script that is asleep when its object is detached or taken is dropped. A script asleep in another handler while an older `game_control` waits keeps reading that older input. Input that finds the event queue full raises no event, but the functions still read it. Controller mapping and the viewer's own mode changes are not simulated.
* **controls**: `llTakeControls`, `llReleaseControls` (also drops `PERMISSION_TAKE_CONTROLS`) — `llTakeControls` without `PERMISSION_TAKE_CONTROLS` takes nothing and sends its error to the owner, and to the permission avatar when the script has one, with `to` set in `s.chat`; scripts listening on `DEBUG_CHANNEL` don't hear it. Send input with `s.sendControl(level)` to fire `control`. Each call is one agent update: Second Life sends a `control` event on every update while a taken key is held, so a press and hold is several calls with the same level, then `s.sendControl(0)`. `level` and `edge` only carry the taken controls, and keys the script did not take fire nothing. A second `llTakeControls` replaces the first. With accept `FALSE` no `control` event fires at all. A stopped script loses the input it misses and keeps its controls. A rezzed object nobody sits on gets control events too, once its owner grants the permission, and so does a copy of it rezzed from inventory.
* **attachments**: `llAttachToAvatar`, `llAttachToAvatarTemp`, `llDetachFromAvatar`, `llGetAttached`, `llGetAttachedList`, `llGetAttachedListFiltered`, `llWorldPosToHUD`. Attach calls require `PERMISSION_ATTACH`, and `llAttachToAvatar` with that permission from anyone but the owner says "Script trying to attach to someone other than owner!". `llAttachToAvatarTemp` with another avatar's grant hands the object to that avatar: the object and its contents take their next-owner permissions, the caller's permissions are cleared, and `attach` runs before `changed(CHANGED_OWNER)`; no-transfer contents refuse it. Detach requires an avatar permission key but does not require the ATTACH bit. `linkset.attachToAvatar(avatar, point, temporary)` supplies a viewer-worn fixture without granting script permissions; inspect `linkset.attachment` for avatar, point and temporary status. Detach removes the object from region queries, preserves normal attachment script state, and destroys temporary attachments after their final event. Wearing a detached object again gives every prim a new key; attaching an object from the world keeps its keys. Script time, timer intervals, sleeping detach handlers and recurring sensor/target work pause in inventory until fixture rewear. A sleep does not run down in inventory: a handler asleep at the detach sleeps the rest of its time after the rewear, and the events that were waiting for it run then, after `on_rez` and before the two `attach` events. A script whose mock detaches the object keeps its waiting events in the same way; the rest of its handler runs at once. If the rest of that handler calls `llResetScript`, the script gets no `on_rez` or `attach` when it is worn again, only its `state_entry`. Rewear delivers `on_rez`, then `attach`, then any saved overdue timer once, retaining the timer cadence unless the tick was overdue by more than its interval; a repeating sensor scans after the time it had left. A crashed LSL script runs on in the rewear without `state_entry`. Fixtures save immediately without simulator save delay. Lists return root keys in attachment order and hide HUDs unless the caller and HUD share an allowed, accepted experience. Set projection camera settings with `s.setCamera`. Bone transforms, avatar inventory persistence and viewer attachment limits are not simulated; other-region avatar fixtures represent child agents for list errors.
* **camera**: `llGetCameraPos`, `llGetCameraRot`, `llGetCameraFOV`, `llGetCameraAspect` require `PERMISSION_TRACK_CAMERA` and return zero without it; a script that holds a permission key then gets an error that only its owner sees on `DEBUG_CHANNEL`. Supply viewer camera values with `s.setCamera`. `llSetCameraParams` records rules for the script's permission avatar, and every script in the prim with that avatar's key shares them in `s.cameraParams` (a script with no key, after a reset, sees all of the prim's rules). `llClearCameraParams` empties them from any such script, whatever bits it holds. Without `PERMISSION_CONTROL_CAMERA`, `llSetCameraParams` sets nothing, and `llClearCameraParams` without a permission key clears nothing; each gives its error to the owner. A reset keeps the rules, and so does a request that drops camera control. Any sitter standing up from the object empties every avatar's rules set from it, and so does a detach. `llSetCameraEyeOffset`, `llSetCameraAtOffset`, `llSetLinkCamera` and `llForceMouselook` store settings on each prim as `cameraEyeOffset`, `cameraAtOffset` and `forceMouselook`, without runtime permissions. `World.sitAvatar` snapshots the offsets for subsequent camera position/rotation reads; later setting changes apply on the next sit. `llWorldPosToHUD` uses the same effective camera pose. Camera offsets follow the seated prim transform and survive script reset and inventory copies. Forcing mouselook sets `AGENT_MOUSELOOK` on the next sit; clearing the prim flag leaves the viewer mode alone. Negative link selectors other than `LINK_THIS` select the first other prim, matching the measured simulator behavior. Mouselook eye positions, viewer smoothing and camera collision are outside this model; `s.setCamera` supplies the fallback viewer pose. There is no camera-offset PRIM_* getter.
* **sitting and teleporting**: `llSitOnLink`, `llUnSit`, `llSetAgentRot`, `llTeleportAgent`, `llTeleportAgentGlobalCoords`, `llTeleportAgentHome`, plus the sit-target readers. Configure World avatar fixtures and inspect `s.teleportRequests` as described above.

* **avatar animations**: `llStartAnimation`, `llStopAnimation`, `llGetAnimation`, `llGetAnimationList`, `llGetAnimationOverride`, `llSetAnimationOverride`, `llResetAnimationOverride`. Start/stop require `PERMISSION_TRIGGER_ANIMATION`; set/reset overrides require `PERMISSION_OVERRIDE_ANIMATIONS`; reading overrides accepts either. A call without its permission tells the owner. Inventory animation names take priority over built-ins. Raw UUIDs work for stop only.
* **script memory**: `llGetUsedMemory`, `llGetFreeMemory`, `llGetMemoryLimit`, `llSetMemoryLimit`, `llScriptProfiler`, `llGetSPMaxMemory`. The memory an LSL script starts with, its code and its starting globals, is worked out from the source, and is exact for the scripts measured in Second Life (main grid, Mono, 2026-12-14; `packages/vitest/test/code-size.test.ts`). What it takes while it runs, for locals, the call stack and values that change, is an estimate. The `memoryLimit` crash counts both. `new World({ memoryLimit: true })` turns the crash on for every script loaded into that world, and `loadLinkset({ memoryLimit: true, ... })` for every script in the linkset, objects in its prims' contents included. A script's own setting comes first, then the linkset's, then the world's, and `false` at one level turns off a `true` above it. Copies of the script keep the setting, except that a script loaded outside a world with no setting takes the setting of the world it is rezzed or worn into. A script whose code leaves little room can still run out of memory in-world where it doesn't here; check that there.
* **script control**: `llGetStartParameter` (0 after a reset), `llGetStartString`, `llResetOtherScript`, `llSetScriptState`, `llGetScriptState` — a stopped script loses every event raised while it is stopped (link messages, chat, touches, linkset data, `changed`, dataserver replies, HTTP responses) and gets the ones that were already queued when it starts again, unless it went into inventory in between. A script that stops itself stops at once and carries on from that statement when started. Timer ticks missed while stopped collapse into one, after the events that were waiting (none if one of them turns the timer off); the next tick keeps the old schedule if that is still ahead and otherwise comes an interval after the start. When that next tick falls due before the caught-up one runs, for example while a waiting handler sleeps, it runs right after it, unless a handler that runs between them sets the timer. An `llSetTimerEvent` call in a waiting handler, before the caught-up tick runs, leaves that tick in place and starts the schedule of the ticks after it from the call, earlier by the start's lag when the call comes before the next tick on the old schedule; a tick on it that falls due before the caught-up tick runs also follows it at once. Otherwise a script stopped in a handler, asleep or not, gets only the caught-up tick, and its next tick comes an interval after that one. In an LSL or SLua script, an `llSetTimerEvent` call counts its interval from as late as the last tick ran after it was due, even after the timer was turned off, when the tick after it was still ahead; a tick that a sleep or `llMinEventDelay` held back past more than one interval leaves no lag, also when an `llSetTimerEvent` call let it run. After a start that caught up on one missed tick, that is how late the start came, also when the caught-up tick runs after the next one was due and its handler sets the timer; with more missed it is nothing. A tick an `llSetTimerEvent` call made due at once leaves how late it was, unless that is a full interval or more. A sensor scan missed while stopped follows the tick, and a repeating sensor then starts its interval again. `llResetOtherScript` on a running script drops the link messages its caller sends in the same handler. A run-time error crashes the script, for example `Math Error` (a division or modulo by zero, or a float division that gives NaN), `Too Many Listens` or `Stack-Heap Collision`: the prim says `<prim name> [script:<script name>] Script run-time error` and then the error on `DEBUG_CHANNEL`, the call that ran the handler throws (unless a mock raised the error with `ScriptError`), and `llGetScriptState` reads 0. A handler or function that uses the value of a key print or of `integer *= float` crashes the script as it is entered, with Mono's `System.InvalidProgramException` text naming that method and the methods that called it. Setting a crashed script running, with `llSetScriptState` or the owner's Running checkbox (`s.running = true`), leaves it down, though it keeps the setting. `llResetOtherScript` restarts a crashed script that is set running and does nothing to one that is stopped. The owner's Reset (`s.reset()`) and a save of the script (`prim.replaceInventory`) restart it too, or, when it is stopped, reset it to wait for its start. A crashed LSL script in an object rezzed from inventory runs `state_entry` of the state it was in, then `on_rez`, then its overdue timer tick and sensor scan. If it was stopped and started again since the crash, it runs nothing there, rezzed or worn again, and `llGetScriptState` reads 0; after a reset it reads the Running setting but the script still runs nothing, until it is saved again. A crashed SLua script stays crashed there, and the rezzed prim says both error lines again. An object rezzed from a Take Copy of a crashed script that is set running brings it back as one from a take does. A crashed script that is stopped comes back from inventory, by a take or a detach, as a stopped script does. A stopped LSL or SLua script comes back from inventory reset, whether by a take, a Take Copy, `llDerezObject` or a detach (for a detach, what counts is whether it is stopped once the other scripts' `attach(NULL_KEY)` handlers have run; a sibling handler that was busy at the detach stops, starts or resets it only after the wear): started, it runs `state_entry` of the default state with fresh globals and the default memory limit, and gets no `on_rez`. A sleep it was stopped in never ends, and a move or look target it set is gone. The original left by a Take Copy keeps its place and its targets.
* **linkset data**: `llLinksetDataWrite`/`Read`/`Delete`/`WriteProtected`/`ReadProtected`/`DeleteProtected`/`DeleteFound`, `llLinksetDataReset`, `llLinksetDataAvailable`, `llLinksetDataCountKeys`/`CountFound`, `llLinksetDataListKeys`/`FindKeys` — fires the `linkset_data` event on every script in the linkset that has a `linkset_data` handler at the time, with `LINKSETDATA_UPDATE` / `DELETE` / `RESET` / `MULTIDELETE`. The store survives `llResetScript`. Inspect via `s.linksetData` (a `ReadonlyMap<string, { value, password }>`); pre-populate via `s.seedLinksetData([['k', { value: 'v' }]])`.
* **primitive params**: `llSetPrimitiveParams`, `llSetLinkPrimitiveParams`, `llSetLinkPrimitiveParamsFast`, `llGetPrimitiveParams`, `llGetLinkPrimitiveParams` — full `PRIM_*` rule surface (position / rotation / size / colour / alpha / texture / glow / fullbright / material / physics / flexible / point light / projector / sculpt / GLTF PBR / sit target / click action / text / name / desc / omega / damage / temp-on-rez / cast shadows / …). Honors `PRIM_LINK_TARGET` mid-rule redirects, `ALL_SIDES` expansion, unknown-rule termination on get, and the 0.2 s delay on the slow link variant. A rule that is unknown or given a value of the wrong type says its error on `DEBUG_CHANNEL` and ends the call, and so does a glow outside 0 to 1, as measured on the main grid; on the Aditi beta grid these end the call silently and an out-of-range glow skips just that rule. A list cut short ends the call silently, and an out-of-range material, text colour or full-bright value skips just that rule (Aditi). As in Second Life, `PRIM_PROJECTOR` and `PRIM_CAST_SHADOWS` can be set but not read: on get they end the read, and like any rule a prim can't read they say an `unknown parameter` error on `DEBUG_CHANNEL` (Aditi). A face rule without an integer face and a `PRIM_LINK_TARGET` without a link that names a prim end a read with their own errors. Get and set errors reach only the owner, and one said by a child prim or a seated avatar ends with the root's name and position. A seated avatar's link says its own get errors, with separate ones for face rules. A `PRIM_CLICK_ACTION` value stays in the result only when no later rule gives one (Aditi). `PRIM_COLLISION_SOUND` reads the prim's collision sound and volume. Flexible settings, normal and specular map repeats, offsets and rotation, and light colour and intensity read back rounded as the region stores them (Aditi). A glTF override that equals the glTF default is stored 2^-23 away from it, so it still reads as an override: metallic and roughness stop at 1 − 2^-23, an alpha cutoff of 0.5 and the alpha of an opaque white base colour read 2^-23 lower, and a black emissive tint reads 2^-23 in red (Aditi). On get a negative link other than `LINK_THIS` reads one prim (link 2 from the root, the root from a child, none in a lone prim). The three multi-prim selectors still give `[]` as the link argument of `llGetLinkPrimitiveParams`.
* **primitive rotations**: `PRIM_ROTATION` and `llGetRot` read a child's region rotation; `PRIM_ROT_LOCAL` and `llGetLocalRot` read its rotation relative to the root. `PRIM_ROTATION` and `PRIM_ROT_LOCAL` normalise a rotation in single precision, on prims and on a seated avatar's link. Setting a child's `PRIM_ROTATION` stores the requested rotation multiplied by the root rotation in LSL order, in single precision and without normalising the product again, unless it already equals the child's local rotation. Root setters use the requested rotation directly. On an attachment root with a wearer fixture, `PRIM_ROTATION` and `llGetRot` return the avatar rotation, while local reads return the attachment rotation. `llGetRootRotation` in any prim of an attachment returns the avatar rotation. Attachment children compose their local rotation with the avatar rotation for global reads, independent of the attachment root's rotation, and `OBJECT_ROT` of an attached prim reads the same as its `PRIM_ROTATION`, on a body point or a HUD. A worn root reads its wearer's position for `llGetPos`, `llGetRootPosition`, `PRIM_POSITION` and `OBJECT_POS`, and its offset on the point for `llGetLocalPos` and `PRIM_POS_LOCAL`. A worn child reads the wearer's position plus its offset in the object turned by the wearer. A rezzed root moved with `llSetPos`, `PRIM_POSITION` or `PRIM_POS_LOCAL` goes at most 10 m toward the target per rule, measured from where it is when that rule runs, so several rules in one call add up. A worn root's offset is cut to 3.5 m from its attachment point, and a child goes the whole way.
* **targets**: `llTarget`, `llTargetRemove`, `llRotTarget`, `llRotTargetRemove`. Each script keeps eight position and eight rotation targets with a shared handle counter. Checks use the current root transform every 44.444 virtual milliseconds, including changes through link parameters. Thresholds are strict; state changes keep targets, resets clear them. Sleeping handlers keep one pending event per target. Simulator frame jitter and script execution throttling are not modeled. `ourrot` is the inverse of the root's rotation. In an attachment the checks use the wearer's position and rotation, or the seat root's while the wearer sits.
* **collision settings**: `llCollisionFilter`, `llVolumeDetect`, `llCollisionSound`, `llAllowInventoryDrop`, `llSetRemoteScriptAccessPin`. Inspect `s.host.collisionFilter`, `volumeDetect`, `collisionSound`, `allowInventoryDrop`, and `remoteScriptAccessPin`. Tests raise collisions with `s.fire('collision_start', { num_detected: 1, detected: [{ key, name }] })`; filters apply to supplied detected entries, and volume detection belongs to the whole object: while it is on, only the root's scripts get `collision_start` and `collision_end`, and no script gets `collision`, so fire them at a root script; one fired at a child's script is dropped. It keeps the object phantom, and a prim unlinked from the object keeps it. No physics or overlap detection runs. Collision sounds store the sound's key, `NULL_KEY` for a name the prim doesn't hold, and the volume clamped to 0..1; `""` stores `NULL_KEY` at volume 0. `linkset.collide(struck, speed)` plays them for one object landing on another at `speed` m/s, and `linkset.collideWithLand(speed)` for an object landing on the ground. An impact plays once its speed times the thinnest side of either root prim reaches 1, which is 2 m/s for two 0.5 m boxes. Each object with a sound triggers it from its root at 0.75 times one volume: the falling object's root's, else the struck object's, else the falling object's child's. An object uses its root's setting once the root has called, else a child's sound, and a setting that holds `NULL_KEY` silences the impact. When neither object ever called, the falling object's root plays the sound of the two roots' materials at 0.75 times the speed times that thinnest side, or the struck object's root when a lone prim lands on a linkset; on land it plays a dirt sound whatever its material. Collision particles are not simulated. Inventory drops default to disabled; each prim has its own setting, changed by a script in that prim. Remote pins default to zero; setting one stores it and sleeps 0.2 seconds.
* **physics requests**: `llApplyImpulse`, `llApplyRotationalImpulse`, `llSetForce`, `llSetTorque`, `llSetForceAndTorque`, `llSetVelocity`, `llSetAngularVelocity`, `llPushObject`. Calls append `{ name, args }` to the caller's `prim.physics.requests`, preserving call order, vector magnitudes, target keys and local flags, even on nonphysical objects. They do not move objects or change read fixtures.
* **buoyancy and hover requests**: `llSetBuoyancy`, `llSetHoverHeight`, `llGroundRepel`, `llStopHover`. Calls append to the caller's `physics.requests`. Inspect `prim.buoyancy`, `prim.hover` and `prim.groundRepel` for the last requested values. A new request replaces that function's settings; `llStopHover` clears `hover` and leaves ground repel alone. Values retain the requested heights, tau and water argument, including negative and extreme inputs. These are capture records, preserved across script resets and copied independently into inventory snapshots. In Second Life, resetting the setter script cancels its effects; these records do not represent active simulator controllers. No buoyancy, hover or ground-repel motion runs.
* **vehicle requests**: `llSetVehicleType`, `llSetVehicleFlags`, `llRemoveVehicleFlags`, `llSetVehicleFloatParam`, `llSetVehicleVectorParam`, `llSetVehicleRotationParam`. Inspect `prim.vehicle.type`, `flags`, `params` by VEHICLE_* parameter ID, and the ordered `requests` history. Setting a type loads its full documented preset, including friction, motor directions and offset, all float parameters, reference frame and flags. Repeating a type replaces the settings. NONE clears the configuration. Undocumented type values are retained with an empty preset, and later parameter requests are still recorded. Flag calls add/remove bits. Float setters also accept linear/angular friction as a uniform vector; wrong parameter categories leave settings unchanged and emit the measured DEBUG_CHANNEL diagnostic when a vehicle type is set. Calls are recorded per caller even when nonphysical or disabled. Explicit parameter values retain requested magnitudes rather than simulator saturation. LSL has no vehicle parameter getter; exact preset values follow the Second Life wiki, including its unusual SLED hover efficiency 10; an in-world comparison differed from explicitly setting efficiency 1. Records survive resets and copy independently into inventory snapshots. No vehicle dynamics, energy use or active-controller lifecycle runs.
* **physics reads**: Set fields on the root's `physics` fixture to supply `llGetForce`, `llGetTorque`, `llGetVel`, `llGetAccel`, `llGetOmega`, `llGetMass`, `llGetMassMKS`, `llGetCenterOfMass` and `llGetEnergy`. Defaults describe a resting 0.5 m box: zero vectors, mass 1.25 lindograms, massMKS 125 kg, energy 1, center of mass at the current root region position. Null force and velocity fixtures preserve the existing rez-force and initial rez/sensor-velocity fallbacks. The mass fields are independent; Second Life normally returns kilograms at 100 times lindograms. Fixtures and request history survive script resets and copy with inventory snapshots. Supply force/torque read-back in the requested frame. Other shapes, linked physical centers, child-specific acceleration and energy depletion/recovery also need fixtures. No force integration, gravity, collision response, mass calculation, push-permission evaluation or energy simulation runs.
* **move and look targets**: `llMoveToTarget`, `llStopMoveToTarget`, `llLookAt`, `llRotLookAt`, `llStopLookAt`. `advanceTime` applies nominal exponential convergence to physical objects, using the requested tau or strength/damping. Coupled movement and positional look-at use a fixed simulation cadence, so timers and clock partitions do not change the result. Position changes feed `llTarget` events. Move requests wait while physics is off; both look functions snap immediately on nonphysical prims. `llLookAt` points +Z at the target and turns the prim about that axis as Second Life does. Child llLookAt callers must compensate for root rotation, matching the simulator convention. In a worn object a move target moves the standing wearer, not the object, and a seated wearer stays put; the targets of all the objects it wears pull together, averaged by 1 / tau, and when one of them stops, or the script holding it resets or is set not running, a wearer at rest holds still until something else moves it or a new target is set, while one on its way is taken on by the others; that script set running again pulls at once. A target that lifts a wearer more than 0.5 m above its floor holds it up, reading "Falling Down" with `AGENT_IN_AIR` even where a new target brings it lower; once the last target lets go, by a stop, a new target it ignores, a reset, its script set not running, its object detached or removed, the wearer falls and lands, and if it was still on its way up it rises on for a moment first; a target that acts again as it falls catches it. A held wearer's worn objects hear `moving_end` once it hangs within about 2 mm of the target. A wearer lifted more than 0.1 m and up to 0.5 m stands there and stays once let go, and one lifted 0.1 m or less settles back onto its floor. A flying wearer stays up, one that stops flying is held where it is, and a wearer a test placed in the air keeps its height unless the world has `placedAvatarsFall` or the pull carries it over a floor first. A sit the viewer walks a wearer to fails while a worn target pulls it. Look targets in a worn object turn the prim on its point, not the wearer. Every script in every object an avatar wears gets `moving_start` and `moving_end` when the avatar is moved, turned, teleported within its region or stands up, but not when it sits down; a teleport into another region raises none itself, and a worn move target keeps its region coordinates there. Moves over the measured 64 m limit or with tau below .044444 seconds cancel the previous move. Physical look-at strength must be at least .044444; damping is capped at 1. The initiating script owns stop/reset control; sibling scripts can retarget it without taking ownership. While the initiating script is stopped, its targets stop acting, including any target a sibling sets in that time; they act again once it is started. A script that crashed keeps its targets acting. Stops hold an object's current transform. State changes preserve requests; reset of the initiator clears them. Scripted inventory snapshots retain the region target on a fresh clock. Target data lives in `prims[0].targetMotion`. For objects, this kinematic model omits gravity, contacts, post-stop inertia, angular wobble, energy use and simulator frame drift; velocity/acceleration reads are not derived from it.
* **kinematic motion**: `llSetKeyframedMotion`, `llSetRegionPos`. Advance virtual time to interpolate translation and rotation through keyframes, with forward, loop, reverse and ping-pong playback, and play/pause/stop commands shared by the object's scripts. KFM requires a nonphysical linkset with a convex or no-physics prim. `llSetRegionPos` in a worn object returns `FALSE` and moves nothing. Region moves enforce coordinate and altitude limits, snap to the configured terrain, and have no forced delay. Every script in the object gets `moving_start` when keyframed motion starts or plays again, and `moving_end` when it finishes, pauses, stops or is cleared. An `llSetRegionPos` that moves the object gives `moving_start` and `moving_end` together; `llSetPos` gives neither, and a moving event that is still waiting is not raised again. A `moving_start` raised while a `moving_end` still waits takes that `moving_end` away. A prim linked into an object playing keyframed motion gets `moving_start` at the link. Switching physics on gives `moving_start`, and an object at rest `moving_end` 0.8 s later (0.73 to 0.82 s in-world for an object resting on a surface), or 0.9 s later the first time a new object is made physical, a Duplicate's copy included (0.86 to 0.97 s in-world); physics is not simulated, so `linkset.setVelocity(v)` stands in for a push, a fall or a stop: a physical object at rest gets `moving_start` when it gets a velocity, and `moving_end` 0.133 s after its velocity becomes zero or at once when its physics is switched off, which also sets its velocity to zero. `llApplyImpulse`, `llPushObject` and `llMoveToTarget` give a physical object at rest `moving_start`, and it ends when the test sets its velocity to zero. A script rezzes a physical object with `moving_start` after `on_rez` and `moving_end` 0.9 s later at rest (0.88 to 0.93 s in-world), and an object that is not physical with `moving_start` and `moving_end` unless its keyframed motion plays on; the viewer rezzes an object with neither, physical or not. A script in a handler gets a change in motion only when it wakes or the handler ends, and only if the object moves otherwise than it was last told, so a motion that starts and ends inside one sleep gives neither event. A script that starts, or is reset, in a moving object gets `moving_start` after its `state_entry`, and a script that hasn't started gets no moving events before then. A handler that starts a motion, spins (a mock's `ctx.busy(ms)`), and then sleeps past the motion's end gets both events, as in Second Life. Editing, duplicating or taking an object pauses its keyframed motion for 0.31 to 0.86 s in-world (rezless uses 0.4 s for an edit and 0.7 s for a Duplicate, Take or Take Copy); a script's `KFM_CMD_PAUSE` in that time doesn't stop it playing again, and `KFM_CMD_STOP` does unless a `KFM_CMD_PLAY` follows. A `KFM_CMD_PLAY` in that time plays the motion only as the viewer lets go. At a Take or Take Copy the object's scripts run that `moving_end` before the item is saved, and a handler still asleep then finishes in the object rezzed from the item. A script already asleep in a handler at a Take or Take Copy gets the `moving_end` in the rezzed object, after `on_rez`. A `KFM_CMD_PLAY` in that `moving_end` still leaves the item saved still, and an `llDie` in it leaves no item. Another avatar's Take Copy doesn't pause the motion, and the copy rezzes moving with `on_rez` only. An edit, a Duplicate (a shift-drag copy too), a Take or a Take Copy selects a physical object at rest or settling, which ends its settle with `moving_end`; when the viewer lets go, 0.4 s later for an edit and 0.7 s for the rest, it gets `moving_start` and `moving_end` 0.7 s after that. While the viewer holds it, `llApplyImpulse` and `llPushObject` do nothing to it, and `llMoveToTarget` waits for the release, where the object starts with no `moving_end` until the test stops it. An object on its way to a move target stops and starts the same way, its arrival left to the test, and one hanging at its target gets no event. A Duplicate's copy gets `moving_start` at once, `moving_end` 0.2 s later, and then the same start and end as the original, whatever settle the original had left. The copy has no move or look target, whatever targets the original holds, and switching it physical later doesn't move it to one. The copy keeps the motion paused until `KFM_CMD_PLAY`, with none of the moving events its scripts had waiting. Edit moves raise no moving events, though in-world 20 of 53 edit moves and turns of a box that was not physical gave `moving_start` and `moving_end` together, with no pattern by distance, direction or physics nearby. Simulator drift, parcel-entry restrictions and attachment motion are not simulated. Invalid requests leave existing motion unchanged; diagnostic text is not synthesized.
* **prim accessors** (alternative single-rule shortcuts that read/write the same backing store): `llSetPos`/`llGetPos`/`llGetLocalPos`/`llGetRootPosition`, `llSetRot`/`llSetLocalRot`/`llGetRot`/`llGetLocalRot`/`llGetRootRotation`, `llSetScale`/`llGetScale`/`llScaleByFactor`/`llGetMaxScaleFactor`/`llGetMinScaleFactor`, `llGetLinkNumberOfSides`, `llSetColor`/`llGetColor`/`llSetAlpha`/`llGetAlpha`, `llSetTexture`/`llGetTexture`/`llGetTextureOffset`/`llGetTextureScale`/`llGetTextureRot`/`llScaleTexture`/`llOffsetTexture`/`llRotateTexture`, `llSetLinkColor`/`llSetLinkAlpha`/`llSetLinkTexture`, `llSetTextureAnim`/`llSetLinkTextureAnim`/`llSetLinkTextureAnimOverrideMe`, `llSetRenderMaterial`/`llGetRenderMaterial`/`llSetLinkRenderMaterial`/`llIsLinkGLTFMaterial`/`llSetLinkGLTFOverrides`, `llSetStatus`/`llGetStatus`/`llSetLinkStatus`, `llSetClickAction`, `llTargetOmega`, `llSetPhysicsMaterial`/`llGetPhysicsMaterial`, `llPassCollisions`/`llPassTouches`, `llSitTarget`/`llLinkSitTarget`/`llAvatarOnSitTarget`/`llAvatarOnLinkSitTarget`/`llSetLinkSitFlags`/`llGetLinkSitFlags`.
* **scripted prim changes**: Colour and alpha setters raise `changed(CHANGED_COLOR)` in the target prim, including repeated values. Material IDs and `PRIM_GLTF_*` overrides raise `CHANGED_RENDER_MATERIAL` when their stored values change. `PRIM_TYPE` keeps each value inside Second Life's limits (a cut is at least 0.02 wide, hollow stops at 0.95, or 0.7 for a square hole in a round or triangular profile, and profile cuts and hollow move in steps of 0.00001, cut to those steps again when the object is rezzed from inventory) and counts faces as Second Life does. `PRIM_TYPE` changes raise `CHANGED_SHAPE` in the target prim; size changes raise `CHANGED_SCALE` in the root, while `llScaleByFactor` notifies every prim even at factor 1. Media setters raise `CHANGED_MEDIA` in the target prim, including repeated values; clearing absent media raises nothing. When no running script in the target child prim handles `changed`, the root prim's scripts get the event instead. A change made by a script call comes up a simulator frame after the call, so a link message the handler sends straight after it runs first, and a change made just before a state change runs in the new state. Colour, shape, scale, media, material and inventory changes made in one frame, a gift to a prim of the giver's own linkset among them, give one `changed` event with every bit; an allowed-drop gift followed by a prim change gives two. Pending setter events combine their bits, with at most two waiting per script across sleeps; stopped scripts receive none. Script texture writes, `PRIM_SLICE`, `llSetLinkGLTFOverrides`, inventory removals and allowed-drop toggles do not raise these events.

The full LSL constant surface (every `PRIM_*`, `STATUS_*`, `LINK_*`,
`INVENTORY_*`, `MASK_*`, `LINKSETDATA_*`, …) is re-exported from
`@rezless/vitest`, so tests can compare numeric returns against named
constants instead of magic numbers.

## SLua scripts

rezless also runs SLua scripts: Luau written against Second Life's `ll`,
`LLEvents` and `LLTimers` APIs. They run in SLua's own VM
([secondlife/slua](https://github.com/secondlife/slua), compiled to
WebAssembly and shipped in `@rezless/vm`), so the language behaves exactly as
it does in SLua, while `ll.*` calls reach the same rezless functions, mocks
and world fixtures LSL scripts use. The VM is built from SLua's `v0.710.12`
release, with Luau's flags left off. A region on the Aditi beta grid,
measured in November 2026, has that release's libraries and gave its
answers for the list, math and string helpers SLua runs itself. SLua's
`main` branch is different: it has an `integer` library and more in `math`
and `buffer`, which the region measured didn't have. Arithmetic on numbers,
vectors and quaternions, other than a power, turns a result below the smallest
normal value into zero, as Second Life's does:
`vector.magnitude(vector(1e-19, 0, 0))` is 0. Functions in the `math` library keep
such a result: `math.exp(-710)` is 4.47628623e-309.

```ts
const s = await loadScript('./greeter.luau') // .lua / .luau files load as SLua
// or: await loadScript({ source, language: 'slua' })
s.start() // runs the script from the top
s.fire('touch_start', { num_detected: 1, detected: [{ key: 'k', name: 'Alice' }] })
expect(s).toHaveSaid(0, 'Hello, Alice!')
```

* **Events**: `start()` runs the script's top level, which registers its
  handlers with `LLEvents`. `fire` takes the same payloads as for LSL. Touch,
  collision, sensor and damage handlers receive their `DetectedEvent` list.
  `LLTimers` and `ll.Sleep` run on the virtual clock. Handlers for events
  SLua doesn't deliver are refused, as in SLua. Removing the last handler for
  `linkset_data`, `link_message`, `touch_start`, `touch` or `touch_end`, with
  `LLEvents:off` or by a `LLEvents:once` handler running, drops those events
  already queued. When the dropped `touch_end` belongs to a click
  pressed while a handler was running, that click stays stuck: the script gets
  `touch` every frame until the avatar clicks again. `ll.GetTime`, `os.clock`
  and `LLTimers` share one clock, which restarts on a reset. A mock of
  `llGetTime` answers `ll.GetTime` and `llcompat.GetTime`, as it answers
  `llGetTime` in LSL; `os.clock` and `LLTimers` keep the script's
  clock. `LLTimers`
  sets the script's timer, which lags as `llSetTimerEvent`'s does, so a
  `timer` handler of your own can also see ticks that come before a
  callback is due and run none.
* **List functions**: SLua answers `ll.GetListLength`, `ll.DumpList2String`,
  the `ll.List2*` readers, `ll.GetListEntryType`, `ll.DeleteSubList`,
  `ll.ListInsertList` and `ll.ListReplaceList` (and their `llcompat`
  versions) itself, so these calls don't appear in the call log. Once a test
  mocks one, the mock answers it and the call is logged, as in LSL. Its
  `ctx.callOriginal` runs SLua's own function, which reads a whole number in
  a list as a float, as a direct call does.
* **`math.random`**: each copy of a script draws its own sequence, seeded
  from `randomSeed` (by default the prim's key and the script's name), and
  each reset or rez starts a new one. `math.randomseed` does nothing, as in
  Second Life.
* **Sleeps**: as in SLua, a sleeping call (`ll.Sleep`, or a function with a
  built-in delay) returns at once and the script sleeps at its next point
  where it can yield. That is usually right away, even inside coroutines. A
  sleep inside a metamethod waits for the next such point.
* **`ll` and `llcompat`**: `ll` uses SLua's native conventions. Indexes are
  1-based, and "not found" (-1) is `nil`, except that
  `ll.FindNotecardTextSync` counts its start from 0, as in Second Life (the
  lines and columns it returns are 1-based). Boolean-like integers are booleans.
  Keys are `uuid`s and lists are tables. `llcompat` keeps LSL's values.
  The call log (`s.calls`, `s.callsOf`) holds the arguments as the script
  passed them, so `ll.GetNotecardLine("n", 1)` logs `["n", 1]`, while a mock
  gets LSL's 0-based index, `0`, so one mock serves both languages.
  Too few arguments raise `Fewer arguments than expected, 1 < 2`, before
  any argument's type is looked at, and extra arguments are ignored. That
  held for every function measured. Wrong-typed arguments raise SLua's errors.
  String parameters
  take strings and `uuid`s (read as their text), but not numbers:
  `ll.OwnerSay(5)` raises `string expected, got number`. Second Life did
  this for every function measured, whether SLua's type definitions write
  the parameter `string | uuid` or `string`. `integer`s are refused as
  well. Three functions that are SLua's own code differ, as
  measured: `ll.ToUpper` and `ll.ToLower` take a number but not a `uuid`,
  and `ll.DumpList2String`'s separator takes neither. In a list, a `uuid`
  or a number is not read as a string where that was measured:
  `ll.Dialog` reports such a button list as LSL does, and
  `ll.ParseString2List` ignores one among its separators and spacers.
  Numeric strings are accepted as numbers. An integer parameter takes a
  boolean as 1 or 0, except a 1-based index in `ll`; float, string, key,
  vector and rotation parameters refuse one, again for every function
  measured.
  In a list, a whole Lua number that fits an LSL integer is sent as an
  integer and any other number as a float, so `ll.List2CSV({1, 1.5})` is
  `1, 1.500000` and a whole number works as a JSON specifier. `ll.ListSort`,
  `ll.ListSortStrided`, `ll.ListFindList`, `ll.ListFindListNext`,
  `ll.ListFindStrided`, `ll.ListStatistics`, `ll.ListRandomize` and
  `ll.List2ListStrided` still read every Lua number as a 32-bit float, so `ll.ListSort` orders whole and fractional numbers
  together, where LSL sorts each type on its own. A boolean in a list is
  sent as 1 or 0, but `ll.ListFindList` only matches it with another
  boolean and `ll.ListSort` orders booleans among themselves.
  A list argument that isn't a table raises `expected a table`, and one
  holding anything LSL lists can't hold raises `Don't know how to decode
  this`, or `Can't have undefined in an argument` for a `nil` in the
  middle.
  `ll.GetTexture` returns a `uuid` when the face holds a texture by key,
  and the item's name as a string when the prim holds the texture as an
  item, even if that name reads like a key. The other functions measured
  that return a name or a key are as LSL types them.
* **List results**: some entries of a list result are not what LSL's types
  say. These were measured entry by entry:
  * Booleans from `ll`, numbers from `llcompat`:
    `PRIM_PHYSICS`, `PRIM_PHANTOM`, `PRIM_TEMP_ON_REZ`, `PRIM_FULLBRIGHT`,
    `PRIM_ALLOW_UNSIT`, `PRIM_SCRIPTED_SIT_ONLY`, the first value of
    `PRIM_FLEXIBLE`, `PRIM_POINT_LIGHT`, `PRIM_SIT_TARGET` and
    `PRIM_REFLECTION_PROBE`, and the double-sided flag of
    `PRIM_GLTF_BASE_COLOR`; `OBJECT_PHYSICS`, `OBJECT_PHANTOM`,
    `OBJECT_TEMP_ON_REZ`, `OBJECT_TEMP_ATTACHED`, `OBJECT_LOCKED` and
    `OBJECT_VOLUME_DETECT`; `PARCEL_DETAILS_SEE_AVATARS` and
    `PARCEL_DETAILS_SCRIPT_DANGER`; the seven on/off prim media settings;
    `SKY_TEXTURE_DEFAULTS`, `WATER_TEXTURE_DEFAULTS` and the on/off value
    of `SKY_CLOUDS`, `SKY_MOON` and `SKY_SUN`. Every other entry measured
    is a number, such as `PRIM_SIT_FLAGS`, `PRIM_BUMP_SHINY` and
    `OBJECT_SELECT_COUNT`.
  * `uuid`s from both `ll` and `llcompat`: the texture of `PRIM_TEXTURE`,
    `PRIM_NORMAL`, `PRIM_SPECULAR`, a sculpt's map in `PRIM_TYPE` and the
    `PRIM_GLTF_*` rules, and `PRIM_RENDER_MATERIAL`. When the prim holds
    the asset as an item, the entry is the item's name as a string, except
    in the `PRIM_GLTF_*` rules, which give the key. An unset `PRIM_GLTF_*`
    texture is `""`.

  A boolean entry stays a boolean when it goes back into a list function:
  `ll.ListFindList` finds it with `false`, not with `0`.
* **Integer arguments out of range**: an integer parameter cuts a Lua
  number to a whole 64-bit number and keeps its low 32 bits, so
  `ll.IntegerToBase64(2^32 + 5)` encodes 5. A number that doesn't fit 64
  bits (`1e20`, infinity, NaN) is 0. A 1-based index in `ll` from 2^31 up,
  or below -2^31, is read as the lowest integer, which is before the start
  of any string or list: `ll.InsertString("abc", 2^31, "x")` is `"xabc"`,
  and `ll.ListFindStrided` with such a start finds nothing. The functions
  SLua runs itself (`ll.GetSubString`, `ll.List2String`, …) do their own
  conversion and are not changed.
* **Error positions**: every script's chunk is called `lua_script`, as in
  Second Life, whatever file the test loaded. A message caught by `pcall`
  reads `lua_script:12: …`, and `debug.info` and `debug.traceback` say the
  same. A compile error still names the file, since a script never sees
  its own.
* **Integers**: there is no `integer` library, so `integer.create(7)` fails
  with `attempt to index nil with 'create'`. `ll.GetListEntryType` (and
  `llcompat.GetListEntryType`) returns an `integer`, not a number. Every
  other function measured returns numbers unless it is handed an `integer`.
  An `integer` never equals a number, so write
  `tonumber(ll.GetListEntryType(list, i)) == TYPE_FLOAT`. It can't be
  compared with `<` to a number or concatenated, indexing a list with one
  gives `nil`, and an `integer` 0 counts as false. Arithmetic with a number gives a number.
  In a list it is an LSL integer. The functions SLua runs itself don't take
  a boolean as a list value: `ll.DumpList2String({true}, ",")` raises
  `non-LSL value in list`, `ll.List2String({true}, 1)` is `""` and
  `ll.List2Float({true}, 1)` is 0.
* **What runs where**: list and math helpers that SLua implements itself
  (`ll.List2String`, `ll.DumpList2String`, `ll.Abs`, …) run in the VM.
  Everything else reaches rezless and can be mocked with
  `s.mock('llName', …)`.
* **Crashes and resets**: a run-time error crashes the script as in LSL. The
  prim says the same first line on `DEBUG_CHANNEL`, then `runtime error`
  (`Unknown runtime error` when the error value is not a string or a number,
  `not enough memory` when memory runs out, but not for a script's own
  `error("not enough memory")`, `Too Many Listens` for the 66th
  listen, which `pcall` can't catch). The call that ran it throws the Lua message,
  unless a mock raised the error with `ScriptError`.
  The owner's chat (`s.chat`) shows the Lua message and its traceback in
  place of `runtime error` and `not enough memory`, cut so that the prim's
  name and the text come to 1151 bytes. Scripts listening on
  `DEBUG_CHANNEL` hear the short text.
  `ll.ResetScript` starts a fresh VM and runs the script again. `pcall`
  can't catch `ll.ResetScript` or an exception a mock throws that isn't a
  `ScriptError`. `ll.Die` in a rezzed object
  returns, and the script stops at its next `ll` call (which still runs),
  as LSL scripts do in rezless. In a worn object it does nothing.
* **Environment**: scripts get the libraries SLua's host gives them. There
  is no `getfenv`, `setfenv` or `ares`. `gcinfo()` reports the script's own
  memory. `coroutine.running()` is `nil` at the top level, in a handler and
  in a timer callback, and the coroutine inside one. A `coroutine.yield()`
  outside any coroutine carries on at once and returns nothing, except in
  a metamethod or an `xpcall` handler, where it is an error.
* **Memory**: SLua scripts get 128 KiB, counting what running handlers
  hold. With `memoryLimit: true` the VM enforces it, and a script that goes
  past it fails with `not enough memory`, which `pcall` can catch. A
  runaway recursion ends this way, not in a stack overflow. The stack a
  handler grew is given back when the handler ends. A script whose code
  alone takes all 128 KiB fails as it starts, before any of it runs. `ll.GetUsedMemory`, `ll.GetFreeMemory`, and
  `ll.ScriptProfiler` with `ll.GetSPMaxMemory` all read the VM's own count.
  `llcompat.SetMemoryLimit` takes a limit from what the script uses up to
  131072, and with `memoryLimit: true` the VM enforces the new limit.
* **Test helpers**: `s.global(name)` and `s.setGlobal(name, value)` read and
  write Lua globals (not locals). Each `print()` is recorded in both
  `s.printed` and `s.chat`: `s.printed` holds its full text only, and
  `s.chat` holds the owner-say with its time, cut to 1024 bytes. Read one of them, not both, or every print
  counts twice. `s.language` is `'slua'`.
* **Mixed objects**: `loadLinkset` takes `.luau` scripts next to `.lsl` ones,
  and they talk through link messages, chat and the rest as usual.
* **Coverage**: the reporters cover SLua scripts too.
  * Statements.
  * Branches: `if`/`elseif`, `while`, `repeat`, numeric and generic `for`,
    `and`/`or`, and if-expressions. A `for` loop's two outcomes are "another
    iteration" and "ran out" (leaving by `break` or `return` counts as
    neither). A `repeat` loop's are its `until` condition's, so "true" is
    the loop ending.
  * Functions: event handlers are named after their event.
  * Coverage adds its counters to the script as the globals `__rz_s`,
    `__rz_b` and `__rz_f`, and only when coverage is on. Memory use is
    unaffected.

Not modelled yet:

* `ll.GetUsedMemory()` reads 71 bytes more than in Second Life from the
  start of a script.
* A script's globals table starts with two entries, where Second Life's
  starts with four, so new globals grow it at different points.
* A string that isn't a valid UUID becomes `nil` where SLua wants a `uuid`.
  So a mock or fixture key like `'k1'` arrives as `nil`, as an invalid key
  would in SLua.
* Mocks of functions SLua implements itself (see above) are never called.
* `s.global(name)` reads a table as a list of its LSL values, skipping
  nested tables and functions. It can't read a function.

`scripts/build-slua-wasm.sh` rebuilds `packages/vm/wasm/slua.wasm` from SLua's
source at that release, with the case tables `pnpm gen:case` writes in place of
SLua's own. It needs Emscripten and CMake.

## Coverage

`@rezless/vitest` ships an LSL coverage collector that tracks four kinds of
coverage per script: **statement**, **branch** (if / while / for / do-while
arms), **function** (user functions and event handlers), and **state**
("did we ever enter `state idle`?"). Off by default; opt in once in your
`vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'
import { LslCoverageReporter } from '@rezless/vitest/reporter'

export default defineConfig({
  test: {
    reporters: ['default', new LslCoverageReporter()],
    coverage: {
      // your @vitest/coverage-v8 config (provider, include, exclude, ...)
    },
  },
})
```

The reporter is dormant during plain `vitest run`. When you invoke
`vitest run --coverage`, both pipelines fire:

- JS coverage from `@vitest/coverage-v8` lands at `coverage/`.
- LSL coverage lands at `coverage/lsl/`, and SLua coverage at
  `coverage/slua/`, so each can be its own component in a coverage service.
  Each holds:
  - `lcov.info` — opens in VS Code Coverage Gutters / Codecov / Coveralls
  - `coverage-final.json` — Istanbul-shaped, mergeable with JS coverage
  - `html/index.html` — browseable per-file source view with line annotations
- A per-file pass/total table on stdout, one per language: "LSL coverage" and
  "SLua coverage". SLua has no states, so its table has no States column.
- `LslCoverageReporter`'s `outputDir` and `sluaOutputDir` options, and
  `rezless-coverage`'s `-o` and `--slua-output` flags, move them.

Two alternative activation paths:

```ts
// Per-test, programmatic — useful for in-test assertions.
const s = await loadScript({ source, filename, coverage: true })
s.start()
expect(s.coverage!.functions.find((f) => f.name === 'bump')!.hits).toBeGreaterThan(0)
```

Without the reporter installed, the env var collects and the CLI renders.
Add the setup file that saves each test file's coverage for the CLI:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    setupFiles: ['@rezless/vitest/coverage-setup'],
  },
})
```

```sh
LSL_COVERAGE=1 pnpm test
pnpm exec rezless-coverage
```

The setup file writes nothing in a run without `LSL_COVERAGE=1`, so it can
stay in the config. `LslCoverageReporter` adds it by itself.

By default, reports for synthetic filenames (`<inline>`, names without a
path separator, paths that don't exist on disk) are omitted — they're
almost always throwaway test fixtures. Pass `--include-fixtures` to the
CLI, or `{ includeFixtures: true }` to the reporter, to keep them.

To test a setting at the top of a script, load a copy with that line
changed and pass `coverageAs` with the original file's path. The copy's
coverage then counts toward the original file, line by line: the first branch
on a line counts toward the original's first branch on that line, and so on.
A copy with a different number of lines keeps its own report, and rezless
warns once, naming both files:

```ts
const source = (await readFile('scripts/lamp.lsl', 'utf8')).replace('integer USES_PROPS = FALSE;', 'integer USES_PROPS = TRUE;')
const s = await loadScript({ source, coverageAs: 'scripts/lamp.lsl' })
```

`loadLinkset` and `addScript` take `coverageAs` on each script too.

`examples/coverage/` has a runnable demo.

## Examples

`examples/` ships working scripts with tests:

* **hello** — minimal `state_entry { llSay(...) }` + matchers.
* **greeter** — touch + name greeting + state transition + reminder timer.
* **slua-greeter** — the greeter as an SLua script: an `LLEvents` touch
  handler and an `LLTimers` reminder that is replaced on each touch.
* **slua-menu** — the menu in SLua: a `listen` handler, `ll.Dialog`, and an
  `LLTimers` timeout that closes the menu.
* **slua-multi-script** — an SLua counter in the root prim driving an LSL
  display in a child prim with link messages.
* **slua-settings** — owner-only chat commands that keep settings as JSON
  (`lljson`) in linkset data, so they survive `ll.ResetScript`.
* **slua-coverage** — statement, branch (per `and`/`or` term) and function
  coverage of a `.luau` script.
* **long-press** — a lamp that tells a short tap from a long press with `linkset.touch`'s `hold`.
* **keypad** — a door keypad that reads which key was clicked from `llDetectedTouchST`.
* **menu** — a lamp with a colour menu, answered with `s.answerDialog`.
* **remote** — owner-only listen on a custom channel + command dispatch.
* **fetcher** — `llHTTPRequest` + `http_response` + status handling.
* **nametag** — `llRequestAgentData` + `dataserver` + floating text.
* **mocking** — patterns for `script.mock(...)`: pinning a real built-in
  to a deterministic value, providing custom logic for an unimplemented
  function, observing call args via the call log, and stateful mocks
  that aggregate across multiple events.
* **scoreboard** — Linkset Data: per-name counters, regex key lookup
  via `llLinksetDataFindKeys`, `linkset_data` event handling, and
  state that survives `llResetScript`.
* **multi-script** — two scripts in different prims of the same linkset:
  a counter in the root prim drives a display in a child prim via
  `llMessageLinked`, and a third script writing the same LSD key
  refreshes the display via the broadcast `linkset_data` event.
  Wired up with `loadLinkset({ prims: [...] })`.
* **coverage** — opt-in coverage tracking: a small voter script
  exercising statement / branch / function / state coverage with
  in-test assertions on `script.coverage`.
* **json** — JSON config blob with nested paths: `set theme.color red`
  / `get theme.color` / `keys` commands, persisted to Linkset Data so
  the document survives `llResetScript`. Exercises all five JSON
  builtins, nested-object force-fit on `llJsonSetValue`, and the
  bare-word/sentinel round-trip on `llJsonGetValue`.

## License

The rezless project is licensed under the **MIT License** —
see [`LICENSE`](LICENSE).

LSL function/event/constant signatures come from Linden Lab's official
[secondlife/lsl-definitions](https://github.com/secondlife/lsl-definitions),
vendored at `vendor/lsl_definitions.yaml` and licensed under the **MIT
License**; see [`NOTICE`](NOTICE) for the full attribution.

### Received local chat and emotes

`fixture.receivedChat` and `receivedChatLog(avatar)` return frozen per-avatar
snapshots of displayed local chat. Each record includes `text`, chat `type`, and a
copied `speaker` with `key`, `name`, `owner`, and `source` (`avatar` or `object`).
Object whisper, say, shout, owner chat and avatar-directed region chat reach the
record through their delivery routes. `world.sendAvatarChat` records nearby avatar
speech, including the speaker's own view. Private channels and IMs are excluded.
Script listens and original send-action records retain their simulator text.

`recvchat` and `recvemote` accept speaker UUID exceptions. Ordinary exceptions may
come from another issuer; `_sec` global locks and `permissive=n` require each
restricting issuer's own exception. `recvchatfrom:<uuid>` and
`recvemotefrom:<uuid>` independently deny that speaker. Add/remove aliases and clear
update subsequent deliveries; existing snapshots remain unchanged.

With the default OOC and ellipsis settings, restricted speech becomes `...` and
restricted emotes become `/me ...`. Firestorm RLVa 2.4.2 leaves emotes unchanged
under `recvchat`, exempts self chat and owner chat, and matches targeted rules
against the speaker UUID. Kokua RLV 2.09.35.00 shortens emotes under `recvchat`,
filters self chat and unattached owner chat, and also matches targeted rules
against object owner UUIDs. Kokua replaces text from an embedded `/me` onward
under `recvemote`; Firestorm requires a leading emote. Both exempt owned
attachments and direct region chat, and consume owner commands. Firestorm also
supports `_sec` aliases for the targeted rules; Kokua leaves those unsupported.
Alternate OOC/ellipsis settings, emote extensions and object-to-avatar name
impersonation are outside this fixture.


`fixture.receivedIM` and `receivedIMLog(avatar)` expose frozen snapshots of IMs
with the same copied `speaker` identity as received chat, `text`, and `type: 'im'`.
`llInstantMessage` delivers object IMs to matching avatars anywhere in the World,
using the builtin's truncated text and preserving the script's send record.
Object IMs bypass `recvim` and `recvimfrom` in both profiles.

`world.sendAvatarIM(sender, recipientKey, text)` delivers online one-to-one
avatar IMs independently of sender-side restrictions. `recvim` has sender UUID
exceptions; `recvim_sec` and `permissive=n` require issuer-scoped exceptions.
`recvimfrom:<uuid>` independently denies the sender. Kokua displays `...` for
restricted avatar IMs; Firestorm displays `*** IM blocked by your viewer`.
Firestorm also supports `recvimfrom_sec`: each secure issuer must list the sender;
`permissive=n` requires every targeted issuer to list it. Kokua leaves that alias
inspectably unsupported. Add/remove aliases and clear affect later deliveries.
Distance options, group IMs, offline messages, privileged senders, automatic
replies, custom viewer strings, name/location censoring and mute settings are
outside this delivery contract.

### Avatar gesture actions

`world.playAvatarGesture(avatar, { id, chat })` plays a prepared gesture;
paired fixtures expose `playGesture`, and `gestureActions` or
`avatarGestureLog(avatar)` return immutable outcome records. Optional `chat`
contains `{ channel, message }` steps after channel parsing. Both Kokua RLV
2.09.35.00 and Firestorm RLVa 2.4.2 enforce no-option
`@sendgesture=n|add|y|rem` per issuer. A blocked gesture records `blocked` with
reason `sendgesture` and emits no chat. Allowed gestures record `played` even
when a chat restriction filters or blocks an individual chat step. Each step
uses normal avatar chat volume and the existing sendchat, volume, redirection,
channel and receive rules; its chat action is included in the gesture record.

Gesture IDs identify fixture actions. Asset loading, chat-trigger expansion,
animations, sounds and timed steps are external. Option, query and force forms
remain unsupported. RLVa `getcommand` discovers the supported add form.

```ts
const action = fixture.playGesture({
  id: 'wave',
  chat: [{ channel: 0, message: '/me waves.' }],
})
expect(action.status).toBe('played')
expect(action.chat[0]?.deliveredMessage).toBe('/me waves.')
```

### Sending avatar IMs

`fixture.sendIM(recipientKey, text)` and
`world.attemptAvatarIM(sender, recipientKey, text)` apply sender restrictions.
`fixture.imActions` and `avatarIMLog(sender)` expose frozen action snapshots with
`recipient`, original `message`, `status` (`sent`, `blocked`, or `unsupported`),
`reason`, deciding `restrictions`, and `deliveredMessage` when text was delivered.
The recipient must be another avatar in the World. Invalid, unknown, self and
null recipients report unsupported. The lower-level `world.sendAvatarIM` remains
a delivery method independent of sender restrictions.

`sendim` and `startim` accept recipient UUID exceptions. Ordinary exceptions may
come from any issuer; global `_sec` locks and `permissive=n` require each
restricting issuer's own exception. `sendimto:<uuid>` and `startimto:<uuid>` deny
the recipient independently of global grants. Firestorm RLVa 2.4.2 also supports
`sendimto_sec` and `startimto_sec`: each secure issuer must list the recipient;
`permissive=n` extends this to all targeted issuers. Kokua RLV 2.09.35.00 leaves
these targeted secure aliases inspectably unsupported.

Start restrictions block new conversations without delivery. Outgoing and incoming
avatar IMs open a conversation; later sends in that conversation bypass start
restrictions. Send restrictions still apply and replace text with
`*** IM blocked by sender's viewer` in both profiles. Such actions report `blocked`
and retain the replacement in `deliveredMessage`. Delivered text then passes
through the recipient's `recvim` rules and lands in its received-IM record.
Add/remove aliases and clear affect subsequent attempts without changing snapshots.
Distance options, group/offline IMs, closing sessions, long-message
truncation/splitting, automatic replies and custom viewer strings are outside
this action contract.

### Recursive force wear and folder removal

`attachall`, `attachallover` and `attachalloverorreplace` include visible
subfolders, and accept the `addoutfitall` and `addoutfitallover` aliases.
Kokua also implements `addoutfitalloverorreplace`; RLVa leaves it unsupported.
`detachall` removes attachments and clothing recursively. `remoutfit:<folder>`
uses the direct folder removal rules, including clothing and folded objects.
Bodyparts stay worn during removal. Frozen `wearResults` and `removeResults`
record each selected item's outcome, including layer and attachment lock denials.
Clothing wear reports `worn`; attachment wear reports `attached`.

Kokua wear skips hidden descendants except single no-mod objects in point-named
folders. Its recursive removal includes hidden descendants. RLVa skips hidden
trees except effective folded children, which do not expose ordinary descendants.
Folded clothing contributes on wear when strippable, but not on removal.
A folder's `+` prefix requests add. Kokua evaluates each folder separately;
RLVa descendants inherit the containing folder's action. RLVa replacement keeps
all accepted clothing of a layer by adding after the first item; Kokua replaces
the top item sequentially. Kokua checks replacement removal before the add
lock, so a denied add can still remove an unprotected top item. A removal lock
retains that occupant but permits adding the new clothing. RLVa denies replacement
when an occupied layer is removal-locked. Replacement preserves clothing protected by profile-specific
nostrip names for ordinary clothing. RLVa physics has one slot: add replaces its
occupant unless layer removal is locked, including automatic replacement of
nostrip physics. Kokua permits multiple physics items. Layer and attachment locks
constrain every form. Both profiles limit clothing to 60 items. At capacity the
appearance manager can replace an unlocked top item. Kokua preserves nostrip
clothing during this fallback; RLVa automatically replaces it. If no slot can be freed the result reports a clothing-capacity denial.

Folder options select one path. Kokua strips a pipe annotation from each path
component, so `Base|33/Child|30` selects `Base/Child`. RLVa resolves the literal
option. Neither profile interprets pipes or semicolons as multiple folder paths.
Gestures and environment settings remain outside these force-wear fixtures.

Direct `attach`, `attachover` and `attachoverorreplace` also wear clothing.
Both profiles replace shape, skin, hair and eyes in their single slots, even
for add forms, subject to layer locks. Removal leaves these bodyparts worn.

Seed an item link with `{ id, parentId, name, kind: 'item', linkTargetId }`.
The target supplies the type, name, permissions and object definition. Worn
wearable IDs and attachment mappings use the target ID; per-item command results
use the selected link ID. Duplicate links do not duplicate worn occupancy.
Broken targets and links to links stay inspectably unsupported.

Kokua clothing force wear checks the target folder; linked object additions
check the link folder. RLVa add checks use the link folder. RLVa attachment
points prefer the target's item/folder point and then the link's containing
folder; the link alias never supplies a point. Folder occupancy replies count
item links using target occupancy. Layer, attachment, folder and shared-wear
locks remain effective. RLVa removal checks the target folder and all shared
item-link folders, so another locked link can protect the same worn target.

RLVa discovers folder links throughout the selected subtree, including ordinary
children during direct wear and hidden descendants. It follows each link for one
target level, including eligible folded children. Ordinary target descendants, further folder links, hidden targets,
`outfitFolder: true` categories and targets within the selected subtree are
excluded. Kokua keeps folder links inspectably unsupported. Folder-link
occupancy queries and live inventory fetching remain outside this fixture.

`attachthis` and its `over`, `overorreplace` and recursive `attachallthis` forms
select shared folders from the issuing attachment, a named attachment point,
a clothing layer or a worn object UUID. `detachthis` and `detachallthis` remove
the selected folder contents. Point and layer selectors include every worn item.
Existing wear, removal, lock and folder-prefix rules apply. The `addoutfitthis`
and `addoutfitallthis` aliases follow the same behavior; their `overorreplace`
variants are available only in Kokua. Kokua resolves child prims to their root;
RLVa child prims have no inventory item identity and select no folder.



### RLV/RLVa avatar touch

Use `fixture.touch(prim, { face, hold, offset })` or
`world.attemptAvatarTouch(avatar, prim, options)` for avatar-initiated touches.
`offset` is a global-axis displacement from the clicked prim's center to the picked
point. The action records the distance, status, denial reason and contributing
restrictions. `fixture.touchActions` retains immutable attempts.
`checkAvatarTouch(world, avatar, prim, options)` checks permission without delivering
events. An allowed action calls `Linkset.touch`, including ordinary touch passing,
face detection and hold timing. A blocked action delivers no touch events.
Direct `Linkset.touch` remains a simulator event fixture.

Both profiles enforce `fartouch`/`touchfar`, `touchall`, `touchworld`, `touchattach`,
`touchattachself`, `touchattachother` and `touchhud`. Distance defaults to 1.5 metres;
the minimum active option wins, and the comparisons include equality. Distance uses the
clicked child prim rather than the linkset root. UUID exceptions use the root.
HUDs bypass `touchall`, attachment locks and distance limits.

`touchthis:<root-uuid>=n` denies touches anywhere in that linkset, including HUDs.
A child UUID does not lock its parent. Other touch exceptions and `permissive=n`
do not override this denial. `touchme=n` overrides every touch restriction,
including `touchthis`, for the issuing object. Kokua requires the root prim to issue
it; Firestorm accepts a grant from any prim in the target linkset. The grant never
allows unrelated targets. Both commands support add/remove aliases and issuer-scoped
clear. Bare `touchthis`, `touchme` options and secure variants remain unsupported.


Kokua RLV 2.09.35.00 checks distance only for world objects. Invalid distance text
becomes zero, and negative limits block even zero-distance world touches.
`touchworld` and `touchhud` support root UUID exceptions, `_sec` forms and
`permissive=n` issuer scoping. Attachment locks accept no object exceptions;
`touchattachother:<avatar-uuid>` denies that wearer's attachments.
The named game HUD login exemption is outside this fixture.

Firestorm RLVa 2.4.2 uses object ownership for self attachment checks and also checks
distance for other avatars' attachments. It squares
the radius, so negative options behave like their magnitude. Invalid or out-of-range
numeric options remain unsupported. The squared radius uses float32 precision while
the squared distance uses double precision. A 0.7-metre option can therefore block
a target at 0.7 metres. `touchattach:<root-uuid>` allows an attachment
under both general and self/other locks; a wearer UUID allows that avatar's attachments.
`touchattachother:<avatar-uuid>` still denies that wearer. World, HUD and attachment
exceptions remain permissive under `permissive=n`; touch `_sec` forms remain unsupported.

### Shared and unshared user wear locks

`sharedwear`, `unsharedwear`, `sharedunwear` and `unsharedunwear` enforce
no-option add/remove restrictions on `attemptWearable(itemId, wear)`,
`attemptViewerAttach` and `attemptViewerDetach`. The shared root and every
hidden or ordinary descendant count as shared; a folder merely named `#RLV`
outside the configured root does not. Without a shared root, existing folders
are unshared. Attachment classification uses the seeded item-to-root mapping.
Missing mappings and missing containing folders give this family no item to lock.
Replacement checks the incoming item and every occupant before detaching any.
Point and clothing layer restrictions remain effective alongside these locks.

Firestorm RLVa 2.4.2 uses the effective folded containing folder. Its unshared
lock grants access to the shared subtree: an earlier grant suppresses later
shared denials from the same issuer, while another issuer's denial still blocks.
Kokua RLV 2.09.35.00 checks shared and unshared locks independently using the
actual parent folder. Remove aliases and clear affect subsequent actions without
changing previous inventory snapshots. Item-link clothing actions use the same
locks; force actions follow the folder-wear contract. Recently received-item
exemptions and startup appearance recovery are outside this contract.

### Forced location landing

Force `tpto` applies the destination parcel's `tpRouting`: `0` blocks, `1`
uses `landingPoint` if set, and `2` allows anywhere. The default is `1`;
an absent or zero landing point leaves the requested location intact.
`landingPoint` is region-local and `landingLookAt` supplies the arrival facing,
overriding a command angle when routing uses that point. Anywhere routing ignores
both landing fields. Parcel owners and the region's `estateManagers` list,
which includes the estate owner, bypass parcel routing.

Blocked destinations divert to the nearest available location within the region,
using the effective policy of overlapping rectangular parcels. Land without a
parcel fixture is available. Equal-distance destinations use increasing x then y
order. A diverted destination can itself route to a landing point. With no
available location, the command refuses without standing or moving attachments.
Viewer restrictions still check the requested destination before routing.

After routing, the region's bilinear `ground` grid sets a minimum height with
0.975 m of settled clearance. This fixed clearance represents the fixture's
settled avatar centre; it does not simulate avatar shapes or falling. Requested
heights above that minimum remain intact. Command records retain the requested
coordinates and the final result separately. Worn objects receive normal teleport
and region events at the final destination. Telehubs, collision geometry and
camera pose are outside this contract. Explicit map, landmark and offer actions
keep their separate destination contracts.

### Avatar teleport offers

`world.offerTeleport(sender, recipient, destination)` delivers an offer with resolved
global coordinates. `world.respondTeleportOffer(recipient, offer, 'accept' | 'decline')`
consumes a pending offer once. `teleportOfferLog(avatar)` returns frozen receipt and
response snapshots, including the sender, destination, outcome and deciding locks.
Paired fixtures expose `receiveTeleportOffer`, `respondTeleportOffer` and `teleportOffers`.

Both profiles check `tplure` and seated `unsit` before `accepttp` automatic acceptance.
UUID options on `tplure` allow that sender; UUID options on `accepttp` auto-accept only
that sender. `tplure_sec` and `permissive=n` require exceptions from each restricting
issuer. Firestorm RLVa 2.4.2 also supports `accepttp_sec`; Kokua RLV 2.09.35.00 leaves
it inspectably unsupported. Remove aliases and clear affect subsequent offers.
Pending callbacks retain their receipt-time permission and do not recheck later locks.
Map and landmark locks do not block offers. Accepted offers use normal avatar
teleport movement and attachment events without granting script permissions.
Maturity, mute, busy and friend preferences, administrator offers and simulator
landing adjustments are outside this fixture.


### Avatar teleport requests

`world.requestTeleport(requester, recipient)` asks the recipient to send an offer
back to the requester. `world.respondTeleportRequest(recipient, request, 'accept' | 'decline')`
consumes a pending request once. `teleportRequestLog(avatar)` returns frozen receipt
and response snapshots. Paired fixtures expose `receiveTeleportRequest`,
`respondTeleportRequest` and `teleportRequests`.

Both profiles enforce `tprequest` before `accepttprequest` automatic acceptance.
UUID options on `tprequest` allow that requester; UUID options on `accepttprequest`
auto-accept only that requester. `tprequest_sec` and `permissive=n` require exceptions
from every restricting issuer. Firestorm RLVa 2.4.2 supports `accepttprequest_sec`;
Kokua RLV 2.09.35.00 leaves it inspectably unsupported. Remove aliases and clear
affect subsequent requests. Pending callbacks do not recheck later locks.

Acceptance records the resulting ordinary offer in `request.offer` and in the
requester's offer history. Its destination is the host's global position when
responding. The host stays put; the requester travels only when its own offer
policy or manual response accepts that offer. A blocked offer still leaves the
request accepted. Host `unsit`, `tplure`, map and landmark locks do not block requests.
Maturity, mute, busy and friend preferences, outgoing message filtering and
simulator landing adjustments are outside this fixture.


### Folder wear and removal locks

`attachthis`, `attachallthis`, `detachthis` and `detachallthis` accept add/remove
restrictions independently of their force forms. `this` locks one folder;
`allthis` includes its descendants. Their `_except` forms grant a path for the
same issuer. A second issuer's denial still blocks the action. Locks constrain
explicit user clothing and mapped attachment actions, force wear/removal and
replacement occupants. Simulator fixture mutations remain unrestricted.

RLVa resolves an omitted option from the issuing root attachment, or selects
folders containing items currently worn on a named point or clothing layer.
Kokua no-option attach locks have no folder effect; no-option detach locks use
the issuing attachment's folder. Kokua point and layer locks inspect eligible
folder contents. Both profiles accept shared paths using their folder lookup
rules. RLVa exceptions require an existing shared path; UUID, point, layer and
empty exception options stay unsupported. Folded items use the containing folder.

Exceptions grant only their issuer's locks. Kokua direct denials override grants
at the same folder. RLVa processes same-folder grants and denials in insertion
order; a grant encountered before a denial skips that issuer. A descendant grant
exempts the matching node or subtree from an ancestor subtree denial.

Kokua clothing replacement removes an eligible top item before checking the
incoming folder lock. Force bodypart replacement checks layer locks rather than
folder locks. RLVa checks the incoming folder before changing any occupant.

### RLV/RLVa debug settings

`viewer.debugSettings` configures initial effective `avatarSex`,
`renderResolutionDivisor`, `aspectRatio`, `windLightUseAtmosShaders`, and Kokua
`noSetEnv`. Values are stored per avatar in `avatar.viewer.debugSettings`.
AvatarSex defaults to 0, the resolution divisor to 1, atmospheric shaders to
true, and the fixture viewport ratio to 16/9. Permission queries read
`inventory.forbidGiveToRlv` and, for RLVa, `viewer.rlvaNoSetEnv`.

Both profiles implement `setdebug=n|add|y|rem`. A lock prevents another issuer's
`setdebug_*:<value>=force` commands; its own forces remain allowed. Removing or
clearing a lock leaves the current values in place. Kokua enables atmospheric
shaders when adding the lock unless `noSetEnv` is true.

Both profiles allow writes to `AvatarSex` and `RenderResolutionDivisor` and
queries for those settings, `RestrainedLoveForbidGiveToRLV`,
`RestrainedLoveNoSetEnv`, and `WindLightUseAtmosShaders`. Names are case
insensitive. Query options are ignored. Unknown queries return an empty reply;
unknown and read-only writes leave values unchanged. Kokua converts writable
values with an integer prefix and stores unsigned values. RLVa validates its
unsigned resolution divisor and leaves it unchanged on invalid input. RLVa's
AvatarSex accepts boolean text and returns the accepted text, including spaces.
It changes the query fixture without changing the avatar's body.

RLVa also answers read-only `getdebug_aspectratio` with three decimal places;
Kokua returns an empty reply for that setting. Settings persistence and renderer
changes are outside this fixture.

RLVa normalizes all folded ancestors when checking an item's folder policy.
Its live selectors require items inside the shared inventory tree. At clothing
capacity, a locked item anywhere on the incoming layer prevents a force add,
even when the top item is unlocked. Kokua folder attach selectors compare the
literal option to the canonical point name, so `root` does not alias
`avatar center` in these restrictions.


### RLV/RLVa active groups

`world.addAvatar({ ..., group, groups })` supplies the initial active group UUID
and membership records `{ key, name, roles?, activeRole? }`. Existing
`avatar.group` remains the live UUID read by `llSameGroup` and sensor detection.
`avatar.groups` is mutable fixture state; membership records supplied at creation
are copied. `roles` contains `{ key, name }` records; `activeRole` stores the
selected role UUID for that group.

`world.userChangeAvatarGroup(avatar, key)` (paired-fixture `userChangeGroup`)
returns false for a nonmember UUID or a `setgroup=n|add` lock. The null UUID
clears the active group. `setgroup=y|rem` and `clear` release locks without
restoring a previous group. Force commands never grant group membership.

Both profiles support `@setgroup:<name|none>=force` with case-insensitive names.
Kokua RLV 2.09.35.00 requires a full name, strips a leading `#RLV/`, and any
no-option group lock blocks force activation, including the issuer's own lock.
Unknown names leave the group unchanged; UUID and role selectors are unsupported.
Firestorm RLVa 2.4.2 also accepts membership UUIDs, the null UUID and name prefixes.
Exact names take precedence; otherwise the last matching membership wins.
Its force command bypasses the issuer's lock but respects every other issuer.
An optional `;<role>` selects a case-insensitive role name with exact precedence
or the last prefix match in role UUID order. An unknown role leaves the existing
role unchanged while still activating the group.

RLVa valid force requests share a 60000 ms virtual-time throttle. A lock owner
may make one extra request before expiry, restarting that interval; further
requests fail with `failed-throttled`. Invalid targets do not consume it.
Kokua has no force throttle. User changes do not consume the force throttle.

`@getgroup=<channel>` returns the original group name or the literal `none`.
Both profiles ignore query options and apply their ordinary reply-channel rules.
Replies use explicit membership metadata; an active UUID without a corresponding
membership name returns an empty name. Group commands participate in RLVa
`getcommand` discovery. A session reset clears locks and force throttling while
preserving the avatar's active group and membership data.


### Avatar payments and object purchases

`fixture.pay(target, amount)` and `world.attemptAvatarPay(avatar, target, amount)`
inject a completed payment after checking the payer's viewer restrictions.
The target is a live `Prim` or an avatar in the same World. Amounts are integers
from zero through 2147483647. The recipient of an object payment is the object's
owner, as Second Life pays it, whether or not any script takes money.
It queues `money(id, amount)` on the paid prim's running handlers, or on the
root's running handlers when the paid prim has none. A payment to a root never
reaches a child's handler.
A payment to an attachment goes to its wearer and runs the same handlers as on a
rezzed object. Through the Pay menu (`{ menu: true }`), an attachment pays its
wearer as an avatar: RLVa checks `pay` instead of `buy`, and no money event runs.
The menu has no Pay item for your own attachment, so that payment is `unsupported`
with reason `not-payable`.
Under RLVa the Pay menu on another avatar, or on that avatar's attachment, is also
`blocked` while `shownames` or `shownames_sec` hides the avatar's name. The reason
names the first blocking rule. An exception for the avatar lifts it, as it does for names. Paying
without the menu checks only `pay` or `buy`.
`fixture.payActions` records `paid`, `blocked`, and `unsupported` outcomes,
including the target, effective recipient, amount and deciding restrictions.

Pass `{ menu: true }` as the last argument to pay through the viewer's Pay menu
instead. On a rezzed object the menu offers Pay only when the prim or its root has
a running money handler; otherwise the payment is `unsupported` with reason `not-payable`.
`llSetPayPrice` alone doesn't make the menu offer Pay. Payment injection doesn't
validate the dialog's button choices.

`world.setObjectSale(prim, { type: 'original' | 'copy' | 'contents', price })`
sets sale information on the object's root. Pass `null` to clear it.
`fixture.buy(prim)` and `world.attemptAvatarBuy(avatar, prim)` capture a viewer
purchase request with a frozen sale snapshot. All three sale types and zero-price
purchases use the same permission check. `fixture.buyActions` records `requested`,
`blocked`, or `unsupported`. Purchases do not send money events. Account balances,
transaction settlement, ownership changes and purchase inventory delivery are
outside these fixtures. `llGiveMoney` and `llTransferLindenDollars` retain their
existing permission-gated request capture.

Firestorm RLVa 2.4.2 applies `pay` to avatar payments and `buy` to object payments
and purchases. Both accept no-option `n`, `add`, `y`, and `rem`; clearing one issuer
preserves other issuers' locks. Options, secure variants and force forms are
unsupported. Kokua RLV 2.09.35.00 has neither restriction handler; its retained
unknown rules remain inspectably unsupported and do not block these actions.

RLVa action checks normalize all folded ancestors. Point and clothing selectors
fold their containing folder once, while no-option attachment locks retain the
issuing item's immediate folder. A selector target inside a folded category can
therefore differ from the effective folder checked by a user action.

RLVa clothing availability replies share the action folder policy.
`getremoutfitnames` omits a layer when every worn clothing item is protected.
`getaddoutfitnames` permits addition below capacity but denies replacement when
a folder-locked occupant prevents it, including at the 60-item limit.
