import type { DeviceInfo, FileEntry, FileKind } from '../types'

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/** Formats a byte count using binary units (1 KB = 1024 B) for display. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  const formatted = value.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')
  return `${formatted} ${BYTE_UNITS[unit]}`
}

export function formatBytesExact(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return 'Unknown size'
  return `${Math.round(bytes).toLocaleString('en-US')} ${Math.round(bytes) === 1 ? 'byte' : 'bytes'}`
}

export function formatSpeed(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s'
  return `${formatBytes(bytesPerSecond)}/s`
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.ceil(seconds)
  if (total < 60) return `${total}s`
  if (total < 3600) {
    const minutes = Math.floor(total / 60)
    const secs = total % 60
    return `${minutes}m ${String(secs).padStart(2, '0')}s`
  }
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return `${hours}h ${String(minutes).padStart(2, '0')}m`
}

export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return '0%'
  return `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`
}

export function formatNumber(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

const timeFormatter = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
const monthDayFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const fullDateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** Formats a Unix timestamp (seconds) relative to `now`, e.g. "Today, 14:32". */
export function formatModified(unixSeconds: number | null | undefined, now: Date = new Date()): string {
  if (unixSeconds == null || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return '—'
  const date = new Date(unixSeconds * 1000)
  if (Number.isNaN(date.getTime())) return '—'

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const dayDiff = Math.round((startOfToday - startOfDate) / 86_400_000)

  if (dayDiff === 0) return `Today, ${timeFormatter.format(date)}`
  if (dayDiff === 1) return `Yesterday, ${timeFormatter.format(date)}`
  if (date.getFullYear() === now.getFullYear()) return `${monthDayFormatter.format(date)}, ${timeFormatter.format(date)}`
  return fullDateFormatter.format(date)
}

export type FileCategory = 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'apk' | 'code' | 'text' | 'other'

const CATEGORY_EXTENSIONS: Record<Exclude<FileCategory, 'folder' | 'other'>, readonly string[]> = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'avif', 'tiff', 'tif', 'raw', 'dng'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'webm', '3gp', 'm4v', 'flv', 'ts', 'mts', 'm2ts'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'amr', 'mid', 'midi'],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso', 'zst'],
  apk: ['apk', 'apks', 'xapk', 'aab'],
  code: [
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'html', 'htm', 'css', 'scss', 'less', 'py', 'rs', 'go',
    'java', 'kt', 'kts', 'c', 'cpp', 'cc', 'h', 'hpp', 'sh', 'bash', 'zsh', 'xml', 'yml', 'yaml', 'toml', 'sql',
    'gradle', 'lua', 'rb', 'php', 'swift', 'dart',
  ],
  text: ['txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'ini', 'conf', 'cfg', 'properties', 'env', 'srt', 'vtt', 'm3u', 'm3u8'],
}

const DOTFILE_NAMES = new Set(['.gitignore', '.editorconfig', '.env', '.npmrc', '.bashrc', '.profile', '.zshrc'])

const EDITABLE_EXTENSIONS = new Set<string>([...CATEGORY_EXTENSIONS.code, ...CATEGORY_EXTENSIONS.text])

const EDITABLE_BASENAMES = new Set(['readme', 'license', 'licence', 'makefile', 'dockerfile', 'authors', 'changelog', 'notice'])

export function getExtension(name: string): string {
  const base = name.replace(/^\.+/, '')
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

export function getFileCategory(entry: Pick<FileEntry, 'kind' | 'name'>): FileCategory {
  if (entry.kind === 'folder') return 'folder'
  const lower = entry.name.toLowerCase()
  if (DOTFILE_NAMES.has(lower)) return 'text'
  const ext = getExtension(entry.name)
  if (!ext) {
    if (EDITABLE_BASENAMES.has(lower)) return 'text'
    return 'other'
  }
  for (const key of Object.keys(CATEGORY_EXTENSIONS) as Array<Exclude<FileCategory, 'folder' | 'other'>>) {
    if (CATEGORY_EXTENSIONS[key].includes(ext)) return key
  }
  return 'other'
}

const CATEGORY_LABELS: Record<FileCategory, string> = {
  folder: 'Folder',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  archive: 'Archive',
  apk: 'Android app',
  code: 'Code',
  text: 'Text',
  other: 'File',
}

export function getCategoryLabel(category: FileCategory): string {
  return CATEGORY_LABELS[category]
}

/** A short, descriptive type label such as "PDF document" or "PNG image". */
export function describeFileType(entry: Pick<FileEntry, 'kind' | 'name'>): string {
  if (entry.kind === 'folder') return 'Folder'
  const ext = getExtension(entry.name)
  const category = getFileCategory(entry)
  const extLabel = ext ? ext.toUpperCase() : ''
  switch (category) {
    case 'image':
      return extLabel ? `${extLabel} image` : 'Image'
    case 'video':
      return extLabel ? `${extLabel} video` : 'Video'
    case 'audio':
      return extLabel ? `${extLabel} audio` : 'Audio'
    case 'document':
      return extLabel ? `${extLabel} document` : 'Document'
    case 'archive':
      return extLabel ? `${extLabel} archive` : 'Archive'
    case 'apk':
      return 'Android package'
    case 'code':
      return extLabel ? `${extLabel} source` : 'Source code'
    case 'text':
      return extLabel ? `${extLabel} text` : 'Text document'
    default:
      return extLabel ? `${extLabel} file` : 'File'
  }
}

/** Whether double-clicking this file should open the built-in text editor. */
export function isEditableFile(name: string): boolean {
  const lower = name.toLowerCase()
  if (DOTFILE_NAMES.has(lower) || EDITABLE_BASENAMES.has(lower)) return true
  const ext = getExtension(name)
  return ext !== '' && EDITABLE_EXTENSIONS.has(ext)
}

export function deviceDisplayName(device: Pick<DeviceInfo, 'model' | 'serial'>): string {
  const model = device.model?.replace(/_/g, ' ').trim()
  return model || device.serial
}

export function deviceConnectionLabel(device: Pick<DeviceInfo, 'isNetwork' | 'serial'>): string {
  if (device.isNetwork) return 'Wi-Fi'
  if (device.serial.startsWith('emulator-')) return 'Emulator'
  return 'USB'
}

/** Builds a short folder/project name from a remote or local path. */
export function baseNameOfPath(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '')
  if (!cleaned) return path
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] || cleaned
}

export function isFolder(entry: Pick<FileEntry, 'kind'>): entry is Pick<FileEntry, 'kind'> & { kind: FileKind } {
  return entry.kind === 'folder'
}
