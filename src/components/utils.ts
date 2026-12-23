import { formatBytes } from '../lib/format'
import type { FileCategory } from '../lib/format'
import type { ClipboardState } from '../types'
import type { DownloadItem, SizeSummary } from './types'

/**
 * Inserts zero-width break opportunities so long file names wrap at sensible
 * boundaries — after separators like "_" or "-", and before extensions —
 * instead of orphaning individual letters on the next line.
 */
export function breakableName(name: string): string {
  return name.replace(/([._\-\s]+)/g, (run: string, _group: string, offset: number) => {
    if (offset === 0) return run
    if (run.startsWith('.')) return `\u200B${run}`
    return `${run}\u200B`
  })
}

/** Joins truthy class names. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export const IS_MAC =
  typeof navigator !== 'undefined' &&
  (/mac|iphone|ipad|ipod/i.test(navigator.platform || '') || /Mac OS X/i.test(navigator.userAgent || ''))

/** "⌘" on macOS, "Ctrl" everywhere else. */
export const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl'

/** Platform-aware shortcut label such as "Ctrl+C" or "⌘C". */
export function shortcut(key: string): string {
  return IS_MAC ? `${MOD_LABEL}${key}` : `${MOD_LABEL}+${key}`
}

/**
 * Validates a new file/folder name against the other names in the directory.
 * Returns a friendly message, or null when the name is acceptable.
 */
export function validateItemName(raw: string, existingNames: Iterable<string>, currentName?: string): string | null {
  const name = raw.trim()
  if (!name) return 'Enter a name.'
  if (name === '.' || name === '..') return '“.” and “..” are reserved names.'
  if (name.includes('/')) return 'Names can’t contain “/”.'
  if (name.length > 255) return 'That name is too long (255 characters max).'
  if (currentName !== undefined && name === currentName) return null
  const lower = name.toLowerCase()
  for (const existing of existingNames) {
    if (existing === currentName) continue
    if (existing.toLowerCase() === lower) return `“${existing}” already exists here.`
  }
  return null
}

const CATEGORY_NAMES: Record<FileCategory, readonly [string, string]> = {
  folder: ['Folder', 'Folders'],
  image: ['Image', 'Images'],
  video: ['Video', 'Videos'],
  audio: ['Audio file', 'Audio files'],
  document: ['Document', 'Documents'],
  archive: ['Archive', 'Archives'],
  apk: ['Android app', 'Android apps'],
  code: ['Code file', 'Code files'],
  text: ['Text file', 'Text files'],
  other: ['File', 'Files'],
}

/** "1 Image" / "3 Images" / "2 Android apps". */
export function categoryCountLabel(category: FileCategory, count: number): string {
  const [singular, plural] = CATEGORY_NAMES[category]
  return `${count} ${count === 1 ? singular : plural}`
}

/** Size text for a selection, being explicit while folder totals are still pending. */
export function sizeSummaryLabel(summary: SizeSummary): string {
  if (summary.unknownFolders > 0) {
    const pending = `${summary.unknownFolders} folder${summary.unknownFolders === 1 ? '' : 's'}`
    if (summary.knownBytes > 0) return `${formatBytes(summary.knownBytes)} + ${pending}`
    return `Calculating ${pending}…`
  }
  return formatBytes(summary.knownBytes)
}

/** Friendly title for a download job, e.g. "IMG_0001.jpg" or "IMG_0001.jpg + 3 more". */
export function downloadTitle(items: DownloadItem[]): string {
  if (items.length === 0) return 'Download'
  if (items.length === 1) return items[0].name
  return `${items[0].name} + ${items.length - 1} more`
}

export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}

/**
 * Keeps a clipboard's entries and source folder in sync after an item (or a
 * folder that contains them) is renamed or moved to a new path.
 */
export function rewriteClipboardPaths(
  clip: ClipboardState | null,
  oldPath: string,
  newPath: string,
  newName: string,
): ClipboardState | null {
  if (!clip) return clip
  let changed = false
  const entries = clip.entries.map((entry) => {
    if (entry.path === oldPath) {
      changed = true
      return { ...entry, path: newPath, name: newName }
    }
    if (entry.path.startsWith(oldPath + '/')) {
      changed = true
      return { ...entry, path: newPath + entry.path.slice(oldPath.length) }
    }
    return entry
  })
  let sourceDir = clip.sourceDir
  if (sourceDir === oldPath) {
    sourceDir = newPath
    changed = true
  } else if (sourceDir.startsWith(oldPath + '/')) {
    sourceDir = newPath + sourceDir.slice(oldPath.length)
    changed = true
  }
  return changed ? { ...clip, entries, sourceDir } : clip
}

/** True for elements where typing keys should never trigger file shortcuts. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}
