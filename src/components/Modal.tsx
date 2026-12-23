import { X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from './utils'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl'

interface ModalProps {
  title: string
  subtitle?: ReactNode
  /** Leading visual (usually a small gradient icon tile). */
  icon?: ReactNode
  size?: ModalSize
  onClose: () => void
  /** When false, backdrop clicks, Esc and the close button are ignored (e.g. while busy). */
  dismissible?: boolean
  busy?: boolean
  children: ReactNode
  footer?: ReactNode
  className?: string
  bodyClassName?: string
  /** Extra content rendered at the end of the header, before the close button. */
  headerExtra?: ReactNode
  /** Hide the close (X) button in the header. */
  hideCloseButton?: boolean
}

/**
 * Accessible modal dialog: portal rendering, focus trap, initial focus on
 * `[data-autofocus]`, Escape/backdrop dismissal and focus restoration.
 */
export function Modal({
  title,
  subtitle,
  icon,
  size = 'md',
  onClose,
  dismissible = true,
  busy = false,
  children,
  footer,
  className,
  bodyClassName,
  headerExtra,
  hideCloseButton = false,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const subtitleId = useId()
  const busyRef = useRef(busy)
  busyRef.current = busy
  const dismissibleRef = useRef(dismissible)
  dismissibleRef.current = dismissible
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const requestClose = useCallback(() => {
    if (busyRef.current || !dismissibleRef.current) return
    onCloseRef.current()
  }, [])

  // Move focus into the dialog on open and restore it afterwards.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current
    if (dialog) {
      const preferred = dialog.querySelector<HTMLElement>('[data-autofocus]')
      const firstFocusable = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
      const target = preferred ?? firstFocusable ?? dialog
      target.focus({ preventScroll: true })
      if (target instanceof HTMLInputElement && target.dataset.selectOnFocus === 'true') {
        target.select()
      }
    }
    return () => {
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true })
    }
  }, [])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (!dialog) return
    const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => node.tabIndex !== -1 && !node.hasAttribute('hidden') && node.getAttribute('aria-hidden') !== 'true',
    )
    if (nodes.length === 0) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === dialog || !(active instanceof HTMLElement) || !dialog.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !(active instanceof HTMLElement) || !dialog.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    // Keep focus inside the dialog when the backdrop is pressed.
    if (event.target === event.currentTarget) event.preventDefault()
  }

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) requestClose()
  }

  return createPortal(
    <div
      className={cx('modal-layer', `modal-layer--${size}`)}
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={dialogRef}
        className={cx('modal', className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <header className="modal__head">
          {icon}
          <div className="modal__titles">
            <h2 id={titleId} className="modal__title">
              {title}
            </h2>
            {subtitle ? (
              <p id={subtitleId} className="modal__subtitle">
                {subtitle}
              </p>
            ) : null}
          </div>
          {headerExtra}
          {hideCloseButton ? null : (
            <button
              type="button"
              className="icon-btn icon-btn--ghost icon-btn--md modal__close"
              onClick={requestClose}
              disabled={busy || !dismissible}
              aria-label="Close dialog"
              title="Close (Esc)"
            >
              <X size={17} />
            </button>
          )}
        </header>
        <div className={cx('modal__body', bodyClassName)}>{children}</div>
        {footer ? <footer className="modal__foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  )
}
