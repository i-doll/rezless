# Contributing to rezless

Thanks for helping. rezless is a Vitest-style test framework for Second Life LSL and SLua scripts. This is how to set up, pick up an issue, and open a pull request.

## Development setup

### Prerequisites

- **Node.js** `^22.12.0`, `^24.0.0`, or `>=26.0.0` (`engines` in `package.json`). CI runs the suite on Node 22, 24, and 26.
- **pnpm** 10.28.2 (`packageManager` in `package.json`; CI installs that exact version).

### Install and build

From the repository root:

```sh
pnpm install
```

`pnpm install` runs the `prepare` script (`pnpm gen && pnpm build`), which regenerates the LSL definition tables and compiles the packages.

### Scripts

| Script | What it runs |
| --- | --- |
| `pnpm gen` | Regenerates LSL constant, function, and event tables from `vendor/lsl_definitions.yaml` into `packages/vm/src/generated/` and `packages/parser/src/generated/`. |
| `pnpm gen:case` | Regenerates the `llToLower` / `llToUpper` case tables from `vendor/UnicodeData-2.1.5.txt`. |
| `pnpm build` | `pnpm -r build` — `tsc` in `@rezless/parser`, `@rezless/vm`, and `@rezless/vitest`. |
| `pnpm typecheck` | `pnpm -r typecheck` — `tsc --noEmit` in every workspace package that defines the script (the three libraries, plus examples that have a `typecheck` script). |
| `pnpm test` | `vitest run` — the full suite, once. |
| `pnpm test:watch` | `vitest` — watch mode. |
| `pnpm test:coverage` | `vitest run --coverage`. This is what the coverage job in CI runs. |
| `pnpm lint` | `oxlint` — correctness rules for the authored TypeScript in the whole workspace. |
| `pnpm lint:fix` | `oxlint --fix` — the fixes oxlint can apply on its own. |

There is no formatter and no `format` script. Match the style of the code around your change. `pnpm lint` reads [`.oxlintrc.json`](.oxlintrc.json): the eslint, typescript, unicorn, and oxc plugins, with the correctness category as errors. It skips `pnpm gen` output (`packages/vm/src/generated/` and `packages/parser/src/generated/`), the `pnpm gen:case` table (`packages/vm/src/values/case-tables.ts`), `vendor/`, and build output (`dist/`, the root `coverage/` report, and the other paths in that file). The example package `examples/coverage/` is linted.

CI builds before it typechecks. The workspace packages expose types only through `dist/*.d.ts`, so run `pnpm build` before `pnpm typecheck` when `dist` is missing.

### Tests

The root `vitest.config.ts` includes:

- `packages/*/test/**/*.test.ts` — the parser (`packages/parser/test/`), the VM (`packages/vm/test/`, including the SLua conformance fixtures), and the Vitest integration suite (`packages/vitest/test/`, where most behavior tests live)
- `examples/*/**/*.test.ts` — the example projects

Run a single file the way CI does:

```sh
pnpm vitest run packages/vitest/test/rez.test.ts
```

### Generated files

CI runs `pnpm gen` and fails if `packages/vm/src/generated/` or `packages/parser/src/generated/` differ from a fresh run. If you change `vendor/lsl_definitions.yaml`, run `pnpm gen` and commit the result. Leave the generated files alone otherwise.

## Picking up work

Assign the issue to the person who will work on it before they start. That is how an issue is claimed. If it is already assigned to someone else, leave it.

If you can assign issues, assign it to yourself. If you cannot, comment and ask a maintainer to assign it to you.

Issues live at <https://github.com/i-doll/rezless/issues>. Use the templates in [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/): a bug, a feature, or a documentation change. These are the labels on the repository, with the descriptions set there:

| Label | Meaning |
| --- | --- |
| `bug` | Something isn't working |
| `enhancement` | New feature or request |
| `needs-triage` | A maintainer still needs to evaluate it |
| `needs-info` | Waiting on the reporter for more information |
| `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | Needs a human: a decision, judgment, or manual work |
| `good first issue` | Good for newcomers |
| `help wanted` | Extra attention is needed |
| `in-world` | Needs checking in Second Life |
| `documentation` | Improvements or additions to documentation |
| `inconclusive` | Measured, but no reproducible rule was found |
| `question` | Further information is requested |
| `duplicate` | This issue or pull request already exists |
| `invalid` | This doesn't seem right |
| `wontfix` | This will not be worked on |

The templates open with `needs-triage`. Wait on that label until a maintainer or AI triage has looked, and on `needs-info` until the reporter answers. An issue is ready to implement when its **To do** list is specific enough to follow without more questions, including which tests to add or leave alone. Replace `needs-triage` with `ready-for-agent` then, and assign it before starting. Read `in-world` and `ready-for-human` issues before writing code: they may need a Second Life check or a judgment call. Add `in-world` when the report depends on something only Second Life can show.

## Pull requests

Keep each pull request small and scoped to one issue. The description starts from [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md).

- Change only what that issue asks for. Leave unrelated files alone, and don't refactor, reformat, or redesign output or APIs past what the issue asks.
- Link the issue in the description, and say what changed and why.
- Add or update unit tests when behavior changes. Put them with the existing tests for that package.
- CI has to pass. On every pull request the title and every commit message are [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary` or `type: summary`, with an optional `!` before the colon for a breaking change. Allowed types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, and `revert`. For example, `fix(vm): describe the behavior change`.
- Sign every commit. `main` only accepts signed commits, so a pull request with an unsigned commit can't merge even after CI and review pass. GitHub explains how to [sign commits](https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits) with a GPG, SSH or S/MIME key, and `git config commit.gpgsign true` signs every commit from then on. To sign commits you have already pushed, run `git rebase --exec 'git commit --amend --no-edit -S' $(git merge-base HEAD origin/main)` and force-push.
- When the change can affect the build, the tests, or the linter, CI also checks:
  - `pnpm install --frozen-lockfile`. Commit `pnpm-lock.yaml` if dependencies change.
  - Generated files match a fresh `pnpm gen`.
  - `pnpm lint`.
  - `pnpm build`, `pnpm typecheck`, `pnpm test` on Node 22, 24, and 26, and `pnpm test:coverage`.
- A change that only touches documentation skips those jobs. The list is [`scripts/ci-docs-paths.sh`](scripts/ci-docs-paths.sh): markdown (this guide, READMEs, the changelog), issue and pull request templates, and a few other GitHub files the suite does not read. The required `ci` check still passes. `LICENSE`, `NOTICE`, and `docs/rlv-coverage.md` still run the suite, because tests read them. Workflow files, package manifests, the lint config (`.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.ts`, `oxlint.config.mts`), and anything else run the suite, including lint. A lint failure fails `ci`. Pushes to `main` use the same filter, and a push that changes source still records coverage.

You don't need to update `CHANGELOG.md`. [release-please](https://github.com/googleapis/release-please) opens the release pull request and writes the changelog from conventional commit messages.

## AI-assisted and automated contributions

AI-assisted and automated contributions are welcome when a human has reviewed the change and understands it, the pull request follows the scope rules above, and the author can respond to review.

Low-effort or unsolicited drive-by pull requests — including bots farming `good first issue` labels — may be closed without review.

## Reporting bugs and requesting features

Open an issue at <https://github.com/i-doll/rezless/issues> and pick a template. The same sections are what an automated report should contain:

- **Summary.** What is wrong or missing.
- **Repro.** For a bug, a small test or the command you ran, and what it printed.
- **Expected.** What Second Life or the API does instead. **Workaround.** if you have one.
- **Proposal.** For a feature, the behavior or API you want.
- **To do.** The concrete steps, once they are known.
- The rezless version you checked, as `Checked against @rezless/vitest / @rezless/vm`.

Some issues are triaged by AI soon after they are opened. It leaves a comment that starts with "This was generated by AI during triage.", sets the labels and suggests what happens next. A maintainer can change its labels or its call, and you can reply to it like any other comment.

## License

rezless is [MIT](LICENSE). Third-party code and data — the LSL definitions, the Unicode case tables, and the SLua WebAssembly build — are attributed in [NOTICE](NOTICE).
