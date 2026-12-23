import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  RotateCcw,
  Scissors,
  SearchX,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react'
import type { FileEntry, FileKind, SortDirection, SortKey, ViewMode } from '../types'
import { describeFileType, formatBytes, formatBytesExact, formatModified } from '../lib/format'
import { pathDisplayName } from '../lib/path'
import { FileIcon } from './FileIcon'
import { Spinner } from './Controls'
import type { RenameState } from './types'
import { breakableName, cx } from './utils'

export interface FileListProps {
  path: string
  deviceSerial: string | null
  entries: FileEntry[]
  totalCount: number
  loading: boolean
  error: string | null
  hasListing: boolean
  searchQuery: string
  viewMode: ViewMode
  sortKey: SortKey
  sortDir: SortDirection
  onSort: (key: SortKey) => void
  onSetSortKey: (key: SortKey) => void
  onToggleSortDir: () => void
  selectedPaths: Set<string>
  folderSizes: Record<string, number>
  cutPaths: Set<string>
  renaming: RenameState | null
  onSelect: (entry: FileEntry, index: number, mods: { toggle: boolean; range: boolean }) => void
  onToggleSelect: (entry: FileEntry, index: number) => void
  onToggleSelectAll: () => void
  onClearSelection: () => void
  onOpen: (entry: FileEntry) => void
  onContextMenu: (entry: FileEntry | null, x: number, y: number) => void
  onRenameChange: (value: string) => void
  onRenameCommit: () => void
  onRenameBlur: () => void
  onRenameCancel: () => void
  onRetry: () => void
  onGoUp: () => void
  canGoUp: boolean
  onNewFolder: () => void
  onClearSearch: () => void
  scrollResetKey: string
}

interface TriCheckboxProps {
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  label: string
  onChange: () => void
}

function TriCheckbox({ checked, indeterminate = false, disabled = false, label, onChange }: TriCheckboxProps) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="check"
      checked={checked}
      disabled={disabled}
      onChange={() => onChange()}
      aria-label={label}
    />
  )
}

interface SortButtonProps {
  label: string
  column: SortKey
  sortKey: SortKey
  sortDir: SortDirection
  align?: 'left' | 'right'
  onSort: (key: SortKey) => void
}

function SortButton({ label, column, sortKey, sortDir, align = 'left', onSort }: SortButtonProps) {
  const active = sortKey === column
  return (
    <button
      type="button"
      className={cx('sort-btn', active && 'is-active', align === 'right' && 'is-right')}
      onClick={() => onSort(column)}
      title={`Sort by ${label.toLowerCase()}`}
      aria-label={`Sort by ${label.toLowerCase()}${active ? `, currently ${sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
    >
      <span>{label}</span>
      <span className="sort-btn__icon" aria-hidden="true">
        {active ? (
          sortDir === 'asc' ? (
            <ArrowUp size={12} strokeWidth={2.6} />
          ) : (
            <ArrowDown size={12} strokeWidth={2.6} />
          )
        ) : (
          <ArrowUpDown size={12} />
        )}
      </span>
    </button>
  )
}

interface RenameFieldProps {
  renaming: RenameState
  entryKind: FileKind
  onChange: (value: string) => void
  onCommit: () => void
  onBlur: () => void
  onCancel: () => void
}

/** Inline rename editor used in both list rows and grid cards. */
function RenameField({ renaming, entryKind, onChange, onCommit, onBlur, onCancel }: RenameFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const skipBlurRef = useRef(false)
  const savingRef = useRef(renaming.saving)
  savingRef.current = renaming.saving
  const errorId = useId()

  // Focus + select the base name when the editor mounts for a row.
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    const value = input.value
    if (entryKind === 'file') {
      const dot = value.lastIndexOf('.')
      if (dot > 0) input.setSelectionRange(0, dot)
      else input.select()
    } else {
      input.select()
    }
  }, [entryKind])

  // Keep focus on the field when validation or the backend rejects the name.
  useEffect(() => {
    if (renaming.error && !savingRef.current) inputRef.current?.focus({ preventScroll: true })
  }, [renaming.error])

  return (
    <span
      className="rename-field"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        className={cx('rename-input', renaming.error && 'has-error')}
        value={renaming.value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            if (savingRef.current) return
            onCommit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            skipBlurRef.current = true
            onCancel()
          }
        }}
        onBlur={() => {
          if (skipBlurRef.current || savingRef.current) return
          onBlur()
        }}
        onFocus={(event) => event.stopPropagation()}
        aria-label="New name"
        aria-invalid={renaming.error ? true : undefined}
        aria-describedby={renaming.error ? errorId : undefined}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        readOnly={renaming.saving}
      />
      {renaming.saving ? (
        <span className="rename-field__spinner" aria-hidden="true">
          <Spinner size={12} />
        </span>
      ) : null}
      {renaming.error ? (
        <span className="rename-error" id={errorId} role="alert">
          {renaming.error}
        </span>
      ) : null}
    </span>
  )
}

function sizeText(entry: FileEntry, folderSizes: Record<string, number>): { text: string; pending: boolean; title: string } {
  if (entry.kind === 'folder') {
    const size = folderSizes[entry.path]
    if (typeof size === 'number' && Number.isFinite(size)) {
      return { text: formatBytes(size), pending: false, title: `Calculated folder size · ${formatBytesExact(size)}` }
    }
    return { text: 'Calculating…', pending: true, title: 'Calculating folder size…' }
  }
  return { text: formatBytes(entry.size), pending: false, title: formatBytesExact(entry.size) }
}

export function FileList({
  path,
  deviceSerial,
  entries,
  totalCount,
  loading,
  error,
  hasListing,
  searchQuery,
  viewMode,
  sortKey,
  sortDir,
  onSort,
  onSetSortKey,
  onToggleSortDir,
  selectedPaths,
  folderSizes,
  cutPaths,
  renaming,
  onSelect,
  onToggleSelect,
  onToggleSelectAll,
  onClearSelection,
  onOpen,
  onContextMenu,
  onRenameChange,
  onRenameCommit,
  onRenameBlur,
  onRenameCancel,
  onRetry,
  onGoUp,
  canGoUp,
  onNewFolder,
  onClearSearch,
  scrollResetKey,
}: FileListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [activeIndex, setActiveIndex] = useState(-1)

  const trimmedQuery = searchQuery.trim()
  const folderLabel = pathDisplayName(path)
  const hasRows = entries.length > 0
  const allSelected = hasRows && entries.every((entry) => selectedPaths.has(entry.path))
  const someSelected = hasRows && entries.some((entry) => selectedPaths.has(entry.path))
  // The roving focus cursor might briefly point past the end after filtering or sorting.
  const cursorIndex = activeIndex >= 0 && activeIndex < entries.length ? activeIndex : -1

  // Reset scroll + keyboard cursor whenever the folder, filter, sort or view changes.
  useEffect(() => {
    const element = scrollRef.current
    if (element) element.scrollTop = 0
    setActiveIndex(-1)
  }, [scrollResetKey, viewMode])

  const focusRow = (index: number) => {
    const container = listRef.current
    if (!container) return
    const row = container.querySelector<HTMLElement>(`[data-row-index="${index}"]`)
    if (!row) return
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setActiveIndex(index)
  }

  const getGridColumns = () => {
    const grid = viewMode === 'grid' ? listRef.current : null
    if (!grid) return 1
    const columns = window.getComputedStyle(grid).gridTemplateColumns.split(' ').filter((part) => part && part !== 'none')
    return Math.max(1, columns.length)
  }

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const count = entries.length
    const target = event.target as HTMLElement
    const onCheckbox = target instanceof HTMLInputElement && target.type === 'checkbox'

    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      if (count === 0) return
      event.preventDefault()
      event.stopPropagation()
      const columns = viewMode === 'grid' ? getGridColumns() : 1
      const from = cursorIndex
      let next = from
      if (event.key === 'ArrowDown') next = from < 0 ? 0 : Math.min(count - 1, from + columns)
      else if (event.key === 'ArrowUp') next = from < 0 ? count - 1 : Math.max(0, from - columns)
      else if (event.key === 'ArrowRight') next = from < 0 ? 0 : Math.min(count - 1, from + 1)
      else if (event.key === 'ArrowLeft') next = from < 0 ? 0 : Math.max(0, from - 1)
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = count - 1
      focusRow(next)
      const entry = entries[next]
      if (!entry) return
      if (event.shiftKey) onSelect(entry, next, { toggle: false, range: true })
      else onSelect(entry, next, { toggle: false, range: false })
      return
    }

    if (event.key === 'Enter') {
      if (cursorIndex >= 0 && entries[cursorIndex]) {
        event.preventDefault()
        event.stopPropagation()
        onOpen(entries[cursorIndex])
      }
      return
    }

    if (event.key === ' ') {
      if (onCheckbox) return
      if (cursorIndex >= 0 && entries[cursorIndex]) {
        event.preventDefault()
        event.stopPropagation()
        onToggleSelect(entries[cursorIndex], cursorIndex)
      }
    }
  }

  const handleScrollClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-row]')) return
    // The sticky header, toolbar and state views sit inside the scroll container but own their clicks.
    if (target.closest('.file-head, .grid-toolbar, .state-view')) return
    if (selectedPaths.size > 0) onClearSelection()
  }

  const handleScrollContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-row], .file-head, .grid-toolbar')) return
    event.preventDefault()
    onContextMenu(null, event.clientX, event.clientY)
  }

  const renderCheckHit = (entry: FileEntry, index: number, isSelected: boolean) => (
    <label
      className="check-hit"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <input
        type="checkbox"
        className="check"
        checked={isSelected}
        onChange={() => onToggleSelect(entry, index)}
        aria-label={`Select ${entry.name}`}
        tabIndex={-1}
      />
    </label>
  )

  const renderRename = (entry: FileEntry) => (
    <RenameField
      key={`rename-${entry.path}`}
      renaming={renaming as RenameState}
      entryKind={entry.kind}
      onChange={onRenameChange}
      onCommit={onRenameCommit}
      onBlur={onRenameBlur}
      onCancel={onRenameCancel}
    />
  )

  const rowTabIndex = (index: number) => (index === cursorIndex || (cursorIndex === -1 && index === 0) ? 0 : -1)

  const rowInteractions = (entry: FileEntry, index: number) => ({
    role: 'option' as const,
    'aria-selected': selectedPaths.has(entry.path),
    'data-row': 'true',
    'data-row-index': index,
    tabIndex: rowTabIndex(index),
    onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
      onSelect(entry, index, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
    },
    onDoubleClick: () => onOpen(entry),
    onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault()
      onContextMenu(entry, event.clientX, event.clientY)
    },
    onFocus: (event: ReactFocusEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget) setActiveIndex(index)
    },
  })

  const listHeader = !loading && !error && hasRows && viewMode === 'list' ? (
    <div className="file-head">
      <span className="file-head__check">
        <TriCheckbox checked={allSelected} indeterminate={someSelected && !allSelected} onChange={onToggleSelectAll} label="Select all shown items" />
      </span>
      <span aria-hidden="true" />
      <SortButton label="Name" column="name" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
      <SortButton label="Size" column="size" sortKey={sortKey} sortDir={sortDir} align="right" onSort={onSort} />
      <span className="file-head__modified">
        <SortButton label="Modified" column="modified" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
      </span>
    </div>
  ) : null

  const gridToolbar = !loading && !error && hasRows && viewMode === 'grid' ? (
    <div className="grid-toolbar">
      <span className="grid-toolbar__count">
        <strong>{entries.length}</strong> {entries.length === 1 ? 'item' : 'items'}
        {trimmedQuery ? <span className="grid-toolbar__filtered"> · filtered</span> : null}
      </span>
      <div className="grid-toolbar__sort">
        <label className="grid-toolbar__label" htmlFor="grid-sort-select">
          Sort
        </label>
        <div className="select-wrap">
          <select
            id="grid-sort-select"
            className="select"
            value={sortKey}
            onChange={(event) => onSetSortKey(event.target.value as SortKey)}
          >
            <option value="name">Name</option>
            <option value="size">Size</option>
            <option value="modified">Modified</option>
          </select>
          <ChevronDown size={13} className="select__chevron" aria-hidden="true" />
        </div>
        <button
          type="button"
          className="icon-btn icon-btn--ghost icon-btn--sm"
          onClick={onToggleSortDir}
          aria-label={sortDir === 'asc' ? 'Sorted ascending — switch to descending' : 'Sorted descending — switch to ascending'}
          title={sortDir === 'asc' ? 'Ascending — click for descending' : 'Descending — click for ascending'}
        >
          {sortDir === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
        </button>
      </div>
    </div>
  ) : null

  return (
    <section className={cx('listing-card', loading && 'is-loading')} aria-label={`Contents of ${folderLabel}`} aria-busy={loading || undefined}>
      <div
        ref={scrollRef}
        className={cx('listing-scroll', `listing-scroll--${viewMode}`)}
        onClick={handleScrollClick}
        onContextMenu={handleScrollContextMenu}
      >
        {listHeader}
        {gridToolbar}
        {loading ? (
          <>
            <span className="sr-only" role="status">
              Loading {folderLabel}…
            </span>
            {viewMode === 'grid' ? (
              <div className="skeleton-grid" aria-hidden="true">
                {Array.from({ length: 12 }, (_, index) => (
                  <div className="skeleton-card" key={index}>
                    <span className="sk sk--tile-lg" />
                    <span className="sk sk--line" style={{ width: `${55 + ((index * 13) % 30)}%` }} />
                    <span className="sk sk--line sk--line-sm" style={{ width: `${35 + ((index * 7) % 25)}%` }} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="skeleton-list" aria-hidden="true">
                {Array.from({ length: 9 }, (_, index) => (
                  <div className="skeleton-row" key={index}>
                    <span className="sk sk--tile" />
                    <span className="skeleton-row__text">
                      <span className="sk sk--line" style={{ width: `${36 + ((index * 17) % 34)}%` }} />
                      <span className="sk sk--line sk--line-sm" style={{ width: `${18 + ((index * 11) % 16)}%` }} />
                    </span>
                    <span className="sk sk--line" style={{ width: 52 }} />
                    <span className="sk sk--line" style={{ width: 88 }} />
                  </div>
                ))}
              </div>
            )}
          </>
        ) : error ? (
          <div className="state-view" role="alert">
            <div className="state-view__art state-view__art--error" aria-hidden="true">
              <TriangleAlert size={28} strokeWidth={1.8} />
            </div>
            <h2 className="state-view__title">Couldn’t open “{folderLabel}”</h2>
            <p className="state-view__text state-view__text--mono">{error}</p>
            <div className="state-view__actions">
              <button type="button" className="btn btn--primary" onClick={onRetry}>
                <RotateCcw size={14} /> Try again
              </button>
              {canGoUp ? (
                <button type="button" className="btn btn--subtle" onClick={onGoUp}>
                  <ArrowUp size={14} /> Go up one level
                </button>
              ) : null}
            </div>
            <p className="state-view__hint">
              The folder may have been moved or removed, or the device may have disconnected.
            </p>
          </div>
        ) : !hasListing ? null : totalCount === 0 ? (
          <div className="state-view">
            <div className="state-view__art state-view__art--folder" aria-hidden="true">
              <span className="state-view__art-ring" />
              <FolderOpen size={32} strokeWidth={1.7} />
              <Sparkles size={15} className="state-view__art-spark" />
            </div>
            <h2 className="state-view__title">This folder is empty</h2>
            <p className="state-view__text">
              Nothing in “{folderLabel}” yet. Create a folder, or copy items here from another folder.
            </p>
            <div className="state-view__actions">
              <button type="button" className="btn btn--primary" onClick={onNewFolder}>
                <FolderPlus size={14} /> New folder
              </button>
            </div>
          </div>
        ) : !hasRows ? (
          <div className="state-view">
            <div className="state-view__art state-view__art--search" aria-hidden="true">
              <SearchX size={28} strokeWidth={1.8} />
            </div>
            <h2 className="state-view__title">No matches for “{trimmedQuery}”</h2>
            <p className="state-view__text">
              Nothing in “{folderLabel}” matches your search. Try a shorter name or check the spelling.
            </p>
            <div className="state-view__actions">
              <button type="button" className="btn btn--primary" onClick={onClearSearch}>
                <X size={14} /> Clear search
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={listRef}
            className={cx('file-listbox', viewMode === 'grid' ? 'file-grid' : 'file-list')}
            role="listbox"
            aria-label={`Files in ${folderLabel}`}
            aria-multiselectable="true"
            data-file-list="true"
            data-device={deviceSerial ?? undefined}
            onKeyDown={handleListKeyDown}
          >
            {viewMode === 'list'
              ? entries.map((entry, index) => {
                  const isSelected = selectedPaths.has(entry.path)
                  const isCut = cutPaths.has(entry.path)
                  const isRenaming = renaming?.path === entry.path
                  const size = sizeText(entry, folderSizes)
                  return (
                    <div
                      key={entry.path}
                      {...rowInteractions(entry, index)}
                      className={cx(
                        'file-row',
                        isSelected && 'is-selected',
                        isCut && 'is-cut',
                        isRenaming && 'is-renaming',
                      )}
                      title={isRenaming ? undefined : entry.name}
                    >
                      <span className="file-row__check">{renderCheckHit(entry, index, isSelected)}</span>
                      <FileIcon entry={entry} size="md" />
                      <span className="row-name">
                        {isRenaming ? (
                          renderRename(entry)
                        ) : (
                          <>
                            <span className="row-name__line">
                              <span className="row-name__text">{entry.name}</span>
                              {isCut ? (
                                <span className="row-cut" title="Cut pending — paste to move">
                                  <Scissors size={12} aria-hidden="true" />
                                  <span className="sr-only">Cut pending</span>
                                </span>
                              ) : null}
                            </span>
                            <span className="row-type">{describeFileType(entry)}</span>
                          </>
                        )}
                      </span>
                      <span className={cx('row-size mono', size.pending && 'is-pending')} title={size.title}>
                        {size.text}
                      </span>
                      <span className="row-modified" title={formatModified(entry.modified)}>
                        {formatModified(entry.modified)}
                      </span>
                    </div>
                  )
                })
              : entries.map((entry, index) => {
                  const isSelected = selectedPaths.has(entry.path)
                  const isCut = cutPaths.has(entry.path)
                  const isRenaming = renaming?.path === entry.path
                  const size = sizeText(entry, folderSizes)
                  return (
                    <div
                      key={entry.path}
                      {...rowInteractions(entry, index)}
                      className={cx(
                        'file-card',
                        isSelected && 'is-selected',
                        isCut && 'is-cut',
                        isRenaming && 'is-renaming',
                      )}
                      title={isRenaming ? undefined : entry.name}
                    >
                      <span className="file-card__check">{renderCheckHit(entry, index, isSelected)}</span>
                      <div className="file-card__tile">
                        <FileIcon entry={entry} size="lg" />
                      </div>
                      <div className="file-card__name">
                        {isRenaming ? (
                          renderRename(entry)
                        ) : (
                          <span className="file-card__name-line">
                            <span className="file-card__name-text">{breakableName(entry.name)}</span>
                            {isCut ? (
                              <span className="row-cut" title="Cut pending — paste to move">
                                <Scissors size={12} aria-hidden="true" />
                                <span className="sr-only">Cut pending</span>
                              </span>
                            ) : null}
                          </span>
                        )}
                      </div>
                      {!isRenaming ? (
                        <div className="file-card__meta">
                          <span className={cx('file-card__size mono', size.pending && 'is-pending')} title={size.title}>
                            {size.text}
                          </span>
                          <span className="file-card__modified">{formatModified(entry.modified)}</span>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
          </div>
        )}
      </div>
    </section>
  )
}
