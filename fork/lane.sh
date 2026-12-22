#!/bin/sh
# Runs this fork's dev, uat and production copies side by side.
# Usage: fork/lane.sh start|stop|restart|status [dev|uat|production|pr-<n>]
# pr-<n> copies are temporary previews, made and removed by fork/preview.sh.
#        fork/lane.sh autostart dev|uat|production on|off|status   (start at login, macOS)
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
USAGE="Usage: fork/lane.sh start|stop|restart|status [dev|uat|production]
       fork/lane.sh autostart dev|uat|production on|off|status"

# Login item labels, separate from the everyday Bodo's
label_of() { echo "com.christianellehammer.bodo-$1"; }
plist_of() { echo "$HOME/Library/LaunchAgents/$(label_of "$1").plist"; }
loaded() { launchctl print "gui/$(id -u)/$(label_of "$1")" >/dev/null 2>&1; }

wait_for() {
  i=0
  until curl -sf -m 2 "http://127.0.0.1:$(port_of "$1")/api/health" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -gt "$2" ]; then echo "$1 did not start; see $DATA/$1/run.log and build.log" >&2; exit 1; fi
    sleep 0.5
  done
}

port_of() {
  case "$1" in
    dev) echo 4420 ;; # the demo boards also use 4421 to 4423
    uat) echo 4430 ;;
    production) echo 4440 ;;
    pr-*[!0-9]* | pr-) echo "Unknown copy: $1" >&2; exit 1 ;;
    pr-*) echo $((4500 + 10 * ${1#pr-})) ;; # the demo boards take the next 3 too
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
  # With a login item, let macOS start it, so it outlives the shell that asked.
  # XPC_SERVICE_NAME is the label when this script is the login item itself.
  if [ "${XPC_SERVICE_NAME:-}" != "$(label_of "$lane")" ] && loaded "$lane"; then
    launchctl kickstart "gui/$(id -u)/$(label_of "$lane")"
    wait_for "$lane" 120
    echo "$lane started by its login item: $url"; return
  fi
  public="$url"
  if [ -s "$home/url" ]; then public="$(cat "$home/url")"; fi
  cd "$WORKTREES/$lane"
  bun install --no-save >"$home/build.log" 2>&1 || { cat "$home/build.log" >&2; exit 1; }
  case "$lane" in dev | pr-*) demo=1 ;; *) demo="" ;; esac
  if [ -n "$demo" ]; then
    # Demo data in memory; rebuilds and reloads when a file is saved
    nohup env BODO_LANE="$lane" BODO_HOME="$home" T3CODE_HOME="$home/no-t3" \
      bun run scripts/demo.ts --port "$port" >"$home/run.log" 2>&1 </dev/null &
  else
    BODO_LANE="$lane" bun run build:web >>"$home/build.log" 2>&1 || { cat "$home/build.log" >&2; exit 1; }
    nohup env BODO_HOME="$home" T3CODE_HOME="$home/no-t3" \
      bun run bin/bodo.ts up --service --port "$port" --bind 127.0.0.1 --url "$public" \
      --no-tailscale --no-t3 >"$home/run.log" 2>&1 </dev/null &
  fi
  wait_for "$lane" 40
  # A preview's branch knows nothing of fork/, so its built files are labelled from here
  case "$lane" in
    pr-*) bun "$WORKTREES/dev/fork/brand/brand.ts" "$PWD/dist/demo" "$lane" >>"$home/build.log" 2>&1 ||
      { cat "$home/build.log" >&2; exit 1; } ;;
  esac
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
  case "$1" in uat | production) channel=beta ;; *) channel=dev ;; esac
  printf '%-11s %-20s %s\n' "$1" "$("$WORKTREES/dev/fork/build-id.sh" "$WORKTREES/$1" "$channel")" "$state"
}

# A login item that runs `lane.sh start <copy>`, retrying until one start succeeds
# (the network may not be up yet, and bun install can need it). After that it
# does not restart it, so `lane.sh stop` still stops it.
autostart_on() {
  lane="$1"; LABEL="$(label_of "$lane")"; PLIST="$(plist_of "$lane")"
  script="$WORKTREES/$lane/fork/lane.sh"
  case "$lane" in pr-*) script="$WORKTREES/dev/fork/lane.sh" ;; esac
  [ -f "$script" ] || { echo "Not found: $script" >&2; exit 1; }
  bun="$(command -v bun)" || { echo "bun is not on PATH" >&2; exit 1; }
  mkdir -p "$DATA/$lane" "$(dirname "$PLIST")"
  # A login starts with a bare PATH: add bun's folder and lsof's (/usr/sbin).
  # AbandonProcessGroup keeps the server running after the script has finished.
  cat >"$PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$script</string>
    <string>start</string>
    <string>$lane</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$bun"):/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>$DATA/$lane/autostart.log</string>
  <key>StandardErrorPath</key><string>$DATA/$lane/autostart.log</string>
</dict>
</plist>
PLIST_END
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl enable "gui/$(id -u)/$LABEL"
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "$lane now starts at login ($PLIST)"
}

# Removes the login item only. A running copy keeps running; data and logs stay.
autostart_off() {
  LABEL="$(label_of "$1")"; PLIST="$(plist_of "$1")"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "$1 no longer starts at login"
}

autostart_status() {
  if [ ! -f "$(plist_of "$1")" ]; then echo "autostart $1: off"; return; fi
  if loaded "$1"; then
    echo "autostart $1: on"
  else
    echo "autostart $1: installed, loads at next login"
  fi
}

action="${1:-status}"
case "$action" in
  start | stop | restart | status) ;;
  autostart)
    [ -n "${2:-}" ] || { echo "$USAGE" >&2; exit 1; }
    port_of "$2" >/dev/null
    case "${3:-status}" in
      on | off | status) "autostart_${3:-status}" "$2" ;;
      *) echo "$USAGE" >&2; exit 1 ;;
    esac
    exit ;;
  *) echo "$USAGE" >&2; exit 1 ;;
esac
previews=""
for dir in "$WORKTREES"/pr-*; do
  [ ! -d "$dir" ] || previews="$previews ${dir##*/}"
done
for lane in ${2:-$LANES$previews}; do
  port_of "$lane" >/dev/null
  if [ "$action" = restart ]; then (stop "$lane"); (start "$lane"); else ("$action" "$lane"); fi
done
