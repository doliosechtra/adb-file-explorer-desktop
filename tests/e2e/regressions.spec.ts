import {
  MOD,
  actionButton,
  expect,
  fileRow,
  modal,
  openBlankMenu,
  openFolder,
  openQuick,
  openRoot,
  openRowMenu,
  rows,
  searchBox,
  selectedTitles,
  selectionStrip,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

/**
 * Regression coverage for defects found during browser QA. Each scenario used to
 * fail before its product fix landed; keep them as ordinary passing tests.
 */
test.describe('QA regressions', () => {
  // F3 — paste guard applies to copy mode as well as cut mode.
  test('copying a folder blocks pasting it inside itself or a descendant, and explains why', async ({ page }) => {
    await openRoot(page)
    await fileRow(page, 'DCIM').click()
    await page.keyboard.press(`${MOD}+c`)
    await expect(toast(page, 'Copied 1 item')).toBeVisible()

    // Destination is the copied folder itself.
    await openFolder(page, 'DCIM')
    const pasteBtn = actionButton(page, 'Paste')
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /A folder can’t be pasted inside itself/)
    await page.keyboard.press(`${MOD}+v`)
    await expect(rows(page)).toHaveCount(3)
    await expect(page.locator('.toast').filter({ hasText: 'Paste failed' })).toHaveCount(0)

    // The blank-area context menu shares the same rule.
    await openBlankMenu(page)
    const menu = page.getByRole('menu')
    const pasteHere = menu.getByRole('menuitem', { name: /^Paste/ })
    await expect(pasteHere).toBeDisabled()
    await expect(pasteHere).toHaveAttribute('title', /A folder can’t be pasted inside itself/)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // A descendant destination (DCIM > Camera) is blocked too.
    await openFolder(page, 'Camera')
    await expect(rows(page)).toHaveCount(7)
    await expect(pasteBtn).toBeDisabled()
    await expect(pasteBtn).toHaveAttribute('title', /A folder can’t be pasted inside itself/)
    await page.keyboard.press(`${MOD}+v`)
    await expect(rows(page)).toHaveCount(7)
    await expect(page.locator('.toast').filter({ hasText: 'Paste failed' })).toHaveCount(0)

    // "Paste into folder" from the copied folder's row menu is blocked as well.
    await openQuick(page, 'Internal storage', 'Internal storage')
    await waitForFolderSizes(page)
    await openRowMenu(page, 'DCIM')
    const pasteInto = page.getByRole('menu').getByRole('menuitem', { name: /^Paste into folder/ })
    await expect(pasteInto).toBeDisabled()
    await expect(pasteInto).toHaveAttribute('title', /A folder can’t be pasted inside itself/)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  // F5 — range anchor is resolved by path in the current visible rows.
  test('shift-click and shift-arrow ranges use the path anchor after filtering and re-anchor when it is hidden', async ({ page }) => {
    await openRoot(page)
    await fileRow(page, 'Alarms').click() // anchor Alarms, which the query below hides

    await searchBox(page).fill('o')
    const visible = rows(page)
    await expect(visible).toHaveCount(8)
    expect(await selectedTitles(page)).toEqual([]) // hidden selection was pruned

    // The anchor is hidden: Shift-clicking the 2nd visible row (Documents) selects
    // only Documents and re-anchors on it (instead of selecting from stale index 0).
    await visible.nth(1).click({ modifiers: ['Shift'] })
    expect(await selectedTitles(page)).toEqual(['Documents'])

    // Subsequent Shift-click extends the range from the new anchor.
    await visible.nth(2).click({ modifiers: ['Shift'] })
    expect(await selectedTitles(page)).toEqual(['Documents', 'Download'])

    // Shift+Arrow uses the same path-based anchor handler.
    await visible.nth(1).click()
    expect(await selectedTitles(page)).toEqual(['Documents'])
    await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedTitles(page)).toEqual(['Documents', 'Download'])
  })

  // F1 — errored inline rename cancels on blur and never swallows shortcuts.
  test('blurring an invalid inline rename cancels it, and Ctrl+A still selects all visible rows', async ({ page }) => {
    await openRoot(page)
    await openFolder(page, 'Documents')
    await expect(rows(page)).toHaveCount(9)
    await fileRow(page, 'notes.txt').click()
    await page.keyboard.press('F2')

    const input = page.getByRole('textbox', { name: 'New name' })
    await input.fill('README.md')
    await input.press('Enter')
    await expect(page.locator('.rename-error')).toHaveText('“README.md” already exists here.')
    await expect(input).toBeFocused()

    // Clicking another row blurs the errored editor, which must cancel instead of
    // leaving a visible, unfocused field that swallows every shortcut.
    await fileRow(page, 'budget-2027.csv').click()
    await expect(input).toHaveCount(0)
    await expect(page.locator('.rename-error')).toHaveCount(0)
    await expect(fileRow(page, 'notes.txt')).toBeVisible()
    expect(await selectedTitles(page)).toEqual(['budget-2027.csv'])

    // Escape clears the row selection and Ctrl+A selects every visible row (all 9 in Documents).
    await page.keyboard.press('Escape')
    expect(await selectedTitles(page)).toEqual([])
    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toHaveLength(9)
    await expect(selectionStrip(page)).toContainText('9 selected')
  })

  // F6 — device chooser popover suppresses global shortcuts and Escape closes only the popover.
  test('device chooser popover suppresses file shortcuts and Escape closes only the popover', async ({ page }) => {
    await openRoot(page)
    await fileRow(page, 'Alarms').click()
    await page.locator('.device-card__main').click()
    const chooser = page.getByRole('dialog', { name: 'Choose device' })
    await expect(chooser).toBeVisible()

    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toEqual(['Alarms'])
    await page.keyboard.press('Delete')
    await expect(modal(page)).toHaveCount(0)
    await page.keyboard.press('F2')
    await expect(page.getByRole('textbox', { name: 'New name' })).toHaveCount(0)
    await page.keyboard.press(`${MOD}+c`)
    await expect(page.locator('.toast')).toHaveCount(0)
    await expect(chooser).toBeVisible()

    // Escape closes only the popover: selection survives and no other layer opens.
    await page.keyboard.press('Escape')
    await expect(chooser).toHaveCount(0)
    await expect(modal(page)).toHaveCount(0)
    await expect(page.getByRole('menu')).toHaveCount(0)
    expect(await selectedTitles(page)).toEqual(['Alarms'])

    // Global shortcuts work again once the popover is closed.
    await page.keyboard.press(`${MOD}+a`)
    expect(await selectedTitles(page)).toHaveLength(13)
  })

  // F4 — context menu clamps with layout size, keeping 8px padding after the popIn animation settles.
  test('context menu keeps its 8px viewport padding near the bottom and right edges', async ({ page }) => {
    await openRoot(page)
    await openFolder(page, 'Android')
    const viewport = page.viewportSize()
    if (!viewport) throw new Error('expected a fixed viewport')

    const assertPadding = async (label: string) => {
      const menu = page.getByRole('menu')
      await expect(menu).toBeVisible()
      // Let the popIn scale animation finish before measuring the settled menu.
      await menu.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined)))
      })
      await expect.poll(async () => menu.evaluate((element) => getComputedStyle(element).transform)).toBe('none')
      const settled = await menu.boundingBox()
      if (!settled) throw new Error(`${label}: context menu has no bounding box`)
      expect(settled.x, `${label}: left padding`).toBeGreaterThanOrEqual(8)
      expect(settled.y, `${label}: top padding`).toBeGreaterThanOrEqual(8)
      expect(settled.x + settled.width, `${label}: right padding`).toBeLessThanOrEqual(viewport.width - 8 + 0.5)
      expect(settled.y + settled.height, `${label}: bottom padding`).toBeLessThanOrEqual(viewport.height - 8 + 0.5)
      return settled
    }

    // Bottom edge: open on blank space at the bottom of the listing.
    await openBlankMenu(page)
    const bottom = await assertPadding('bottom edge')
    expect(bottom.y + bottom.height).toBeGreaterThanOrEqual(viewport.height - 12)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // Right + bottom edge: hide the docked inspector so the listing spans the viewport,
    // then open the menu near its bottom-right corner.
    await page.locator('.topbar .inspector-toggle').click()
    await expect(page.locator('.inspector-dock')).toHaveCount(0)
    const scroll = await page.locator('.listing-scroll').boundingBox()
    if (!scroll) throw new Error('listing scroll container is not visible')
    await page.mouse.click(scroll.x + scroll.width - 40, scroll.y + scroll.height - 40, { button: 'right' })
    const corner = await assertPadding('bottom-right edge')
    expect(corner.x + corner.width).toBeGreaterThanOrEqual(viewport.width - 12)
    expect(corner.y + corner.height).toBeGreaterThanOrEqual(viewport.height - 12)
  })

  // F7 — closing the drawer by every supported path restores focus to the toolbar toggle.
  test('closing the inspector drawer by Escape, close button or backdrop returns focus to the toolbar toggle', async ({ page }) => {
    await page.setViewportSize({ width: 1080, height: 680 })
    await openRoot(page)
    const toggle = page.locator('.topbar .inspector-toggle')
    const drawer = page.getByRole('dialog', { name: 'Inspector' })

    await toggle.click()
    await expect(drawer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(toggle).toBeFocused()

    await toggle.click()
    await expect(drawer).toBeVisible()
    await drawer.locator('.inspector__head').getByRole('button', { name: 'Close details panel' }).click()
    await expect(drawer).toHaveCount(0)
    await expect(toggle).toBeFocused()

    await toggle.click()
    await expect(drawer).toBeVisible()
    await expect(page.locator('.drawer-backdrop')).toBeVisible()
    await page.mouse.click(20, 300) // backdrop area to the left of the slide-over drawer
    await expect(drawer).toHaveCount(0)
    await expect(page.locator('.drawer-backdrop')).toHaveCount(0)
    await expect(toggle).toBeFocused()
  })
})
