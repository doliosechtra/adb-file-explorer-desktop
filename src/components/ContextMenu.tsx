import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import { cx } from './utils'

export type MenuEntry =
  | { type: 'separator'; id: string }
  | {
      type: 'item'
      id: string
      label: string
      icon?: LucideIcon
      shortcut?: string
      danger?: boolean
      disabled?: boolean
      /** Optional tooltip explaining a disabled action. */
      hint?: string
      onSelect: () => void
    }

interface ContextMenuProps {
  x: number
  y: number
  items: MenuEntry[]
  label: string
  onClose: () => void
}

/** Cursor-positioned context menu, clamped to the viewport, with full keyboard support. */
export function ContextMenu({ x, y, items, label, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    // Remember what had focus before the menu took it (only on first open).
    if (
      previousFocusRef.current === null &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !menu.contains(document.activeElement)
    ) {
      previousFocusRef.current = document.activeElement
    }
    menu.style.left = '0px'
    menu.style.top = '0px'
    // Use layout size (offsetWidth/offsetHeight), not getBoundingClientRect, because the
    // popIn entrance transform (scale(0.97)) would otherwise shrink the measured box.
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    const padding = 8
    const left = Math.min(Math.max(padding, x), Math.max(padding, window.innerWidth - width - padding))
    const top = Math.min(Math.max(padding, y), Math.max(padding, window.innerHeight - height - padding))
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
    menu.style.visibility = 'visible'
    const firstItem = menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')
    ;(firstItem ?? menu).focus({ preventScroll: true })
  }, [x, y])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      onCloseRef.current()
    }
    const handleScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      onCloseRef.current()
    }
    const handleResize = () => onCloseRef.current()
    const handleContextMenu = (event: MouseEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      onCloseRef.current()
    }
    const handleWindowBlur = () => onCloseRef.current()
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('scroll', handleScroll, true)
    window.addEventListener('resize', handleResize)
    window.addEventListener('contextmenu', handleContextMenu, true)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('scroll', handleScroll, true)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('contextmenu', handleContextMenu, true)
      window.removeEventListener('blur', handleWindowBlur)
      // Defer so that a menu action which moves focus (e.g. inline rename, a dialog) wins.
      window.requestAnimationFrame(() => {
        const previous = previousFocusRef.current
        if (previous && document.contains(previous) && (document.activeElement === document.body || document.activeElement === null)) {
          previous.focus({ preventScroll: true })
        }
      })
    }
  }, [])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    if (!menu) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      onCloseRef.current()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    event.stopPropagation()
    const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'))
    if (buttons.length === 0) return
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let nextIndex = 0
    if (event.key === 'ArrowDown') nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % buttons.length
    else if (event.key === 'ArrowUp') nextIndex = currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1
    else if (event.key === 'End') nextIndex = buttons.length - 1
    buttons[nextIndex]?.focus({ preventScroll: true })
  }

  return createPortal(
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      aria-label={label}
      style={{ left: x, top: y, visibility: 'hidden' }}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((entry) => {
        if (entry.type === 'separator') {
          return <div key={entry.id} className="ctx-separator" role="separator" />
        }
        const Icon = entry.icon
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            className={cx('ctx-item', entry.danger && 'ctx-item--danger')}
            disabled={entry.disabled}
            title={entry.disabled ? entry.hint : undefined}
            tabIndex={-1}
            onClick={() => {
              if (entry.disabled) return
              onClose()
              entry.onSelect()
            }}
          >
            <span className="ctx-item__icon">{Icon ? <Icon size={15} /> : null}</span>
            <span className="ctx-item__label">{entry.label}</span>
            {entry.shortcut ? <span className="ctx-item__shortcut mono">{entry.shortcut}</span> : null}
          </button>
        )
      })}
    </div>,
    document.body,
  )
}
