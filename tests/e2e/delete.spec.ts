import {
  expect,
  fileRow,
  folderSubtitle,
  modal,
  openFolder,
  openRoot,
  rows,
  selectedTitles,
  selectionButton,
  selectionStrip,
  statusBar,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

test.describe('Delete', () => {
  test('confirmation lists files, Cancel keeps them, confirm removes them and updates counts', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').click()
    await fileRow(page, 'backup-notes.txt').click({ modifiers: ['ControlOrMeta'] })
    expect((await selectedTitles(page)).sort()).toEqual(['backup-notes.txt', 'travel-checklist.md'])

    await page.keyboard.press('Delete')
    let dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete 2 items?' })).toBeVisible()
    await expect(dialog).toContainText('From Internal storage')
    const callout = dialog.getByRole('note')
    await expect(callout).toHaveText('The selected files will be permanently deleted from this device. This can’t be undone.')
    await expect(dialog).toContainText('This action can’t be undone')
    const list = dialog.getByRole('list', { name: 'Items to delete' })
    await expect(list.locator('li')).toHaveCount(2)
    await expect(list).toContainText('backup-notes.txt')
    await expect(list).toContainText('travel-checklist.md')
    await expect(list.locator('li').filter({ hasText: 'backup-notes.txt' })).toContainText('File')
    await expect(list.locator('li').filter({ hasText: 'travel-checklist.md' })).toContainText('File')

    // Cancel is focused by default; Cancel keeps everything and keeps the selection.
    const cancelBtn = dialog.getByRole('button', { name: 'Cancel' })
    await expect(cancelBtn).toBeFocused()
    await cancelBtn.click()
    await expect(dialog).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)
    await expect(fileRow(page, 'travel-checklist.md')).toBeVisible()
    await expect(fileRow(page, 'backup-notes.txt')).toBeVisible()
    expect((await selectedTitles(page)).sort()).toEqual(['backup-notes.txt', 'travel-checklist.md'])
    await expect(selectionStrip(page)).toContainText('2 selected')
    await expect(page.locator('.toast').filter({ hasText: 'Deleted' })).toHaveCount(0)

    // Confirm the delete.
    await page.keyboard.press('Delete')
    dialog = modal(page)
    const confirmBtn = dialog.getByRole('button', { name: 'Delete 2 items' })
    await confirmBtn.click()
    await expect(dialog).toHaveCount(0)
    await expect(rows(page)).toHaveCount(11)
    await expect(fileRow(page, 'travel-checklist.md')).toHaveCount(0)
    await expect(fileRow(page, 'backup-notes.txt')).toHaveCount(0)

    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(page.locator('.hint-strip')).toBeVisible()
    await expect(toast(page, 'Deleted 2 items')).toBeVisible()
    await expect(toast(page, 'Removed from this device.')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('11 items · 9 folders · 2 files')
    await expect(statusBar(page)).toContainText('11 items')
    await expect(statusBar(page)).toContainText('No selection')

    // Storage refreshes after the delete.
    await expect(page.getByRole('button', { name: 'Refresh storage usage' })).toBeEnabled()
    await expect(page.locator('.storage-card__used')).toHaveText('87.4 GB')
    await waitForFolderSizes(page)
  })

  test('deleting a folder warns about its contents and removes the nested items', async ({ page }) => {
    await openRoot(page)
    await openFolder(page, 'Documents')
    await expect(rows(page)).toHaveCount(9)

    // Backspace also opens the confirmation dialog.
    await fileRow(page, 'Work').click()
    await page.keyboard.press('Backspace')
    let dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete “Work”?' })).toBeVisible()
    await expect(dialog).toContainText('From Documents')
    await expect(dialog.getByRole('note')).toHaveText(
      'Folders and everything inside them will be permanently deleted from this device. This can’t be undone.',
    )
    await expect(dialog.getByRole('list', { name: 'Items to delete' })).toContainText('Work')
    await expect(dialog.getByRole('list', { name: 'Items to delete' }).locator('li').first()).toContainText('Folder')
    await expect(dialog.getByRole('button', { name: 'Delete item' })).toBeVisible()

    // Escape dismisses without deleting.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(fileRow(page, 'Work')).toBeVisible()
    expect(await selectedTitles(page)).toEqual(['Work'])

    // Delete through the toolbar selection action.
    await selectionButton(page, 'Delete selection').click()
    dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete “Work”?' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete item' }).click()
    await expect(dialog).toHaveCount(0)

    await expect(fileRow(page, 'Work')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(8)
    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(toast(page, 'Deleted 1 item')).toBeVisible()
    await expect(toast(page, '“Work” was removed.')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('8 items · 0 folders · 8 files')
    await expect(statusBar(page)).toContainText('8 items')
    await waitForFolderSizes(page)

    // Inspector folder overview recalculates after the nested folder is gone.
    const inspector = page.locator('.inspector-dock')
    await expect(inspector.locator('.inspector__context')).toHaveText('Current folder')
    await expect(inspector).toContainText('8 files · 0 folders inside')
    await expect(page.getByRole('button', { name: 'Refresh storage usage' })).toBeEnabled()
  })
})
