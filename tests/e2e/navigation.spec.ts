import {
  crumbs,
  expect,
  fileRow,
  folderSubtitle,
  folderTitle,
  modal,
  openBlankMenu,
  openFolder,
  openQuick,
  openRoot,
  quickLink,
  rows,
  rowTitles,
  selectionButton,
  statusBar,
  test,
  waitForFolder,
  waitForFolderSizes,
} from './helpers'

test.describe('Navigation', () => {
  test('breadcrumbs, history buttons and Alt+Arrow shortcuts navigate DCIM > Camera', async ({ page }) => {
    await openRoot(page)

    const back = page.getByRole('button', { name: 'Back', exact: true })
    const forward = page.getByRole('button', { name: 'Forward', exact: true })
    const up = page.getByRole('button', { name: 'Up one level', exact: true })
    await expect(back).toBeDisabled()
    await expect(forward).toBeDisabled()
    await expect(up).toBeEnabled()

    // Double-click into DCIM.
    await openFolder(page, 'DCIM')
    await expect(folderTitle(page)).toHaveText('DCIM')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'DCIM'])
    await expect(crumbs(page).last()).toHaveAttribute('aria-current', 'page')
    await expect(folderSubtitle(page)).toHaveText('3 items · 3 folders · 0 files')
    await expect(statusBar(page)).toContainText('3 items')
    await expect(back).toBeEnabled()
    await expect(forward).toBeDisabled()
    expect(await rowTitles(page)).toEqual(['.thumbnails', 'Camera', 'Screenshots'])
    await expect(fileRow(page, 'Camera').locator('.row-size')).toHaveText('153 MB')
    await expect(fileRow(page, 'Screenshots').locator('.row-size')).toHaveText('6.2 MB')
    await expect(fileRow(page, '.thumbnails').locator('.row-size')).toHaveText('32 KB')

    // Double-click into Camera.
    await openFolder(page, 'Camera')
    await expect(folderTitle(page)).toHaveText('Camera')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'DCIM', 'Camera'])
    await expect(crumbs(page).last()).toHaveAttribute('aria-current', 'page')
    await expect(folderSubtitle(page)).toHaveText('7 items · 0 folders · 7 files')
    await expect(statusBar(page)).toContainText('7 items')
    await expect(rows(page)).toHaveCount(7)
    expect(await rowTitles(page)).toEqual([
      'IMG_20261220_101200.jpg',
      'IMG_20261221_140233.jpg',
      'IMG_20261222_174511.jpg',
      'IMG_20261223_093012.jpg',
      'IMG_20261223_093013.jpg',
      'VID_20261215_112045.mp4',
      'VID_20261222_184500.mp4',
    ])
    // Quick access highlights the most specific containing shortcut.
    await expect(quickLink(page, 'DCIM')).toHaveAttribute('aria-current', 'page')
    await expect(quickLink(page, 'Internal storage')).not.toHaveAttribute('aria-current', 'page')

    // Clickable breadcrumb: jump straight back to DCIM, then Internal storage.
    await crumbs(page).filter({ hasText: 'DCIM' }).click()
    await waitForFolder(page, 'DCIM')
    await expect(crumbs(page).last()).toHaveAttribute('aria-current', 'page')
    await expect(folderSubtitle(page)).toHaveText('3 items · 3 folders · 0 files')
    await crumbs(page).filter({ hasText: 'Internal storage' }).click()
    await waitForFolder(page, 'Internal storage')
    await expect(rows(page)).toHaveCount(13)

    // Rebuild a history stack: root > DCIM > Camera, then exercise buttons and shortcuts.
    await openQuick(page, 'DCIM')
    await openFolder(page, 'Camera')

    await back.click()
    await waitForFolder(page, 'DCIM')
    await expect(forward).toBeEnabled()

    await forward.click()
    await waitForFolder(page, 'Camera')
    await expect(forward).toBeDisabled()

    await page.keyboard.press('Alt+ArrowLeft')
    await waitForFolder(page, 'DCIM')
    await page.keyboard.press('Alt+ArrowRight')
    await waitForFolder(page, 'Camera')
    await page.keyboard.press('Alt+ArrowUp')
    await waitForFolder(page, 'DCIM')
    await expect(forward).toBeDisabled()

    // Up one level from DCIM lands on Internal storage and disables Forward.
    await up.click()
    await waitForFolder(page, 'Internal storage')
    await expect(folderTitle(page)).toHaveText('Internal storage')
    await expect(forward).toBeDisabled()
    await expect(crumbs(page)).toHaveText(['Internal storage'])

    // Up again reaches the device root; breadcrumbs switch to "Device" and Up is disabled.
    await up.click()
    await waitForFolder(page, 'Device')
    await expect(crumbs(page)).toHaveText(['Device'])
    await expect(up).toBeDisabled()
    await waitForFolderSizes(page)
    expect(await rowTitles(page)).toEqual(['data', 'sdcard', 'system'])

    await back.click()
    await waitForFolder(page, 'Internal storage')
    await expect(rows(page)).toHaveCount(13)
  })

  test('quick access shortcuts reach folders and empty folders show an empty state', async ({ page }) => {
    await openRoot(page)

    // Download via quick access.
    await openQuick(page, 'Download')
    await expect(folderTitle(page)).toHaveText('Download')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Download'])
    await expect(folderSubtitle(page)).toHaveText('7 items · 0 folders · 7 files')
    await expect(quickLink(page, 'Download')).toHaveAttribute('aria-current', 'page')
    expect(await rowTitles(page)).toEqual([
      'device-backup-2026-12-20.zip',
      'F-Droid_1.20.1.apk',
      'Kotlin_Coroutines_Guide.pdf',
      'phone-invoice-november.pdf',
      'podcast-intro.mp4',
      'update-notes.txt',
      'wifi-qr-setup.pdf',
    ])

    // Documents, DCIM and Internal storage quick links.
    await openQuick(page, 'Documents')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Documents'])
    await expect(rows(page)).toHaveCount(9)
    await openQuick(page, 'DCIM')
    await expect(folderTitle(page)).toHaveText('DCIM')
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(13)

    // Empty folder: Android > obb.
    await openFolder(page, 'Android')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Android'])
    await openFolder(page, 'obb')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Android', 'obb'])
    await expect(folderSubtitle(page)).toHaveText('Empty folder')
    await expect(statusBar(page)).toContainText('0 items')

    const emptyState = page.locator('.state-view')
    await expect(emptyState.getByRole('heading', { name: 'This folder is empty' })).toBeVisible()
    await expect(emptyState).toContainText('Nothing in “obb” yet. Create a folder, or copy items here from another folder.')
    await expect(page.locator('[data-file-list]')).toHaveCount(0)
    await expect(page.getByRole('checkbox', { name: 'Select all shown items' })).toHaveCount(0)
    await expect(selectionButton(page, 'Delete selection')).toBeDisabled()

    // The empty-state New folder button opens the dialog for the current folder.
    await emptyState.getByRole('button', { name: 'New folder' }).click()
    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'New folder' })).toBeVisible()
    await expect(dialog).toContainText('Inside')
    await expect(dialog.locator('.modal__path')).toHaveText('obb')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)

    // Background context menu still works on an empty folder, then Escape closes it.
    await openBlankMenu(page)
    await expect(page.getByRole('menu')).toHaveAttribute('aria-label', 'Actions for obb')
    await expect(page.getByRole('menuitem', { name: /^New folder/ })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('rapid navigation lands on the last requested folder (stale responses ignored)', async ({ page }) => {
    await openRoot(page)

    await quickLink(page, 'DCIM').click()
    await quickLink(page, 'Music').click()
    await quickLink(page, 'Pictures').click()
    await quickLink(page, 'Documents').click()

    await waitForFolder(page, 'Documents')
    await waitForFolderSizes(page)
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Documents'])
    const expectedDocuments = [
      'Work',
      'budget-2027.csv',
      'contacts-backup.json',
      'meeting-notes-2026-12-18.md',
      'notes.txt',
      'passport-scan.pdf',
      'reading-list.txt',
      'README.md',
      'vehicle-insurance.pdf',
    ]
    expect(await rowTitles(page)).toEqual(expectedDocuments)
    await expect(folderSubtitle(page)).toHaveText('9 items · 1 folder · 8 files')

    // Wait long enough for any late response from the earlier clicks to land.
    await page.waitForTimeout(500)
    await expect(folderTitle(page)).toHaveText('Documents')
    expect(await rowTitles(page)).toEqual(expectedDocuments)
  })

  test('double-clicking a non-editable binary file explains why it cannot be opened', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, '.nomedia').dblclick()
    await expect(page.locator('.toast')).toContainText('“.nomedia” can’t be opened in the text editor')
    await expect(page.locator('.toast')).toContainText('It’s a binary file — use Download to save it to your computer.')
    await expect(modal(page)).toHaveCount(0)
    await expect(folderTitle(page)).toHaveText('Internal storage')
  })
})
