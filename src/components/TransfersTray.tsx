import {
  ArrowDown,
  ArrowDownToLine,
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  Download,
  FolderOpen,
  Gauge,
  X,
} from 'lucide-react'
import type { DownloadStatus } from '../types'
import { baseNameOfPath, formatBytes, formatEta, formatPercent, formatSpeed } from '../lib/format'
import { compactPath } from '../lib/path'
import { Spinner } from './Controls'
import type { TransferJob } from './types'
import { cx } from './utils'

interface TransfersTrayProps {
  jobs: TransferJob[]
  open: boolean
  onToggleOpen: () => void
  onCancel: (jobId: string) => void
  onDismiss: (jobId: string) => void
  onOpenFolder: (destination: string) => void
  onClearFinished: () => void
}

function jobStatus(job: TransferJob): DownloadStatus {
  return job.progress?.status ?? 'preparing'
}

function isActiveStatus(status: DownloadStatus): boolean {
  return status === 'preparing' || status === 'downloading'
}

function jobTitle(job: TransferJob): string {
  if (job.title) return job.title
  if (job.progress?.currentFile) return baseNameOfPath(job.progress.currentFile)
  return 'Preparing download…'
}

function statusLabel(status: DownloadStatus): string {
  switch (status) {
    case 'preparing':
      return 'Preparing'
    case 'downloading':
      return 'Downloading'
    case 'completed':
      return 'Completed'
    case 'cancelled':
      return 'Cancelled'
    case 'error':
      return 'Failed'
  }
}

interface TransferCardProps {
  job: TransferJob
  onCancel: (jobId: string) => void
  onDismiss: (jobId: string) => void
  onOpenFolder: (destination: string) => void
}

function TransferCard({ job, onCancel, onDismiss, onOpenFolder }: TransferCardProps) {
  const progress = job.progress
  const status = jobStatus(job)
  const active = isActiveStatus(status)
  const title = jobTitle(job)
  const destination = progress?.destination || job.destination
  const total = progress?.totalBytes ?? 0
  const downloaded = progress?.bytesDownloaded ?? 0
  const fraction =
    status === 'completed' ? 1 : total > 0 ? Math.max(0, Math.min(1, downloaded / total)) : null
  const indeterminate = active && fraction === null
  const remaining = total > 0 ? Math.max(0, total - downloaded) : null
  const etaSeconds =
    status === 'downloading' && progress && remaining !== null && progress.speedBps > 0
      ? remaining / progress.speedBps
      : null
  const filesDone = progress ? Math.min(progress.filesDone, Math.max(progress.filesTotal, progress.filesDone)) : 0
  const currentFileIndeterminate = status === 'downloading' && progress?.currentFile !== null && (progress?.currentFileTotal ?? 0) <= 0
  const currentFileFraction =
    progress && progress.currentFileTotal > 0
      ? Math.max(0, Math.min(1, progress.currentFileBytes / progress.currentFileTotal))
      : 0

  return (
    <article className={cx('transfer', `transfer--${status}`)} aria-label={`${title}: ${statusLabel(status)}`}>
      <header className="transfer__head">
        <span className="transfer__icon" aria-hidden="true">
          {status === 'completed' ? (
            <Check size={16} strokeWidth={2.4} />
          ) : status === 'error' ? (
            <CircleAlert size={16} />
          ) : status === 'cancelled' ? (
            <Ban size={15} />
          ) : (
            <Download size={15} />
          )}
        </span>
        <div className="transfer__titles">
          <div className="transfer__title" title={title}>
            {title}
          </div>
          <div className="transfer__dest mono" title={destination || undefined}>
            {destination ? compactPath(destination, 40) : 'Destination pending…'}
          </div>
        </div>
        <div className="transfer__readout">
          {fraction !== null && status !== 'error' ? (
            <span className="transfer__percent mono">{formatPercent(fraction)}</span>
          ) : status === 'preparing' ? (
            <span className="chip chip--accent">
              <Spinner size={11} /> Preparing
            </span>
          ) : status === 'cancelled' ? (
            <span className="chip chip--neutral">Cancelled</span>
          ) : (
            <span className="chip chip--bad">Failed</span>
          )}
        </div>
      </header>

      <div
        className={cx('progress', indeterminate && 'progress--indeterminate')}
        role="progressbar"
        aria-label={`${title} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={fraction !== null ? Math.round(fraction * 100) : undefined}
        aria-valuetext={fraction !== null ? `${Math.round(fraction * 100)} percent` : statusLabel(status)}
      >
        <span
          className={cx('progress__fill', status === 'downloading' && 'has-sheen')}
          style={{ width: fraction !== null ? `${fraction * 100}%` : undefined }}
        />
      </div>

      <div className="transfer__stats">
        {status === 'downloading' && progress ? (
          <>
            <span className="transfer__stat transfer__stat--speed">
              <ArrowDown size={13} aria-hidden="true" />
              <span className="mono">{formatSpeed(progress.speedBps)}</span>
            </span>
            <span className="transfer__stat">
              <Clock size={13} aria-hidden="true" />
              <span className="mono">{etaSeconds !== null ? `${formatEta(etaSeconds)} left` : total > 0 ? 'Estimating…' : 'Size unknown'}</span>
            </span>
          </>
        ) : null}
        {status === 'preparing' ? (
          <span className="transfer__stat">
            <Spinner size={12} />
            <span>Preparing files…</span>
          </span>
        ) : null}
        {status === 'completed' && progress ? (
          <>
            {progress.averageSpeedBps > 0 ? (
              <span className="transfer__stat transfer__stat--speed">
                <Gauge size={13} aria-hidden="true" />
                <span className="mono">Avg {formatSpeed(progress.averageSpeedBps)}</span>
              </span>
            ) : null}
            <span className="transfer__stat">
              <Clock size={13} aria-hidden="true" />
              <span className="mono">Done in {formatEta(progress.elapsedMs / 1000)}</span>
            </span>
          </>
        ) : null}
        {status === 'cancelled' ? (
          <span className="transfer__stat">
            <Ban size={13} aria-hidden="true" />
            <span>
              Cancelled{progress && progress.elapsedMs > 0 ? ` after ${formatEta(progress.elapsedMs / 1000)}` : ''}
            </span>
          </span>
        ) : null}
        {status === 'error' ? (
          <span className="transfer__stat transfer__stat--error">
            <CircleAlert size={13} aria-hidden="true" />
            <span>Download failed</span>
          </span>
        ) : null}
        <span className="transfer__bytes mono">
          {status === 'preparing'
            ? 'Waiting for device…'
            : status === 'completed'
              ? `${formatBytes(total > 0 ? total : downloaded)} total`
              : `${formatBytes(downloaded)}${total > 0 ? ` of ${formatBytes(total)}` : ''}`}
        </span>
      </div>

      {status === 'downloading' && progress && progress.currentFile ? (
        <div className="transfer__file">
          <div className="transfer__file-row">
            <span className="transfer__file-name" title={progress.currentFile}>
              {baseNameOfPath(progress.currentFile)}
            </span>
            {progress.filesTotal > 0 ? (
              <span className="transfer__file-count mono">
                {filesDone} / {progress.filesTotal} files
              </span>
            ) : null}
          </div>
          <div className={cx('file-progress', currentFileIndeterminate && 'progress--indeterminate')} aria-hidden="true">
            <span
              className="file-progress__fill"
              style={{ width: currentFileIndeterminate ? undefined : `${currentFileFraction * 100}%` }}
            />
          </div>
        </div>
      ) : null}

      {status === 'error' ? (
        <p className="transfer__error" role="alert">
          {progress?.error || 'The download could not be completed.'}
        </p>
      ) : null}

      <div className="transfer__foot">
        <span className="transfer__state-text">
          {status === 'completed'
            ? progress && progress.filesTotal > 0
              ? `${progress.filesTotal} file${progress.filesTotal === 1 ? '' : 's'} saved`
              : 'Saved to your computer'
            : status === 'downloading' && progress && progress.filesTotal > 0
              ? `${progress.filesDone} of ${progress.filesTotal} files done`
              : status === 'preparing'
                ? 'Connecting to the device…'
                : status === 'cancelled'
                  ? 'No changes were kept for unfinished files'
                  : 'Partial files were removed'}
        </span>
        <div className="transfer__buttons">
          {active ? (
            <button
              type="button"
              className="btn btn--subtle btn--sm"
              onClick={() => onCancel(job.jobId)}
              disabled={job.cancelling}
              title="Cancel this download"
            >
              {job.cancelling ? <Spinner size={13} /> : <X size={13} />}
              {job.cancelling ? 'Cancelling…' : 'Cancel'}
            </button>
          ) : null}
          {status === 'completed' ? (
            <button
              type="button"
              className="btn btn--subtle btn--sm"
              onClick={() => onOpenFolder(destination)}
              disabled={!destination}
              title="Reveal the download folder on this computer"
            >
              <FolderOpen size={13} /> Open folder
            </button>
          ) : null}
          {!active ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => onDismiss(job.jobId)}
              title="Remove from the transfers list"
            >
              <X size={13} /> Dismiss
            </button>
          ) : null}
        </div>
      </div>
    </article>
  )
}

/** Floating, collapsible tray with live download progress, speed, ETA and per-file status. */
export function TransfersTray({
  jobs,
  open,
  onToggleOpen,
  onCancel,
  onDismiss,
  onOpenFolder,
  onClearFinished,
}: TransfersTrayProps) {
  if (jobs.length === 0) return null

  const activeJobs = jobs.filter((job) => isActiveStatus(jobStatus(job)))
  const finishedJobs = jobs.filter((job) => !isActiveStatus(jobStatus(job)))
  const totalSpeed = activeJobs.reduce(
    (sum, job) => sum + (job.progress?.status === 'downloading' ? job.progress.speedBps : 0),
    0,
  )

  // Only terminal state changes are announced, so screen readers aren't flooded by speed updates.
  const announcements = jobs
    .filter((job) => !isActiveStatus(jobStatus(job)))
    .map((job) => {
      const status = jobStatus(job)
      const title = jobTitle(job)
      if (status === 'completed') return `Download complete: ${title}`
      if (status === 'cancelled') return `Download cancelled: ${title}`
      return `Download failed: ${title}`
    })
    .join('. ')

  return (
    <section className={cx('transfers', !open && 'is-collapsed')} aria-label="Transfers">
      <header className="transfers__head">
        <button
          type="button"
          className="transfers__toggle"
          onClick={onToggleOpen}
          aria-expanded={open}
          title={open ? 'Collapse transfers' : 'Expand transfers'}
        >
          <span className={cx('transfers__badge', activeJobs.length > 0 && 'is-active')} aria-hidden="true">
            <ArrowDownToLine size={15} />
          </span>
          <span className="transfers__heading">Transfers</span>
          {activeJobs.length > 0 ? (
            <span className="transfers__summary">
              <span className="pulse-dot" aria-hidden="true" />
              <span className="transfers__summary-text">
                {activeJobs.length} active
                {totalSpeed > 0 ? <span className="mono"> · {formatSpeed(totalSpeed)}</span> : null}
              </span>
            </span>
          ) : (
            <span className="transfers__summary transfers__summary--done">
              <Check size={13} aria-hidden="true" /> All finished
            </span>
          )}
          <ChevronDown size={16} className={cx('transfers__chevron', open && 'is-open')} aria-hidden="true" />
        </button>
        {open && finishedJobs.length > 0 ? (
          <button type="button" className="link-btn transfers__clear" onClick={onClearFinished}>
            Clear finished
          </button>
        ) : null}
      </header>

      {open ? (
        <div className="transfers__body">
          {jobs.map((job) => (
            <TransferCard
              key={job.jobId}
              job={job}
              onCancel={onCancel}
              onDismiss={onDismiss}
              onOpenFolder={onOpenFolder}
            />
          ))}
        </div>
      ) : null}

      <span className="sr-only" aria-live="polite">
        {announcements}
      </span>
    </section>
  )
}
