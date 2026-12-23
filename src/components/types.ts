import type { DownloadProgress, FileEntry, FileKind, SortDirection, SortKey, ViewMode } from '../types'
import type { FileCategory } from '../lib/format'

export type ToastVariant = 'success' | 'error' | 'info'

export interface ToastItem {
  id: number
  variant: ToastVariant
  message: string
  detail?: string
}

export interface ToastInput {
  variant?: ToastVariant
  message: string
  detail?: string
  duration?: number
}

/** One entry shown inside the download dialog and tracked by the transfers tray. */
export interface DownloadItem {
  path: string
  name: string
  kind: FileKind
  /** Known size in bytes, or null for folders whose size has not been calculated yet. */
  size: number | null
}

export interface RenameState {
  path: string
  value: string
  error: string | null
  saving: boolean
}

export interface ContextMenuState {
  x: number
  y: number
  /** The row that was right-clicked, or null when the empty area was clicked. */
  entry: FileEntry | null
}

export interface NavState {
  history: string[]
  index: number
}

export interface Prefs {
  viewMode: ViewMode
  sortKey: SortKey
  sortDir: SortDirection
  inspectorDocked: boolean
}

export interface TransferJob {
  jobId: string
  /** Friendly title from the download dialog, e.g. "IMG_20260412.jpg" or "3 items". */
  title: string
  destination: string
  itemCount: number
  /** Latest progress event, or null while the job is still being prepared. */
  progress: DownloadProgress | null
  startedAt: number
  cancelling?: boolean
}

export interface SizeSummary {
  knownBytes: number
  unknownFolders: number
}

export interface TransferSummary {
  activeCount: number
  speedBps: number
  hasActive: boolean
}

export const VIEW_MODE_OPTIONS: readonly ViewMode[] = ['list', 'grid']
export const SORT_KEYS: readonly SortKey[] = ['name', 'size', 'modified']
export const SORT_DIRECTIONS: readonly SortDirection[] = ['asc', 'desc']

/** Order used when cycling categories in multi-selection breakdowns. */
export const CATEGORY_ORDER: readonly FileCategory[] = [
  'folder',
  'image',
  'video',
  'audio',
  'document',
  'archive',
  'apk',
  'code',
  'text',
  'other',
]
