#!/usr/bin/env bash
# Draws each projection a pull request changed and keeps one PR comment with
# the pictures. Runs from .github/workflows/projections-comment.yml after CI,
# on the default branch's code: it reads the PR's `projections` artifact as
# data and never runs the PR's code.
#
#   scripts/projections-comment.sh <ci-run-id> <pr-number>
#
# Needs GH_TOKEN and GITHUB_REPOSITORY, and the projections CLI and git
# checkout of the repository. DRY_RUN=1 draws into $OUT and prints the comment
# instead of pushing images or commenting.
set -euo pipefail

run_id=$1
pr=$2
repo=${GITHUB_REPOSITORY:?}
out=${OUT:-$(mktemp -d)}
images_branch=${IMAGES_BRANCH:-projections-images}
marker='<!-- projections-diff -->'
head_dir="$out/head"
draw_dir="$out/images"
mkdir -p "$draw_dir"

if ! gh run download "$run_id" -R "$repo" -n projections -D "$head_dir" 2>/dev/null; then
  echo "CI run $run_id uploaded no projections artifact (a docs-only change skips it)."
  exit 0
fi
manifest="$head_dir/projections.artifact.json"

kind=$(jq -r '.subject.kind' "$manifest")
number=$(jq -r '.subject.number' "$manifest")
if [[ $kind != pull-request || $number != "$pr" ]]; then
  echo "::error::The artifact describes $kind #$number, not pull request #$pr."
  exit 1
fi
base=$(jq -r '.subject.base' "$manifest")
revision=$(jq -r '.subject.revision' "$manifest")
for sha in "$base" "$revision"; do
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "::error::Bad commit in the manifest: $sha"; exit 1; }
done
git fetch --quiet --no-tags --depth=2 origin "$base" "$revision"

changed=()
unchanged=()
failed=()
sections=""
while IFS=$'\t' read -r id status; do
  title=$(jq -r '.projection.title // empty' "$head_dir/projections/$id.json" 2>/dev/null || true)
  title=${title:-$id}
  if [[ $status != extracted ]]; then
    failed+=("$title: CI didn't extract it ($status)")
    continue
  fi
  compare=(projections compare --ci --artifact "$head_dir" --workspace none -p "$id" "$base..$revision")
  if ! "${compare[@]}" --json --output "$out/$id.json" --png "$draw_dir/$id.light.png" >"$out/$id.log" 2>&1; then
    failed+=("$title: $(grep -m1 -i 'error' "$out/$id.log" || tail -1 "$out/$id.log")")
    continue
  fi
  if [[ $(jq '.comparison.changes | length' "$out/$id.json") == 0 ]]; then
    unchanged+=("$title")
    rm -f "$draw_dir/$id.light.png"
    continue
  fi
  "${compare[@]}" --png "$draw_dir/$id.dark.png" --theme dark >>"$out/$id.log" 2>&1 || true
  counts=$(jq -r '
    [.comparison.changes[] | select(.collection == "entities") | .status]
    | group_by(.) | map("\(length) \(.[0])") | join(" · ")' "$out/$id.json")
  changed+=("$id")
  sections+=$'\n'"### $title"$'\n\n'"${counts:-relationships changed}"$'\n\n'"@@IMAGE:$id@@"$'\n'
done < <(jq -r '.projections[] | [.id, .status] | @tsv' "$manifest")

existing=""
if [[ ${DRY_RUN:-} != 1 ]]; then
  existing=$(gh api --paginate "repos/$repo/issues/$pr/comments" \
    --jq ".[] | select(.user.type == \"Bot\" and (.body | startswith(\"$marker\"))) | .id" | head -1)
fi
if [[ ${#changed[@]} == 0 && -z $existing && ${#failed[@]} == 0 ]]; then
  echo "No projection changed; no comment to post."
  exit 0
fi

image_ref=""
if [[ ${#changed[@]} -gt 0 && ${DRY_RUN:-} != 1 ]]; then
  pages="$out/pages"
  remote="https://x-access-token:${GH_TOKEN}@github.com/$repo.git"
  if git ls-remote --exit-code --heads "$remote" "$images_branch" >/dev/null; then
    git clone --quiet --depth=1 --branch "$images_branch" "$remote" "$pages"
  else
    git init --quiet -b "$images_branch" "$pages"
    git -C "$pages" remote add origin "$remote"
  fi
  dest="pull/$pr/${revision:0:12}"
  mkdir -p "$pages/$dest"
  cp "$draw_dir"/*.png "$pages/$dest/"
  git -C "$pages" add -A
  git -C "$pages" -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --quiet -m "Projections for #$pr at ${revision:0:12}"
  for attempt in 1 2 3; do
    git -C "$pages" push --quiet origin "HEAD:$images_branch" && break
    [[ $attempt == 3 ]] && { echo "::error::Could not push the images."; exit 1; }
    git -C "$pages" pull --quiet --rebase origin "$images_branch"
  done
  image_ref="https://raw.githubusercontent.com/$repo/$(git -C "$pages" rev-parse HEAD)/$dest"
fi

for id in "${changed[@]}"; do
  light="${image_ref:-$draw_dir}/$id.light.png"
  dark="${image_ref:-$draw_dir}/$id.dark.png"
  [[ -f $draw_dir/$id.dark.png ]] || dark=$light
  picture="<picture><source media=\"(prefers-color-scheme: dark)\" srcset=\"$dark\"><img alt=\"$id\" src=\"$light\"></picture>"
  sections=${sections//"@@IMAGE:$id@@"/$picture}
done

body="$marker"$'\n'"## Projections"$'\n\n'
if [[ ${#changed[@]} == 0 ]]; then
  body+="No projection changed in ${revision:0:12}."$'\n'
else
  body+="What ${revision:0:12} changes, against ${base:0:12}:"$'\n'"$sections"
fi
if [[ ${#unchanged[@]} -gt 0 ]]; then
  body+=$'\n'"Unchanged: $(IFS=,; echo "${unchanged[*]}" | sed 's/,/, /g')."$'\n'
fi
if [[ ${#failed[@]} -gt 0 ]]; then
  body+=$'\n'"Couldn't compare:"$'\n'
  for line in "${failed[@]}"; do body+="- $line"$'\n'; done
fi
body+=$'\n'"<sub>Explore it: \`projections compare --ci --all ${revision:0:12}^1..${revision:0:12}\`</sub>"$'\n'

if [[ ${DRY_RUN:-} == 1 ]]; then
  printf '%s' "$body"
  exit 0
fi
if [[ -n $existing ]]; then
  gh api -X PATCH "repos/$repo/issues/comments/$existing" -f body="$body" >/dev/null
else
  gh api "repos/$repo/issues/$pr/comments" -f body="$body" >/dev/null
fi
echo "Commented on #$pr."
