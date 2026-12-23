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

# Where a path ends up once the stage is copied in: the checkout's own entries win, as the copy
# keeps them, and every link on the way is followed, the archive's and the checkout's alike.
destination() {
  local todo=$1 cur='' part target hops=0
  while [ -n "$todo" ]; do
    part=${todo%%/*}
    if [ "$part" = "$todo" ]; then todo=''; else todo=${todo#*/}; fi
    case "$part" in
      '' | .) continue ;;
      ..)
        [ -n "$cur" ] || return 1
        if [[ $cur == */* ]]; then cur=${cur%/*}; else cur=''; fi
        continue ;;
    esac
    local next=${cur:+$cur/}$part
    if [ -L "$ws/$next" ]; then
      target=$(readlink -- "$ws/$next")
    elif [ ! -e "$ws/$next" ] && [ -L "$stage/$next" ]; then
      target=$(readlink -- "$stage/$next")
    else
      cur=$next
      continue
    fi
    hops=$((hops + 1))
    [ "$hops" -le 40 ] || return 1
    case "$target" in
      "$ws") target=. ; cur='' ;;
      "$ws"/*) target=${target#"$ws"/} ; cur='' ;;
      /*) return 1 ;;
    esac
    todo=$target${todo:+/$todo}
  done
  printf '%s\n' "$cur"
}

while IFS= read -r -d '' path; do
  rel=${path#"$stage"/}
  dest=$(destination "$rel") || refuse "a chain of links leads out of the checkout or round in a loop: $rel"
  case "$dest/" in .git/* | .github/*) refuse "a chain of links leads into .git or .github: $rel" ;; esac
done < <(find "$stage" -mindepth 1 -type l -print0)

# Nothing in the stage sits under a link, so copying it in writes only where its names say.
tar -C "$stage" -cf - . | tar -C "$ws" -xf - --keep-old-files --no-same-owner --no-same-permissions
