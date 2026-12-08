#!/usr/bin/env bash
# Decide whether a changed path can affect the build or the tests.
#
# CI skips the suite only when every changed path is docs-only. Anything
# else runs the full suite, including a path this script does not recognise.
#
#   scripts/ci-docs-paths.sh --self-test
#   scripts/ci-docs-paths.sh --one PATH          # exit 0 if docs-only
#   scripts/ci-docs-paths.sh --nul               # NUL-delimited paths on stdin
#
# --nul prints "docs-only: <path>" or "source: <path>" and exits 1 if any
# path is source. An empty stream is docs-only.
set -euo pipefail

# Return 0 when the path cannot change build or test results.
docs_only() {
  local path="$1"
  # An empty name is not a docs path. Fail closed.
  [[ -n "$path" ]] || return 1
  case "$path" in
    # rlv-coverage-doc.test.ts compares this file to renderRlvCoverage().
    docs/rlv-coverage.md) return 1 ;;
    # The workflows are the suite. A comment-only edit still runs it.
    .github/workflows | .github/workflows/*) return 1 ;;
    # Lint config is the lint job. A comment-only edit still lints.
    .oxlintrc.json | .oxlintrc.jsonc | oxlint.config.ts | oxlint.config.mts) return 1 ;;
    # Codegen, vendored inputs, and anything the compiler or tests read.
    scripts | scripts/*) return 1 ;;
    vendor | vendor/*) return 1 ;;
    */src/* | */native/* | */wasm/* | */test/* | */tests/* | */fixtures/*) return 1 ;;
    src/* | native/* | wasm/* | test/* | tests/* | fixtures/*) return 1 ;;
  esac
  case "$path" in
    # Markdown, including CONTRIBUTING.md, READMEs, CHANGELOG.md,
    # .github/PULL_REQUEST_TEMPLATE.md, and other template bodies.
    # Not licence texts: licence-files.test.ts asserts LICENSE, NOTICE,
    # the package copies, vendor/LICENSE-unicode, and
    # packages/vm/wasm/THIRD-PARTY-LICENSES.txt.
    *.md | CONTRIBUTING) return 0 ;;
    # Issue and pull request template directories, including config that
    # is not markdown. A template file named *.md is already covered above.
    .github/ISSUE_TEMPLATE | .github/ISSUE_TEMPLATE/*) return 0 ;;
    .github/PULL_REQUEST_TEMPLATE | .github/PULL_REQUEST_TEMPLATE/*) return 0 ;;
    .github/CODEOWNERS | .github/FUNDING.yml) return 0 ;;
    # Dependabot's schedule does not change install, build, or test output.
    .github/dependabot.yml | .github/dependabot.yaml) return 0 ;;
    # Screenshots and diagrams next to the docs. Images anywhere else stay source.
    docs/*.png | docs/*.jpg | docs/*.jpeg | docs/*.gif | docs/*.svg | docs/*.webp) return 0 ;;
    *) return 1 ;;
  esac
}

classify_nul() {
  local any=0 path
  while IFS= read -r -d '' path; do
    if docs_only "$path"; then
      printf 'docs-only: %s\n' "$path"
    else
      printf 'source: %s\n' "$path"
      any=1
    fi
  done
  return "$any"
}

self_test() {
  local status=0 path nul_out
  local -a docs=(
    README.md
    CHANGELOG.md
    CONTRIBUTING.md
    CONTRIBUTING
    CODE_OF_CONDUCT.md
    docs/guide.md
    docs/img/screen.png
    docs/img/screen.jpg
    docs/img/screen.jpeg
    docs/img/screen.gif
    docs/img/screen.svg
    docs/img/screen.webp
    packages/vm/README.md
    packages/parser/README.md
    packages/vitest/README.md
    examples/rlv/README.md
    examples/leash/README.md
    examples/experience-kv/README.md
    examples/rlv-wear/README.md
    .github/ISSUE_TEMPLATE/bug.md
    .github/ISSUE_TEMPLATE/config.yml
    .github/ISSUE_TEMPLATE/feature.md
    .github/ISSUE_TEMPLATE/documentation.md
    .github/ISSUE_TEMPLATE/nested/extra.yml
    .github/PULL_REQUEST_TEMPLATE.md
    .github/pull_request_template.md
    .github/PULL_REQUEST_TEMPLATE/form.md
    .github/CODEOWNERS
    .github/FUNDING.yml
    .github/dependabot.yml
    .github/dependabot.yaml
    .github/SECURITY.md
  )
  local -a source=(
    docs/rlv-coverage.md
    .github/workflows/ci.yml
    .github/workflows/release.yml
    .oxlintrc.json
    .oxlintrc.jsonc
    oxlint.config.ts
    oxlint.config.mts
    .github/workflows/README.md
    scripts/gen-stubs.ts
    scripts/ci-docs-paths.sh
    scripts/README.md
    vendor/lsl_definitions.yaml
    vendor/UnicodeData-2.1.5.txt
    vendor/LICENSE-unicode
    vendor/LICENSE-lsl-definitions
    vendor/README.md
    package.json
    packages/vm/package.json
    packages/parser/package.json
    packages/vitest/package.json
    examples/hello/package.json
    examples/hello/hello.lsl
    examples/hello/hello.test.ts
    examples/slua-greeter/greeter.luau
    examples/coverage/voter.lsl
    pnpm-lock.yaml
    pnpm-workspace.yaml
    tsconfig.base.json
    packages/vm/tsconfig.json
    packages/parser/tsconfig.json
    vitest.config.ts
    packages/vm/src/index.ts
    packages/vm/src/notes.md
    packages/parser/src/generated/event-names.ts
    packages/vm/test/licence-files.test.ts
    packages/vm/test/slua-conformance/fixtures/LICENSE
    packages/vitest/test/fixtures/avatar-ray-hits.json
    packages/vm/native/slua-bridge.cpp
    packages/vm/native/case-tables.inc
    packages/vm/wasm/slua.wasm
    packages/vm/wasm/THIRD-PARTY-LICENSES.txt
    LICENSE
    NOTICE
    packages/parser/LICENSE
    packages/parser/NOTICE
    packages/vitest/LICENSE
    packages/vitest/NOTICE
    packages/vm/LICENSE
    packages/vm/NOTICE
    .gitignore
    release-please-config.json
    .release-please-manifest.json
  )
  for path in "${docs[@]}"; do
    if ! docs_only "$path"; then
      echo "expected docs-only: $path" >&2
      status=1
    fi
  done
  for path in "${source[@]}"; do
    if docs_only "$path"; then
      echo "expected source: $path" >&2
      status=1
    fi
  done

  if nul_out="$(printf 'README.md\0CONTRIBUTING.md\0' | classify_nul)"; then
    [[ "$nul_out" == *"docs-only: README.md"* && "$nul_out" == *"docs-only: CONTRIBUTING.md"* ]] || {
      echo "docs-only stream was mislabelled: $nul_out" >&2
      status=1
    }
  else
    echo "docs-only stream should exit 0" >&2
    status=1
  fi
  if printf 'README.md\0LICENSE\0' | classify_nul >/dev/null; then
    echo "a stream that includes LICENSE should exit 1" >&2
    status=1
  fi
  if ! printf '' | classify_nul >/dev/null; then
    echo "an empty stream should exit 0" >&2
    status=1
  fi
  return "$status"
}

case "${1:-}" in
  --self-test) self_test ;;
  --nul) classify_nul ;;
  --one)
    [[ $# -eq 2 ]] || {
      echo "usage: scripts/ci-docs-paths.sh --one PATH" >&2
      exit 2
    }
    docs_only "$2"
    ;;
  *)
    echo "usage: scripts/ci-docs-paths.sh --self-test | --nul | --one PATH" >&2
    exit 2
    ;;
esac
