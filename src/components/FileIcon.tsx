import {
  Clapperboard,
  File,
  FileArchive,
  FileCode,
  FileText,
  Folder,
  Image as ImageIcon,
  Music,
  Package,
  ScrollText,
  type LucideIcon,
} from 'lucide-react'
import { getFileCategory, type FileCategory } from '../lib/format'
import type { FileEntry } from '../types'
import { cx } from './utils'

const CATEGORY_ICON: Record<FileCategory, LucideIcon> = {
  folder: Folder,
  image: ImageIcon,
  video: Clapperboard,
  audio: Music,
  document: FileText,
  archive: FileArchive,
  apk: Package,
  code: FileCode,
  text: ScrollText,
  other: File,
}

export function categoryIcon(category: FileCategory): LucideIcon {
  return CATEGORY_ICON[category] ?? File
}

interface FileIconProps {
  entry: Pick<FileEntry, 'kind' | 'name'>
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  className?: string
  muted?: boolean
}

/**
 * File-type glyph on a soft gradient tile. Folders (and each file category)
 * get their own hue so items are recognisable at a glance in list, grid and
 * inspector views.
 */
export function FileIcon({ entry, size = 'md', className, muted = false }: FileIconProps) {
  const category = getFileCategory(entry)
  const Icon = CATEGORY_ICON[category]
  return (
    <span
      className={cx('file-tile', `file-tile--${category}`, `file-tile--${size}`, muted && 'is-muted', className)}
      aria-hidden="true"
    >
      <Icon strokeWidth={1.9} />
    </span>
  )
}
