import {
  CheckCheck,
  ClipboardPaste,
  Copy,
  Download,
  FolderPlus,
  Info,
  Pencil,
  Scissors,
  Trash2,
  X,
} from 'lucide-react'
import { Spinner } from './Controls'
import { shortcut } from './utils'

interface FolderHeaderProps {
  title: string
  pathTitle: string
  subtitle: string
  selectionCount: number
  selectionSize: string
  cutPending: boolean
  canCopy: boolean
  canRename: boolean
  canDelete: boolean
  canPaste: boolean
  pasteReason: string | null
  pasteBusy: boolean
  cutCount: number
  canDownload: boolean
  downloadReason: string | null
  downloadHint: string
  newFolderDisabled: boolean
  newFolderReason: string | null
  onCopy: () => void
  onCut: () => void
  onRename: () => void
  onDelete: () => void
  onNewFolder: () => void
  onPaste: () => void
  onDownload: () => void
  onClearSelection: () => void
}

export function FolderHeader({
  title,
  pathTitle,
  subtitle,
  selectionCount,
  selectionSize,
  cutPending,
  canCopy,
  canRename,
  canDelete,
  canPaste,
  pasteReason,
  pasteBusy,
  cutCount,
  canDownload,
  downloadReason,
  downloadHint,
  newFolderDisabled,
  newFolderReason,
  onCopy,
  onCut,
  onRename,
  onDelete,
  onNewFolder,
  onPaste,
  onDownload,
  onClearSelection,
}: FolderHeaderProps) {
  const pasteTitle = pasteBusy
    ? 'Pasting items…'
    : canPaste
      ? `Paste ${cutCount} item${cutCount === 1 ? '' : 's'} here (${shortcut('V')})`
      : `${pasteReason ?? 'Nothing to paste'} (${shortcut('V')})`
  const downloadDescription = canDownload ? downloadHint : (downloadReason ?? 'Open a folder to download')
  const mod = shortcut('')

  return (
    <div className="folder-head">
      <div className="folder-head__row">
        <div className="folder-head__titles">
          <h1 className="folder-head__title" title={pathTitle}>
            {title}
          </h1>
          <p className="folder-head__subtitle">{subtitle}</p>
        </div>

        <div className="folder-head__actions">
          <div className="action-group" role="group" aria-label="Selection actions">
            <button
              type="button"
              className="tool-btn"
              onClick={onCopy}
              disabled={!canCopy}
              aria-label="Copy selection"
              title={canCopy ? `Copy (${shortcut('C')})` : `Copy (${shortcut('C')}) — select items first`}
            >
              <Copy size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={onCut}
              disabled={!canCopy}
              aria-label="Cut selection"
              title={canCopy ? `Cut (${shortcut('X')})` : `Cut (${shortcut('X')}) — select items first`}
            >
              <Scissors size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={onRename}
              disabled={!canRename}
              aria-label="Rename selection"
              title={canRename ? 'Rename (F2)' : 'Rename (F2) — select a single item'}
            >
              <Pencil size={15} />
            </button>
            <button
              type="button"
              className="tool-btn tool-btn--danger"
              onClick={onDelete}
              disabled={!canDelete}
              aria-label="Delete selection"
              title={canDelete ? 'Delete (Del)' : 'Delete (Del) — select items first'}
            >
              <Trash2 size={16} />
            </button>
          </div>

          <span className="folder-head__divider" aria-hidden="true" />

          <button
            type="button"
            className="btn btn--subtle"
            onClick={onNewFolder}
            disabled={newFolderDisabled}
            title={newFolderDisabled ? (newFolderReason ?? 'New folder unavailable') : 'Create a new folder here'}
          >
            <FolderPlus size={15} />
            <span>New folder</span>
          </button>

          <button
            type="button"
            className="btn btn--subtle btn--paste"
            onClick={onPaste}
            disabled={!canPaste || pasteBusy}
            title={pasteTitle}
            aria-busy={pasteBusy || undefined}
          >
            {pasteBusy ? <Spinner size={14} /> : <ClipboardPaste size={15} />}
            <span>{pasteBusy ? 'Pasting…' : 'Paste'}</span>
          </button>

          <button
            type="button"
            className="btn btn--primary"
            onClick={onDownload}
            disabled={!canDownload}
            title={downloadDescription}
          >
            <Download size={15} />
            <span>Download</span>
          </button>
        </div>
      </div>

      {/* The bar keeps a constant height so selecting never shifts the list under the pointer. */}
      {selectionCount > 0 ? (
        <div className="selection-strip" role="status">
          <span className="selection-strip__icon" aria-hidden="true">
            <CheckCheck size={14} />
          </span>
          <span className="selection-strip__text">
            <strong>{selectionCount} selected</strong>
            <span className="selection-strip__sep" aria-hidden="true">
              ·
            </span>
            <span className="selection-strip__size mono">{selectionSize}</span>
            {cutPending ? (
              <>
                <span className="selection-strip__sep" aria-hidden="true">
                  ·
                </span>
                <span className="selection-strip__cut">
                  <Scissors size={12} aria-hidden="true" /> Cut pending — paste to move {selectionCount === 1 ? 'it' : 'them'}
                </span>
              </>
            ) : null}
          </span>
          <button
            type="button"
            className="selection-strip__clear"
            onClick={onClearSelection}
            title="Clear selection"
          >
            <X size={13} aria-hidden="true" /> Clear selection
          </button>
          <span className="sr-only">
            {`${selectionCount} selected, ${selectionSize}. Shortcuts: copy ${mod}C, cut ${mod}X, rename F2, delete Delete.`}
          </span>
        </div>
      ) : (
        <div className="hint-strip">
          <span className="hint-strip__icon" aria-hidden="true">
            <Info size={13} />
          </span>
          <span className="hint-strip__text">
            Select items to copy, move, download or delete. Double-click to open, right-click for more actions.
          </span>
          <span className="hint-strip__keys" aria-hidden="true">
            <kbd>Shift</kbd> click for a range
          </span>
        </div>
      )}
    </div>
  )
}
