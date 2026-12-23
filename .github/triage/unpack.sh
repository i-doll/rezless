#!/usr/bin/env bash
# Adds the dependencies installed by the deps job to this checkout: only installed packages and
# build output, only files the checkout lacks, and no link that leads out of the checkout.
# The archive is unpacked into an empty folder first, so a link in it can't be used to write
# anywhere else; only what passes the checks is copied in.
# Usage: unpack.sh <archive> <checkout>
set -euo pipefail
archive=$1
ws=$(cd "$2" && pwd -P)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

allowed='^((packages|examples)/[^/]+/)?(node_modules|dist)(/|$)|^(packages|examples)/[^/]+/tsconfig\.tsbuildinfo$|^packages/[^/]+/test/fixtures/[^/]+/node_modules(/|$)'
# Plain folders on the way to those.
parents='^(packages|examples)(/[^/]+(/test(/fixtures(/[^/]+)?)?)?)?$'
refuse() {
  echo "Refused the dependencies: $1"
  exit 1
}

entries=$(tar -tzf "$archive" | sed 's#^\./##')
strays=$(grep -Ev "$allowed" <<< "$entries" || true)
[ -z "$strays" ] || refuse "they hold files outside installed packages and build output."
! grep -Eq '(^|/)\.\.(/|$)|^/' <<< "$entries" || refuse "a path leaves the archive."

tar -xzf "$archive" -C "$stage" --no-same-owner --no-same-permissions || refuse "they could not be unpacked."

while IFS= read -r -d '' path; do
  rel=${path#"$stage"/}
  if ! grep -Eq "$allowed" <<< "$rel"; then
    if [ -L "$path" ] || [ ! -d "$path" ] || ! grep -Eq "$parents" <<< "$rel"; then
      refuse "something landed outside installed packages and build output: $rel"
    fi
  fi
  if [ -L "$path" ]; then
    target=$(readlink -- "$path")
    case "$target" in /*) refuse "a link points to an absolute path: $rel" ;; esac
    resolved=$(realpath -m -- "$ws/$(dirname -- "$rel")/$target")
    case "$resolved" in "$ws" | "$ws"/*) ;; *) refuse "a link leads out of the checkout: $rel" ;; esac
    case "${resolved#"$ws"}/" in /.git/* | /.github/*) refuse "a link leads into .git or .github: $rel" ;; esac
  elif [ ! -d "$path" ] && [ ! -f "$path" ]; then
    refuse "they hold something that is not a file, folder or link: $rel"
  fi
done < <(find "$stage" -mindepth 1 -print0)

# Nothing in the stage sits under a link, so copying it in writes only where its names say.
tar -C "$stage" -cf - . | tar -C "$ws" -xf - --keep-old-files --no-same-owner --no-same-permissions
