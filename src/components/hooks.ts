import { useCallback, useEffect, useRef, useState } from 'react'
import type { ToastInput, ToastItem, Prefs } from './types'
import { SORT_DIRECTIONS, SORT_KEYS, VIEW_MODE_OPTIONS } from './types'

const PREFS_KEY = 'adb-file-explorer:prefs'

export const DEFAULT_PREFS: Prefs = {
  viewMode: 'list',
  sortKey: 'name',
  sortDir: 'asc',
  inspectorDocked: true,
}

/** Reads persisted view preferences, falling back to safe defaults. */
export function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS }
    const value = parsed as Partial<Record<keyof Prefs, unknown>>
    return {
      viewMode: VIEW_MODE_OPTIONS.includes(value.viewMode as Prefs['viewMode']) ? (value.viewMode as Prefs['viewMode']) : DEFAULT_PREFS.viewMode,
      sortKey: SORT_KEYS.includes(value.sortKey as Prefs['sortKey']) ? (value.sortKey as Prefs['sortKey']) : DEFAULT_PREFS.sortKey,
      sortDir: SORT_DIRECTIONS.includes(value.sortDir as Prefs['sortDir']) ? (value.sortDir as Prefs['sortDir']) : DEFAULT_PREFS.sortDir,
      inspectorDocked: typeof value.inspectorDocked === 'boolean' ? value.inspectorDocked : DEFAULT_PREFS.inspectorDocked,
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // Storage can be unavailable (private mode / quota); preferences are optional.
  }
}

/** Toast queue with auto-dismiss timers. Errors linger a little longer than successes. */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const timers = useRef(new Map<number, number>())
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timers.current.delete(id)
    }
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback((input: ToastInput | string) => {
    const options: ToastInput = typeof input === 'string' ? { message: input } : input
    const id = nextId.current++
    const item: ToastItem = {
      id,
      variant: options.variant ?? 'info',
      message: options.message,
      detail: options.detail,
    }
    // Keep at most three toasts on screen so they never bury the file list.
    setToasts((prev) => [...prev.slice(-2), item])
    const duration =
      options.duration ?? (item.variant === 'error' ? 7000 : item.variant === 'success' ? 4200 : 3200)
    const handle = window.setTimeout(() => {
      timers.current.delete(id)
      setToasts((prev) => prev.filter((entry) => entry.id !== id))
    }, duration)
    timers.current.set(id, handle)
    return id
  }, [])

  useEffect(() => {
    const activeTimers = timers.current
    return () => {
      activeTimers.forEach((handle) => window.clearTimeout(handle))
      activeTimers.clear()
    }
  }, [])

  return { toasts, toast, dismiss }
}

/** Reactive CSS media query. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const queryList = window.matchMedia(query)
    const onChange = () => setMatches(queryList.matches)
    onChange()
    queryList.addEventListener('change', onChange)
    return () => queryList.removeEventListener('change', onChange)
  }, [query])

  return matches
}
