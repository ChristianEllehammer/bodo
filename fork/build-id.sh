#!/bin/sh
# Names the version of a copy. Usage: fork/build-id.sh <folder> <dev|beta>
#
#   1.2.0 (87)       the code is exactly the release fork-v1.2.0: stable
#   1.2.0-beta (90)  not released yet, on its way to 1.2.0
#   1.2.0-dev (92)   the same, in dev or a preview
#
# fork/VERSION holds the version being worked towards; once it is released the
# last number counts up by itself. The build number is the number of changes
# (commits, not counting merges), so it matches across copies with the same code.
# "+edits" means unsaved changes.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cd "${1:-$here/..}"
version="$(cat "$here/VERSION")"
tree="$(git rev-parse 'HEAD^{tree}')"
suffix="-${2:-dev}"
while git rev-parse -q --verify "refs/tags/fork-v$version" >/dev/null; do
  if [ "$(git rev-parse "fork-v$version^{tree}")" = "$tree" ]; then suffix=""; break; fi
  version="${version%.*}.$((${version##*.} + 1))"
done
id="$version$suffix ($(git rev-list --count --no-merges HEAD))"
[ -z "$(git status --porcelain)" ] || id="$id +edits"
echo "$id"
