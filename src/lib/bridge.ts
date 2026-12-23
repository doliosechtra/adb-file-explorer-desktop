import type { Backend } from './backend'
import { mockBackend } from './mock'
import { tauriBackend } from './tauri'

/**
 * True when the UI is running inside the Tauri shell. When false (plain
 * `npm run dev` in a browser) the in-memory demo backend is used so the
 * interface can be reviewed without an Android device.
 */
export const isTauri =
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)

export const isPreviewMode = !isTauri

const activeBackend: Backend = isTauri ? tauriBackend : mockBackend

export const api: Backend = activeBackend
