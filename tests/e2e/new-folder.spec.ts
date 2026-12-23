import {
  actionButton,
  expect,
  fileRow,
  folderSubtitle,
  folderTitle,
  modal,
  openFolder,
  openRoot,
  rows,
  rowTitles,
  searchBox,
  selectedTitles,
  selectionStrip,
  statusBar,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

test.describe('New folder', () => {
  test('validates empty, duplicate and invalid names, then creates and selects a valid folder', async ({ page }) => {
    await openRoot(page)

    // Escape closes the dialog without creating anything.
    await actionButton(page, 'New folder').click()
    await expect(modal(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal(page)).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)

    await actionButton(page, 'New folder').click()
    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'New folder' })).toBeVisible()
    await expect(dialog.locator('.modal__path')).toHaveText('Internal storage')

    const input = dialog.getByLabel('Folder name')
    const createBtn = dialog.getByRole('button', { name: 'Create folder' })
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('New folder')
    expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 10])
    await expect(dialog).toContainText('Enter to create')
    await expect(dialog).toContainText('The folder will be created in “Internal storage”. You can rename it right after.')

    // Empty name.
    await input.fill('')
    await createBtn.click()
    await expect(dialog.getByRole('alert')).toHaveText('Enter a name.')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAttribute('aria-describedby', 'new-folder-error')
    await expect(input).toBeFocused()
    await expect(dialog).toBeVisible()

    // Duplicate name.
    await input.fill('DCIM')
    await createBtn.click()
    await expect(dialog.getByRole('alert')).toHaveText('“DCIM” already exists here.')

    // Duplicate check is case-insensitive.
    await input.fill('dcim')
    await createBtn.click()
    await expect(dialog.getByRole('alert')).toHaveText('“DCIM” already exists here.')

    // Invalid characters.
    await input.fill('bad/name')
    await createBtn.click()
    await expect(dialog.getByRole('alert')).toHaveText('Names can’t contain “/”.')

    // Reserved names.
    await input.fill('.')
    await createBtn.click()
    await expect(dialog.getByRole('alert')).toHaveText('“.” and “..” are reserved names.')

    // Editing the field clears the error and invalid state.
    await input.fill('QA Folder')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')

    // Enter submits the valid name.
    await input.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(fileRow(page, 'QA Folder')).toBeVisible()
    await waitForFolderSizes(page)

    expect(await selectedTitles(page)).toEqual(['QA Folder'])
    await expect(fileRow(page, 'QA Folder')).toHaveAttribute('aria-selected', 'true')
    await expect(fileRow(page, 'QA Folder').locator('.row-size')).toHaveText('0 B')
    await expect(selectionStrip(page)).toContainText('1 selected')
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('0 B')
    await expect(toast(page, 'Folder created')).toBeVisible()
    await expect(toast(page, '“QA Folder” added to Internal storage.')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('14 items · 10 folders · 4 files')
    await expect(statusBar(page)).toContainText('14 items')
    const titles = await rowTitles(page)
    expect(titles.slice(0, 10)).toEqual([
      'Alarms',
      'Android',
      'DCIM',
      'Documents',
      'Download',
      'Movies',
      'Music',
      'Pictures',
      'Podcasts',
      'QA Folder',
    ])
    expect(titles).toHaveLength(14)

    // Clean up: delete the folder through the confirmation dialog.
    await page.keyboard.press('Delete')
    const confirm = modal(page)
    await expect(confirm.getByRole('heading', { name: 'Delete “QA Folder”?' })).toBeVisible()
    await confirm.getByRole('button', { name: 'Delete item' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(fileRow(page, 'QA Folder')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)
    await expect(toast(page, 'Deleted 1 item')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('13 items · 9 folders · 4 files')
    expect(await selectedTitles(page)).toEqual([])
  })

  test('creating while filtering clears the search, and empty folders create their first item', async ({ page }) => {
    await openRoot(page)

    // Filter first, then create: the new folder must be visible after creation.
    await searchBox(page).fill('music')
    await expect(rows(page)).toHaveCount(1)
    await actionButton(page, 'New folder').click()
    const dialog = modal(page)
    await dialog.getByLabel('Folder name').fill('QA Search Folder')
    await dialog.getByRole('button', { name: 'Create folder' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(fileRow(page, 'QA Search Folder')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(searchBox(page)).toHaveValue('')
    expect(await selectedTitles(page)).toEqual(['QA Search Folder'])
    await expect(folderSubtitle(page)).toHaveText('14 items · 10 folders · 4 files')
    await expect(toast(page, '“QA Search Folder” added to Internal storage.')).toBeVisible()

    // Clean up the created folder.
    await page.keyboard.press('Delete')
    await modal(page).getByRole('button', { name: 'Delete item' }).click()
    await expect(fileRow(page, 'QA Search Folder')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)

    // Empty folder: create the very first item from the empty-state action.
    await openFolder(page, 'Android')
    await openFolder(page, 'obb')
    await expect(folderTitle(page)).toHaveText('obb')
    await expect(page.locator('.state-view')).toBeVisible()
    await page.locator('.state-view').getByRole('button', { name: 'New folder' }).click()
    const emptyDialog = modal(page)
    await expect(emptyDialog.locator('.modal__path')).toHaveText('obb')
    await emptyDialog.getByLabel('Folder name').fill('QA Empty Child')
    await emptyDialog.getByRole('button', { name: 'Create folder' }).click()
    await expect(emptyDialog).toHaveCount(0)
    await expect(page.locator('.state-view')).toHaveCount(0)
    await expect(fileRow(page, 'QA Empty Child')).toBeVisible()
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['QA Empty Child'])
    await expect(fileRow(page, 'QA Empty Child').locator('.row-size')).toHaveText('0 B')
    await expect(folderSubtitle(page)).toHaveText('1 item · 1 folder · 0 files')
    await expect(statusBar(page)).toContainText('1 item')
    await expect(toast(page, '“QA Empty Child” added to obb.')).toBeVisible()

    // Delete the only child: the empty state returns.
    await page.keyboard.press('Delete')
    await expect(modal(page).getByRole('heading', { name: 'Delete “QA Empty Child”?' })).toBeVisible()
    await modal(page).getByRole('button', { name: 'Delete item' }).click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('.state-view').getByRole('heading', { name: 'This folder is empty' })).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('Empty folder')
    await expect(statusBar(page)).toContainText('0 items')
  })
})
