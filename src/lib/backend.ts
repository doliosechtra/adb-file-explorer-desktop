import type {
  DeviceInfo,
  DirectoryListing,
  DownloadProgress,
  DownloadStart,
  FileEntry,
  ItemDetails,
  PasteResult,
  StorageInfo,
  TextFile,
} from '../types'

/**
 * Every method below is implemented twice:
 *  - `tauri.ts`   → invokes the Rust backend through Tauri IPC
 *  - `mock.ts`    → an in-memory demo adapter used by `npm run dev` in a browser
 *
 * Keep this interface in sync with the `#[tauri::command]` functions in
 * `src-tauri/src/lib.rs`.
 */
export interface Backend {
  listDevices(): Promise<DeviceInfo[]>
  listDirectory(device: string, path: string): Promise<DirectoryListing>
  getFolderSizes(device: string, paths: string[]): Promise<Record<string, number>>
  getStorageInfo(device: string): Promise<StorageInfo>
  getItemDetails(device: string, path: string): Promise<ItemDetails>
  createFolder(device: string, parent: string, name: string): Promise<FileEntry>
  renameItem(device: string, path: string, newName: string): Promise<FileEntry>
  deleteItems(device: string, paths: string[]): Promise<void>
  pasteItems(device: string, sources: string[], destDir: string, cut: boolean): Promise<PasteResult>
  readTextFile(device: string, path: string): Promise<TextFile>
  writeTextFile(device: string, path: string, content: string): Promise<FileEntry>
  startDownload(device: string, paths: string[], destDir: string): Promise<DownloadStart>
  cancelDownload(jobId: string): Promise<void>
  defaultDownloadDir(): Promise<string>
  revealDownload(path: string): Promise<void>
  /** Native folder picker. Resolves to null when the user cancels. */
  pickFolder(current?: string): Promise<string | null>
  /** Subscribe to download progress events. Returns an unsubscribe function. */
  onDownloadProgress(handler: (progress: DownloadProgress) => void): Promise<() => void>
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return 'Something went wrong.'
}
