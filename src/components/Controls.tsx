import { LoaderCircle } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from './utils'

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'> {
  /** Accessible name; also used as the hover tooltip unless `title` is given. */
  label: string
  title?: string
  children: ReactNode
  variant?: 'ghost' | 'soft' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  /** Optional ref to the underlying button (e.g. to restore focus to a toolbar toggle). */
  buttonRef?: Ref<HTMLButtonElement>
}

/** Square icon-only button with a tooltip and consistent focus/hover states. */
export function IconButton({
  label,
  title,
  children,
  className,
  variant = 'ghost',
  size = 'md',
  type = 'button',
  buttonRef,
  ...rest
}: IconButtonProps) {
  return (
    <button
      ref={buttonRef}
      type={type}
      className={cx('icon-btn', `icon-btn--${variant}`, `icon-btn--${size}`, className)}
      aria-label={label}
      title={title ?? label}
      {...rest}
    >
      {children}
    </button>
  )
}

/** Small rotating loader used inside busy buttons and inline status text. */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} className={cx('spinner', className)} aria-hidden="true" />
}
