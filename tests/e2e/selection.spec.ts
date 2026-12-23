import {
  MOD,
  actionButton,
  dockedInspector,
  expect,
  fileRow,
  modal,
  openRoot,
  rows,
  searchBox,
  selectedTitles,
  selectionButton,
  selectionStrip,
  statusBar,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

test.describe('Selection and toolbar', () => {
  test('click, Ctrl-click, Shift-click and clear selection keep strip, status bar, toolbar and inspector in sync', async ({ page }) => {
    await openRoot(page)

    const copyBtn = selectionButton(page, 'Copy selection')
    const cutBtn = selectionButton(page, 'Cut selection')
    const renameBtn = selectionButton(page, 'Rename selection')
    const deleteBtn = selectionButton(page, 'Delete selection')
    const pasteBtn = actionButton(page, 'Paste')
    const downloadBtn = actionButton(page, 'Download')
    const newFolderBtn = actionButton(page, 'New folder')

    // Nothing selected: only non-selection actions are available.
    await expect(copyBtn).toBeDisabled()
    await expect(cutBtn).toBeDisabled()
    await expect(renameBtn).toBeDisabled()
    await expect(deleteBtn).toBeDisabled()
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /Copy or cut items first/)
    await expect(downloadBtn).toBeEnabled()
    await expect(newFolderBtn).toBeEnabled()
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(page.locator('.hint-strip')).toBeVisible()
    await expect(statusBar(page)).toContainText('No selection')

    // Single click selects a folder and enables every selection action.
    await fileRow(page, 'Documents').click()
    await expect(fileRow(page, 'Documents')).toHaveAttribute('aria-selected', 'true')
    expect(await selectedTitles(page)).toEqual(['Documents'])
    await expect(selectionStrip(page)).toContainText('1 selected')
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('4.22 MB')
    await expect(statusBar(page)).toContainText('1 selected · 4.22 MB')
    await expect(page.locator('.hint-strip')).toHaveCount(0)
    await expect(copyBtn).toBeEnabled()
    await expect(cutBtn).toBeEnabled()
    await expect(renameBtn).toBeEnabled()
    await expect(deleteBtn).toBeEnabled()
    await expect(pasteBtn).toBeDisabled()

    // Docked inspector shows the single-item view with details.
    const inspector = dockedInspector(page)
    await expect(inspector.locator('.inspector__context')).toHaveText('Selected item')
    await expect(inspector.locator('.path-box')).toHaveText('/sdcard/Documents')
    await expect(inspector.locator('.insp-hero__chips')).toContainText('Folder')
    await expect(inspector.locator('.insp-strong')).toHaveText('4.22 MB')
    await expect(inspector).toContainText('11 files · 1 folder')
    await expect(inspector).toContainText('rwxrwx---')
    await expect(inspector.getByRole('button', { name: 'Download to PC' })).toBeEnabled()
    await expect(inspector.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
    await expect(inspector.getByRole('button', { name: 'Rename', exact: true })).toBeVisible()
    await expect(inspector.getByRole('button', { name: 'Delete', exact: true })).toBeVisible()

    // Ctrl-click adds a second folder: Rename is disabled, multi-select inspector appears.
    await fileRow(page, 'Music').click({ modifiers: ['ControlOrMeta'] })
    expect(await selectedTitles(page)).toEqual(['Documents', 'Music'])
    await expect(selectionStrip(page)).toContainText('2 selected')
    const combined = (await selectionStrip(page).locator('.selection-strip__size').innerText()).trim()
    expect(combined).toMatch(/^\d+(\.\d+)? (KB|MB|GB)$/)
    expect(combined).toBe('76.2 MB')
    await expect(statusBar(page)).toContainText(`2 selected · ${combined}`)
    await expect(copyBtn).toBeEnabled()
    await expect(cutBtn).toBeEnabled()
    await expect(deleteBtn).toBeEnabled()
    await expect(renameBtn).toBeDisabled()

    await expect(inspector.locator('.inspector__context')).toHaveText('2 selected')
    await expect(inspector.locator('.insp-hero__name')).toHaveText('2 items selected')
    await expect(inspector.locator('.insp-size-hero__value')).toHaveText(combined)
    await expect(inspector.locator('.breakdown')).toContainText('2 Folders')
    await expect(inspector.locator('.insp-preview')).toContainText('Documents')
    await expect(inspector.locator('.insp-preview')).toContainText('Music')
    await expect(inspector.getByRole('button', { name: 'Download 2 items' })).toBeEnabled()
    await expect(inspector.getByRole('button', { name: 'Clear', exact: true })).toBeVisible()

    // Clearing selection through the strip restores the idle state.
    await selectionStrip(page).getByRole('button', { name: 'Clear selection' }).click()
    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(page.locator('.hint-strip')).toBeVisible()
    await expect(statusBar(page)).toContainText('No selection')
    await expect(copyBtn).toBeDisabled()
    await expect(renameBtn).toBeDisabled()
    await expect(deleteBtn).toBeDisabled()
    await expect(inspector.locator('.inspector__context')).toHaveText('Current folder')

    // Shift-click selects an inclusive range from the anchor.
    await fileRow(page, 'Alarms').click()
    await fileRow(page, 'DCIM').click({ modifiers: ['Shift'] })
    expect(await selectedTitles(page)).toEqual(['Alarms', 'Android', 'DCIM'])
    await expect(selectionStrip(page)).toContainText('3 selected')
    await expect(statusBar(page)).toContainText('3 selected · ')
    await expect(renameBtn).toBeDisabled()
    await expect(deleteBtn).toBeEnabled()
    await expect(dockedInspector(page).locator('.inspector__context')).toHaveText('3 selected')
    await expect(dockedInspector(page).locator('.insp-hero__name')).toHaveText('3 items selected')

    // A plain click replaces the range with a single row.
    await fileRow(page, 'Pictures').click()
    expect(await selectedTitles(page)).toEqual(['Pictures'])
    await expect(renameBtn).toBeEnabled()

    // Escape clears the selection when nothing else needs dismissing.
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(rows(page)).toHaveCount(13)
  })

  test('select-all checkbox supports checked, indeterminate and clear states plus keyboard shortcuts', async ({ page }) => {
    await openRoot(page)
    await waitForFolderSizes(page)

    const selectAll = page.getByRole('checkbox', { name: 'Select all shown items' })
    await expect(selectAll).not.toBeChecked()
    expect(await selectAll.evaluate((element: HTMLInputElement) => element.indeterminate)).toBe(false)

    // Select all shown items.
    await selectAll.click()
    await expect(selectAll).toBeChecked()
    expect(await selectAll.evaluate((element: HTMLInputElement) => element.indeterminate)).toBe(false)
    await expect(page.locator('[data-row][aria-selected="true"]')).toHaveCount(13)
    await expect(selectionStrip(page)).toContainText('13 selected')
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('483 MB')
    await expect(statusBar(page)).toContainText('13 selected · 483 MB')
    expect(await selectedTitles(page)).toEqual([
      'Alarms',
      'Android',
      'DCIM',
      'Documents',
      'Download',
      'Movies',
      'Music',
      'Pictures',
      'Podcasts',
      '.nomedia',
      'backup-notes.txt',
      'logcat-2026-12-22.txt',
      'travel-checklist.md',
    ])

    // Unchecking one row makes the header checkbox indeterminate.
    await page.getByRole('checkbox', { name: 'Select .nomedia' }).click()
    expect(await selectedTitles(page)).not.toContain('.nomedia')
    expect(await selectedTitles(page)).toHaveLength(12)
    await expect(selectAll).not.toBeChecked()
    expect(await selectAll.evaluate((element: HTMLInputElement) => element.indeterminate)).toBe(true)
    await expect(selectionStrip(page)).toContainText('12 selected')

    // Clicking the indeterminate header checkbox selects everything again.
    await selectAll.click()
    await expect(selectAll).toBeChecked()
    expect(await selectAll.evaluate((element: HTMLInputElement) => element.indeterminate)).toBe(false)
    expect(await selectedTitles(page)).toHaveLength(13)

    // Clicking it again while fully selected clears everything.
    await selectAll.click()
    await expect(selectAll).not.toBeChecked()
    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)

    // Row checkboxes toggle individual items too.
    await page.getByRole('checkbox', { name: 'Select DCIM' }).click()
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await page.getByRole('checkbox', { name: 'Select Music' }).click()
    expect(await selectedTitles(page)).toEqual(['DCIM', 'Music'])
    await page.getByRole('checkbox', { name: 'Select DCIM' }).click()
    expect(await selectedTitles(page)).toEqual(['Music'])
    await page.getByRole('checkbox', { name: 'Select Music' }).click()
    expect(await selectedTitles(page)).toEqual([])

    // Ctrl/Cmd+A selects every shown item; Escape clears it.
    await fileRow(page, 'Alarms').click()
    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toHaveLength(13)
    await expect(selectionStrip(page)).toContainText('13 selected')
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])
  })

  test('single editable file selection shows size, exact bytes and editable details in the inspector', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').click()
    await expect(fileRow(page, 'travel-checklist.md')).toHaveAttribute('aria-selected', 'true')
    await expect(selectionButton(page, 'Rename selection')).toBeEnabled()
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('1.09 KB')
    await expect(statusBar(page)).toContainText('1 selected · 1.09 KB')

    const inspector = dockedInspector(page)
    await expect(inspector.locator('.inspector__context')).toHaveText('Selected item')
    await expect(inspector.locator('.path-box')).toHaveText('/sdcard/travel-checklist.md')
    await expect(inspector.locator('.insp-hero__chips')).toContainText('MD text')
    await expect(inspector.locator('.insp-hero__chips')).toContainText('Editable')
    await expect(inspector.locator('.insp-strong')).toHaveText('1.09 KB')
    await expect(inspector.locator('.insp-sub').first()).toHaveText(/1,1\d\d bytes/)
    await expect(inspector).toContainText('rw-rw----')
    await expect(inspector).toContainText('root · everybody')
    await expect(inspector.getByRole('button', { name: 'Edit' })).toBeVisible()
    await expect(inspector.getByRole('button', { name: 'Rename', exact: true })).toBeVisible()
  })

  test('changing the search query prunes hidden selections, keeps visible ones and never resurrects pruned rows', async ({ page }) => {
    await openRoot(page)
    const search = searchBox(page)
    const title = page.locator('.folder-head__title')

    // A selected item that gets filtered out is pruned: no strip, no ghost selection.
    await fileRow(page, 'Alarms').click()
    await expect(selectionStrip(page)).toContainText('1 selected')
    await search.fill('DCIM')
    await expect(rows(page)).toHaveCount(1)
    expect(await selectedTitles(page)).toEqual([])
    await expect(selectionStrip(page)).toHaveCount(0)
    await expect(statusBar(page)).toContainText('No selection')

    // Delete does nothing when the selection was pruned away.
    await title.click() // move focus out of the search field
    await page.keyboard.press('Delete')
    await expect(modal(page)).toHaveCount(0)
    await expect(rows(page)).toHaveCount(1)

    // Ctrl+A selects only what the filter shows, and Delete lists just that item.
    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await expect(selectionStrip(page)).toContainText('1 selected')
    await page.keyboard.press('Delete')
    let dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Delete “DCIM”?' })).toBeVisible()
    const deleteList = dialog.getByRole('list', { name: 'Items to delete' })
    await expect(deleteList.locator('li')).toHaveCount(1)
    await expect(deleteList).toContainText('DCIM')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    // Clearing the query does not resurrect the pruned Alarms selection.
    await search.fill('')
    await expect(rows(page)).toHaveCount(13)
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await expect(selectionStrip(page)).toContainText('1 selected')

    // Selection survives a filter that keeps the selected item...
    await fileRow(page, 'Alarms').click()
    expect(await selectedTitles(page)).toEqual(['Alarms'])
    await search.fill('ala')
    await expect(rows(page)).toHaveCount(1)
    expect(await selectedTitles(page)).toEqual(['Alarms'])
    await expect(selectionStrip(page)).toContainText('1 selected')

    // ...while a multi-selection is pruned down to only the matching item.
    await search.fill('')
    await expect(rows(page)).toHaveCount(13)
    await fileRow(page, 'DCIM').click({ modifiers: ['ControlOrMeta'] })
    expect(await selectedTitles(page)).toEqual(['Alarms', 'DCIM'])
    await search.fill('dcim')
    await expect(rows(page)).toHaveCount(1)
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await expect(selectionStrip(page)).toContainText('1 selected')

    // Clearing again keeps only the still-listed selection (Alarms stays pruned).
    await search.fill('')
    await expect(rows(page)).toHaveCount(13)
    expect(await selectedTitles(page)).toEqual(['DCIM'])

    // Copying the surviving selection copies only that item.
    await title.click()
    await page.keyboard.press(`${MOD}+c`)
    await expect(toast(page, 'Copied 1 item')).toBeVisible()
    await expect(toast(page, 'Paste into any folder to duplicate.')).toBeVisible()
  })
})
