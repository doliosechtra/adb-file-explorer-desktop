import { Cable, RefreshCw, ShieldAlert, Smartphone, TriangleAlert, Usb, Wifi } from 'lucide-react'
import type { DeviceInfo } from '../types'
import { deviceConnectionLabel, deviceDisplayName } from '../lib/format'
import { deviceStateMeta } from './Sidebar'
import { Spinner } from './Controls'
import { cx } from './utils'

interface DeviceGateProps {
  devices: DeviceInfo[]
  loading: boolean
  error: string | null
  onRetry: () => void
}

/** Full-workspace state shown while no usable Android device is available. */
export function DeviceGate({ devices, loading, error, onRetry }: DeviceGateProps) {
  const attentionDevices = devices.filter((device) => device.state !== 'device')
  const scanning = loading && devices.length === 0
  const hasAttention = !error && attentionDevices.length > 0

  return (
    <div className="gate">
      <div className="gate__card">
        <div className={cx('gate__art', error && 'gate__art--error', scanning && 'gate__art--scanning')} aria-hidden="true">
          <span className="gate__ring gate__ring--one" />
          <span className="gate__ring gate__ring--two" />
          <span className="gate__ring gate__ring--three" />
          <span className="gate__device">
            <Smartphone size={38} strokeWidth={1.6} />
          </span>
          <span className="gate__badge gate__badge--usb">
            {error ? <TriangleAlert size={14} /> : <Usb size={14} />}
          </span>
          <span className="gate__badge gate__badge--wifi">
            <Wifi size={13} />
          </span>
        </div>

        {error ? (
          <>
            <span className="gate__eyebrow gate__eyebrow--error">
              <TriangleAlert size={13} aria-hidden="true" /> Connection problem
            </span>
            <h2 className="gate__title">Couldn’t reach ADB</h2>
            <p className="gate__text">
              ADB File Explorer couldn’t list connected devices. Make sure the Android platform tools are installed and
              that the ADB server can start, then try again.
            </p>
            <p className="gate__error mono">{error}</p>
            <button type="button" className="btn btn--primary gate__retry" onClick={onRetry} disabled={loading}>
              {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
              {loading ? 'Checking…' : 'Try again'}
            </button>
          </>
        ) : scanning ? (
          <>
            <span className="gate__eyebrow">
              <Spinner size={13} /> Looking for devices
            </span>
            <h2 className="gate__title">Scanning for Android devices…</h2>
            <p className="gate__text">Checking ADB for connected phones and tablets.</p>
          </>
        ) : (
          <>
            <span className="gate__eyebrow">
              <Cable size={13} aria-hidden="true" /> Waiting for a device
            </span>
            <h2 className="gate__title">{hasAttention ? 'No device is ready yet' : 'No Android device found'}</h2>
            <p className="gate__text">
              {hasAttention
                ? 'A device is connected, but ADB can’t access it yet. Resolve the issue below, then scan again.'
                : 'Connect a phone or tablet with USB debugging enabled, or pair it over Wi-Fi ADB. It will show up here as soon as it’s authorized.'}
            </p>

            {hasAttention ? (
              <ul className="gate__devices" aria-label="Devices that need attention">
                {attentionDevices.map((device) => {
                  const meta = deviceStateMeta(device.state)
                  return (
                    <li key={device.serial} className="gate__device-row">
                      <span className="gate__device-icon">
                        <ShieldAlert size={17} aria-hidden="true" />
                      </span>
                      <span className="gate__device-text">
                        <span className="gate__device-name">{deviceDisplayName(device)}</span>
                        <span className="gate__device-meta mono">
                          {device.serial} · {deviceConnectionLabel(device)}
                        </span>
                        {meta.help ? <span className="gate__device-help">{meta.help}</span> : null}
                      </span>
                      <span className={cx('chip', `chip--${meta.tone}`)}>{meta.label}</span>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <ol className="gate__steps">
                <li>
                  <span className="gate__step-num mono">1</span>
                  <span>
                    <strong>Enable USB debugging</strong> in Settings → About phone → tap Build number 7×, then
                    Developer options.
                  </span>
                </li>
                <li>
                  <span className="gate__step-num mono">2</span>
                  <span>
                    <strong>Connect by USB</strong> and tap “Allow” on the phone when asked to authorize this computer.
                  </span>
                </li>
                <li>
                  <span className="gate__step-num mono">3</span>
                  <span>
                    <strong>Or go wireless</strong> with <span className="mono">adb pair</span> and{' '}
                    <span className="mono">adb connect</span>, then refresh.
                  </span>
                </li>
              </ol>
            )}

            <button type="button" className="btn btn--primary gate__retry" onClick={onRetry} disabled={loading}>
              {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
              {loading ? 'Scanning…' : 'Scan for devices'}
            </button>
            <p className="gate__hint">You can also switch devices from the card at the top of the sidebar.</p>
          </>
        )}
      </div>
    </div>
  )
}
