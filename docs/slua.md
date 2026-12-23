# SLua scripts

rezless also runs SLua scripts: Luau written against Second Life's `ll`,
`LLEvents`, and `LLTimers` APIs. They run in SLua's own VM
([secondlife/slua](https://github.com/secondlife/slua), compiled to
WebAssembly and shipped in `@rezless/vm`), so the language matches SLua while
`ll.*` calls reach the same rezless functions, mocks, and world fixtures that
LSL scripts use. The build compiles the VM from SLua's `v0.710.12` release with
Luau's flags left off. An Aditi beta-grid region measured in November 2026 ran
that release's libraries and gave the same answers for the list, math, and
string helpers that SLua runs itself. SLua's `main` branch differs: it adds an
`integer` library and more in `math` and `buffer`, which the measured region did
not have. Arithmetic on numbers, vectors, and quaternions, other than a power,
turns a result below the smallest normal value into zero, as Second Life does:
`vector.magnitude(vector(1e-19, 0, 0))` is 0. Functions in the `math` library
keep such a result: `math.exp(-710)` is 4.47628623e-309.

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
  `LLTimers` and `ll.Sleep` run on the virtual clock. rezless refuses handlers
  for events SLua does not deliver, matching SLua. Removing the last handler for
  `linkset_data`, `link_message`, `touch_start`, `touch`, or `touch_end`, with
  `LLEvents:off` or by a `LLEvents:once` handler running, drops those events
  already queued. When the dropped `touch_end` belongs to a click
  pressed while a handler was running, that click stays stuck: the script gets
  `touch` every frame until the avatar clicks again. `ll.GetTime`, `os.clock`,
  and `LLTimers` share one clock, which restarts on a reset. A mock of
  `llGetTime` answers `ll.GetTime` and `llcompat.GetTime`, as it answers
  `llGetTime` in LSL; `os.clock` and `LLTimers` keep the script's
  clock. `LLTimers` sets the script's timer, which lags as `llSetTimerEvent`'s
  does, so a script's own `timer` handler can also see ticks that arrive before
  a callback is due and run no callback.
* **List functions**: SLua answers `ll.GetListLength`, `ll.DumpList2String`,
  the `ll.List2*` readers, `ll.GetListEntryType`, `ll.DeleteSubList`,
  `ll.ListInsertList`, and `ll.ListReplaceList` (and their `llcompat`
  versions) itself, so these calls do not appear in the call log. Once a test
  mocks one, the mock answers it and rezless logs the call, as in LSL. Its
  `ctx.callOriginal` runs SLua's own function, which reads a whole number in
  a list as a float, as a direct call does.
* **Rule lists**: the [`swallowedRules`](api.md#rule-lists) check reads the
  tables a script writes for its `ll` and `llcompat` calls when the script
  loads, so it warns once for each call in the script, and `'throw'` fails the load. It follows a
  table written in the call, or kept in a local that the script uses only as
  an argument to `ll` functions. It does not follow a table the script changes,
  fills in later, passes to another function, keeps in a global or a table
  field, or gets back from a function, nor one with a `[key] = value` item. Within a table it stops at a rule, or a
  `PRIM_TYPE` shape, that comes from a variable or a call, since only the
  running script knows its value.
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
  Too few arguments raise `Fewer arguments than expected, 1 < 2` before
  rezless checks any argument's type, and rezless ignores extra arguments. That
  held for every function measured. Wrong-typed arguments raise SLua's errors.
  String parameters take strings and `uuid`s (read as their text), but not
  numbers: `ll.OwnerSay(5)` raises `string expected, got number`. Second Life
  did this for every function measured, whether SLua's type definitions write
  the parameter `string | uuid` or `string`. String parameters refuse
  `integer`s as well. Three functions implemented in SLua's own code differ, as
  measured: `ll.ToUpper` and `ll.ToLower` take a number but not a `uuid`,
  and `ll.DumpList2String`'s separator takes neither. In a list, the measured
  functions do not coerce a `uuid` or a number to a string: `ll.Dialog` reports
  such a button list as LSL does, and `ll.ParseString2List` ignores one among
  its separators and spacers. Number parameters accept numeric strings. An
  integer parameter takes a boolean as 1 or 0, except a 1-based index in `ll`;
  float, string, key, vector, and rotation parameters refuse a boolean, again
  for every function measured.
  In a list, rezless passes a whole Lua number that fits an LSL integer as an
  integer and any other number as a float, so `ll.List2CSV({1, 1.5})` is
  `1, 1.500000` and a whole number works as a JSON specifier. `ll.ListSort`,
  `ll.ListSortStrided`, `ll.ListFindList`, `ll.ListFindListNext`,
  `ll.ListFindStrided`, `ll.ListStatistics`, `ll.ListRandomize`, and
  `ll.List2ListStrided` still read every Lua number as a 32-bit float, so
  `ll.ListSort` orders whole and fractional numbers together, where LSL sorts
  each type on its own. rezless passes a boolean in a list as 1 or 0, but
  `ll.ListFindList` only matches it with another boolean and `ll.ListSort`
  orders booleans among themselves.
  A list argument that isn't a table raises `expected a table`, and one
  holding anything LSL lists can't hold raises `Don't know how to decode
  this`, or `Can't have undefined in an argument` for a `nil` in the
  middle.
  `ll.GetTexture` returns a `uuid` when the face holds a texture by key,
  and the item's name as a string when the prim holds the texture as an
  item, even if that name reads like a key. The other functions measured
  that return a name or a key are as LSL types them.
* **List results**: some entries of a list result differ from LSL's types.
  In-world probes measured these entry by entry:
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
* **Integer arguments out of range**: an integer parameter truncates a Lua
  number to a whole 64-bit number and keeps its low 32 bits, so
  `ll.IntegerToBase64(2^32 + 5)` encodes 5. A number that does not fit 64 bits
  (`1e20`, infinity, NaN) becomes 0. For a 1-based index in `ll` from 2^31 up
  or below -2^31, rezless reads the lowest integer, which lies before the start
  of any string or list: `ll.InsertString("abc", 2^31, "x")` is `"xabc"`, and
  `ll.ListFindStrided` with such a start finds nothing. The functions SLua runs
  itself (`ll.GetSubString`, `ll.List2String`, …) perform their own conversion
  unchanged.
* **Error positions**: rezless names every script's chunk `lua_script`, as in
  Second Life, regardless of the file the test loaded. A message caught by
  `pcall` reads `lua_script:12: …`, and `debug.info` and `debug.traceback`
  report the same name. A compile error still names the file, since a script
  never sees its own.
* **Integers**: there is no `integer` library, so `integer.create(7)` fails
  with `attempt to index nil with 'create'`. `ll.GetListEntryType` (and
  `llcompat.GetListEntryType`) returns an `integer`, not a number. Every other
  function measured returns numbers unless given an `integer`. An `integer`
  never equals a number, so compare with
  `tonumber(ll.GetListEntryType(list, i)) == TYPE_FLOAT`. SLua refuses `<`
  comparison with a number and concatenation on it, indexing a list
  with one gives `nil`, and an `integer` 0 counts as false. Arithmetic with a
  number gives a number. In a list it is an LSL integer. The functions SLua runs
  itself do not take a boolean as a list value:
  `ll.DumpList2String({true}, ",")` raises `non-LSL value in list`,
  `ll.List2String({true}, 1)` is `""`, and `ll.List2Float({true}, 1)` is 0.
* **What runs where**: list and math helpers that SLua implements itself
  (`ll.List2String`, `ll.DumpList2String`, `ll.Abs`, …) run in the VM.
  Everything else reaches rezless, where tests can mock it with
  `s.mock('llName', …)`.
* **Crashes and resets**: a run-time error crashes the script as in LSL. The
  prim says the same first line on `DEBUG_CHANNEL`, then `runtime error`
  (`Unknown runtime error` when the error value is not a string or a number,
  `not enough memory` when memory runs out, but not for a script's own
  `error("not enough memory")`, `Too Many Listens` for the 66th
  listen, which `pcall` can't catch). The call that ran it throws the Lua message,
  unless a mock raised the error with `ScriptError`.
  The owner's chat (`s.chat`) shows the Lua message and its traceback in
  place of `runtime error` and `not enough memory`, truncated so that the prim's
  name and the text total 1151 bytes. Scripts listening on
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
  runaway recursion ends this way, not in a stack overflow. The VM releases the
  stack a handler grew when the handler ends. A script whose code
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
  * Functions: the reporter names event handlers after their event.
  * Coverage adds its counters to the script as the globals `__rz_s`,
    `__rz_b` and `__rz_f`, and only when coverage is on. Coverage counters do
    not change reported memory use.

Not modelled yet:

* `ll.GetUsedMemory()` reads 71 bytes more than in Second Life from the
  start of a script.
* A script's globals table starts with two entries, where Second Life's
  starts with four, so new globals grow it at different points.
* A string that isn't a valid UUID becomes `nil` where SLua wants a `uuid`.
  So a mock or fixture key like `'k1'` arrives as `nil`, as an invalid key
  would in SLua.
* rezless never calls mocks of functions that SLua implements itself (see above).
* `s.global(name)` reads a table as a list of its LSL values, skipping
  nested tables and functions. It can't read a function.

`scripts/build-slua-wasm.sh` rebuilds `packages/vm/wasm/slua.wasm` from SLua's
source at that release, with the case tables `pnpm gen:case` writes in place of
SLua's own. It needs Emscripten and CMake.

## Large suites

The first script with a given source compiles it. Later scripts with the same
source and the same `coverage`, `swallowedRules` and `memoryLimit` options start
from a copy of that compiled script instead of compiling it again. With Vitest's
default `isolate: true` each test file starts without copies; with
`isolate: false`, later test files in the same worker use the copies earlier
ones made. The copies take about 64 MiB at most in each worker; past that, the
source started least recently compiles again the next time.

Vitest's `pool: 'threads'` runs test files in worker threads instead of child
processes:

```ts
export default defineConfig({ test: { pool: 'threads' } })
```

rezless runs in either pool. A suite of LSL and SLua scripts passed the same
tests and wrote the same LSL, SLua and JavaScript coverage files with
`threads` as with the default `forks`, through both `LslCoverageReporter` and
`LSL_COVERAGE=1` with `rezless-coverage`. Whether threads make a suite faster
depends on the suite, so time yours both ways.
