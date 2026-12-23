import { useEffect, useRef, useState } from 'react'
import { CircleAlert, Download, FolderOpen } from 'lucide-react'
import type { DeviceInfo } from '../types'
import { errorMessage } from '../lib/backend'
import { deviceDisplayName, formatBytes } from '../lib/format'
import { FileIcon } from './FileIcon'
import { Modal } from './Modal'
import { Spinner } from './Controls'
import type { DownloadItem } from './types'
import { cx } from './utils'

interface DownloadModalProps {
  items: DownloadItem[]
  device: DeviceInfo | null
  defaultDir: string | null
  defaultDirLoading: boolean
  onRequestDefaultDir: () => void
  onPickFolder: (current?: string) => Promise<string | null>
  onSubmit: (destination: string) => Promise<void>
  onClose: () => void
}

/** "Download to this PC" dialog: item summary, destination picker and start action. */
export function DownloadModal({
  items,
  device,
  defaultDir,
  defaultDirLoading,
  onRequestDefaultDir,
  onPickFolder,
  onSubmit,
  onClose,
}: DownloadModalProps) {
  const [destination, setDestination] = useState(defaultDir ?? '')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState<'start' | 'browse' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const browseRef = useRef(false)

  // Fill in the default destination when it finishes loading, unless the user already typed one.
  useEffect(() => {
    if (defaultDir && !touched) setDestination(defaultDir)
  }, [defaultDir, touched])

  // Ask the parent for the default folder if it hasn't been loaded yet.
  useEffect(() => {
    if (!defaultDir && !defaultDirLoading) onRequestDefaultDir()
    // Only on mount; the parent caches the value for later dialogs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const trimmed = destination.trim()
  const knownBytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0)
  const unknownCount = items.filter((item) => item.size === null).length
  const totalLabel =
    unknownCount === 0
      ? `${items.length} item${items.length === 1 ? '' : 's'} · ${formatBytes(knownBytes)}`
      : `${items.length} item${items.length === 1 ? '' : 's'} · ${knownBytes > 0 ? `${formatBytes(knownBytes)} + ` : ''}${unknownCount} folder${unknownCount === 1 ? '' : 's'} sized while downloading`

  const handleSubmit = async () => {
    if (submittingRef.current || busy === 'browse') return
    if (!trimmed) {
      setError('Choose a folder on this computer to save the download.')
      return
    }
    submittingRef.current = true
    setBusy('start')
    setError(null)
    try {
      await onSubmit(trimmed)
    } catch (err) {
      submittingRef.current = false
      setBusy(null)
      setError(errorMessage(err))
    }
  }

  const handleBrowse = async () => {
    if (browseRef.current || submittingRef.current) return
    browseRef.current = true
    setBusy('browse')
    setError(null)
    try {
      const picked = await onPickFolder(trimmed || defaultDir || undefined)
      if (picked) {
        setDestination(picked)
        setTouched(true)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      browseRef.current = false
      setBusy((current) => (current === 'browse' ? null : current))
    }
  }

  const handleUseDefault = () => {
    setError(null)
    if (defaultDir) {
      setDestination(defaultDir)
      setTouched(false)
    } else {
      setTouched(false)
      onRequestDefaultDir()
    }
  }

  const starting = busy === 'start'
  const browsing = busy === 'browse'

  return (
    <Modal
      title="Download to this PC"
      subtitle={device ? `From ${deviceDisplayName(device)}` : 'Choose where to save your files'}
      icon={
        <span className="modal-icon modal-icon--iris" aria-hidden="true">
          <Download size={18} />
        </span>
      }
      size="lg"
      onClose={onClose}
      dismissible={!starting}
      busy={starting}
      footer={
        <>
          <span className="modal__foot-note">
            <kbd>Enter</kbd> to start
          </span>
          <div className="modal__foot-actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={starting}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleSubmit()}
              disabled={starting || browsing || !trimmed}
              title={!trimmed ? 'Enter a destination folder first' : 'Start downloading'}
            >
              {starting ? <Spinner size={14} /> : <Download size={15} />}
              {starting ? 'Starting…' : `Download ${items.length} item${items.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      }
    >
      <div className="dl-summary">
        <span className="section-label">Items to download</span>
        <span className="dl-summary__total mono">{totalLabel}</span>
      </div>
      <ul className="dl-items" aria-label="Items to download">
        {items.map((item) => (
          <li key={item.path} className="dl-item">
            <FileIcon entry={item} size="sm" />
            <span className="dl-item__name" title={item.path}>
              {item.name}
            </span>
            <span className={cx('dl-item__size mono', item.size === null && 'is-folder')}>
              {item.size !== null ? formatBytes(item.size) : item.kind === 'folder' ? 'Folder' : '—'}
            </span>
          </li>
        ))}
      </ul>

      <div className="field">
        <div className="field__top">
          <label className="field__label" htmlFor="download-destination">
            Save to
          </label>
          <button
            type="button"
            className="link-btn"
            onClick={handleUseDefault}
            disabled={defaultDirLoading || starting || browsing}
            title={defaultDir ? `Use ${defaultDir}` : 'Use your Downloads folder'}
          >
            Use Downloads folder
          </button>
        </div>
        <div className={cx('dest-field', error && 'has-error')}>
          <FolderOpen size={15} className="dest-field__icon" aria-hidden="true" />
          <input
            id="download-destination"
            type="text"
            className="dest-field__input mono"
            value={destination}
            onChange={(event) => {
              setTouched(true)
              setDestination(event.target.value)
              if (error) setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void handleSubmit()
              }
            }}
            placeholder={defaultDirLoading ? 'Loading default folder…' : 'e.g. /home/you/Downloads'}
            data-autofocus
            data-select-on-focus="true"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            disabled={starting}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'download-error' : 'download-hint'}
          />
          <button
            type="button"
            className="btn btn--subtle btn--sm dest-field__browse"
            onClick={() => void handleBrowse()}
            disabled={starting || browsing}
            title="Choose a folder on this computer"
          >
            {browsing ? <Spinner size={13} /> : <FolderOpen size={14} />}
            Browse…
          </button>
        </div>
        {error ? (
          <p className="field__error" id="download-error" role="alert">
            <CircleAlert size={13} aria-hidden="true" /> {error}
          </p>
        ) : defaultDirLoading && !defaultDir ? (
          <p className="field__hint">
            <Spinner size={11} /> Looking up your default Downloads folder…
          </p>
        ) : (
          <p className="field__hint" id="download-hint">
            Files and folders are copied into this folder on your computer. Missing folders are created automatically.
          </p>
        )}
      </div>
    </Modal>
  )
}
