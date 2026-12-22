#!/bin/sh
# Runs this fork's dev, uat and production copies side by side.
# Usage: fork/lane.sh start|stop|restart|status [dev|uat|production]
#
# Each copy has its own port and data folder, listens on this machine only, and
# never reads T3, so it cannot touch the everyday Bodo (~/.bodo, port 4406).
# To reach one from a phone, put Tailscale in front of it and save that address
# in ~/.bodo-lanes/<name>/url; see fork/README.md.
# Never run `bodo service install` from these copies: the service name is shared.
set -eu

WORKTREES="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$HOME/.bodo-lanes"
LANES="dev uat production"

port_of() {
  case "$1" in
    dev) echo 4420 ;; # the demo boards also use 4421 to 4423
    uat) echo 4430 ;;
    production) echo 4440 ;;
    *) echo "Unknown copy: $1 (use dev, uat or production)" >&2; exit 1 ;;
  esac
}

# The pid listening on a copy's port, if it was started from that copy's folder
pid_of() {
  pid="$(lsof -nP -tiTCP:"$(port_of "$1")" -sTCP:LISTEN 2>/dev/null | head -n 1)"
  [ -n "$pid" ] || return 0
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  [ "$cwd" = "$WORKTREES/$1" ] && echo "$pid"
  return 0
}

start() {
  lane="$1"; port="$(port_of "$lane")"; home="$DATA/$lane"; url="http://127.0.0.1:$port"
  if [ -n "$(pid_of "$lane")" ]; then echo "$lane already running: $url"; return; fi
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is used by something else, so $lane was not started." >&2; exit 1
  fi
  mkdir -p "$home/no-t3"
  public="$url"
  if [ -s "$home/url" ]; then public="$(cat "$home/url")"; fi
  cd "$WORKTREES/$lane"
  bun install --no-save >"$home/build.log" 2>&1 || { cat "$home/build.log" >&2; exit 1; }
  if [ "$lane" = dev ]; then
    # Demo data in memory; rebuilds and reloads when a file is saved
    nohup env BODO_HOME="$home" T3CODE_HOME="$home/no-t3" \
      bun run scripts/demo.ts --port "$port" >"$home/run.log" 2>&1 </dev/null &
  else
    bun run build:web >>"$home/build.log" 2>&1 || { cat "$home/build.log" >&2; exit 1; }
    nohup env BODO_HOME="$home" T3CODE_HOME="$home/no-t3" \
      bun run bin/bodo.ts up --service --port "$port" --bind 127.0.0.1 --url "$public" \
      --no-tailscale --no-t3 >"$home/run.log" 2>&1 </dev/null &
  fi
  i=0
  until curl -sf -m 2 "$url/api/health" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -gt 40 ]; then echo "$lane did not start; see $home/run.log" >&2; exit 1; fi
    sleep 0.5
  done
  echo "$lane started: $url"
}

stop() {
  pid="$(pid_of "$1")"
  if [ -z "$pid" ]; then echo "$1 is not running"; return; fi
  kill "$pid"
  while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
  echo "$1 stopped"
}

status() {
  if [ -n "$(pid_of "$1")" ]; then state="running  http://127.0.0.1:$(port_of "$1")"; else state="stopped"; fi
  if [ -s "$DATA/$1/url" ]; then state="$state  $(cat "$DATA/$1/url")"; fi
  printf '%-11s %-9s %s\n' "$1" "$(git -C "$WORKTREES/$1" rev-parse --short HEAD)" "$state"
}

action="${1:-status}"
case "$action" in
  start | stop | restart | status) ;;
  *) echo "Usage: fork/lane.sh start|stop|restart|status [dev|uat|production]" >&2; exit 1 ;;
esac
for lane in ${2:-$LANES}; do
  port_of "$lane" >/dev/null
  if [ "$action" = restart ]; then (stop "$lane"); (start "$lane"); else ("$action" "$lane"); fi
done
