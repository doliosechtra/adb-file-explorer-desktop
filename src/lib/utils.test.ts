import { describe, expect, it } from 'vitest'
import {
  compactPath,
  isSameOrDescendant,
  joinRemotePath,
  normalizeRemotePath,
  parentRemotePath,
  pathDisplayName,
  remoteBaseName,
  toBreadcrumbs,
} from './path'
import {
  describeFileType,
  deviceDisplayName,
  formatBytes,
  formatBytesExact,
  formatEta,
  formatModified,
  formatPercent,
  formatSpeed,
  getFileCategory,
  getExtension,
  isEditableFile,
} from './format'
import { filterEntries, sortEntries } from './sort'
import type { FileEntry } from '../types'

describe('remote paths', () => {
  it('normalizes slashes, dots and trailing separators', () => {
    expect(normalizeRemotePath('')).toBe('/')
    expect(normalizeRemotePath('/sdcard//DCIM/')).toBe('/sdcard/DCIM')
    expect(normalizeRemotePath('/sdcard/./DCIM/../Download/')).toBe('/sdcard/Download')
    expect(normalizeRemotePath('/../../etc')).toBe('/etc')
    expect(normalizeRemotePath('/sdcard/My Folder')).toBe('/sdcard/My Folder')
    expect(normalizeRemotePath('/sdcard/trailing ')).toBe('/sdcard/trailing ')
  })

  it('joins and finds parents', () => {
    expect(joinRemotePath('/sdcard', 'DCIM')).toBe('/sdcard/DCIM')
    expect(joinRemotePath('/', 'system')).toBe('/system')
    expect(parentRemotePath('/sdcard/DCIM/Camera')).toBe('/sdcard/DCIM')
    expect(parentRemotePath('/sdcard')).toBe('/')
    expect(parentRemotePath('/')).toBeNull()
    expect(remoteBaseName('/sdcard/My Files/a.txt')).toBe('a.txt')
    expect(remoteBaseName('/')).toBe('/')
  })

  it('detects descendants without prefix false positives', () => {
    expect(isSameOrDescendant('/sdcard/DCIM/Camera', '/sdcard/DCIM')).toBe(true)
    expect(isSameOrDescendant('/sdcard/DCIM', '/sdcard/DCIM')).toBe(true)
    expect(isSameOrDescendant('/sdcard/DCIM2', '/sdcard/DCIM')).toBe(false)
    expect(isSameOrDescendant('/system', '/')).toBe(true)
  })

  it('builds friendly breadcrumbs for internal storage and root paths', () => {
    expect(toBreadcrumbs('/sdcard')).toEqual([{ label: 'Internal storage', path: '/sdcard' }])
    expect(toBreadcrumbs('/sdcard/DCIM/Camera')).toEqual([
      { label: 'Internal storage', path: '/sdcard' },
      { label: 'DCIM', path: '/sdcard/DCIM' },
      { label: 'Camera', path: '/sdcard/DCIM/Camera' },
    ])
    expect(toBreadcrumbs('/storage/emulated/0/Download')[0]).toEqual({ label: 'Internal storage', path: '/storage/emulated/0' })
    expect(toBreadcrumbs('/')).toEqual([{ label: 'Device', path: '/' }])
    expect(toBreadcrumbs('/system/bin')).toEqual([
      { label: 'Device', path: '/' },
      { label: 'system', path: '/system' },
      { label: 'bin', path: '/system/bin' },
    ])
    expect(pathDisplayName('/storage/emulated/0')).toBe('Internal storage')
    expect(pathDisplayName('/sdcard/Download')).toBe('Download')
  })

  it('compacts long paths around an ellipsis', () => {
    const compacted = compactPath('/sdcard/DCIM/Camera/Vacation/2026/IMG_20261223_123456.jpg', 34)
    expect(compacted.length).toBeLessThanOrEqual(34)
    expect(compacted.endsWith('IMG_20261223_123456.jpg')).toBe(true)
    expect(compacted).toContain('…')
  })
})

describe('formatting', () => {
  it('formats byte counts with sensible precision', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB')
    expect(formatBytes(53_433_019)).toBe('51 MB')
    expect(formatBytes(1_250_000_000)).toBe('1.16 GB')
    expect(formatBytes(-1)).toBe('—')
    expect(formatBytes(null)).toBe('—')
    expect(formatBytesExact(1536)).toBe('1,536 bytes')
  })

  it('formats speeds, ETA and percentages', () => {
    expect(formatSpeed(0)).toBe('0 B/s')
    expect(formatSpeed(28_400_000)).toBe('27.1 MB/s')
    expect(formatEta(0)).toBe('0s')
    expect(formatEta(42.2)).toBe('43s')
    expect(formatEta(125)).toBe('2m 05s')
    expect(formatEta(3725)).toBe('1h 02m')
    expect(formatEta(Infinity)).toBe('—')
    expect(formatPercent(0.426)).toBe('43%')
    expect(formatPercent(1.5)).toBe('100%')
  })

  it('formats modified dates relative to today', () => {
    const now = new Date(2026, 11, 23, 15, 30)
    const today = new Date(2026, 11, 23, 9, 5).getTime() / 1000
    const yesterday = new Date(2026, 11, 22, 20, 0).getTime() / 1000
    const earlier = new Date(2026, 7, 1, 8, 45).getTime() / 1000
    const lastYear = new Date(2025, 4, 2, 12, 0).getTime() / 1000
    expect(formatModified(today, now)).toBe('Today, 09:05')
    expect(formatModified(yesterday, now)).toBe('Yesterday, 20:00')
    expect(formatModified(earlier, now)).toBe('Aug 1, 08:45')
    expect(formatModified(lastYear, now)).toBe('May 2, 2025')
    expect(formatModified(null, now)).toBe('—')
  })
})

describe('file classification', () => {
  it('extracts extensions safely', () => {
    expect(getExtension('photo.JPG')).toBe('jpg')
    expect(getExtension('archive.tar.gz')).toBe('gz')
    expect(getExtension('.gitignore')).toBe('')
    expect(getExtension('README')).toBe('')
    expect(getExtension('trailing.')).toBe('')
  })

  it('categorises common Android file types', () => {
    expect(getFileCategory({ kind: 'folder', name: 'DCIM' })).toBe('folder')
    expect(getFileCategory({ kind: 'file', name: 'clip.mp4' })).toBe('video')
    expect(getFileCategory({ kind: 'file', name: 'song.FLAC' })).toBe('audio')
    expect(getFileCategory({ kind: 'file', name: 'report.pdf' })).toBe('document')
    expect(getFileCategory({ kind: 'file', name: 'backup.zip' })).toBe('archive')
    expect(getFileCategory({ kind: 'file', name: 'app.apk' })).toBe('apk')
    expect(getFileCategory({ kind: 'file', name: 'index.tsx' })).toBe('code')
    expect(getFileCategory({ kind: 'file', name: 'notes.txt' })).toBe('text')
    expect(getFileCategory({ kind: 'file', name: 'blob.bin' })).toBe('other')
    expect(describeFileType({ kind: 'file', name: 'photo.png' })).toBe('PNG image')
    expect(describeFileType({ kind: 'file', name: 'app.apk' })).toBe('Android package')
    expect(describeFileType({ kind: 'folder', name: 'DCIM' })).toBe('Folder')
  })

  it('recognises editable text files', () => {
    expect(isEditableFile('notes.txt')).toBe(true)
    expect(isEditableFile('README.md')).toBe(true)
    expect(isEditableFile('config.yaml')).toBe(true)
    expect(isEditableFile('README')).toBe(true)
    expect(isEditableFile('.gitignore')).toBe(true)
    expect(isEditableFile('photo.jpg')).toBe(false)
    expect(isEditableFile('archive.zip')).toBe(false)
    expect(isEditableFile('data.bin')).toBe(false)
  })

  it('prettifies device names', () => {
    expect(deviceDisplayName({ model: 'SM_M515F', serial: 'abc' })).toBe('SM M515F')
    expect(deviceDisplayName({ model: null, serial: '10.0.0.5:5555' })).toBe('10.0.0.5:5555')
  })
})

describe('sorting and filtering', () => {
  const entries: FileEntry[] = [
    { name: 'zeta.txt', path: '/sdcard/zeta.txt', kind: 'file', size: 500, modified: 30 },
    { name: 'Alpha', path: '/sdcard/Alpha', kind: 'folder', size: 0, modified: 10 },
    { name: 'file10.txt', path: '/sdcard/file10.txt', kind: 'file', size: 100, modified: 20 },
    { name: 'file2.txt', path: '/sdcard/file2.txt', kind: 'file', size: 900, modified: 40 },
    { name: 'Beta', path: '/sdcard/Beta', kind: 'folder', size: 0, modified: 50 },
  ]

  it('keeps folders first and natural-sorts names', () => {
    expect(sortEntries(entries, 'name', 'asc').map((e) => e.name)).toEqual([
      'Alpha', 'Beta', 'file2.txt', 'file10.txt', 'zeta.txt',
    ])
    expect(sortEntries(entries, 'name', 'desc').map((e) => e.name)).toEqual([
      'Beta', 'Alpha', 'zeta.txt', 'file10.txt', 'file2.txt',
    ])
  })

  it('sorts files by size and modified time', () => {
    expect(sortEntries(entries, 'size', 'desc').map((e) => e.name)).toEqual([
      'Alpha', 'Beta', 'file2.txt', 'zeta.txt', 'file10.txt',
    ])
    expect(sortEntries(entries, 'modified', 'desc').map((e) => e.name)).toEqual([
      'Beta', 'Alpha', 'file2.txt', 'zeta.txt', 'file10.txt',
    ])
  })

  it('uses calculated folder sizes when provided', () => {
    const sizes = { '/sdcard/Alpha': 5000, '/sdcard/Beta': 100 }
    expect(sortEntries(entries, 'size', 'desc', sizes).map((e) => e.name)).toEqual([
      'Alpha', 'Beta', 'file2.txt', 'zeta.txt', 'file10.txt',
    ])
  })

  it('filters case-insensitively', () => {
    expect(filterEntries(entries, 'FILE').map((e) => e.name)).toEqual(['file10.txt', 'file2.txt'])
    expect(filterEntries(entries, '  ')).toHaveLength(5)
  })
})
