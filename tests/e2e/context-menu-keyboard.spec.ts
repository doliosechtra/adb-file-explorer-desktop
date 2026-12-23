import {
  MOD,
  crumbs,
  expect,
  fileRow,
  folderTitle,
  modal,
  openBlankMenu,
  openFolder,
  openQuick,
  openRoot,
  openRowMenu,
  rows,
  rowTitles,
  searchBox,
  selectedTitles,
  selectionStrip,
  test,
  toast,
  waitForFolder,
  waitForFolderSizes,
} from './helpers'

test.describe('Context menu and keyboard shortcuts', () => {
  test('row context menu selects the target, lists actions, supports keyboard navigation and runs actions', async ({ page }) => {
    await openRoot(page)

    // Right-clicking an unselected row selects it and opens its menu.
    await openRowMenu(page, 'DCIM')
    const menu = page.getByRole('menu')
    await expect(menu).toHaveAttribute('aria-label', 'Actions for DCIM')
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await expect(selectionStrip(page)).toContainText('1 selected')
    await expect(menu.getByRole('menuitem')).toHaveCount(8)
    for (const name of [/^Open/, /^Download/, /^Copy/, /^Cut/, /^Rename/, /^Properties/, /^Delete/]) {
      await expect(menu.getByRole('menuitem', { name })).toBeEnabled()
    }
    const pasteInto = menu.getByRole('menuitem', { name: /^Paste into folder/ })
    await expect(pasteInto).toBeDisabled()
    await expect(pasteInto).toHaveAttribute('title', 'Copy or cut items first')

    // Focus starts on the first enabled item and arrow keys move through the menu.
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.startsWith('Open') ?? false)).toBe(true)
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.startsWith('Download') ?? false)).toBe(true)
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.startsWith('Open') ?? false)).toBe(true)

    // Escape closes the menu without changing the selection.
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    expect(await selectedTitles(page)).toEqual(['DCIM'])

    // Multi-selection: the menu adapts labels and omits single-item actions.
    await page.keyboard.press('Escape') // clear the DCIM selection
    await fileRow(page, 'Documents').click()
    await fileRow(page, 'Music').click({ modifiers: ['ControlOrMeta'] })
    await openRowMenu(page, 'Documents')
    await expect(menu).toHaveAttribute('aria-label', 'Actions for Documents')
    await expect(menu.getByRole('menuitem')).toHaveCount(5)
    await expect(menu.getByRole('menuitem', { name: /^Download 2 items/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /^Copy 2 items/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /^Cut 2 items/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /^Delete 2 items/ })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /^Open/ })).toHaveCount(0)
    await expect(menu.getByRole('menuitem', { name: /^Rename/ })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Rename action from the context menu opens the inline editor.
    await fileRow(page, 'Documents').click()
    await openRowMenu(page, 'Documents')
    await menu.getByRole('menuitem', { name: /^Rename/ }).click()
    await expect(menu).toHaveCount(0)
    const input = page.getByRole('textbox', { name: 'New name' })
    await expect(input).toHaveValue('Documents')
    await page.keyboard.type('Docs')
    await input.press('Enter')
    await expect(fileRow(page, 'Docs')).toBeVisible()
    await waitForFolderSizes(page)
    expect(await selectedTitles(page)).toEqual(['Docs'])
    await expect(toast(page, '“Documents” → “Docs”')).toBeVisible()

    // Open action from the context menu navigates into the folder.
    await page.keyboard.press('Escape')
    await openRowMenu(page, 'DCIM')
    await menu.getByRole('menuitem', { name: /^Open/ }).click()
    await waitForFolder(page, 'DCIM')
    await expect(menu).toHaveCount(0)
    await expect(folderTitle(page)).toHaveText('DCIM')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'DCIM'])
  })

  test('background context menu offers paste, new folder, refresh, select all and folder properties and stays in the viewport', async ({ page }) => {
    await openRoot(page)

    // Put an item on the clipboard, then open a small folder so blank space is reachable.
    await fileRow(page, 'travel-checklist.md').click()
    await page.keyboard.press(`${MOD}+c`)
    await expect(toast(page, 'Copied 1 item')).toBeVisible()
    await openFolder(page, 'Android')
    await expect(rows(page)).toHaveCount(2)

    await openBlankMenu(page)
    const menu = page.getByRole('menu')
    await expect(menu).toHaveAttribute('aria-label', 'Actions for Android')
    await expect(menu.getByRole('menuitem')).toHaveCount(5)
    await expect(menu.getByRole('menuitem', { name: /^New folder/ })).toBeEnabled()
    await expect(menu.getByRole('menuitem', { name: /^Refresh/ })).toBeEnabled()
    await expect(menu.getByRole('menuitem', { name: /^Select all/ })).toBeEnabled()
    await expect(menu.getByRole('menuitem', { name: /^Folder properties/ })).toBeEnabled()
    const paste = menu.getByRole('menuitem', { name: /^Paste/ })
    await expect(paste).toBeEnabled()
    await expect(paste).not.toHaveAttribute('title')

    // The menu is clamped inside the viewport using its layout size, keeping 8px padding.
    const viewport = page.viewportSize()
    if (!viewport) throw new Error('expected a fixed viewport')
    const box = await menu.boundingBox()
    if (!box) throw new Error('context menu has no bounding box')
    expect(box.x).toBeGreaterThanOrEqual(8)
    expect(box.y).toBeGreaterThanOrEqual(8)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 8 + 0.5)
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 8 + 0.5)

    // New folder action.
    await menu.getByRole('menuitem', { name: /^New folder/ }).click()
    await expect(menu).toHaveCount(0)
    const newFolderDialog = modal(page)
    await expect(newFolderDialog.getByRole('heading', { name: 'New folder' })).toBeVisible()
    await expect(newFolderDialog.locator('.modal__path')).toHaveText('Android')
    await newFolderDialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(newFolderDialog).toHaveCount(0)

    // Refresh action keeps the listing intact.
    await openBlankMenu(page)
    await menu.getByRole('menuitem', { name: /^Refresh/ }).click()
    await expect(menu).toHaveCount(0)
    await expect(page.locator('.listing-card')).not.toHaveAttribute('aria-busy', 'true')
    await expect(rows(page)).toHaveCount(2)

    // Select all action.
    await openBlankMenu(page)
    await menu.getByRole('menuitem', { name: /^Select all/ }).click()
    await expect(menu).toHaveCount(0)
    expect((await selectedTitles(page)).sort()).toEqual(['data', 'obb'])
    await expect(selectionStrip(page)).toContainText('2 selected')
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])

    // Folder properties opens/keeps the inspector visible.
    await openBlankMenu(page)
    await menu.getByRole('menuitem', { name: /^Folder properties/ }).click()
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible()

    // Paste into the current folder (Android) at the end of the list.
    await openBlankMenu(page)
    await menu.getByRole('menuitem', { name: /^Paste/ }).click()
    await expect(menu).toHaveCount(0)
    await expect(fileRow(page, 'travel-checklist.md')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(3)
    expect(await selectedTitles(page)).toEqual(['travel-checklist.md'])
    await expect(toast(page, 'Pasted 1 item')).toBeVisible()
    await expect(toast(page, 'Into Android')).toBeVisible()

    // Paste into a folder via the row context menu.
    await openRowMenu(page, 'data')
    await expect(menu).toHaveAttribute('aria-label', 'Actions for data')
    const pasteInto = menu.getByRole('menuitem', { name: /^Paste into folder/ })
    await expect(pasteInto).toBeEnabled()
    await pasteInto.click()
    await expect(menu).toHaveCount(0)
    await expect(toast(page, 'Pasted 1 item')).toBeVisible()
    await expect(toast(page, 'Into data')).toBeVisible()
    await expect(rows(page)).toHaveCount(3)

    await openFolder(page, 'data')
    expect(await rowTitles(page)).toEqual(['com.android.chrome', 'com.example.notes', 'travel-checklist.md'])
  })

  test('keyboard shortcuts drive copy, paste, cut, rename, search, selection and delete', async ({ page }) => {
    await openRoot(page)

    // Ctrl/Cmd+A selects everything; Escape clears.
    await page.locator('.folder-head__title').click()
    await page.keyboard.press(`${MOD}+a`)
    await expect(page.locator('[data-row][aria-selected="true"]')).toHaveCount(13)
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])

    // Copy + paste in place, then cut + move to Download via keyboard only.
    await fileRow(page, 'backup-notes.txt').click()
    await page.keyboard.press(`${MOD}+c`)
    await expect(toast(page, 'Copied 1 item')).toBeVisible()
    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'backup-notes (1).txt')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(14)
    expect(await selectedTitles(page)).toEqual(['backup-notes (1).txt'])

    await page.keyboard.press(`${MOD}+x`)
    await expect(toast(page, 'Cut 1 item')).toBeVisible()
    await expect(fileRow(page, 'backup-notes (1).txt')).toHaveClass(/\bis-cut\b/)
    await openQuick(page, 'Download')
    await expect(rows(page)).toHaveCount(7)
    await page.keyboard.press(`${MOD}+v`)
    await expect(fileRow(page, 'backup-notes (1).txt')).toBeVisible()
    await waitForFolderSizes(page)
    await expect(rows(page)).toHaveCount(8)
    expect(await selectedTitles(page)).toEqual(['backup-notes (1).txt'])
    await expect(toast(page, 'Moved 1 item')).toBeVisible()

    await openQuick(page, 'Internal storage', 'Internal storage')
    await expect(rows(page)).toHaveCount(13)
    await expect(fileRow(page, 'backup-notes (1).txt')).toHaveCount(0)

    // F2 opens inline rename; Escape cancels.
    await fileRow(page, 'backup-notes.txt').click()
    await page.keyboard.press('F2')
    const input = page.getByRole('textbox', { name: 'New name' })
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('backup-notes.txt')
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)

    // "/" focuses search, Escape clears then blurs.
    await page.keyboard.press('/')
    const search = searchBox(page)
    await expect(search).toBeFocused()
    await page.keyboard.type('backup')
    await expect(rows(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(search).toHaveValue('')
    await expect(search).toBeFocused()
    await expect(rows(page)).toHaveCount(13)
    await page.keyboard.press('Escape')
    await expect(search).not.toBeFocused()

    // Delete and Backspace open the confirmation; Escape/Cancel dismiss it without deleting.
    await fileRow(page, 'backup-notes.txt').click()
    await fileRow(page, 'Alarms').click({ modifiers: ['ControlOrMeta'] })
    expect((await selectedTitles(page)).sort()).toEqual(['Alarms', 'backup-notes.txt'])
    await page.keyboard.press('Delete')
    let dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete 2 items?' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)
    expect((await selectedTitles(page)).sort()).toEqual(['Alarms', 'backup-notes.txt'])

    await page.keyboard.press('Backspace')
    dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete 2 items?' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)

    // Enter opens the single selected folder.
    await fileRow(page, 'DCIM').click()
    await page.keyboard.press('Enter')
    await waitForFolder(page, 'DCIM')
    await expect(folderTitle(page)).toHaveText('DCIM')
    expect(await selectedTitles(page)).toEqual([])
  })
})
