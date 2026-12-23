import {
  MOD,
  actionButton,
  crumbs,
  expect,
  fileRow,
  folderSubtitle,
  folderTitle,
  modal,
  openFolder,
  openQuick,
  openRoot,
  rows,
  rowTitles,
  selectedTitles,
  selectionStrip,
  statusBar,
  test,
  toast,
  waitForFolder,
  waitForFolderSizes,
} from './helpers'

async function openEditorAndRead(page: import('@playwright/test').Page, name: string): Promise<string> {
  await fileRow(page, name).dblclick()
  const dialog = modal(page)
  const textarea = dialog.getByRole('textbox', { name: `Contents of ${name}` })
  await textarea.waitFor()
  const content = await textarea.inputValue()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  return content
}

test.describe('Copy and paste', () => {
  test('copy + paste in the same folder creates numbered duplicates and copies folders with nested entries', async ({ page }) => {
    await openRoot(page)

    // Read the original content for comparison after copying.
    const original = await openEditorAndRead(page, 'travel-checklist.md')
    expect(original.length).toBeGreaterThan(500)
    expect(original.startsWith('# Travel checklist — Lisbon trip')).toBe(true)

    // Copy a file (Ctrl/Cmd+C) and paste it in place (Ctrl/Cmd+V).
    await fileRow(page, 'travel-checklist.md').click()
    await page.keyboard.press(`${MOD}+c`)
    await expect(toast(page, 'Copied 1 item')).toBeVisible()
    await expect(toast(page, 'Paste into any folder to duplicate.')).toBeVisible()
    await expect(fileRow(page, 'travel-checklist.md')).not.toHaveClass(/\bis-cut\b/)

    const pasteBtn = actionButton(page, 'Paste')
    await expect(pasteBtn).toBeEnabled()
    await expect(pasteBtn).toHaveAttribute('title', /Paste 1 item here \((Ctrl|⌘)\+V\)/)

    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'travel-checklist (1).md')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(14)
    expect(await selectedTitles(page)).toEqual(['travel-checklist (1).md'])
    await expect(toast(page, 'Pasted 1 item')).toBeVisible()
    await expect(toast(page, 'Into Internal storage')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('14 items · 9 folders · 5 files')
    await expect(statusBar(page)).toContainText('14 items')
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('1.09 KB')
    // Copy clipboard survives pasting, so another paste creates "(2)".
    await expect(pasteBtn).toBeEnabled()

    // The duplicate is fully readable and identical in content.
    const duplicate = await openEditorAndRead(page, 'travel-checklist (1).md')
    expect(duplicate).toBe(original)

    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'travel-checklist (2).md')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(15)
    expect(await selectedTitles(page)).toEqual(['travel-checklist (2).md'])

    // Copy a folder from Internal storage into Documents via the toolbar.
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(15)
    await waitForFolderSizes(page)
    await fileRow(page, 'Pictures').click()
    await page.getByRole('button', { name: 'Copy selection' }).click()
    await expect(toast(page, 'Copied 1 item')).toBeVisible()

    await openQuick(page, 'Documents')
    await expect(rows(page)).toHaveCount(9)
    await expect(fileRow(page, 'Pictures')).toHaveCount(0)
    await expect(pasteBtn).toBeEnabled()
    await pasteBtn.click()

    await expect(fileRow(page, 'Pictures')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(10)
    expect(await selectedTitles(page)).toEqual(['Pictures'])
    await expect(toast(page, 'Pasted 1 item')).toBeVisible()
    await expect(toast(page, 'Into Documents')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('10 items · 2 folders · 8 files')

    // The copied folder contains the full nested tree.
    await openFolder(page, 'Pictures')
    expect(await rowTitles(page)).toEqual(['Saved', 'Wallpapers', 'family-dinner.heic', 'holiday-card.png', 'profile-2026.jpg'])
    await expect(fileRow(page, 'Wallpapers').locator('.row-size')).toHaveText('10 MB')
    await expect(fileRow(page, 'Saved').locator('.row-size')).toHaveText('1020 KB')
    await crumbs(page).filter({ hasText: /^Documents$/ }).click()
    await waitForFolder(page, 'Documents')
    await waitForFolderSizes(page)

    // Copying a folder that already exists in the destination auto-renames it: Work -> Work (1).
    await fileRow(page, 'Work').click()
    await page.keyboard.press(`${MOD}+c`)
    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'Work (1)')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(11)
    expect(await selectedTitles(page)).toEqual(['Work (1)'])
    await expect(toast(page, 'Pasted 1 item')).toBeVisible()

    await openFolder(page, 'Work (1)')
    expect(await rowTitles(page)).toEqual(['config.yaml', 'quarterly-report.pdf', 'roadmap.md'])
    const roadmap = await openEditorAndRead(page, 'roadmap.md')
    expect(roadmap.startsWith('# Product roadmap - first half of 2027')).toBe(true)
  })

  test('cut + paste moves a file and a folder, blocks same-folder paste and clears the clipboard', async ({ page }) => {
    await openRoot(page)

    const pasteBtn = actionButton(page, 'Paste')

    // Cut a file in Internal storage.
    await fileRow(page, 'backup-notes.txt').click()
    await page.getByRole('button', { name: 'Cut selection' }).click()
    await expect(toast(page, 'Cut 1 item')).toBeVisible()
    await expect(toast(page, 'Paste into a folder to move.')).toBeVisible()
    await expect(fileRow(page, 'backup-notes.txt')).toHaveClass(/\bis-cut\b/)
    await expect(fileRow(page, 'backup-notes.txt').locator('.row-cut')).toBeVisible()
    await expect(selectionStrip(page)).toContainText('Cut pending — paste to move it')

    // Pasting in the source folder is disabled and explained; the shortcut is a no-op.
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /These items were cut from this folder \((Ctrl|⌘)\+V\)/)
    await page.keyboard.press(`${MOD}+v`)
    await page.waitForTimeout(250)
    await expect(rows(page)).toHaveCount(13)
    await expect(fileRow(page, 'backup-notes.txt')).toBeVisible()

    // Navigate to Download: the item is absent and Paste becomes available.
    await openQuick(page, 'Download')
    await expect(rows(page)).toHaveCount(7)
    await expect(fileRow(page, 'backup-notes.txt')).toHaveCount(0)
    await expect(pasteBtn).toBeEnabled()
    await expect(pasteBtn).toHaveAttribute('title', /Paste 1 item here \((Ctrl|⌘)\+V\)/)

    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'backup-notes.txt')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(8)
    expect(await selectedTitles(page)).toEqual(['backup-notes.txt'])
    await expect(toast(page, 'Moved 1 item')).toBeVisible()
    await expect(toast(page, 'Into Download')).toBeVisible()
    await expect(folderSubtitle(page)).toHaveText('8 items · 0 folders · 8 files')

    // Cut clipboard is consumed: no cut marker, Paste disabled and explained again.
    await expect(fileRow(page, 'backup-notes.txt')).not.toHaveClass(/\bis-cut\b/)
    await expect(selectionStrip(page)).not.toContainText('Cut pending')
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /Copy or cut items first \((Ctrl|⌘)\+V\)/)
    await page.keyboard.press(`${MOD}+v`)
    await page.waitForTimeout(250)
    await expect(rows(page)).toHaveCount(8)

    // Back in Internal storage the moved file is gone (verified by a fresh listing).
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(12)
    await expect(fileRow(page, 'backup-notes.txt')).toHaveCount(0)
    await expect(folderSubtitle(page)).toHaveText('12 items · 9 folders · 3 files')
    await expect(statusBar(page)).toContainText('12 items')

    // Cut a folder and move it into Documents.
    await fileRow(page, 'Alarms').click()
    await page.keyboard.press(`${MOD}+x`)
    await expect(toast(page, 'Cut 1 item')).toBeVisible()
    await openQuick(page, 'Documents')
    await expect(rows(page)).toHaveCount(9)
    await expect(pasteBtn).toBeEnabled()
    await pasteBtn.click()

    await expect(fileRow(page, 'Alarms')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(10)
    expect(await selectedTitles(page)).toEqual(['Alarms'])
    await expect(toast(page, 'Moved 1 item')).toBeVisible()
    await expect(toast(page, 'Into Documents')).toBeVisible()

    await openFolder(page, 'Alarms')
    expect(await rowTitles(page)).toEqual(['backup-alarm.mp3', 'morning-alarm.mp3', 'weekday-wake.ogg'])
    await expect(fileRow(page, 'morning-alarm.mp3').locator('.row-size')).toHaveText('86 KB')

    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(11)
    await expect(fileRow(page, 'Alarms')).toHaveCount(0)
    await expect(folderSubtitle(page)).toHaveText('11 items · 8 folders · 3 files')
  })

  test('a cut folder cannot be pasted inside itself', async ({ page }) => {
    await openRoot(page)
    const pasteBtn = actionButton(page, 'Paste')

    await fileRow(page, 'Music').click()
    await page.keyboard.press(`${MOD}+x`)
    await expect(fileRow(page, 'Music')).toHaveClass(/\bis-cut\b/)

    await openFolder(page, 'Music')
    await expect(rows(page)).toHaveCount(4)
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /A folder can’t be pasted inside itself \((Ctrl|⌘)\+V\)/)

    await page.keyboard.press(`${MOD}+v`)
    await page.waitForTimeout(250)
    await expect(rows(page)).toHaveCount(4)
    expect(await rowTitles(page)).toEqual(['Lo-Fi Beats', 'Aurora Fields - Glass Houses.flac', 'Neon Drift - Afterhours.mp3', 'Ringside - Paper Planes.m4a'])

    // The cut is still pending in the source folder; nothing was moved or lost.
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(13)
    await expect(fileRow(page, 'Music')).toBeVisible()
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /These items were cut from this folder \((Ctrl|⌘)\+V\)/)
  })

  test('renaming a cut item keeps the clipboard in sync, and deleting a cut item clears it', async ({ page }) => {
    await openRoot(page)

    // Cut, then rename the cut item before pasting.
    await fileRow(page, 'backup-notes.txt').click()
    await page.keyboard.press(`${MOD}+x`)
    await page.keyboard.press('F2')
    const input = page.getByRole('textbox', { name: 'New name' })
    await page.keyboard.type('moved-notes')
    await expect(input).toHaveValue('moved-notes.txt')
    await input.press('Enter')

    await expect(fileRow(page, 'moved-notes.txt')).toBeVisible()
    await expect(fileRow(page, 'moved-notes.txt')).toHaveClass(/\bis-cut\b/)
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['moved-notes.txt'])
    await expect(selectionStrip(page)).toContainText('Cut pending — paste to move it')

    await openQuick(page, 'Download')
    await expect(actionButton(page, 'Paste')).toBeEnabled()
    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'moved-notes.txt')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(8)
    expect(await selectedTitles(page)).toEqual(['moved-notes.txt'])
    await expect(toast(page, 'Moved 1 item')).toBeVisible()

    // Source no longer has either the old or the new name.
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(12)
    await expect(fileRow(page, 'backup-notes.txt')).toHaveCount(0)
    await expect(fileRow(page, 'moved-notes.txt')).toHaveCount(0)

    // Cut a folder, then delete it: the clipboard is cleared and Paste is disabled.
    await fileRow(page, 'Podcasts').click()
    await page.keyboard.press(`${MOD}+x`)
    await expect(fileRow(page, 'Podcasts')).toHaveClass(/\bis-cut\b/)
    await page.keyboard.press('Delete')
    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete “Podcasts”?' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete item' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(fileRow(page, 'Podcasts')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(11)
    expect(await selectedTitles(page)).toEqual([])
    const pasteBtn = actionButton(page, 'Paste')
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /Copy or cut items first \((Ctrl|⌘)\+V\)/)
    await expect(page.locator('.row-cut')).toHaveCount(0)
  })

  test('renaming a cut folder keeps clipboard and source paths consistent for nested navigation', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'Alarms').click()
    await page.keyboard.press(`${MOD}+x`)
    await page.keyboard.press('F2')
    const input = page.getByRole('textbox', { name: 'New name' })
    await page.keyboard.type('AlarmsQA')
    await input.press('Enter')

    await expect(fileRow(page, 'AlarmsQA')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(fileRow(page, 'AlarmsQA')).toHaveClass(/\bis-cut\b/)
    expect(await selectedTitles(page)).toEqual(['AlarmsQA'])
    await expect(selectionStrip(page)).toContainText('Cut pending — paste to move it')
    await page.keyboard.press('Escape') // drop selection, keep the cut pending

    // Entering the renamed cut folder blocks pasting it into itself.
    await openFolder(page, 'AlarmsQA')
    expect(await rowTitles(page)).toEqual(['backup-alarm.mp3', 'morning-alarm.mp3', 'weekday-wake.ogg'])
    const pasteBtn = actionButton(page, 'Paste')
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /A folder can’t be pasted inside itself \((Ctrl|⌘)\+V\)/)

    // Its source folder is still Internal storage, so pasting there stays blocked...
    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /These items were cut from this folder \((Ctrl|⌘)\+V\)/)

    // ...but another folder accepts the moved, renamed folder.
    await openFolder(page, 'Android')
    await expect(rows(page)).toHaveCount(2)
    await expect(pasteBtn).toBeEnabled()
    await pasteBtn.click()
    await expect(fileRow(page, 'AlarmsQA')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(3)
    expect(await selectedTitles(page)).toEqual(['AlarmsQA'])
    await expect(toast(page, 'Moved 1 item')).toBeVisible()
    await expect(toast(page, 'Into Android')).toBeVisible()

    await openFolder(page, 'AlarmsQA')
    expect(await rowTitles(page)).toEqual(['backup-alarm.mp3', 'morning-alarm.mp3', 'weekday-wake.ogg'])
  })
})
