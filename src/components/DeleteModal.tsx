import { useRef, useState } from 'react'
import { CircleAlert, Trash2, TriangleAlert } from 'lucide-react'
import type { FileEntry } from '../types'
import { errorMessage } from '../lib/backend'
import { countLabel } from './utils'
import { FileIcon } from './FileIcon'
import { Modal } from './Modal'
import { Spinner } from './Controls'

interface DeleteModalProps {
  targets: FileEntry[]
  parentLabel: string
  onConfirm: () => Promise<void>
  onClose: () => void
}

const PREVIEW_LIMIT = 6

/** Destructive confirmation dialog listing exactly what will be removed. */
export function DeleteModal({ targets, parentLabel, onConfirm, onClose }: DeleteModalProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)

  const count = targets.length
  const hasFolders = targets.some((target) => target.kind === 'folder')
  const title = count === 1 ? `Delete “${targets[0].name}”?` : `Delete ${count} items?`
  const preview = targets.slice(0, PREVIEW_LIMIT)
  const extra = count - preview.length

  const handleDelete = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (err) {
      busyRef.current = false
      setBusy(false)
      setError(errorMessage(err))
    }
  }

  return (
    <Modal
      title={title}
      subtitle={
        <>
          From <span className="mono modal__path">{parentLabel}</span>
        </>
      }
      icon={
        <span className="modal-icon modal-icon--rose" aria-hidden="true">
          <Trash2 size={18} />
        </span>
      }
      size="md"
      onClose={onClose}
      dismissible={!busy}
      busy={busy}
      footer={
        <>
          <span className="modal__foot-note">This action can’t be undone</span>
          <div className="modal__foot-actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy} data-autofocus>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => void handleDelete()}
              disabled={busy}
            >
              {busy ? <Spinner size={14} /> : <Trash2 size={15} />}
              {busy ? 'Deleting…' : count === 1 ? 'Delete item' : `Delete ${count} items`}
            </button>
          </div>
        </>
      }
    >
      <div className="danger-callout" role="note">
        <TriangleAlert size={17} aria-hidden="true" />
        <p>
          {hasFolders
            ? 'Folders and everything inside them will be permanently deleted from this device. This can’t be undone.'
            : 'The selected files will be permanently deleted from this device. This can’t be undone.'}
        </p>
      </div>

      <ul className="delete-list" aria-label="Items to delete">
        {preview.map((entry) => (
          <li key={entry.path}>
            <FileIcon entry={entry} size="xs" />
            <span className="delete-list__name" title={entry.path}>
              {entry.name}
            </span>
            <span className="delete-list__kind">{entry.kind === 'folder' ? 'Folder' : 'File'}</span>
          </li>
        ))}
        {extra > 0 ? <li className="delete-list__more">and {countLabel(extra, 'more item')}</li> : null}
      </ul>

      {error ? (
        <p className="field__error" role="alert">
          <CircleAlert size={13} aria-hidden="true" /> {error}
        </p>
      ) : null}
    </Modal>
  )
}
