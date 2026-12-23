import { useEffect, useMemo, useState } from 'react'
import {
  CircleAlert,
  Copy,
  Download,
  FilePenLine,
  FolderOpen,
  Scissors,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react'
import type { DeviceInfo, DirectoryListing, FileEntry, ItemDetails } from '../types'
import { errorMessage } from '../lib/backend'
import { api } from '../lib/bridge'
import {
  describeFileType,
  formatBytes,
  formatBytesExact,
  formatModified,
  getFileCategory,
  isEditableFile,
  type FileCategory,
} from '../lib/format'
import { pathDisplayName } from '../lib/path'
import { categoryIcon, FileIcon } from './FileIcon'
import { IconButton } from './Controls'
import { CATEGORY_ORDER, type SizeSummary } from './types'
import { breakableName, categoryCountLabel, cx, shortcut, sizeSummaryLabel } from './utils'

export interface InspectorProps {
  device: DeviceInfo | null
  currentPath: string
  listing: DirectoryListing | null
  folderSizes: Record<string, number>
  selectedEntries: FileEntry[]
  selectionSummary: SizeSummary
  refreshKey: number
  onOpen: (entry: FileEntry) => void
  onEdit: (entry: FileEntry) => void
  onDownload: (entries: FileEntry[]) => void
  onRename: (entry: FileEntry) => void
  onCopy: () => void
  onCut: () => void
  onDelete: (entries: FileEntry[]) => void
  onClearSelection: () => void
  onClose?: () => void
  /** True when rendered as a slide-over drawer rather than the docked column. */
  showClose?: boolean
}

function useItemDetails(deviceSerial: string | null, path: string, refreshKey: number) {
  const [details, setDetails] = useState<ItemDetails | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!deviceSerial) {
      setDetails(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .getItemDetails(deviceSerial, path)
      .then((result) => {
        if (cancelled) return
        setDetails(result)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [deviceSerial, path, refreshKey, nonce])

  const retry = () => setNonce((value) => value + 1)
  return { details, loading, error, retry }
}

interface SingleInspectorProps {
  entry: FileEntry
  device: DeviceInfo | null
  folderSizes: Record<string, number>
  refreshKey: number
  onOpen: (entry: FileEntry) => void
  onEdit: (entry: FileEntry) => void
  onDownload: (entries: FileEntry[]) => void
  onRename: (entry: FileEntry) => void
  onCopy: () => void
  onCut: () => void
  onDelete: (entries: FileEntry[]) => void
}

function SingleInspector({
  entry,
  device,
  folderSizes,
  refreshKey,
  onOpen,
  onEdit,
  onDownload,
  onRename,
  onCopy,
  onCut,
  onDelete,
}: SingleInspectorProps) {
  const serial = device?.serial ?? null
  const { details, loading, error, retry } = useItemDetails(serial, entry.path, refreshKey)
  const isFolder = entry.kind === 'folder'
  const editable = !isFolder && isEditableFile(entry.name)
  const computedFolderSize = folderSizes[entry.path]
  const knownFolderSize = typeof computedFolderSize === 'number' ? computedFolderSize : null
  const primarySize: number | null = isFolder ? (knownFolderSize ?? details?.size ?? null) : entry.size
  const sizePending = isFolder && primarySize === null && loading
  const modified = details?.modified ?? entry.modified

  const counts = isFolder && details && (details.fileCount !== null || details.folderCount !== null)
    ? `${details.fileCount ?? 0} file${(details.fileCount ?? 0) === 1 ? '' : 's'} · ${details.folderCount ?? 0} folder${(details.folderCount ?? 0) === 1 ? '' : 's'}`
    : null

  const folderSub = counts ?? (error ? 'Counts unavailable' : loading ? 'Reading folder…' : 'Recursive folder size')

  return (
    <div className="insp-single">
      <div className="insp-hero">
        <FileIcon entry={entry} size="lg" />
        <div className="insp-hero__titles">
          <div className="insp-hero__name" title={entry.name}>
            {breakableName(entry.name)}
          </div>
          <div className="insp-hero__chips">
            <span className="chip chip--ghost">{describeFileType(entry)}</span>
            {editable ? (
              <span className="chip chip--accent">
                <FilePenLine size={11} aria-hidden="true" /> Editable
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="path-box mono" title={entry.path}>
        {entry.path}
      </div>

      <dl className="insp-list">
        <div className="insp-row">
          <dt>Size</dt>
          <dd>
            {sizePending ? (
              <span className="pending-text">Calculating…</span>
            ) : (
              <span className="insp-strong mono">{primarySize === null ? '—' : formatBytes(primarySize)}</span>
            )}
            <span className="insp-sub mono">
              {isFolder ? folderSub : formatBytesExact(entry.size)}
            </span>
          </dd>
        </div>
        <div className="insp-row">
          <dt>Modified</dt>
          <dd>
            <span className="insp-value">{formatModified(modified)}</span>
          </dd>
        </div>
        {details?.permissions ? (
          <div className="insp-row">
            <dt>Permissions</dt>
            <dd>
              <span className="insp-value mono insp-code">{details.permissions}</span>
            </dd>
          </div>
        ) : null}
        {details && (details.owner || details.group) ? (
          <div className="insp-row">
            <dt>Owner</dt>
            <dd>
              <span className="insp-value mono insp-code">{[details.owner, details.group].filter(Boolean).join(' · ')}</span>
            </dd>
          </div>
        ) : null}
        {loading && !details ? (
          <div className="insp-row insp-row--skeleton" aria-hidden="true">
            <dt>
              <span className="sk sk--line sk--line-sm" style={{ width: 58 }} />
            </dt>
            <dd>
              <span className="sk sk--line" style={{ width: 116 }} />
            </dd>
          </div>
        ) : null}
      </dl>

      {error ? (
        <div className="insp-inline-error" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span className="insp-inline-error__text">Some details couldn’t be loaded. {error}</span>
          <button type="button" className="link-btn" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}

      <div className="insp-actions">
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => onDownload([entry])}
          disabled={!device}
          title="Download this item to your computer"
        >
          <Download size={15} /> Download to PC
        </button>
        <div className="insp-actions__grid">
          {isFolder ? (
            <button type="button" className="btn btn--subtle" onClick={() => onOpen(entry)}>
              <FolderOpen size={14} /> Open
            </button>
          ) : null}
          {editable ? (
            <button
              type="button"
              className="btn btn--subtle"
              onClick={() => onEdit(entry)}
              title={`Open in the text editor (${shortcut('S')} saves)`}
            >
              <FilePenLine size={14} /> Edit
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--subtle"
            onClick={() => onRename(entry)}
            title={`Rename (F2)`}
          >
            <SquarePen size={14} /> Rename
          </button>
          <button type="button" className="btn btn--subtle" onClick={onCopy} title={`Copy (${shortcut('C')})`}>
            <Copy size={14} /> Copy
          </button>
          <button type="button" className="btn btn--subtle" onClick={onCut} title={`Cut (${shortcut('X')})`}>
            <Scissors size={14} /> Cut
          </button>
          <button
            type="button"
            className="btn btn--subtle btn--danger-ghost insp-actions__wide"
            onClick={() => onDelete([entry])}
            title="Delete (Del)"
          >
            <Trash2 size={14} /> Delete
          </button>
        </div>
      </div>
    </div>
  )
}

interface MultipleInspectorProps {
  entries: FileEntry[]
  summary: SizeSummary
  device: DeviceInfo | null
  onDownload: (entries: FileEntry[]) => void
  onCopy: () => void
  onCut: () => void
  onDelete: (entries: FileEntry[]) => void
  onClearSelection: () => void
}

function MultipleInspector({
  entries,
  summary,
  device,
  onDownload,
  onCopy,
  onCut,
  onDelete,
  onClearSelection,
}: MultipleInspectorProps) {
  const breakdown = useMemo(() => {
    const counts = new Map<FileCategory, number>()
    for (const entry of entries) {
      const category = getFileCategory(entry)
      counts.set(category, (counts.get(category) ?? 0) + 1)
    }
    return CATEGORY_ORDER.filter((category) => counts.has(category)).map((category) => ({
      category,
      count: counts.get(category) ?? 0,
    }))
  }, [entries])

  return (
    <div className="insp-multi">
      <div className="insp-hero insp-hero--multi">
        <div className="insp-stack" aria-hidden="true">
          {entries.slice(0, 3).map((entry, index) => (
            <span className="insp-stack__item" key={entry.path} style={{ zIndex: 3 - index }}>
              <FileIcon entry={entry} size="md" />
            </span>
          ))}
          {entries.length > 3 ? <span className="insp-stack__more mono">+{entries.length - 3}</span> : null}
        </div>
        <div className="insp-hero__titles">
          <div className="insp-hero__name">{entries.length} items selected</div>
          <div className="insp-hero__sub">Ready to copy, move, download or delete</div>
        </div>
      </div>

      <div className="insp-size-hero">
        <span className="insp-size-hero__label">Combined size</span>
        <span className="insp-size-hero__value mono">{sizeSummaryLabel(summary)}</span>
        {summary.unknownFolders === 0 && summary.knownBytes > 0 ? (
          <span className="insp-size-hero__sub mono">{formatBytesExact(summary.knownBytes)}</span>
        ) : (
          <span className="insp-size-hero__sub">Folders are measured recursively.</span>
        )}
      </div>

      <div className="breakdown" aria-label="Selection breakdown">
        {breakdown.map((item) => {
          const Icon = categoryIcon(item.category)
          return (
            <span className={cx('breakdown__chip', `cat-${item.category}`)} key={item.category}>
              <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
              {categoryCountLabel(item.category, item.count)}
            </span>
          )
        })}
      </div>

      <div className="insp-preview-wrap">
        <span className="section-label">In this selection</span>
        <ul className="insp-preview">
          {entries.slice(0, 5).map((entry) => (
            <li key={entry.path}>
              <FileIcon entry={entry} size="xs" />
              <span className="insp-preview__name" title={entry.name}>
                {entry.name}
              </span>
            </li>
          ))}
        </ul>
        {entries.length > 5 ? <p className="insp-more">and {entries.length - 5} more…</p> : null}
      </div>

      <div className="insp-actions">
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => onDownload(entries)}
          disabled={!device}
          title="Download the selected items to your computer"
        >
          <Download size={15} /> Download {entries.length} items
        </button>
        <div className="insp-actions__grid">
          <button type="button" className="btn btn--subtle" onClick={onCopy} title={`Copy (${shortcut('C')})`}>
            <Copy size={14} /> Copy
          </button>
          <button type="button" className="btn btn--subtle" onClick={onCut} title={`Cut (${shortcut('X')})`}>
            <Scissors size={14} /> Cut
          </button>
          <button
            type="button"
            className="btn btn--subtle btn--danger-ghost"
            onClick={() => onDelete(entries)}
            title="Delete (Del)"
          >
            <Trash2 size={14} /> Delete
          </button>
          <button type="button" className="btn btn--subtle" onClick={onClearSelection} title="Clear selection">
            <X size={14} /> Clear
          </button>
        </div>
      </div>
    </div>
  )
}

interface FolderOverviewProps {
  device: DeviceInfo | null
  currentPath: string
  listing: DirectoryListing | null
  folderSizes: Record<string, number>
  refreshKey: number
}

const SHORTCUTS: ReadonlyArray<readonly [string, string]> = [
  ['Copy selected', shortcut('C')],
  ['Cut selected', shortcut('X')],
  ['Paste here', shortcut('V')],
  ['Select all shown', shortcut('A')],
  ['Rename item', 'F2'],
  ['Delete selected', 'Del'],
  ['Open item', 'Enter'],
  ['Search this folder', '/'],
  ['Back', 'Alt ←'],
  ['Forward', 'Alt →'],
  ['Up one level', 'Alt ↑'],
]

function FolderOverview({ device, currentPath, listing, folderSizes, refreshKey }: FolderOverviewProps) {
  const serial = device?.serial ?? null
  const { details, loading, error, retry } = useItemDetails(serial, currentPath, refreshKey)
  const folderName = pathDisplayName(currentPath)
  const computedFolderSize = folderSizes[currentPath]
  const knownFolderSize = typeof computedFolderSize === 'number' ? computedFolderSize : null
  const primarySize: number | null = details?.size ?? knownFolderSize
  const sizePending = primarySize === null && loading

  const directFolders = listing ? listing.entries.filter((entry) => entry.kind === 'folder').length : null
  const directFiles = listing ? listing.entries.filter((entry) => entry.kind === 'file').length : null

  const recursiveSub = details
    ? `${details.fileCount ?? 0} file${(details.fileCount ?? 0) === 1 ? '' : 's'} · ${details.folderCount ?? 0} folder${(details.folderCount ?? 0) === 1 ? '' : 's'} inside`
    : error
      ? 'Details unavailable'
      : loading
        ? 'Reading folder…'
        : 'Recursive folder size'

  return (
    <div className="insp-folder">
      <div className="insp-hero">
        <FileIcon entry={{ kind: 'folder', name: folderName }} size="lg" />
        <div className="insp-hero__titles">
          <div className="insp-hero__name" title={folderName}>
            {breakableName(folderName)}
          </div>
          <div className="insp-hero__chips">
            <span className="chip chip--accent">Current folder</span>
            <span className="chip chip--ghost">Folder</span>
          </div>
        </div>
      </div>

      <div className="path-box mono" title={currentPath}>
        {currentPath}
      </div>

      <dl className="insp-list">
        <div className="insp-row">
          <dt>Size</dt>
          <dd>
            {sizePending ? (
              <span className="pending-text">Calculating…</span>
            ) : (
              <span className="insp-strong mono">{primarySize === null ? '—' : formatBytes(primarySize)}</span>
            )}
            <span className="insp-sub mono">{recursiveSub}</span>
          </dd>
        </div>
        <div className="insp-row">
          <dt>In this folder</dt>
          <dd>
            <span className="insp-value">
              {directFolders === null || directFiles === null
                ? '—'
                : `${directFolders} folder${directFolders === 1 ? '' : 's'} · ${directFiles} file${directFiles === 1 ? '' : 's'}`}
            </span>
          </dd>
        </div>
        {details ? (
          <div className="insp-row">
            <dt>Modified</dt>
            <dd>
              <span className="insp-value">{formatModified(details.modified)}</span>
            </dd>
          </div>
        ) : null}
        {details?.permissions ? (
          <div className="insp-row">
            <dt>Permissions</dt>
            <dd>
              <span className="insp-value mono insp-code">{details.permissions}</span>
            </dd>
          </div>
        ) : null}
        {loading && !details ? (
          <div className="insp-row insp-row--skeleton" aria-hidden="true">
            <dt>
              <span className="sk sk--line sk--line-sm" style={{ width: 58 }} />
            </dt>
            <dd>
              <span className="sk sk--line" style={{ width: 116 }} />
            </dd>
          </div>
        ) : null}
      </dl>

      {error ? (
        <div className="insp-inline-error" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span className="insp-inline-error__text">Folder details couldn’t be loaded. {error}</span>
          <button type="button" className="link-btn" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}

      <div className="cheatsheet">
        <div className="cheatsheet__head">
          <span className="section-label">Keyboard shortcuts</span>
          <span className="cheatsheet__hint">Select an item to see its details</span>
        </div>
        <dl className="cheatsheet__list">
          {SHORTCUTS.map(([label, keys]) => (
            <div className="cheatsheet__row" key={label}>
              <dt>{label}</dt>
              <dd>
                <kbd>{keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}

/** Docked or slide-over details panel: single item, multi-selection, or folder summary. */
export function Inspector({
  device,
  currentPath,
  listing,
  folderSizes,
  selectedEntries,
  selectionSummary,
  refreshKey,
  onOpen,
  onEdit,
  onDownload,
  onRename,
  onCopy,
  onCut,
  onDelete,
  onClearSelection,
  onClose,
  showClose = false,
}: InspectorProps) {
  const single = selectedEntries.length === 1 ? selectedEntries[0] : null
  const contextLabel = single ? 'Selected item' : selectedEntries.length > 1 ? `${selectedEntries.length} selected` : 'Current folder'

  return (
    <div className="inspector">
      <header className="inspector__head">
        <div className="inspector__heading">
          <span className="section-label">Inspector</span>
          <span className="inspector__context">{contextLabel}</span>
        </div>
        {showClose ? (
          <IconButton label="Close details panel" size="sm" onClick={onClose} autoFocus>
            <X size={16} />
          </IconButton>
        ) : null}
      </header>
      <div className="inspector__scroll">
        {single ? (
          <SingleInspector
            key={single.path}
            entry={single}
            device={device}
            folderSizes={folderSizes}
            refreshKey={refreshKey}
            onOpen={onOpen}
            onEdit={onEdit}
            onDownload={onDownload}
            onRename={onRename}
            onCopy={onCopy}
            onCut={onCut}
            onDelete={onDelete}
          />
        ) : selectedEntries.length > 1 ? (
          <MultipleInspector
            entries={selectedEntries}
            summary={selectionSummary}
            device={device}
            onDownload={onDownload}
            onCopy={onCopy}
            onCut={onCut}
            onDelete={onDelete}
            onClearSelection={onClearSelection}
          />
        ) : (
          <FolderOverview
            key={currentPath}
            device={device}
            currentPath={currentPath}
            listing={listing}
            folderSizes={folderSizes}
            refreshKey={refreshKey}
          />
        )}
      </div>
    </div>
  )
}
