# rezless

A **Vitest-style test framework for LSL** (Linden Scripting Language).

Tests run in-process with a virtual clock and mockable `ll*` calls,
without Second Life or OpenSim.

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

Testing an LSL script in-world requires rezzing it and driving it by hand.
rezless runs scripts inside TypeScript Vitest suites with a virtual clock and
mockable `ll*` calls. Its matchers check chat output, state transitions, HTTP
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

`vitest` is a peer dependency. Import from the package in a test file:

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

## Documentation

- [API](docs/api.md): `loadScript`, experience key-value controls, the `Script` handle and the custom matchers.
- [Linksets and worlds](docs/linksets.md): `loadLinkset`, editing a prim's contents, rezzing inventory objects and several objects in a `World`.
- [Avatars](docs/avatars.md): avatar names and info, sitting and teleporting, moving by held keys, animations, parcels, land and money.
- [SLua scripts](docs/slua.md): how rezless runs SLua and where it differs from LSL.
- [Functions and coverage](docs/coverage.md): the implemented `ll*` functions and the LSL and SLua coverage reporters.
- [RLV/RLVa viewer fixtures](docs/rlv.md): viewer fixtures and giving an object to another owner. The [RLV/RLVa coverage matrix](docs/rlv-coverage.md) lists every command form.

## Examples

[`examples/`](examples) holds working scripts with tests:

- [hello](examples/hello) and [greeter](examples/greeter): chat, touches, states and a timer.
- [slua-greeter](examples/slua-greeter), [slua-menu](examples/slua-menu), [slua-multi-script](examples/slua-multi-script), [slua-settings](examples/slua-settings) and [slua-coverage](examples/slua-coverage): SLua scripts.
- [long-press](examples/long-press), [keypad](examples/keypad), [menu](examples/menu) and [remote](examples/remote): touches, dialogs and commands.
- [fetcher](examples/fetcher) and [http-in](examples/http-in): outgoing and incoming HTTP.
- [hud](examples/hud) and [nametag](examples/nametag): attachments, the camera and `dataserver`.
- [mocking](examples/mocking): patterns for `script.mock(...)`.
- [rlv](examples/rlv/README.md), [rlv-wear](examples/rlv-wear/README.md) and [leash](examples/leash/README.md): RLV/RLVa viewer fixtures.
- [experience-kv](examples/experience-kv/README.md): an Experience key-value store.
- [scoreboard](examples/scoreboard), [multi-script](examples/multi-script) and [json](examples/json): Linkset Data, several scripts and JSON.
- [coverage](examples/coverage): coverage tracking.
- [memory](examples/memory/README.md) and [slua-memory](examples/slua-memory/README.md): checking a script's memory use against its limit.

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
