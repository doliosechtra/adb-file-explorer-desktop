import {
  crumbs,
  expect,
  fileRow,
  folderTitle,
  openFolder,
  openRoot,
  rows,
  rowTitles,
  searchBox,
  selectedTitles,
  test,
  toast,
  waitForFolder,
  waitForFolderSizes,
} from './helpers'

test.describe('Edge states', () => {
  test('Refresh folder re-fetches quietly, keeps the active search filter and settles cleanly', async ({ page }) => {
    await openRoot(page)

    const refresh = page.getByRole('button', { name: 'Refresh folder' })
    await expect(refresh).toBeEnabled()

    // Refresh with no filter: list stays intact, no loading flash or toast.
    await refresh.click()
    await expect(page.locator('.topbar .spin')).toHaveCount(0)
    await expect(refresh).toBeEnabled()
    await page.waitForTimeout(250)
    await expect(page.locator('.listing-card')).not.toHaveAttribute('aria-busy', 'true')
    await expect(rows(page)).toHaveCount(13)
    await expect(page.locator('.toast')).toHaveCount(0)
    await waitForFolderSizes(page)

    // Refresh while filtering keeps the query and the filtered result.
    await searchBox(page).fill('backup')
    await expect(rows(page)).toHaveCount(1)
    await refresh.click()
    await expect(page.locator('.topbar .spin')).toHaveCount(0)
    await expect(refresh).toBeEnabled()
    await page.waitForTimeout(300)
    await expect(searchBox(page)).toHaveValue('backup')
    expect(await rowTitles(page)).toEqual(['backup-notes.txt'])
    await expect(page.locator('.toast')).toHaveCount(0)
    await searchBox(page).fill('')
    await expect(rows(page)).toHaveCount(13)
  })

  test('clicking the current breadcrumb does not duplicate navigation history or clear search', async ({ page }) => {
    await openRoot(page)

    await openFolder(page, 'DCIM')
    await expect(crumbs(page)).toHaveText(['Internal storage', 'DCIM'])

    // Clicking the already-current breadcrumb keeps the folder and does not push history.
    await crumbs(page).filter({ hasText: /^DCIM$/ }).click()
    await expect(folderTitle(page)).toHaveText('DCIM')
    await expect(page.locator('.toast')).toHaveCount(0)
    await expect(crumbs(page)).toHaveText(['Internal storage', 'DCIM'])

    // A single Back returns to Internal storage (no duplicate DCIM entry in between).
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await waitForFolder(page, 'Internal storage')
    await expect(crumbs(page)).toHaveText(['Internal storage'])
    await expect(page.getByRole('button', { name: 'Forward', exact: true })).toBeEnabled()
  })

  test('opening a folder clears search, selection and any pending context menu', async ({ page }) => {
    await openRoot(page)

    // Select an item, start a context menu, then navigate via keyboard shortcut to a quick link.
    await fileRow(page, 'Documents').click()
    expect(await selectedTitles(page)).toEqual(['Documents'])
    await fileRow(page, 'Documents').click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.getByRole('navigation', { name: 'Quick access' }).getByRole('button', { name: 'Music', exact: true }).click()
    await waitForFolder(page, 'Music')
    await expect(page.getByRole('menu')).toHaveCount(0)
    expect(await selectedTitles(page)).toEqual([])
    await expect(searchBox(page)).toHaveValue('')

    // Search query is cleared when opening a folder by double-click.
    await searchBox(page).fill('lo-fi')
    await expect(rows(page)).toHaveCount(1)
    await openFolder(page, 'Lo-Fi Beats')
    await expect(searchBox(page)).toHaveValue('')
    await expect(rows(page)).toHaveCount(3)
    await expect(toast(page, 'Folder created')).toHaveCount(0)
  })
})
