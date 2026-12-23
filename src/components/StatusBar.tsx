import { formatSpeed } from '../lib/format'
import type { TransferSummary } from './types'
import { cx } from './utils'

interface StatusBarProps {
  itemCount: number | null
  visibleCount: number | null
  searchActive: boolean
  selectionCount: number
  selectionSize: string | null
  serial: string | null
  deviceOnline: boolean
  transfer: TransferSummary
}

/** Slim footer with item/selection totals, transfer activity and the ADB connection. */
export function StatusBar({
  itemCount,
  visibleCount,
  searchActive,
  selectionCount,
  selectionSize,
  serial,
  deviceOnline,
  transfer,
}: StatusBarProps) {
  const showSelection = selectionCount > 0 && selectionSize !== null

  const itemsText = (() => {
    if (itemCount === null) return serial ? 'Loading items…' : 'No folder open'
    if (searchActive && visibleCount !== null) {
      return `${visibleCount} of ${itemCount} item${itemCount === 1 ? '' : 's'} shown`
    }
    return `${itemCount} item${itemCount === 1 ? '' : 's'}`
  })()

  return (
    <footer className="statusbar" aria-label="Status bar">
      <div className="statusbar__left">
        <span className="statusbar__items">{itemsText}</span>
        <span className="statusbar__sep" aria-hidden="true" />
        <span className={cx('statusbar__selection', showSelection && 'has-selection')}>
          {showSelection ? (
            <>
              <span className="statusbar__accent-dot" aria-hidden="true" />
              <span>
                {selectionCount} selected · <span className="mono">{selectionSize}</span>
              </span>
            </>
          ) : (
            'No selection'
          )}
        </span>
      </div>

      <div className="statusbar__right">
        {transfer.hasActive ? (
          <>
            <span className="statusbar__transfer">
              <span className="pulse-dot" aria-hidden="true" />
              <span>
                {transfer.activeCount} transfer{transfer.activeCount === 1 ? '' : 's'}
                {transfer.speedBps > 0 ? <span className="mono"> · {formatSpeed(transfer.speedBps)}</span> : null}
              </span>
            </span>
            <span className="statusbar__sep" aria-hidden="true" />
          </>
        ) : null}
        <span className="statusbar__conn" title={serial ? `Connected device: ${serial}` : 'No device connected'}>
          <span className={cx('status-dot', deviceOnline ? 'status-dot--ok' : 'status-dot--idle')} aria-hidden="true" />
          <span className="mono">{serial ? `ADB · ${serial}` : 'ADB · no device'}</span>
        </span>
      </div>
    </footer>
  )
}
