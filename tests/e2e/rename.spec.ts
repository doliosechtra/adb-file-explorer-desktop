import {
  actionButton,
  expect,
  fileRow,
  folderTitle,
  modal,
  openFolder,
  openRoot,
  rows,
  rowTitles,
  selectionButton,
  selectedTitles,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

test.describe('Rename', () => {
  test('F2 inline rename selects the base name, commits with Enter, follows selection and supports Escape and blur', async ({ page }) => {
    await openRoot(page)

    // --- File rename: only the base name is selected so the extension is preserved.
    await fileRow(page, 'backup-notes.txt').click()
    await page.keyboard.press('F2')
    const input = page.getByRole('textbox', { name: 'New name' })
    await expect(input).toBeVisible()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('backup-notes.txt')
    expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 12])

    await page.keyboard.type('qa-notes')
    await expect(input).toHaveValue('qa-notes.txt')
    await page.keyboard.press('Enter')

    await expect(input).toHaveCount(0)
    await expect(fileRow(page, 'qa-notes.txt')).toBeVisible()
    await expect(fileRow(page, 'backup-notes.txt')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['qa-notes.txt'])
    await expect(fileRow(page, 'qa-notes.txt')).toHaveAttribute('aria-selected', 'true')
    await expect(fileRow(page, 'qa-notes.txt').locator('.row-size')).toHaveText('1.16 KB')
    await expect(toast(page, 'Renamed')).toBeVisible()
    await expect(toast(page, '“backup-notes.txt” → “qa-notes.txt”')).toBeVisible()
    await expect(page.locator('.inspector-dock .path-box')).toHaveText('/sdcard/qa-notes.txt')

    // --- Escape cancels and leaves the original name and selection intact.
    await page.keyboard.press('F2')
    await expect(input).toHaveValue('qa-notes.txt')
    await input.fill('should-not-save.txt')
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(fileRow(page, 'qa-notes.txt')).toBeVisible()
    await expect(fileRow(page, 'should-not-save.txt')).toHaveCount(0)
    expect(await selectedTitles(page)).toEqual(['qa-notes.txt'])

    // --- Blur commits a valid change and moves the selection to the new path.
    await page.keyboard.press('F2')
    await input.fill('qa-renamed.txt')
    await folderTitle(page).click()
    await expect(input).toHaveCount(0)
    await expect(fileRow(page, 'qa-renamed.txt')).toBeVisible()
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['qa-renamed.txt'])
    await expect(toast(page, '“qa-notes.txt” → “qa-renamed.txt”')).toBeVisible()

    // --- Folder rename selects the whole name and works the same way.
    await page.keyboard.press('Escape')
    await fileRow(page, 'Music').click()
    await page.keyboard.press('F2')
    await expect(input).toHaveValue('Music')
    expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 5])
    await page.keyboard.type('Audio')
    await page.keyboard.press('Enter')
    await expect(fileRow(page, 'Audio')).toBeVisible()
    await expect(fileRow(page, 'Music')).toHaveCount(0)
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['Audio'])
    await expect(page.locator('.inspector-dock .path-box')).toHaveText('/sdcard/Audio')

    // --- F2 with a multi-selection does nothing; the toolbar Rename button is disabled.
    await fileRow(page, 'Alarms').click({ modifiers: ['ControlOrMeta'] })
    expect((await selectedTitles(page)).sort()).toEqual(['Alarms', 'Audio'])
    await expect(selectionButton(page, 'Rename selection')).toBeDisabled()
    await page.keyboard.press('F2')
    await expect(input).toHaveCount(0)
    expect(await rowTitles(page)).toHaveLength(13)
  })

  test('rejects duplicate, empty and invalid names inline and surfaces backend protection errors', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').click()
    await page.keyboard.press('F2')
    const input = page.getByRole('textbox', { name: 'New name' })
    const error = page.locator('.rename-error')

    // Duplicate existing name.
    await input.fill('backup-notes.txt')
    await input.press('Enter')
    await expect(error).toHaveText('“backup-notes.txt” already exists here.')
    await expect(error).toHaveAttribute('role', 'alert')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toBeFocused()
    await expect(page.locator('.file-row.is-renaming')).toHaveCount(1)
    await expect(rows(page)).toHaveCount(13)
    await expect(fileRow(page, 'backup-notes.txt')).toBeVisible()
    await expect(modal(page)).toHaveCount(0)

    // Trailing whitespace is trimmed before comparing.
    await input.fill('backup-notes.txt   ')
    await input.press('Enter')
    await expect(error).toHaveText('“backup-notes.txt” already exists here.')

    // Empty name.
    await input.fill('   ')
    await input.press('Enter')
    await expect(error).toHaveText('Enter a name.')

    // Slash is not allowed.
    await input.fill('bad/name.md')
    await input.press('Enter')
    await expect(error).toHaveText('Names can’t contain “/”.')
    await expect(input).toHaveAttribute('aria-invalid', 'true')

    // Typing clears the inline error.
    await input.fill('backup-notes2.txt')
    await expect(error).toHaveCount(0)
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')

    // Escape cancels from an error state and keeps the original row.
    await input.fill('backup-notes.txt')
    await input.press('Enter')
    await expect(error).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(fileRow(page, 'travel-checklist.md')).toBeVisible()
    expect(await selectedTitles(page)).toEqual(['travel-checklist.md'])
    await expect(fileRow(page, 'travel-checklist.md').locator('.row-name__text')).toHaveText('travel-checklist.md')

    // Backend rejection (protected folder): inline error + error toast, still editable/cancellable.
    await openFolder(page, 'Android')
    await expect(rows(page)).toHaveCount(2)
    await fileRow(page, 'obb').click()
    await page.keyboard.press('F2')
    await input.fill('obb-renamed')
    await input.press('Enter')
    await expect(error).toHaveText(/is protected and can.t be renamed/)
    await expect(toast(page, 'Rename failed')).toBeVisible()
    await expect(page.locator('.file-row.is-renaming')).toHaveCount(1)
    await expect(input).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)
    await expect(fileRow(page, 'obb')).toBeVisible()
    expect(await selectedTitles(page)).toEqual(['obb'])
  })
})
