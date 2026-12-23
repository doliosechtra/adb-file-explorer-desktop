import { test as base, expect, type Locator, type Page } from '@playwright/test'

/**
 * Shared fixtures and helpers for the browser-preview E2E suite.
 *
 * Every test runs in a fresh browser context, so the in-memory demo backend and
 * `localStorage` preferences start clean. The auto `consoleGuard` fixture fails
 * a test if the page logs a console error/warning or throws an uncaught error.
 */
export const test = base.extend<{ consoleGuard: void }>({
  consoleGuard: [
    async ({ page }, use) => {
      const issues: string[] = []
      page.on('console', (message) => {
        const type = message.type()
        if (type === 'error' || type === 'warning') {
          issues.push(`console.${type}: ${message.text()}`)
        }
      })
      page.on('pageerror', (error) => {
        issues.push(`pageerror: ${error.message}`)
      })
      await use()
      expect(issues, 'browser console errors/warnings or uncaught exceptions').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
export const DEVICE_SERIAL = '10.251.186.81:5555'
export const ROOT_FOLDERS = [
  'Alarms',
  'Android',
  'DCIM',
  'Documents',
  'Download',
  'Movies',
  'Music',
  'Pictures',
  'Podcasts',
] as const
export const ROOT_FILES = ['.nomedia', 'backup-notes.txt', 'logcat-2026-12-22.txt', 'travel-checklist.md'] as const
export const ROOT_TITLES = [...ROOT_FOLDERS, ...ROOT_FILES]
export const ROOT_FOLDER_SIZES: Record<string, string> = {
  Alarms: '198 KB',
  Android: '24.4 KB',
  DCIM: '159 MB',
  Documents: '4.22 MB',
  Download: '67.4 MB',
  Movies: '129 MB',
  Music: '72 MB',
  Pictures: '16.9 MB',
  Podcasts: '31.1 MB',
}
export const ROOT_FILE_SIZES: Record<string, string> = {
  '.nomedia': '0 B',
  'backup-notes.txt': '1.16 KB',
  'logcat-2026-12-22.txt': '2.4 MB',
  'travel-checklist.md': '1.09 KB',
}

// ---------------------------------------------------------------------------
// Locators
// ---------------------------------------------------------------------------

/** A file/folder row or grid card, matched by its exact name (the row title). */
export function fileRow(page: Page, name: string): Locator {
  return page.locator(`[data-row][title="${name}"]`)
}

export function rows(page: Page): Locator {
  return page.locator('[data-file-list] [data-row]')
}

export function selectedRows(page: Page): Locator {
  return page.locator('[data-row][aria-selected="true"]')
}

export function folderTitle(page: Page): Locator {
  return page.locator('.folder-head__title')
}

export function folderSubtitle(page: Page): Locator {
  return page.locator('.folder-head__subtitle')
}

export function folderActions(page: Page): Locator {
  return page.locator('.folder-head__actions')
}

export function actionButton(page: Page, name: string): Locator {
  return folderActions(page).getByRole('button', { name, exact: true })
}

export function selectionActions(page: Page): Locator {
  return page.getByRole('group', { name: 'Selection actions' })
}

export function selectionButton(page: Page, name: string): Locator {
  return selectionActions(page).getByRole('button', { name, exact: true })
}

export function quickLink(page: Page, name: string): Locator {
  return page.getByRole('navigation', { name: 'Quick access' }).getByRole('button', { name, exact: true })
}

export function crumbs(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button')
}

export function searchBox(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Search this folder' })
}

export function statusBar(page: Page): Locator {
  return page.locator('footer.statusbar')
}

export function selectionStrip(page: Page): Locator {
  return page.locator('.selection-strip')
}

export function dockedInspector(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Inspector' })
}

export function modal(page: Page): Locator {
  return page.locator('.modal-layer').getByRole('dialog')
}

export function toast(page: Page, text: string | RegExp): Locator {
  // Several toasts with the same headline can be on screen at once; target the newest.
  return page.locator('.toast').filter({ hasText: text }).last()
}

// ---------------------------------------------------------------------------
// Waits
// ---------------------------------------------------------------------------

/** Waits for the demo folders' recursive sizes (and inspector details) to settle. */
export async function waitForFolderSizes(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.body.innerText.includes('Calculating'), undefined, { timeout: 8_000 })
}

/** Waits until the listing finished loading and the folder heading shows `label`. */
export async function waitForFolder(page: Page, label: string): Promise<void> {
  await expect(folderTitle(page)).toHaveText(label)
  await expect(page.locator('.listing-card')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.skeleton-list, .skeleton-grid')).toHaveCount(0)
}

/** Loads the app at Internal storage and waits for the root listing, sizes and storage card. */
export async function openRoot(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(folderTitle(page)).toHaveText('Internal storage')
  await expect(rows(page).first()).toBeVisible()
  await waitForFolder(page, 'Internal storage')
  await waitForFolderSizes(page)
  await expect(page.locator('.storage-card__used')).toBeVisible()
}

/** Navigates with a sidebar quick-access button and waits for the folder to finish loading. */
export async function openQuick(page: Page, linkName: string, expectedTitle = linkName): Promise<void> {
  await quickLink(page, linkName).click()
  await waitForFolder(page, expectedTitle)
  await waitForFolderSizes(page)
}

/** Opens a folder by double-clicking its row/card and waits for it to finish loading. */
export async function openFolder(page: Page, name: string): Promise<void> {
  await fileRow(page, name).dblclick()
  await waitForFolder(page, name)
  await waitForFolderSizes(page)
}

/** Titles of every rendered row/card in current visual order. */
export async function rowTitles(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((elements) => elements.map((element) => element.getAttribute('title') ?? ''))
}

/** Titles of the currently selected rows/cards. */
export async function selectedTitles(page: Page): Promise<string[]> {
  return selectedRows(page).evaluateAll((elements) => elements.map((element) => element.getAttribute('title') ?? ''))
}

/** Right-clicks a row/card by name (the context menu opens at the pointer). */
export async function openRowMenu(page: Page, name: string): Promise<void> {
  await fileRow(page, name).click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
}

/** Right-clicks a blank spot at the bottom of the listing (outside any row). */
export async function openBlankMenu(page: Page): Promise<void> {
  const box = await page.locator('.listing-scroll').boundingBox()
  if (!box) throw new Error('listing scroll container is not visible')
  await page.mouse.click(box.x + Math.round(box.width / 2), box.y + box.height - 16, { button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
}
