import { useRef, useState } from 'react'
import { CircleAlert, FolderOpen, FolderPlus } from 'lucide-react'
import { errorMessage } from '../lib/backend'
import { pathDisplayName } from '../lib/path'
import { Modal } from './Modal'
import { Spinner } from './Controls'
import { cx, validateItemName } from './utils'

interface NewFolderModalProps {
  parentPath: string
  existingNames: string[]
  onCreate: (name: string) => Promise<void>
  onClose: () => void
}

/** Create-folder dialog with inline validation before the backend is called. */
export function NewFolderModal({ parentPath, existingNames, onCreate, onClose }: NewFolderModalProps) {
  const [name, setName] = useState('New folder')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const parentLabel = pathDisplayName(parentPath)

  const handleSubmit = async () => {
    if (busyRef.current) return
    const validation = validateItemName(name, existingNames)
    if (validation) {
      setError(validation)
      inputRef.current?.focus()
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await onCreate(name.trim())
    } catch (err) {
      busyRef.current = false
      setBusy(false)
      setError(errorMessage(err))
      inputRef.current?.focus()
    }
  }

  return (
    <Modal
      title="New folder"
      subtitle={
        <>
          Inside <span className="mono modal__path">{parentLabel}</span>
        </>
      }
      icon={
        <span className="modal-icon modal-icon--amber" aria-hidden="true">
          <FolderPlus size={18} />
        </span>
      }
      size="sm"
      onClose={onClose}
      dismissible={!busy}
      busy={busy}
      footer={
        <>
          <span className="modal__foot-note">
            <kbd>Enter</kbd> to create
          </span>
          <div className="modal__foot-actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleSubmit()}
              disabled={busy}
            >
              {busy ? <Spinner size={14} /> : <FolderPlus size={15} />}
              {busy ? 'Creating…' : 'Create folder'}
            </button>
          </div>
        </>
      }
    >
      <div className="field">
        <label className="field__label" htmlFor="new-folder-name">
          Folder name
        </label>
        <div className={cx('input-wrap', error && 'has-error')}>
          <FolderOpen size={15} className="input-wrap__icon" aria-hidden="true" />
          <input
            ref={inputRef}
            id="new-folder-name"
            type="text"
            className="input input--with-icon"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void handleSubmit()
              }
            }}
            data-autofocus
            data-select-on-focus="true"
            placeholder="Folder name"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            disabled={busy}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'new-folder-error' : 'new-folder-hint'}
          />
        </div>
        {error ? (
          <p className="field__error" id="new-folder-error" role="alert">
            <CircleAlert size={13} aria-hidden="true" /> {error}
          </p>
        ) : (
          <p className="field__hint" id="new-folder-hint">
            The folder will be created in “{parentLabel}”. You can rename it right after.
          </p>
        )}
      </div>
    </Modal>
  )
}
