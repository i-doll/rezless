# API

## `loadScript(input)` → `Promise<Script>`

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

rezless throws `LslParseError` with `file:line:col` location details when a script has a parse error or a type error that Second Life refuses to compile (such as `!` on a key).

## Rule lists

A rule that is missing a value takes the next rule's constant as that value,
and Second Life runs the list that way without an error. rezless runs it the
same way. By default it also warns, once for each call in the script, when a
value in a rule list is one of that function's own rule constants as the script
wrote it:

```lsl
llRezObjectWithParams("bullet", [
    REZ_VEL, f * vel,           // REZ_VEL takes a vector and two integers
    REZ_FLAGS, flags
]);
```

```
rules.lsl:3: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value
```

A number, `TRUE`, a variable, or a constant of another kind (`PRIM_TYPE_BOX`,
`LINK_THIS`) in that place never warns. The check follows the list however the
script built it: written in the call, kept in a variable, joined with `+`, or
returned from a function. Pass `swallowedRules: 'allow'` to turn it off, or
`'throw'` to fail the call with the same message. It covers
`llRezObjectWithParams`, `llSetPrimitiveParams`, `llSetLinkPrimitiveParams`,
`llSetLinkPrimitiveParamsFast`, `llGetPrimitiveParams`,
`llGetLinkPrimitiveParams`, `llParticleSystem`, `llLinkParticleSystem`,
`llSetCameraParams`, `llHTTPRequest`, `llCastRay`, `llSetPrimMediaParams`,
`llSetLinkMedia`, `llCreateCharacter`, `llUpdateCharacter`,
`llSetKeyframedMotion`, `llGetAttachedListFiltered`, `llGiveAgentInventory`,
`llSetParcelForSale`, `llSetLinkGLTFOverrides`, `llSetGroundTexture`,
`llSetEnvironment`, `llSetAgentEnvironment` and `llParcelMediaCommandList`.
SLua scripts are checked when they load; the rule lists entry in
[SLua scripts](slua.md) says what that check can follow.

rezless rejects scripts that call functions that are neither built in nor defined by the script, matching Second Life. If a script calls a function missing from the LSL definitions, declare it in `functions` and supply an implementation with `s.mock`.

## Experience key-value controls

An `Experience` shares its store and request controls across every script that
uses that instance. Without controls, rezless applies key-value calls
immediately and schedules `dataserver` answers at the current virtual time.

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
`s.dataserverRequests`. The experience selects a failure when a request arrives
and consumes the first matching entry once. A held failed request never applies
its store operation. A held successful request reads or updates the store on
release, so competing checked updates see earlier released writes and can answer
`0,15` (`XP_ERROR_RETRY_UPDATE`). `release(count)` accepts a nonnegative integer
and releases at most that many requests in arrival order. Until release, their
`dataserverRequests` entries have `fulfilled: false`. Releasing requests
schedules answers at each requesting script's current virtual time; advance each
affected linkset by at least one frame to dispatch them to the scripts in its
prim.

## `Script` handle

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
s.sendControl(level)                            // the permission agent holds exactly these CONTROL_* bits; fires `control` without moving the avatar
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

`start`, `fire`, `reset`, `deliverChat`, `grantPermissions` and the `respondTo*` calls return only after the handlers they started finish; if a handler sleeps, rezless advances the clock to its wake time while other scripts keep running.

Recurring events that those handlers schedule do not extend the synchronous call forever. Call `advanceTime` to run their later handlers.

A script runs one queued event per simulator frame (1/45 s), as in Second Life: its next event or timer tick runs one frame after its previous handler ended, and in LSL a `changed` right after a `changed`, or a tick right after a tick, waits two frames. A timer ticks on the first frame on or after its due time, counting frames from when the script set it or when it last ticked: a 0.1 s timer set in a handler ticks at 0.111 s, 0.2 s, 0.311 s, and so on. An event that a handler raises, such as a link message, chat, or a change, runs a frame later at the earliest. The calls above advance the clock one frame per event until the target script has run as many handlers as it had events waiting, including the delivered one; advance time to run later events. An event that `llMinEventDelay` holds back stays queued until the test advances time past the delay. This is a breaking change: earlier versions ran queued events one after another at the same instant.

`advanceTime(ms)` stops the clock exactly `ms` later, so a handler still sleeping at that point stays asleep and resumes during a later `advanceTime`. This is a breaking change: earlier versions completed the whole sleep in one call.

A sleep or a builtin's forced delay ends on the first simulator frame on or after it falls due, counting from the call: `llSleep(0.25)` wakes 0.267 s later, and the 0.1 s delay of `llRezObject` takes 0.111 s. This is a breaking change: earlier versions ended a sleep at the exact requested time.

A mock can take time like a builtin delay by calling `ctx.sleep(ms)`; the script pauses after the mock returns until the first frame on or after `ms` has passed.

A handler that only computes takes no time unless a mock says so. Call `ctx.busy(ms)` in a mock to keep the script busy in its handler for that long after the mock returns, as a loop that never sleeps does; `llGetTime` moves on and other scripts run meanwhile.

```ts
s.mock('llOwnerSay', (ctx) => { ctx.busy(10_000); return undefined }) // this call spins for 10 s
```

Events that arrive while a handler is busy wait for it and run in arrival order. When a `changed`, touch, `timer`, `sensor`, or `game_control` event arrives while one of its kind already waits, rezless holds it back and merges it as during a sleep; the merged event runs after the others. The first contact's `collision_start`, first `collision`, and `collision_end` run in arrival order; rezless holds its later `collision` events and then holds its `collision_end` as well. rezless holds a later contact whole and merges it with what it already holds, including across a following sleep, and runs its `collision_start` ahead of the held `collision` and `collision_end`. A change held in that sleep runs ahead of the held contact. rezless drops a `collision_start` from an object already in a held `collision`. rezless drops a land collision or target event that arrives while one of its kind already waits. When a handler sleeps instead, rezless holds back every such event. If a test or script takes or copies an object while its handler is busy, rezless resumes that handler as busy after rezzing. On the Aditi grid, an empty `for` loop took about 0.2 s per 100,000 rounds in LSL (Mono) and about 0.24 s in SLua.

A mock that throws `ScriptError` raises an error in the script at the call. In SLua it is a Lua error that `pcall` and `xpcall` catch; uncaught, it crashes the script as any SLua run-time error does. In LSL it crashes the script with a run-time error that says the message. Unlike other crashes, this one doesn't throw from the call that ran the script (`start()`, `fire()`, `advanceTime()`), so a test can check what the script did after it. Any other exception from a mock reaches the test.

```ts
import { ScriptError } from '@rezless/vitest'

const s = await loadScript({ source: 'xpcall(function() ll.OwnerSay(ll.GetRegionName()) end, function(e) print("handled " .. e) end)', filename: 'm.luau', language: 'slua' })
s.mock('llGetRegionName', () => { throw new ScriptError('no region') })
s.start()
s.printed // ['handled lua_script:1: no region']
```

`s.mock` returns a function that removes that mock, like `s.unmock`; if the test mocked the function again since, the newer mock stays. Inside a mock, `ctx.callOriginal()` runs the replaced function with the original arguments, or with arguments the mock passes, and returns its result. Its delays and its effect on the script match a direct call from the script.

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

## Moving avatars

```ts
world.holdKeys(avatar, ["forward", "up"])       // the avatar's viewer holds these movement keys down, on top of any held
world.releaseKeys(avatar, ["up"])               // lets go of these keys, or of every key when none are named
world.heldKeys(avatar)                          // the keys held, in a fixed order
world.setFlying(avatar, true)                   // the viewer's Fly (or, with false, Stop Flying) button; returns the action record
world.pushAvatar(avatar, { x: 0, y: 5, z: 0 })   // shove the avatar: add 5 m/s to its velocity and let it play out
world.advanceTime(1_000)                        // run everything due in the world, avatar movement included, even with no linksets
```

```ts
const walked = world.walkAvatar(avatar, { x: 120, y: 90, z: 0 }, { run: true }) // turn, walk (or run) there and stop
world.advanceTime(10_000)                       // play the move out, then
await walked                                    // it resolves once the avatar has stopped
// world.flyAvatar(avatar, { x: 120, y: 90, z: 60 }) takes off if needed, flies there and hovers
// world.jumpAvatar(avatar) taps up once
```

The avatar walks, crouches, jumps, flies and falls on the virtual clock as the keys say, and scripts that took its controls get `control` events. [Moving by held keys](avatars.md#moving-by-held-keys) gives the states, flags, speeds and timings. The move helpers press and release the same keys for you; [Moves by goal](avatars.md#moves-by-goal) says which keys and when. [Pushing an avatar](avatars.md#pushing-an-avatar) says how a push plays out.

## Built-in animations

```ts
BUILT_IN_ANIMATIONS                             // ReadonlyMap<string, string>: each built-in animation's name to its key, both lowercase
BUILT_IN_ANIMATION_LENGTHS                      // ReadonlyMap<string, number>: each built-in that ends by itself to its length in ms; the rest loop
```

```ts
import { BUILT_IN_ANIMATIONS, BUILT_IN_ANIMATION_LENGTHS } from '@rezless/vitest'

// after a script with animation permission calls llStartAnimation("dance1"):
expect(s.getPlayingAnimations(avatar)).toContain(BUILT_IN_ANIMATIONS.get('dance1'))
s.advanceTime(BUILT_IN_ANIMATION_LENGTHS.get('dance1')!) // one call, unrounded: dance1 has ended
```

[Avatar animations](avatars.md#avatar-animations) says how built-ins play and end.

## Custom matchers

```ts
expect(s).toHaveSaid(0, 'hello')
expect(s).toBeInState('waiting')
expect(s).toHaveCalledFunction('llSetTimerEvent', 60.0)
expect(s).toHaveSentHTTP({ url: '...', method: 'POST', body: '...' })
expect(s).toHaveListened(7, { key: ownerKey })
```
