#!/usr/bin/env bash
# Launch ADB File Explorer in the background.
#
#   ./run.sh            Start the app (builds the release binary if missing).
#   ./run.sh --rebuild  Force a fresh release build, then start.
#   ./run.sh --help     Show usage.
#
# PID and log files live in .run/ next to this script. Use ./stop.sh to stop.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="adb-file-explorer"
BIN="$SCRIPT_DIR/src-tauri/target/release/$APP_NAME"
RUN_DIR="$SCRIPT_DIR/.run"
PID_FILE="$RUN_DIR/$APP_NAME.pid"
LOG_FILE="$RUN_DIR/$APP_NAME.log"

usage() {
  cat <<'EOF'
Usage: ./run.sh [--rebuild]

Launches ADB File Explorer (release build) in the background.

  --rebuild   Rebuild the release binary before launching.
  -h, --help  Show this help.

The app starts even if no Android device is connected; connect your phone
with USB debugging enabled and use the Refresh button inside the app.

Environment:
  ADB_BIN=/path/to/adb   Use a specific adb executable.

Stop the app with ./stop.sh
Logs are written to .run/adb-file-explorer.log
EOF
}

REBUILD=0
for arg in "${@:-}"; do
  case "$arg" in
    --rebuild) REBUILD=1 ;;
    -h|--help) usage; exit 0 ;;
    "") ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

mkdir -p "$RUN_DIR"

# True only when the PID is alive AND still belongs to this app. This avoids
# acting on a stale PID file whose number was reused by an unrelated process.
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

# Already running? Be idempotent and just report the existing instance.
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if is_app_pid "$OLD_PID"; then
    echo "ADB File Explorer is already running (PID $OLD_PID)."
    echo "Stop it with: ./stop.sh"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

# Friendly ADB preflight (never blocks launch).
ADB="${ADB_BIN:-adb}"
if command -v "$ADB" >/dev/null 2>&1; then
  DEVICE_COUNT="$("$ADB" devices 2>/dev/null | awk 'NR > 1 && NF >= 2 { count++ } END { print count + 0 }')"
  if [ "$DEVICE_COUNT" -gt 0 ]; then
    echo "ADB: $DEVICE_COUNT device(s) detected."
  else
    echo "ADB: no devices detected yet. Connect/authorize your phone, then use Refresh in the app."
  fi
else
  echo "Warning: adb was not found (looked for '$ADB'). Set ADB_BIN=/path/to/adb or install Android platform-tools."
fi

if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  echo "Warning: no graphical session detected (DISPLAY and WAYLAND_DISPLAY are unset)."
fi

# Build the release binary when missing or when --rebuild was requested.
if [ "$REBUILD" -eq 1 ] || [ ! -x "$BIN" ]; then
  echo "Building ADB File Explorer (release) — this can take a few minutes..."
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm is required to build the app but was not found in PATH." >&2
    exit 1
  fi
  if [ ! -d "$SCRIPT_DIR/node_modules" ]; then
    echo "Installing frontend dependencies..."
    npm install --no-fund --no-audit
  fi
  npm run tauri build -- --no-bundle
fi

if [ ! -x "$BIN" ]; then
  echo "Error: release binary not found at $BIN" >&2
  exit 1
fi

# Fresh log for each launch.
: > "$LOG_FILE"

# Start in its own session so ./stop.sh can terminate the app together with
# its WebKit helper processes. The inner shell records its real PID before
# exec'ing the app (robust even when setsid forks).
if command -v setsid >/dev/null 2>&1; then
  nohup setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$PID_FILE" "$BIN" \
    >>"$LOG_FILE" 2>&1 </dev/null &
else
  nohup "$BIN" >>"$LOG_FILE" 2>&1 </dev/null &
  echo "$!" > "$PID_FILE"
fi
LAUNCHER_PID=$!
disown "$LAUNCHER_PID" 2>/dev/null || true

# Wait briefly for the PID file / process to come up.
APP_PID=""
for _ in $(seq 1 40); do
  if [ -s "$PID_FILE" ]; then
    APP_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if is_app_pid "$APP_PID"; then
      break
    fi
  fi
  sleep 0.05
done

if [ -z "$APP_PID" ] || ! is_app_pid "$APP_PID"; then
  echo "Error: ADB File Explorer failed to start." >&2
  if [ -s "$LOG_FILE" ]; then
    echo "--- last log lines ($LOG_FILE) ---" >&2
    tail -n 20 "$LOG_FILE" >&2
  fi
  rm -f "$PID_FILE"
  exit 1
fi

echo "ADB File Explorer started (PID $APP_PID)."
echo "Log file: $LOG_FILE"
echo "Stop with: ./stop.sh"
