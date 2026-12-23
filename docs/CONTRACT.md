# ADB File Explorer — implementation contract

This document is the source of truth shared by the frontend and Rust backend.

## Product

A desktop file explorer for Android devices over ADB. It feels modern, fast and
easy to navigate, with a light, flat "Paper" visual identity (calm neutral surfaces,
one cobalt accent, semantic colours, crisp Inter + JetBrains Mono typography, no
gradients or glass effects).

Required capabilities:

- Browse devices and the device filesystem; back / forward / up navigation and clickable
  breadcrumbs; quick-access shortcuts for Internal storage, DCIM, Download, Pictures,
  Music, Movies, Documents; list and grid views; search/filter; sorting.
- Multi-select (click, Ctrl/Cmd-click, Shift-click, select all, checkboxes).
- Copy, cut, paste (including folders), rename, delete (with confirmation), new folder.
- Built-in text editor for text files (read + save, unsaved-change guard).
- Download selected files/folders to the PC, with destination picker, live progress,
  live speed indicator, ETA, current file, cancel, and completion/error states.
- File and folder size information: files show size in the list; folders show calculated
  recursive size in the list and inspector; selection/footer totals; storage usage in the
  sidebar.
- Keyboard shortcuts: Ctrl/Cmd+C, X, V, A, F2, Delete/Backspace, Enter, Alt+Left/Right,
  `/` to focus search, Esc.

## Tech stack

- Tauri 2 (Rust backend in `src-tauri/`) + React 19 + TypeScript + Vite (`src/`).
- Icons: `lucide-react`. Fonts: `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`.
- No remote network resources at runtime.

## Shared types and helpers (owned by orchestrator, do not change signatures)

- `src/types.ts` — all data types + `REMOTE_HOME = '/sdcard'`, `MAX_EDITABLE_BYTES`.
- `src/lib/backend.ts` — `Backend` interface.
- `src/lib/bridge.ts` — exports `api` (the active `Backend`), `isTauri`, `isPreviewMode`.
- `src/lib/path.ts` — `normalizeRemotePath`, `joinRemotePath`, `parentRemotePath`,
  `remoteBaseName`, `isSameOrDescendant`, `pathDisplayName`, `toBreadcrumbs`, `compactPath`.
- `src/lib/format.ts` — `formatBytes`, `formatBytesExact`, `formatSpeed`, `formatEta`,
  `formatPercent`, `formatNumber`, `formatModified`, `getExtension`, `getFileCategory`,
  `getCategoryLabel`, `describeFileType`, `isEditableFile`, `deviceDisplayName`,
  `deviceConnectionLabel`, `baseNameOfPath`, `FileCategory`.
- `src/lib/sort.ts` — `sortEntries(entries, key, direction, folderSizes?)`, `filterEntries`.

## Tauri commands (Rust)

All args are camelCase on the JS side; structs serialize with `#[serde(rename_all = "camelCase")]`.

| Command | Args | Returns |
| --- | --- | --- |
| `list_devices` | — | `DeviceInfo[]` |
| `list_directory` | `device`, `path` | `DirectoryListing` |
| `get_folder_sizes` | `device`, `paths: string[]` | `Record<string, number>` (keyed by the original input strings) |
| `get_storage_info` | `device` | `StorageInfo` |
| `get_item_details` | `device`, `path` | `ItemDetails` |
| `create_folder` | `device`, `parent`, `name` | `FileEntry` |
| `rename_item` | `device`, `path`, `newName` | `FileEntry` |
| `delete_items` | `device`, `paths: string[]` | `void` |
| `paste_items` | `device`, `sources: string[]`, `destDir`, `cut: boolean` | `PasteResult` |
| `read_text_file` | `device`, `path` | `TextFile` |
| `write_text_file` | `device`, `path`, `content` | `FileEntry` |
| `start_download` | `device`, `paths: string[]`, `destDir` | `DownloadStart` |
| `cancel_download` | `jobId` | `void` |
| `default_download_dir` | — | `string` |
| `reveal_download` | `path` | `void` |

Download progress is emitted on the Tauri event `download-progress` with a `DownloadProgress`
payload. `list_directory` uses `stat -L` so symlinked directories (e.g. `/sdcard`) navigate
normally; folder `size` is always `0` in listings. Errors are human-readable strings.

Implementation notes (hardened after QA audit):

- File reads and downloads stream through `adb shell "cat -- <quoted>"` with exit-code and
  stderr checking (not `adb exec-out`, which swallows remote failures on some platform-tools
  versions). Text reads require a regular file and enforce the 2 MiB cap while streaming.
- Downloads write to unique same-directory `.afe-<uuid>.part` files created with `create_new`,
  finalize via no-clobber `hard_link` + rename fallback, auto-rename on collisions, reserve
  top-level names across concurrent jobs, and fit local names to 255 bytes.
- Paste relationship checks (`self`, descendant, same parent) canonicalize remote paths with
  `readlink -m/f` first, so `/sdcard/...` and `/storage/emulated/0/...` aliases cannot bypass
  guards. Duplicate/nested batch sources are rejected before any mutation.
- `create_folder` rejects existing names; `paste_items` is the only operation that auto-renames
  on conflict.
- Text saves push to a unique remote temp file, verify its type/size, then swap it into place
  after re-checking the target is absent or a regular file.

## File ownership (parallel work)

- Rust backend agent: `src-tauri/src/**`, may add Rust deps to `src-tauri/Cargo.toml`; run
  `cargo test` and real-device checks. Do not edit frontend files or Tauri config.
- Frontend logic agent: `src/lib/tauri.ts`, `src/lib/mock.ts` (replace placeholder), and
  `src/lib/frontend.test.ts`. Must not edit `App.tsx`, `components/**`, `styles/**`, or
  orchestrator helpers.
- UI/UX agent: `src/App.tsx`, `src/main.tsx`, `src/components/**`, `src/styles/**`. Must not
  edit `src/lib/**`, `src/types.ts`, `src-tauri/**`, config files.
- QA agent: `tests/**`, `playwright.config.ts`; reports findings; no product edits.
