/**
 * Shared data contract between the React UI and the Rust (Tauri) backend.
 * Field names are camelCase because the Rust structs use
 * `#[serde(rename_all = "camelCase")]`.
 */

export type DeviceState = 'device' | 'unauthorized' | 'offline' | 'recovery' | 'sideload' | 'no permissions' | string

export interface DeviceInfo {
  serial: string
  state: DeviceState
  model: string | null
  product: string | null
  device: string | null
  transportId: string | null
  isNetwork: boolean
}

export type FileKind = 'folder' | 'file'

export interface FileEntry {
  name: string
  path: string
  kind: FileKind
  /** Apparent size in bytes. Always 0 for folders; folder sizes are loaded separately. */
  size: number
  /** Unix timestamp in seconds, or null when the device did not report one. */
  modified: number | null
}

export interface DirectoryListing {
  device: string
  path: string
  parent: string | null
  entries: FileEntry[]
}

export interface StorageInfo {
  totalBytes: number
  usedBytes: number
  availableBytes: number
}

export interface ItemDetails {
  path: string
  name: string
  kind: FileKind
  /** Exact apparent size in bytes; for folders this is the recursive total. */
  size: number
  modified: number | null
  permissions: string
  owner: string
  group: string
  /** Number of files inside a folder (null for files). */
  fileCount: number | null
  /** Number of sub-folders inside a folder (null for files). */
  folderCount: number | null
}

export interface TextFile {
  content: string
  size: number
  modified: number | null
}

export interface PasteResult {
  newPaths: string[]
}

export interface DownloadStart {
  jobId: string
}

export type DownloadStatus = 'preparing' | 'downloading' | 'completed' | 'cancelled' | 'error'

export interface DownloadProgress {
  jobId: string
  status: DownloadStatus
  bytesDownloaded: number
  totalBytes: number
  /** Instantaneous transfer rate in bytes per second (smoothed). */
  speedBps: number
  /** Average transfer rate for the whole job in bytes per second. */
  averageSpeedBps: number
  currentFile: string | null
  currentFileBytes: number
  currentFileTotal: number
  filesDone: number
  filesTotal: number
  /** Local destination folder. */
  destination: string
  elapsedMs: number
  error: string | null
}

export type SortKey = 'name' | 'size' | 'modified'
export type SortDirection = 'asc' | 'desc'
export type ViewMode = 'list' | 'grid'
export type ClipboardMode = 'copy' | 'cut'

export interface ClipboardState {
  mode: ClipboardMode
  device: string
  entries: FileEntry[]
  sourceDir: string
}

export const REMOTE_HOME = '/sdcard'
export const MAX_EDITABLE_BYTES = 2 * 1024 * 1024
