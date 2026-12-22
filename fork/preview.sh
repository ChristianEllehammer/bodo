#!/bin/sh
# Puts one open change on the phone by itself, and takes it away again.
# Usage: fork/preview.sh add <pr> [git-ref] | remove <pr>
set -eu
WORKTREES="$(cd "$(dirname "$0")/../.." && pwd)"
LANE_SH="$WORKTREES/dev/fork/lane.sh"
DATA="$HOME/.bodo-lanes"
usage() { echo "Usage: fork/preview.sh add <pr> [git-ref] | remove <pr>" >&2; exit 1; }

case "${2:-}" in '' | *[!0-9]*) usage ;; esac
action="$1"; n="$2"; lane="pr-$n"; dir="$WORKTREES/$lane"; https=$((8500 + n))

case "$action" in
  add)
    ref="${3:-}"
    if [ -z "$ref" ]; then
      git -C "$WORKTREES/dev" fetch -q upstream "pull/$n/head"
      ref="$(git -C "$WORKTREES/dev" rev-parse FETCH_HEAD)"
    fi
    if [ -d "$dir" ]; then
      "$LANE_SH" stop "$lane"
      git -C "$dir" checkout -q --detach "$ref"
    else
      git -C "$WORKTREES/dev" worktree add -q --detach "$dir" "$ref"
    fi
    mkdir -p "$DATA/$lane"
    if [ ! -f "$DATA/$lane/bodo.sqlite" ] && [ -f "$DATA/uat/bodo.sqlite" ]; then
      sqlite3 "$DATA/uat/bodo.sqlite" ".backup '$DATA/$lane/bodo.sqlite'"
    fi
    out="$(tailscale serve --bg --https="$https" "http://127.0.0.1:$((4500 + n))" 2>&1)" || { echo "$out" >&2; exit 1; }
    url="$(echo "$out" | grep -o 'https://[^ ]*\.ts\.net:[0-9]*' | head -n 1)"
    echo "$url" >"$DATA/$lane/url"
    "$LANE_SH" autostart "$lane" on
    "$LANE_SH" start "$lane"
    echo "Open on the phone: $url"
    ;;
  remove)
    "$LANE_SH" autostart "$lane" off
    "$LANE_SH" stop "$lane"
    tailscale serve --https="$https" off >/dev/null 2>&1 || true
    [ ! -d "$dir" ] || git -C "$WORKTREES/dev" worktree remove "$dir"
    rm -f "$DATA/$lane/url"
    echo "Preview $n removed"
    ;;
  *) usage ;;
esac
