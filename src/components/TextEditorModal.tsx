import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import {
  Check,
  CircleAlert,
  Download,
  FileWarning,
  RotateCcw,
  Save,
  TriangleAlert,
} from 'lucide-react'
import type { DeviceInfo, FileEntry } from '../types'
import { errorMessage } from '../lib/backend'
import { api } from '../lib/bridge'
import {
  describeFileType,
  formatBytes,
  formatModified,
  formatNumber,
} from '../lib/format'
import { compactPath } from '../lib/path'
import { FileIcon } from './FileIcon'
import { Modal } from './Modal'
import { Spinner } from './Controls'
import { cx, shortcut } from './utils'

interface TextEditorModalProps {
  entry: FileEntry
  device: DeviceInfo | null
  onClose: () => void
  onSaved: (entry: FileEntry) => void
  onSaveError: (message: string) => void
  onDownloadFallback: (entry: FileEntry) => void
}

type Phase = 'loading' | 'ready' | 'error'

const LOAD_SKELETON_WIDTHS = ['62%', '38%', '74%', '51%', '28%', '66%', '44%', '57%', '33%', '49%']

/** Built-in text editor: load, edit, save (Ctrl/Cmd+S), unsaved-change guard and error states. */
export function TextEditorModal({
  entry,
  device,
  onClose,
  onSaved,
  onSaveError,
  onDownloadFallback,
}: TextEditorModalProps) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadNonce, setLoadNonce] = useState(0)
  const [content, setContent] = useState('')
  const [baseContent, setBaseContent] = useState('')
  const [size, setSize] = useState(entry.size)
  const [modified, setModified] = useState<number | null>(entry.modified)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedOnce, setSavedOnce] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLPreElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const discardRef = useRef<HTMLButtonElement>(null)

  const savingRef = useRef(false)
  const contentRef = useRef(content)
  contentRef.current = content
  const baseRef = useRef(baseContent)
  baseRef.current = baseContent
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const dirty = phase === 'ready' && content !== baseContent
  const clean = phase === 'ready' && content === baseContent

  // Load the file when the editor opens (or when Retry is pressed).
  useEffect(() => {
    const serial = device?.serial
    if (!serial) {
      setPhase('error')
      setLoadError('No device is connected.')
      return
    }
    let cancelled = false
    setPhase('loading')
    setLoadError(null)
    setSaveError(null)
    api
      .readTextFile(serial, entry.path)
      .then((file) => {
        if (cancelled) return
        setContent(file.content)
        setBaseContent(file.content)
        setSize(file.size)
        setModified(file.modified)
        setSavedOnce(false)
        setPhase('ready')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadError(errorMessage(err))
        setPhase('error')
      })
    return () => {
      cancelled = true
    }
  }, [device?.serial, entry.path, loadNonce])

  // Put the caret in the editor once the file is ready.
  useEffect(() => {
    if (phase === 'ready') textareaRef.current?.focus({ preventScroll: true })
  }, [phase])

  // Focus the safe choice when the discard confirmation appears; hand focus back to the editor if dismissed.
  const discardWasOpenRef = useRef(false)
  useEffect(() => {
    if (confirmDiscard) {
      discardWasOpenRef.current = true
      keepEditingRef.current?.focus({ preventScroll: true })
    } else if (discardWasOpenRef.current) {
      discardWasOpenRef.current = false
      textareaRef.current?.focus({ preventScroll: true })
    }
  }, [confirmDiscard])

  const requestClose = useCallback(() => {
    if (savingRef.current) return
    if (contentRef.current !== baseRef.current) {
      setConfirmDiscard(true)
      return
    }
    onCloseRef.current()
  }, [])

  const save = useCallback(async () => {
    const serial = device?.serial
    if (!serial || savingRef.current) return
    const nextContent = contentRef.current
    if (nextContent === baseRef.current) return
    savingRef.current = true
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await api.writeTextFile(serial, entry.path, nextContent)
      baseRef.current = nextContent
      setBaseContent(nextContent)
      setSize(updated.size)
      setModified(updated.modified)
      setSavedOnce(true)
      onSaved(updated)
    } catch (err) {
      const message = errorMessage(err)
      setSaveError(message)
      onSaveError(message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [device?.serial, entry.path, onSaved, onSaveError])

  const saveRef = useRef(save)
  saveRef.current = save

  // Ctrl/Cmd+S saves from anywhere inside the editor; capture phase beats the browser.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 's') return
      event.preventDefault()
      event.stopPropagation()
      void saveRef.current()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  const lineCount = useMemo(() => {
    if (phase !== 'ready') return 0
    let count = 1
    for (let index = 0; index < content.length; index += 1) {
      if (content.charCodeAt(index) === 10) count += 1
    }
    return count
  }, [content, phase])

  const gutterText = useMemo(() => {
    if (lineCount <= 0) return ''
    const numbers: string[] = []
    for (let line = 1; line <= lineCount; line += 1) numbers.push(String(line))
    return numbers.join('\n')
  }, [lineCount])

  const byteCount = useMemo(() => {
    if (phase !== 'ready') return 0
    try {
      return new TextEncoder().encode(content).length
    } catch {
      return content.length
    }
  }, [content, phase])

  const gutterDigits = Math.max(2, String(Math.max(lineCount, 1)).length)

  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    const element = event.currentTarget
    const start = element.selectionStart
    const end = element.selectionEnd
    const value = element.value
    const next = value.slice(0, start) + '  ' + value.slice(end)
    setContent(next)
    window.requestAnimationFrame(() => {
      const area = textareaRef.current
      if (!area) return
      area.selectionStart = start + 2
      area.selectionEnd = end + 2
      if (gutterRef.current) gutterRef.current.scrollTop = area.scrollTop
    })
  }

  const handleDiscardOverlayKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setConfirmDiscard(false)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      if (document.activeElement === keepEditingRef.current) discardRef.current?.focus()
      else keepEditingRef.current?.focus()
    }
  }

  const stateChip = (() => {
    if (phase === 'loading') return <span className="chip chip--ghost">Loading…</span>
    if (phase === 'error') return <span className="chip chip--bad">Unavailable</span>
    if (saving) {
      return (
        <span className="chip chip--accent">
          <Spinner size={11} /> Saving…
        </span>
      )
    }
    if (dirty) {
      return (
        <span className="chip chip--warn">
          <span className="dirty-dot" aria-hidden="true" /> Unsaved changes
        </span>
      )
    }
    if (savedOnce) {
      return (
        <span className="chip chip--ok">
          <Check size={12} aria-hidden="true" /> Saved
        </span>
      )
    }
    return <span className="chip chip--ghost">No changes</span>
  })()

  const fileNameIsLong = entry.name.length > 28

  return (
    <Modal
      title={entry.name}
      subtitle={
        <>
          <span className="mono editor-sub__path" title={entry.path}>
            {compactPath(entry.path, 58)}
          </span>
          <span className="editor-sub__dot" aria-hidden="true">
            ·
          </span>
          <span>{describeFileType(entry)}</span>
          <span className="editor-sub__dot" aria-hidden="true">
            ·
          </span>
          <span>{formatModified(modified)}</span>
          <span className="editor-sub__dot" aria-hidden="true">
            ·
          </span>
          <span className="mono">{formatBytes(size)}</span>
        </>
      }
      icon={<FileIcon entry={entry} size="sm" />}
      size="xl"
      onClose={requestClose}
      dismissible={!saving}
      busy={false}
      className={cx('modal--editor', fileNameIsLong && 'modal--editor-long')}
      bodyClassName={cx('editor-body', phase !== 'ready' && 'editor-body--padded')}
      headerExtra={<div className="editor-state">{stateChip}</div>}
      footer={
        <>
          <div className="editor-foot__info">
            {phase === 'ready' ? (
              <>
                <span className="mono">{formatNumber(content.length)} chars</span>
                <span aria-hidden="true">·</span>
                <span className="mono">{formatNumber(lineCount)} lines</span>
                <span aria-hidden="true">·</span>
                <span className="mono">{formatBytes(byteCount)}</span>
              </>
            ) : phase === 'error' ? (
              <span>File not loaded</span>
            ) : (
              <span>Loading file…</span>
            )}
          </div>
          <div className="modal__foot-actions">
            <button type="button" className="btn btn--ghost" onClick={requestClose} disabled={saving}>
              Close
            </button>
            {phase === 'ready' ? (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void save()}
                disabled={!dirty || saving}
                title={dirty ? `Save changes (${shortcut('S')})` : 'No unsaved changes'}
              >
                {saving ? <Spinner size={14} /> : <Save size={15} />}
                {saving ? 'Saving…' : 'Save'}
                <kbd className="btn__kbd">{shortcut('S')}</kbd>
              </button>
            ) : null}
          </div>
        </>
      }
    >
      {phase === 'loading' ? (
        <div className="editor-loading" role="status" aria-live="polite">
          <span className="sr-only">Loading file contents…</span>
          <div className="editor-loading__gutter" aria-hidden="true">
            {LOAD_SKELETON_WIDTHS.map((_, index) => (
              <span className="sk sk--line sk--line-sm" key={index} style={{ width: 16 }} />
            ))}
          </div>
          <div className="editor-loading__lines" aria-hidden="true">
            {LOAD_SKELETON_WIDTHS.map((width, index) => (
              <span className="sk sk--line" key={index} style={{ width }} />
            ))}
          </div>
        </div>
      ) : phase === 'error' ? (
        <div className="state-view state-view--compact" role="alert">
          <div className="state-view__art state-view__art--error" aria-hidden="true">
            <FileWarning size={28} strokeWidth={1.8} />
          </div>
          <h2 className="state-view__title">Couldn’t open this file</h2>
          <p className="state-view__text state-view__text--mono">{loadError}</p>
          <div className="state-view__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => setLoadNonce((value) => value + 1)}
              data-autofocus
            >
              <RotateCcw size={14} /> Try again
            </button>
            <button
              type="button"
              className="btn btn--subtle"
              onClick={() => {
                onDownloadFallback(entry)
                onClose()
              }}
            >
              <Download size={14} /> Download instead
            </button>
          </div>
          <p className="state-view__hint">
            The built-in editor opens UTF-8 text files up to 2 MB. Binary files, protected files and files that are too
            large can still be downloaded to your computer.
          </p>
        </div>
      ) : (
        <>
          {saveError ? (
            <div className="editor-banner" role="alert">
              <CircleAlert size={15} aria-hidden="true" />
              <span>
                <strong>Couldn’t save changes.</strong> {saveError}
              </span>
            </div>
          ) : null}
          <div className="editor">
            <pre
              ref={gutterRef}
              className="editor__gutter mono"
              aria-hidden="true"
              style={{ width: `calc(${gutterDigits}ch + 34px)` }}
            >
              {gutterText}
            </pre>
            <textarea
              ref={textareaRef}
              className="editor__area mono"
              value={content}
              onChange={(event) => {
                setContent(event.target.value)
                if (saveError) setSaveError(null)
              }}
              onKeyDown={handleEditorKeyDown}
              onScroll={(event) => {
                if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop
              }}
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              aria-label={`Contents of ${entry.name}`}
              aria-describedby={saveError ? 'editor-save-error' : undefined}
            />
          </div>
          <span className="sr-only" aria-live="polite">
            {dirty ? 'Unsaved changes' : savedOnce ? 'Changes saved' : clean ? 'No unsaved changes' : ''}
          </span>
        </>
      )}

      {confirmDiscard ? (
        <div
          className="discard-overlay"
          onKeyDown={handleDiscardOverlayKeyDown}
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmDiscard(false)
          }}
        >
          <div
            className="discard-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="discard-title"
            aria-describedby="discard-desc"
          >
            <span className="discard-card__icon" aria-hidden="true">
              <TriangleAlert size={19} />
            </span>
            <h3 id="discard-title" className="discard-card__title">
              Discard unsaved changes?
            </h3>
            <p id="discard-desc" className="discard-card__text">
              Your edits to “{entry.name}” haven’t been saved. If you close the editor now, they’ll be lost.
            </p>
            <div className="discard-card__actions">
              <button
                ref={keepEditingRef}
                type="button"
                className="btn btn--subtle"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep editing
              </button>
              <button
                ref={discardRef}
                type="button"
                className="btn btn--danger"
                onClick={() => {
                  setConfirmDiscard(false)
                  onClose()
                }}
              >
                Discard &amp; close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {saveError ? <span id="editor-save-error" className="sr-only">{saveError}</span> : null}
      <span className="sr-only" aria-live="polite">
        {phase === 'error' ? `Couldn’t load ${entry.name}` : ''}
      </span>
    </Modal>
  )
}
