#!/bin/bash
# Runs the reproduction tests that triage wrote, in a container with no network, no
# credentials and no environment from the runner. The checkout is mounted read-only
# with .git hidden. prepare.mjs installs a copy outside the checkout with the
# placeholders filled in; that copy is the only command Claude may run.
set -euo pipefail

workspace='@WORKSPACE@'
image='@IMAGE@'
tests=packages/vitest/test/triage-repro

if [ "$#" -ne 0 ]; then
  echo "This command takes no arguments. It runs every test file in $tests/." >&2
  exit 2
fi
if ! compgen -G "$workspace/$tests/*.test.ts" >/dev/null; then
  echo "No test files: write them as $tests/<name>.test.ts first." >&2
  exit 2
fi

git_mount=(--mount "type=tmpfs,dst=/work/.git")
[ -f "$workspace/.git" ] && git_mount=(--mount "type=bind,src=/dev/null,dst=/work/.git,readonly")

name="triage-repro-$$-$RANDOM"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

# env -i: the docker client itself gets no tokens either.
env -i PATH=/usr/bin:/bin HOME=/nonexistent timeout --kill-after=10 300 docker run --rm --name "$name" \
  --network none \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --read-only \
  --user "$(id -u):$(id -g)" \
  --pids-limit 256 \
  --memory 3g \
  --cpus 2 \
  --tmpfs /tmp:rw,size=256m \
  --mount "type=bind,src=$workspace,dst=/work,readonly" \
  "${git_mount[@]}" \
  --workdir /work \
  --env HOME=/tmp \
  --env CI=1 \
  --env NO_COLOR=1 \
  "$image" \
  timeout -s KILL 240 node node_modules/vitest/vitest.mjs run --configLoader runner "$tests" 2>&1 \
  | tail -c 30000
