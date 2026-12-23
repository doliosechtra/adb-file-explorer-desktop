import {
  DEVICE_SERIAL,
  ROOT_FILE_SIZES,
  ROOT_FILES,
  ROOT_FOLDER_SIZES,
  ROOT_FOLDERS,
  ROOT_TITLES,
  crumbs,
  dockedInspector,
  expect,
  fileRow,
  folderSubtitle,
  folderTitle,
  openRoot,
  quickLink,
  rows,
  statusBar,
  test,
  waitForFolderSizes,
} from './helpers'

test.describe('Initial load', () => {
  test('shows brand, preview badge, demo device and storage usage', async ({ page }) => {
    await openRoot(page)

    await expect(page).toHaveTitle('ADB File Explorer')

    // Brand + preview-mode identity.
    await expect(page.locator('.sidebar__name')).toHaveText('ADB File Explorer')
    await expect(page.locator('.preview-pill')).toHaveText('Preview mode')
    await expect(page.locator('.sidebar__version')).toHaveText('v0.1.0')
    await expect(page.locator('.foot-status')).toContainText('ADB connected')

    // Device card: model, serial, transport and online state.
    const deviceCard = page.locator('.device-card')
    await expect(deviceCard).toContainText('SM M515F')
    await expect(deviceCard).toContainText(DEVICE_SERIAL)
    await expect(deviceCard).toContainText('Wi-Fi')
    await expect(deviceCard).toContainText('Online')

    // Storage card: numbers, free space, percentage and the accessible progress bar.
    const storage = page.getByRole('region', { name: 'Storage usage' })
    await expect(storage).toContainText('Internal storage')
    await expect(storage.locator('.storage-card__used')).toHaveText('87.4 GB')
    await expect(storage).toContainText('of 128 GB')
    await expect(storage).toContainText('40.6 GB')
    await expect(storage).toContainText('free')
    await expect(storage).toContainText('68% used')
    const meter = storage.getByRole('progressbar', { name: 'Internal storage used' })
    await expect(meter).toHaveAttribute('aria-valuenow', '68')
    await expect(meter).toHaveAttribute('aria-valuetext', '87.4 GB used of 128 GB')

    // Status bar: item count, selection state and ADB serial.
    await expect(statusBar(page)).toContainText('13 items')
    await expect(statusBar(page)).toContainText('No selection')
    await expect(statusBar(page)).toContainText(`ADB · ${DEVICE_SERIAL}`)

    // Quick access is active for Internal storage.
    await expect(quickLink(page, 'Internal storage')).toHaveAttribute('aria-current', 'page')
    await expect(crumbs(page)).toHaveText(['Internal storage'])
    await expect(crumbs(page).first()).toHaveAttribute('aria-current', 'page')
  })

  test('lists the full demo root with computed folder sizes and file metadata', async ({ page }) => {
    await openRoot(page)

    await expect(folderTitle(page)).toHaveText('Internal storage')
    await expect(folderSubtitle(page)).toHaveText('13 items · 9 folders · 4 files')
    await expect(page.locator('.file-listbox')).toHaveAttribute('aria-multiselectable', 'true')

    // Exact names and folders-first alphabetical order.
    const titles = await rows(page).evaluateAll((elements) => elements.map((element) => element.getAttribute('title')))
    expect(titles).toEqual([...ROOT_TITLES])

    // Folder sizes are calculated automatically (no selection, no manual refresh).
    await expect(page.locator('.file-listbox')).not.toContainText('Calculating')
    for (const [name, size] of Object.entries(ROOT_FOLDER_SIZES)) {
      await expect(fileRow(page, name).locator('.row-size'), `${name} size`).toHaveText(size)
      await expect(fileRow(page, name).locator('.row-type')).toHaveText('Folder')
      await expect(fileRow(page, name).locator('.row-size')).toHaveAttribute('title', /Calculated folder size · .* bytes/)
    }
    for (const [name, size] of Object.entries(ROOT_FILE_SIZES)) {
      await expect(fileRow(page, name).locator('.row-size'), `${name} size`).toHaveText(size)
    }

    // Type labels and friendly modified dates.
    await expect(fileRow(page, 'travel-checklist.md').locator('.row-type')).toHaveText('MD text')
    await expect(fileRow(page, 'backup-notes.txt').locator('.row-type')).toHaveText('TXT text')
    await expect(fileRow(page, '.nomedia').locator('.row-type')).toHaveText('File')
    for (const name of ROOT_FILES) {
      await expect(fileRow(page, name).locator('.row-modified')).toHaveText(
        /^(Today|Yesterday|[A-Z][a-z]{2} \d{1,2})/,
      )
    }
    await expect(fileRow(page, 'travel-checklist.md').locator('.row-modified')).toHaveText(/, \d{2}:\d{2}$/)
    await expect(fileRow(page, 'travel-checklist.md').locator('.row-name')).toContainText('MD text')

    // Folder sizes never stay stuck on the placeholder.
    await waitForFolderSizes(page)
    await expect(page.locator('.file-listbox .is-pending')).toHaveCount(0)

    // Inactive header actions are disabled until a selection exists; download/new folder stay available.
    await expect(page.getByRole('button', { name: 'Copy selection' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Rename selection' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Delete selection' })).toBeDisabled()
  })

  test('shows the docked inspector with folder overview and shortcut cheatsheet', async ({ page }) => {
    await openRoot(page)

    const inspector = dockedInspector(page)
    await expect(inspector).toBeVisible()
    await expect(inspector.locator('.inspector__context')).toHaveText('Current folder')
    await expect(inspector.locator('.path-box')).toHaveText('/sdcard')
    await expect(inspector.locator('.insp-strong')).toHaveText('483 MB')
    await expect(inspector).toContainText('60 files · 23 folders inside')
    await expect(inspector).toContainText('9 folders · 4 files')
    await expect(inspector).toContainText('rwxrwx---')

    const cheatsheet = inspector.locator('.cheatsheet')
    await expect(cheatsheet).toContainText('Keyboard shortcuts')
    await expect(cheatsheet).toContainText('Select all shown')
    await expect(cheatsheet).toContainText('Rename item')
    await expect(cheatsheet).toContainText('F2')
    await expect(cheatsheet.locator('kbd').filter({ hasText: /(Ctrl|⌘)\+C/ })).toHaveCount(1)
  })

  test('root folder-list region exposes accessible names for the list and each row', async ({ page }) => {
    await openRoot(page)

    await expect(page.getByRole('region', { name: 'Contents of Internal storage' })).toBeVisible()
    await expect(page.getByRole('listbox', { name: 'Files in Internal storage' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Select all shown items' })).toBeVisible()

    for (const name of ROOT_FOLDERS) {
      await expect(fileRow(page, name)).toHaveRole('option')
      await expect(fileRow(page, name)).toHaveAttribute('aria-selected', 'false')
      await expect(page.getByRole('checkbox', { name: `Select ${name}` })).toBeVisible()
    }
    await expect(fileRow(page, 'DCIM')).toHaveAccessibleName(/Select DCIM DCIM Folder 159 MB/)
  })
})
