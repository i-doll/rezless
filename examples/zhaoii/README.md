# ZHAOII animation overrider example

Run from the repository root:

```sh
pnpm exec vitest run examples/zhaoii
```

The root Vitest configuration resolves workspace packages to TypeScript source.
No build or development server is needed. On a fresh checkout, run
`pnpm install --frozen-lockfile --ignore-scripts` first.

ZHAOII is a long-standing Second Life animation overrider HUD: a root prim and
seven buttons running eleven scripts that read an animation notecard and
replace the built-in stand, walk, run, fly, sit and water animations. These
tests run it unmodified. The scripts, layouts and Empty notecard in `zhaoii/`
are copied byte for byte from SVN r4 of the ZHAOII project
(`zhaoii/SOURCE.md` has the address), and `vendored.test.ts` fails if any file
changes. The vendored folder is GPL, version 2 (`zhaoii/COPYING`); the test
code and fixture around it are MIT like the rest of rezless.

`hud.ts` builds the HUD as a linkset worn by an avatar in a `World`, with the
attach-time position handler, notecards and inventory textures in place. A test
loads a notecard through the Load dialog, then drives the avatar with held keys,
flying, water, sitting and goals, and checks what ZHAOII starts and stops, what it
says to the owner, which dialogs it shows and which textures its buttons wear.

## What the tests cover

- `load.test.ts`: the Load dialog, reading and caching a notecard, a changed
  card, a second card loaded while walking, comma lists in a slot, and the
  refusals for too many cards or a name over 24 bytes.
- `attach.test.ts`: the permission request and control grab on wear, the
  Override activated message, the button offsets for the attach point, and
  Hide then Menu.
- `locomotion.test.ts`: standing, walking, running, crouching, turning,
  jumping and landing, taking off, hovering and flying, flying to a goal,
  falling and the three landings, and re-wearing while walking or hovering.
- `water.test.ts`: hovering, flying and swimming under water, and an
  animation from another worn script that pauses the override.
- `stands.test.ts`: the 40 s stand cycle through all five stands, NextStand,
  a switch due while walking, and typing holding off the switch.
- `sit.test.ts`: sitting on an object and on the ground, SitOnOff, and the
  Sit, Walk and GroundSit dialogs.
- `onoff.test.ts`: Off stopping the overrides and, 2 s later, Main and Cache;
  On starting them again; MenuHide swapping its texture; and a second avatar
  touching each of the eight prims with no effect.

## ZHAOII bugs pinned on purpose

Tests named `original ZHAOII: ...` pin behaviour that is a bug in ZHAOII
itself, as Second Life showed it, so a change in the VM that hides one fails
loudly:

- Re-wearing while standing, walking or hovering leaves no animation until the
  state changes.
- Turning On in the same stand plays no override until the state changes.
- Striding and Walking share walk 1.
- A card removed after the Load dialog opened is reported as missing.
- A comma in a slot shifts the later slots when the card is reloaded from the
  cache.
- A sit name cut to 24 characters matches only within the first 24 slots, and
  the GroundSit dialog lists the sit animations.
- Swim up keeps playing after climbing out of the water while the state stays
  Hovering Up.

## What is not simulated

Animation rendering, priorities and blending are not simulated. The tests check
which animations the script started and stopped and which are in the avatar's
playing list, not how they look. Timing comes from ZHAOII's own timers and
from the Second Life wiki; the tests wait for state inside generous windows
instead of fitting latencies measured in-world.

Each comment starting `In-world:` names the case in a run of this HUD on the
Aditi test grid and says what Second Life did.

## Known differences

Two tests are marked `it.fails` because rezless differs from Second Life. Each
passes again once the issue is fixed, and the marker is then removed:

- [#981](https://github.com/i-doll/rezless/issues/981): detaching the HUD does
  not stop the animations its scripts started. Second Life stops them.
- [#982](https://github.com/i-doll/rezless/issues/982): releasing a back-walk
  does not read Turning Left before Standing. Second Life does.

[#980](https://github.com/i-doll/rezless/issues/980): one-shot animations such as
clap never expire in rezless. The tests avoid it by asserting that an override
starts and that the previous one was stopped, never that a one-shot has ended.

## Left out

A crouch-walk case for ZHAOII's low-speed hack is not included. Second Life
reads CrouchWalking at 2.0 m/s against the region edge, so the speed check the
hack relies on never applies there.
