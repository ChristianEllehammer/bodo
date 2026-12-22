#!/bin/sh
# Names the code in a copy. Usage: fork/build-id.sh [folder]
# The number is a fingerprint of the files, not of the commit, so copies with the
# same code show the same number even after different merges. "fork.N" is added
# only when the code is exactly that release; "+edits" means unsaved changes.
set -eu
cd "${1:-$(dirname "$0")/..}"
tree="$(git rev-parse 'HEAD^{tree}')"
id="$(git rev-parse --short "$tree")"
for tag in $(git tag -l 'v*-fork.*'); do
  if [ "$(git rev-parse "$tag^{tree}")" = "$tree" ]; then id="fork.${tag##*-fork.} $id"; fi
done
[ -z "$(git status --porcelain)" ] || id="$id +edits"
echo "$id"
