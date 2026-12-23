/**
 * Remote (Android) path helpers. All returned paths are absolute POSIX paths
 * with duplicate slashes removed and no trailing slash (except "/").
 */

export const INTERNAL_STORAGE_ROOTS = ['/sdcard', '/storage/emulated/0'] as const

export interface Breadcrumb {
  label: string
  path: string
}

export function normalizeRemotePath(input: string): string {
  // Do not trim: spaces (including trailing ones) are valid characters in
  // Android filenames and must be preserved.
  const source = input || '/'
  const parts: string[] = []
  for (const segment of source.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  return '/' + parts.join('/')
}

export function joinRemotePath(dir: string, name: string): string {
  const parent = normalizeRemotePath(dir)
  const child = name.replace(/^\/+/, '')
  if (!child) return parent
  return parent === '/' ? `/${child}` : `${parent}/${child}`
}

export function parentRemotePath(path: string): string | null {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') return null
  const index = normalized.lastIndexOf('/')
  return index <= 0 ? '/' : normalized.slice(0, index)
}

export function remoteBaseName(path: string): string {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') return '/'
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** True when `candidate` is `ancestor` itself or lives anywhere inside it. */
export function isSameOrDescendant(candidate: string, ancestor: string): boolean {
  const child = normalizeRemotePath(candidate)
  const parent = normalizeRemotePath(ancestor)
  if (parent === '/') return true
  return child === parent || child.startsWith(parent + '/')
}

/** Human-friendly label for roots that users recognise. */
export function pathDisplayName(path: string): string {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') return 'Device'
  if ((INTERNAL_STORAGE_ROOTS as readonly string[]).includes(normalized)) return 'Internal storage'
  return remoteBaseName(normalized)
}

/**
 * Splits a path into clickable breadcrumb segments. Internal storage gets a
 * friendly label instead of the raw "/sdcard" segment.
 */
export function toBreadcrumbs(path: string): Breadcrumb[] {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') return [{ label: 'Device', path: '/' }]

  for (const root of INTERNAL_STORAGE_ROOTS) {
    if (normalized === root) return [{ label: 'Internal storage', path: root }]
    if (normalized.startsWith(root + '/')) {
      const crumbs: Breadcrumb[] = [{ label: 'Internal storage', path: root }]
      const rest = normalized.slice(root.length + 1).split('/')
      let current: string = root
      for (const segment of rest) {
        current = `${current}/${segment}`
        crumbs.push({ label: segment, path: current })
      }
      return crumbs
    }
  }

  const crumbs: Breadcrumb[] = [{ label: 'Device', path: '/' }]
  const segments = normalized.slice(1).split('/')
  let current = ''
  for (const segment of segments) {
    current += `/${segment}`
    crumbs.push({ label: segment, path: current })
  }
  return crumbs
}

/** Truncates very long paths for compact UI (keeps the first and last parts). */
export function compactPath(path: string, maxLength = 42): string {
  const normalized = normalizeRemotePath(path)
  if (normalized.length <= maxLength) return normalized
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length <= 2) return normalized
  const tail = parts[parts.length - 1]
  let head = parts.slice(0, -1)
  while (head.length > 0 && `/${head.join('/')}/…/${tail}`.length > maxLength) {
    head = head.slice(1)
  }
  return head.length === 0 ? `/…/${tail}` : `/${head.join('/')}/…/${tail}`
}
