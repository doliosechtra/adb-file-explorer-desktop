import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import type { Backend } from './backend'
import type { DownloadProgress } from '../types'

/** Production adapter: every call is forwarded to a Rust command. */
export const tauriBackend: Backend = {
  listDevices: () => invoke('list_devices'),
  listDirectory: (device, path) => invoke('list_directory', { device, path }),
  getFolderSizes: (device, paths) => invoke('get_folder_sizes', { device, paths }),
  getStorageInfo: (device) => invoke('get_storage_info', { device }),
  getItemDetails: (device, path) => invoke('get_item_details', { device, path }),
  createFolder: (device, parent, name) => invoke('create_folder', { device, parent, name }),
  renameItem: (device, path, newName) => invoke('rename_item', { device, path, newName }),
  deleteItems: (device, paths) => invoke('delete_items', { device, paths }),
  pasteItems: (device, sources, destDir, cut) => invoke('paste_items', { device, sources, destDir, cut }),
  readTextFile: (device, path) => invoke('read_text_file', { device, path }),
  writeTextFile: (device, path, content) => invoke('write_text_file', { device, path, content }),
  startDownload: (device, paths, destDir) => invoke('start_download', { device, paths, destDir }),
  cancelDownload: (jobId) => invoke('cancel_download', { jobId }),
  defaultDownloadDir: () => invoke('default_download_dir'),
  revealDownload: (path) => invoke('reveal_download', { path }),
  pickFolder: async (current) => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Choose download folder',
      defaultPath: current,
    })
    return typeof selected === 'string' ? selected : null
  },
  onDownloadProgress: async (handler) => {
    const unlisten = await listen<DownloadProgress>('download-progress', (event) => handler(event.payload))
    return unlisten
  },
}
