import {
  actionButton,
  crumbs,
  dockedInspector,
  expect,
  fileRow,
  folderTitle,
  modal,
  openRoot,
  quickLink,
  rows,
  searchBox,
  selectedTitles,
  selectionStrip,
  statusBar,
  test,
} from './helpers'

async function horizontalOverflow(page: import('@playwright/test').Page) {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }))
}

test.describe('Responsive layout and accessibility', () => {
  test('at 1080x680 there is no horizontal overflow and the inspector becomes a keyboard-trapped drawer', async ({ page }) => {
    await page.setViewportSize({ width: 1080, height: 680 })
    await openRoot(page)

    // No horizontal overflow at the compact desktop size.
    const compact = await horizontalOverflow(page)
    expect(compact.docScrollWidth).toBeLessThanOrEqual(compact.innerWidth)
    expect(compact.bodyScrollWidth).toBeLessThanOrEqual(compact.innerWidth)
    expect(compact.docClientWidth).toBe(compact.innerWidth)

    // No docked inspector below the 1280px breakpoint; the top-bar toggle switches to a drawer.
    await expect(page.locator('.inspector-dock')).toHaveCount(0)
    const toggle = page.locator('.topbar .inspector-toggle')
    await expect(toggle).toHaveAttribute('aria-label', 'Show details panel')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle).toBeEnabled()

    // Primary controls keep accessible names at this size.
    for (const name of ['Back', 'Forward', 'Up one level', 'Refresh folder', 'List view', 'Grid view', 'Show details panel']) {
      await expect(page.locator('.topbar').getByRole('button', { name, exact: true })).toBeVisible()
    }
    await expect(searchBox(page)).toBeVisible()
    await expect(page.getByRole('group', { name: 'Selection actions' })).toBeVisible()
    await expect(quickLink(page, 'Internal storage')).toBeVisible()

    // Open the drawer.
    await toggle.click()
    const drawer = page.getByRole('dialog', { name: 'Inspector' })
    await expect(drawer).toBeVisible()
    await expect(drawer).toHaveAttribute('aria-modal', 'true')
    await expect(page.locator('.drawer-backdrop')).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-label', 'Close details panel')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(drawer.locator('.inspector__head').getByRole('button', { name: 'Close details panel' })).toBeFocused()
    await expect(drawer.locator('.path-box')).toHaveText('/sdcard')
    await expect(drawer.locator('.inspector__context')).toHaveText('Current folder')
    await expect(drawer).toContainText('Keyboard shortcuts')
    const openCompact = await horizontalOverflow(page)
    expect(openCompact.docScrollWidth).toBeLessThanOrEqual(openCompact.innerWidth)

    // Focus stays trapped inside the drawer while tabbing.
    for (let index = 0; index < 14; index += 1) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => document.activeElement?.closest('.inspector-drawer') !== null)
      expect(inside, `tab stop ${index + 1} stays in the drawer`).toBe(true)
    }

    // Escape closes the drawer and resets the toggle.
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(page.locator('.drawer-backdrop')).toHaveCount(0)
    await expect(page.locator('.topbar .inspector-toggle')).toHaveAttribute('aria-label', 'Show details panel')
    await expect(page.locator('.topbar .inspector-toggle')).toHaveAttribute('aria-pressed', 'false')

    // With a selection, Escape closes the drawer first and keeps the selection; a second Escape clears it.
    await fileRow(page, 'Documents').click()
    expect(await selectedTitles(page)).toEqual(['Documents'])
    await expect(selectionStrip(page)).toContainText('1 selected')
    await page.locator('.topbar .inspector-toggle').click()
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('.inspector__context')).toHaveText('Selected item')
    await expect(drawer.locator('.path-box')).toHaveText('/sdcard/Documents')

    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    expect(await selectedTitles(page)).toEqual(['Documents'])
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])

    // Drawer close button also works.
    await page.locator('.topbar .inspector-toggle').click()
    await expect(drawer).toBeVisible()
    await drawer.locator('.inspector__head').getByRole('button', { name: 'Close details panel' }).click()
    await expect(drawer).toHaveCount(0)

    // Breakpoint boundary: 1279px = drawer, 1280px = docked inspector.
    await page.setViewportSize({ width: 1279, height: 800 })
    await expect(page.locator('.inspector-dock')).toHaveCount(0)
    await expect(page.locator('.topbar .inspector-toggle')).toHaveAttribute('aria-label', 'Show details panel')
    const at1279 = await horizontalOverflow(page)
    expect(at1279.docScrollWidth).toBeLessThanOrEqual(at1279.innerWidth)

    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('.inspector-dock')).toHaveCount(1)
    await expect(dockedInspector(page)).toBeVisible()
    await expect(page.locator('.topbar .inspector-toggle')).toHaveAttribute('aria-label', 'Hide details panel')
    await expect(page.locator('.topbar .inspector-toggle')).toHaveAttribute('aria-pressed', 'true')
    const at1280 = await horizontalOverflow(page)
    expect(at1280.docScrollWidth).toBeLessThanOrEqual(at1280.innerWidth)
    expect(at1280.bodyScrollWidth).toBeLessThanOrEqual(at1280.innerWidth)
  })

  test('primary controls expose accessible names and keyboard focus order is sane', async ({ page }) => {
    await openRoot(page)

    // One page heading, meaningful landmarks and named controls.
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Internal storage')
    await expect(crumbs(page).first()).toHaveAccessibleName(/Internal storage/)
    await expect(page.getByRole('navigation', { name: 'Quick access' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible()
    // The status bar is a top-level contentinfo landmark outside <main>.
    const statusLandmark = page.getByRole('contentinfo', { name: 'Status bar' })
    await expect(statusLandmark).toBeVisible()
    expect(await statusLandmark.evaluate((element) => element.closest('main') === null)).toBe(true)
    await expect(statusBar(page)).toHaveCount(1)
    await expect(page.getByRole('region', { name: 'Contents of Internal storage' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Storage usage' })).toBeVisible()
    await expect(page.getByRole('listbox', { name: 'Files in Internal storage' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Select all shown items' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sort by name, currently ascending' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Sort by size/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Sort by modified/ })).toBeVisible()

    for (const name of [
      'Back',
      'Forward',
      'Up one level',
      'Refresh folder',
      'List view',
      'Grid view',
      'Hide details panel',
      'New folder',
      'Paste',
      'Copy selection',
      'Cut selection',
      'Rename selection',
      'Delete selection',
      'Refresh device list',
      'Refresh storage usage',
    ]) {
      await expect(page.getByRole('button', { name, exact: true }), `button "${name}"`).toHaveCount(1)
    }
    // "Download" is intentionally both a quick-access link and the toolbar action.
    await expect(actionButton(page, 'Download')).toHaveCount(1)
    await expect(quickLink(page, 'Download')).toHaveCount(1)
    for (const name of ['Internal storage', 'DCIM', 'Download', 'Pictures', 'Music', 'Movies', 'Documents']) {
      await expect(quickLink(page, name), `quick link "${name}"`).toHaveCount(1)
    }
    await expect(searchBox(page)).toHaveCount(1)
    await expect(dockedInspector(page)).toHaveCount(1)
    await expect(statusBar(page)).toContainText('13 items')

    // Every row is an option with a usable accessible name including its name and checkbox.
    for (const name of ['Alarms', 'DCIM', 'travel-checklist.md']) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      await expect(fileRow(page, name)).toHaveAttribute('role', 'option')
      await expect(page.getByRole('option', { name: new RegExp(`^Select ${escaped} ${escaped}`) })).toBeVisible()
    }

    // Roving tab order: from the device card, Tab reaches every sidebar shortcut and the search box,
    // and each stop is a named, visible control inside the viewport (disabled Back/Forward are skipped).
    await page.locator('.device-card__main').focus()
    await expect(page.locator('.device-card__main')).toBeFocused()
    const visited: string[] = []
    let reachedSearch = false
    for (let index = 0; index < 20; index += 1) {
      await page.keyboard.press('Tab')
      const info = await page.evaluate(() => {
        const element = document.activeElement
        if (!(element instanceof HTMLElement) || element === document.body) {
          return { label: '', inViewport: false, isBody: true }
        }
        const rect = element.getBoundingClientRect()
        const label = element.getAttribute('aria-label') || element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 40) || ''
        const inViewport = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth
        return { label, inViewport, isBody: false }
      })
      expect(info.isBody, `tab stop ${index + 1} is not the document body`).toBe(false)
      expect(info.inViewport, `tab stop ${index + 1} (${info.label}) is visible in the viewport`).toBe(true)
      expect(info.label.length, `tab stop ${index + 1} has an accessible name`).toBeGreaterThan(0)
      visited.push(info.label)
      if (info.label === 'Search this folder') {
        reachedSearch = true
        break
      }
    }
    expect(reachedSearch, `tab order reached search: ${visited.join(' -> ')}`).toBe(true)
    expect(visited).toContain('Refresh device list')
    expect(visited).toContain('Internal storage')
    expect(visited).not.toContain('Back')
    expect(visited).not.toContain('Forward')

    // Modal dialogs trap focus, Escape closes them, and focus returns to the invoking button.
    const newFolderBtn = actionButton(page, 'New folder')
    await newFolderBtn.click()
    const dialog = modal(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Folder name')).toBeFocused()
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => document.activeElement?.closest('.modal-layer') !== null)
      expect(inside).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    const restored = await page.evaluate(() => {
      const active = document.activeElement
      return active instanceof HTMLElement && active.closest('.folder-head') !== null
    })
    expect(restored).toBe(true)
    await expect(rows(page)).toHaveCount(13)
    await expect(folderTitle(page)).toHaveText('Internal storage')
  })
})
