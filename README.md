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

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and pull requests.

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
  functions: {                    // optional, unlisted functions you'll mock
    llNewThing: { returns: 'integer', params: ['string'] },
  },
  stubs: 'warn',                  // optional: 'allow' (default), 'warn' or 'throw' when the script calls a stubbed function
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
s.grantPermissions(perms?, request?)            // answer the latest waiting llRequestPermissions, or the dialog of the given entry of s.permissionRequests; fires `run_time_permissions` if the script is waiting for an answer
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
s.dead                                          // true once llDie has run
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
listeners hear all of it.
`llRegionSay` reaches every prim in the region. `llRegionSayTo` reaches only the prim with the target key, or, when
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
scripts that were there before. So a new box with one script reads 0.5 until one of those changes, and 0.75 after. An object built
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
active avatar groups, prim groups from `world.sensorProperties`, World object
groups, or a literal group UUID.

These fixtures do not simulate name caches, child agents, historical usernames,
lookup throttles, or physics and animation changes to info flags beyond seating. Positive
friendship, foreign-avatar groups, successful Resident-name lookup and
multi-avatar parcel filtering follow the wiki and need another avatar for
in-world validation. The single-avatar queries, name parsing, dataserver replies,
visual parameters, group changes and standing/sitting/flying/type/away/busy flags
were measured on Aditi in SLua Tideland on 2026-11-01.

### Sitting and teleporting

Use `world.sitAvatar(avatar, prim)` and `world.standAvatar(avatar)` to seed
simulator seating independently of viewer restrictions. Explicit user attempts
use `world.userSitAvatar(avatar, prim, offset?)` and `world.userStandAvatar(avatar)`;
both return whether the action was accepted. `avatar.sittingOn` identifies the occupied prim. A sitter is a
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

A sit request on another prim of the object the avatar already sits on leaves
it where it was, as in Second Life: it stays on its prim, no script gets an
event, and the seat's scripts keep their controls and camera control.
`world.sitAvatar` still moves it.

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

A seated avatar is a link of the object, numbered after the prims. Several
sitters are numbered in seating order, and later sitters move down a link when
an earlier one stands. The first other link of a lone prim with several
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

`llGetAnimation` reports locomotion, even while a script plays another animation. Overrides change the animation used for that state. Playback records animation UUIDs; it does not simulate asset duration, blending or priorities. Tests drive locomotion changes explicitly with `setAnimationState`. In a world, sitting and standing set it as well: "Sitting" on an object, "Sitting on Ground" on the ground. Standing up, the avatar reads `AGENT_IN_AIR` and "Striding" for 50 ms, then "Standing"; after a stand from an object it also reads `AGENT_WALKING` and "Walking" from 350 to 480 ms. When the seat is deleted under it, it reads as gone from the region for 22 ms, then `AGENT_IN_AIR` and "Striding" until 270 ms, then "Standing". After a teleport, from a seat or not, it reads `AGENT_IN_AIR` and "Falling Down" for 600 ms, then "Landing" for 250 ms, then "Standing"; a flying avatar keeps "Hovering". An avatar that arrives from another region reads without `AGENT_ATTACHMENTS` and `AGENT_SCRIPTED` for its first 350 ms there. A flying avatar that sits down with no sit pilot keeps `AGENT_FLYING` for 320 ms; if it stands up in that time it reads "Hovering Up" until the flag clears, or "Hovering" after a teleport, then falls as after a teleport. A ground sit keeps `AGENT_FLYING`, and standing up from it reads "Hovering Up" for 60 ms, then "Hovering". With no state recorded, an avatar in the region reads its `llGetAgentInfo` flags: "Sitting", "Sitting on Ground", "Hovering" when flying, otherwise "Standing". An avatar of the world in another region reads "", except for the first 200 ms after it teleports out, when the region it left still reads it as "Init", with its size and without its sitting, walking and in-air flags. The region keeps it in `llGetAgentList` 22 ms longer, in the parcel scopes by the parcel it left from. After that the region still reads its names (`llKey2Name`, `llGetUsername`, `llGetDisplayName`), `llGetVisualParams`, `llSameGroup`, `llGetAttachedList` "NOT ON REGION" and most `llGetObjectDetails` fields, with its scripts and attachments gone, while the avatar is in a region that shares an edge with it (live position, rotation and velocity), and for about 50 s after it goes further. A list asking for `OBJECT_POS` then reads [] unless the region last saw the avatar next door, where it keeps that position. `OBJECT_VELOCITY` reads zero from the "Init" reads on, except while the avatar is next door. `llName2Key` finds any avatar the region knows, keeps finding one that has teleported out of it after the other reads lose it (measured to 7 minutes, with no end seen), and finds a sitter through the frame a dying seat hides it. A teleport takes the avatar's state with it.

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
* **object**: `llSetText`, `llSetObjectDesc`, `llGetObjectDesc`, `llSetTouchText`, `llSetSitText`, `llSetPayPrice` (stored on the prim for tests to read), `llDie` (kills every script in the linkset), `llResetScript`
* **inventory**: `llGetInventoryNumber`/`Name`/`Type`/`Key`/`Creator`/`Desc`/`AcquireTime`/`PermMask` against the host prim's inventory; notecards via `llGetNotecardLine` / `llGetNumberOfNotecardLines` (correct EOF / NAK semantics, ISO 8601 UTC acquire-time strings), by name or by asset key: a key finds a notecard held anywhere in the world, removed from its object, saved over with new text, or held by an object that is gone or was detached, a key that is not a readable notecard reads as EOF without an error, and the sync reads give NAK for any notecard, by name or by key, until a dataserver read has fetched it (`llGetNotecardLine` and `llGetNumberOfNotecardLines` fetch it at once, so a sync read right after them in the same event gives the line; `llFindNotecardTextCount` fetches it only once its answer is ready); `world.addNotecardAsset(key, lines)` supplies a notecard no prim holds, such as one in the owner's inventory, for scripts to read by key; regex search in notecards via `llFindNotecardTextSync` / `llFindNotecardTextCount`; a notecard item made with `hasEmbeddedItems: true` reads as one with no lines, as a notecard holding embedded items does in Second Life: 0 lines, EOF for every line, a search that counts matches in empty text and a sync search that finds nothing; `llRemoveInventory` (a script that removes itself halts at once; faces, maps and a sculpt that used a removed texture go back to their defaults, and faces lose a removed material)
* **giving inventory**: `llGiveInventory`, `llGiveInventoryList`, `llGiveAgentInventory`; inspect `s.inventoryOffers`. World prim recipients receive items and `changed(CHANGED_INVENTORY)` under the rule for editing a prim's contents: when no running script in a child prim handles `changed`, the root's scripts get it. A prim owned by someone else, or one its owner cannot modify, takes gifts only after a script in that prim calls `llAllowInventoryDrop(TRUE)`, scripts included, and its scripts get `CHANGED_ALLOWED_DROP`, which follows the same rule for a child prim. Gifts that land in such a prim in one frame, from inside the object or from other objects, give each script one `CHANGED_ALLOWED_DROP`; the giving script gets a second when another object's gift landed first. A gift to another owner gets the item's next-owner permissions; a no-transfer item is refused, and a no-copy item moves. List variants omit missing/no-copy items. Avatar offers are recorded without simulating acceptance or throttles. Attachment inventory restrictions and automatic child/recent avatar presence are not modeled.
* **remote script loading**: `llRemoteLoadScriptPin` copies an executable inventory script into a prim its owner can modify, with a matching nonzero PIN, including negative PINs. It replaces the same inventory name, discards saved state, starts running or stopped with the supplied start parameter, and sleeps three seconds. Running scripts in the receiving prim get `CHANGED_INVENTORY` under the rule for editing a prim's contents: a script that has not started yet, or is stopped, gets no event, and a script asleep in a handler gets it when the handler ends, where a load with a gift, or with an owner drop, during one sleep gives one event. When no other running script in a child prim handles `changed`, the root's scripts get the event instead; no other prim hears of it. The fresh copy gets no `changed`; it starts with `state_entry`, without `on_rez`. Reset clears its start parameter. Missing/wrong-type names, mismatched PINs, targets owned by someone else or no-modify for the owner, and self-loads report the measured errors. Unknown targets are silent. A no-copy script moves out of the loading prim. Passive script assets without an executable `Script` instance cannot be loaded.
* **viewer requests**: `llLoadURL`, `llMapDestination`, `llMapBeacon`; inspect `s.viewerRequests`. `llMapDestination` in a rezzed object reaches only the avatar who clicked it, once per click, or once more from each later `touch` and the `touch_end` of a held click. Outside a click it reaches nobody, so fire clicks with `linkset.touch`. In an attachment it reaches only the owner, and nobody when someone else clicked. `llMapBeacon` reaches the same avatars. Each avatar gets at most 4 maps and beacons in 4 s, from all objects together; calls past that say an error on `DEBUG_CHANNEL` and show nothing. A clicker who left the region before the call still gets the map, counted in the object's region; to model one who logged out, click with a key that isn't a World avatar and set `s.setAgentInRegion(key, false)`. Region presence reads World avatar fixtures, with the owner or current detected avatar as defaults; override it with `s.setAgentInRegion`. `llOpenFloater` records arguments and returns `-1`: the fixture cannot represent a Linden-owned privileged experience. Requests record viewer instructions; they do not open UI.
* **permissions**: `llRequestPermissions`, `llGetPermissions`, `llGetPermissionsKey` — answer requests with `s.grantPermissions` / `s.denyPermissions`. A request to an avatar sitting on the object or wearing it is granted at once, as in Second Life, when it asks only for controls, animation, camera tracking, camera control or game control; a wearer is also granted attach and animation overrides. One other bit leaves the whole request waiting. A request that was granted this way has nothing left to answer, so `s.grantPermissions()` after it throws. Set `s.autoGrantPermissions = 'none'` before the request to switch these grants off, or give it a function that decides per request; `new World({ autoGrantPermissions })` sets it for every script that has no setting of its own. `loadScript` takes it as an option, and `loadLinkset` takes it for the whole linkset (objects in its prims' contents included) and for each script. Copies of the script keep the setting, and a viewer under `@acceptpermission` still replies. Bits outside 1 to 12 and 14 to 20 are dropped from a request. A sitter or wearer who is asked for nothing gets `run_time_permissions(0)` whatever the setting, and anyone else gets no event. Second Life acts on the first answer only, Yes or No, and the script then stops waiting. The other dialogs stay on the avatar's screen: pass an entry of `s.permissionRequests` to answer one. Answering a dialog the script has stopped waiting for does nothing but use the dialog up (answering it again throws), unless the script has asked again since; then the answer is honoured, with the old dialog's bits, and the newer dialog is the one that does nothing. An automatic grant and a reset end the wait in the same way and leave the dialogs up. `s.grantPermissions()` without an entry throws when no request is waiting. A script loses controls and camera control, with no event, when its sitter stands, moves to another object or is unseated, when its attachment is dropped, and when its attachment is rezzed again after a detach; the other bits stay, and `s.cameraParams` is emptied because the camera goes back to the avatar. To the simulator an avatar sitting on the ground (`world.sitAvatarOnGround`) is a standing avatar for every object it does not wear: it grants only an attachment's request without a dialog, it refuses a request for camera control from any other object, and standing up from the ground takes nothing back and leaves every open dialog answerable. A viewer's `@acceptpermission` reply is separate: the Kokua profile answers an animation request while the avatar sits, on the ground too. Sitting a seated avatar on the ground stands it up from the seat first, so the seat's scripts lose what a stand takes. A request that includes `PERMISSION_CONTROL_CAMERA` to an avatar who is neither sitting on the object nor wearing it is refused whole when it is made, as in Second Life: the script hears "Camera control currently only supported for attachments and objects on which you are sitting." on `DEBUG_CHANNEL`, nothing waits to be answered, and what the script held stays. A script loaded with `loadScript` alone has no avatar to sit on it, so it always gets this refusal. To hold camera control in a test, seat an avatar on the object with `world.sitAvatar` or attach it; an `autoGrantPermissions` function that returns true also grants it. A request to a key that is not an avatar fails whatever it asks for, even nothing: the script hears "Unable to find specified agent to request permissions." on `DEBUG_CHANNEL`, no event fires and nothing waits to be answered (an `autoGrantPermissions` function that returns true still grants it). In a world the key has to be one of its avatars, in any region, or the wearer, so add the avatar with `world.addAvatar` before the script asks. Outside a world the script's owner counts as an avatar, and so does any other valid key except `NULL_KEY` and a prim's. When a sitter stands, or moves to another object, a script on the seat that holds permissions for that avatar stops waiting for its dialogs, and the permission key goes if nothing is left. A script that holds nothing for the avatar keeps waiting, and a request made while seated can then be granted after the stand, camera control included, as Second Life does. A dialog raised before the object went into inventory, by a detach or a take, is not honoured afterwards: answering it throws. The running scripts in a copy of an object, rezzed from a prim's contents (also after `llDerezObject`) or from an avatar's inventory, or worn from inventory, keep the permissions and permission key they held, and the controls they took, without the requests that were still waiting. A copy comes back without controls and camera control when it is rezzed or worn again after a detach, or was taken while the permission avatar sat on it. A copy rezzed or worn by a different owner starts with no permissions, even ones the new owner had granted, and its scripts get `changed(CHANGED_OWNER)` after `on_rez`, or after `attach` when it is worn. An object loaded without an owner counts as the rezzer's own. `llAttachToAvatarTemp` that hands the object to another avatar leaves every script in it with no permissions, and then gives each script `attach` and `changed(CHANGED_OWNER)`. A dialog raised before is not honoured afterwards, even after the script asks again: answering it throws. A request to anyone but the owner for a bit only the owner can grant (debit, release ownership, change links, change joints, change permissions, silent estate management, return objects, privileged land access) is refused, except from a group-deeded object (not measured), with "Script asking non-owner for run time permissions only owner can grant" on `DEBUG_CHANNEL`, and an attachment asking anyone but its wearer for attach permission hears "Attachment cannot request permissions to attach"; nothing waits to be answered and what the script held stays (an `autoGrantPermissions` function that returns true still grants either). A stand by one avatar leaves what a script holds for another, but a stand by the avatar it holds for ends its wait on a dialog sent to anyone. `world.attemptAvatarRez` does not rez an item that is worn. `linkset.copy()` of an object that is sat on stands the sitter up first, as taking the object or a copy of it does in Second Life; the scripts of the original get the stand's `changed(CHANGED_LINK)`, and those of the copy get one after `on_rez` each time that saved object is rezzed, or after `attach` when it is worn. An object loaded without an owner counts as the rezzer's own. When `llDerezObject` takes the object to inventory, its scripts that are running, not asleep and not in the middle of a handler run that event before the object goes. `linkset.copy({ world })`, which puts the copy in the world, leaves the sitter seated; the copy's scripts hold what a stand would leave. A running SLua script goes through inventory as its LSL twin does, and keeps its variables, event handlers, timers, listens and coroutines as well as its permissions. Code that was asleep when the object was copied, in `llSleep` or in a function's forced delay, finishes its sleep in the copy and runs to its end before `on_rez`, as in Second Life: an LSL handler with its locals and `llDetected*` data, and SLua code in a handler or at the script's top level. Time in inventory does not count towards the sleep, the original carries on as well when the copy was a Take Copy, and every object rezzed from the saved one finishes the sleep for itself. An LSL copy does not run the handler's earlier calls again: it takes what they returned from the original. Events that were waiting for the sleeping handler go into the copy too and run after `on_rez`, and before `attach` when the copy is worn; if the handler goes on to change state, they and the `on_rez` are dropped. A copy that comes out with 64 events waiting gets no `on_rez`. When the object is rezzed again while an `on_rez` from an earlier rez is still waiting, the earlier one runs first and the new one goes behind the events that were waiting. Not every event that comes up while a handler sleeps keeps the place it came in, as in Second Life. Chat, link messages, `dataserver`, `http_response`, `http_request`, `object_rez`, `run_time_permissions`, `linkset_data` and `attach` run in the order they came. `timer`, `sensor` and `no_sensor`, the target events (`at_target`, `not_at_target`, `at_rot_target`, `not_at_rot_target`), `land_collision_start`, `collision_start` and `collision`, the touch events, `changed`, `game_control`, and last `collision_end`, `land_collision` and `land_collision_end` are held back until the handler wakes, then go behind the events already waiting, in that order whatever order they came up in. An event of a kind that a wake has already released, and that still waits, stays held back until the handler ends, so a handler that sleeps several times gets at most two of each, and one `game_control`. At each wake, the first `land_collision` held back runs right after `changed`, the second right after `game_control`, and the others with `collision_end` and `land_collision_end`. `sensor` and `no_sensor` count as one kind here. A target event held back gives way to one of the other side of the same target kind, so the handler gets where the object was at the end of the sleep: an object that moved into a target and out again gets `not_at_target` and no `at_target`. A repeating sensor that scans several times during one sleep gives one event, from its last scan. Collisions held back together give one `collision_start`, one `collision` and one `collision_end`, each listing every object hit once, in the order they were first hit, with the last entry for an object hit more than once. Land collisions held back together give one `land_collision_start`, at most four `land_collision` and one `land_collision_end`, each reading where the prim is when it runs. Every two events other than `land_collision_start` that run after the wake ahead of the first `land_collision` take one of the four away, down to one, and a handler that sleeps there counts as two. A copy rezzed from an object taken while they wait counts its own events, `on_rez` among them. When the contact goes on past the wake, the script gets no live `land_collision` until one more has come than the held ones it ran. A reset or a state change ends that wait. A script reset while its object lies on the land gets a new `land_collision_start` ahead of its next `land_collision`; a state change gets none. The `changed` events held back together become one event with every change in it. Clicks during the sleep give one `touch_start`, one `touch` and one `touch_end`, each listing every avatar who clicked once: `touch_start` with each avatar's first click, in the order of those clicks, and `touch` and `touch_end` with each avatar's last click, in that order. While the `touch` handler itself sleeps, spins or waits out a call's delay, a held click raises no `touch`: the next one comes one repeat after it ends, and a release before then gives only `touch_end`. A click that comes and goes in that time raises no `touch`. While several avatars hold a click, each `touch` lists them all, in the order they pressed. In LSL, an avatar's first click pressed while another avatar's click is still held raises no `touch_start`, unless `touch_end` is running; its later clicks in that hold raise it. SLua raises it for every click. A click by another avatar while `touch_start` sleeps raises its `touch_start` behind that sleep's `touch_end`, and in LSL one pressed while `touch_end` sleeps runs ahead of the `touch` that waited. While one avatar's `touch` waits through a sleep, another avatar's held click adds no `touch` of its own; in LSL it joins the waiting `touch` when that came up after the first frame of the handler. A held click's `touch` that comes up while another handler sleeps or spins, after its `touch_start` ran, is not held back: it runs ahead of chat that came later. Clicks in a handler that spins and then sleeps run after the sleep. Each click pressed in the spin, and an avatar's second click, keeps its own `touch_start`, `touch` and `touch_end`, and so does a click only in the sleep by an avatar who didn't click in the spin. A `touch_end` that two releases merged into lists the avatars in the order they let go. When one avatar still holds a click from the spin at another avatar's click in the sleep and lets go first, the later click gets no `touch`. When the object is taken and rezzed, or detached and worn, while the handler sleeps after a spin, the clicks from the spin come through as clicks of their own: they run right after `on_rez`, then `attach` when the object is worn, then a listen that came after the take or the wear, then a click held back in the sleep. A click on the copy or on the worn object stays a click of its own. SLua runs each carried click last to first (`touch_end`, `touch`, `touch_start`), and a held-back click, or the same avatar's second click, as `touch_end` then `touch_start` with no `touch`. After a detach and wear, a land contact held in the sleep starts inside the first carried click, its `land_collision_start` ahead of that click's `touch_end`; after a take and wear it runs after `attach`, its first `land_collision` ahead of the held-back click. A click still held at the take or the detach stays stuck: its release raises no `touch_end`, and its `touch` keeps coming, every other frame in LSL and every frame in SLua, until the script is reset. A click that goes through inventory with the object, by a take and rez or a detach and wear, reads `llDetectedTouchFace` -1 afterwards and loses its surface point. A copy rezzed from a detached object's item has the time left on its timer that the object was detached with. A test that changes a global of a sleeping script with `setGlobal` can make the copy's handler take another path than the original's did; `copy()` throws when the copy's run no longer makes the calls the original made.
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
* **move and look targets**: `llMoveToTarget`, `llStopMoveToTarget`, `llLookAt`, `llRotLookAt`, `llStopLookAt`. `advanceTime` applies nominal exponential convergence to physical objects, using the requested tau or strength/damping. Coupled movement and positional look-at use a fixed simulation cadence, so timers and clock partitions do not change the result. Position changes feed `llTarget` events. Move requests wait while physics is off; both look functions snap immediately on nonphysical prims. `llLookAt` points +Z at the target and turns the prim about that axis as Second Life does. Child llLookAt callers must compensate for root rotation, matching the simulator convention. In a worn object a move target moves the standing wearer, not the object, and a seated wearer stays put; the targets of all the objects it wears pull together, averaged by 1 / tau, and when one of them stops, or the script holding it resets or is set not running, a wearer at rest holds still until something else moves it or a new target is set, while one on its way is taken on by the others; that script set running again pulls at once. A sit the viewer walks a wearer to fails while a worn target pulls it. Look targets in a worn object turn the prim on its point, not the wearer. Every script in every object an avatar wears gets `moving_start` and `moving_end` when the avatar is moved, turned, teleported within its region or stands up, but not when it sits down; a teleport into another region raises none itself, and a worn move target keeps its region coordinates there. Moves over the measured 64 m limit or with tau below .044444 seconds cancel the previous move. Physical look-at strength must be at least .044444; damping is capped at 1. The initiating script owns stop/reset control; sibling scripts can retarget it without taking ownership. While the initiating script is stopped, its targets stop acting, including any target a sibling sets in that time; they act again once it is started. A script that crashed keeps its targets acting. Stops hold the current transform. State changes preserve requests; reset of the initiator clears them. Scripted inventory snapshots retain the region target on a fresh clock. Target data lives in `prims[0].targetMotion`. This kinematic model omits gravity, contacts, post-stop inertia, angular wobble, energy use and simulator frame drift; velocity/acceleration reads are not derived from it.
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
  `ScriptError`. `ll.Die`
  returns, and the script stops at its next `ll` call (which still runs),
  as LSL scripts do in rezless.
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
  write Lua globals (not locals). `s.printed` collects `print()` output, which the
  owner also sees in `s.chat` as an owner-say, cut to 1024 bytes.
  `s.language` is `'slua'`.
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

CI records both pipelines to Huginn — a coverage-memory service — as separate
components (`js`, `lsl`, `slua`): each PR gets a sticky comment with patch coverage (of
the lines it changed) and project coverage vs the `main` baseline.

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
* **http-in** — a sign updated over HTTP: `llRequestURL`, `http_request`
  routing on `x-path-info`, and requests sent with `s.sendHttpRequest`.
* **hud** — a compass HUD that attaches itself with `llAttachToAvatar`,
  points at a landmark with `llWorldPosToHUD`, and detaches on click.
  The camera is set with `s.setCamera`.
* **nametag** — `llRequestAgentData` + `dataserver` + floating text.
* **mocking** — patterns for `script.mock(...)`: pinning a real built-in
  to a deterministic value, providing custom logic for an unimplemented
  function, observing call args via the call log, and stateful mocks
  that aggregate across multiple events.
* **rlv-wear** — an outfit wearer with viewer reply retries and fallback,
  crafted and delayed replies, and detached inventory re-seeding.
* **leash** — a worn collar with two avatars, dialog actions, particle targets,
  movement requests, sensor-selected posts, and slack recovery.
* **experience-kv** — an Experience visitor counter with checked updates,
  targeted request failures, and held `dataserver` answers.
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

## RLV/RLVa viewer fixtures

The [RLV/RLVa coverage matrix](docs/rlv-coverage.md) lists delivered command
forms, profile versions, support depths, test references and explicit exclusions.
It is generated from the command manifest and checked by a test. The
[paired viewer example](examples/rlv/README.md) runs one LSL source against both
profiles with version detection, two controllers, status, cleanup and named
channel-policy differences. Run it from the repository root without a build:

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
may copy. The region leaves the copy's last script out of its count. The copy's scripts start from the top with `state_entry` and no `on_rez` (a stopped
script stays stopped until it is started). They all start together, unless the test passes `{ startScripts: false }`; then each waits until the test passes it to `copy.startAll`. The copy of a crashed script runs when the script is set running, except an SLua one,
whose copy runs only if it was stopped and started again, or taken and rezzed or worn from inventory, since the crash. An avatar sitting on the original stays there.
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
The seating rules are enforced by explicit user actions. Attachment locks enforce explicit viewer detach and attach attempts. Named `detach` locks block removal in both profiles and adding in RLVa; `addattach` and `remattach` lock adding and removal globally or by point. Bare, point and root-UUID force detach honor every issuer lock. Kokua resolves child UUIDs to the root; RLVa accepts them as no-ops. RLVa also removes point groups (`head`, `torso`, `arms`, `legs`, `hud`) when no shared folder matches; Kokua treats those names as folder paths. RLVa `hud` selects viewer group 8 and excludes screen HUD points. Root self-detach
respects every issuer lock; child self-detach resolves the attachment in Kokua
and is inert in RLVa. Simulator detach remains separate. Locked inventory attachments recover at their
original point: Kokua delays and replaces occupants; RLVa adds after inventory
saving or its watchdog timeout. `tploc` constrains location travel; `tplm` enforces landmark travel. Explicit user landmark and map actions record deciding restrictions and outcomes. Avatar teleport offers support acceptance, decline, tplure exceptions and accepttp automatic acceptance. Teleport requests enforce tprequest and accepttprequest, and send ordinary offers when accepted. `emote` extends safe emotes; `redirchat` and `rediremote` route avatar chat to allowed option channels with profile-specific filtering and volume. Public `sendchat` filtering rewrites speech and emotes per profile and blocks DEBUG_CHANNEL. `sendchannel_except` denies listed private channels; RLVa requires its no-option activation switch. Avatar chat supports whisper, say and shout with matching script and avatar hearing ranges. Public `chatshout`, `chatwhisper` and `chatnormal` transform volume per profile and retain requested and delivered volumes. Prepared gesture actions record playback outcomes and enforce `sendgesture` before emitting chat through the avatar chat rules. Explicit avatar chat actions enforce `sendchannel`,
its numeric exceptions, `sendchannel_sec`, and this family's `permissive` scope.
Denied attempts are logged; simulator chat builtins stay independent.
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
See the [paired viewer fixtures](packages/vitest/README.md#paired-rlvrlva-fixtures)
for profile differences and lifecycle behavior.
Force `sit`, `sitground` and `unsit` update World seating 10 simulator frames (222 ms) of virtual time
after the command (the grid took 8 to 11 frames, mostly 10) and expose action outcomes in the viewer
command log. Until then the issuing script, `getsitid` and the rest of the message see the old
seat, so tests must step virtual time after an RLV force sit or stand before reading the seat. A ground sit from a seat stands the
avatar first and lands on the ground after a further short delay. A viewer or RLV teleport in that delay lands the ground sit at once at a destination in the same region; after a script teleport within the region it lands there after its delay. A teleport to another region drops it. `getsitid` reports the object root, null standing, or the avatar
UUID for RLVa ground sitting. Profile-specific force lock checks are supported;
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
[vitest viewer documentation](packages/vitest/README.md) for predicates, counts
and listener lifetime behavior.

Viewer fixtures also support explicit startup and session reset. Not-ready viewers
retain commands; Kokua can bypass retention for version requests, while RLVa can
flush version queries during its misc startup phase. Virtual-time collection
separates known and never-resolved issuers, and completed RLVa detach clears rules
immediately. Viewer object-list membership can be supplied independently of range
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
configured estate owners/managers bypass routing. Final heights use the region's
bilinear terrain with a fixed 0.975 m settled clearance. Collision geometry,
telehubs and camera pose are excluded.

RLV/RLVa force removal covers direct shared-folder attachments with
`@detach:<path>=force` and selected or all clothing layers with
`@remoutfit[:<layer>]=force`. Bodyparts remain worn and every controller's
removal locks apply. Per-item results are available in `removeResults` on the
viewer command log. Global and named `addoutfit`/`remoutfit` locks also apply to
the paired fixture's explicit `attemptWearable(itemId, wear)` clothing action.
`sharedwear`, `unsharedwear`, `sharedunwear` and `unsharedunwear` additionally
lock explicit user clothing and mapped attachment actions by shared inventory
ancestry, including replacement of protected attachments. The paired fixture
documentation describes folded-folder and issuer-precedence differences.


Captured avatar `llGiveInventoryList` offers can be resolved with
`respondRlvInventoryOffer(avatar, offer, { accept, allowSharedRouting })` from
`@rezless/vitest`. Offers stay pending until explicitly resolved. Shared routing
requires `allowSharedRouting: true`; omitted or false accepts into ordinary
inventory, and `accept: false` adds nothing. The inventory fixture's
`forbidGiveToRlv` setting also prevents shared routing. Acceptance appends frozen
item metadata and queues profile-specific notify messages without wearing content.
See the vitest inventory offer documentation for root and path differences.

`getRlvViewerState(avatar, { target?, distance?, hud? })` returns a frozen array
of viewer restriction effects, each with `behaviour`, `support`, `restricted`,
and frozen `rules` containing options, exceptions and issuing prims. Omit the
context for the default target policy; provide an avatar UUID for name exceptions
or an exact prim UUID for hover text, distance in metres for nametags, and
`hud: true/false` for HUD/world hover text. Unsupported effects have
`restricted: null`. The query covers inventory, location/maps, names/nametags,
nearby lists, hover text, self visibility, note/script/texture viewing and
transparent/wireframe controls. It reports restriction policy independently of
current window openness or rendered pixels. Removal, clear and session cleanup
are reflected in the next snapshot.

Firestorm RLVa 2.4.2 applies UUID exceptions, self exemptions, strict issuer
checks and the smallest nametag distance (strictly inside the boundary).
Kokua RLV 2.09.35.00 shares name and nametag UUID exceptions for name censoring;
nametag hiding has no exception and also follows name hiding with the default
settings. Its self visibility, transparent/wireframe controls, strict nametag
forms and nametag distance modifiers remain inspectably unsupported.

Camera render effects share `getRlvViewerState`: texture replacement, overlay
alpha/texture/tint and touch blocking, and sphere mode/origin/distance/value/param
configuration are exposed as frozen `parameters`. Firestorm keeps independent
sphere issuers and selects overlay hierarchies; Kokua combines spheres by mode
and leaves overlays unsupported. See the [render effect contract](packages/vitest/README.md#camera-render-effects).


RLV avatar movement inputs use `world.attemptAvatarMovement(avatar, action)`
(or paired-fixture `move`), returning allowed/blocked outcomes and deciding
restrictions. Flight updates `AGENT_FLYING`; run locks stop the corresponding
viewer modes, with profile-specific clearing behavior. RLVa additionally
supports jump restrictions and forced flight. Hover adjustment and RLVa idle
policy are exposed through `getRlvViewerState`; jump physics and automatic
away timers are not simulated. See the vitest RLV movement documentation.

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
`{ menu: true }` to pay through the Pay menu. On a rezzed object it is offered only
when the prim or its root has a running money handler; otherwise the payment is `unsupported` with
reason `not-payable`. A payment to an attachment goes to its wearer and runs its
handlers as on a rezzed object, while the Pay menu on an attachment pays the wearer
as an avatar, checked by `pay`, with no money event, and isn't offered on your own
attachment. Under RLVa the Pay menu on an avatar or its attachment is also blocked
while `shownames` hides that avatar's name. Purchases capture
requests without money events. Balances, settlement and purchase inventory delivery are outside the fixture.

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

## License

The rezless project is licensed under the **MIT License** —
see [`LICENSE`](LICENSE).

LSL function/event/constant signatures come from Linden Lab's official
[secondlife/lsl-definitions](https://github.com/secondlife/lsl-definitions),
vendored at `vendor/lsl_definitions.yaml` and licensed under the **MIT
License**; see [`NOTICE`](NOTICE) for the full attribution.

`@rezless/vm` includes third-party code under other licences. The case-mapping
tables behind `llToLower` and `llToUpper` are generated from Unicode data under
the **Unicode License v3**, and `slua.wasm` is built from SLua and the libraries
listed in [`NOTICE`](NOTICE). The licence texts
are in
[`packages/vm/wasm/THIRD-PARTY-LICENSES.txt`](packages/vm/wasm/THIRD-PARTY-LICENSES.txt).
