import {
  MOD,
  expect,
  fileRow,
  modal,
  openRoot,
  test,
  toast,
} from './helpers'

test.describe('Text editor', () => {
  test('opens a text file, marks unsaved changes, saves with Ctrl+S and shows the saved content on reopen', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').dblclick()
    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'travel-checklist.md' })).toBeVisible()
    const textarea = dialog.getByRole('textbox', { name: 'Contents of travel-checklist.md' })
    await expect(textarea).toBeVisible()
    await expect(textarea).toBeFocused()

    const stateChip = dialog.locator('.editor-state')
    const saveBtn = dialog.getByRole('button', { name: /^Save/ })
    await expect(stateChip).toHaveText('No changes')
    await expect(saveBtn).toBeDisabled()
    await expect(dialog.locator('.modal__subtitle')).toContainText('/sdcard/travel-checklist.md')
    await expect(dialog.locator('.modal__subtitle')).toContainText('1.09 KB')

    const original = await textarea.inputValue()
    expect(original.startsWith('# Travel checklist — Lisbon trip')).toBe(true)
    const originalLines = original.split('\n').length
    const footer = dialog.locator('.editor-foot__info')
    await expect(footer).toContainText(`${originalLines} lines`)
    await expect(footer).toContainText(`${original.length.toLocaleString('en-US')} chars`)

    // Edit the end of the document.
    await textarea.click()
    await page.keyboard.press(`${MOD}+End`)
    await page.keyboard.insertText('\n- [ ] QA added item')
    const edited = await textarea.inputValue()
    expect(edited).toBe(`${original}\n- [ ] QA added item`)

    await expect(stateChip).toHaveText('Unsaved changes')
    await expect(saveBtn).toBeEnabled()
    await expect(footer).toContainText(`${originalLines + 1} lines`)
    await expect(footer).toContainText(`${edited.length.toLocaleString('en-US')} chars`)

    // Ctrl/Cmd+S saves without closing the editor.
    await page.keyboard.press(`${MOD}+s`)
    await expect(stateChip).toHaveText('Saved')
    await expect(saveBtn).toBeDisabled()
    await expect(toast(page, 'File saved')).toBeVisible()
    await expect(toast(page, '“travel-checklist.md” was written to the device.')).toBeVisible()
    await expect(footer).toContainText(`${edited.length.toLocaleString('en-US')} chars`)
    await expect(dialog).toBeVisible()

    // Close and confirm the file listing picked up the new size.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const rowSize = fileRow(page, 'travel-checklist.md').locator('.row-size')
    await expect(rowSize).not.toHaveText('1.09 KB')
    await expect(rowSize).toHaveText(/^1\.1\d KB$/)

    // Reopen: the saved content is loaded from the device and the editor is clean.
    await fileRow(page, 'travel-checklist.md').dblclick()
    await expect(dialog.getByRole('heading', { name: 'travel-checklist.md' })).toBeVisible()
    await expect(textarea).toHaveValue(edited)
    await expect(stateChip).toHaveText('No changes')
    await expect(saveBtn).toBeDisabled()

    // Closing with no unsaved changes happens immediately via Escape.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.discard-overlay')).toHaveCount(0)
  })

  test('guards unsaved changes with a keyboard-trapped overlay and discards only when asked', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'backup-notes.txt').dblclick()
    const dialog = modal(page)
    const textarea = dialog.getByRole('textbox', { name: 'Contents of backup-notes.txt' })
    await expect(textarea).toBeVisible()
    await expect(textarea).toBeFocused()
    const stateChip = dialog.locator('.editor-state')
    const original = await textarea.inputValue()
    expect(original.endsWith('Keep at least 15 GB free so system updates can install.\n')).toBe(true)

    // Unsaved edit.
    await textarea.click()
    await page.keyboard.press(`${MOD}+End`)
    await page.keyboard.insertText('DRAFT-QA')
    await expect(stateChip).toHaveText('Unsaved changes')
    const edited = await textarea.inputValue()
    expect(edited.endsWith('DRAFT-QA')).toBe(true)

    // Escape on a dirty editor opens the discard alertdialog instead of closing.
    await page.keyboard.press('Escape')
    const overlay = page.locator('.discard-overlay')
    const card = overlay.getByRole('alertdialog')
    await expect(card).toBeVisible()
    await expect(overlay).toHaveCount(1)
    await expect(card.getByRole('heading', { name: 'Discard unsaved changes?' })).toBeVisible()
    await expect(card).toContainText('Your edits to “backup-notes.txt” haven’t been saved. If you close the editor now, they’ll be lost.')
    await expect(card.getByRole('button', { name: 'Keep editing' })).toBeFocused()
    await expect(dialog).toBeVisible()

    // Focus is trapped between the two choices.
    await page.keyboard.press('Tab')
    await expect(card.getByRole('button', { name: 'Discard & close' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(card.getByRole('button', { name: 'Keep editing' })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(card.getByRole('button', { name: 'Discard & close' })).toBeFocused()

    // Escape dismisses only the overlay and returns focus to the editor with edits intact.
    await page.keyboard.press('Escape')
    await expect(overlay).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(textarea).toBeFocused()
    await expect(textarea).toHaveValue(edited)
    await expect(stateChip).toHaveText('Unsaved changes')

    // Footer Close → Keep editing keeps the editor and the draft.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Keep editing' }).click()
    await expect(overlay).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(textarea).toHaveValue(edited)
    await expect(textarea).toBeFocused()

    // Header X also triggers the guard; choosing Discard closes everything without saving.
    await dialog.getByRole('button', { name: 'Close dialog' }).click()
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Discard & close' }).click()
    await expect(overlay).toHaveCount(0)
    await expect(dialog).toHaveCount(0)

    // Reopening shows the original content on the device (the draft was never written).
    await fileRow(page, 'backup-notes.txt').dblclick()
    await expect(textarea).toBeVisible()
    await expect(textarea).toHaveValue(original)
    await expect(stateChip).toHaveText('No changes')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('a file larger than 2 MB shows a graceful error state with retry, close and download fallback', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'logcat-2026-12-22.txt').dblclick()
    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'logcat-2026-12-22.txt' })).toBeVisible()
    const errorState = dialog.locator('.state-view--compact')
    await expect(errorState).toBeVisible()
    await expect(dialog.locator('.editor-state')).toHaveText('Unavailable')
    await expect(errorState.getByRole('heading', { name: 'Couldn’t open this file' })).toBeVisible()
    await expect(errorState).toContainText('"logcat-2026-12-22.txt" is too large to open in the editor (max 2 MB).')
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await expect(dialog.locator('.editor-foot__info')).toContainText('File not loaded')
    await expect(dialog.locator('.modal__subtitle')).toContainText('2.4 MB')

    // Retry re-runs the load and lands back on the same friendly error (no hang).
    await errorState.getByRole('button', { name: 'Try again' }).click()
    await expect(errorState).toBeVisible()
    await expect(errorState).toContainText('too large to open in the editor (max 2 MB)')

    // Close dismisses the editor.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    // Reopen and use the Download fallback: it hands the file to the Download dialog.
    await fileRow(page, 'logcat-2026-12-22.txt').dblclick()
    await expect(errorState).toBeVisible()
    await errorState.getByRole('button', { name: 'Download instead' }).click()

    const downloadDialog = modal(page)
    await expect(downloadDialog.getByRole('heading', { name: 'Download to this PC' })).toBeVisible()
    await expect(downloadDialog.getByRole('list', { name: 'Items to download' })).toContainText('logcat-2026-12-22.txt')
    await expect(downloadDialog.locator('.dl-summary__total')).toHaveText('1 item · 2.4 MB')
    await expect(downloadDialog.getByRole('button', { name: 'Download 1 item' })).toBeVisible()
    await expect(page.locator('#download-destination')).toHaveValue('/home/demo/Downloads')

    // Nothing was downloaded yet; Cancel leaves the workspace untouched.
    await downloadDialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('.transfers')).toHaveCount(0)
    await expect(page.locator('.speed-pill')).toHaveCount(0)
    await expect(page.locator('.toast').filter({ hasText: 'Download started' })).toHaveCount(0)
  })
})
