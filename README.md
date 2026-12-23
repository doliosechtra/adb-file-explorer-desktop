# ADB File Explorer

A modern, clean desktop file explorer for Android devices, built with **Rust (Tauri 2)** and **React + TypeScript**. Manage your phone's files from your computer over ADB — browse, copy, cut, paste, rename, delete, edit text files, and download files or entire folders with live speed and progress indicators.

![ADB File Explorer](docs/screenshot-main.png)

<p align="center"><em>Browse, manage, edit and download — all from one calm, flat workspace.</em></p>

| Live download speed & progress | Built-in text editor |
| --- | --- |
| ![Download progress and speed](docs/screenshot-transfers.png) | ![Text editor](docs/screenshot-editor.png) |

| Grid view | Folder sizes & inspector |
| --- | --- |
| ![Grid view](docs/screenshot-grid.png) | ![Main view with inspector](docs/screenshot-main.png) |

> Screenshots show the built-in **Preview mode** demo device; the desktop app uses the same UI with your real Android device.

## Features

- **Browse with ease** — quick-access shortcuts (Internal storage, DCIM, Download, Pictures, Music, Movies, Documents), clickable breadcrumbs, back / forward / up history, instant search, and list or grid views.
- **Rich file & folder information** — file sizes, calculated recursive folder sizes, modified dates, type-aware icons, selection totals, item counts, permissions, and storage usage in the sidebar.
- **Full file management** — multi-select, copy, cut, paste, rename, new folder, and delete with confirmation. Copying and cutting works for folders too, with safe conflict auto-renaming (`photo (1).jpg`).
- **Built-in text editor** — open text/config/code files directly from the device, edit, and save with unsaved-change protection.
- **Download to this PC** — pick any destination folder and download files or entire folders. A floating transfer tray shows overall progress, current file progress, bytes downloaded / total, ETA, live transfer speed, average speed, and allows cancelling. A live speed pill in the top bar keeps you informed while transfers run.
- **Device awareness** — connected/unauthorized/offline device states, USB and Wi-Fi detection, with friendly empty and error states.
- **Keyboard-first workflow** — `Ctrl/Cmd+C`, `X`, `V`, `A`, `F2`, `Delete`, `Enter`, `Alt+←/→/↑`, `/` to search, and `Esc`.
- **Preview mode** — running the frontend in a plain browser uses a fully interactive in-memory demo backend, so the UI can be explored without an Android device.

## Tech stack

| Layer | Technology |
| --- | --- |
| Desktop shell | Tauri 2 |
| Backend | Rust — ADB CLI orchestration, streaming downloads, file operations |
| Frontend | React 19, TypeScript, Vite |
| Styling | Hand-written CSS design system, Inter + JetBrains Mono variable fonts |
| Icons | Lucide |
| Tests | Rust unit tests, Vitest, Playwright (browser e2e) |

## Prerequisites

- [Rust](https://rustup.rs/) 1.77+ and Cargo
- Node.js 20+ and npm
- [`adb`](https://developer.android.com/tools/releases/platform-tools) available in `PATH` (or set `ADB_BIN=/path/to/adb`)
- Linux: WebKitGTK 4.1 and GTK 3 development packages (see the [Tauri prerequisites](https://tauri.app/start/prerequisites/))
- An Android device with **USB debugging** enabled and authorized for this computer (USB or wireless ADB)

## Getting started

### Quick start with helper scripts

```bash
./run.sh      # start the desktop app in the background
./stop.sh     # stop it
```

- `./run.sh` launches the optimized release binary, waits for it to come up, and prints its PID and log file path. If the binary is missing it builds it automatically; `./run.sh --rebuild` forces a fresh build. It is idempotent — running it while the app is already open just reports the running instance.
- `./stop.sh` shuts the app down cleanly (and forcibly after 6 seconds if it does not exit). It is safe to run when nothing is running.
- Runtime files live in `.run/` (`adb-file-explorer.pid`, `adb-file-explorer.log`).

### Tauri dev mode

```bash
npm install
npm run tauri dev
```

The first Rust build takes a few minutes. To build an optimized standalone desktop binary:

```bash
npm run tauri build -- --no-bundle
```

Output: `src-tauri/target/release/adb-file-explorer` (about 4.4 MB on Linux).

To also generate platform installers (`.deb`, `.rpm`, `.AppImage`, etc., depending on the packaging tools available on your system):

```bash
npm run tauri build
```

### Frontend-only preview

```bash
npm run dev
# open http://127.0.0.1:1420
```

Without the Tauri shell, the app automatically switches to a rich in-memory demo device (clearly marked **Preview mode**). All file operations, text editing and simulated downloads (with live speed/progress) work in this mode.

## How it works

- The Rust backend shells out to `adb` (`-s <serial>`), batching directory listings into a single remote `stat` call for speed and streaming file transfers through `adb exec-out cat` in 64 KiB chunks. Downloads are written to `.part` files and atomically renamed on success.
- Directory listings use `stat -L`, so symlinked storage paths like `/sdcard` navigate normally. Recursive downloads and folder-size scans are handled separately.
- Download progress is emitted from a worker thread to the UI over the Tauri `download-progress` event, throttled to ~100 ms updates. Speed is an exponential moving average of recent byte deltas.
- Mutations validate paths and names in Rust before touching the device; protected system/storage roots cannot be deleted or moved, and every remote path is POSIX shell-quoted.
- Text editing reads with a 2 MiB safety limit, rejects binary/non-UTF-8 input, and saves via `adb push` from a temporary local file.

```
src/                     React UI (components, styles, bridge, mock backend)
src/lib/                 Path/format/sort helpers, backend bridge, Tauri + mock adapters
src-tauri/src/           Rust backend: ADB runner, commands, download engine
src-tauri/capabilities/  Tauri permissions
src-tauri/icons/         Generated app icons
tests/                   Playwright browser e2e tests
docs/                    Implementation contract and screenshots
```

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Copy / Cut / Paste | `Ctrl/Cmd+C` / `Ctrl/Cmd+X` / `Ctrl/Cmd+V` |
| Select all (file list) | `Ctrl/Cmd+A` |
| Rename | `F2` |
| Delete | `Delete` / `Backspace` |
| Open selection | `Enter` |
| Back / Forward / Up | `Alt+←` / `Alt+→` / `Alt+↑` |
| Focus search | `/` |
| Save in editor | `Ctrl/Cmd+S` |
| Close menu / modal / clear search | `Esc` |

## Testing

```bash
# Rust backend unit + fake-ADB engine tests (no device required)
cd src-tauri && cargo test

# Optional: full real-device smoke test (needs an authorized device; writes only
# to /sdcard/Download/afe_test_<uuid> and local /tmp/afe_* and cleans up after itself)
cd src-tauri && cargo test --lib real_device -- --ignored --nocapture

# Frontend helper + bridge/mock tests
npm test

# Type-check and production frontend build
npm run typecheck && npm run build

# Browser end-to-end tests (uses the in-memory demo backend)
npm run test:e2e
```

The browser e2e suite runs against the demo backend. Real-device behavior (listing, copy/cut/paste, alias-safe paste guards, text editing round-trips, byte-for-byte recursive downloads, cancel cleanup, protected-path guards) is covered by the Rust tests above and was additionally verified against a connected Samsung SM-M515F over wireless ADB — including a 71-file, 18.6 MB folder download at ~1.2 MB/s with matching SHA-256 checksums for every file.

## Safety notes

- ADB File Explorer only accesses paths your device's ADB shell user can access (typically shared storage such as `/sdcard`, not app-private data unless your device permits it).
- Deleting and cutting permanently affect your device. Destructive actions require confirmation in the UI and are guarded against protected roots in the backend.
- Download destination conflicts never overwrite existing local files; a unique name with a numeric suffix is created instead.

## License

[MIT](LICENSE) © 2026 DoliosEchtra.

Free and open source: anyone may use, copy, modify, merge, publish, distribute, sublicense, or sell this software without restriction, provided the copyright and license notice are kept.
