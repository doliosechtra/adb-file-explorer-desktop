import type { Locator, Page } from '@playwright/test'
import {
  actionButton,
  expect,
  fileRow,
  modal,
  openQuick,
  openRoot,
  statusBar,
  test,
  toast,
  waitForFolderSizes,
} from './helpers'

function tray(page: Page): Locator {
  return page.getByRole('region', { name: 'Transfers' })
}

function transferCard(page: Page): Locator {
  return tray(page).locator('article.transfer')
}

function transferCardNamed(page: Page, title: string): Locator {
  return transferCard(page).filter({ has: page.locator('.transfer__title', { hasText: title }) })
}

function progressBar(page: Page, label: string): Locator {
  return tray(page).getByRole('progressbar', { name: `${label} progress` })
}

function speedPill(page: Page): Locator {
  return page.locator('.speed-pill')
}

interface ProgressSnapshot {
  now: number
  valueText: string | null
  percentText: string | null
  valuemin: string | null
  valuemax: string | null
}

async function readProgress(card: Locator): Promise<ProgressSnapshot> {
  return card.evaluate((article) => {
    const bar = article.querySelector('[role="progressbar"]')
    return {
      now: Number(bar?.getAttribute('aria-valuenow')),
      valueText: bar?.getAttribute('aria-valuetext') ?? null,
      percentText: article.querySelector('.transfer__percent')?.textContent?.trim() ?? null,
      valuemin: bar?.getAttribute('aria-valuemin') ?? null,
      valuemax: bar?.getAttribute('aria-valuemax') ?? null,
    }
  })
}

test.describe('Download modal and transfers', () => {
  test('shows items and default destination; Browse cycles, reset restores and validation works', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').click()
    await actionButton(page, 'Download').click()

    const dialog = modal(page)
    await expect(dialog.getByRole('heading', { name: 'Download to this PC' })).toBeVisible()
    await expect(dialog).toContainText('From SM M515F')
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 1.09 KB')
    const list = dialog.getByRole('list', { name: 'Items to download' })
    await expect(list.locator('li')).toHaveCount(1)
    await expect(list).toContainText('travel-checklist.md')
    await expect(list).toContainText('1.09 KB')

    const destination = dialog.getByLabel('Save to')
    await expect(dialog.getByRole('textbox', { name: 'Save to' })).toBeVisible()
    await expect(destination).toHaveValue('/home/demo/Downloads')
    const cta = dialog.getByRole('button', { name: 'Download 1 item' })
    await expect(cta).toBeEnabled()

    // Browse cycles the mock picker to the Desktop folder.
    await dialog.getByRole('button', { name: /Browse/ }).click()
    await expect(destination).toHaveValue('/home/demo/Desktop')
    await dialog.getByRole('button', { name: /Browse/ }).click()
    await expect(destination).toHaveValue('/home/demo/Desktop')

    // Reset restores the default Downloads folder.
    await dialog.getByRole('button', { name: 'Use Downloads folder' }).click()
    await expect(destination).toHaveValue('/home/demo/Downloads')

    // Manual edits are allowed, and reopening the dialog starts from the default again.
    await destination.fill('/tmp/qa-downloads')
    await expect(destination).toHaveValue('/tmp/qa-downloads')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await actionButton(page, 'Download').click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Save to')).toHaveValue('/home/demo/Downloads')

    // Clearing the destination disables the CTA, explains why, and Enter shows an inline error.
    const emptyDestination = dialog.getByLabel('Save to')
    const emptyCta = dialog.getByRole('button', { name: 'Download 1 item' })
    await emptyDestination.fill('')
    await expect(emptyCta).toBeDisabled()
    await expect(emptyCta).toHaveAttribute('title', 'Enter a destination folder first')
    await emptyDestination.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText('Choose a folder on this computer to save the download.')

    // Reset clears the error and re-enables the CTA.
    await dialog.getByRole('button', { name: 'Use Downloads folder' }).click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(emptyDestination).toHaveValue('/home/demo/Downloads')
    await expect(emptyCta).toBeEnabled()

    // Escape closes the dialog and returns focus to the toolbar Download button.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    const focusInHeader = await page.evaluate(() => {
      const active = document.activeElement
      return active instanceof HTMLElement && active.closest('.folder-head') !== null
    })
    expect(focusInHeader).toBe(true)
  })

  test('downloads a selected file with live percent, speed, ETA, current file and completion controls', async ({ page }) => {
    await openRoot(page)

    await fileRow(page, 'travel-checklist.md').click()
    await actionButton(page, 'Download').click()
    const dialog = modal(page)
    await expect(dialog.getByLabel('Save to')).toHaveValue('/home/demo/Downloads')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    await expect(tray(page)).toBeVisible()
    await expect(tray(page).locator('.transfers__toggle')).toHaveAttribute('aria-expanded', 'true')
    const card = transferCard(page)
    await expect(card).toHaveCount(1)
    await expect(card).toHaveAttribute('aria-label', /^travel-checklist\.md: (Preparing|Downloading)$/)
    await expect(card.locator('.transfer__title')).toHaveText('travel-checklist.md')
    await expect(card.locator('.transfer__dest')).toHaveText('/home/demo/Downloads')

    // Wait until the job is actively streaming, then take one atomic snapshot of the card.
    await expect(card).toHaveAttribute('aria-label', 'travel-checklist.md: Downloading', { timeout: 5_000 })
    const bar = progressBar(page, 'travel-checklist.md')
    const first = await readProgress(card)
    const liveText = (await card.innerText()).replace(/\s+/g, ' ')
    expect(first.now).toBeGreaterThanOrEqual(0)
    expect(first.now).toBeLessThan(100)
    expect(first.valuemin).toBe('0')
    expect(first.valuemax).toBe('100')
    expect(first.valueText).toBe(`${first.now} percent`)
    expect(first.percentText).toBe(`${first.now}%`)

    // Speed, ETA, current file, file counter and byte totals are visible while downloading.
    expect(liveText).toMatch(/\d+(\.\d+)? (B|KB|MB)\/s/)
    expect(liveText).toMatch(/\d+s left/)
    expect(liveText).toContain('travel-checklist.md')
    expect(liveText).toContain('0 / 1 files')
    expect(liveText).toContain('0 of 1 files done')
    expect(liveText).toMatch(/\d+(\.\d+)? (B|KB) of 1\.09 KB/)
    await expect(bar).toHaveAttribute('aria-label', 'travel-checklist.md progress')

    // Accessible value and visible percentage advance over time.
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 5_000 }).toBeGreaterThan(first.now)

    // Completion state.
    await expect(card).toHaveAttribute('aria-label', 'travel-checklist.md: Completed', { timeout: 15_000 })
    await expect(bar).toHaveAttribute('aria-valuenow', '100')
    await expect(bar).toHaveAttribute('aria-valuetext', '100 percent')
    await expect(card.locator('.transfer__percent')).toHaveText('100%')
    await expect(card.locator('.transfer__foot')).toContainText('1 file saved')
    await expect(card.locator('.transfer__stats')).toContainText('Avg')
    await expect(card.locator('.transfer__stats')).toContainText(/Done in \d+/)
    await expect(card.locator('.transfer__bytes')).toHaveText('1.09 KB total')
    await expect(card.getByRole('button', { name: 'Open folder' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Dismiss' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0)
    await expect(tray(page)).toContainText('All finished')
    await expect(tray(page).getByRole('button', { name: 'Clear finished' })).toBeVisible()

    // Active indicators disappear once the job finishes.
    await expect(speedPill(page)).toHaveCount(0)
    await expect(statusBar(page).locator('.statusbar__transfer')).toHaveCount(0)
    await expect(statusBar(page)).toContainText('1 selected · 1.09 KB')

    // Open folder (mock reveal) does not surface an error; Clear finished removes the card and tray.
    await card.getByRole('button', { name: 'Open folder' }).click()
    await expect(page.locator('.toast').filter({ hasText: 'Couldn’t open' })).toHaveCount(0)
    await tray(page).getByRole('button', { name: 'Clear finished' }).click()
    await expect(tray(page)).toHaveCount(0)
  })

  test('downloads the current folder when nothing is selected', async ({ page }) => {
    await openRoot(page)
    await openQuick(page, 'Documents')
    await waitForFolderSizes(page)

    // With no selection the toolbar Download button targets the current folder.
    const downloadBtn = actionButton(page, 'Download')
    await expect(downloadBtn).toHaveAttribute('title', 'Download the current folder “Documents” to this computer')
    await downloadBtn.click()

    const dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 4.22 MB')
    const list = dialog.getByRole('list', { name: 'Items to download' })
    await expect(list).toContainText('Documents')
    await expect(list).toContainText('4.22 MB')
    await expect(dialog.getByLabel('Save to')).toHaveValue('/home/demo/Downloads')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    const card = transferCard(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.transfer__title')).toHaveText('Documents')
    await expect(card).toHaveAttribute('aria-label', /^Documents: (Preparing|Downloading)$/)
    await expect(card).toHaveAttribute('aria-label', 'Documents: Downloading', { timeout: 5_000 })
    const bar = progressBar(page, 'Documents')
    const liveText = (await card.innerText()).replace(/\s+/g, ' ')
    const early = Number(await bar.getAttribute('aria-valuenow'))
    expect(early).toBeGreaterThanOrEqual(0)
    expect(early).toBeLessThan(100)
    expect(liveText).toMatch(/\d+ \/ 11 files/)
    expect(liveText).toMatch(/\d+ of 11 files done/)
    expect(liveText).toMatch(/\d+s left/)
    expect(liveText).toMatch(
      /notes\.txt|README\.md|budget-2027\.csv|meeting-notes-2026-12-18\.md|contacts-backup\.json|reading-list\.txt|passport-scan\.pdf|vehicle-insurance\.pdf|quarterly-report\.pdf|roadmap\.md|config\.yaml/,
    )

    await expect(card).toHaveAttribute('aria-label', 'Documents: Completed', { timeout: 15_000 })
    await expect(bar).toHaveAttribute('aria-valuenow', '100')
    await expect(card.locator('.transfer__foot')).toContainText('11 files saved')
    await expect(card.locator('.transfer__bytes')).toHaveText('4.22 MB total')
    await expect(card.locator('.transfer__stats')).toContainText(/Done in \d+/)
    await expect(speedPill(page)).toHaveCount(0)
    await expect(tray(page)).toContainText('All finished')

    await card.getByRole('button', { name: 'Dismiss' }).click()
    await expect(tray(page)).toHaveCount(0)
  })

  test('downloads multiple selected items with a combined summary and title', async ({ page }) => {
    await openRoot(page)
    await openQuick(page, 'Documents')
    await waitForFolderSizes(page)

    await fileRow(page, 'notes.txt').click()
    await fileRow(page, 'passport-scan.pdf').click({ modifiers: ['ControlOrMeta'] })
    const downloadBtn = actionButton(page, 'Download')
    await expect(downloadBtn).toHaveAttribute('title', 'Download 2 selected items to this computer')
    await downloadBtn.click()

    const dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('2 items · 2.6 MB')
    const list = dialog.getByRole('list', { name: 'Items to download' })
    await expect(list.locator('li')).toHaveCount(2)
    await expect(list).toContainText('notes.txt')
    await expect(list).toContainText('passport-scan.pdf')
    await expect(list).toContainText('2.6 MB')
    await dialog.getByRole('button', { name: 'Download 2 items' }).click()
    await expect(dialog).toHaveCount(0)

    await expect(toast(page, 'Download started')).toBeVisible()
    await expect(toast(page, 'notes.txt + 1 more')).toBeVisible()

    const card = transferCard(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.transfer__title')).toHaveText('notes.txt + 1 more')
    await expect(card).toHaveAttribute('aria-label', 'notes.txt + 1 more: Downloading', { timeout: 5_000 })
    const bar = progressBar(page, 'notes.txt + 1 more')
    const liveText = (await card.innerText()).replace(/\s+/g, ' ')
    expect(liveText).toMatch(/\d+ \/ 2 files/)
    expect(liveText).toMatch(/\d+ of 2 files done/)
    expect(liveText).toMatch(/\d+s left/)

    await expect(card).toHaveAttribute('aria-label', 'notes.txt + 1 more: Completed', { timeout: 15_000 })
    await expect(card.locator('.transfer__foot')).toContainText('2 files saved')
    await expect(card.locator('.transfer__bytes')).toHaveText('2.6 MB total')
    await expect(speedPill(page)).toHaveCount(0)

    await card.getByRole('button', { name: 'Dismiss' }).click()
    await expect(tray(page)).toHaveCount(0)
  })

  test('a large folder download shows increasing MB/s progress with ETA, file info and speed pill, then completes', async ({ page }) => {
    await openRoot(page)
    await waitForFolderSizes(page)

    await fileRow(page, 'DCIM').click()
    await actionButton(page, 'Download').click()
    const dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 159 MB')
    const list = dialog.getByRole('list', { name: 'Items to download' })
    await expect(list).toContainText('DCIM')
    await expect(list).toContainText('159 MB')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    const card = transferCard(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.transfer__title')).toHaveText('DCIM')
    await expect(card).toHaveAttribute('aria-label', 'DCIM: Downloading', { timeout: 6_000 })

    const bar = progressBar(page, 'DCIM')
    await expect(bar).toBeVisible()
    const first = await readProgress(card)
    expect(first.now).toBeGreaterThanOrEqual(0)
    expect(first.now).toBeLessThan(100)
    expect(first.valueText).toBe(`${first.now} percent`)
    expect(first.percentText).toBe(`${first.now}%`)

    // Live speed in MB/s, ETA, current file and file counters.
    await expect(card.locator('.transfer__stat--speed')).toHaveText(/\d+(\.\d+)? MB\/s/)
    await expect(card.locator('.transfer__stats')).toContainText(/\d+s left/)
    await expect(card.locator('.transfer__file-count')).toHaveText(/^\d+ \/ 12 files$/)
    await expect(card.locator('.transfer__file-name')).toHaveText(
      /^(IMG_\d+_\d+\.jpg|VID_\d+_\d+\.mp4|Screenshot_\d+-\d+\.png|\.thumbdata)$/,
    )
    await expect(card.locator('.transfer__foot')).toContainText(/\d+ of 12 files done/)
    await expect(card).toContainText(/\d+(\.\d+)? MB of 159 MB/)

    // Speed pill and status bar mirror the live rate.
    await expect(speedPill(page)).toBeVisible()
    await expect(speedPill(page)).toContainText(/\d+(\.\d+)? MB\/s/)
    await expect(speedPill(page)).toHaveAttribute('aria-label', /^Downloading at .* MB\/s\. Open transfers\.$/)
    await expect(statusBar(page)).toContainText('1 transfer')

    // Accessible value and visible percent increase while the download is running.
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 8_000 }).toBeGreaterThan(first.now)
    const mid = await readProgress(card)
    expect(mid.now).toBeGreaterThan(first.now)
    expect(mid.now).toBeLessThanOrEqual(100)
    if (mid.now < 100) {
      expect(mid.valueText).toBe(`${mid.now} percent`)
      expect(mid.percentText).toBe(`${mid.now}%`)
    }

    // Completion state and cleanup.
    await expect(card).toHaveAttribute('aria-label', 'DCIM: Completed', { timeout: 20_000 })
    const done = await readProgress(card)
    expect(done.now).toBe(100)
    expect(done.valueText).toBe('100 percent')
    await expect(card.locator('.transfer__percent')).toHaveText('100%')
    await expect(card.locator('.transfer__foot')).toContainText('12 files saved')
    await expect(card.locator('.transfer__bytes')).toHaveText('159 MB total')
    await expect(card.locator('.transfer__stats')).toContainText('Avg')
    await expect(card.locator('.transfer__stats')).toContainText(/Done in \d+/)
    await expect(card.getByRole('button', { name: 'Open folder' })).toBeVisible()
    await expect(tray(page)).toContainText('All finished')
    await expect(speedPill(page)).toHaveCount(0)
    await expect(statusBar(page).locator('.statusbar__transfer')).toHaveCount(0)

    await card.getByRole('button', { name: 'Dismiss' }).click()
    await expect(tray(page)).toHaveCount(0)
  })

  test('speed pill announces concurrent download count and returns to singular/zero as jobs are cancelled', async ({ page }) => {
    await openRoot(page)
    await waitForFolderSizes(page)

    // Start the longest mock job first: the whole root folder (Internal storage, 483 MB, ~9s).
    await actionButton(page, 'Download').click()
    let dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 483 MB')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    const rootCard = transferCardNamed(page, 'Internal storage')
    await expect(rootCard).toHaveCount(1)
    await expect(rootCard).toHaveAttribute('aria-label', 'Internal storage: Downloading', { timeout: 6_000 })

    // Start a second, shorter download while the root job is still streaming.
    await fileRow(page, 'DCIM').click()
    await actionButton(page, 'Download').click()
    dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 159 MB')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    const dcimCard = transferCardNamed(page, 'DCIM')
    await expect(dcimCard).toHaveCount(1)
    await expect(transferCard(page)).toHaveCount(2)

    // With two streaming jobs, the pill announces the count and combined speed.
    const pill = speedPill(page)
    await expect(pill).toBeVisible()
    await expect(pill).toHaveAttribute('aria-label', /^2 downloads in progress at .*\/s\. Open transfers\.$/)
    await expect(pill).toHaveAttribute('title', /^2 downloads in progress at .*\/s — open transfers$/)
    await expect(pill.locator('.speed-pill__count')).toHaveText('2')
    await expect(statusBar(page)).toContainText('2 transfers')

    // Cancel the shorter DCIM job: the pill falls back to the singular wording for the remaining job.
    await dcimCard.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dcimCard).toHaveAttribute('aria-label', 'DCIM: Cancelled', { timeout: 5_000 })
    await expect(pill).toHaveAttribute('aria-label', /^Downloading at .*\/s\. Open transfers\.$/)
    await expect(pill).toHaveAttribute('title', 'Download in progress — open transfers')
    await expect(pill.locator('.speed-pill__count')).toHaveCount(0)
    await expect(statusBar(page)).toContainText('1 transfer')

    // Cancel the last active job: active indicators disappear entirely.
    await rootCard.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(rootCard).toHaveAttribute('aria-label', 'Internal storage: Cancelled', { timeout: 5_000 })
    await expect(speedPill(page)).toHaveCount(0)
    await expect(statusBar(page).locator('.statusbar__transfer')).toHaveCount(0)
  })

  test('cancelling an in-flight folder download freezes progress, marks it cancelled and removes active indicators', async ({ page }) => {
    await openRoot(page)
    await waitForFolderSizes(page)

    // Download the whole current folder (Internal storage, ~9s in the mock).
    await actionButton(page, 'Download').click()
    const dialog = modal(page)
    await expect(dialog.locator('.dl-summary__total')).toHaveText('1 item · 483 MB')
    await expect(dialog.getByRole('list', { name: 'Items to download' })).toContainText('Internal storage')
    await dialog.getByRole('button', { name: 'Download 1 item' }).click()
    await expect(dialog).toHaveCount(0)

    const card = transferCard(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.transfer__title')).toHaveText('Internal storage')
    await expect(card).toHaveAttribute('aria-label', 'Internal storage: Downloading', { timeout: 6_000 })

    const bar = progressBar(page, 'Internal storage')
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 6_000 }).toBeGreaterThanOrEqual(2)
    const before = await readProgress(card)
    expect(before.now).toBeLessThan(100)
    await expect(speedPill(page)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()

    // Cancel mid-flight.
    await card.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(card).toHaveAttribute('aria-label', 'Internal storage: Cancelled', { timeout: 5_000 })
    const cancelled = await readProgress(card)
    expect(cancelled.now).toBeGreaterThanOrEqual(before.now)
    expect(cancelled.now).toBeLessThan(100)
    expect(cancelled.valueText).toBe(`${cancelled.now} percent`)
    expect(cancelled.percentText).toBe(`${cancelled.now}%`)

    // Cancelled card: status label and stats, no active buttons and Dismiss available.
    await expect(card.locator('.transfer__stats')).toContainText(/Cancelled( after \d+s)?/)
    await expect(card.locator('.transfer__state-text')).toContainText('No changes were kept for unfinished files')
    await expect(card.locator('.transfer__bytes')).toHaveText(/\d+(\.\d+)? MB of 483 MB/)
    await expect(card.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Open folder' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Dismiss' })).toBeVisible()
    await expect(card.locator('.transfer__stat--speed')).toHaveCount(0)
    await expect(tray(page)).toContainText('All finished')
    await expect(tray(page).getByRole('button', { name: 'Clear finished' })).toBeVisible()

    // Active indicators are gone and progress does not advance any further.
    await expect(speedPill(page)).toHaveCount(0)
    await expect(statusBar(page).locator('.statusbar__transfer')).toHaveCount(0)
    await page.waitForTimeout(800)
    await expect(bar).toHaveAttribute('aria-valuenow', String(cancelled.now))
    await expect(card.locator('.transfer__percent')).toHaveText(`${cancelled.now}%`)

    await card.getByRole('button', { name: 'Dismiss' }).click()
    await expect(tray(page)).toHaveCount(0)
  })
})
