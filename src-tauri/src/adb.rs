//! Thin, defensive wrapper around the `adb` executable.
//!
//! * Locates `adb` via `ADB_BIN` or `PATH`.
//! * Always prefixes device commands with `-s <serial>`.
//! * Runs non-streaming commands with a timeout and an optional cancel flag,
//!   killing the child process when either fires.
//! * Drains stdout and stderr on separate threads so large outputs never
//!   deadlock on a full pipe.

use std::ffi::OsString;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct Adb {
    bin: PathBuf,
}

#[derive(Debug)]
pub struct RunOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    /// Exit code of adb, or `None` when killed / terminated by a signal.
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
}

/// Result of a bounded streaming read over `adb shell cat`.
#[derive(Debug)]
pub struct BoundedRead {
    pub data: Vec<u8>,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    /// True when the remote stream exceeded the caller's byte limit; the
    /// child was killed at that point.
    pub exceeded_limit: bool,
}

impl BoundedRead {
    pub fn success(&self) -> bool {
        self.exit_code == Some(0) && !self.timed_out && !self.exceeded_limit
    }
}

impl RunOutput {
    pub fn success(&self) -> bool {
        self.exit_code == Some(0) && !self.timed_out && !self.cancelled
    }

    pub fn stdout_text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

impl Adb {
    /// Resolve the adb executable: `ADB_BIN` env var first, then `PATH`.
    pub fn locate() -> Result<Adb, String> {
        if let Some(raw) = std::env::var_os("ADB_BIN") {
            let text = raw.to_string_lossy();
            if !text.trim().is_empty() {
                return Ok(Adb { bin: PathBuf::from(raw) });
            }
        }
        if let Some(found) = find_on_path("adb") {
            return Ok(Adb { bin: found });
        }
        Err("ADB was not found. Install Android platform-tools and make sure `adb` is on your PATH, or set the ADB_BIN environment variable to the adb executable.".to_string())
    }

    /// Build an `Adb` for an explicit executable path (used by tests).
    #[cfg(test)]
    pub fn from_path(path: impl Into<PathBuf>) -> Adb {
        Adb { bin: path.into() }
    }

    /// `adb devices -l`
    pub fn devices(&self, timeout: Duration) -> Result<RunOutput, String> {
        let args = vec![OsString::from("devices"), OsString::from("-l")];
        self.run_args(&args, timeout, None)
    }

    /// Run one remote shell script on `serial` (single argument -> remote shell).
    pub fn shell(
        &self,
        serial: &str,
        script: &str,
        timeout: Duration,
        cancel: Option<&AtomicBool>,
    ) -> Result<RunOutput, String> {
        let args = vec![
            OsString::from("-s"),
            OsString::from(serial),
            OsString::from("shell"),
            OsString::from(script),
        ];
        self.run_args(&args, timeout, cancel)
    }

    /// Run one remote command and stream its binary-safe stdout.
    ///
    /// `adb shell` (unlike `adb exec-out` on current adb releases) propagates
    /// the remote exit status and keeps stderr separate from stdout, while
    /// still being byte-exact for binary output when no TTY is allocated. The
    /// command is passed as a single argument so the device shell parses it.
    ///
    /// The caller owns the child, reads stdout in chunks, checks the exit
    /// status/stderr and kills the process on cancellation.
    pub fn cat_child(&self, serial: &str, quoted_remote_path: &str) -> Result<Child, String> {
        let mut command = Command::new(&self.bin);
        command
            .arg("-s")
            .arg(serial)
            .arg("shell")
            .arg(format!("cat -- {quoted_remote_path}"));
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command.spawn().map_err(|e| spawn_error(&self.bin, e))
    }

    /// Run `cat -- <quoted remote>` over `adb shell`, streaming stdout with a
    /// hard byte limit and a deadline. The child is killed as soon as either
    /// limit is exceeded or the deadline passes, so special files such as
    /// `/dev/zero` can never grow the buffer without bound.
    pub fn read_remote_bounded(
        &self,
        serial: &str,
        quoted_remote_path: &str,
        limit: u64,
        timeout: Duration,
    ) -> Result<BoundedRead, String> {
        let mut child = self.cat_child(serial, quoted_remote_path)?;
        let Some(mut stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Could not read the remote file from the device.".to_string());
        };
        let stderr_handle = child.stderr.take().map(read_all_in_thread);

        let (chunk_tx, chunk_rx) = std::sync::mpsc::sync_channel::<std::io::Result<Vec<u8>>>(8);
        let reader_handle = thread::spawn(move || {
            let mut buffer = vec![0u8; 32 * 1024];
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

        let start = Instant::now();
        let mut data: Vec<u8> = Vec::new();
        let mut exceeded_limit = false;
        let mut timed_out = false;
        let mut read_error: Option<std::io::Error> = None;
        let mut stream_ended = false;

        loop {
            if start.elapsed() >= timeout {
                timed_out = true;
                break;
            }
            let remaining = timeout.saturating_sub(start.elapsed());
            let wait = remaining.min(Duration::from_millis(50));
            match chunk_rx.recv_timeout(wait) {
                Ok(Ok(chunk)) => {
                    if (data.len() as u64).saturating_add(chunk.len() as u64) > limit {
                        exceeded_limit = true;
                        break;
                    }
                    data.extend_from_slice(&chunk);
                }
                Ok(Err(error)) => {
                    read_error = Some(error);
                    break;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    stream_ended = true;
                    break;
                }
            }
        }

        let mut exit_code: Option<i32> = None;
        if stream_ended && !exceeded_limit && !timed_out && read_error.is_none() {
            let deadline = start + timeout;
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        exit_code = status.code();
                        break;
                    }
                    Ok(None) => {
                        if Instant::now() >= deadline {
                            timed_out = true;
                            let _ = child.kill();
                            let _ = child.wait();
                            break;
                        }
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        } else {
            let _ = child.kill();
            let _ = child.wait();
        }

        drop(chunk_rx);
        let _ = reader_handle.join();
        let stderr_raw = stderr_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let stderr = String::from_utf8_lossy(&stderr_raw).into_owned();

        if let Some(error) = read_error {
            return Err(format!("Could not read the remote file from the device: {error}"));
        }

        Ok(BoundedRead {
            data,
            stderr,
            exit_code,
            timed_out,
            exceeded_limit,
        })
    }

    /// `adb -s serial push <local> <remote>` (arguments are not shell-parsed).
    pub fn push(
        &self,
        serial: &str,
        local: &Path,
        remote: &str,
        timeout: Duration,
    ) -> Result<RunOutput, String> {
        let args = vec![
            OsString::from("-s"),
            OsString::from(serial),
            OsString::from("push"),
            local.as_os_str().to_os_string(),
            OsString::from(remote),
        ];
        self.run_args(&args, timeout, None)
    }

    /// Run adb with explicit arguments, enforcing a timeout and optional cancel flag.
    pub fn run_args(
        &self,
        args: &[OsString],
        timeout: Duration,
        cancel: Option<&AtomicBool>,
    ) -> Result<RunOutput, String> {
        let mut command = Command::new(&self.bin);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|e| spawn_error(&self.bin, e))?;

        let stdout_handle = child.stdout.take().map(read_all_in_thread);
        let stderr_handle = child.stderr.take().map(read_all_in_thread);

        let mut timed_out = false;
        let mut cancelled = false;
        let mut exit_code: Option<i32> = None;
        let start = Instant::now();

        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    exit_code = status.code();
                    break;
                }
                Ok(None) => {}
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
            if let Some(flag) = cancel {
                if flag.load(Ordering::Relaxed) {
                    cancelled = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
            if start.elapsed() >= timeout {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }

        let stdout = stdout_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        let stderr_raw = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        let stderr = String::from_utf8_lossy(&stderr_raw).into_owned();

        Ok(RunOutput {
            stdout,
            stderr,
            exit_code,
            timed_out,
            cancelled,
        })
    }
}

/// Read a pipe to EOF on a background thread.
pub fn read_all_in_thread<R: Read + Send + 'static>(mut reader: R) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut data = Vec::new();
        let mut buf = [0u8; 32 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => data.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        data
    })
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    let extensions: &[&str] = if cfg!(windows) {
        &["", ".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    for dir in std::env::split_paths(&paths) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in extensions {
            let candidate = dir.join(format!("{name}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn spawn_error(bin: &Path, err: std::io::Error) -> String {
    match err.kind() {
        ErrorKind::NotFound => format!(
            "ADB was not found at \"{}\". Install Android platform-tools and make sure `adb` is on your PATH, or set the ADB_BIN environment variable.",
            bin.display()
        ),
        ErrorKind::PermissionDenied => format!(
            "ADB could not be run (permission denied): \"{}\".",
            bin.display()
        ),
        _ => format!("Could not start ADB (\"{}\"): {err}", bin.display()),
    }
}

/// Validate a device serial for device-scoped commands.
pub fn ensure_serial(serial: &str) -> Result<&str, String> {
    let trimmed = serial.trim();
    if trimmed.is_empty() {
        Err("No device is selected. Connect an Android device and try again.".to_string())
    } else {
        Ok(trimmed)
    }
}

/// Trim and drop adb daemon startup noise from captured stderr, keeping lines.
pub fn clean_adb_stderr_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("* daemon") || trimmed.starts_with("* server") {
            continue;
        }
        if trimmed.starts_with("adb server version") || trimmed.starts_with("adb server killed") {
            continue;
        }
        lines.push(trimmed.to_string());
    }
    lines
}

/// Trim and drop adb daemon startup noise from captured stderr.
pub fn clean_adb_stderr(raw: &str) -> String {
    clean_adb_stderr_lines(raw).join(" ")
}

/// True when a stderr line looks like output from a remote command/tool rather
/// than an adb-level error. Such lines must never be classified as device
/// connection failures (e.g. a path containing "offline").
fn is_remote_tool_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    for prefix in [
        "cp:", "mv:", "rm:", "stat:", "find:", "cat:", "mkdir:", "ls:", "du:", "ln:", "touch:",
        "chmod:", "wc:", "sh:",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    [
        "read-only file system",
        "permission denied",
        "no space left",
        "no such file or directory",
        "file exists",
        "not a directory",
        "is a directory",
        "argument list too long",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// True when a stderr line is emitted by adb itself (connection/daemon level).
fn is_adb_level_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    trimmed.starts_with("adb:")
        || trimmed.starts_with("error:")
        || lower == "device offline"
        || lower == "device unauthorized"
        || lower.starts_with("unauthorized")
        || lower.starts_with("no permissions")
        || (lower.starts_with("device ") && lower.ends_with(" not found"))
}

/// Recognise common adb failure messages and turn them into friendly text.
/// Returns `None` when the stderr text does not look like an adb-level failure.
///
/// Remote tool failures (`cp:`, `mv:`, `rm:`, `stat:`, `find:`, read-only fs,
/// permission denied, ...) are explicitly excluded so keywords in file names
/// (for example `/system/offline.txt`) are never misread as adb errors.
pub fn describe_adb_failure(raw_stderr: &str, serial: &str) -> Option<String> {
    let lines = clean_adb_stderr_lines(raw_stderr);
    if lines.is_empty() {
        return None;
    }
    // Any remote-tool line means the stderr is a command failure, not an adb
    // connection error.
    if lines.iter().any(|line| is_remote_tool_line(line)) {
        return None;
    }
    let adb_lines: Vec<&str> = lines
        .iter()
        .map(|line| line.as_str())
        .filter(|line| is_adb_level_line(line))
        .collect();
    if adb_lines.is_empty() {
        return None;
    }
    let lower = adb_lines.join(" ").to_ascii_lowercase();
    if lower.contains("unauthorized") {
        return Some(format!(
            "Device {serial} is unauthorized. Unlock the device, accept the USB debugging prompt and try again."
        ));
    }
    if lower.contains("no permissions") {
        return Some(format!(
            "The computer does not have permission to access device {serial}. Check the USB connection and udev rules, then try again."
        ));
    }
    if lower.contains("device offline") || lower.contains("device is offline") {
        return Some(format!(
            "Device {serial} is offline. Reconnect it or restart wireless debugging and try again."
        ));
    }
    if lower.contains("no devices/emulators found") || lower.contains("no devices found") {
        return Some(
            "No Android device is connected. Connect a device with USB debugging enabled and try again."
                .to_string(),
        );
    }
    if lower.contains("not found") && lower.contains("device") {
        return Some(format!(
            "Device {serial} is not connected. Check the cable or wireless debugging connection and try again."
        ));
    }
    if lower.contains("cannot connect to daemon")
        || lower.contains("failed to start daemon")
        || lower.contains("cannot start server")
    {
        return Some(
            "Could not connect to the ADB server. Make sure Android platform-tools are installed correctly and try again."
                .to_string(),
        );
    }
    if lower.contains("more than one device") || lower.contains("more than one emulator") {
        return Some(
            "More than one device is connected and the target device could not be identified."
                .to_string(),
        );
    }
    None
}

/// Build an error message for a failed command: timeout -> adb-level -> stderr -> fallback.
pub fn failure_message(output: &RunOutput, serial: &str, fallback: &str) -> String {
    if output.timed_out {
        return format!("{fallback} (the device did not respond in time).");
    }
    if let Some(description) = describe_adb_failure(&output.stderr, serial) {
        return description;
    }
    let cleaned = clean_adb_stderr(&output.stderr);
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        format!("{fallback}: {cleaned}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_cleaning_drops_daemon_noise() {
        let raw = "* daemon not running; starting now at tcp:5037\n* daemon started successfully\nadb: device '10.0.0.5:5555' not found\n";
        assert_eq!(clean_adb_stderr(raw), "adb: device '10.0.0.5:5555' not found");
        assert_eq!(clean_adb_stderr("  \n\n"), "");
    }

    #[test]
    fn adb_failure_descriptions_are_human_readable() {
        let serial = "10.251.186.81:5555";
        let not_found = describe_adb_failure("adb: device '10.251.186.81:5555' not found", serial)
            .expect("should describe");
        assert!(not_found.contains("not connected"), "{not_found}");

        let unauthorized = describe_adb_failure(
            "error: device unauthorized.\nThis adb server's $ADB_VENDOR_KEYS is not set",
            serial,
        )
        .expect("should describe");
        assert!(unauthorized.to_lowercase().contains("unauthorized"));

        let offline = describe_adb_failure("adb: device offline", serial).expect("should describe");
        assert!(offline.to_lowercase().contains("offline"));

        let daemon = describe_adb_failure(
            "adb: failed to check server version: cannot connect to daemon",
            serial,
        )
        .expect("should describe");
        assert!(daemon.contains("ADB server"));

        // Ordinary command errors are not misclassified as adb failures.
        assert!(describe_adb_failure("rm: /x: Permission denied", serial).is_none());
        assert!(describe_adb_failure("", serial).is_none());
    }

    #[test]
    fn remote_tool_errors_with_keywords_are_not_adb_failures() {
        let serial = "10.251.186.81:5555";
        for remote in [
            "cp: cannot create '/system/offline.txt': Read-only file system",
            "cp: cannot create '/sdcard/offline/not found device': Permission denied",
            "mv: bad '/sdcard/offline-not-found-device': No such file or directory",
            "rm: /sdcard/offline: Read-only file system",
            "stat: '/sdcard/device offline': No such file or directory",
            "find: '/sdcard/unauthorized': Permission denied",
            "adb: error: failed to copy '/tmp/x' to '/system/offline.txt': remote Read-only file system",
            "adb: error: failed to copy '/tmp/x' to '/sdcard/device': remote Permission denied",
            "Permission denied",
        ] {
            assert!(
                describe_adb_failure(remote, serial).is_none(),
                "misclassified remote error: {remote}"
            );
        }

        // Genuine adb-level errors keep working.
        assert!(describe_adb_failure("adb: device offline", serial)
            .unwrap()
            .contains("offline"));
        assert!(
            describe_adb_failure("error: device unauthorized.", serial)
                .unwrap()
                .contains("unauthorized")
        );
        assert!(
            describe_adb_failure("adb: device '10.0.0.5:5555' not found", serial)
                .unwrap()
                .contains("not connected")
        );
        assert!(
            describe_adb_failure("device offline", serial)
                .unwrap()
                .contains("offline")
        );
        assert!(describe_adb_failure("random tool chatter", serial).is_none());
    }

    #[test]
    fn stderr_lines_keep_markers_and_drop_daemon_noise() {
        let raw = "* daemon started successfully\nAFE_RC_FILES|0\nadb: device offline\n";
        assert_eq!(
            clean_adb_stderr_lines(raw),
            vec!["AFE_RC_FILES|0".to_string(), "adb: device offline".to_string()]
        );
    }

    #[test]
    fn ensure_serial_rejects_blank_values() {
        assert_eq!(ensure_serial(" 10.0.0.1:5555 ").unwrap(), "10.0.0.1:5555");
        assert!(ensure_serial("").is_err());
        assert!(ensure_serial("   ").is_err());
    }
}
