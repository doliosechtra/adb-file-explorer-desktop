//! Download engine: scan remote targets, plan local paths, stream files and
//! report progress.
//!
//! The engine (`run_download`) is independent from Tauri's `AppHandle`: it
//! takes an [`Adb`] handle, a cancellation flag and a progress callback so it
//! can be exercised in tests with a fake adb executable. `start_download` is
//! the thin Tauri wrapper that registers a job, spawns a worker thread and
//! forwards progress snapshots as `download-progress` events.

use crate::adb::{self, clean_adb_stderr, clean_adb_stderr_lines, describe_adb_failure, Adb};
use crate::models::{DownloadProgress, DownloadStart, DownloadStatus};
use crate::pathutil::{self, sh_quote};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

/// Progress events are throttled to roughly this interval while streaming.
const EMIT_INTERVAL: Duration = Duration::from_millis(100);
const CHUNK_SIZE: usize = 64 * 1024;
const SCAN_TIMEOUT: Duration = Duration::from_secs(90);
const SCAN_BATCH_SIZE: usize = 24;
const SAMPLE_MIN_SECONDS: f64 = 0.02;

// ---------------------------------------------------------------------------
// Job state
// ---------------------------------------------------------------------------

/// Managed Tauri state holding the cancellation flag of every active download
/// and the top-level destination names reserved by active jobs.
#[derive(Clone, Default)]
pub struct DownloadState {
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    reserved: Arc<Mutex<HashSet<PathBuf>>>,
}

/// RAII guard releasing the top-level names reserved by a download job.
pub struct DownloadReservation {
    reserved: Arc<Mutex<HashSet<PathBuf>>>,
    paths: Vec<PathBuf>,
}

impl Drop for DownloadReservation {
    fn drop(&mut self) {
        let mut set = self
            .reserved
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for path in &self.paths {
            set.remove(path);
        }
    }
}

impl DownloadState {
    pub fn register(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.lock_jobs().insert(job_id.to_string(), flag.clone());
        flag
    }

    /// Request cancellation. Returns `true` if the job was still registered.
    pub fn cancel(&self, job_id: &str) -> bool {
        let guard = self.lock_jobs();
        match guard.get(job_id) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    pub fn remove(&self, job_id: &str) {
        self.lock_jobs().remove(job_id);
    }

    /// Try to reserve every path atomically. Returns `None` when any of them
    /// is already reserved by another active download job.
    pub fn try_reserve(&self, paths: &[PathBuf]) -> Option<DownloadReservation> {
        let mut set = self
            .reserved
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if paths.iter().any(|path| set.contains(path)) {
            return None;
        }
        for path in paths {
            set.insert(path.clone());
        }
        Some(DownloadReservation {
            reserved: self.reserved.clone(),
            paths: paths.to_vec(),
        })
    }

    /// True when `path` is currently reserved by an active download job.
    pub fn is_reserved(&self, path: &Path) -> bool {
        self.reserved
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains(path)
    }

    #[cfg(test)]
    pub fn is_active(&self, job_id: &str) -> bool {
        self.lock_jobs().contains_key(job_id)
    }

    fn lock_jobs(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Tauri entry point: validate the request, register the job, spawn a worker
/// thread and return the job id immediately.
pub fn start_download(
    app: tauri::AppHandle,
    state: DownloadState,
    device: String,
    paths: Vec<String>,
    dest_dir: String,
) -> Result<DownloadStart, String> {
    if paths.is_empty() {
        return Err("Select at least one file or folder to download.".to_string());
    }
    if dest_dir.trim().is_empty() {
        return Err("Choose a folder to download into.".to_string());
    }
    let adb = Adb::locate()?;
    let serial = adb::ensure_serial(&device)?.to_string();
    let dest_path = PathBuf::from(&dest_dir);

    let job_id = Uuid::new_v4().to_string();
    let cancel_flag = state.register(&job_id);
    let jobs = state.clone();
    let job_for_thread = job_id.clone();

    thread::spawn(move || {
        let app_for_emit = app.clone();
        let mut emit = move |progress: DownloadProgress| {
            let _ = app_for_emit.emit("download-progress", progress);
        };
        let _ = run_download_with_state(
            &adb,
            &serial,
            &paths,
            &dest_path,
            &job_for_thread,
            &cancel_flag,
            &jobs,
            &mut emit,
        );
        jobs.remove(&job_for_thread);
    });

    Ok(DownloadStart { job_id })
}

// ---------------------------------------------------------------------------
// Planning data structures
// ---------------------------------------------------------------------------

/// One regular file found while scanning a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanFile {
    /// Path relative to the scanned folder root, using `/` separators.
    pub rel_path: String,
    pub size: u64,
}

/// Result of scanning one top-level remote target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScannedTarget {
    File {
        path: String,
        size: u64,
    },
    Folder {
        path: String,
        /// Relative paths of all descendant folders (not including the root).
        dirs: Vec<String>,
        files: Vec<ScanFile>,
        total_bytes: u64,
    },
}

/// A single file to transfer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadItem {
    /// Normalised remote path used with `adb shell cat`.
    pub remote_path: String,
    pub local_path: PathBuf,
    /// Expected size from the scan.
    pub size: u64,
    /// Human readable relative name shown in progress events.
    pub display_name: String,
}

/// Full plan for a download job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadPlan {
    /// Every local folder that has to exist before files are written
    /// (including the top-level folders of selected folders and empty folders).
    pub directories: Vec<PathBuf>,
    pub items: Vec<DownloadItem>,
    pub total_bytes: u64,
    pub files_total: u64,
}

/// Sanitised local path segments for a remote relative path (`/` separated).
fn local_segments(rel: &str) -> Vec<String> {
    rel.split('/')
        .filter(|segment| !segment.is_empty())
        .map(pathutil::local_component_name)
        .collect()
}

fn join_rel(base: &Path, rel: &str) -> PathBuf {
    let mut path = base.to_path_buf();
    for segment in local_segments(rel) {
        path.push(segment);
    }
    path
}

fn display_rel(rel: &str) -> String {
    local_segments(rel).join("/")
}

fn join_remote(root: &str, rel: &str) -> String {
    if rel.is_empty() {
        return root.to_string();
    }
    if root == "/" {
        format!("/{rel}")
    } else {
        format!("{root}/{rel}")
    }
}

fn pick_unique(
    used: &mut HashSet<String>,
    original: &str,
    is_dir: bool,
    name_exists: &dyn Fn(&str) -> bool,
) -> String {
    let exists = |candidate: &str| used.contains(candidate) || name_exists(candidate);
    let chosen = pathutil::unique_name(original, is_dir, &exists);
    used.insert(chosen.clone());
    chosen
}

/// Turn scanned targets into a concrete plan: unique local names, preserved
/// folder structure and flat transfer order. Pure function (unit tested).
pub fn build_plan(
    dest_dir: &Path,
    targets: &[ScannedTarget],
    name_exists: &dyn Fn(&str) -> bool,
) -> DownloadPlan {
    let mut used: HashSet<String> = HashSet::new();
    let mut directories: Vec<PathBuf> = Vec::new();
    let mut items: Vec<DownloadItem> = Vec::new();

    for target in targets {
        match target {
            ScannedTarget::File { path, size } => {
                let base = pathutil::remote_base_name(path);
                let safe_base = pathutil::sanitize_local_component(base);
                let local_name = pick_unique(&mut used, &safe_base, false, name_exists);
                items.push(DownloadItem {
                    remote_path: path.clone(),
                    local_path: dest_dir.join(&local_name),
                    size: *size,
                    display_name: local_name,
                });
            }
            ScannedTarget::Folder {
                path,
                dirs,
                files,
                ..
            } => {
                let base = pathutil::remote_base_name(path);
                let safe_base = pathutil::sanitize_local_component(base);
                let local_name = pick_unique(&mut used, &safe_base, true, name_exists);
                let root_local = dest_dir.join(&local_name);
                directories.push(root_local.clone());
                for dir in dirs {
                    directories.push(join_rel(&root_local, dir));
                }
                for file in files {
                    let local_path = join_rel(&root_local, &file.rel_path);
                    items.push(DownloadItem {
                        remote_path: join_remote(path, &file.rel_path),
                        local_path,
                        size: file.size,
                        display_name: format!("{local_name}/{}", display_rel(&file.rel_path)),
                    });
                }
            }
        }
    }

    let total_bytes: u64 = items.iter().map(|item| item.size).sum();
    let files_total = items.len() as u64;
    DownloadPlan {
        directories,
        items,
        total_bytes,
        files_total,
    }
}

// ---------------------------------------------------------------------------
// Scanning (remote)
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub enum ScanError {
    Cancelled,
    Failed(String),
}

enum RootKind {
    File { size: u64 },
    Folder,
    Unsupported(String),
}

#[derive(Default)]
struct BatchSlot {
    root: Option<RootKind>,
    dirs: Vec<String>,
    files: Vec<ScanFile>,
    rc: Option<i32>,
}

fn split_nul(data: &[u8]) -> Vec<&[u8]> {
    let mut records = Vec::new();
    let mut start = 0usize;
    for (index, byte) in data.iter().enumerate() {
        if *byte == 0 {
            if index > start {
                records.push(&data[start..index]);
            }
            start = index + 1;
        }
    }
    if start < data.len() {
        records.push(&data[start..]);
    }
    records
}

/// Extract a useful error line for `path` from batched find/stat stderr.
fn extract_target_error(stderr: &str, path: &str) -> String {
    let mut fallback: Option<String> = None;
    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cleaned = trimmed.strip_prefix("find: ").unwrap_or(trimmed);
        let cleaned = cleaned.strip_prefix("stat: ").unwrap_or(cleaned);
        fallback = Some(cleaned.to_string());
        let mut rest = cleaned;
        let matched = if let Some(after) = rest.strip_prefix('\'') {
            if let Some(stripped) = after.strip_prefix(path) {
                stripped.strip_prefix("': ").or_else(|| stripped.strip_prefix('\''))
            } else {
                None
            }
        } else if let Some(stripped) = rest.strip_prefix(path) {
            stripped.strip_prefix(": ")
        } else {
            None
        };
        if let Some(detail) = matched {
            let detail = detail.trim();
            if !detail.is_empty() {
                return detail.to_string();
            }
        }
        rest = cleaned;
        if rest.contains(path) {
            return rest.to_string();
        }
    }
    fallback.unwrap_or_else(|| "The device reported an unknown error.".to_string())
}

fn scan_batch(
    adb: &Adb,
    serial: &str,
    batch: &[String],
    cancel: &AtomicBool,
) -> Result<Vec<ScannedTarget>, ScanError> {
    // Markers are NUL terminated so names containing newlines survive.
    // `stat -L` resolves the type of each top-level target; `find -H` follows
    // only command-line symlinks and never descends into nested symlinks.
    let mut script = String::new();
    for (index, path) in batch.iter().enumerate() {
        let q = sh_quote(path);
        // `stat` always appends a newline, so the S record is NUL-terminated by
        // a separate printf and the parser trims the trailing newline.
        script.push_str(&format!(
            "printf 'T|{index}\\0'\nprintf 'S|'\nstat -Lc '%F|%s' -- {q}\nprintf '\\0'\nfind -H {q} -printf '%M|%s|%p\\0'\nprintf 'R|{index}|%s\\0' \"$?\"\n"
        ));
    }

    let output = adb
        .shell(serial, &script, SCAN_TIMEOUT, Some(cancel))
        .map_err(ScanError::Failed)?;
    if output.cancelled {
        return Err(ScanError::Cancelled);
    }
    if output.timed_out {
        return Err(ScanError::Failed(
            "Scanning the selected items timed out. The device may be busy or the selection may be too large; try downloading fewer items at a time."
                .to_string(),
        ));
    }

    let records = split_nul(&output.stdout);
    if records.is_empty() {
        let fallback = "Could not read the selected items from the device.";
        return Err(ScanError::Failed(adb::failure_message(
            &output, serial, fallback,
        )));
    }

    let mut slots: Vec<BatchSlot> = (0..batch.len()).map(|_| BatchSlot::default()).collect();
    let mut current: Option<usize> = None;

    for record in records {
        let text = String::from_utf8_lossy(record);
        if let Some(rest) = text.strip_prefix("T|") {
            if let Ok(index) = rest.trim().parse::<usize>() {
                if index < slots.len() {
                    current = Some(index);
                }
            }
            continue;
        }
        if let Some(rest) = text.strip_prefix("R|") {
            let mut parts = rest.splitn(2, '|');
            let index = parts.next().and_then(|v| v.trim().parse::<usize>().ok());
            let rc = parts.next().and_then(|v| v.trim().parse::<i32>().ok());
            if let (Some(index), Some(rc)) = (index, rc) {
                if let Some(slot) = slots.get_mut(index) {
                    slot.rc = Some(rc);
                }
            }
            current = None;
            continue;
        }
        let Some(index) = current else {
            continue;
        };
        let Some(slot) = slots.get_mut(index) else {
            continue;
        };
        let Some(target_path) = batch.get(index) else {
            continue;
        };

        if let Some(rest) = text.strip_prefix("S|") {
            let rest = rest.trim_end_matches(['\n', '\r']);
            let mut parts = rest.splitn(2, '|');
            let kind_field = parts.next().unwrap_or_default().trim();
            let size_field = parts.next().unwrap_or_default();
            if kind_field.is_empty() {
                // `stat -L` printed nothing: the target is missing (or a
                // dangling link). Leave the root unset so the failure is
                // reported from the tool's stderr instead of calling it a
                // "special file".
                continue;
            }
            let size = size_field.trim().parse::<u64>().unwrap_or(0);
            slot.root = Some(if kind_field.starts_with("directory") {
                RootKind::Folder
            } else if kind_field.starts_with("regular") {
                RootKind::File { size }
            } else {
                RootKind::Unsupported(kind_field.to_string())
            });
            continue;
        }

        let mut parts = text.splitn(3, '|');
        let (Some(mode), Some(size_field), Some(found_path)) =
            (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if found_path == target_path {
            // Root entry: its resolved type already came from `stat -L` above.
            continue;
        }
        let Some(rel) = found_path
            .strip_prefix(target_path.as_str())
            .and_then(|rest| rest.strip_prefix('/'))
        else {
            continue;
        };
        if rel.is_empty() {
            continue;
        }
        let type_char = mode.chars().next().unwrap_or('?');
        match type_char {
            'd' => slot.dirs.push(rel.to_string()),
            '-' => {
                let size = size_field.trim().parse::<u64>().unwrap_or(0);
                slot.files.push(ScanFile {
                    rel_path: rel.to_string(),
                    size,
                });
            }
            // Nested symlinks and special files are skipped: following them
            // could loop or escape the selected tree.
            _ => {}
        }
    }

    let stderr = clean_adb_stderr_lines(&output.stderr).join("\n");
    let mut results: Vec<ScannedTarget> = Vec::with_capacity(batch.len());

    for (index, slot) in slots.into_iter().enumerate() {
        let path = &batch[index];
        let name = pathutil::remote_base_name(path);
        let failed = slot.rc != Some(0);
        let error_detail = || extract_target_error(&stderr, path);

        match slot.root {
            None => {
                return Err(ScanError::Failed(format!(
                    "Cannot download \"{name}\": {}",
                    error_detail()
                )));
            }
            Some(RootKind::Unsupported(kind)) => {
                return Err(ScanError::Failed(format!(
                    "Cannot download \"{name}\": it is a {kind}, which is not supported."
                )));
            }
            Some(RootKind::File { size }) => {
                if failed && slot.dirs.is_empty() && slot.files.is_empty() {
                    return Err(ScanError::Failed(format!(
                        "Cannot download \"{name}\": {}",
                        error_detail()
                    )));
                }
                results.push(ScannedTarget::File {
                    path: path.clone(),
                    size,
                });
            }
            Some(RootKind::Folder) => {
                // A top-level folder with no descendants and a non-zero exit
                // status means the folder itself could not be read.
                if failed && slot.dirs.is_empty() && slot.files.is_empty() {
                    return Err(ScanError::Failed(format!(
                        "Cannot read folder \"{name}\": {}",
                        error_detail()
                    )));
                }
                let total_bytes: u64 = slot.files.iter().map(|file| file.size).sum();
                results.push(ScannedTarget::Folder {
                    path: path.clone(),
                    dirs: slot.dirs,
                    files: slot.files,
                    total_bytes,
                });
            }
        }
    }

    Ok(results)
}

/// Scan every top-level target on the device. Cancellation is checked between
/// batches and while each adb command runs.
pub fn scan_targets(
    adb: &Adb,
    serial: &str,
    raw_paths: &[String],
    cancel: &AtomicBool,
) -> Result<Vec<ScannedTarget>, ScanError> {
    let mut paths: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in raw_paths {
        let normalized = pathutil::normalize_remote_path(raw)
            .map_err(|e| ScanError::Failed(format!("Cannot download \"{raw}\": {e}")))?;
        if normalized == "/" {
            return Err(ScanError::Failed(
                "The device root folder cannot be downloaded.".to_string(),
            ));
        }
        if seen.insert(normalized.clone()) {
            paths.push(normalized);
        }
    }
    if paths.is_empty() {
        return Err(ScanError::Failed(
            "No files or folders were selected for download.".to_string(),
        ));
    }

    let mut results: Vec<ScannedTarget> = Vec::with_capacity(paths.len());
    for batch in paths.chunks(SCAN_BATCH_SIZE) {
        if cancel.load(Ordering::SeqCst) {
            return Err(ScanError::Cancelled);
        }
        let mut scanned = scan_batch(adb, serial, batch, cancel)?;
        results.append(&mut scanned);
    }
    Ok(results)
}

// ---------------------------------------------------------------------------
// Progress tracking
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadOutcome {
    Completed,
    Cancelled,
    Error(String),
}

struct SpeedTracker {
    ema: f64,
    has_sample: bool,
    last_time: Option<Instant>,
    last_bytes: u64,
}

impl SpeedTracker {
    fn new() -> Self {
        SpeedTracker {
            ema: 0.0,
            has_sample: false,
            last_time: None,
            last_bytes: 0,
        }
    }

    /// Feed a new (time, cumulative bytes) sample and return the smoothed speed.
    fn sample(&mut self, now: Instant, bytes: u64) -> f64 {
        let Some(previous) = self.last_time else {
            self.last_time = Some(now);
            self.last_bytes = bytes;
            return self.ema;
        };
        let dt = now.saturating_duration_since(previous).as_secs_f64();
        let delta_bytes = bytes.saturating_sub(self.last_bytes) as f64;
        if dt < SAMPLE_MIN_SECONDS {
            return self.ema;
        }
        self.last_time = Some(now);
        self.last_bytes = bytes;
        let instant = (delta_bytes / dt).max(0.0);
        if !self.has_sample {
            self.ema = instant;
            self.has_sample = true;
        } else {
            // 0.35 * new + 0.65 * old
            self.ema = 0.35 * instant + 0.65 * self.ema;
        }
        if self.ema.is_finite() {
            self.ema
        } else {
            0.0
        }
    }
}

struct Sink<'a> {
    emit: &'a mut dyn FnMut(DownloadProgress),
    job_id: String,
    destination: String,
    started: Instant,
    total_bytes: u64,
    files_total: u64,
    bytes_downloaded: u64,
    files_done: u64,
    current_file: Option<String>,
    current_file_bytes: u64,
    current_file_total: u64,
    speed_bps: f64,
    speed: SpeedTracker,
    last_emit: Instant,
}

impl<'a> Sink<'a> {
    fn new(emit: &'a mut dyn FnMut(DownloadProgress), job_id: &str, destination: String) -> Self {
        Sink {
            emit,
            job_id: job_id.to_string(),
            destination,
            started: Instant::now(),
            total_bytes: 0,
            files_total: 0,
            bytes_downloaded: 0,
            files_done: 0,
            current_file: None,
            current_file_bytes: 0,
            current_file_total: 0,
            speed_bps: 0.0,
            speed: SpeedTracker::new(),
            last_emit: Instant::now(),
        }
    }

    fn snapshot(&self, status: DownloadStatus, error: Option<String>) -> DownloadProgress {
        let elapsed = self.started.elapsed();
        let elapsed_secs = elapsed.as_secs_f64();
        let average = if elapsed_secs > 0.000_001 && self.bytes_downloaded > 0 {
            self.bytes_downloaded as f64 / elapsed_secs
        } else {
            0.0
        };
        let average = if average.is_finite() && average >= 0.0 {
            average
        } else {
            0.0
        };
        let speed = if status == DownloadStatus::Downloading && self.speed_bps.is_finite() {
            self.speed_bps.max(0.0)
        } else {
            0.0
        };
        let reported_bytes = if self.total_bytes > 0 {
            self.bytes_downloaded.min(self.total_bytes)
        } else {
            0
        };
        let reported_current_bytes = if self.current_file_total > 0 {
            self.current_file_bytes.min(self.current_file_total)
        } else {
            0
        };
        DownloadProgress {
            job_id: self.job_id.clone(),
            status,
            bytes_downloaded: reported_bytes,
            total_bytes: self.total_bytes,
            speed_bps: speed,
            average_speed_bps: average,
            current_file: self.current_file.clone(),
            current_file_bytes: reported_current_bytes,
            current_file_total: self.current_file_total,
            files_done: self.files_done,
            files_total: self.files_total,
            destination: self.destination.clone(),
            elapsed_ms: elapsed.as_millis().min(u64::MAX as u128) as u64,
            error,
        }
    }

    fn emit_status(&mut self, status: DownloadStatus, error: Option<String>) {
        let progress = self.snapshot(status, error);
        (self.emit)(progress);
    }

    /// Emit a `downloading` snapshot at most every ~100 ms and update the
    /// smoothed speed from the window delta.
    fn emit_throttled(&mut self) {
        let now = Instant::now();
        if now.saturating_duration_since(self.last_emit) < EMIT_INTERVAL {
            return;
        }
        self.speed_bps = self.speed.sample(now, self.bytes_downloaded);
        self.last_emit = now;
        self.emit_status(DownloadStatus::Downloading, None);
    }

    fn finish(&mut self, outcome: DownloadOutcome) -> DownloadOutcome {
        match &outcome {
            DownloadOutcome::Completed => {
                self.bytes_downloaded = self.total_bytes;
                self.files_done = self.files_total;
                self.current_file = None;
                self.current_file_bytes = 0;
                self.current_file_total = 0;
                self.speed_bps = 0.0;
                self.emit_status(DownloadStatus::Completed, None);
            }
            DownloadOutcome::Cancelled => {
                self.speed_bps = 0.0;
                self.emit_status(DownloadStatus::Cancelled, None);
            }
            DownloadOutcome::Error(message) => {
                self.speed_bps = 0.0;
                self.emit_status(DownloadStatus::Error, Some(message.clone()));
            }
        }
        outcome
    }
}

// ---------------------------------------------------------------------------
// Streaming a single file
// ---------------------------------------------------------------------------

enum FileOutcome {
    Done,
    Cancelled,
    Failed(String),
}

/// Create a fresh, unpredictable temporary file in `dir` with `create_new` so
/// pre-existing files (including `<name>.part`) are never touched.
fn create_temp_file(dir: &Path) -> Result<(PathBuf, File), String> {
    for _ in 0..16 {
        let path = dir.join(format!(".afe-{}.part", Uuid::new_v4()));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Could not create a unique temporary file.".to_string())
}

/// Publish `temp_path` under a non-clobbering final name derived from
/// `preferred`.
///
/// `hard_link` fails with `AlreadyExists` when the final path was created
/// after planning, in which case the next `name (n).ext` candidate is tried.
/// On filesystems without hard-link support the name is reserved with
/// `create_new` and then atomically replaced by our own file.
fn finalize_temp_file(temp_path: &Path, preferred: &Path) -> Result<PathBuf, String> {
    let dir = preferred
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let original_name = preferred
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let (stem, ext) = pathutil::split_extension(original_name);
    let max_bytes = pathutil::MAX_LOCAL_NAME_BYTES;
    let mut counter: u64 = 0;
    loop {
        let candidate_name = if counter == 0 {
            pathutil::fit_name(stem, "", ext, max_bytes)
        } else {
            pathutil::fit_name(stem, &format!(" ({counter})"), ext, max_bytes)
        };
        let candidate = dir.join(&candidate_name);
        match fs::hard_link(temp_path, &candidate) {
            Ok(()) => {
                let _ = fs::remove_file(temp_path);
                return Ok(candidate);
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(_) => {
                // Hard links are unavailable here. Reserve the final name
                // without clobbering, then rename our own file onto it.
                match OpenOptions::new().write(true).create_new(true).open(&candidate) {
                    Ok(reserved) => {
                        drop(reserved);
                        match fs::rename(temp_path, &candidate) {
                            Ok(()) => return Ok(candidate),
                            Err(error) => {
                                let _ = fs::remove_file(&candidate);
                                return Err(format!(
                                    "Could not save the downloaded file \"{}\": {error}",
                                    candidate.display()
                                ));
                            }
                        }
                    }
                    Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                    Err(error) => {
                        return Err(format!(
                            "Could not save the downloaded file \"{}\": {error}",
                            candidate.display()
                        ));
                    }
                }
            }
        }
        counter += 1;
        if counter > 100_000 {
            return Err(format!(
                "Could not find an available file name for \"{}\".",
                preferred.display()
            ));
        }
    }
}

/// Kill the transfer, stop both helper threads, close the partial file and
/// delete our temporary file. Used on cancellation, write errors and read
/// errors. Only `temp_path` (which this job created) is ever removed.
fn abort_transfer(
    child: &mut std::process::Child,
    file: File,
    chunk_rx: std::sync::mpsc::Receiver<std::io::Result<Vec<u8>>>,
    reader_handle: thread::JoinHandle<()>,
    stderr_handle: Option<thread::JoinHandle<Vec<u8>>>,
    temp_path: &Path,
) {
    let _ = child.kill();
    let _ = child.wait();
    drop(chunk_rx);
    drop(file);
    let _ = reader_handle.join();
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }
    let _ = fs::remove_file(temp_path);
}

fn download_one(
    adb: &Adb,
    serial: &str,
    item: &DownloadItem,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(u64),
) -> FileOutcome {
    let remote_label = item.display_name.clone();
    let parent_dir = item
        .local_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    if let Err(error) = fs::create_dir_all(&parent_dir) {
        return FileOutcome::Failed(format!(
            "Could not create the local folder \"{}\": {error}",
            parent_dir.display()
        ));
    }

    let (part_path, mut file) = match create_temp_file(&parent_dir) {
        Ok(pair) => pair,
        Err(error) => {
            return FileOutcome::Failed(format!(
                "Could not create a temporary file in \"{}\": {error}",
                parent_dir.display()
            ));
        }
    };

    let quoted_remote = sh_quote(&item.remote_path);
    let mut child = match adb.cat_child(serial, &quoted_remote) {
        Ok(child) => child,
        Err(error) => {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return FileOutcome::Failed(error);
        }
    };

    let mut stdout = match child.stdout.take() {
        Some(pipe) => pipe,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            drop(file);
            let _ = fs::remove_file(&part_path);
            return FileOutcome::Failed(format!(
                "Could not read \"{remote_label}\" from the device."
            ));
        }
    };
    let stderr_handle = child.stderr.take().map(adb::read_all_in_thread);

    // Read stdout on a helper thread and forward 64 KiB chunks through a
    // bounded channel. Waiting with a timeout keeps cancellation responsive
    // even when adb stalls and stops producing output.
    let (chunk_tx, chunk_rx) = std::sync::mpsc::sync_channel::<std::io::Result<Vec<u8>>>(8);
    let reader_handle = thread::spawn(move || {
        let mut buffer = vec![0u8; CHUNK_SIZE];
        loop {
            match stdout.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    if chunk_tx.send(Ok(buffer[..count].to_vec())).is_err() {
                        break;
                    }
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => {
                    let _ = chunk_tx.send(Err(error));
                    break;
                }
            }
        }
    });

    loop {
        if cancel.load(Ordering::SeqCst) {
            abort_transfer(
                &mut child,
                file,
                chunk_rx,
                reader_handle,
                stderr_handle,
                &part_path,
            );
            return FileOutcome::Cancelled;
        }
        match chunk_rx.recv_timeout(Duration::from_millis(50)) {
            Ok(Ok(chunk)) => {
                if let Err(error) = file.write_all(&chunk) {
                    abort_transfer(
                        &mut child,
                        file,
                        chunk_rx,
                        reader_handle,
                        stderr_handle,
                        &part_path,
                    );
                    return FileOutcome::Failed(format!(
                        "Could not write \"{}\" to disk: {error}",
                        item.local_path.display()
                    ));
                }
                on_chunk(chunk.len() as u64);
            }
            Ok(Err(error)) => {
                abort_transfer(
                    &mut child,
                    file,
                    chunk_rx,
                    reader_handle,
                    stderr_handle,
                    &part_path,
                );
                return FileOutcome::Failed(format!(
                    "Could not download \"{remote_label}\": {error}"
                ));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = reader_handle.join();

    let status = child.wait();
    let stderr_bytes = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();

    if cancel.load(Ordering::SeqCst) {
        drop(file);
        let _ = fs::remove_file(&part_path);
        return FileOutcome::Cancelled;
    }

    let exit_code = status.ok().and_then(|s| s.code());
    if exit_code != Some(0) {
        drop(file);
        let _ = fs::remove_file(&part_path);
        let detail = describe_adb_failure(&stderr, serial).unwrap_or_else(|| {
            let cleaned = clean_adb_stderr(&stderr);
            if cleaned.is_empty() {
                "the transfer was interrupted.".to_string()
            } else {
                cleaned
            }
        });
        return FileOutcome::Failed(format!("Could not download \"{remote_label}\": {detail}"));
    }

    drop(file);
    match finalize_temp_file(&part_path, &item.local_path) {
        Ok(_) => FileOutcome::Done,
        Err(error) => {
            let _ = fs::remove_file(&part_path);
            FileOutcome::Failed(error)
        }
    }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/// Resolve the destination folder as far as possible so two jobs referring to
/// the same folder through different spellings share reservation keys.
fn destination_key(dest_dir: &Path) -> PathBuf {
    fs::canonicalize(dest_dir).unwrap_or_else(|_| dest_dir.to_path_buf())
}

/// Build a plan whose top-level names avoid existing files, names reserved by
/// other active jobs and names reserved by this plan, then reserve those
/// top-level names atomically. Retries when another job wins the race.
fn plan_for_job(
    dest_dir: &Path,
    targets: &[ScannedTarget],
    state: &DownloadState,
) -> Result<(DownloadPlan, DownloadReservation), String> {
    let key_dir = destination_key(dest_dir);
    for _ in 0..10_000 {
        let plan = build_plan(dest_dir, targets, &|name| {
            fs::symlink_metadata(dest_dir.join(name)).is_ok()
                || state.is_reserved(&key_dir.join(name))
        });
        let mut reserved_paths: Vec<PathBuf> = Vec::new();
        for item in &plan.items {
            if item.local_path.parent() == Some(dest_dir) {
                if let Some(name) = item.local_path.file_name() {
                    reserved_paths.push(key_dir.join(name));
                }
            }
        }
        for dir in &plan.directories {
            if dir.parent() == Some(dest_dir) {
                if let Some(name) = dir.file_name() {
                    reserved_paths.push(key_dir.join(name));
                }
            }
        }
        if let Some(reservation) = state.try_reserve(&reserved_paths) {
            return Ok((plan, reservation));
        }
    }
    Err("Could not reserve unique names in the destination folder because other downloads are still using them.".to_string())
}

/// Execute a complete download job using an isolated reservation state.
///
/// Emits a `preparing` snapshot, then `downloading` snapshots while bytes
/// flow, and exactly one terminal snapshot (`completed`, `cancelled` or
/// `error`). The final snapshot is always emitted, even for validation errors.
#[cfg(test)]
pub fn run_download(
    adb: &Adb,
    serial: &str,
    raw_paths: &[String],
    dest_dir: &Path,
    job_id: &str,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(DownloadProgress),
) -> DownloadOutcome {
    let state = DownloadState::default();
    run_download_with_state(
        adb, serial, raw_paths, dest_dir, job_id, cancel, &state, emit,
    )
}

/// Execute a complete download job while sharing destination reservations via
/// `state` with other concurrent jobs.
#[allow(clippy::too_many_arguments)]
pub fn run_download_with_state(
    adb: &Adb,
    serial: &str,
    raw_paths: &[String],
    dest_dir: &Path,
    job_id: &str,
    cancel: &AtomicBool,
    state: &DownloadState,
    emit: &mut dyn FnMut(DownloadProgress),
) -> DownloadOutcome {
    let destination = dest_dir.to_string_lossy().into_owned();
    let mut sink = Sink::new(emit, job_id, destination);
    sink.emit_status(DownloadStatus::Preparing, None);

    if cancel.load(Ordering::SeqCst) {
        return sink.finish(DownloadOutcome::Cancelled);
    }

    // Validate the local destination before doing remote work.
    if let Ok(metadata) = fs::metadata(dest_dir) {
        if !metadata.is_dir() {
            return sink.finish(DownloadOutcome::Error(format!(
                "The download destination is not a folder: {}",
                dest_dir.display()
            )));
        }
    }

    let targets = match scan_targets(adb, serial, raw_paths, cancel) {
        Ok(targets) => targets,
        Err(ScanError::Cancelled) => return sink.finish(DownloadOutcome::Cancelled),
        Err(ScanError::Failed(message)) => {
            return sink.finish(DownloadOutcome::Error(message))
        }
    };
    if cancel.load(Ordering::SeqCst) {
        return sink.finish(DownloadOutcome::Cancelled);
    }

    let (plan, _reservation) = match plan_for_job(dest_dir, &targets, state) {
        Ok(pair) => pair,
        Err(message) => return sink.finish(DownloadOutcome::Error(message)),
    };
    sink.total_bytes = plan.total_bytes;
    sink.files_total = plan.files_total;

    // Create the destination and every planned folder (including empty ones).
    if let Err(error) = fs::create_dir_all(dest_dir) {
        return sink.finish(DownloadOutcome::Error(format!(
            "Could not create the download folder \"{}\": {error}",
            dest_dir.display()
        )));
    }
    for dir in &plan.directories {
        if let Err(error) = fs::create_dir_all(dir) {
            return sink.finish(DownloadOutcome::Error(format!(
                "Could not create the local folder \"{}\": {error}",
                dir.display()
            )));
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return sink.finish(DownloadOutcome::Cancelled);
    }

    sink.current_file = plan.items.first().map(|item| item.display_name.clone());
    sink.current_file_total = plan.items.first().map(|item| item.size).unwrap_or(0);
    sink.last_emit = Instant::now();
    sink.emit_status(DownloadStatus::Downloading, None);

    for (index, item) in plan.items.iter().enumerate() {
        if index > 0 {
            if cancel.load(Ordering::SeqCst) {
                return sink.finish(DownloadOutcome::Cancelled);
            }
            sink.current_file = Some(item.display_name.clone());
            sink.current_file_bytes = 0;
            sink.current_file_total = item.size;
            sink.emit_status(DownloadStatus::Downloading, None);
        }

        let outcome = {
            let sink_ref = &mut sink;
            let mut on_chunk = |count: u64| {
                sink_ref.bytes_downloaded += count;
                sink_ref.current_file_bytes += count;
                sink_ref.emit_throttled();
            };
            download_one(adb, serial, item, cancel, &mut on_chunk)
        };

        match outcome {
            FileOutcome::Done => {
                sink.files_done += 1;
                sink.current_file_bytes = item.size;
            }
            FileOutcome::Cancelled => {
                return sink.finish(DownloadOutcome::Cancelled);
            }
            FileOutcome::Failed(message) => {
                return sink.finish(DownloadOutcome::Error(message));
            }
        }
    }

    sink.finish(DownloadOutcome::Completed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder_target(path: &str, dirs: &[&str], files: &[(&str, u64)]) -> ScannedTarget {
        let files: Vec<ScanFile> = files
            .iter()
            .map(|(rel, size)| ScanFile {
                rel_path: rel.to_string(),
                size: *size,
            })
            .collect();
        ScannedTarget::Folder {
            path: path.to_string(),
            dirs: dirs.iter().map(|d| d.to_string()).collect(),
            total_bytes: files.iter().map(|f| f.size).sum(),
            files,
        }
    }

    #[test]
    fn build_plan_preserves_structure_and_empty_folders() {
        let dest = Path::new("/tmp/afe_dest");
        let targets = vec![
            ScannedTarget::File {
                path: "/sdcard/Download/report.pdf".to_string(),
                size: 1000,
            },
            folder_target(
                "/sdcard/DCIM/Trip",
                &["sub dir", "sub dir/nested", "empty"],
                &[
                    ("photo one.jpg", 500),
                    ("sub dir/nested/deep.bin", 250),
                ],
            ),
        ];
        let plan = build_plan(dest, &targets, &|_| false);

        assert_eq!(plan.files_total, 3);
        assert_eq!(plan.total_bytes, 1750);
        assert_eq!(
            plan.directories,
            vec![
                PathBuf::from("/tmp/afe_dest/Trip"),
                PathBuf::from("/tmp/afe_dest/Trip/sub dir"),
                PathBuf::from("/tmp/afe_dest/Trip/sub dir/nested"),
                PathBuf::from("/tmp/afe_dest/Trip/empty"),
            ]
        );
        let items: Vec<(String, PathBuf, u64, String)> = plan
            .items
            .iter()
            .map(|i| {
                (
                    i.remote_path.clone(),
                    i.local_path.clone(),
                    i.size,
                    i.display_name.clone(),
                )
            })
            .collect();
        assert_eq!(
            items,
            vec![
                (
                    "/sdcard/Download/report.pdf".to_string(),
                    PathBuf::from("/tmp/afe_dest/report.pdf"),
                    1000,
                    "report.pdf".to_string()
                ),
                (
                    "/sdcard/DCIM/Trip/photo one.jpg".to_string(),
                    PathBuf::from("/tmp/afe_dest/Trip/photo one.jpg"),
                    500,
                    "Trip/photo one.jpg".to_string()
                ),
                (
                    "/sdcard/DCIM/Trip/sub dir/nested/deep.bin".to_string(),
                    PathBuf::from("/tmp/afe_dest/Trip/sub dir/nested/deep.bin"),
                    250,
                    "Trip/sub dir/nested/deep.bin".to_string()
                ),
            ]
        );
    }

    #[test]
    fn build_plan_unique_names_files_folders_and_duplicates() {
        let dest = Path::new("/tmp/afe_dest");
        let existing = |name: &str| {
            matches!(
                name,
                "photo.jpg" | "photo (1).jpg" | "folder" | ".bashrc" | "dir"
            )
        };
        let targets = vec![
            ScannedTarget::File {
                path: "/sdcard/A/photo.jpg".to_string(),
                size: 10,
            },
            ScannedTarget::File {
                path: "/sdcard/A/.bashrc".to_string(),
                size: 2,
            },
            folder_target("/sdcard/A/folder", &[], &[]),
            folder_target("/sdcard/A/folder", &[], &[]),
            folder_target("/sdcard/A/dir", &[], &[]),
            ScannedTarget::File {
                path: "/sdcard/B/photo.jpg".to_string(),
                size: 20,
            },
        ];
        let plan = build_plan(dest, &targets, &existing);
        let names: Vec<&str> = plan
            .items
            .iter()
            .map(|i| i.display_name.as_str())
            .chain(
                plan.directories
                    .iter()
                    .filter(|p| p.parent() == Some(dest))
                    .map(|p| p.file_name().unwrap().to_str().unwrap()),
            )
            .collect();
        // Items first, then top-level folders: photo (2).jpg, .bashrc (1),
        // photo (3).jpg, folder (1), folder (2), dir (1).
        assert_eq!(
            names,
            vec![
                "photo (2).jpg",
                ".bashrc (1)",
                "photo (3).jpg",
                "folder (1)",
                "folder (2)",
                "dir (1)"
            ]
        );
        assert_eq!(plan.total_bytes, 32);
        assert_eq!(plan.files_total, 3);
        // Both duplicate folders get their own directory entry.
        assert!(plan
            .directories
            .contains(&PathBuf::from("/tmp/afe_dest/folder (1)")));
        assert!(plan
            .directories
            .contains(&PathBuf::from("/tmp/afe_dest/folder (2)")));
    }

    #[test]
    fn build_plan_handles_files_with_dots_and_folders_with_dots() {
        let dest = Path::new("/tmp/afe_dest");
        let existing = |name: &str| {
            matches!(
                name,
                "archive.tar.gz" | "my.folder" | ".config.json" | "my.folder (1)"
            )
        };
        let targets = vec![
            ScannedTarget::File {
                path: "/sdcard/archive.tar.gz".to_string(),
                size: 1,
            },
            ScannedTarget::File {
                path: "/sdcard/.config.json".to_string(),
                size: 2,
            },
            folder_target("/sdcard/my.folder", &[], &[]),
        ];
        let plan = build_plan(dest, &targets, &existing);
        assert_eq!(plan.items[0].display_name, "archive.tar (1).gz");
        assert_eq!(plan.items[1].display_name, ".config (1).json");
        assert_eq!(
            plan.directories,
            vec![PathBuf::from("/tmp/afe_dest/my.folder (2)")]
        );
        assert_eq!(plan.total_bytes, 3);
    }

    #[test]
    fn build_plan_supports_root_level_paths() {
        let dest = Path::new("/tmp/afe_dest");
        let targets = vec![folder_target("/sdcard", &["Download"], &[("Download/a.txt", 5)])];
        let plan = build_plan(dest, &targets, &|_| false);
        assert_eq!(plan.directories[0], PathBuf::from("/tmp/afe_dest/sdcard"));
        assert_eq!(
            plan.items[0].remote_path,
            "/sdcard/Download/a.txt"
        );
        assert_eq!(
            plan.items[0].local_path,
            PathBuf::from("/tmp/afe_dest/sdcard/Download/a.txt")
        );
    }

    #[test]
    fn build_plan_sanitizes_unsafe_local_segments_and_keeps_names_bounded() {
        use std::path::Component;

        let dest = Path::new("/tmp/afe_dest");
        let targets = vec![
            ScannedTarget::File {
                path: "/sdcard/Download/a\\b.txt".to_string(),
                size: 1,
            },
            ScannedTarget::File {
                path: "/sdcard/Download/CON".to_string(),
                size: 2,
            },
            folder_target(
                "/sdcard/Download/dir",
                &["..", "sub\\nested"],
                &[("..\\escape.txt", 3)],
            ),
        ];
        let plan = build_plan(dest, &targets, &|_| false);
        assert_eq!(plan.items[0].display_name, "a_b.txt");
        assert_eq!(plan.items[1].display_name, "_CON");
        assert_eq!(
            plan.directories,
            vec![
                PathBuf::from("/tmp/afe_dest/dir"),
                PathBuf::from("/tmp/afe_dest/dir/__"),
                PathBuf::from("/tmp/afe_dest/dir/sub_nested"),
            ]
        );
        assert_eq!(plan.items[2].local_path, PathBuf::from("/tmp/afe_dest/dir/.._escape.txt"));
        for item in &plan.items {
            assert!(item.local_path.starts_with(dest));
            let relative = item.local_path.strip_prefix(dest).unwrap();
            for component in relative.components() {
                if let Component::Normal(segment) = component {
                    let segment = segment.to_str().unwrap();
                    assert!(!segment.contains('\\'), "{segment}");
                    assert_ne!(segment, ".");
                    assert_ne!(segment, "..");
                }
            }
        }
    }

    #[test]
    fn build_plan_truncates_long_names_and_keeps_suffix_within_limit() {
        let dest = Path::new("/tmp/afe_dest");
        let max = pathutil::MAX_LOCAL_NAME_BYTES;
        let long_file = format!("{}.txt", "a".repeat(max - 4));
        assert_eq!(long_file.len(), max);
        let long_folder = "f".repeat(max);
        let existing = |name: &str| name == long_file || name == long_folder;
        let targets = vec![
            ScannedTarget::File {
                path: format!("/sdcard/Download/{long_file}"),
                size: 1,
            },
            folder_target(&format!("/sdcard/Download/{long_folder}"), &[], &[]),
        ];
        let plan = build_plan(dest, &targets, &existing);
        let file_name = plan.items[0].display_name.clone();
        assert!(file_name.len() <= max, "{} > {max}", file_name.len());
        assert_eq!(file_name.len(), max);
        assert!(file_name.ends_with(" (1).txt"), "{file_name}");
        let dir_name = plan.directories[0]
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert_eq!(dir_name.len(), max);
        assert!(dir_name.ends_with(" (1)"), "{dir_name}");

        // Even a name longer than the local limit is truncated safely while
        // preserving its extension.
        let oversized = format!("{}.log", "b".repeat(400));
        let target = vec![ScannedTarget::File {
            path: format!("/sdcard/Download/{oversized}"),
            size: 1,
        }];
        let plan = build_plan(dest, &target, &|_| false);
        let name = plan.items[0].display_name.clone();
        assert!(name.len() <= max, "{} > {max}", name.len());
        assert!(name.ends_with(".log"), "{name}");
    }

    #[test]
    fn plan_for_job_reserves_top_level_names_for_concurrent_jobs() {
        let base = std::env::temp_dir().join(format!("afe-reserve-{}", Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        let dest = base.join("dest");
        fs::create_dir_all(&dest).unwrap();
        let state = DownloadState::default();
        let targets = vec![
            ScannedTarget::File {
                path: "/sdcard/Download/report.txt".to_string(),
                size: 4,
            },
            folder_target("/sdcard/Download/Trip", &[], &[]),
        ];
        let (plan1, reservation1) = plan_for_job(&dest, &targets, &state).expect("first plan");
        assert_eq!(plan1.items[0].display_name, "report.txt");
        assert_eq!(plan1.directories[0], dest.join("Trip"));
        let key_dest = destination_key(&dest);
        assert!(state.is_reserved(&key_dest.join("report.txt")));
        assert!(state.is_reserved(&key_dest.join("Trip")));

        // A second job planning the same targets picks fresh names.
        let (plan2, _reservation2) = plan_for_job(&dest, &targets, &state).expect("second plan");
        assert_eq!(plan2.items[0].display_name, "report (1).txt");
        assert_eq!(plan2.directories[0], dest.join("Trip (1)"));

        // Releasing the first reservation frees its names again while the
        // second job's names stay reserved.
        drop(reservation1);
        assert!(!state.is_reserved(&key_dest.join("report.txt")));
        assert!(state.is_reserved(&key_dest.join("Trip (1)")));
        let (plan3, _reservation3) = plan_for_job(&dest, &targets, &state).expect("third plan");
        assert_eq!(plan3.items[0].display_name, "report.txt");
        assert_eq!(plan3.directories[0], dest.join("Trip"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn finalize_temp_file_never_overwrites_existing_files() {
        let dir = std::env::temp_dir().join(format!("afe-finalize-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let preferred = dir.join("foo.txt");
        fs::write(&preferred, b"keep me").unwrap();
        fs::write(dir.join("foo (1).txt"), b"keep me too").unwrap();
        let temp = dir.join(".afe-test.part");
        fs::write(&temp, b"new content").unwrap();
        let final_path = finalize_temp_file(&temp, &preferred).expect("finalize");
        assert_eq!(final_path, dir.join("foo (2).txt"));
        assert_eq!(fs::read(&preferred).unwrap(), b"keep me");
        assert_eq!(fs::read(dir.join("foo (1).txt")).unwrap(), b"keep me too");
        assert_eq!(fs::read(&final_path).unwrap(), b"new content");
        assert!(!temp.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn speed_tracker_smooths_with_ema() {
        let mut tracker = SpeedTracker::new();
        let start = Instant::now();
        // First sample only establishes the baseline window.
        assert_eq!(tracker.sample(start, 0), 0.0);
        // 1 MB in 0.1 s -> 10 MB/s as the first real measurement.
        let first = tracker.sample(start + Duration::from_millis(100), 1_000_000);
        assert!((first - 10_000_000.0).abs() < 1.0, "first={first}");
        // 0.5 MB in 0.1 s -> 5 MB/s; EMA = 0.35*5M + 0.65*10M = 8.25M.
        let second = tracker.sample(start + Duration::from_millis(200), 1_500_000);
        assert!((second - 8_250_000.0).abs() < 1.0, "second={second}");
        // Very short windows are ignored.
        let third = tracker.sample(start + Duration::from_millis(205), 1_600_000);
        assert_eq!(third, second);
        // Idle window (no new bytes) decays the estimate.
        let idle = tracker.sample(start + Duration::from_millis(300), 1_500_000);
        assert!(idle < second && idle > 0.0);
    }

    #[test]
    fn extract_target_error_cleans_find_and_stat_messages() {
        let stderr = "find: '/sdcard/Download/missing': No such file or directory\nfind: /data: Permission denied\n";
        assert_eq!(
            extract_target_error(stderr, "/sdcard/Download/missing"),
            "No such file or directory"
        );
        assert_eq!(extract_target_error(stderr, "/data"), "Permission denied");
        assert_eq!(
            extract_target_error("find: '/other/x': Permission denied", "/wanted"),
            "'/other/x': Permission denied"
        );
        assert_eq!(
            extract_target_error("", "/wanted"),
            "The device reported an unknown error."
        );
        assert_eq!(
            extract_target_error("stat: '/sdcard/a b': No such file or directory", "/sdcard/a b"),
            "No such file or directory"
        );
    }

    #[test]
    fn download_state_registers_and_cancels_jobs() {
        let state = DownloadState::default();
        let first = state.register("job-1");
        let second = state.register("job-2");
        assert!(state.is_active("job-1"));
        assert!(!first.load(Ordering::SeqCst));
        assert!(state.cancel("job-1"));
        assert!(first.load(Ordering::SeqCst));
        assert!(!second.load(Ordering::SeqCst));
        assert!(!state.cancel("missing"));
        state.remove("job-1");
        assert!(!state.is_active("job-1"));
        assert!(state.is_active("job-2"));
    }

    #[test]
    fn split_nul_keeps_newlines_and_skips_empty_records() {
        let data = b"T|0\0drwx|10|/a b\0file\0\0tail";
        let records: Vec<String> = split_nul(data)
            .into_iter()
            .map(|r| String::from_utf8_lossy(r).into_owned())
            .collect();
        assert_eq!(records, vec!["T|0", "drwx|10|/a b", "file", "tail"]);
        assert!(split_nul(b"").is_empty());
        assert_eq!(
            split_nul(b"line1\nline2\0").len(),
            1,
            "embedded newlines stay inside one record"
        );
    }

    // -----------------------------------------------------------------------
    // Engine integration tests using a fake `adb` shell script (Unix only).
    // -----------------------------------------------------------------------

    #[cfg(unix)]
    mod engine {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        /// Fake adb that maps remote `/sdcard/...` paths onto a local fixture
        /// directory and understands only the commands the download engine uses.
        const FAKE_ADB: &str = r#"#!/usr/bin/env bash
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)/root"
if [ "${1:-}" = "-s" ]; then shift 2; fi
sub="${1:-}"; shift || true
if [ "$sub" = "shell" ]; then
  find() {
    local path="" fmt=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -H) shift ;;
        -printf) fmt="$2"; shift 2 ;;
        *) path="$1"; shift ;;
      esac
    done
    local localpath="$ROOT$path"
    /usr/bin/find -H "$localpath" -printf "$fmt" 2>/dev/null | while IFS= read -r -d '' rec; do
      printf '%s\0' "${rec/$localpath/$path}"
    done
    local rc=${PIPESTATUS[0]}
    if [ "$rc" -ne 0 ]; then
      echo "find: '$path': No such file or directory" >&2
    fi
    return "$rc"
  }
  stat() {
    local fmt="" path=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -L) shift ;;
        -Lc) fmt="$2"; shift 2 ;;
        -c) fmt="$2"; shift 2 ;;
        --) shift ;;
        *) path="$1"; shift ;;
      esac
    done
    local localpath="$ROOT$path"
    if [ ! -e "$localpath" ]; then
      echo "stat: '$path': No such file or directory" >&2
      return 1
    fi
    local out
    out=$(/usr/bin/stat -L -c "$fmt" -- "$localpath") || return 1
    printf '%s' "${out/#$localpath/$path}"
    return 0
  }
  cmd="${1:-}"
  case "$cmd" in
    "cat -- "*)
      quoted="${cmd#cat -- }"
      path=$(eval "printf '%s' $quoted")
      localpath="$ROOT$path"
      case "$path" in
        *unreadable*)
          echo "cat: $path: Permission denied" >&2
          exit 1
          ;;
        *midfail*)
          printf 'partial-error-text'
          echo "cat: $path: Input/output error" >&2
          exit 1
          ;;
      esac
      if [ -f "$localpath" ]; then
        case "$path" in
          *slow*)
            size=$(/usr/bin/stat -c %s -- "$localpath")
            offset=0
            while [ "$offset" -lt "$size" ]; do
              /usr/bin/dd if="$localpath" bs=65536 skip=$((offset / 65536)) count=1 status=none
              offset=$((offset + 65536))
              sleep 0.05
            done
            exit 0
            ;;
        esac
        exec /bin/cat -- "$localpath"
      fi
      echo "cat: $path: No such file or directory" >&2
      exit 1
      ;;
  esac
  eval "$1"
  exit $?
else
  echo "fake adb: unsupported subcommand: $sub" >&2
  exit 97
fi
"#;

        struct Fixture {
            base: PathBuf,
            adb: Adb,
            root: PathBuf,
        }

        impl Fixture {
            fn new(label: &str) -> Fixture {
                let base = std::env::temp_dir().join(format!(
                    "afe-dl-test-{}-{}",
                    label,
                    Uuid::new_v4()
                ));
                let root = base.join("root");
                fs::create_dir_all(&root).unwrap();
                let script = base.join("adb");
                fs::write(&script, FAKE_ADB).unwrap();
                let mut perms = fs::metadata(&script).unwrap().permissions();
                perms.set_mode(0o755);
                fs::set_permissions(&script, perms).unwrap();
                Fixture {
                    adb: Adb::from_path(&script),
                    base,
                    root,
                }
            }

            fn remote(&self, remote_path: &str) -> PathBuf {
                join_rel(&self.root, remote_path.trim_start_matches('/'))
            }

            fn write_remote(&self, remote_path: &str, bytes: &[u8]) {
                let path = self.remote(remote_path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, bytes).unwrap();
            }

            fn mkdir_remote(&self, remote_path: &str) {
                fs::create_dir_all(self.remote(remote_path)).unwrap();
            }
        }

        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.base);
            }
        }

        struct Collector {
            events: Vec<DownloadProgress>,
        }

        impl Collector {
            fn new() -> Self {
                Collector { events: Vec::new() }
            }

            fn emit(&mut self, progress: DownloadProgress) {
                self.events.push(progress);
            }
        }

        fn run(
            fixture: &Fixture,
            paths: &[String],
            dest: &Path,
            cancel: &AtomicBool,
        ) -> (DownloadOutcome, Vec<DownloadProgress>) {
            let mut collector = Collector::new();
            let outcome = {
                let mut emit = |p: DownloadProgress| collector.emit(p);
                run_download(
                    &fixture.adb,
                    "FAKE:5555",
                    paths,
                    dest,
                    "job-test",
                    cancel,
                    &mut emit,
                )
            };
            (outcome, collector.events)
        }

        fn binary_blob(len: usize) -> Vec<u8> {
            (0..len).map(|i| (i % 256) as u8).collect()
        }

        #[test]
        fn downloads_files_and_nested_folders_byte_for_byte() {
            let fixture = Fixture::new("download");
            let blob = binary_blob(300_000);
            let small = b"hello world\nline two\n".to_vec();
            fixture.write_remote("/sdcard/Download/a file.txt", &small);
            fixture.write_remote("/sdcard/Download/empty.txt", b"");
            fixture.write_remote("/sdcard/Download/Trip/it's a 'photo'.bin", &blob);
            fixture.write_remote("/sdcard/Download/Trip/nested dir/deep.txt", b"deep");
            fixture.mkdir_remote("/sdcard/Download/Trip/empty folder/inner empty");
            fixture.write_remote("/sdcard/Download/.hidden", b"secret");
            fixture.write_remote("/sdcard/Download/other/a file.txt", b"other copy");

            let dest = fixture.base.join("dest");
            let dest_str = dest.to_string_lossy().into_owned();
            let cancel = AtomicBool::new(false);
            let paths = vec![
                "/sdcard/Download/a file.txt".to_string(),
                "/sdcard/Download/Trip".to_string(),
                "/sdcard/Download/empty.txt".to_string(),
                "/sdcard/Download/.hidden".to_string(),
                "/sdcard/Download/other/a file.txt/".to_string(),
            ];
            let (outcome, events) = run(&fixture, &paths, &dest, &cancel);
            assert_eq!(outcome, DownloadOutcome::Completed, "events: {events:#?}");

            // Local files match byte for byte.
            assert_eq!(fs::read(dest.join("a file.txt")).unwrap(), small);
            assert_eq!(fs::read(dest.join("empty.txt")).unwrap(), Vec::<u8>::new());
            assert_eq!(
                fs::read(dest.join("Trip/it's a 'photo'.bin")).unwrap(),
                blob
            );
            assert_eq!(
                fs::read(dest.join("Trip/nested dir/deep.txt")).unwrap(),
                b"deep"
            );
            assert_eq!(fs::read(dest.join(".hidden")).unwrap(), b"secret");
            // Top-level unique naming: the second selected file also named
            // "a file.txt" (from another folder) becomes "a file (1).txt".
            assert_eq!(
                fs::read(dest.join("a file (1).txt")).unwrap(),
                b"other copy"
            );
            // Empty directories are preserved, and no .part files remain.
            assert!(dest.join("Trip/empty folder/inner empty").is_dir());
            assert!(!dest.join("a file.txt.part").exists());
            assert!(!dest.join("Trip/it's a 'photo'.bin.part").exists());

            // Progress events.
            assert_eq!(events.first().unwrap().status, DownloadStatus::Preparing);
            assert_eq!(events.first().unwrap().total_bytes, 0);
            let terminal = events.last().unwrap();
            assert_eq!(terminal.status, DownloadStatus::Completed);
            assert_eq!(terminal.job_id, "job-test");
            assert_eq!(terminal.error, None);
            assert_eq!(terminal.speed_bps, 0.0);
            assert_eq!(terminal.files_total, 6);
            assert_eq!(terminal.files_done, 6);
            let expected_total = small.len() as u64 + blob.len() as u64 + 4 + 6 + 10;
            assert_eq!(terminal.total_bytes, expected_total);
            assert_eq!(terminal.bytes_downloaded, expected_total);
            assert_eq!(terminal.destination, dest_str);
            assert!(terminal.average_speed_bps >= 0.0);
            assert!(terminal.elapsed_ms <= 60_000);
            // Tracking snapshots are consistent.
            let mut last_bytes = 0;
            let mut last_done = 0;
            for event in &events {
                assert!(event.bytes_downloaded <= event.total_bytes);
                assert!(event.bytes_downloaded >= last_bytes);
                assert!(event.files_done >= last_done);
                assert!(event.current_file_bytes <= event.current_file_total || event.current_file_total == 0);
                last_bytes = event.bytes_downloaded;
                last_done = event.files_done;
                if event.status == DownloadStatus::Completed {
                    assert_eq!(event.speed_bps, 0.0);
                }
            }
            // A second job into the same folder must not overwrite anything.
            // Existing local names: a file.txt, a file (1).txt, Trip,
            // empty.txt, .hidden.
            let (outcome2, _events2) = run(&fixture, &paths, &dest, &cancel);
            assert_eq!(outcome2, DownloadOutcome::Completed);
            assert_eq!(fs::read(dest.join("a file (2).txt")).unwrap(), small);
            assert_eq!(fs::read(dest.join("a file (3).txt")).unwrap(), b"other copy");
            assert_eq!(fs::read(dest.join("a file (1).txt")).unwrap(), b"other copy");
            assert_eq!(fs::read(dest.join("Trip (1)/nested dir/deep.txt")).unwrap(), b"deep");
            assert!(dest.join("Trip (1)/empty folder/inner empty").is_dir());
            assert!(dest.join("empty (1).txt").is_file());
            assert_eq!(fs::read(dest.join(".hidden (1)")).unwrap(), b"secret");
            assert_eq!(
                fs::read(dest.join("a file.txt")).unwrap(),
                small,
                "first download stays untouched"
            );
        }

        #[test]
        fn reports_missing_and_unreadable_top_level_targets() {
            let fixture = Fixture::new("errors");
            fixture.write_remote("/sdcard/Download/ok.txt", b"ok");
            let dest = fixture.base.join("dest");
            let cancel = AtomicBool::new(false);

            let (outcome, events) = run(
                &fixture,
                &["/sdcard/Download/missing folder".to_string()],
                &dest,
                &cancel,
            );
            match outcome {
                DownloadOutcome::Error(message) => {
                    assert!(message.contains("missing folder"), "{message}");
                    assert!(message.contains("Cannot download") || message.contains("Cannot read"), "{message}");
                    assert!(
                        message.contains("No such file or directory"),
                        "missing target must surface the tool error: {message}"
                    );
                    assert!(
                        !message.contains("special file"),
                        "missing target must not be reported as a special file: {message}"
                    );
                }
                other => panic!("expected error, got {other:?}"),
            }
            let terminal = events.last().unwrap();
            assert_eq!(terminal.status, DownloadStatus::Error);
            assert_eq!(terminal.speed_bps, 0.0);
            assert!(terminal.error.is_some());
            assert!(!dest.join("missing folder").exists());

            // The device root and empty selections are rejected via progress events.
            let (root_outcome, root_events) = run(&fixture, &["/".to_string()], &dest, &cancel);
            assert!(matches!(root_outcome, DownloadOutcome::Error(_)));
            assert_eq!(root_events.last().unwrap().status, DownloadStatus::Error);

            let (empty_outcome, empty_events) = run(&fixture, &[], &dest, &cancel);
            assert!(matches!(empty_outcome, DownloadOutcome::Error(_)));
            assert_eq!(empty_events.last().unwrap().status, DownloadStatus::Error);

            // Destination that is a regular file.
            let file_dest = fixture.base.join("not a folder");
            fs::write(&file_dest, b"x").unwrap();
            let (dest_outcome, dest_events) = run(
                &fixture,
                &["/sdcard/Download/ok.txt".to_string()],
                &file_dest,
                &cancel,
            );
            assert!(matches!(dest_outcome, DownloadOutcome::Error(_)));
            let terminal = dest_events.last().unwrap();
            assert_eq!(terminal.status, DownloadStatus::Error);
            assert!(terminal.error.as_deref().unwrap_or("").contains("not a folder"));
        }

        #[test]
        fn cancellation_before_start_and_mid_transfer_cleans_up_partial_files() {
            let fixture = Fixture::new("cancel");
            let blob = binary_blob(400_000);
            fixture.write_remote("/sdcard/Download/big.bin", &blob);
            fixture.write_remote("/sdcard/Download/small.txt", b"small");
            let dest = fixture.base.join("dest");

            // Already-cancelled job: only preparing + cancelled are emitted.
            let cancelled = AtomicBool::new(true);
            let (outcome, events) = run(
                &fixture,
                &["/sdcard/Download/big.bin".to_string()],
                &dest,
                &cancelled,
            );
            assert_eq!(outcome, DownloadOutcome::Cancelled);
            assert_eq!(
                events.iter().map(|e| e.status).collect::<Vec<_>>(),
                vec![DownloadStatus::Preparing, DownloadStatus::Cancelled]
            );
            let terminal = events.last().unwrap();
            assert_eq!(terminal.speed_bps, 0.0);
            assert_eq!(terminal.error, None);
            assert_eq!(terminal.bytes_downloaded, 0);

            // Cancel from the progress callback while a large file is streaming.
            // The fake adb streams anything containing "slow" in 64 KiB chunks
            // with a small delay so a throttled progress event is emitted
            // before the transfer completes. A pre-existing `.part` file in
            // the destination must survive the cancelled transfer untouched.
            let slow = binary_blob(400_000);
            fixture.write_remote("/sdcard/Download/slow.bin", &slow);
            fs::create_dir_all(&dest).unwrap();
            fs::write(dest.join("slow.bin.part"), b"pre-existing partial").unwrap();
            let cancel = AtomicBool::new(false);
            let mut events: Vec<DownloadProgress> = Vec::new();
            let mut emit = |progress: DownloadProgress| {
                if progress.status == DownloadStatus::Downloading
                    && progress.current_file_bytes > 0
                {
                    cancel.store(true, Ordering::SeqCst);
                }
                events.push(progress);
            };
            let outcome = run_download(
                &fixture.adb,
                "FAKE:5555",
                &["/sdcard/Download/slow.bin".to_string()],
                &dest,
                "job-cancel",
                &cancel,
                &mut emit,
            );
            assert_eq!(outcome, DownloadOutcome::Cancelled, "events: {events:#?}");
            let terminal = events.last().unwrap();
            assert_eq!(terminal.status, DownloadStatus::Cancelled);
            assert_eq!(terminal.speed_bps, 0.0);
            assert!(terminal.bytes_downloaded > 0);
            assert!(!dest.join("slow.bin").exists(), "final file must not exist");
            assert_eq!(
                fs::read(dest.join("slow.bin.part")).unwrap(),
                b"pre-existing partial",
                "pre-existing .part file must not be touched"
            );
            let leftovers: Vec<String> = fs::read_dir(&dest)
                .unwrap()
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .filter(|name| name.starts_with(".afe-"))
                .collect();
            assert!(leftovers.is_empty(), "temporary files left behind: {leftovers:?}");
            assert!(
                events.iter().any(|e| e.status == DownloadStatus::Downloading
                    && e.current_file.as_deref() == Some("slow.bin")
                    && e.current_file_bytes > 0
                    && e.current_file_bytes < e.current_file_total),
                "expected an in-progress snapshot before cancellation"
            );
        }

        #[test]
        fn zero_file_folder_completes_with_empty_folders_created() {
            let fixture = Fixture::new("emptyfolder");
            fixture.mkdir_remote("/sdcard/Download/Skeleton/a/b");
            let dest = fixture.base.join("dest");
            let cancel = AtomicBool::new(false);
            let (outcome, events) = run(
                &fixture,
                &["/sdcard/Download/Skeleton".to_string()],
                &dest,
                &cancel,
            );
            assert_eq!(outcome, DownloadOutcome::Completed);
            assert!(dest.join("Skeleton/a/b").is_dir());
            let terminal = events.last().unwrap();
            assert_eq!(terminal.status, DownloadStatus::Completed);
            assert_eq!(terminal.total_bytes, 0);
            assert_eq!(terminal.files_total, 0);
            assert_eq!(terminal.files_done, 0);
            assert_eq!(terminal.current_file, None);
        }

        fn temp_files_in(dir: &Path) -> Vec<String> {
            fs::read_dir(dir)
                .unwrap()
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .filter(|name| name.starts_with(".afe-"))
                .collect()
        }

        #[test]
        fn preexisting_part_files_are_untouched_and_sibling_names_stay_distinct() {
            let fixture = Fixture::new("part");
            fixture.write_remote("/sdcard/Download/foo.txt", b"fresh content");
            fixture.write_remote("/sdcard/Download/x", b"plain x");
            fixture.write_remote("/sdcard/Download/x.part", b"sibling part");
            let dest = fixture.base.join("dest");
            fs::create_dir_all(&dest).unwrap();
            fs::write(dest.join("foo.txt.part"), b"precious pre-existing data").unwrap();
            fs::write(dest.join("foo.txt"), b"existing final").unwrap();
            let cancel = AtomicBool::new(false);
            let paths = vec![
                "/sdcard/Download/foo.txt".to_string(),
                "/sdcard/Download/x".to_string(),
                "/sdcard/Download/x.part".to_string(),
            ];
            let (outcome, events) = run(&fixture, &paths, &dest, &cancel);
            assert_eq!(outcome, DownloadOutcome::Completed, "events: {events:#?}");
            // Pre-existing foo.txt.part is never truncated, renamed or removed.
            assert_eq!(
                fs::read(dest.join("foo.txt.part")).unwrap(),
                b"precious pre-existing data"
            );
            // An existing final file is not overwritten; the new download gets
            // the next unique name.
            assert_eq!(fs::read(dest.join("foo.txt")).unwrap(), b"existing final");
            assert_eq!(fs::read(dest.join("foo (1).txt")).unwrap(), b"fresh content");
            // Sibling remotes x and x.part both arrive intact.
            assert_eq!(fs::read(dest.join("x")).unwrap(), b"plain x");
            assert_eq!(fs::read(dest.join("x.part")).unwrap(), b"sibling part");
            assert!(
                temp_files_in(&dest).is_empty(),
                "temporary files left behind: {:?}",
                temp_files_in(&dest)
            );
        }

        #[test]
        fn cat_failures_never_save_error_text_and_clean_temp_files() {
            let fixture = Fixture::new("catfail");
            fixture.write_remote("/sdcard/Download/unreadable.bin", b"secret bytes");
            fixture.write_remote("/sdcard/Download/midfail.bin", b"good bytes");
            let dest = fixture.base.join("dest");
            let cancel = AtomicBool::new(false);
            for (name, expected) in [
                ("unreadable.bin", "Permission denied"),
                ("midfail.bin", "Input/output error"),
            ] {
                let path = format!("/sdcard/Download/{name}");
                let (outcome, events) = run(&fixture, &[path], &dest, &cancel);
                match outcome {
                    DownloadOutcome::Error(message) => {
                        assert!(message.contains(name), "{message}");
                        assert!(message.contains(expected), "{message}");
                        assert!(!message.contains("Device"), "{message}");
                    }
                    other => panic!("expected error, got {other:?}"),
                }
                assert_eq!(events.last().unwrap().status, DownloadStatus::Error);
                assert!(!dest.join(name).exists(), "failed file must not be published");
                assert_eq!(
                    fs::read(dest.join(name)).unwrap_or_default(),
                    Vec::<u8>::new(),
                    "error text must never be saved as content"
                );
                let entries: Vec<String> = fs::read_dir(&dest)
                    .unwrap()
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .collect();
                assert!(entries.is_empty(), "unexpected leftovers: {entries:?}");
            }
        }

        #[test]
        fn concurrent_jobs_to_same_destination_do_not_collide() {
            let fixture = Fixture::new("concurrent");
            let blob = binary_blob(400_000);
            fixture.write_remote("/sdcard/Download/slow.bin", &blob);
            let dest = fixture.base.join("dest");
            fs::create_dir_all(&dest).unwrap();
            let state = DownloadState::default();
            let mut handles = Vec::new();
            for job in ["job-a", "job-b"] {
                let adb = fixture.adb.clone();
                let dest = dest.clone();
                let state = state.clone();
                let paths = vec!["/sdcard/Download/slow.bin".to_string()];
                handles.push(thread::spawn(move || {
                    let cancel = AtomicBool::new(false);
                    let mut events: Vec<DownloadProgress> = Vec::new();
                    let outcome = {
                        let mut emit = |progress: DownloadProgress| events.push(progress);
                        run_download_with_state(
                            &adb,
                            "FAKE:5555",
                            &paths,
                            &dest,
                            job,
                            &cancel,
                            &state,
                            &mut emit,
                        )
                    };
                    (outcome, events)
                }));
            }
            for handle in handles {
                let (outcome, events) = handle.join().expect("worker thread");
                assert_eq!(outcome, DownloadOutcome::Completed, "events: {events:#?}");
            }
            let mut found = 0;
            for candidate in ["slow.bin", "slow (1).bin"] {
                let path = dest.join(candidate);
                if path.exists() {
                    assert_eq!(fs::read(&path).unwrap(), blob, "{candidate} corrupted");
                    found += 1;
                }
            }
            assert_eq!(
                found, 2,
                "expected both concurrent downloads under distinct names: {:?}",
                fs::read_dir(&dest)
                    .unwrap()
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
            );
            assert!(temp_files_in(&dest).is_empty());
            let key_dest = destination_key(&dest);
            assert!(!state.is_reserved(&key_dest.join("slow.bin")));
            assert!(!state.is_reserved(&key_dest.join("slow (1).bin")));
        }
    }
}
