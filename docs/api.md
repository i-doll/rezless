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

## Experience key-value controls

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

## Custom matchers

```ts
expect(s).toHaveSaid(0, 'hello')
expect(s).toBeInState('waiting')
expect(s).toHaveCalledFunction('llSetTimerEvent', 60.0)
expect(s).toHaveSentHTTP({ url: '...', method: 'POST', body: '...' })
expect(s).toHaveListened(7, { key: ownerKey })
```
