# SLua guestbook memory example

Run from the repository root:

```sh
pnpm exec vitest run examples/slua-memory/guestbook.test.ts
```

The root Vitest configuration resolves workspace packages to TypeScript source.
No build or development server is needed. On a fresh checkout, run
`pnpm install --frozen-lockfile --ignore-scripts` first.

`guestbook.luau` keeps the names of the last 10 visitors who touched the prim.
When the owner touches it, it says `ll.GetUsedMemory()` and `ll.GetMemoryLimit()`
to the owner.

The tests load the script with `memoryLimit: true`, so it stops with
`not enough memory` if it runs out. An SLua script's limit is 128 KiB, which
`s.memoryLimit` reads. After 3000 visitors, `s.usedMemory` stays under 10% of
that limit, and so does the figure the script reports to the owner. That
figure counts what the running handler holds, so it reads a little higher than
`s.usedMemory` does after the touch.
