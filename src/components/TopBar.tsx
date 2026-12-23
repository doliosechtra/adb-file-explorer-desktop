import { useEffect, useRef, type RefObject } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  HardDrive,
  LayoutGrid,
  List,
  PanelRight,
  RefreshCw,
  Search,
  Smartphone,
  X,
} from 'lucide-react'
import type { Breadcrumb } from '../lib/path'
import { formatSpeed } from '../lib/format'
import type { ViewMode } from '../types'
import type { TransferSummary } from './types'
import { IconButton } from './Controls'
import { cx } from './utils'

interface TopBarProps {
  canGoBack: boolean
  canGoForward: boolean
  canGoUp: boolean
  onBack: () => void
  onForward: () => void
  onUp: () => void
  crumbs: Breadcrumb[]
  currentPath: string
  onNavigate: (path: string) => void
  onRefresh: () => void
  refreshing: boolean
  refreshDisabled: boolean
  searchQuery: string
  onSearchChange: (value: string) => void
  searchInputRef: RefObject<HTMLInputElement | null>
  searchDisabled: boolean
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  inspectorActive: boolean
  onToggleInspector: () => void
  inspectorToggleRef?: RefObject<HTMLButtonElement | null>
  inspectorDisabled: boolean
  inspectorTitle: string
  transfer: TransferSummary | null
  onOpenTransfers: () => void
  disabled: boolean
}

export function TopBar({
  canGoBack,
  canGoForward,
  canGoUp,
  onBack,
  onForward,
  onUp,
  crumbs,
  currentPath,
  onNavigate,
  onRefresh,
  refreshing,
  refreshDisabled,
  searchQuery,
  onSearchChange,
  searchInputRef,
  searchDisabled,
  viewMode,
  onViewModeChange,
  inspectorActive,
  onToggleInspector,
  inspectorToggleRef,
  inspectorDisabled,
  inspectorTitle,
  transfer,
  onOpenTransfers,
  disabled,
}: TopBarProps) {
  const crumbsRef = useRef<HTMLDivElement>(null)

  // Keep the deepest breadcrumb in view.
  useEffect(() => {
    const element = crumbsRef.current
    if (element) element.scrollLeft = element.scrollWidth
  }, [currentPath, crumbs.length])

  return (
    <header className="topbar">
      <div className="topbar__group topbar__group--nav">
        <IconButton label="Back" title="Back (Alt+←)" onClick={onBack} disabled={!canGoBack}>
          <ArrowLeft size={17} />
        </IconButton>
        <IconButton label="Forward" title="Forward (Alt+→)" onClick={onForward} disabled={!canGoForward}>
          <ArrowRight size={17} />
        </IconButton>
        <IconButton label="Up one level" title="Up one level (Alt+↑)" onClick={onUp} disabled={!canGoUp}>
          <ArrowUp size={17} />
        </IconButton>

        <nav className="crumbs" aria-label="Breadcrumb" title={currentPath || undefined}>
          <div className="crumbs__scroll" ref={crumbsRef}>
            {crumbs.length === 0 ? (
              <span className="crumbs__placeholder">No device selected</span>
            ) : (
              crumbs.map((crumb, index) => {
                const isCurrent = index === crumbs.length - 1
                const isRoot = index === 0
                return (
                  <span className="crumbs__item" key={`${crumb.path}-${index}`}>
                    {index > 0 ? <ChevronRight size={13} className="crumbs__sep" aria-hidden="true" /> : null}
                    <button
                      type="button"
                      className={cx('crumb', isCurrent && 'is-current', isRoot && 'is-root')}
                      aria-current={isCurrent ? 'page' : undefined}
                      onClick={() => onNavigate(crumb.path)}
                      title={crumb.path}
                    >
                      {isRoot && crumb.label === 'Internal storage' ? <HardDrive size={13} aria-hidden="true" /> : null}
                      {isRoot && crumb.label === 'Device' ? <Smartphone size={13} aria-hidden="true" /> : null}
                      {!isRoot ? <span className="crumb__folder-dot" aria-hidden="true" /> : null}
                      <span className="crumb__label">{crumb.label}</span>
                    </button>
                  </span>
                )
              })
            )}
          </div>
          <span className="crumbs__fade" aria-hidden="true" />
        </nav>

        <IconButton
          label="Refresh folder"
          title={refreshing ? 'Refreshing…' : 'Refresh folder'}
          onClick={onRefresh}
          disabled={refreshDisabled}
        >
          <RefreshCw size={15} className={refreshing ? 'spin' : undefined} />
        </IconButton>
      </div>

      <div className="topbar__group topbar__group--tools">
        <div className={cx('search', searchDisabled && 'is-disabled')} role="search">
          <Search size={15} className="search__icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            className="search__input"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchDisabled ? 'Search unavailable' : 'Search this folder'}
            aria-label="Search this folder"
            disabled={searchDisabled}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
          />
          {searchQuery ? (
            <button
              type="button"
              className="search__clear"
              onClick={() => {
                onSearchChange('')
                searchInputRef.current?.focus()
              }}
              aria-label="Clear search"
              title="Clear search (Esc)"
            >
              <X size={13} />
            </button>
          ) : (
            <kbd className="search__kbd" aria-hidden="true">
              /
            </kbd>
          )}
        </div>

        {transfer && transfer.activeCount > 0 ? (
          (() => {
            const count = transfer.activeCount
            const speedText = transfer.speedBps > 0 ? formatSpeed(transfer.speedBps) : null
            const title =
              count > 1
                ? speedText
                  ? `${count} downloads in progress at ${speedText} — open transfers`
                  : `${count} downloads in progress — open transfers`
                : 'Download in progress — open transfers'
            const ariaLabel =
              count > 1
                ? speedText
                  ? `${count} downloads in progress at ${speedText}. Open transfers.`
                  : `${count} downloads in progress. Open transfers.`
                : speedText
                  ? `Downloading at ${speedText}. Open transfers.`
                  : 'Preparing download. Open transfers.'
            return (
              <button
                type="button"
                className="speed-pill"
                onClick={onOpenTransfers}
                title={title}
                aria-label={ariaLabel}
              >
                <span className="speed-pill__dot" aria-hidden="true" />
                <ArrowDown size={13} strokeWidth={2.4} aria-hidden="true" />
                <span className="speed-pill__value mono">{speedText ?? 'Preparing…'}</span>
                {count > 1 ? <span className="speed-pill__count mono">{count}</span> : null}
              </button>
            )
          })()
        ) : null}

        <div className="segmented" role="group" aria-label="View mode">
          <button
            type="button"
            className={cx('segmented__btn', viewMode === 'list' && 'is-active')}
            aria-pressed={viewMode === 'list'}
            aria-label="List view"
            title="List view"
            onClick={() => onViewModeChange('list')}
          >
            <List size={16} />
          </button>
          <button
            type="button"
            className={cx('segmented__btn', viewMode === 'grid' && 'is-active')}
            aria-pressed={viewMode === 'grid'}
            aria-label="Grid view"
            title="Grid view"
            onClick={() => onViewModeChange('grid')}
          >
            <LayoutGrid size={15} />
          </button>
        </div>

        <IconButton
          label={inspectorTitle}
          title={inspectorTitle}
          variant={inspectorActive ? 'soft' : 'ghost'}
          onClick={onToggleInspector}
          buttonRef={inspectorToggleRef}
          disabled={disabled || inspectorDisabled}
          aria-pressed={inspectorActive}
          className={cx('inspector-toggle', inspectorActive && 'is-active')}
        >
          <PanelRight size={17} />
        </IconButton>
      </div>
    </header>
  )
}
