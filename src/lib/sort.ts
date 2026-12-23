import type { FileEntry, SortDirection, SortKey } from '../types'

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * Sorts a directory listing with folders always grouped first (a familiar
 * file-manager convention), then the chosen key and direction.
 */
export function sortEntries(
  entries: FileEntry[],
  key: SortKey,
  direction: SortDirection,
  folderSizes: Record<string, number> = {},
): FileEntry[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1

    let result = 0
    if (key === 'name') {
      result = collator.compare(a.name, b.name)
    } else if (key === 'size') {
      const sizeA = a.kind === 'folder' ? (folderSizes[a.path] ?? 0) : a.size
      const sizeB = b.kind === 'folder' ? (folderSizes[b.path] ?? 0) : b.size
      result = sizeA - sizeB
    } else {
      result = (a.modified ?? 0) - (b.modified ?? 0)
    }

    if (result === 0) return collator.compare(a.name, b.name)
    return result * factor
  })
}

export function filterEntries(entries: FileEntry[], query: string): FileEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return entries
  return entries.filter((entry) => entry.name.toLowerCase().includes(needle))
}
