import {
  MOD,
  crumbs,
  expect,
  fileRow,
  folderSubtitle,
  folderTitle,
  openFolder,
  openRoot,
  rows,
  rowTitles,
  searchBox,
  selectedTitles,
  selectionStrip,
  statusBar,
  test,
  waitForFolder,
  waitForFolderSizes,
} from './helpers'

const ROOT_FOLDERS_ASC = ['Alarms', 'Android', 'DCIM', 'Documents', 'Download', 'Movies', 'Music', 'Pictures', 'Podcasts']
const ROOT_FILES_ASC = ['.nomedia', 'backup-notes.txt', 'logcat-2026-12-22.txt', 'travel-checklist.md']

test.describe('Search, sort and views', () => {
  test('search filters rows case-insensitively and shows a recoverable no-match state', async ({ page }) => {
    await openRoot(page)
    const search = searchBox(page)
    await expect(search).toBeEnabled()

    // Filter by folder name.
    await search.fill('pic')
    await expect(rows(page)).toHaveCount(1)
    expect(await rowTitles(page)).toEqual(['Pictures'])
    await expect(folderSubtitle(page)).toHaveText('1 result for “pic” · 13 items in this folder')
    await expect(statusBar(page)).toContainText('1 of 13 items shown')
    await expect(page.getByRole('checkbox', { name: 'Select all shown items' })).toBeVisible()

    // Match is case-insensitive and searches files as well.
    await search.fill('MUSIC')
    expect(await rowTitles(page)).toEqual(['Music'])
    await search.fill('TRAVEL')
    expect(await rowTitles(page)).toEqual(['travel-checklist.md'])
    await expect(folderSubtitle(page)).toHaveText('1 result for “TRAVEL” · 13 items in this folder')

    // Clear button in the search field restores every row and re-focuses the field.
    await page.locator('.search').getByRole('button', { name: 'Clear search' }).click()
    await expect(search).toHaveValue('')
    await expect(rows(page)).toHaveCount(13)
    await expect(search).toBeFocused()
    await expect(statusBar(page)).toContainText('13 items')

    // No matches: friendly empty state with a Clear search recovery action.
    await search.fill('zzz-no-such-file')
    await expect(rows(page)).toHaveCount(0)
    const empty = page.locator('.state-view')
    await expect(empty.getByRole('heading', { name: 'No matches for “zzz-no-such-file”' })).toBeVisible()
    await expect(empty).toContainText('Nothing in “Internal storage” matches your search.')
    await expect(folderSubtitle(page)).toHaveText('0 results for “zzz-no-such-file” · 13 items in this folder')
    await expect(statusBar(page)).toContainText('0 of 13 items shown')
    await empty.getByRole('button', { name: 'Clear search' }).click()
    await expect(rows(page)).toHaveCount(13)
    await expect(search).toHaveValue('')
    await expect(search).toBeFocused()

    // Escape clears the query first, then blurs the field.
    await search.fill('doc')
    await expect(rows(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(search).toHaveValue('')
    await expect(rows(page)).toHaveCount(13)
    await expect(search).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(search).not.toBeFocused()
  })

  test('slash focuses search and text-entry keys never trigger file shortcuts', async ({ page }) => {
    await openRoot(page)

    // "/" from the file area focuses and selects the search field.
    await page.locator('.folder-head__title').click()
    await page.keyboard.press('/')
    const search = searchBox(page)
    await expect(search).toBeFocused()

    await page.keyboard.type('travel')
    expect(await rowTitles(page)).toEqual(['travel-checklist.md'])

    // Ctrl/Cmd+A inside the field selects the text, not every file row.
    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toEqual([])
    await expect(search).toHaveValue('travel')

    // Collapse the text selection, then Delete/Backspace edit the query instead of deleting files.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Delete')
    await expect(search).toHaveValue('travel')
    await page.keyboard.press('Backspace')
    await expect(search).toHaveValue('trave')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(1)

    // F2 while typing stays in the field (no inline rename opens).
    await page.keyboard.press('F2')
    await expect(page.getByRole('textbox', { name: 'New name' })).toHaveCount(0)

    // Escape clears, second Escape blurs, third Escape clears a real selection.
    await page.keyboard.press('Escape')
    await expect(search).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(search).not.toBeFocused()

    await fileRow(page, 'Pictures').click()
    expect(await selectedTitles(page)).toEqual(['Pictures'])
    await page.keyboard.press('/')
    await expect(search).toBeFocused()
    await page.keyboard.type('pic')
    await expect(rows(page)).toHaveCount(1)
    await page.keyboard.press('Escape') // clear search (selection of hidden row is untouched here)
    await page.keyboard.press('Escape') // blur search
    await page.keyboard.press('Escape') // clear selection
    expect(await selectedTitles(page)).toEqual([])
    await expect(rows(page)).toHaveCount(13)
  })

  test('sorting by name, size and modified reorders folders first and persists across reload', async ({ page }) => {
    await openRoot(page)
    await waitForFolderSizes(page)

    const nameSort = page.getByRole('button', { name: /^Sort by name/ })
    const sizeSort = page.getByRole('button', { name: /^Sort by size/ })
    const modifiedSort = page.getByRole('button', { name: /^Sort by modified/ })

    // Default: name ascending.
    await expect(nameSort).toHaveAttribute('aria-label', 'Sort by name, currently ascending')
    expect(await rowTitles(page)).toEqual([...ROOT_FOLDERS_ASC, ...ROOT_FILES_ASC])

    // Toggle to name descending: folders and files each reverse, folders stay first.
    await nameSort.click()
    await expect(nameSort).toHaveAttribute('aria-label', 'Sort by name, currently descending')
    expect(await rowTitles(page)).toEqual([
      'Podcasts',
      'Pictures',
      'Music',
      'Movies',
      'Download',
      'Documents',
      'DCIM',
      'Android',
      'Alarms',
      'travel-checklist.md',
      'logcat-2026-12-22.txt',
      'backup-notes.txt',
      '.nomedia',
    ])

    // Size descending is the default when switching to the Size column.
    await sizeSort.click()
    await expect(sizeSort).toHaveAttribute('aria-label', 'Sort by size, currently descending')
    expect(await rowTitles(page)).toEqual([
      'DCIM',
      'Movies',
      'Music',
      'Download',
      'Podcasts',
      'Pictures',
      'Documents',
      'Alarms',
      'Android',
      'logcat-2026-12-22.txt',
      'backup-notes.txt',
      'travel-checklist.md',
      '.nomedia',
    ])

    // Toggle Size to ascending.
    await sizeSort.click()
    await expect(sizeSort).toHaveAttribute('aria-label', 'Sort by size, currently ascending')
    expect(await rowTitles(page)).toEqual([
      'Android',
      'Alarms',
      'Documents',
      'Pictures',
      'Podcasts',
      'Download',
      'Music',
      'Movies',
      'DCIM',
      '.nomedia',
      'travel-checklist.md',
      'backup-notes.txt',
      'logcat-2026-12-22.txt',
    ])

    // Modified descending: newest first (the four "today" folders may tie/order by time of day).
    await modifiedSort.click()
    await expect(modifiedSort).toHaveAttribute('aria-label', 'Sort by modified, currently descending')
    const modifiedDesc = await rowTitles(page)
    expect([...modifiedDesc.slice(0, 4)].sort()).toEqual(['Android', 'DCIM', 'Documents', 'Download'])
    expect(modifiedDesc.slice(4, 9)).toEqual(['Pictures', 'Podcasts', 'Music', 'Movies', 'Alarms'])
    expect(modifiedDesc.slice(9)).toEqual(['logcat-2026-12-22.txt', 'travel-checklist.md', 'backup-notes.txt', '.nomedia'])

    // Modified ascending reverses the grouping.
    await modifiedSort.click()
    await expect(modifiedSort).toHaveAttribute('aria-label', 'Sort by modified, currently ascending')
    const modifiedAsc = await rowTitles(page)
    expect(modifiedAsc.slice(0, 5)).toEqual(['Alarms', 'Movies', 'Music', 'Podcasts', 'Pictures'])
    expect([...modifiedAsc.slice(5, 9)].sort()).toEqual(['Android', 'DCIM', 'Documents', 'Download'])
    expect(modifiedAsc.slice(9)).toEqual(['.nomedia', 'backup-notes.txt', 'travel-checklist.md', 'logcat-2026-12-22.txt'])

    // Sort choice and direction survive a reload via localStorage prefs.
    await sizeSort.click()
    await sizeSort.click()
    await expect(sizeSort).toHaveAttribute('aria-label', 'Sort by size, currently ascending')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(folderTitle(page)).toHaveText('Internal storage')
    await expect(rows(page).first()).toBeVisible()
    await waitForFolderSizes(page)
    await expect(page.getByRole('button', { name: 'Sort by size, currently ascending' })).toBeVisible()
    expect((await rowTitles(page))[0]).toBe('Android')
    const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('adb-file-explorer:prefs') ?? '{}'))
    expect(prefs).toMatchObject({ viewMode: 'list', sortKey: 'size', sortDir: 'asc', inspectorDocked: true })
  })

  test('grid view renders cards, keeps selection working and persists across reload', async ({ page }) => {
    await openRoot(page)

    const gridBtn = page.getByRole('button', { name: 'Grid view' })
    const listBtn = page.getByRole('button', { name: 'List view' })
    await expect(listBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'false')

    await gridBtn.click()
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(listBtn).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('[data-file-list]')).toHaveClass(/\bfile-grid\b/)
    await expect(page.locator('.file-card')).toHaveCount(13)
    await expect(page.locator('.file-row')).toHaveCount(0)

    // Grid toolbar exposes count and sorting controls.
    const toolbar = page.locator('.grid-toolbar')
    await expect(toolbar).toContainText('13 items')
    const sortSelect = toolbar.getByRole('combobox', { name: 'Sort' })
    await expect(sortSelect).toHaveValue('name')
    await expect(sortSelect.locator('option')).toHaveText(['Name', 'Size', 'Modified'])
    const dirToggle = toolbar.getByRole('button', { name: 'Sorted ascending — switch to descending' })
    await expect(dirToggle).toBeVisible()

    // Sort by size from the grid toolbar (defaults to descending) then flip to ascending.
    await sortSelect.selectOption('size')
    await expect(toolbar.getByRole('button', { name: 'Sorted descending — switch to ascending' })).toBeVisible()
    expect((await rowTitles(page))[0]).toBe('DCIM')
    await toolbar.getByRole('button', { name: 'Sorted descending — switch to ascending' }).click()
    await expect(page.locator('.grid-toolbar').getByRole('button', { name: 'Sorted ascending — switch to descending' })).toBeVisible()
    const ascTitles = await rowTitles(page)
    expect(ascTitles[0]).toBe('Android')
    expect(ascTitles[ascTitles.length - 1]).toBe('logcat-2026-12-22.txt')

    // Selection still works on cards: click, ctrl-click and checkbox toggling.
    await fileRow(page, 'DCIM').click()
    await expect(fileRow(page, 'DCIM')).toHaveAttribute('aria-selected', 'true')
    await fileRow(page, 'Music').click({ modifiers: ['ControlOrMeta'] })
    expect((await selectedTitles(page)).sort()).toEqual(['DCIM', 'Music'])
    await expect(selectionStrip(page)).toContainText('2 selected')
    await expect(selectionStrip(page).locator('.selection-strip__size')).toHaveText('231 MB')
    await expect(page.locator('.inspector__context')).toHaveText('2 selected')
    await page.getByRole('checkbox', { name: 'Select Music' }).click()
    expect(await selectedTitles(page)).toEqual(['DCIM'])
    await expect(selectionStrip(page)).toContainText('1 selected')

    // Double-click a card to open a folder; cards remain while navigating; Back returns.
    await openFolder(page, 'Documents')
    await expect(folderTitle(page)).toHaveText('Documents')
    await expect(page.locator('.file-card')).toHaveCount(9)
    await expect(crumbs(page)).toHaveText(['Internal storage', 'Documents'])
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await waitForFolder(page, 'Internal storage')
    await expect(page.locator('.file-card')).toHaveCount(13)

    // Preferences persist view mode and sorting after reload.
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(folderTitle(page)).toHaveText('Internal storage')
    await expect(page.locator('.file-card').first()).toBeVisible()
    await waitForFolderSizes(page)
    await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.file-card')).toHaveCount(13)
    await expect(page.locator('.grid-toolbar').getByRole('combobox', { name: 'Sort' })).toHaveValue('size')
    await expect(page.locator('.grid-toolbar').getByRole('button', { name: 'Sorted ascending — switch to descending' })).toBeVisible()
    expect((await rowTitles(page))[0]).toBe('Android')
    const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('adb-file-explorer:prefs') ?? '{}'))
    expect(prefs).toMatchObject({ viewMode: 'grid', sortKey: 'size', sortDir: 'asc' })

    // Switching back to list view restores rows.
    await page.getByRole('button', { name: 'List view' }).click()
    await expect(page.locator('[data-file-list]')).toHaveClass(/\bfile-list\b/)
    await expect(rows(page)).toHaveCount(13)
    await expect(page.locator('.file-card')).toHaveCount(0)
  })
})
