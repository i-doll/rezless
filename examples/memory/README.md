# Guestbook memory example

Run from the repository root:

```sh
pnpm exec vitest run examples/memory/guestbook.test.ts
```

The root Vitest configuration resolves workspace packages to TypeScript source.
No build or development server is needed. On a fresh checkout, run
`pnpm install --frozen-lockfile --ignore-scripts` first.

`guestbook.lsl` keeps the names of the last 10 visitors who touched the prim.
When the owner touches it, it says `llGetUsedMemory()` and `llGetMemoryLimit()`
to the owner.

The tests load the script with `memoryLimit: true`, so it stops with a
Stack-Heap Collision if it runs out of memory. A Mono script's limit is 64 KiB,
which `s.memoryLimit` reads. After 3000 visitors, `s.usedMemory` stays under
10% of that limit, and so does the figure the script reports to the owner.
Without the 10-name cap, the list fills the script's memory long before then.
