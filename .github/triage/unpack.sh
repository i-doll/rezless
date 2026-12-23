#!/usr/bin/env bash
# Adds the dependencies installed by the deps job to this checkout: only installed packages and
# build output, only files the checkout lacks, and no link that leads out of the checkout.
# Usage: unpack.sh <archive> <checkout>
set -euo pipefail
archive=$1
ws=$(cd "$2" && pwd -P)

allowed='^(\./)?((packages|examples)/[^/]+/)?(node_modules|dist)(/|$)|^(\./)?(packages|examples)/[^/]+/tsconfig\.tsbuildinfo$|^(\./)?packages/[^/]+/test/fixtures/[^/]+/node_modules(/|$)'
entries=$(tar -tzf "$archive")
strays=$(grep -Ev "$allowed" <<< "$entries" || true)
if [ -n "$strays" ] || grep -Eq '(^|/)\.\.(/|$)' <<< "$entries"; then
  echo "Refused the dependencies: they hold files outside installed packages and build output."
  exit 1
fi

tar -xzf "$archive" -C "$ws" --keep-old-files --no-same-owner --no-same-permissions

bad=0
while IFS= read -r -d '' link; do
  target=$(realpath -m -- "$link")
  case "$target" in
    "$ws" | "$ws"/*) ;;
    *) echo "Refused a link that leads out of the checkout: ${link#"$ws"/}"; bad=1 ;;
  esac
done < <(find "$ws" -path "$ws/.git" -prune -o -type l -print0)
exit "$bad"
