import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_EDITABLE_BYTES, type DownloadProgress } from '../types'
import { __resetMockForTests, mockBackend } from './mock'
import { tauriBackend } from './tauri'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  open: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }))

const DEVICE = '10.251.186.81:5555'
const MB = 1024 * 1024
const DOWNLOADS = '/home/demo/Downloads'

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

beforeEach(() => {
  __resetMockForTests()
})

afterEach(() => {
  __resetMockForTests()
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------
// Demo device and filesystem
// ---------------------------------------------------------------------------

describe('mock demo device', () => {
  it('lists a single connected network device', async () => {
    const devices = await mockBackend.listDevices()
    expect(devices).toHaveLength(1)
    expect(devices[0]).toMatchObject({
      serial: DEVICE,
      state: 'device',
      model: 'SM_M515F',
      product: 'm51nsxx',
      device: 'm51',
      transportId: '1',
      isNetwork: true,
    })
    // Each call returns a fresh copy so UI mutations can't corrupt the seed.
    devices[0].state = 'offline'
    expect((await mockBackend.listDevices())[0].state).toBe('device')
  })

  it('lists the device root and internal storage with rich demo data', async () => {
    const root = await mockBackend.listDirectory(DEVICE, '/')
    expect(root).toMatchObject({ device: DEVICE, path: '/', parent: null })
    expect(root.entries.map((entry) => entry.name)).toEqual(['sdcard', 'system', 'data'])
    expect(root.entries.every((entry) => entry.kind === 'folder' && entry.size === 0)).toBe(true)

    const storage = await mockBackend.listDirectory(DEVICE, '/sdcard')
    expect(storage).toMatchObject({ device: DEVICE, path: '/sdcard', parent: '/' })
    const names = storage.entries.map((entry) => entry.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'DCIM',
        'Download',
        'Documents',
        'Pictures',
        'Music',
        'Movies',
        'Podcasts',
        'Alarms',
        'Android',
        'travel-checklist.md',
        'backup-notes.txt',
        '.nomedia',
      ]),
    )

    // Folders always report size 0 in listings; files report real sizes.
    const folders = storage.entries.filter((entry) => entry.kind === 'folder')
    expect(folders.length).toBeGreaterThanOrEqual(9)
    expect(folders.every((entry) => entry.size === 0 && entry.path === `/sdcard/${entry.name}`)).toBe(true)

    const hidden = storage.entries.find((entry) => entry.name === '.nomedia')
    expect(hidden).toMatchObject({ kind: 'file', size: 0, path: '/sdcard/.nomedia' })
    expect(hidden?.modified).toBeTypeOf('number')

    const checklist = storage.entries.find((entry) => entry.name === 'travel-checklist.md')
    expect(checklist).toMatchObject({ kind: 'file', path: '/sdcard/travel-checklist.md' })
    expect(checklist?.size).toBeGreaterThan(800)
    expect(checklist?.size).toBeLessThan(4096)
    expect(checklist?.modified).toBeTypeOf('number')

    const notes = storage.entries.find((entry) => entry.name === 'backup-notes.txt')
    expect(notes?.size).toBeGreaterThan(1000)

    const hugeLog = storage.entries.find((entry) => entry.name === 'logcat-2026-12-22.txt')
    expect(hugeLog?.size).toBeGreaterThan(MAX_EDITABLE_BYTES)
  })

  it('lists nested folders and rejects missing paths and files', async () => {
    const camera = await mockBackend.listDirectory(DEVICE, '/sdcard/DCIM/Camera/')
    expect(camera.path).toBe('/sdcard/DCIM/Camera')
    expect(camera.parent).toBe('/sdcard/DCIM')
    const names = camera.entries.map((entry) => entry.name)
    expect(names).toEqual([
      'IMG_20261223_093012.jpg',
      'IMG_20261223_093013.jpg',
      'IMG_20261222_174511.jpg',
      'IMG_20261221_140233.jpg',
      'IMG_20261220_101200.jpg',
      'VID_20261222_184500.mp4',
      'VID_20261215_112045.mp4',
    ])
    expect(camera.entries.every((entry) => entry.kind === 'file')).toBe(true)
    expect(camera.entries.every((entry) => entry.path.startsWith('/sdcard/DCIM/Camera/'))).toBe(true)
    const video = camera.entries.find((entry) => entry.name === 'VID_20261222_184500.mp4')
    expect(video?.size).toBeGreaterThan(80 * MB)

    const download = await mockBackend.listDirectory(DEVICE, '/sdcard/Download')
    expect(download.entries.map((entry) => entry.name)).toContain('update-notes.txt')
    expect(download.entries.map((entry) => entry.name)).toContain('F-Droid_1.20.1.apk')

    // Hidden folder and empty folders are still browsable.
    const hiddenFolder = await mockBackend.listDirectory(DEVICE, '/sdcard/DCIM/.thumbnails')
    expect(hiddenFolder.entries.map((entry) => entry.name)).toEqual(['.thumbdata'])
    const emptyFolder = await mockBackend.listDirectory(DEVICE, '/sdcard/Android/obb')
    expect(emptyFolder.entries).toEqual([])
    expect(emptyFolder.parent).toBe('/sdcard/Android')

    await expect(mockBackend.listDirectory(DEVICE, '/sdcard/does-not-exist')).rejects.toThrow(
      /doesn't exist/i,
    )
    await expect(mockBackend.listDirectory(DEVICE, '/sdcard/Documents/notes.txt')).rejects.toThrow(
      /not a folder/i,
    )
  })

  it('computes recursive folder sizes and never throws for missing paths', async () => {
    const sizes = await mockBackend.getFolderSizes(DEVICE, [
      '/sdcard/DCIM',
      '/sdcard/DCIM//Camera/',
      '/sdcard/Documents/Work',
      '/sdcard/Download/update-notes.txt',
      '/sdcard/missing',
      '/sdcard/Android/obb',
    ])

    expect(sizes['/sdcard/DCIM']).toBeGreaterThan(150 * MB)
    expect(sizes['/sdcard/DCIM']).toBeGreaterThan(sizes['/sdcard/DCIM/Camera'])
    expect(sizes['/sdcard/Android/obb']).toBe(0)
    expect(sizes).not.toHaveProperty('/sdcard/missing')
    expect(Object.keys(sizes)).toHaveLength(5)

    const camera = await mockBackend.listDirectory(DEVICE, '/sdcard/DCIM/Camera')
    const cameraSum = camera.entries.reduce((sum, entry) => sum + entry.size, 0)
    expect(sizes['/sdcard/DCIM/Camera']).toBe(cameraSum)

    const screenshotDir = await mockBackend.listDirectory(DEVICE, '/sdcard/DCIM/Screenshots')
    const screenshotSum = screenshotDir.entries.reduce((sum, entry) => sum + entry.size, 0)
    // DCIM also includes the hidden .thumbnails folder.
    expect(sizes['/sdcard/DCIM']).toBe(cameraSum + screenshotSum + 32 * 1024)

    const updateNotes = await mockBackend.listDirectory(DEVICE, '/sdcard/Download')
    const updateEntry = updateNotes.entries.find((entry) => entry.name === 'update-notes.txt')
    expect(sizes['/sdcard/Download/update-notes.txt']).toBe(updateEntry?.size)
    expect(updateEntry?.size).toBeGreaterThan(500)

    // Files can be passed too; folders include nested folders.
    const work = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Documents/Work'])
    expect(work['/sdcard/Documents/Work']).toBeGreaterThan(1.2 * MB)
  })

  it('returns stat-like item details with recursive counts', async () => {
    const sizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/DCIM'])
    const details = await mockBackend.getItemDetails(DEVICE, '/sdcard/DCIM')
    expect(details).toMatchObject({
      path: '/sdcard/DCIM',
      name: 'DCIM',
      kind: 'folder',
      permissions: 'rwxrwx---',
      owner: 'root',
      group: 'everybody',
    })
    expect(details.size).toBe(sizes['/sdcard/DCIM'])
    // Camera + Screenshots + .thumbnails; 7 + 4 camera/screenshot files + .thumbdata.
    expect(details.folderCount).toBe(3)
    expect(details.fileCount).toBe(12)
    expect(details.modified).toBeTypeOf('number')

    const file = await mockBackend.getItemDetails(DEVICE, '/sdcard/Documents/notes.txt')
    expect(file).toMatchObject({
      path: '/sdcard/Documents/notes.txt',
      name: 'notes.txt',
      kind: 'file',
      permissions: 'rw-rw----',
      owner: 'root',
      group: 'everybody',
      fileCount: null,
      folderCount: null,
    })
    expect(file.size).toBeGreaterThan(300)
    expect((await mockBackend.getItemDetails(DEVICE, '/')).kind).toBe('folder')

    await expect(mockBackend.getItemDetails(DEVICE, '/sdcard/nope')).rejects.toThrow(/doesn't exist/i)
  })

  it('returns consistent storage info', async () => {
    const info = await mockBackend.getStorageInfo(DEVICE)
    expect(info.totalBytes).toBe(128 * 1024 * MB)
    expect(info.usedBytes).toBeGreaterThan(80 * 1024 * MB)
    expect(info.usedBytes).toBeLessThan(95 * 1024 * MB)
    expect(info.availableBytes).toBe(info.totalBytes - info.usedBytes)
    expect(info.availableBytes).toBeGreaterThan(0)
    // Fixed values: repeated calls agree.
    expect(await mockBackend.getStorageInfo('any-other-serial')).toEqual(info)
  })
})

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

describe('mock create folder and rename', () => {
  it('creates folders and rejects duplicate names', async () => {
    const created = await mockBackend.createFolder(DEVICE, '/sdcard/Documents', 'New Folder')
    expect(created).toEqual({
      name: 'New Folder',
      path: '/sdcard/Documents/New Folder',
      kind: 'folder',
      size: 0,
      modified: expect.any(Number),
    })

    await expect(
      mockBackend.createFolder(DEVICE, '/sdcard/Documents', 'New Folder'),
    ).rejects.toThrow(/already exists/i)
    await expect(
      mockBackend.createFolder(DEVICE, '/sdcard/Documents/', '  New Folder  '),
    ).rejects.toThrow(/already exists/i)

    // Conflicts against existing files are rejected too; nothing is overwritten.
    await expect(
      mockBackend.createFolder(DEVICE, '/sdcard/Documents', 'notes.txt'),
    ).rejects.toThrow(/already exists/i)

    // Whitespace is trimmed and nested creation works.
    const trimmed = await mockBackend.createFolder(DEVICE, '/sdcard/Documents/New Folder', '  Inner  ')
    expect(trimmed).toMatchObject({ name: 'Inner', path: '/sdcard/Documents/New Folder/Inner' })

    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    const names = listing.entries.map((entry) => entry.name)
    expect(names).toEqual(expect.arrayContaining(['New Folder', 'notes.txt']))
    expect(names).not.toContain('New Folder (1)')
    // The original file was not overwritten.
    expect(listing.entries.find((entry) => entry.name === 'notes.txt')?.kind).toBe('file')
    const fresh = await mockBackend.getItemDetails(DEVICE, '/sdcard/Documents/New Folder')
    expect(fresh).toMatchObject({ size: 0, fileCount: 0, folderCount: 1 })
  })

  it('rejects invalid folder and rename names', async () => {
    const invalidNames = ['', '   ', '.', '..', 'a/b', '/absolute', 'bad\nname', 'tab\there', 'x'.repeat(256)]
    for (const name of invalidNames) {
      await expect(mockBackend.createFolder(DEVICE, '/sdcard/Documents', name)).rejects.toThrow()
    }
    await expect(mockBackend.createFolder(DEVICE, '/sdcard/nope', 'child')).rejects.toThrow(
      /doesn't exist/i,
    )
    await expect(
      mockBackend.createFolder(DEVICE, '/sdcard/Documents/notes.txt', 'child'),
    ).rejects.toThrow(/not a folder/i)
    await expect(
      mockBackend.renameItem(DEVICE, '/sdcard/Documents/notes.txt', '../escape'),
    ).rejects.toThrow()
    await expect(
      mockBackend.renameItem(DEVICE, '/sdcard/Documents/notes.txt', '   '),
    ).rejects.toThrow(/can't be empty/i)

    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(listing.entries.map((entry) => entry.name)).toContain('notes.txt')
    expect(listing.entries).toHaveLength(9)
  })

  it('renames files and folders, updating descendant paths', async () => {
    const original = await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')
    const renamed = await mockBackend.renameItem(DEVICE, '/sdcard/Documents/notes.txt', 'daily-notes.txt')
    expect(renamed).toMatchObject({
      name: 'daily-notes.txt',
      path: '/sdcard/Documents/daily-notes.txt',
      kind: 'file',
      size: original.size,
    })

    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    const names = listing.entries.map((entry) => entry.name)
    expect(names).toContain('daily-notes.txt')
    expect(names).not.toContain('notes.txt')
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/daily-notes.txt')).content).toBe(
      original.content,
    )
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')).rejects.toThrow(
      /doesn't exist/i,
    )

    // Renaming to the same name is a harmless no-op.
    const same = await mockBackend.renameItem(DEVICE, '/sdcard/Documents/daily-notes.txt', 'daily-notes.txt')
    expect(same.path).toBe('/sdcard/Documents/daily-notes.txt')

    // Folder rename moves the whole subtree.
    const beforeSize = (await mockBackend.getItemDetails(DEVICE, '/sdcard/Documents/Work')).size
    const renamedFolder = await mockBackend.renameItem(DEVICE, '/sdcard/Documents/Work', 'Work 2027')
    expect(renamedFolder).toMatchObject({
      name: 'Work 2027',
      path: '/sdcard/Documents/Work 2027',
      kind: 'folder',
      size: 0,
    })
    await expect(mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')).rejects.toThrow(
      /doesn't exist/i,
    )
    const movedListing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work 2027')
    expect(movedListing.entries.map((entry) => entry.name)).toEqual([
      'quarterly-report.pdf',
      'roadmap.md',
      'config.yaml',
    ])
    const roadmap = movedListing.entries.find((entry) => entry.name === 'roadmap.md')
    expect(roadmap?.path).toBe('/sdcard/Documents/Work 2027/roadmap.md')
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/Work 2027/roadmap.md')).content).toContain(
      'Product roadmap',
    )
    const movedSizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Documents/Work 2027'])
    expect(movedSizes['/sdcard/Documents/Work 2027']).toBe(beforeSize)
  })

  it('rejects rename conflicts and protected paths', async () => {
    await expect(
      mockBackend.renameItem(DEVICE, '/sdcard/Documents/notes.txt', 'README.md'),
    ).rejects.toThrow(/already exists/i)
    await expect(mockBackend.renameItem(DEVICE, '/sdcard/missing', 'x')).rejects.toThrow(/doesn't exist/i)

    for (const protectedPath of ['/', '/sdcard', '/sdcard/Android', '/sdcard/Android/data', '/system']) {
      await expect(mockBackend.renameItem(DEVICE, protectedPath, 'renamed')).rejects.toThrow()
    }
    await expect(mockBackend.renameItem(DEVICE, '/', 'root2')).rejects.toThrow(/device root/i)
    await expect(mockBackend.renameItem(DEVICE, '/sdcard', 'storage2')).rejects.toThrow(/protected/i)

    // Everything survived the rejected attempts.
    expect((await mockBackend.listDirectory(DEVICE, '/sdcard/Android')).entries.length).toBeGreaterThan(0)
    expect((await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')).entries.length).toBe(9)
  })
})

describe('mock delete', () => {
  it('deletes files and folder trees', async () => {
    await expect(
      mockBackend.deleteItems(DEVICE, ['/sdcard/Documents/Work', '/sdcard/Documents/notes.txt']),
    ).resolves.toBeUndefined()

    await expect(mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')).rejects.toThrow(
      /doesn't exist/i,
    )
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')).rejects.toThrow(
      /doesn't exist/i,
    )
    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    const names = listing.entries.map((entry) => entry.name)
    expect(names).not.toContain('Work')
    expect(names).not.toContain('notes.txt')
    expect(names).toContain('README.md')

    const sizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Documents/Work'])
    expect(sizes['/sdcard/Documents/Work']).toBeUndefined()
    await expect(mockBackend.deleteItems(DEVICE, [])).resolves.toBeUndefined()
    await expect(mockBackend.deleteItems(DEVICE, ['/sdcard/nope'])).rejects.toThrow(/doesn't exist/i)
    expect(await mockBackend.listDevices()).toHaveLength(1)
  })

  it('rejects protected paths and validates the whole batch first', async () => {
    for (const protectedPath of ['/', '/sdcard', '/sdcard/Android', '/sdcard/Android/data', '/system', '/system/bin']) {
      await expect(mockBackend.deleteItems(DEVICE, [protectedPath])).rejects.toThrow()
    }
    await expect(mockBackend.deleteItems(DEVICE, ['/'])).rejects.toThrow(/device root/i)
    await expect(mockBackend.deleteItems(DEVICE, ['/sdcard'])).rejects.toThrow(/protected/i)

    // The valid path in a rejected batch must not be deleted.
    await expect(
      mockBackend.deleteItems(DEVICE, ['/sdcard/Documents/README.md', '/sdcard/Android']),
    ).rejects.toThrow(/protected/i)
    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(listing.entries.map((entry) => entry.name)).toContain('README.md')

    await expect(
      mockBackend.deleteItems(DEVICE, ['/sdcard/Documents/README.md', '/sdcard/missing']),
    ).rejects.toThrow(/doesn't exist/i)
    expect((await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')).entries).toHaveLength(9)

    // Contents inside protected folders can still be removed.
    await expect(
      mockBackend.deleteItems(DEVICE, ['/sdcard/Android/data/com.example.notes/cache/session.tmp']),
    ).resolves.toBeUndefined()
  })
})

describe('mock paste (copy and cut)', () => {
  it('copies files with content and auto-renames conflicts', async () => {
    const original = await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')
    const first = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Download', false)
    expect(first.newPaths).toEqual(['/sdcard/Download/notes.txt'])

    const copy = await mockBackend.readTextFile(DEVICE, '/sdcard/Download/notes.txt')
    expect(copy.content).toBe(original.content)
    expect(copy.size).toBe(original.size)

    const second = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Download', false)
    expect(second.newPaths).toEqual(['/sdcard/Download/notes (1).txt'])
    const third = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Download', false)
    expect(third.newPaths).toEqual(['/sdcard/Download/notes (2).txt'])

    // Copying inside the same folder also auto-renames.
    const sameFolder = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Documents', false)
    expect(sameFolder.newPaths).toEqual(['/sdcard/Documents/notes (1).txt'])

    // Originals are untouched.
    const docs = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(docs.entries.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['notes.txt', 'notes (1).txt']),
    )
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')).content).toBe(original.content)
  })

  it('copies folders recursively and preserves sizes', async () => {
    const originalSizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Documents/Work'])
    const copied = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/Work'], '/sdcard/Download', false)
    expect(copied.newPaths).toEqual(['/sdcard/Download/Work'])

    const copyListing = await mockBackend.listDirectory(DEVICE, '/sdcard/Download/Work')
    expect(copyListing.entries.map((entry) => entry.name)).toEqual([
      'quarterly-report.pdf',
      'roadmap.md',
      'config.yaml',
    ])
    expect(copyListing.entries.map((entry) => entry.path)).toEqual([
      '/sdcard/Download/Work/quarterly-report.pdf',
      '/sdcard/Download/Work/roadmap.md',
      '/sdcard/Download/Work/config.yaml',
    ])
    const copiedSizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Download/Work'])
    expect(copiedSizes['/sdcard/Download/Work']).toBe(originalSizes['/sdcard/Documents/Work'])

    const copiedDetails = await mockBackend.getItemDetails(DEVICE, '/sdcard/Download/Work')
    expect(copiedDetails.fileCount).toBe(3)
    expect(copiedDetails.folderCount).toBe(0)
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Download/Work/roadmap.md')).content).toContain(
      'Product roadmap',
    )

    // Source is untouched and a second copy is auto-renamed as a folder.
    const sourceListing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')
    expect(sourceListing.entries).toHaveLength(3)
    const second = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/Work'], '/sdcard/Download', false)
    expect(second.newPaths).toEqual(['/sdcard/Download/Work (1)'])
    const secondSizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Download/Work (1)'])
    expect(secondSizes['/sdcard/Download/Work (1)']).toBe(originalSizes['/sdcard/Documents/Work'])

    // Deep copy of a folder that contains subfolders.
    const deepCopy = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Pictures', false)
    expect(deepCopy.newPaths).toEqual(['/sdcard/Pictures/Documents'])
    const nested = await mockBackend.readTextFile(DEVICE, '/sdcard/Pictures/Documents/Work/roadmap.md')
    expect(nested.content).toContain('Product roadmap')
    const sizes = await mockBackend.getFolderSizes(DEVICE, [
      '/sdcard/Documents',
      '/sdcard/Pictures/Documents',
    ])
    expect(sizes['/sdcard/Pictures/Documents']).toBe(sizes['/sdcard/Documents'])
  })

  it('copies multiple sources in one batch and rejects invalid destinations', async () => {
    const batch = await mockBackend.pasteItems(
      DEVICE,
      ['/sdcard/Documents/notes.txt', '/sdcard/Documents/README.md', '/sdcard/Documents/notes.txt'],
      '/sdcard/Download',
      false,
    )
    expect(batch.newPaths).toEqual(['/sdcard/Download/notes.txt', '/sdcard/Download/README.md'])

    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/missing', false),
    ).rejects.toThrow(/destination folder/i)
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Documents/notes.txt', false),
    ).rejects.toThrow(/not a folder/i)
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/missing'], '/sdcard/Download', false),
    ).rejects.toThrow(/doesn't exist/i)
    await expect(
      mockBackend.pasteItems(DEVICE, [], '/sdcard/Download', false),
    ).resolves.toEqual({ newPaths: [] })
  })

  it('rejects copying a folder into itself or a descendant', async () => {
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Documents', false),
    ).rejects.toThrow(/into itself/i)
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Documents/Work', false),
    ).rejects.toThrow(/into itself/i)
    // A destination that doesn't exist yet is reported before anything else.
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Documents/Work/deeper', false),
    ).rejects.toThrow(/destination folder/i)

    const docs = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(docs.entries.map((entry) => entry.name)).not.toContain('Documents')
    expect(docs.entries).toHaveLength(9)
    const work = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')
    expect(work.entries.map((entry) => entry.name)).toEqual([
      'quarterly-report.pdf',
      'roadmap.md',
      'config.yaml',
    ])
  })

  it('cuts files and folders, moving descendants and keeping content', async () => {
    const original = await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')
    const cut = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Download', true)
    expect(cut.newPaths).toEqual(['/sdcard/Download/notes.txt'])
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')).rejects.toThrow(
      /doesn't exist/i,
    )
    const moved = await mockBackend.readTextFile(DEVICE, '/sdcard/Download/notes.txt')
    expect(moved.content).toBe(original.content)
    expect(moved.modified).toBe(original.modified)

    const cutFolder = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/Work'], '/sdcard/Pictures', true)
    expect(cutFolder.newPaths).toEqual(['/sdcard/Pictures/Work'])
    await expect(mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')).rejects.toThrow(
      /doesn't exist/i,
    )
    const docs = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(docs.entries.map((entry) => entry.name)).not.toContain('Work')
    expect(docs.entries.map((entry) => entry.name)).toContain('README.md')

    const workListing = await mockBackend.listDirectory(DEVICE, '/sdcard/Pictures/Work')
    expect(workListing.entries.map((entry) => entry.name)).toEqual([
      'quarterly-report.pdf',
      'roadmap.md',
      'config.yaml',
    ])
    expect(workListing.entries.every((entry) => entry.path.startsWith('/sdcard/Pictures/Work/'))).toBe(true)
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Pictures/Work/roadmap.md')).content).toContain(
      'Product roadmap',
    )
    const workDetails = await mockBackend.getItemDetails(DEVICE, '/sdcard/Pictures/Work')
    expect(workDetails.fileCount).toBe(3)
    expect(workDetails.folderCount).toBe(0)
  })

  it('auto-renames cut conflicts and rejects cut into the same parent', async () => {
    // Put a copy of README.md into Download first, then cut the original there.
    const copied = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/README.md'], '/sdcard/Download', false)
    expect(copied.newPaths).toEqual(['/sdcard/Download/README.md'])

    const moved = await mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/README.md'], '/sdcard/Download', true)
    expect(moved.newPaths).toEqual(['/sdcard/Download/README (1).md'])
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/Documents/README.md')).rejects.toThrow(
      /doesn't exist/i,
    )
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Download/README.md')).content).toContain(
      'Demo Documents',
    )
    expect((await mockBackend.readTextFile(DEVICE, '/sdcard/Download/README (1).md')).content).toContain(
      'Demo Documents',
    )

    // Cutting into the folder the item already lives in is rejected.
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/notes.txt'], '/sdcard/Documents', true),
    ).rejects.toThrow(/already in/i)
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents/Work'], '/sdcard/Documents/', true),
    ).rejects.toThrow(/already in/i)
    const docs = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(docs.entries.map((entry) => entry.name)).toContain('notes.txt')
    expect(docs.entries.map((entry) => entry.name)).toContain('Work')
  })

  it('rejects moving protected paths, descendants and nested selections', async () => {
    for (const protectedPath of ['/', '/sdcard', '/sdcard/Android', '/sdcard/Android/data', '/system']) {
      await expect(
        mockBackend.pasteItems(DEVICE, [protectedPath], '/sdcard/Download', true),
      ).rejects.toThrow()
    }
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Documents/Work', true),
    ).rejects.toThrow(/into itself/i)
    await expect(
      mockBackend.pasteItems(DEVICE, ['/sdcard/Documents'], '/sdcard/Documents', true),
    ).rejects.toThrow(/into itself/i)

    // A folder and one of its children cannot be pasted together.
    await expect(
      mockBackend.pasteItems(
        DEVICE,
        ['/sdcard/Documents', '/sdcard/Documents/notes.txt'],
        '/sdcard/Download',
        true,
      ),
    ).rejects.toThrow(/at the same time/i)
    await expect(
      mockBackend.pasteItems(
        DEVICE,
        ['/sdcard/Documents', '/sdcard/Documents/Work'],
        '/sdcard/Download',
        false,
      ),
    ).rejects.toThrow(/at the same time/i)

    // Nothing was moved by the rejected attempts.
    const docs = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    expect(docs.entries).toHaveLength(9)
    const work = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents/Work')
    expect(work.entries).toHaveLength(3)
    const download = await mockBackend.listDirectory(DEVICE, '/sdcard/Download')
    expect(download.entries.map((entry) => entry.name)).not.toContain('Documents')
    expect(download.entries.map((entry) => entry.name)).not.toContain('notes.txt')
  })
})

// ---------------------------------------------------------------------------
// Text files
// ---------------------------------------------------------------------------

describe('mock text files', () => {
  it('reads seeded text content and metadata', async () => {
    const notes = await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/notes.txt')
    expect(notes.content).toContain('Project notes')
    expect(notes.size).toBe(byteLength(notes.content))
    expect(notes.modified).toBeTypeOf('number')

    const checklist = await mockBackend.readTextFile(DEVICE, '/sdcard/travel-checklist.md')
    expect(checklist.content).toContain('Lisbon')
    expect(checklist.size).toBe(byteLength(checklist.content))

    const backup = await mockBackend.readTextFile(DEVICE, '/sdcard/backup-notes.txt')
    expect(backup.content).toContain('BACKUP NOTES')

    const config = await mockBackend.readTextFile(DEVICE, '/sdcard/Documents/Work/config.yaml')
    expect(config.content).toContain('previewMode: auto')

    // Zero-byte text-ish file reads back as empty text.
    const nomedia = await mockBackend.readTextFile(DEVICE, '/sdcard/.nomedia')
    expect(nomedia).toMatchObject({ content: '', size: 0 })
  })

  it('round-trips writes, updating size, listing and folder totals', async () => {
    const path = '/sdcard/Documents/README.md'
    const before = await mockBackend.readTextFile(DEVICE, path)
    const content = '# Updated README\n\nSaved from the demo editor. 🚀\n'
    const size = byteLength(content)

    const written = await mockBackend.writeTextFile(DEVICE, path, content)
    expect(written).toEqual({
      name: 'README.md',
      path,
      kind: 'file',
      size,
      modified: expect.any(Number),
    })
    expect(written.modified).toBeGreaterThanOrEqual(before.modified ?? 0)

    const after = await mockBackend.readTextFile(DEVICE, path)
    expect(after).toEqual({ content, size, modified: written.modified })
    expect(after.size).toBe(size)
    expect(after.size).not.toBe(byteLength('# Demo Documents')) // multi-byte emoji counted correctly

    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/Documents')
    const entry = listing.entries.find((candidate) => candidate.name === 'README.md')
    expect(entry).toMatchObject({ size, modified: written.modified })

    const sizes = await mockBackend.getFolderSizes(DEVICE, [path])
    expect(sizes[path]).toBe(size)

    // Writing an empty string is allowed and shrinks the file to zero bytes.
    const emptied = await mockBackend.writeTextFile(DEVICE, path, '')
    expect(emptied.size).toBe(0)
    expect((await mockBackend.readTextFile(DEVICE, path)).content).toBe('')
  })

  it('accepts exactly the 2 MB limit and rejects anything larger', async () => {
    const path = '/sdcard/Documents/notes.txt'
    const before = await mockBackend.readTextFile(DEVICE, path)

    const tooBig = 'a'.repeat(MAX_EDITABLE_BYTES + 1)
    await expect(mockBackend.writeTextFile(DEVICE, path, tooBig)).rejects.toThrow(/too large/i)
    const unchanged = await mockBackend.readTextFile(DEVICE, path)
    expect(unchanged.content).toBe(before.content)
    expect(unchanged.size).toBe(before.size)

    const exact = 'b'.repeat(MAX_EDITABLE_BYTES)
    const written = await mockBackend.writeTextFile(DEVICE, path, exact)
    expect(written.size).toBe(MAX_EDITABLE_BYTES)
    expect((await mockBackend.readTextFile(DEVICE, path)).size).toBe(MAX_EDITABLE_BYTES)

    // Seeded file above the limit is refused for reading, not truncated.
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/logcat-2026-12-22.txt')).rejects.toThrow(
      /too large/i,
    )
  })

  it('rejects binary files, folders and missing paths', async () => {
    // Small binary file: size passes, content check refuses it.
    await expect(
      mockBackend.readTextFile(DEVICE, '/sdcard/Alarms/morning-alarm.mp3'),
    ).rejects.toThrow(/plain-text/i)
    await expect(
      mockBackend.readTextFile(DEVICE, '/sdcard/DCIM/.thumbnails/.thumbdata'),
    ).rejects.toThrow(/plain-text/i)
    // Large binary file is refused by the size guard first.
    await expect(
      mockBackend.readTextFile(DEVICE, '/sdcard/DCIM/Camera/IMG_20261223_093012.jpg'),
    ).rejects.toThrow(/too large/i)
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/Documents')).rejects.toThrow(/folder/i)
    await expect(mockBackend.readTextFile(DEVICE, '/sdcard/nope.txt')).rejects.toThrow(/doesn't exist/i)
    await expect(
      mockBackend.writeTextFile(DEVICE, '/sdcard/Documents', 'hello'),
    ).rejects.toThrow(/folder/i)
    await expect(
      mockBackend.writeTextFile(DEVICE, '/sdcard/nope.txt', 'hello'),
    ).rejects.toThrow(/doesn't exist/i)

    // Failed writes leave the binary file untouched.
    const listing = await mockBackend.listDirectory(DEVICE, '/sdcard/DCIM/Camera')
    const photo = listing.entries.find((entry) => entry.name === 'IMG_20261223_093012.jpg')
    expect(photo?.size).toBeGreaterThan(4 * MB)
  })
})

// ---------------------------------------------------------------------------
// Download simulation
// ---------------------------------------------------------------------------

describe('mock downloads', () => {
  it('streams progress for a small file and completes', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    const { jobId } = await mockBackend.startDownload(
      DEVICE,
      ['/sdcard/Documents/notes.txt'],
      DOWNLOADS,
    )
    expect(jobId).toBe('demo-download-1')
    expect(events).toHaveLength(1)
    const preparing = events[0]
    expect(preparing).toMatchObject({
      jobId,
      status: 'preparing',
      bytesDownloaded: 0,
      currentFile: 'notes.txt',
      currentFileBytes: 0,
      currentFileTotal: preparing.totalBytes,
      filesDone: 0,
      filesTotal: 1,
      destination: DOWNLOADS,
      elapsedMs: 0,
      speedBps: 0,
      averageSpeedBps: 0,
      error: null,
    })
    const total = preparing.totalBytes
    expect(total).toBeGreaterThan(300)

    await vi.advanceTimersByTimeAsync(500)
    const mid = events[events.length - 1]
    expect(mid.status).toBe('downloading')
    expect(mid.jobId).toBe(jobId)
    expect(mid.elapsedMs).toBe(500)
    expect(mid.totalBytes).toBe(total)
    expect(mid.bytesDownloaded).toBeGreaterThan(0)
    expect(mid.bytesDownloaded).toBeLessThan(total)
    expect(mid.currentFile).toBe('notes.txt')
    expect(mid.currentFileBytes).toBe(mid.bytesDownloaded)
    expect(mid.currentFileTotal).toBe(total)
    expect(mid.filesDone).toBe(0)
    expect(mid.filesTotal).toBe(1)
    expect(mid.speedBps).toBeGreaterThan(0)
    expect(mid.averageSpeedBps).toBeGreaterThan(0)
    expect(mid.error).toBeNull()

    await vi.advanceTimersByTimeAsync(1000)
    const last = events[events.length - 1]
    expect(last.status).toBe('completed')
    expect(last.jobId).toBe(jobId)
    expect(last.bytesDownloaded).toBe(total)
    expect(last.totalBytes).toBe(total)
    expect(last.speedBps).toBe(0)
    expect(last.averageSpeedBps).toBeGreaterThan(0)
    expect(last.currentFile).toBeNull()
    expect(last.currentFileBytes).toBe(0)
    expect(last.currentFileTotal).toBe(0)
    expect(last.filesDone).toBe(1)
    expect(last.filesTotal).toBe(1)
    expect(last.destination).toBe(DOWNLOADS)
    expect(last.elapsedMs).toBeGreaterThanOrEqual(1200)
    expect(last.elapsedMs).toBeLessThanOrEqual(1500)
    expect(last.error).toBeNull()

    // Bytes never go backwards and every downloading tick is below the total.
    const statuses = events.map((event) => event.status)
    expect(statuses[0]).toBe('preparing')
    expect(statuses[statuses.length - 1]).toBe('completed')
    expect(statuses.filter((status) => status === 'downloading').length).toBeGreaterThanOrEqual(3)
    for (let index = 1; index < events.length; index += 1) {
      expect(events[index].bytesDownloaded).toBeGreaterThanOrEqual(events[index - 1].bytesDownloaded)
      expect(events[index].jobId).toBe(jobId)
    }
    for (const event of events.filter((candidate) => candidate.status === 'downloading')) {
      expect(event.bytesDownloaded).toBeLessThan(total)
      expect(event.speedBps).toBeGreaterThanOrEqual(0)
    }

    // No timers remain and no further events arrive.
    expect(vi.getTimerCount()).toBe(0)
    const countAfterCompletion = events.length
    await vi.advanceTimersByTimeAsync(2000)
    expect(events).toHaveLength(countAfterCompletion)
    unsubscribe()
  })

  it('streams folder downloads through each file with consistent aggregates', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))
    const folderSizes = await mockBackend.getFolderSizes(DEVICE, ['/sdcard/Podcasts'])

    const { jobId } = await mockBackend.startDownload(DEVICE, ['/sdcard/Podcasts'], DOWNLOADS)
    const preparing = events[0]
    expect(preparing).toMatchObject({
      jobId,
      status: 'preparing',
      filesTotal: 3,
      totalBytes: folderSizes['/sdcard/Podcasts'],
      currentFile: 'Tech Weekly - Episode 142.mp3',
      filesDone: 0,
    })

    // 31 MB at 24-42 MB/s is clamped to at most ~1.3 s, so 2 s completes it.
    await vi.advanceTimersByTimeAsync(2000)
    const downloading = events.filter((event) => event.status === 'downloading')
    expect(downloading.length).toBeGreaterThanOrEqual(3)
    expect(downloading[0].currentFile).toBe('Tech Weekly - Episode 142.mp3')
    expect(new Set(downloading.map((event) => event.currentFile))).toEqual(
      new Set(['Tech Weekly - Episode 142.mp3', 'Design Notes - Episode 37.mp3']),
    )
    expect(downloading[0].filesDone).toBe(0)
    // Progress passes the first file (18.4 MB of ~31 MB) before finishing.
    expect(downloading[downloading.length - 1].filesDone).toBe(1)
    expect(new Set(downloading.map((event) => event.filesDone))).toEqual(new Set([0, 1]))
    for (const event of downloading) {
      expect(event.jobId).toBe(jobId)
      expect(event.filesTotal).toBe(3)
      expect(event.totalBytes).toBe(folderSizes['/sdcard/Podcasts'])
      expect(event.speedBps).toBeGreaterThan(0)
      expect(event.currentFileTotal).toBeGreaterThan(0)
      expect(event.currentFileBytes).toBeGreaterThan(0)
      expect(event.currentFileBytes).toBeLessThan(event.currentFileTotal)
    }

    const last = events[events.length - 1]
    expect(last).toMatchObject({
      jobId,
      status: 'completed',
      bytesDownloaded: folderSizes['/sdcard/Podcasts'],
      totalBytes: folderSizes['/sdcard/Podcasts'],
      filesDone: 3,
      filesTotal: 3,
      currentFile: null,
      speedBps: 0,
      error: null,
    })
    expect(last.averageSpeedBps).toBeGreaterThan(0)
    expect(last.elapsedMs).toBeLessThanOrEqual(2000)
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('issues unique job ids and unique local names per destination', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    const first = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], DOWNLOADS)
    const second = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], `${DOWNLOADS}/`)
    const third = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], '/home/demo/Desktop')
    expect(new Set([first.jobId, second.jobId, third.jobId]).size).toBe(3)
    expect(first.jobId).toBe('demo-download-1')

    const preparingFor = (jobId: string) =>
      events.find((event) => event.jobId === jobId && event.status === 'preparing')
    expect(preparingFor(first.jobId)).toMatchObject({
      currentFile: 'notes.txt',
      destination: DOWNLOADS,
    })
    // Trailing slash normalizes to the same destination, so the name is deduped.
    expect(preparingFor(second.jobId)).toMatchObject({
      currentFile: 'notes (1).txt',
      destination: DOWNLOADS,
    })
    // A different destination gets its own name set.
    expect(preparingFor(third.jobId)).toMatchObject({
      currentFile: 'notes.txt',
      destination: '/home/demo/Desktop',
    })

    await vi.advanceTimersByTimeAsync(1500)
    for (const jobId of [first.jobId, second.jobId, third.jobId]) {
      const finalEvent = events.filter((event) => event.jobId === jobId).pop()
      expect(finalEvent?.status).toBe('completed')
      expect(finalEvent?.bytesDownloaded).toBe(finalEvent?.totalBytes)
    }
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('completes downloads that contain no files', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    const { jobId } = await mockBackend.startDownload(DEVICE, ['/sdcard/Android/obb'], DOWNLOADS)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      jobId,
      status: 'preparing',
      bytesDownloaded: 0,
      totalBytes: 0,
      filesDone: 0,
      filesTotal: 0,
      currentFile: null,
    })

    await vi.advanceTimersByTimeAsync(600)
    const completed = events.find((event) => event.status === 'completed')
    expect(completed).toMatchObject({
      jobId,
      status: 'completed',
      bytesDownloaded: 0,
      totalBytes: 0,
      filesDone: 0,
      filesTotal: 0,
      currentFile: null,
      speedBps: 0,
      averageSpeedBps: 0,
      error: null,
    })
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('cancels an active download and stops emitting events', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    const { jobId } = await mockBackend.startDownload(
      DEVICE,
      ['/sdcard/DCIM/Camera/VID_20261222_184500.mp4'],
      DOWNLOADS,
    )
    const total = events[0].totalBytes
    expect(events[0].currentFile).toBe('VID_20261222_184500.mp4')

    await vi.advanceTimersByTimeAsync(300)
    const before = events[events.length - 1]
    expect(before.status).toBe('downloading')
    expect(before.bytesDownloaded).toBeGreaterThan(0)
    expect(before.bytesDownloaded).toBeLessThan(total)

    await mockBackend.cancelDownload(jobId)
    const cancelled = events[events.length - 1]
    expect(cancelled).toMatchObject({
      jobId,
      status: 'cancelled',
      bytesDownloaded: before.bytesDownloaded,
      totalBytes: total,
      speedBps: 0,
      currentFile: 'VID_20261222_184500.mp4',
      filesDone: 0,
      filesTotal: 1,
      destination: DOWNLOADS,
      elapsedMs: 300,
      error: null,
    })
    expect(cancelled.averageSpeedBps).toBeGreaterThan(0)
    expect(cancelled.bytesDownloaded).toBeLessThan(total)

    // No timer survives the cancel and nothing else is emitted.
    expect(vi.getTimerCount()).toBe(0)
    const countAfterCancel = events.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(events).toHaveLength(countAfterCancel)
    expect(events.some((event) => event.status === 'completed')).toBe(false)

    // Cancelling again, or cancelling an unknown job, is a harmless no-op.
    await mockBackend.cancelDownload(jobId)
    await mockBackend.cancelDownload('demo-download-unknown')
    expect(events).toHaveLength(countAfterCancel)
    unsubscribe()
  })

  it('ignores cancel for jobs that already completed', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    const { jobId } = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], DOWNLOADS)
    await vi.advanceTimersByTimeAsync(1500)
    expect(events[events.length - 1].status).toBe('completed')
    const countAfterCompletion = events.length

    await mockBackend.cancelDownload(jobId)
    await mockBackend.cancelDownload('does-not-exist')
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toHaveLength(countAfterCompletion)
    expect(events.some((event) => event.status === 'cancelled')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
  })

  it('stops notifying unsubscribed handlers, and isolates throwing handlers', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))
    const throwing = await mockBackend.onDownloadProgress(() => {
      throw new Error('listener failure')
    })

    unsubscribe()
    const { jobId } = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], DOWNLOADS)
    await vi.advanceTimersByTimeAsync(1500)
    expect(events).toHaveLength(0)

    // The throwing listener didn't prevent the job from completing.
    const allEvents: DownloadProgress[] = []
    const collector = await mockBackend.onDownloadProgress((progress) => allEvents.push(progress))
    const second = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], DOWNLOADS)
    expect(second.jobId).not.toBe(jobId)
    await vi.advanceTimersByTimeAsync(1500)
    expect(allEvents[allEvents.length - 1]?.status).toBe('completed')
    expect(allEvents[allEvents.length - 1]?.jobId).toBe(second.jobId)
    expect(vi.getTimerCount()).toBe(0)
    throwing()
    collector()
  })

  it('rejects missing sources and empty selections without starting a job', async () => {
    vi.useFakeTimers()
    const events: DownloadProgress[] = []
    const unsubscribe = await mockBackend.onDownloadProgress((progress) => events.push(progress))

    await expect(
      mockBackend.startDownload(DEVICE, ['/sdcard/does-not-exist'], DOWNLOADS),
    ).rejects.toThrow(/doesn't exist/i)
    await expect(mockBackend.startDownload(DEVICE, [], DOWNLOADS)).rejects.toThrow(/at least one/i)
    await expect(
      mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], '   '),
    ).rejects.toThrow(/download folder/i)
    expect(events).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    // The failed attempts did not consume a job id or a local filename.
    const { jobId } = await mockBackend.startDownload(DEVICE, ['/sdcard/Documents/notes.txt'], DOWNLOADS)
    expect(jobId).toBe('demo-download-1')
    expect(events[0].currentFile).toBe('notes.txt')
    await mockBackend.cancelDownload(jobId)
    unsubscribe()
  })

  it('implements the demo folder picker, default directory and reveal', async () => {
    expect(await mockBackend.defaultDownloadDir()).toBe(DOWNLOADS)
    expect(await mockBackend.pickFolder()).toBe(DOWNLOADS)
    expect(await mockBackend.pickFolder('')).toBe(DOWNLOADS)
    expect(await mockBackend.pickFolder(undefined)).toBe(DOWNLOADS)
    // Picking when the default is already selected moves to a different folder
    // so the destination visibly changes without a native dialog.
    expect(await mockBackend.pickFolder(DOWNLOADS)).toBe('/home/demo/Desktop')
    expect(await mockBackend.pickFolder(`${DOWNLOADS}/`)).toBe('/home/demo/Desktop')
    expect(await mockBackend.pickFolder('/home/demo/Desktop')).toBe('/home/demo/Desktop')
    expect(await mockBackend.pickFolder('/home/other/Exports')).toBe('/home/other/Exports')
    await expect(mockBackend.revealDownload(`${DOWNLOADS}/notes.txt`)).resolves.toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Tauri adapter forwarding
// ---------------------------------------------------------------------------

describe('tauri adapter', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    mocks.listen.mockReset()
    mocks.open.mockReset()
  })

  it('forwards every backend method to the matching Rust command with camelCase args', async () => {
    mocks.invoke.mockResolvedValue(undefined)

    await tauriBackend.listDevices()
    expect(mocks.invoke).toHaveBeenLastCalledWith('list_devices')

    await tauriBackend.listDirectory('dev', '/sdcard')
    expect(mocks.invoke).toHaveBeenLastCalledWith('list_directory', { device: 'dev', path: '/sdcard' })

    await tauriBackend.getFolderSizes('dev', ['/sdcard/DCIM'])
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_folder_sizes', {
      device: 'dev',
      paths: ['/sdcard/DCIM'],
    })

    await tauriBackend.getStorageInfo('dev')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_storage_info', { device: 'dev' })

    await tauriBackend.getItemDetails('dev', '/sdcard/DCIM')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_item_details', {
      device: 'dev',
      path: '/sdcard/DCIM',
    })

    await tauriBackend.createFolder('dev', '/sdcard', 'New')
    expect(mocks.invoke).toHaveBeenLastCalledWith('create_folder', {
      device: 'dev',
      parent: '/sdcard',
      name: 'New',
    })

    await tauriBackend.renameItem('dev', '/sdcard/a', 'b')
    expect(mocks.invoke).toHaveBeenLastCalledWith('rename_item', {
      device: 'dev',
      path: '/sdcard/a',
      newName: 'b',
    })

    await tauriBackend.deleteItems('dev', ['/sdcard/a'])
    expect(mocks.invoke).toHaveBeenLastCalledWith('delete_items', {
      device: 'dev',
      paths: ['/sdcard/a'],
    })

    await tauriBackend.pasteItems('dev', ['/sdcard/a'], '/sdcard/Download', true)
    expect(mocks.invoke).toHaveBeenLastCalledWith('paste_items', {
      device: 'dev',
      sources: ['/sdcard/a'],
      destDir: '/sdcard/Download',
      cut: true,
    })

    await tauriBackend.readTextFile('dev', '/sdcard/a.txt')
    expect(mocks.invoke).toHaveBeenLastCalledWith('read_text_file', {
      device: 'dev',
      path: '/sdcard/a.txt',
    })

    await tauriBackend.writeTextFile('dev', '/sdcard/a.txt', 'hello')
    expect(mocks.invoke).toHaveBeenLastCalledWith('write_text_file', {
      device: 'dev',
      path: '/sdcard/a.txt',
      content: 'hello',
    })

    await tauriBackend.startDownload('dev', ['/sdcard/a.txt'], '/home/demo/Downloads')
    expect(mocks.invoke).toHaveBeenLastCalledWith('start_download', {
      device: 'dev',
      paths: ['/sdcard/a.txt'],
      destDir: '/home/demo/Downloads',
    })

    await tauriBackend.cancelDownload('job-1')
    expect(mocks.invoke).toHaveBeenLastCalledWith('cancel_download', { jobId: 'job-1' })

    await tauriBackend.defaultDownloadDir()
    expect(mocks.invoke).toHaveBeenLastCalledWith('default_download_dir')

    await tauriBackend.revealDownload('/home/demo/Downloads/a.txt')
    expect(mocks.invoke).toHaveBeenLastCalledWith('reveal_download', {
      path: '/home/demo/Downloads/a.txt',
    })
  })

  it('returns the values resolved by invoke untouched', async () => {
    const devices = [
      {
        serial: 'dev',
        state: 'device',
        model: 'Pixel 9',
        product: 'tokay',
        device: 'tokay',
        transportId: '1',
        isNetwork: false,
      },
    ]
    mocks.invoke.mockResolvedValueOnce(devices)
    expect(await tauriBackend.listDevices()).toBe(devices)

    const storage = { totalBytes: 10, usedBytes: 4, availableBytes: 6 }
    mocks.invoke.mockResolvedValueOnce(storage)
    expect(await tauriBackend.getStorageInfo('dev')).toBe(storage)
  })

  it('uses the native folder picker options and returns null when cancelled', async () => {
    mocks.open.mockResolvedValueOnce('/home/demo/Pictures')
    expect(await tauriBackend.pickFolder('/home/demo/Downloads')).toBe('/home/demo/Pictures')
    expect(mocks.open).toHaveBeenLastCalledWith({
      directory: true,
      multiple: false,
      title: 'Choose download folder',
      defaultPath: '/home/demo/Downloads',
    })

    mocks.open.mockResolvedValueOnce(null)
    expect(await tauriBackend.pickFolder()).toBeNull()
    expect(mocks.open).toHaveBeenLastCalledWith({
      directory: true,
      multiple: false,
      title: 'Choose download folder',
      defaultPath: undefined,
    })
  })

  it('subscribes to download-progress events and returns the unlisten function', async () => {
    const unlisten = vi.fn()
    mocks.listen.mockResolvedValueOnce(unlisten)
    const received: DownloadProgress[] = []
    const handler = (progress: DownloadProgress) => received.push(progress)

    const off = await tauriBackend.onDownloadProgress(handler)
    expect(mocks.listen).toHaveBeenCalledTimes(1)
    expect(mocks.listen).toHaveBeenCalledWith('download-progress', expect.any(Function))

    const callback = mocks.listen.mock.calls[0]?.[1] as (event: { payload: DownloadProgress }) => void
    const payload: DownloadProgress = {
      jobId: 'job-1',
      status: 'downloading',
      bytesDownloaded: 10,
      totalBytes: 100,
      speedBps: 5,
      averageSpeedBps: 5,
      currentFile: 'a.txt',
      currentFileBytes: 10,
      currentFileTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      destination: '/home/demo/Downloads',
      elapsedMs: 200,
      error: null,
    }
    callback({ payload })
    expect(received).toEqual([payload])
    expect(off).toBe(unlisten)
    off()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})
