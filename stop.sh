#!/usr/bin/env bash
# Stop the ADB File Explorer instance started by ./run.sh.
#
#   ./stop.sh          Stop the app gracefully, then force-kill after 6s.
#   ./stop.sh --help   Show usage.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="adb-file-explorer"
RUN_DIR="$SCRIPT_DIR/.run"
PID_FILE="$RUN_DIR/$APP_NAME.pid"
LOG_FILE="$RUN_DIR/$APP_NAME.log"

usage() {
  cat <<'EOF'
Usage: ./stop.sh

Stops the ADB File Explorer instance started by ./run.sh.
Sends SIGTERM first and escalates to SIGKILL after 6 seconds if needed.
Safe to run when the app is not running.
EOF
}

for arg in "${@:-}"; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
    "") ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

# True only when the PID is alive AND still belongs to this app (protects
# against stale PID files whose number was reused by another process).
is_app_pid() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1

  local cmdline=""
  if [ -r "/proc/$pid/cmdline" ]; then
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  else
    cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  fi
  [[ -n "$cmdline" && "$cmdline" == *"$APP_NAME"* ]]
}

# Signal the app's process group (created by setsid in run.sh) when possible,
# falling back to the single process if it is not a group leader.
signal_app() {
  local sig="$1" pid="$2"
  if kill "-$sig" -- "-$pid" 2>/dev/null; then
    return 0
  fi
  kill "-$sig" "$pid" 2>/dev/null || true
}

if [ ! -f "$PID_FILE" ]; then
  echo "ADB File Explorer is not running."
  exit 0
fi

PID="$(cat "$PID_FILE" 2>/dev/null || true)"
if ! is_app_pid "$PID"; then
  rm -f "$PID_FILE"
  echo "ADB File Explorer is not running (removed stale PID file)."
  exit 0
fi

echo "Stopping ADB File Explorer (PID $PID)..."
signal_app TERM "$PID"

# Give the webview and app time to shut down cleanly.
STOPPED=0
for _ in $(seq 1 60); do
  if ! is_app_pid "$PID"; then
    STOPPED=1
    break
  fi
  sleep 0.1
done

if [ "$STOPPED" -eq 0 ]; then
  echo "App did not exit after 6s; forcing shutdown..."
  signal_app KILL "$PID"
  for _ in $(seq 1 20); do
    if ! is_app_pid "$PID"; then
      STOPPED=1
      break
    fi
    sleep 0.1
  done
fi

rm -f "$PID_FILE"

if [ "$STOPPED" -eq 1 ]; then
  echo "ADB File Explorer stopped."
else
  echo "Warning: could not confirm that PID $PID exited. Check with: ps -p $PID -o pid,stat,args" >&2
  exit 1
fi
