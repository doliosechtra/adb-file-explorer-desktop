import { useEffect, useRef } from 'react'
import {
  Camera,
  ChevronDown,
  Clapperboard,
  Download,
  FileText,
  HardDrive,
  Images,
  Music,
  RefreshCw,
  Smartphone,
  Tablet,
  Usb,
  Wifi,
  type LucideIcon,
} from 'lucide-react'
import type { DeviceInfo, DeviceState, StorageInfo } from '../types'
import { deviceConnectionLabel, deviceDisplayName, formatBytes } from '../lib/format'
import { isSameOrDescendant } from '../lib/path'
import { BrandMark } from './BrandMark'
import { Spinner } from './Controls'
import { cx } from './utils'

const APP_VERSION = '0.1.0'

interface QuickLink {
  label: string
  path: string
  icon: LucideIcon
  tone: 'iris' | 'amber' | 'teal' | 'rose' | 'violet' | 'sky' | 'blue'
}

const QUICK_LINKS: readonly QuickLink[] = [
  { label: 'Internal storage', path: '/sdcard', icon: HardDrive, tone: 'iris' },
  { label: 'DCIM', path: '/sdcard/DCIM', icon: Camera, tone: 'amber' },
  { label: 'Download', path: '/sdcard/Download', icon: Download, tone: 'teal' },
  { label: 'Pictures', path: '/sdcard/Pictures', icon: Images, tone: 'rose' },
  { label: 'Music', path: '/sdcard/Music', icon: Music, tone: 'violet' },
  { label: 'Movies', path: '/sdcard/Movies', icon: Clapperboard, tone: 'sky' },
  { label: 'Documents', path: '/sdcard/Documents', icon: FileText, tone: 'blue' },
]

type Tone = 'ok' | 'warn' | 'bad' | 'neutral'

interface StateMeta {
  label: string
  tone: Tone
  help: string | null
}

export function deviceStateMeta(state: DeviceState): StateMeta {
  switch (state) {
    case 'device':
      return { label: 'Online', tone: 'ok', help: null }
    case 'unauthorized':
      return {
        label: 'Unauthorized',
        tone: 'warn',
        help: 'Unlock the device and allow USB debugging for this computer.',
      }
    case 'offline':
      return {
        label: 'Offline',
        tone: 'bad',
        help: 'Reconnect the cable or check the wireless connection, then scan again.',
      }
    case 'no permissions':
      return {
        label: 'No permission',
        tone: 'bad',
        help: 'The USB device isn’t accessible. Check your udev rules and reconnect.',
      }
    case 'recovery':
      return { label: 'Recovery', tone: 'warn', help: 'The device is in recovery mode; file access is unavailable.' }
    case 'sideload':
      return { label: 'Sideload', tone: 'warn', help: 'The device is in sideload mode; file access is unavailable.' }
    default: {
      const text = state ? state.charAt(0).toUpperCase() + state.slice(1) : 'Unavailable'
      return { label: text, tone: 'neutral', help: 'This device isn’t ready for file access yet.' }
    }
  }
}

export function isTablet(device: Pick<DeviceInfo, 'model'>): boolean {
  return /tab|pad|matepad|nexus (7|9)|pixel c/i.test(device.model ?? '')
}

export function DeviceGlyph({ device, size = 18 }: { device: Pick<DeviceInfo, 'model'> | null; size?: number }) {
  const Icon = device && isTablet(device) ? Tablet : Smartphone
  return <Icon size={size} strokeWidth={1.9} />
}

interface SidebarProps {
  devices: DeviceInfo[]
  activeSerial: string | null
  devicesLoading: boolean
  devicesError: string | null
  onRefreshDevices: () => void
  onSelectDevice: (serial: string) => void
  storage: StorageInfo | null
  storageLoading: boolean
  storageError: string | null
  onRefreshStorage: () => void
  currentPath: string
  onNavigate: (path: string) => void
  isPreview: boolean
  /** Controlled by App so global file shortcuts are suppressed while the chooser is open. */
  deviceMenuOpen: boolean
  onDeviceMenuOpenChange: (open: boolean) => void
}

export function Sidebar({
  devices,
  activeSerial,
  devicesLoading,
  devicesError,
  onRefreshDevices,
  onSelectDevice,
  storage,
  storageLoading,
  storageError,
  onRefreshStorage,
  currentPath,
  onNavigate,
  isPreview,
  deviceMenuOpen,
  onDeviceMenuOpenChange,
}: SidebarProps) {
  const deviceCardRef = useRef<HTMLDivElement>(null)

  // Close the device popover on outside click or Escape (before global shortcuts see it).
  useEffect(() => {
    if (!deviceMenuOpen) return
    const close = () => onDeviceMenuOpenChange(false)
    const handlePointerDown = (event: PointerEvent) => {
      if (deviceCardRef.current && event.target instanceof Node && deviceCardRef.current.contains(event.target)) return
      close()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const handleResize = () => close()
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('resize', handleResize)
    }
  }, [deviceMenuOpen, onDeviceMenuOpenChange])

  const activeDevice = devices.find((device) => device.serial === activeSerial) ?? null
  const activeMeta = activeDevice ? deviceStateMeta(activeDevice.state) : null
  const activeOnline = activeDevice?.state === 'device'

  // Prefer the most specific quick link that contains the current folder.
  let activeQuickPath: string | null = null
  for (const link of QUICK_LINKS) {
    if (!isSameOrDescendant(currentPath, link.path)) continue
    if (activeQuickPath === null || link.path.length > activeQuickPath.length) activeQuickPath = link.path
  }

  const status = (() => {
    if (activeDevice) {
      if (activeOnline) return { tone: 'ok' as Tone, label: 'ADB connected' }
      return { tone: activeMeta?.tone ?? 'warn', label: activeMeta?.label ?? 'Device not ready' }
    }
    if (devicesError) return { tone: 'bad' as Tone, label: 'ADB unavailable' }
    if (devicesLoading) return { tone: 'neutral' as Tone, label: 'Scanning for devices…' }
    if (devices.length > 0) return { tone: 'warn' as Tone, label: 'No usable device' }
    return { tone: 'neutral' as Tone, label: 'No device connected' }
  })()

  const storagePct = storage && storage.totalBytes > 0 ? Math.min(1, Math.max(0, storage.usedBytes / storage.totalBytes)) : 0
  const storageTone = storagePct > 0.95 ? 'is-critical' : storagePct > 0.85 ? 'is-warn' : ''
  const storageFree = storage ? Math.max(0, storage.availableBytes ?? storage.totalBytes - storage.usedBytes) : 0

  return (
    <aside className="sidebar" aria-label="Devices and shortcuts">
      <div className="sidebar__brand">
        <BrandMark size={38} />
        <div className="sidebar__brand-text">
          <span className="sidebar__name">ADB File Explorer</span>
          {isPreview ? (
            <span className="preview-pill" title="Running in the browser with demo data">
              <span className="preview-pill__dot" />
              Preview mode
            </span>
          ) : (
            <span className="sidebar__tagline">Android over ADB</span>
          )}
        </div>
      </div>

      <div className="device-card" ref={deviceCardRef}>
        <button
          type="button"
          className={cx('device-card__main', deviceMenuOpen && 'is-open')}
          onClick={() => onDeviceMenuOpenChange(!deviceMenuOpen)}
          aria-haspopup="dialog"
          aria-expanded={deviceMenuOpen}
          title="Switch or scan devices"
        >
          <span className={cx('device-card__icon', activeOnline && 'is-online')}>
            <DeviceGlyph device={activeDevice} size={19} />
            <span className={cx('status-dot', activeOnline ? 'status-dot--ok' : activeDevice ? 'status-dot--warn' : 'status-dot--idle')} />
          </span>
          <span className="device-card__text">
            {activeDevice ? (
              <>
                <span className="device-card__name">{deviceDisplayName(activeDevice)}</span>
                <span className="device-card__serial mono">{activeDevice.serial}</span>
                <span className="device-card__chips">
                  <span className="chip chip--ghost">
                    {deviceConnectionLabel(activeDevice) === 'Wi-Fi' ? <Wifi size={11} /> : <Usb size={11} />}
                    {deviceConnectionLabel(activeDevice)}
                  </span>
                  <span className={cx('chip', `chip--${activeMeta?.tone ?? 'neutral'}`)}>{activeMeta?.label ?? activeDevice.state}</span>
                </span>
              </>
            ) : (
              <>
                <span className="device-card__name">{devicesLoading ? 'Scanning for devices…' : 'No device selected'}</span>
                <span className="device-card__hint">
                  {devicesLoading ? 'Checking ADB…' : devices.length > 0 ? 'Open to pick an available device' : 'Connect a device over USB or Wi-Fi'}
                </span>
              </>
            )}
          </span>
          <ChevronDown size={15} className={cx('device-card__chevron', deviceMenuOpen && 'is-open')} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="device-card__refresh"
          onClick={onRefreshDevices}
          disabled={devicesLoading}
          aria-label="Refresh device list"
          title="Refresh devices"
        >
          <RefreshCw size={13} className={devicesLoading ? 'spin' : undefined} />
        </button>

        {deviceMenuOpen ? (
          <div className="device-pop" role="dialog" aria-label="Choose device">
            <div className="device-pop__head">
              <span className="section-label">Devices</span>
              <span className="device-pop__count">{devices.length}</span>
              <button
                type="button"
                className="device-pop__scan"
                onClick={onRefreshDevices}
                disabled={devicesLoading}
                title="Scan for devices"
              >
                <RefreshCw size={12} className={devicesLoading ? 'spin' : undefined} />
                Scan
              </button>
            </div>

            {devicesError ? (
              <div className="device-pop__empty">
                <p className="device-pop__empty-title">Couldn’t reach ADB</p>
                <p className="device-pop__empty-text">{devicesError}</p>
                <button type="button" className="btn btn--soft btn--sm" onClick={onRefreshDevices}>
                  <RefreshCw size={13} /> Try again
                </button>
              </div>
            ) : devices.length === 0 ? (
              <div className="device-pop__empty">
                <p className="device-pop__empty-title">{devicesLoading ? 'Scanning for devices…' : 'No devices found'}</p>
                <p className="device-pop__empty-text">
                  Enable USB debugging in Developer options, then connect over USB or Wi-Fi ADB.
                </p>
                <button type="button" className="btn btn--soft btn--sm" onClick={onRefreshDevices} disabled={devicesLoading}>
                  {devicesLoading ? <Spinner size={13} /> : <RefreshCw size={13} />} Scan again
                </button>
              </div>
            ) : (
              <div className="device-pop__list">
                {devices.map((device) => {
                  const meta = deviceStateMeta(device.state)
                  const selectable = device.state === 'device'
                  const selected = device.serial === activeSerial
                  return (
                    <button
                      key={device.serial}
                      type="button"
                      className={cx('device-row', selected && 'is-active')}
                      disabled={!selectable}
                      title={selectable ? `Browse ${deviceDisplayName(device)}` : meta.help ?? undefined}
                      onClick={() => {
                        onDeviceMenuOpenChange(false)
                        onSelectDevice(device.serial)
                      }}
                    >
                      <span className="device-row__icon">
                        <DeviceGlyph device={device} size={17} />
                        <span className={cx('status-dot', selectable ? 'status-dot--ok' : meta.tone === 'bad' ? 'status-dot--bad' : 'status-dot--warn')} />
                      </span>
                      <span className="device-row__text">
                        <span className="device-row__name">{deviceDisplayName(device)}</span>
                        <span className="device-row__meta mono">
                          {device.serial} · {deviceConnectionLabel(device)}
                        </span>
                        {!selectable && meta.help ? <span className="device-row__hint">{meta.help}</span> : null}
                      </span>
                      <span className={cx('chip', `chip--${meta.tone}`)}>{selectable ? (selected ? 'Active' : 'Online') : meta.label}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <nav className="quick" aria-label="Quick access">
        <div className="section-label quick__label">Quick access</div>
        <div className="quick__list">
          {QUICK_LINKS.map((link) => {
            const Icon = link.icon
            const active = activeQuickPath === link.path
            return (
              <button
                key={link.path}
                type="button"
                className={cx('qa-item', active && 'is-active')}
                data-tone={link.tone}
                disabled={!activeOnline}
                aria-current={active ? 'page' : undefined}
                title={link.path}
                onClick={() => onNavigate(link.path)}
              >
                <Icon size={17} strokeWidth={1.9} className="qa-item__icon" />
                <span className="qa-item__label">{link.label}</span>
              </button>
            )
          })}
        </div>
      </nav>

      <section className={cx('storage-card', !activeOnline && 'is-idle')} aria-label="Storage usage">
        <div className="storage-card__head">
          <span className="storage-card__icon">
            <HardDrive size={16} strokeWidth={1.9} />
          </span>
          <div className="storage-card__titles">
            <span className="storage-card__title">Internal storage</span>
            <span className="storage-card__sub">
              {activeDevice ? (activeOnline ? deviceDisplayName(activeDevice) : 'Device not ready') : 'No device connected'}
            </span>
          </div>
          <button
            type="button"
            className="storage-card__refresh"
            onClick={onRefreshStorage}
            disabled={!activeOnline || storageLoading}
            aria-label="Refresh storage usage"
            title="Refresh storage usage"
          >
            <RefreshCw size={12} className={storageLoading ? 'spin' : undefined} />
          </button>
        </div>

        {!activeOnline ? (
          <p className="storage-card__message">
            {activeDevice ? 'Storage details appear once the device is authorized and online.' : 'Connect an Android device to see its storage usage.'}
          </p>
        ) : storageError && !storage ? (
          <div className="storage-card__error">
            <p>Storage info unavailable</p>
            <button type="button" className="link-btn" onClick={onRefreshStorage}>
              Try again
            </button>
          </div>
        ) : !storage ? (
          <div className="storage-card__skeleton" aria-hidden="true">
            <span className="sk sk--line" style={{ width: '62%' }} />
            <span className="sk sk--bar" />
            <span className="sk sk--line" style={{ width: '46%' }} />
          </div>
        ) : (
          <>
            <div className="storage-card__numbers">
              <span className="storage-card__used mono">{formatBytes(storage.usedBytes)}</span>
              <span className="storage-card__of">of {formatBytes(storage.totalBytes)}</span>
            </div>
            <div
              className={cx('usage-bar', storageTone)}
              role="progressbar"
              aria-label="Internal storage used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(storagePct * 100)}
              aria-valuetext={`${formatBytes(storage.usedBytes)} used of ${formatBytes(storage.totalBytes)}`}
            >
              <span className="usage-bar__fill" style={{ width: `${Math.max(2, storagePct * 100)}%` }} />
            </div>
            <div className="storage-card__foot">
              <span>
                <strong>{formatBytes(storageFree)}</strong> free
              </span>
              <span className="mono">{Math.round(storagePct * 100)}% used</span>
            </div>
            {storageError ? <p className="storage-card__stale">Showing last known values · refresh failed</p> : null}
          </>
        )}
      </section>

      <footer className="sidebar__foot">
        <span className={cx('foot-status', `foot-status--${status.tone}`)} title={status.label}>
          <span className={cx('status-dot', `status-dot--${status.tone === 'ok' ? 'ok' : status.tone === 'bad' ? 'bad' : status.tone === 'warn' ? 'warn' : 'idle'}`)} />
          {status.label}
        </span>
        <span className="sidebar__version mono" title={`ADB File Explorer v${APP_VERSION}`}>
          v{APP_VERSION}
        </span>
      </footer>

      <span className="sr-only" aria-live="polite">
        {activeDevice ? `${deviceDisplayName(activeDevice)} selected, ${activeOnline ? 'online' : activeMeta?.label ?? 'not ready'}` : ''}
      </span>
    </aside>
  )
}
