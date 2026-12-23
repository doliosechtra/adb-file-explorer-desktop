import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { ToastItem } from './types'
import { cx } from './utils'

interface ToastsProps {
  toasts: ToastItem[]
  onDismiss: (id: number) => void
}

/** Bottom-left toast stack. Errors are assertive, other variants polite. */
export function Toasts({ toasts, onDismiss }: ToastsProps) {
  if (toasts.length === 0) return null
  return createPortal(
    <div className="toasts" aria-label="Notifications">
      {toasts.map((toast) => {
        const Icon = toast.variant === 'success' ? CircleCheck : toast.variant === 'error' ? CircleAlert : Info
        return (
          <div
            key={toast.id}
            className={cx('toast', `toast--${toast.variant}`)}
            role={toast.variant === 'error' ? 'alert' : 'status'}
          >
            <span className="toast__icon">
              <Icon size={17} />
            </span>
            <div className="toast__body">
              <div className="toast__message">{toast.message}</div>
              {toast.detail ? <div className="toast__detail">{toast.detail}</div> : null}
            </div>
            <button
              type="button"
              className="toast__close"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              title="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        )
      })}
    </div>,
    document.body,
  )
}
