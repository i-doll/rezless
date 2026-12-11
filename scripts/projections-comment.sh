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
base_dir="$out/base"
draw_dir="$out/images"
mkdir -p "$draw_dir"

find_comment() {
  [[ ${DRY_RUN:-} == 1 ]] && return
  gh api --paginate "repos/$repo/issues/$pr/comments" \
    --jq ".[] | select(.user.type == \"Bot\" and (.body | startswith(\"$marker\"))) | .id" | head -1
}

post_comment() {
  local body=$1 existing=$2
  if [[ ${DRY_RUN:-} == 1 ]]; then
    printf '%s' "$body"
  elif [[ -n $existing ]]; then
    gh api -X PATCH "repos/$repo/issues/comments/$existing" -f body="$body" >/dev/null
    echo "Updated the comment on #$pr."
  else
    gh api "repos/$repo/issues/$pr/comments" -f body="$body" >/dev/null
    echo "Commented on #$pr."
  fi
}

run_head=$(gh api "repos/$repo/actions/runs/$run_id" --jq .head_sha)
pr_head=$(gh api "repos/$repo/pulls/$pr" --jq .head.sha)
if [[ $run_head != "$pr_head" ]]; then
  echo "CI run $run_id is for ${run_head:0:12}, but #$pr is now at ${pr_head:0:12}; leaving the comment alone."
  exit 0
fi

if ! gh run download "$run_id" -R "$repo" -n projections -D "$head_dir" 2>/dev/null; then
  lint=$(gh api "repos/$repo/actions/runs/$run_id/jobs" --jq '.jobs[] | select(.name == "lint") | .conclusion')
  if [[ $lint != skipped ]]; then
    echo "CI run $run_id uploaded no projections artifact (lint: ${lint:-missing})."
    exit 0
  fi
  existing=$(find_comment)
  if [[ -n $existing || ${DRY_RUN:-} == 1 ]]; then
    post_comment "$marker"$'\n'"## Projections"$'\n\n'"No projection changed in ${run_head:0:12}: it only changes documentation."$'\n' "$existing"
  fi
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
# The PR's own CI wrote the manifest, so its base is only trusted (its
# projection code runs below) once GitHub confirms it's on the default branch.
default=$(gh api "repos/$repo" --jq .default_branch)
case $(gh api "repos/$repo/compare/$base...$default" --jq .status 2>/dev/null || true) in
  ahead | identical) ;;
  *) echo "::error::The artifact's base ${base:0:12} isn't a commit on $default."; exit 1 ;;
esac
git fetch --quiet --no-tags --depth=2 origin "$base" "$revision"
if [[ $(git rev-parse "$revision^1") != "$base" || $(git rev-parse "$revision^2" 2>/dev/null) != "$run_head" ]]; then
  echo "::error::${revision:0:12} isn't the merge of #$pr's head ${run_head:0:12} onto ${base:0:12}."
  exit 1
fi

# The CLI finds the base's CI run among the first 20 runs at that commit, and
# every comment and release run also reports the default branch's head, so it
# can miss it. Hand it the base's push artifact instead.
base_artifact=()
base_run=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$base&event=push&status=success&per_page=1" \
  --jq '.workflow_runs[0].id // empty')
if [[ -n $base_run ]] && gh run download "$base_run" -R "$repo" -n projections -D "$base_dir" 2>/dev/null; then
  base_artifact=(--artifact "$base_dir")
fi

# --trust lets the custom projections reuse CI's unattested extractions. With
# --definition base, any extractor that does run is the base commit's code
# (the default branch's) reading the PR's files as data, never the PR's code;
# so only projections the base defines are compared.
mapfile -t ids < <(git ls-tree --name-only "$base" .github/projections/ |
  sed -n 's|^\.github/projections/\(.*\)\.json$|\1|p' | grep -vx environment)

changed=()
unchanged=()
failed=()
sections=""
for id in "${ids[@]}"; do
  title=$(git show "$base:.github/projections/$id.json" | jq -r '.title // empty')
  title=${title:-$id}
  status=$(jq -r --arg id "$id" '.projections[] | select(.id == $id) | .status' "$manifest")
  if [[ $status != extracted ]]; then
    failed+=("$title: CI didn't extract it (${status:-missing})")
    continue
  fi
  compare=(projections compare --ci --artifact "$head_dir" "${base_artifact[@]}" --workspace none --trust --definition base -p "$id" "$base..$revision")
  if ! "${compare[@]}" --json --output "$out/$id.json" >"$out/$id.log" 2>&1; then
    reason=$(head -1 "$out/$id.log" | jq -r '.error.message // empty' 2>/dev/null || true)
    failed+=("$title: ${reason:-$(tail -1 "$out/$id.log")}")
    continue
  fi
  if [[ $(jq '.comparison.changes | length' "$out/$id.json") == 0 ]]; then
    unchanged+=("$title")
    continue
  fi
  for theme in light dark; do
    # A fixed size: without one, dark renders of the job graph grew to 4096 px tall.
    "${compare[@]}" --png "$draw_dir/$id.$theme.png" --theme "$theme" --width 1600 --height 1600 \
      >>"$out/$id.log" 2>&1 || true
  done
  counts=$(jq -r '
    [.comparison.changes[] | select(.collection == "entities") | .status]
    | group_by(.) | map("\(length) \(.[0])") | join(" · ")' "$out/$id.json")
  if [[ ! -f $draw_dir/$id.light.png ]]; then
    failed+=("$title: changed (${counts:-relationships only}), but couldn't be drawn")
    continue
  fi
  changed+=("$id")
  sections+=$'\n'"### $title"$'\n\n'"${counts:-relationships changed}"$'\n\n'"@@IMAGE:$id@@"$'\n'
done

added=()
while IFS= read -r id; do
  [[ " ${ids[*]} " == *" $id "* ]] || added+=("$id")
done < <(jq -r '.projections[].id' "$manifest")

existing=$(find_comment)
if [[ ${#changed[@]} == 0 && ${#added[@]} == 0 && ${#failed[@]} == 0 && -z $existing ]]; then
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
  git -C "$pages" config user.name 'github-actions[bot]'
  git -C "$pages" config user.email '41898282+github-actions[bot]@users.noreply.github.com'
  dest="pull/$pr/${revision:0:12}"
  mkdir -p "$pages/$dest"
  cp "$draw_dir"/*.png "$pages/$dest/"
  git -C "$pages" add -A
  # A rerun draws the same images, so there may be nothing new to commit.
  git -C "$pages" diff --cached --quiet ||
    git -C "$pages" commit --quiet -m "Projections for #$pr at ${revision:0:12}"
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
if [[ ${#added[@]} -gt 0 ]]; then
  body+=$'\n'"New in this pull request, so nothing to compare yet: $(IFS=,; echo "${added[*]}" | sed 's/,/, /g')."$'\n'
fi
if [[ ${#failed[@]} -gt 0 ]]; then
  body+=$'\n'"Couldn't compare:"$'\n'
  for line in "${failed[@]}"; do body+="- $line"$'\n'; done
fi
body+=$'\n'"<sub>Explore it: \`projections compare --ci --all ${revision:0:12}^1..${revision:0:12}\`</sub>"$'\n'

post_comment "$body" "$existing"
