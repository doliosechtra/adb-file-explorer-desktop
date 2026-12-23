import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCheck,
  ClipboardPaste,
  Copy,
  Download,
  FilePenLine,
  FolderOpen,
  FolderPlus,
  Info,
  RefreshCw,
  Scissors,
  SquarePen,
  Trash2,
} from 'lucide-react'
import type {
  ClipboardMode,
  ClipboardState,
  DeviceInfo,
  DirectoryListing,
  DownloadProgress,
  FileEntry,
  SortDirection,
  SortKey,
  StorageInfo,
  ViewMode,
} from './types'
import { REMOTE_HOME } from './types'
import { errorMessage } from './lib/backend'
import { api, isPreviewMode } from './lib/bridge'
import { isEditableFile } from './lib/format'
import {
  compactPath,
  isSameOrDescendant,
  normalizeRemotePath,
  parentRemotePath,
  pathDisplayName,
  toBreadcrumbs,
} from './lib/path'
import { filterEntries, sortEntries } from './lib/sort'
import { ContextMenu, type MenuEntry } from './components/ContextMenu'
import { DeleteModal } from './components/DeleteModal'
import { DeviceGate } from './components/DeviceGate'
import { DownloadModal } from './components/DownloadModal'
import { FileList } from './components/FileList'
import { FolderHeader } from './components/FolderHeader'
import { Inspector } from './components/Inspector'
import { NewFolderModal } from './components/NewFolderModal'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { TextEditorModal } from './components/TextEditorModal'
import { TopBar } from './components/TopBar'
import { TransfersTray } from './components/TransfersTray'
import { Toasts } from './components/Toasts'
import { loadPrefs, savePrefs, useMediaQuery, useToasts } from './components/hooks'
import type {
  ContextMenuState,
  DownloadItem,
  NavState,
  Prefs,
  RenameState,
  SizeSummary,
  TransferJob,
  TransferSummary,
} from './components/types'
import {
  countLabel,
  downloadTitle,
  isTextEntryTarget,
  rewriteClipboardPaths,
  shortcut,
  sizeSummaryLabel,
  validateItemName,
} from './components/utils'

const WIDE_QUERY = '(min-width: 1280px)'
const EMPTY_PATH_SET: Set<string> = new Set()
const CURRENT_FOLDER_ENTRY_BASE = { kind: 'folder' as const, size: 0, modified: null }

export default function App() {
  const { toasts, toast, dismiss } = useToasts()
  const isWide = useMediaQuery(WIDE_QUERY)

  // ---------------------------------------------------------------- preferences
  const initialPrefsRef = useRef<Prefs | null>(null)
  if (initialPrefsRef.current === null) initialPrefsRef.current = loadPrefs()
  const initialPrefs = initialPrefsRef.current
  const [viewMode, setViewMode] = useState<ViewMode>(initialPrefs.viewMode)
  const [sortKey, setSortKey] = useState<SortKey>(initialPrefs.sortKey)
  const [sortDir, setSortDir] = useState<SortDirection>(initialPrefs.sortDir)
  const [inspectorDocked, setInspectorDocked] = useState(initialPrefs.inspectorDocked)
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false)
  const inspectorToggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    savePrefs({ viewMode, sortKey, sortDir, inspectorDocked })
  }, [viewMode, sortKey, sortDir, inspectorDocked])

  useEffect(() => {
    if (isWide) setInspectorDrawerOpen(false)
  }, [isWide])

  // ---------------------------------------------------------------- devices
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [devicesLoading, setDevicesLoading] = useState(true)
  const [devicesError, setDevicesError] = useState<string | null>(null)
  const [activeSerial, setActiveSerial] = useState<string | null>(null)
  const activeSerialRef = useRef<string | null>(null)
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false)

  // ---------------------------------------------------------------- navigation
  const [nav, setNav] = useState<NavState>({ history: [REMOTE_HOME], index: 0 })
  const navRef = useRef(nav)
  const currentPath = nav.history[nav.index] ?? REMOTE_HOME
  const currentPathRef = useRef(currentPath)
  currentPathRef.current = currentPath
  const [navScrollToken, setNavScrollToken] = useState(0)

  // ---------------------------------------------------------------- listing + storage
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const listingRef = useRef(listing)
  listingRef.current = listing
  const [listingLoading, setListingLoading] = useState(false)
  const [listingError, setListingError] = useState<string | null>(null)
  const [listingVersion, setListingVersion] = useState(0)
  const [folderSizes, setFolderSizes] = useState<Record<string, number>>({})
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const listingSeqRef = useRef(0)
  const sizesSeqRef = useRef(0)

  const [storage, setStorage] = useState<StorageInfo | null>(null)
  const [storageLoading, setStorageLoading] = useState(false)
  const [storageError, setStorageError] = useState<string | null>(null)
  const storageSeqRef = useRef(0)

  // ---------------------------------------------------------------- selection + search
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set())
  const selectedPathsRef = useRef(selectedPaths)
  selectedPathsRef.current = selectedPaths
  // The range anchor is stored by path so filtering and sorting can't point it at unrelated rows.
  const anchorPathRef = useRef<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // ---------------------------------------------------------------- overlays + mutations
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const renamingRef = useRef(renaming)
  renamingRef.current = renaming
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [deleteTargets, setDeleteTargets] = useState<FileEntry[] | null>(null)
  const [downloadTargets, setDownloadTargets] = useState<DownloadItem[] | null>(null)
  const [editorTarget, setEditorTarget] = useState<FileEntry | null>(null)
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null)
  const clipboardRef = useRef(clipboard)
  clipboardRef.current = clipboard
  const [pasteBusy, setPasteBusy] = useState(false)
  const pasteBusyRef = useRef(false)
  const deleteBusyRef = useRef(false)

  // ---------------------------------------------------------------- downloads
  const [defaultDir, setDefaultDir] = useState<string | null>(null)
  const [defaultDirLoading, setDefaultDirLoading] = useState(false)
  const defaultDirRef = useRef<string | null>(null)
  const defaultDirLoadingRef = useRef(false)
  const [jobs, setJobs] = useState<Record<string, TransferJob>>({})
  const [trayOpen, setTrayOpen] = useState(false)

  // ================================================================ helpers

  const commitNav = useCallback((next: NavState) => {
    navRef.current = next
    setNav(next)
    currentPathRef.current = next.history[next.index] ?? REMOTE_HOME
  }, [])

  const loadStorage = useCallback(async (serial: string) => {
    const requestId = ++storageSeqRef.current
    setStorageLoading(true)
    try {
      const info = await api.getStorageInfo(serial)
      if (requestId !== storageSeqRef.current || activeSerialRef.current !== serial) return
      setStorage(info)
      setStorageError(null)
    } catch (err) {
      if (requestId !== storageSeqRef.current || activeSerialRef.current !== serial) return
      setStorageError(errorMessage(err))
    } finally {
      if (requestId === storageSeqRef.current) setStorageLoading(false)
    }
  }, [])

  /** Loads a directory (with stale-response guards) and calculates folder sizes in the background. */
  const loadDirectory = useCallback(async (serial: string, path: string, opts: { silent?: boolean } = {}): Promise<string | null> => {
    const requestId = ++listingSeqRef.current
    if (!opts.silent) {
      setListing(null)
      setListingError(null)
      setFolderSizes({})
      setListingLoading(true)
    }
    try {
      const result = await api.listDirectory(serial, path)
      if (requestId !== listingSeqRef.current || activeSerialRef.current !== serial || currentPathRef.current !== path) {
        return null
      }
      setListing(result)
      setListingError(null)
      setListingLoading(false)
      setListingVersion((value) => value + 1)

      // Drop selected paths that no longer exist.
      const existing = new Set(result.entries.map((entry) => entry.path))
      setSelectedPaths((prev) => {
        if (prev.size === 0) return prev
        let changed = false
        const next = new Set<string>()
        prev.forEach((selected) => {
          if (existing.has(selected)) next.add(selected)
          else changed = true
        })
        return changed ? next : prev
      })

      // Folder sizes (including the current folder itself for the inspector/overview).
      const folderPaths = result.entries.filter((entry) => entry.kind === 'folder').map((entry) => entry.path)
      const sizePaths = folderPaths.includes(result.path) ? folderPaths : [result.path, ...folderPaths]
      const sizeRequestId = ++sizesSeqRef.current
      void api
        .getFolderSizes(serial, sizePaths)
        .then((sizes) => {
          if (sizeRequestId !== sizesSeqRef.current || activeSerialRef.current !== serial || currentPathRef.current !== path) return
          setFolderSizes((prev) => ({ ...prev, ...sizes }))
        })
        .catch(() => {
          // Folder sizes are best-effort; rows keep their "Calculating…" placeholder.
        })
      return null
    } catch (err) {
      if (requestId !== listingSeqRef.current || activeSerialRef.current !== serial || currentPathRef.current !== path) {
        return null
      }
      setListingLoading(false)
      const message = errorMessage(err)
      if (opts.silent && listingRef.current) return message
      setListing(null)
      setListingError(message)
      return message
    }
  }, [])

  const refreshCurrent = useCallback(async (opts: { silent?: boolean } = {}): Promise<string | null> => {
    const serial = activeSerialRef.current
    if (!serial) return null
    const path = currentPathRef.current
    const error = await loadDirectory(serial, path, { silent: opts.silent ?? false })
    if (activeSerialRef.current === serial) void loadStorage(serial)
    return error
  }, [loadDirectory, loadStorage])

  const manualRefresh = useCallback(async () => {
    if (!activeSerialRef.current || manualRefreshing) return
    setManualRefreshing(true)
    const pathBefore = currentPathRef.current
    try {
      const error = await refreshCurrent({ silent: true })
      if (error && activeSerialRef.current && currentPathRef.current === pathBefore) {
        toast({ variant: 'error', message: 'Couldn’t refresh this folder', detail: error })
      }
    } finally {
      setManualRefreshing(false)
    }
  }, [manualRefreshing, refreshCurrent, toast])

  const ensureDefaultDir = useCallback(async () => {
    if (defaultDirRef.current !== null || defaultDirLoadingRef.current) return
    defaultDirLoadingRef.current = true
    setDefaultDirLoading(true)
    try {
      const dir = await api.defaultDownloadDir()
      defaultDirRef.current = dir
      setDefaultDir(dir)
    } catch (err) {
      toast({ variant: 'error', message: 'Couldn’t find your Downloads folder', detail: errorMessage(err) })
    } finally {
      defaultDirLoadingRef.current = false
      setDefaultDirLoading(false)
    }
  }, [toast])

  /** Clears workspace state when no usable device remains. */
  const resetWorkspace = useCallback(() => {
    listingSeqRef.current += 1
    sizesSeqRef.current += 1
    storageSeqRef.current += 1
    setListing(null)
    setListingError(null)
    setListingLoading(false)
    setFolderSizes({})
    setStorage(null)
    setStorageError(null)
    setStorageLoading(false)
    setSelectedPaths(new Set())
    anchorPathRef.current = null
    setSearchQuery('')
    setRenaming(null)
    setContextMenu(null)
    setClipboard(null)
    setEditorTarget(null)
    setDownloadTargets(null)
    setDeleteTargets(null)
    setNewFolderOpen(false)
    setDeviceMenuOpen(false)
    setPasteBusy(false)
    pasteBusyRef.current = false
    setInspectorDrawerOpen(false)
  }, [])

  /** Switches to a device and resets navigation to Internal storage. */
  const activateDevice = useCallback((serial: string) => {
    activeSerialRef.current = serial
    setActiveSerial(serial)
    commitNav({ history: [REMOTE_HOME], index: 0 })
    listingSeqRef.current += 1
    sizesSeqRef.current += 1
    storageSeqRef.current += 1
    setListing(null)
    setListingError(null)
    setListingLoading(false)
    setFolderSizes({})
    setStorage(null)
    setStorageError(null)
    setStorageLoading(false)
    setSelectedPaths(new Set())
    anchorPathRef.current = null
    setSearchQuery('')
    setRenaming(null)
    setContextMenu(null)
    setClipboard(null)
    setEditorTarget(null)
    setDownloadTargets(null)
    setDeleteTargets(null)
    setNewFolderOpen(false)
    setDeviceMenuOpen(false)
    setPasteBusy(false)
    pasteBusyRef.current = false
    setInspectorDrawerOpen(false)
    setNavScrollToken((value) => value + 1)
    void loadDirectory(serial, REMOTE_HOME)
    void loadStorage(serial)
  }, [commitNav, loadDirectory, loadStorage])

  const refreshDevices = useCallback(async () => {
    setDevicesLoading(true)
    setDevicesError(null)
    try {
      const list = await api.listDevices()
      setDevices(list)
      setDevicesError(null)
      const current = activeSerialRef.current
      const currentUsable = current !== null && list.some((device) => device.serial === current && device.state === 'device')
      if (!currentUsable) {
        const firstOnline = list.find((device) => device.state === 'device') ?? null
        if (firstOnline) {
          activateDevice(firstOnline.serial)
        } else {
          activeSerialRef.current = null
          setActiveSerial(null)
          commitNav({ history: [REMOTE_HOME], index: 0 })
          resetWorkspace()
        }
      }
    } catch (err) {
      setDevicesError(errorMessage(err))
    } finally {
      setDevicesLoading(false)
    }
  }, [activateDevice, commitNav, resetWorkspace])

  // ================================================================ effects

  const bootedRef = useRef(false)
  useEffect(() => {
    if (!bootedRef.current) {
      bootedRef.current = true
      void refreshDevices()
    }
    let disposed = false
    let unsubscribe: (() => void) | null = null
    api
      .onDownloadProgress((progress: DownloadProgress) => {
        if (disposed) return
        setJobs((prev) => {
          const existing = prev[progress.jobId]
          if (existing) {
            const terminal = progress.status === 'completed' || progress.status === 'cancelled' || progress.status === 'error'
            return {
              ...prev,
              [progress.jobId]: {
                ...existing,
                progress,
                destination: existing.destination || progress.destination,
                cancelling: terminal ? false : existing.cancelling,
                itemCount: Math.max(existing.itemCount, progress.filesTotal),
              },
            }
          }
          return {
            ...prev,
            [progress.jobId]: {
              jobId: progress.jobId,
              title: '',
              destination: progress.destination,
              itemCount: progress.filesTotal,
              progress,
              startedAt: Date.now(),
            },
          }
        })
      })
      .then((fn) => {
        if (disposed) fn()
        else unsubscribe = fn
      })
      .catch((err: unknown) => {
        if (!disposed) {
          toast({ variant: 'error', message: 'Live download updates are unavailable', detail: errorMessage(err) })
        }
      })
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [refreshDevices, toast])

  // ================================================================ derived data

  const activeDevice = useMemo(() => devices.find((device) => device.serial === activeSerial) ?? null, [devices, activeSerial])
  const activeOnline = activeDevice?.state === 'device'

  const visibleEntries = useMemo(() => {
    if (!listing) return []
    return sortEntries(filterEntries(listing.entries, searchQuery), sortKey, sortDir, folderSizes)
  }, [listing, searchQuery, sortKey, sortDir, folderSizes])
  const visibleEntriesRef = useRef(visibleEntries)
  visibleEntriesRef.current = visibleEntries

  const selectedEntries = useMemo(() => {
    if (selectedPaths.size === 0) return []
    // Selection is always scoped to what is currently visible so actions never touch hidden rows.
    return visibleEntries.filter((entry) => selectedPaths.has(entry.path))
  }, [visibleEntries, selectedPaths])
  const selectedEntriesRef = useRef(selectedEntries)
  selectedEntriesRef.current = selectedEntries

  const selectionSummary: SizeSummary = useMemo(() => {
    let knownBytes = 0
    let unknownFolders = 0
    for (const entry of selectedEntries) {
      if (entry.kind === 'folder') {
        const size = folderSizes[entry.path]
        if (typeof size === 'number' && Number.isFinite(size)) knownBytes += size
        else unknownFolders += 1
      } else {
        knownBytes += entry.size
      }
    }
    return { knownBytes, unknownFolders }
  }, [selectedEntries, folderSizes])
  const selectionSize = sizeSummaryLabel(selectionSummary)

  const cutPaths = useMemo(() => {
    if (!clipboard || clipboard.mode !== 'cut' || clipboard.device !== activeSerial) return EMPTY_PATH_SET
    return new Set(clipboard.entries.map((entry) => entry.path))
  }, [clipboard, activeSerial])

  const itemCounts = useMemo(() => {
    const entries = listing?.entries ?? []
    let folders = 0
    let files = 0
    for (const entry of entries) {
      if (entry.kind === 'folder') folders += 1
      else files += 1
    }
    return { folders, files, total: entries.length }
  }, [listing])

  const jobList = useMemo(() => Object.values(jobs).sort((a, b) => b.startedAt - a.startedAt), [jobs])
  const transferSummary: TransferSummary = useMemo(() => {
    let activeCount = 0
    let speedBps = 0
    for (const job of jobList) {
      const status = job.progress?.status ?? 'preparing'
      if (status === 'preparing' || status === 'downloading') {
        activeCount += 1
        if (status === 'downloading' && job.progress) speedBps += job.progress.speedBps
      }
    }
    return { activeCount, speedBps, hasActive: activeCount > 0 }
  }, [jobList])

  const crumbs = useMemo(() => (activeSerial ? toBreadcrumbs(currentPath) : []), [activeSerial, currentPath])
  const searchActive = searchQuery.trim().length > 0
  const singleSelection = selectedEntries.length === 1 ? selectedEntries[0] : null
  const hasSelection = selectedEntries.length > 0
  const canModifySelection = activeOnline && hasSelection && listing !== null && !listingLoading

  const parentPath = (() => {
    if (listing && listing.path === currentPath) return listing.parent ?? parentRemotePath(currentPath)
    return parentRemotePath(currentPath)
  })()

  const inspectorActive = isWide ? inspectorDocked : inspectorDrawerOpen

  const subtitle = (() => {
    if (!activeSerial) return 'No device connected'
    if (listingError) return 'Folder unavailable'
    if (!listing) return 'Loading folder…'
    if (searchActive) {
      return `${visibleEntries.length} result${visibleEntries.length === 1 ? '' : 's'} for “${searchQuery.trim()}” · ${countLabel(itemCounts.total, 'item')} in this folder`
    }
    if (itemCounts.total === 0) return 'Empty folder'
    return `${countLabel(itemCounts.total, 'item')} · ${countLabel(itemCounts.folders, 'folder')} · ${countLabel(itemCounts.files, 'file')}`
  })()

  // ================================================================ paste rules

  const pasteBlockReason = (targetDir: string, targetIsFolder = true): string | null => {
    if (pasteBusy) return 'Pasting items…'
    if (!activeSerial || !activeOnline) return 'No device connected'
    if (!targetIsFolder) return 'Only folders can receive pasted items'
    if (!clipboard || clipboard.entries.length === 0) return 'Copy or cut items first'
    if (clipboard.device !== activeSerial) return 'Clipboard items belong to another device'
    if (clipboard.mode === 'cut' && clipboard.sourceDir === targetDir) return 'These items were cut from this folder'
    for (const entry of clipboard.entries) {
      if (entry.kind === 'folder' && isSameOrDescendant(targetDir, entry.path)) return 'A folder can’t be pasted inside itself'
    }
    return null
  }

  const pasteReason = pasteBlockReason(currentPath)
  const canPaste = pasteReason === null

  // ================================================================ navigation actions

  const resetForPathChange = useCallback(() => {
    setSelectedPaths(new Set())
    anchorPathRef.current = null
    setSearchQuery('')
    setRenaming(null)
    setContextMenu(null)
    setDownloadTargets(null)
    setNewFolderOpen(false)
    setDeviceMenuOpen(false)
    setInspectorDrawerOpen(false)
  }, [])

  const navigateTo = useCallback((rawPath: string) => {
    const serial = activeSerialRef.current
    if (!serial) return
    const path = normalizeRemotePath(rawPath)
    const current = navRef.current
    const activePath = current.history[current.index] ?? REMOTE_HOME
    setContextMenu(null)
    if (path === activePath) {
      setNavScrollToken((value) => value + 1)
      if (!listingRef.current) void loadDirectory(serial, path)
      return
    }
    const history = [...current.history.slice(0, current.index + 1), path]
    commitNav({ history, index: history.length - 1 })
    resetForPathChange()
    setNavScrollToken((value) => value + 1)
    void loadDirectory(serial, path)
    void loadStorage(serial)
  }, [commitNav, loadDirectory, loadStorage, resetForPathChange])

  const moveHistory = useCallback((nextIndex: number) => {
    const serial = activeSerialRef.current
    const current = navRef.current
    if (!serial || nextIndex < 0 || nextIndex >= current.history.length || nextIndex === current.index) return
    const path = current.history[nextIndex]
    commitNav({ history: current.history, index: nextIndex })
    resetForPathChange()
    setNavScrollToken((value) => value + 1)
    void loadDirectory(serial, path)
    void loadStorage(serial)
  }, [commitNav, loadDirectory, loadStorage, resetForPathChange])

  const goBack = useCallback(() => moveHistory(navRef.current.index - 1), [moveHistory])
  const goForward = useCallback(() => moveHistory(navRef.current.index + 1), [moveHistory])

  const goUp = useCallback(() => {
    const serial = activeSerialRef.current
    if (!serial) return
    const current = currentPathRef.current
    const activeListing = listingRef.current
    const parent = activeListing && activeListing.path === current
      ? activeListing.parent ?? parentRemotePath(current)
      : parentRemotePath(current)
    if (parent) navigateTo(parent)
  }, [navigateTo])

  const handleSelectDevice = (serial: string) => {
    if (serial === activeSerialRef.current) return
    const device = devices.find((candidate) => candidate.serial === serial)
    if (!device || device.state !== 'device') return
    activateDevice(serial)
  }

  // ================================================================ selection

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set())
    anchorPathRef.current = null
  }, [])

  /** Drops selected paths that no longer match the active search so actions only affect visible rows. */
  const pruneSelectionToQuery = useCallback((query: string) => {
    const currentListing = listingRef.current
    if (!currentListing) return
    const visiblePaths = new Set(filterEntries(currentListing.entries, query).map((entry) => entry.path))
    setSelectedPaths((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      prev.forEach((selected) => {
        if (visiblePaths.has(selected)) next.add(selected)
        else changed = true
      })
      return changed ? next : prev
    })
  }, [])

  const handleRowSelect = useCallback((entry: FileEntry, index: number, mods: { toggle: boolean; range: boolean }) => {
    setContextMenu(null)
    if (mods.range) {
      const list = visibleEntriesRef.current
      const anchorPath = anchorPathRef.current
      const anchor = anchorPath === null ? -1 : list.findIndex((item) => item.path === anchorPath)
      if (anchor < 0 || anchor >= list.length) {
        anchorPathRef.current = entry.path
        setSelectedPaths(new Set([entry.path]))
        return
      }
      const [start, end] = anchor <= index ? [anchor, index] : [index, anchor]
      const range = list.slice(start, end + 1).map((item) => item.path)
      setSelectedPaths((prev) => {
        if (!mods.toggle) return new Set(range)
        const next = new Set(prev)
        range.forEach((itemPath) => next.add(itemPath))
        return next
      })
      return
    }
    if (mods.toggle) {
      anchorPathRef.current = entry.path
      setSelectedPaths((prev) => {
        const next = new Set(prev)
        if (next.has(entry.path)) next.delete(entry.path)
        else next.add(entry.path)
        return next
      })
      return
    }
    anchorPathRef.current = entry.path
    setSelectedPaths(new Set([entry.path]))
  }, [])

  const handleRowToggle = useCallback((entry: FileEntry, _index: number) => {
    setContextMenu(null)
    anchorPathRef.current = entry.path
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback(() => {
    const list = visibleEntriesRef.current
    if (list.length === 0) return
    setContextMenu(null)
    setSelectedPaths((prev) => {
      const allSelected = list.every((item) => prev.has(item.path))
      const next = new Set(prev)
      if (allSelected) list.forEach((item) => next.delete(item.path))
      else list.forEach((item) => next.add(item.path))
      return next
    })
    anchorPathRef.current = list[0]?.path ?? null
  }, [])

  // ================================================================ clipboard

  function copySelection(mode: ClipboardMode) {
    const entries = selectedEntriesRef.current
    const serial = activeSerialRef.current
    if (!serial || entries.length === 0) return
    setClipboard({ mode, device: serial, entries, sourceDir: currentPathRef.current })
    setContextMenu(null)
    const count = entries.length
    toast({
      variant: 'info',
      message: mode === 'copy' ? `Copied ${countLabel(count, 'item')}` : `Cut ${countLabel(count, 'item')}`,
      detail: mode === 'copy' ? 'Paste into any folder to duplicate.' : 'Paste into a folder to move.',
    })
  }

  async function pasteInto(targetDir: string, targetIsFolder = true) {
    const serial = activeSerialRef.current
    const clip = clipboardRef.current
    if (!serial || !clip || pasteBusyRef.current) return
    if (pasteBlockReason(targetDir, targetIsFolder) !== null) return
    const cut = clip.mode === 'cut'
    const count = clip.entries.length
    const wasHere = currentPathRef.current === targetDir
    pasteBusyRef.current = true
    setPasteBusy(true)
    setContextMenu(null)
    try {
      const result = await api.pasteItems(serial, clip.entries.map((entry) => entry.path), targetDir, cut)
      if (activeSerialRef.current !== serial) return
      if (cut) setClipboard(null)
      if (wasHere && currentPathRef.current === targetDir) {
        if (searchQuery.trim()) setSearchQuery('')
        await loadDirectory(serial, targetDir, { silent: true })
        if (activeSerialRef.current === serial && currentPathRef.current === targetDir) {
          setSelectedPaths(new Set(result.newPaths))
          anchorPathRef.current = null
        }
      } else if (activeSerialRef.current === serial) {
        await loadDirectory(serial, currentPathRef.current, { silent: true })
      }
      if (activeSerialRef.current === serial) void loadStorage(serial)
      toast({
        variant: 'success',
        message: cut ? `Moved ${countLabel(count, 'item')}` : `Pasted ${countLabel(count, 'item')}`,
        detail: `Into ${pathDisplayName(targetDir)}`,
      })
    } catch (err) {
      toast({ variant: 'error', message: 'Paste failed', detail: errorMessage(err) })
      if (activeSerialRef.current === serial) {
        await loadDirectory(serial, currentPathRef.current, { silent: true })
        void loadStorage(serial)
      }
    } finally {
      pasteBusyRef.current = false
      setPasteBusy(false)
    }
  }

  // ================================================================ delete

  function requestDelete(entries: FileEntry[]) {
    if (entries.length === 0) return
    setContextMenu(null)
    setRenaming(null)
    setDeleteTargets(entries)
  }

  async function confirmDelete() {
    const targets = deleteTargets
    const serial = activeSerialRef.current
    if (!targets || targets.length === 0) throw new Error('Nothing to delete.')
    if (!serial) throw new Error('No device connected.')
    if (deleteBusyRef.current) throw new Error('A delete is already in progress.')
    deleteBusyRef.current = true
    try {
      await api.deleteItems(serial, targets.map((target) => target.path))
    } catch (err) {
      if (activeSerialRef.current === serial) {
        void loadDirectory(serial, currentPathRef.current, { silent: true })
        void loadStorage(serial)
      }
      throw err
    } finally {
      deleteBusyRef.current = false
    }
    if (activeSerialRef.current !== serial) {
      setDeleteTargets(null)
      return
    }
    setDeleteTargets(null)
    setSelectedPaths(new Set())
    anchorPathRef.current = null
    setRenaming((prev) => (prev && targets.some((target) => isSameOrDescendant(prev.path, target.path)) ? null : prev))
    setClipboard((prev) => {
      if (!prev) return prev
      const kept = prev.entries.filter((entry) => !targets.some((target) => isSameOrDescendant(entry.path, target.path)))
      if (kept.length === prev.entries.length) return prev
      return kept.length === 0 ? null : { ...prev, entries: kept }
    })
    await loadDirectory(serial, currentPathRef.current, { silent: true })
    void loadStorage(serial)
    toast({
      variant: 'success',
      message: `Deleted ${countLabel(targets.length, 'item')}`,
      detail: targets.length === 1 ? `“${targets[0].name}” was removed.` : 'Removed from this device.',
    })
  }

  // ================================================================ new folder

  async function createFolder(name: string) {
    const serial = activeSerialRef.current
    if (!serial) throw new Error('No device connected.')
    const parent = currentPathRef.current
    const entry = await api.createFolder(serial, parent, name)
    if (activeSerialRef.current !== serial) {
      setNewFolderOpen(false)
      return
    }
    setNewFolderOpen(false)
    if (currentPathRef.current === parent) {
      if (searchQuery.trim()) setSearchQuery('')
      await loadDirectory(serial, parent, { silent: true })
      if (activeSerialRef.current === serial && currentPathRef.current === parent) {
        setSelectedPaths(new Set([entry.path]))
        anchorPathRef.current = null
      }
      void loadStorage(serial)
    }
    toast({ variant: 'success', message: 'Folder created', detail: `“${entry.name}” added to ${pathDisplayName(parent)}.` })
  }

  // ================================================================ rename (inline)

  function startRename(entry: FileEntry) {
    if (!activeOnline || renamingRef.current?.saving) return
    setContextMenu(null)
    setRenaming({ path: entry.path, value: entry.name, error: null, saving: false })
  }

  function handleRenameChange(value: string) {
    setRenaming((prev) => (prev ? { ...prev, value, error: null } : prev))
  }

  function cancelRename() {
    if (renamingRef.current?.saving) return
    setRenaming(null)
  }

  async function commitRename() {
    const state = renamingRef.current
    if (!state || state.saving) return
    const currentListing = listingRef.current
    if (!currentListing) {
      setRenaming(null)
      return
    }
    const entry = currentListing.entries.find((item) => item.path === state.path)
    if (!entry) {
      setRenaming(null)
      return
    }
    const trimmed = state.value.trim()
    if (trimmed === entry.name) {
      setRenaming(null)
      return
    }
    const validation = validateItemName(state.value, currentListing.entries.map((item) => item.name), entry.name)
    if (validation) {
      setRenaming({ ...state, error: validation })
      return
    }
    const serial = activeSerialRef.current
    if (!serial) {
      setRenaming(null)
      return
    }
    const parentPathAtStart = currentPathRef.current
    setRenaming({ ...state, saving: true, error: null })
    try {
      const updated = await api.renameItem(serial, state.path, trimmed)
      if (activeSerialRef.current === serial) {
        setClipboard((prev) => rewriteClipboardPaths(prev, state.path, updated.path, updated.name))
        if (currentPathRef.current === parentPathAtStart) {
          if (searchQuery.trim()) setSearchQuery('')
          await loadDirectory(serial, parentPathAtStart, { silent: true })
          if (activeSerialRef.current === serial && currentPathRef.current === parentPathAtStart) {
            setSelectedPaths(new Set([updated.path]))
            anchorPathRef.current = null
          }
        }
        toast({ variant: 'success', message: 'Renamed', detail: `“${entry.name}” → “${updated.name}”` })
      }
      setRenaming((prev) => (prev && prev.path === state.path ? null : prev))
    } catch (err) {
      const message = errorMessage(err)
      setRenaming((prev) => (prev && prev.path === state.path ? { ...prev, saving: false, error: message } : prev))
      toast({ variant: 'error', message: 'Rename failed', detail: message })
    }
  }

  /** Blur commits valid changes and cancels unchanged or errored names (never leaves a stuck editor). */
  function handleRenameBlur() {
    const state = renamingRef.current
    if (!state || state.saving) return
    if (state.error) {
      setRenaming(null)
      return
    }
    const currentListing = listingRef.current
    if (!currentListing) {
      setRenaming(null)
      return
    }
    const entry = currentListing.entries.find((item) => item.path === state.path)
    if (!entry) {
      setRenaming(null)
      return
    }
    const invalid = validateItemName(state.value, currentListing.entries.map((item) => item.name), entry.name)
    if (state.value.trim() === entry.name || invalid) {
      setRenaming(null)
      return
    }
    void commitRename()
  }

  // ================================================================ open / editor

  function openEditor(entry: FileEntry) {
    setContextMenu(null)
    setEditorTarget(entry)
  }

  function openEntry(entry: FileEntry) {
    setContextMenu(null)
    if (entry.kind === 'folder') {
      navigateTo(entry.path)
      return
    }
    if (isEditableFile(entry.name)) {
      setEditorTarget(entry)
      return
    }
    toast({
      variant: 'info',
      message: `“${entry.name}” can’t be opened in the text editor`,
      detail: 'It’s a binary file — use Download to save it to your computer.',
    })
  }

  const handleEditorSaved = useCallback((updated: FileEntry) => {
    const serial = activeSerialRef.current
    if (!serial) return
    void loadDirectory(serial, currentPathRef.current, { silent: true })
    void loadStorage(serial)
    toast({ variant: 'success', message: 'File saved', detail: `“${updated.name}” was written to the device.` })
  }, [loadDirectory, loadStorage, toast])

  const handleEditorSaveError = useCallback((message: string) => {
    toast({ variant: 'error', message: 'Couldn’t save the file', detail: message })
  }, [toast])

  // ================================================================ download

  function openDownload(entries?: FileEntry[]) {
    if (!activeSerial || !listing) return
    setContextMenu(null)
    const folderEntry: FileEntry = { ...CURRENT_FOLDER_ENTRY_BASE, path: currentPath, name: pathDisplayName(currentPath) }
    const source: FileEntry[] =
      entries && entries.length > 0 ? entries : selectedEntries.length > 0 ? selectedEntries : [folderEntry]
    const items: DownloadItem[] = source.map((entry) => ({
      path: entry.path,
      name: entry.name,
      kind: entry.kind,
      size:
        entry.kind === 'folder'
          ? typeof folderSizes[entry.path] === 'number'
            ? folderSizes[entry.path]
            : null
          : entry.size,
    }))
    setDownloadTargets(items)
    void ensureDefaultDir()
  }

  async function startDownload(destination: string) {
    const items = downloadTargets
    const serial = activeSerialRef.current
    if (!items || items.length === 0) throw new Error('Nothing to download.')
    if (!serial) throw new Error('No device connected.')
    const result = await api.startDownload(serial, items.map((item) => item.path), destination)
    const title = downloadTitle(items)
    setJobs((prev) => {
      const existing = prev[result.jobId]
      return {
        ...prev,
        [result.jobId]: {
          jobId: result.jobId,
          startedAt: existing?.startedAt ?? Date.now(),
          title: existing?.title || title,
          destination: existing?.destination || destination,
          itemCount: Math.max(items.length, existing?.itemCount ?? 0),
          progress: existing?.progress ?? null,
        },
      }
    })
    setDownloadTargets(null)
    setTrayOpen(true)
    toast({ variant: 'success', message: 'Download started', detail: `${title} → ${compactPath(destination, 30)}` })
  }

  async function cancelJob(jobId: string) {
    setJobs((prev) => (prev[jobId] ? { ...prev, [jobId]: { ...prev[jobId], cancelling: true } } : prev))
    try {
      await api.cancelDownload(jobId)
      setJobs((prev) => {
        const job = prev[jobId]
        if (!job) return prev
        const status = job.progress?.status ?? 'preparing'
        if (status === 'completed' || status === 'cancelled' || status === 'error') {
          return { ...prev, [jobId]: { ...job, cancelling: false } }
        }
        const fallback: DownloadProgress = job.progress ?? {
          jobId,
          status: 'cancelled',
          bytesDownloaded: 0,
          totalBytes: 0,
          speedBps: 0,
          averageSpeedBps: 0,
          currentFile: null,
          currentFileBytes: 0,
          currentFileTotal: 0,
          filesDone: 0,
          filesTotal: job.itemCount,
          destination: job.destination,
          elapsedMs: 0,
          error: null,
        }
        return { ...prev, [jobId]: { ...job, cancelling: false, progress: { ...fallback, status: 'cancelled' } } }
      })
    } catch (err) {
      setJobs((prev) => (prev[jobId] ? { ...prev, [jobId]: { ...prev[jobId], cancelling: false } } : prev))
      toast({ variant: 'error', message: 'Couldn’t cancel the download', detail: errorMessage(err) })
    }
  }

  function dismissJob(jobId: string) {
    setJobs((prev) => {
      if (!prev[jobId]) return prev
      const next = { ...prev }
      delete next[jobId]
      return next
    })
  }

  function clearFinishedJobs() {
    setJobs((prev) => {
      const next: Record<string, TransferJob> = {}
      for (const [id, job] of Object.entries(prev)) {
        const status = job.progress?.status ?? 'preparing'
        if (status === 'preparing' || status === 'downloading') next[id] = job
      }
      return next
    })
  }

  async function revealJobFolder(destination: string) {
    if (!destination) return
    try {
      await api.revealDownload(destination)
    } catch (err) {
      toast({ variant: 'error', message: 'Couldn’t open the download folder', detail: errorMessage(err) })
    }
  }

  // ================================================================ sorting + inspector

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir(key === 'name' ? 'asc' : 'desc')
    }
  }

  function handleSetSortKey(key: SortKey) {
    setSortKey(key)
    setSortDir(key === 'name' ? 'asc' : 'desc')
  }

  function toggleSortDir() {
    setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'))
  }

  function showInspector() {
    setContextMenu(null)
    if (isWide) setInspectorDocked(true)
    else setInspectorDrawerOpen(true)
  }

  function toggleInspector() {
    if (isWide) setInspectorDocked((value) => !value)
    else setInspectorDrawerOpen((value) => !value)
  }

  /** Closes the slide-over details drawer and returns focus to the top-bar toggle. */
  function closeInspectorDrawer() {
    setInspectorDrawerOpen(false)
    window.requestAnimationFrame(() => {
      inspectorToggleRef.current?.focus({ preventScroll: true })
    })
  }

  // ================================================================ context menu

  function handleContextMenu(entry: FileEntry | null, x: number, y: number) {
    if (entry) {
      if (!selectedPathsRef.current.has(entry.path)) {
        setSelectedPaths(new Set([entry.path]))
        anchorPathRef.current = entry.path
      }
    }
    setContextMenu({ x, y, entry })
  }

  const menuEntry = contextMenu?.entry ?? null
  const menuEntries = menuEntry
    ? selectedPaths.has(menuEntry.path)
      ? selectedEntries
      : [menuEntry]
    : []
  const menuSingle = menuEntries.length === 1 ? menuEntries[0] : null
  const menuItems: MenuEntry[] = []
  if (menuEntry) {
    if (menuSingle) {
      if (menuSingle.kind === 'folder') {
        menuItems.push({ type: 'item', id: 'open', label: 'Open', icon: FolderOpen, shortcut: 'Enter', onSelect: () => openEntry(menuSingle) })
      } else if (isEditableFile(menuSingle.name)) {
        menuItems.push({ type: 'item', id: 'open', label: 'Open in editor', icon: FilePenLine, shortcut: 'Enter', onSelect: () => openEntry(menuSingle) })
      }
    }
    menuItems.push({
      type: 'item',
      id: 'download',
      label: `Download${menuEntries.length > 1 ? ` ${menuEntries.length} items` : ''}`,
      icon: Download,
      onSelect: () => openDownload(menuEntries),
    })
    menuItems.push({ type: 'separator', id: 'sep-1' })
    menuItems.push({
      type: 'item',
      id: 'copy',
      label: `Copy${menuEntries.length > 1 ? ` ${menuEntries.length} items` : ''}`,
      icon: Copy,
      shortcut: shortcut('C'),
      onSelect: () => copySelection('copy'),
    })
    menuItems.push({
      type: 'item',
      id: 'cut',
      label: `Cut${menuEntries.length > 1 ? ` ${menuEntries.length} items` : ''}`,
      icon: Scissors,
      shortcut: shortcut('X'),
      onSelect: () => copySelection('cut'),
    })
    if (menuSingle) {
      menuItems.push({
        type: 'item',
        id: 'rename',
        label: 'Rename',
        icon: SquarePen,
        shortcut: 'F2',
        onSelect: () => startRename(menuSingle),
      })
    }
    if (menuSingle && menuSingle.kind === 'folder') {
      const reason = pasteBlockReason(menuSingle.path, true)
      menuItems.push({
        type: 'item',
        id: 'paste-into',
        label: 'Paste into folder',
        icon: ClipboardPaste,
        shortcut: shortcut('V'),
        disabled: reason !== null,
        hint: reason ?? undefined,
        onSelect: () => void pasteInto(menuSingle.path, true),
      })
    }
    menuItems.push({ type: 'separator', id: 'sep-2' })
    menuItems.push({ type: 'item', id: 'properties', label: 'Properties', icon: Info, onSelect: showInspector })
    menuItems.push({
      type: 'item',
      id: 'delete',
      label: `Delete${menuEntries.length > 1 ? ` ${menuEntries.length} items` : ''}`,
      icon: Trash2,
      shortcut: 'Del',
      danger: true,
      onSelect: () => requestDelete(menuEntries),
    })
  } else {
    const reason = pasteBlockReason(currentPath, true)
    menuItems.push({
      type: 'item',
      id: 'paste',
      label: 'Paste',
      icon: ClipboardPaste,
      shortcut: shortcut('V'),
      disabled: reason !== null,
      hint: reason ?? undefined,
      onSelect: () => void pasteInto(currentPath, true),
    })
    menuItems.push({
      type: 'item',
      id: 'new-folder',
      label: 'New folder',
      icon: FolderPlus,
      onSelect: () => setNewFolderOpen(true),
    })
    menuItems.push({ type: 'separator', id: 'sep-1' })
    menuItems.push({ type: 'item', id: 'refresh', label: 'Refresh', icon: RefreshCw, onSelect: () => void manualRefresh() })
    menuItems.push({
      type: 'item',
      id: 'select-all',
      label: 'Select all',
      icon: CheckCheck,
      shortcut: shortcut('A'),
      disabled: visibleEntries.length === 0,
      onSelect: toggleSelectAll,
    })
    menuItems.push({ type: 'item', id: 'properties', label: 'Folder properties', icon: Info, onSelect: showInspector })
  }

  // ================================================================ keyboard shortcuts

  const keydownHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {})

  keydownHandlerRef.current = (event: KeyboardEvent) => {
    const modalOpen =
      editorTarget !== null ||
      downloadTargets !== null ||
      deleteTargets !== null ||
      newFolderOpen ||
      deviceMenuOpen
    if (modalOpen) return
    const target = event.target instanceof HTMLElement ? event.target : null
    const typing = isTextEntryTarget(target)
    const renameFieldFocused = target !== null && target.closest('.rename-field') !== null
    const mod = event.ctrlKey || event.metaKey
    const key = event.key
    const lower = key.length === 1 ? key.toLowerCase() : key

    if (key === 'Escape') {
      if (contextMenu) {
        event.preventDefault()
        setContextMenu(null)
        return
      }
      if (renaming) {
        if (!renaming.saving) {
          event.preventDefault()
          cancelRename()
        }
        return
      }
      if (target === searchInputRef.current) {
        event.preventDefault()
        if (searchQuery) setSearchQuery('')
        else searchInputRef.current?.blur()
        return
      }
      if (typing) return
      if (searchQuery) {
        event.preventDefault()
        setSearchQuery('')
        return
      }
      if (!isWide && inspectorDrawerOpen) {
        event.preventDefault()
        closeInspectorDrawer()
        return
      }
      if (selectedEntriesRef.current.length > 0) {
        event.preventDefault()
        clearSelection()
        setContextMenu(null)
      }
      return
    }

    if (typing || renameFieldFocused || contextMenu) return

    if (mod) {
      if (lower === 'c') {
        if (selectedEntries.length > 0) {
          event.preventDefault()
          copySelection('copy')
        }
        return
      }
      if (lower === 'x') {
        if (selectedEntries.length > 0) {
          event.preventDefault()
          copySelection('cut')
        }
        return
      }
      if (lower === 'v') {
        if (!pasteReason) {
          event.preventDefault()
          void pasteInto(currentPath, true)
        }
        return
      }
      if (lower === 'a') {
        if (!activeSerial || !listing) return
        event.preventDefault()
        toggleSelectAll()
      }
      return
    }

    if (event.altKey) {
      if (key === 'ArrowLeft') {
        event.preventDefault()
        goBack()
      } else if (key === 'ArrowRight') {
        event.preventDefault()
        goForward()
      } else if (key === 'ArrowUp') {
        event.preventDefault()
        goUp()
      }
      return
    }

    if (key === 'F2') {
      if (selectedEntries.length === 1) {
        event.preventDefault()
        startRename(selectedEntries[0])
      }
      return
    }

    if (key === 'Delete' || key === 'Backspace') {
      if (selectedEntries.length > 0) {
        event.preventDefault()
        requestDelete(selectedEntries)
      }
      return
    }

    if (key === 'Enter') {
      if (target && target.closest('button, a, [role="menuitem"], [role="checkbox"]')) return
      if (selectedEntries.length === 1) {
        event.preventDefault()
        openEntry(selectedEntries[0])
      }
      return
    }

    if (key === '/') {
      const input = searchInputRef.current
      if (!input || input.disabled) return
      event.preventDefault()
      input.focus()
      input.select()
    }
  }

  useEffect(() => {
    const handler = (event: KeyboardEvent) => keydownHandlerRef.current(event)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // ================================================================ render

  const downloadHint = hasSelection
    ? `Download ${countLabel(selectedEntries.length, 'selected item')} to this computer`
    : `Download the current folder “${pathDisplayName(currentPath)}” to this computer`
  const downloadReason = !activeSerial
    ? 'No device connected'
    : !listing || listingLoading || listingError
      ? 'Open a folder first'
      : null
  const canDownload = downloadReason === null

  // Folder sizes can arrive after the dialog opens, so resolve them live instead of freezing the total.
  const liveDownloadItems = downloadTargets
    ? downloadTargets.map((item) => {
        if (item.kind !== 'folder') return item
        const liveSize = folderSizes[item.path]
        return typeof liveSize === 'number' && Number.isFinite(liveSize) ? { ...item, size: liveSize } : item
      })
    : null

  const cutPending = clipboard?.mode === 'cut' && clipboard.device === activeSerial && hasSelection

  const renderInspector = (showClose = false, onClose?: () => void) => (
    <Inspector
      device={activeDevice}
      currentPath={currentPath}
      listing={listing}
      folderSizes={folderSizes}
      selectedEntries={selectedEntries}
      selectionSummary={selectionSummary}
      refreshKey={listingVersion}
      onOpen={openEntry}
      onEdit={openEditor}
      onDownload={(entries) => openDownload(entries)}
      onRename={startRename}
      onCopy={() => copySelection('copy')}
      onCut={() => copySelection('cut')}
      onDelete={requestDelete}
      onClearSelection={clearSelection}
      showClose={showClose}
      onClose={onClose}
    />
  )

  return (
    <div className="app">
      <Sidebar
        devices={devices}
        activeSerial={activeSerial}
        devicesLoading={devicesLoading}
        devicesError={devicesError}
        onRefreshDevices={() => void refreshDevices()}
        onSelectDevice={handleSelectDevice}
        storage={storage}
        storageLoading={storageLoading}
        storageError={storageError}
        onRefreshStorage={() => {
          const serial = activeSerialRef.current
          if (serial) void loadStorage(serial)
        }}
        currentPath={currentPath}
        onNavigate={navigateTo}
        isPreview={isPreviewMode}
        deviceMenuOpen={deviceMenuOpen}
        onDeviceMenuOpenChange={setDeviceMenuOpen}
      />

      <div className="workspace-shell">
        <main className="workspace" aria-label="File browser">
          <div className="workspace__glow" aria-hidden="true" />

          <TopBar
            canGoBack={nav.index > 0}
            canGoForward={nav.index < nav.history.length - 1}
            canGoUp={Boolean(activeSerial) && parentPath !== null}
            onBack={goBack}
            onForward={goForward}
            onUp={goUp}
            crumbs={crumbs}
            currentPath={currentPath}
            onNavigate={navigateTo}
            onRefresh={() => void manualRefresh()}
            refreshing={manualRefreshing}
            refreshDisabled={!activeSerial || manualRefreshing}
            searchQuery={searchQuery}
            onSearchChange={(value) => {
              setSearchQuery(value)
              pruneSelectionToQuery(value)
              setContextMenu(null)
            }}
            searchInputRef={searchInputRef}
            searchDisabled={!activeSerial || !listing}
            viewMode={viewMode}
            onViewModeChange={(mode) => {
              setContextMenu(null)
              setViewMode(mode)
            }}
            inspectorActive={inspectorActive}
            onToggleInspector={toggleInspector}
            inspectorToggleRef={inspectorToggleRef}
            inspectorDisabled={!activeSerial}
            inspectorTitle={
              inspectorActive
                ? isWide
                  ? 'Hide details panel'
                  : 'Close details panel'
                : 'Show details panel'
            }
            transfer={transferSummary}
            onOpenTransfers={() => setTrayOpen(true)}
            disabled={!activeSerial}
          />

          {!activeSerial ? (
            <div className="workspace__body workspace__body--gate">
              <DeviceGate
                devices={devices}
                loading={devicesLoading}
                error={devicesError}
                onRetry={() => void refreshDevices()}
              />
            </div>
          ) : (
            <>
              <div className="workspace__body">
                <FolderHeader
                  title={pathDisplayName(currentPath)}
                  pathTitle={currentPath}
                  subtitle={subtitle}
                  selectionCount={selectedEntries.length}
                  selectionSize={selectionSize}
                  cutPending={Boolean(cutPending)}
                  canCopy={canModifySelection}
                  canRename={canModifySelection && selectedEntries.length === 1}
                  canDelete={canModifySelection}
                  canPaste={canPaste}
                  pasteReason={pasteReason}
                  pasteBusy={pasteBusy}
                  cutCount={clipboard?.entries.length ?? 0}
                  canDownload={canDownload}
                  downloadReason={downloadReason}
                  downloadHint={downloadHint}
                  newFolderDisabled={!activeOnline || !listing || listingLoading}
                  newFolderReason={
                    !activeOnline
                      ? 'No device connected'
                      : !listing || listingLoading
                        ? 'New folder is unavailable while this folder is loading'
                        : null
                  }
                  onCopy={() => copySelection('copy')}
                  onCut={() => copySelection('cut')}
                  onRename={() => {
                    if (singleSelection) startRename(singleSelection)
                  }}
                  onDelete={() => requestDelete(selectedEntries)}
                  onNewFolder={() => {
                    setContextMenu(null)
                    setNewFolderOpen(true)
                  }}
                  onPaste={() => void pasteInto(currentPath, true)}
                  onDownload={() => openDownload()}
                  onClearSelection={clearSelection}
                />

                <div className="workspace__content">
                  <FileList
                    path={currentPath}
                    deviceSerial={activeSerial}
                    entries={visibleEntries}
                    totalCount={itemCounts.total}
                    loading={listingLoading || (!listing && !listingError)}
                    error={listingError}
                    hasListing={listing !== null}
                    searchQuery={searchQuery}
                    viewMode={viewMode}
                    sortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                    onSetSortKey={handleSetSortKey}
                    onToggleSortDir={toggleSortDir}
                    selectedPaths={selectedPaths}
                    folderSizes={folderSizes}
                    cutPaths={cutPaths}
                    renaming={renaming}
                    onSelect={handleRowSelect}
                    onToggleSelect={handleRowToggle}
                    onToggleSelectAll={toggleSelectAll}
                    onClearSelection={clearSelection}
                    onOpen={openEntry}
                    onContextMenu={handleContextMenu}
                    onRenameChange={handleRenameChange}
                    onRenameCommit={() => void commitRename()}
                    onRenameBlur={handleRenameBlur}
                    onRenameCancel={cancelRename}
                    onRetry={() => void refreshCurrent()}
                    onGoUp={goUp}
                    canGoUp={parentPath !== null}
                    onNewFolder={() => setNewFolderOpen(true)}
                    onClearSearch={() => {
                      setSearchQuery('')
                      searchInputRef.current?.focus()
                    }}
                    scrollResetKey={`${currentPath}|${searchQuery}|${sortKey}|${sortDir}|${navScrollToken}`}
                  />

                  {isWide && inspectorDocked ? (
                    <aside className="inspector-dock" aria-label="Inspector">
                      {renderInspector()}
                    </aside>
                  ) : null}
                </div>
              </div>

              {!isWide && inspectorDrawerOpen ? (
                <>
                  <div className="drawer-backdrop" onClick={closeInspectorDrawer} aria-hidden="true" />
                  <aside
                    className="inspector-drawer"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Inspector"
                    onKeyDown={(event) => {
                      if (event.key !== 'Tab') return
                      const container = event.currentTarget
                      const nodes = Array.from(
                        container.querySelectorAll<HTMLElement>(
                          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
                        ),
                      )
                      if (nodes.length === 0) return
                      const first = nodes[0]
                      const last = nodes[nodes.length - 1]
                      if (event.shiftKey && document.activeElement === first) {
                        event.preventDefault()
                        last.focus()
                      } else if (!event.shiftKey && document.activeElement === last) {
                        event.preventDefault()
                        first.focus()
                      }
                    }}
                  >
                    {renderInspector(true, closeInspectorDrawer)}
                  </aside>
                </>
              ) : null}
            </>
          )}
        </main>

        <StatusBar
          itemCount={activeSerial ? (listing ? itemCounts.total : null) : null}
          visibleCount={activeSerial && listing ? visibleEntries.length : null}
          searchActive={activeSerial ? searchActive : false}
          selectionCount={activeSerial ? selectedEntries.length : 0}
          selectionSize={activeSerial && hasSelection ? selectionSize : null}
          serial={activeSerial}
          deviceOnline={activeOnline}
          transfer={transferSummary}
        />
      </div>

      <TransfersTray
        jobs={jobList}
        open={trayOpen}
        onToggleOpen={() => setTrayOpen((value) => !value)}
        onCancel={(jobId) => void cancelJob(jobId)}
        onDismiss={dismissJob}
        onOpenFolder={(destination) => void revealJobFolder(destination)}
        onClearFinished={clearFinishedJobs}
      />

      {contextMenu ? (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={menuItems}
          label={contextMenu.entry ? `Actions for ${contextMenu.entry.name}` : `Actions for ${pathDisplayName(currentPath)}`}
          onClose={() => setContextMenu(null)}
        />
      ) : null}

      {liveDownloadItems ? (
        <DownloadModal
          items={liveDownloadItems}
          device={activeDevice}
          defaultDir={defaultDir}
          defaultDirLoading={defaultDirLoading}
          onRequestDefaultDir={() => void ensureDefaultDir()}
          onPickFolder={(current) => api.pickFolder(current)}
          onSubmit={startDownload}
          onClose={() => setDownloadTargets(null)}
        />
      ) : null}

      {newFolderOpen ? (
        <NewFolderModal
          parentPath={currentPath}
          existingNames={(listing?.entries ?? []).map((entry) => entry.name)}
          onCreate={createFolder}
          onClose={() => setNewFolderOpen(false)}
        />
      ) : null}

      {deleteTargets ? (
        <DeleteModal
          targets={deleteTargets}
          parentLabel={pathDisplayName(currentPath)}
          onConfirm={confirmDelete}
          onClose={() => setDeleteTargets(null)}
        />
      ) : null}

      {editorTarget ? (
        <TextEditorModal
          entry={editorTarget}
          device={activeDevice}
          onClose={() => setEditorTarget(null)}
          onSaved={handleEditorSaved}
          onSaveError={handleEditorSaveError}
          onDownloadFallback={(entry) => openDownload([entry])}
        />
      ) : null}

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
