//! Implementations of the file-management backend commands.
//!
//! Everything here is blocking; the Tauri command wrappers in `lib.rs` move
//! the calls onto a blocking thread pool so the UI never stalls.

use crate::adb::{
    clean_adb_stderr, describe_adb_failure, ensure_serial, failure_message, Adb,
};
use crate::models::{
    DeviceInfo, DirectoryListing, FileEntry, FileKind, ItemDetails, PasteResult, StorageInfo,
    TextFile,
};
use crate::parse::{
    parse_details_stat, parse_df, parse_du_line, parse_listing_line, parse_permissions,
    parse_type_size_time, parse_devices,
};
use crate::pathutil::{
    ensure_not_protected, format_bytes_human, is_protected_path, is_same_or_descendant,
    is_shared_storage_root, join_remote_path, normalize_remote_path, parent_remote_path,
    remote_base_name, sh_quote, split_extension, validate_name,
};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Maximum size of a file that may be opened in the built-in text editor (2 MiB).
pub const MAX_EDITABLE_BYTES: u64 = 2 * 1024 * 1024;

const T_DEVICES: Duration = Duration::from_secs(15);
const T_LIST: Duration = Duration::from_secs(30);
const T_SIZES: Duration = Duration::from_secs(60);
const T_STAT: Duration = Duration::from_secs(30);
const T_DETAILS: Duration = Duration::from_secs(60);
const T_MUTATE: Duration = Duration::from_secs(30);
const T_BULK: Duration = Duration::from_secs(120);
const T_PUSH: Duration = Duration::from_secs(60);
const T_TEXT: Duration = Duration::from_secs(30);

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

pub fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    let adb = Adb::locate()?;
    let output = adb.devices(T_DEVICES)?;
    if output.timed_out {
        return Err("ADB did not respond while loading the device list.".to_string());
    }
    if !output.success() {
        if let Some(description) = describe_adb_failure(&output.stderr, "") {
            return Err(description);
        }
        let cleaned = clean_adb_stderr(&output.stderr);
        if cleaned.is_empty() {
            return Err(
                "Could not list Android devices. Make sure the ADB server is running and try again."
                    .to_string(),
            );
        }
        return Err(format!("Could not list Android devices: {cleaned}"));
    }
    Ok(parse_devices(&output.stdout_text()))
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

pub fn list_directory(device: &str, path: &str) -> Result<DirectoryListing, String> {
    let serial = ensure_serial(device)?;
    let dir = normalize_remote_path(path)?;
    let adb = Adb::locate()?;
    let q = sh_quote(&dir);

    // One remote invocation: cd into the folder, collect every entry (including
    // hidden files and symlinks) with globs that never leave literal unmatched
    // patterns behind, then stat them all with a single toybox call. `stat -L`
    // resolves symlinks so `/sdcard` behaves like a real folder. Entries are
    // newline-delimited (known limitation: names containing newlines on
    // non-FUSE mounts cannot be represented in this listing).
    let script = format!(
        "cd -- {q} || exit 44\n\
set --\n\
for f in * .[!.]* ..?*; do\n\
  if [ -e \"$f\" ] || [ -L \"$f\" ]; then set -- \"$@\" \"$f\"; fi\n\
done\n\
if [ \"$#\" -eq 0 ]; then\n\
  if [ -r . ]; then exit 0; else exit 45; fi\n\
fi\n\
stat -Lc '%F|%s|%Y|%n' -- \"$@\" || :\n"
    );

    let output = adb.shell(serial, &script, T_LIST, None)?;
    if output.timed_out {
        return Err(format!(
            "Listing {dir} timed out. The device may be busy or disconnected."
        ));
    }
    match output.exit_code {
        Some(0) => {}
        Some(44) => {
            let cleaned = clean_adb_stderr(&output.stderr);
            let lower = cleaned.to_ascii_lowercase();
            let detail = if lower.contains("no such file") {
                "The folder does not exist.".to_string()
            } else if lower.contains("not a directory") {
                "This is not a folder.".to_string()
            } else if lower.contains("permission denied") {
                "Permission denied.".to_string()
            } else if cleaned.is_empty() {
                "It could not be opened.".to_string()
            } else {
                cleaned
            };
            return Err(format!("Cannot open {dir}: {detail}"));
        }
        Some(45) => {
            return Err(format!("Permission denied: cannot read {dir}."));
        }
        Some(_) if output.stdout.is_empty() => {
            return Err(failure_message(
                &output,
                serial,
                &format!("Cannot open {dir}"),
            ));
        }
        _ => {}
    }

    let text = output.stdout_text();
    let mut entries = Vec::new();
    for line in text.lines() {
        if let Some(record) = parse_listing_line(line) {
            let entry_path = join_remote_path(&dir, &record.name);
            entries.push(FileEntry {
                name: record.name,
                path: entry_path,
                kind: record.kind,
                size: record.size,
                modified: record.modified,
            });
        }
    }

    Ok(DirectoryListing {
        device: serial.to_string(),
        path: dir.clone(),
        parent: parent_remote_path(&dir),
        entries,
    })
}

// ---------------------------------------------------------------------------
// Folder sizes
// ---------------------------------------------------------------------------

/// Compute recursive apparent sizes for the given folders. Never fails the UI:
/// unknown / inaccessible folders are simply absent from the returned map.
/// Keys are the original input strings; paths are normalised and deduplicated
/// internally so equivalent spellings share one device query.
pub fn get_folder_sizes(device: &str, paths: &[String]) -> Result<HashMap<String, u64>, String> {
    let mut result: HashMap<String, u64> = HashMap::new();
    let Ok(serial) = ensure_serial(device) else {
        return Ok(result);
    };
    let Ok(adb) = Adb::locate() else {
        return Ok(result);
    };

    let mut originals_by_normalized: HashMap<String, Vec<String>> = HashMap::new();
    for raw in paths {
        if let Ok(normalized) = normalize_remote_path(raw) {
            if normalized == "/" {
                continue;
            }
            let entry = originals_by_normalized
                .entry(normalized)
                .or_default();
            if !entry.iter().any(|existing| existing == raw) {
                entry.push(raw.clone());
            }
        }
    }
    if originals_by_normalized.is_empty() {
        return Ok(result);
    }
    let mut targets: Vec<String> = originals_by_normalized.keys().cloned().collect();
    targets.sort();
    let target_set: HashSet<&str> = targets.iter().map(String::as_str).collect();

    let mut sizes: HashMap<String, u64> = HashMap::new();

    // Fast path: one `du -sbH` for all folders. `-H` follows symlinks named on
    // the command line (so `/sdcard` reports the real size of its target rather
    // than the 21-byte symlink) but never follows symlinks found inside folders.
    let quoted_list = targets
        .iter()
        .map(|p| sh_quote(p))
        .collect::<Vec<_>>()
        .join(" ");
    let script = format!("du -sbH -- {quoted_list}");
    if let Ok(output) = adb.shell(serial, &script, T_SIZES, None) {
        // Even when the batch timed out, whatever du already printed is valid.
        for line in output.stdout_text().lines() {
            if let Some((size, found_path)) = parse_du_line(line) {
                if target_set.contains(found_path.as_str()) {
                    sizes.entry(found_path).or_insert(size);
                }
            }
        }
    }

    // Fallback: ask for the missing paths individually (bounded total time).
    let missing: Vec<String> = targets
        .iter()
        .filter(|p| !sizes.contains_key(*p))
        .cloned()
        .collect();
    if !missing.is_empty() {
        let deadline = Instant::now() + Duration::from_secs(20);
        for target in missing {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let per_path_timeout = remaining.min(Duration::from_secs(12));
            let script = format!("du -sbH -- {}", sh_quote(&target));
            if let Ok(output) = adb.shell(serial, &script, per_path_timeout, None) {
                if output.cancelled {
                    continue;
                }
                for line in output.stdout_text().lines() {
                    if let Some((size, found_path)) = parse_du_line(line) {
                        if found_path == target {
                            sizes.entry(target.clone()).or_insert(size);
                        }
                    }
                }
            }
        }
    }

    // Return every original input string that maps to a successfully sized
    // normalised path.
    for (normalized, originals) in &originals_by_normalized {
        if let Some(size) = sizes.get(normalized) {
            for original in originals {
                result.insert(original.clone(), *size);
            }
        }
    }

    Ok(result)
}

// ---------------------------------------------------------------------------
// Storage info
// ---------------------------------------------------------------------------

pub fn get_storage_info(device: &str) -> Result<StorageInfo, String> {
    let serial = ensure_serial(device)?;
    let adb = Adb::locate()?;

    let mut last_output = None;
    for probe in ["/sdcard", "/data"] {
        let output = adb.shell(serial, &format!("df -k {probe}"), Duration::from_secs(20), None)?;
        if output.timed_out {
            return Err(
                "Reading storage information timed out. The device may be busy or disconnected."
                    .to_string(),
            );
        }
        if let Some(info) = parse_df(&output.stdout_text()) {
            return Ok(info);
        }
        if let Some(description) = describe_adb_failure(&output.stderr, serial) {
            return Err(description);
        }
        last_output = Some(output);
    }

    if let Some(output) = last_output {
        let cleaned = clean_adb_stderr(&output.stderr);
        if !cleaned.is_empty() && output.exit_code != Some(0) {
            return Err(format!(
                "Could not read storage information from this device: {cleaned}"
            ));
        }
    }
    Err("Could not read storage information from this device.".to_string())
}

// ---------------------------------------------------------------------------
// Item details
// ---------------------------------------------------------------------------

pub fn get_item_details(device: &str, path: &str) -> Result<ItemDetails, String> {
    let serial = ensure_serial(device)?;
    let normalized = normalize_remote_path(path)?;
    let adb = Adb::locate()?;
    let q = sh_quote(&normalized);

    let output = adb.shell(
        serial,
        &format!("stat -Lc '%F|%s|%Y|%a|%U|%G' -- {q}"),
        T_STAT,
        None,
    )?;
    if output.timed_out {
        return Err(format!(
            "Reading details for {normalized} timed out. The device may be busy or disconnected."
        ));
    }
    if !output.success() {
        let cleaned = clean_adb_stderr(&output.stderr);
        let lower = cleaned.to_ascii_lowercase();
        if lower.contains("no such file") {
            return Err(format!("Item not found: {normalized}"));
        }
        if lower.contains("permission denied") {
            return Err(format!(
                "Permission denied while reading details for {normalized}."
            ));
        }
        return Err(failure_message(
            &output,
            serial,
            &format!("Could not read details for {normalized}"),
        ));
    }

    let text = output.stdout_text();
    let line = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    let Some(stat) = parse_details_stat(line) else {
        return Err(format!(
            "Could not understand the device's response while reading details for {normalized}."
        ));
    };

    let name = remote_base_name(&normalized).to_string();
    let mut size = stat.size;
    let mut file_count = None;
    let mut folder_count = None;

    if stat.kind == FileKind::Folder {
        let summary = folder_summary(&adb, serial, &normalized)?;
        match summary.size {
            Some(folder_size) => size = folder_size,
            None => {
                return Err(if summary.timed_out {
                    format!(
                        "Reading details for {normalized} timed out while measuring the folder size. The device may be busy or the folder may be too large."
                    )
                } else {
                    format!(
                        "Could not determine the size of {normalized}. The device may be busy or the folder may be unreadable."
                    )
                });
            }
        }
        file_count = summary.file_count;
        folder_count = summary.folder_count;
    }

    Ok(ItemDetails {
        path: normalized,
        name,
        kind: stat.kind,
        size,
        modified: stat.modified,
        permissions: parse_permissions(&stat.mode),
        owner: stat.owner,
        group: stat.group,
        file_count,
        folder_count,
    })
}

#[derive(Debug, Default, PartialEq, Eq)]
struct FolderSummary {
    size: Option<u64>,
    file_count: Option<u64>,
    folder_count: Option<u64>,
    timed_out: bool,
}

fn split_nul_bytes(data: &[u8]) -> Vec<String> {
    let mut records = Vec::new();
    let mut start = 0usize;
    for (index, byte) in data.iter().enumerate() {
        if *byte == 0 {
            if index > start {
                records.push(String::from_utf8_lossy(&data[start..index]).into_owned());
            }
            start = index + 1;
        }
    }
    if start < data.len() {
        records.push(String::from_utf8_lossy(&data[start..]).into_owned());
    }
    records
}

/// Parse the NUL-recorded output of the folder summary script.
///
/// Each section is introduced by its own NUL-terminated marker record, so
/// folder names containing marker-like text or newlines cannot shift fields.
/// Counts are only reported when their `find` invocation exited successfully;
/// otherwise they stay `None` rather than being fabricated as zero.
fn parse_folder_summary(stdout: &[u8], stderr: &str, timed_out: bool) -> FolderSummary {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Section {
        None,
        Du,
        Files,
        Dirs,
    }

    let mut section = Section::None;
    let mut du_rc: Option<i32> = None;
    let mut du_out: Option<String> = None;
    let mut files_raw: Option<u64> = None;
    let mut dirs_raw: Option<u64> = None;

    for record in split_nul_bytes(stdout) {
        let text = record.trim_end_matches(['\r', '\n']);
        match text {
            "AFE_SEC_DU" => {
                section = Section::Du;
                continue;
            }
            "AFE_SEC_FILES" => {
                section = Section::Files;
                continue;
            }
            "AFE_SEC_DIRS" => {
                section = Section::Dirs;
                continue;
            }
            "AFE_SEC_END" => {
                section = Section::None;
                continue;
            }
            _ => {}
        }
        if let Some(rest) = text.strip_prefix("AFE_RC_DU|") {
            du_rc = rest.trim().parse::<i32>().ok();
            section = Section::None;
            continue;
        }
        match section {
            Section::Du => {
                if du_out.is_none() && !text.trim().is_empty() {
                    du_out = Some(text.to_string());
                }
            }
            Section::Files => {
                if files_raw.is_none() {
                    files_raw = text.trim().parse::<u64>().ok();
                }
            }
            Section::Dirs => {
                if dirs_raw.is_none() {
                    dirs_raw = text.trim().parse::<u64>().ok();
                }
            }
            Section::None => {}
        }
    }

    let mut find_files_rc: Option<i32> = None;
    let mut find_dirs_rc: Option<i32> = None;
    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("AFE_RC_FILES|") {
            find_files_rc = rest.trim().parse::<i32>().ok();
        } else if let Some(rest) = trimmed.strip_prefix("AFE_RC_DIRS|") {
            find_dirs_rc = rest.trim().parse::<i32>().ok();
        }
    }

    // A size is only reported when du produced a parsable line and did not get
    // cut off by a timeout before finishing its section.
    let size = if du_rc.is_some() || !timed_out {
        du_out.as_deref().and_then(|out| {
            out.lines().find_map(|line| {
                parse_du_line(line.trim_end_matches(['\r', '\n'])).map(|(bytes, _)| bytes)
            })
        })
    } else {
        None
    };

    let file_count = match (files_raw, find_files_rc) {
        (Some(count), Some(0)) => Some(count),
        _ => None,
    };
    let folder_count = match (dirs_raw, find_dirs_rc) {
        (Some(count), Some(0)) => Some(count.saturating_sub(1)),
        _ => None,
    };

    FolderSummary {
        size,
        file_count,
        folder_count,
        timed_out,
    }
}

/// Best-effort recursive size and file/folder counts for a folder.
///
/// Sections are NUL-recorded so names containing markers/newlines are safe.
/// A failed or timed-out section is reported as unknown (`None`) rather than a
/// fabricated zero; `get_item_details` turns an unknown size into an error.
fn folder_summary(adb: &Adb, serial: &str, path: &str) -> Result<FolderSummary, String> {
    let q = sh_quote(path);
    let script = format!(
        "printf 'AFE_SEC_DU\\0'\n\
du -sbH -- {q} 2>/dev/null\n\
printf '\\0AFE_RC_DU|%s\\0' \"$?\"\n\
printf 'AFE_SEC_FILES\\0'\n\
{{ find -H {q} -type f -printf 'x' 2>/dev/null; printf '\\nAFE_RC_FILES|%s\\n' \"$?\" >&2; }} | wc -c\n\
printf '\\0AFE_SEC_DIRS\\0'\n\
{{ find -H {q} -type d -printf 'x' 2>/dev/null; printf '\\nAFE_RC_DIRS|%s\\n' \"$?\" >&2; }} | wc -c\n\
printf '\\0AFE_SEC_END\\0'\n"
    );
    let output = adb.shell(serial, &script, T_DETAILS, None)?;
    Ok(parse_folder_summary(
        &output.stdout,
        &output.stderr,
        output.timed_out,
    ))
}

// ---------------------------------------------------------------------------
// Create folder / rename
// ---------------------------------------------------------------------------

pub fn create_folder(device: &str, parent: &str, name: &str) -> Result<FileEntry, String> {
    let serial = ensure_serial(device)?;
    let parent_norm = normalize_remote_path(parent)?;
    validate_name(name)?;
    let dest = join_remote_path(&parent_norm, name);
    // Match the protection rules used by delete / rename / paste: never create
    // an entry at a protected root, and refuse protected system parents while
    // still allowing new folders directly inside shared storage roots.
    if is_protected_path(&parent_norm) && !is_shared_storage_root(&parent_norm) {
        return Err(format!(
            "\"{parent_norm}\" is a protected system location and cannot be changed."
        ));
    }
    ensure_not_protected(&dest)?;
    let adb = Adb::locate()?;
    let q = sh_quote(&dest);

    // toybox `mkdir` silently succeeds when the directory already exists, so
    // the existence check has to happen explicitly before calling it.
    let script = format!(
        "if [ -e {q} ] || [ -L {q} ]; then exit 17; fi\n\
mkdir -- {q} || exit $?\n\
stat -Lc '%Y' -- {q}\n"
    );
    let output = adb.shell(serial, &script, T_MUTATE, None)?;
    if output.timed_out {
        return Err(format!(
            "Creating the folder \"{name}\" timed out. The device may be busy or disconnected."
        ));
    }
    match output.exit_code {
        Some(0) => {}
        Some(17) => {
            return Err(format!(
                "A file or folder named \"{name}\" already exists in {parent_norm}."
            ));
        }
        _ => {
            let cleaned = clean_adb_stderr(&output.stderr);
            let lower = cleaned.to_ascii_lowercase();
            if lower.contains("file exists") {
                return Err(format!(
                    "A file or folder named \"{name}\" already exists in {parent_norm}."
                ));
            }
            if lower.contains("no such file") {
                return Err(format!("The folder {parent_norm} does not exist."));
            }
            if lower.contains("not a directory") {
                return Err(format!("{parent_norm} is not a folder."));
            }
            if lower.contains("permission denied") || lower.contains("read-only") {
                return Err(format!(
                    "Permission denied: cannot create \"{name}\" in {parent_norm}."
                ));
            }
            return Err(failure_message(
                &output,
                serial,
                &format!("Could not create the folder \"{name}\" in {parent_norm}"),
            ));
        }
    }

    let modified = output
        .stdout_text()
        .lines()
        .find_map(|line| line.trim().parse::<i64>().ok());
    Ok(FileEntry {
        name: name.to_string(),
        path: dest,
        kind: FileKind::Folder,
        size: 0,
        modified,
    })
}

pub fn rename_item(device: &str, path: &str, new_name: &str) -> Result<FileEntry, String> {
    let serial = ensure_serial(device)?;
    let source = normalize_remote_path(path)?;
    ensure_not_protected(&source)?;
    validate_name(new_name)?;
    let parent = parent_remote_path(&source).unwrap_or_else(|| "/".to_string());
    let target = join_remote_path(&parent, new_name);
    let adb = Adb::locate()?;

    if target == source {
        return stat_file_entry(&adb, serial, &source, new_name);
    }

    let qs = sh_quote(&source);
    let qt = sh_quote(&target);
    // Existence check allows a case-only rename on case-insensitive storage by
    // comparing inode numbers when the target name already resolves.
    let script = format!(
        "if [ -e {qs} ] || [ -L {qs} ]; then :; else exit 18; fi\n\
if [ -e {qt} ] || [ -L {qt} ]; then\n\
  a=$(stat -Lc '%d:%i' -- {qs} 2>/dev/null)\n\
  b=$(stat -Lc '%d:%i' -- {qt} 2>/dev/null)\n\
  if [ -z \"$a\" ] || [ \"$a\" != \"$b\" ]; then exit 17; fi\n\
fi\n\
mv -- {qs} {qt} || exit $?\n\
out=$(stat -Lc '%F|%s|%Y' -- {qt} 2>/dev/null) || out=$(stat -c '%F|%s|%Y' -- {qt} 2>/dev/null) || out=\"\"\n\
printf '%s\\n' \"$out\"\n"
    );
    let output = adb.shell(serial, &script, T_MUTATE, None)?;
    if output.timed_out {
        return Err(format!(
            "Renaming \"{}\" timed out. The device may be busy or disconnected.",
            remote_base_name(&source)
        ));
    }
    match output.exit_code {
        Some(0) => {}
        Some(17) => {
            return Err(format!(
                "A file or folder named \"{new_name}\" already exists in {parent}."
            ));
        }
        Some(18) => {
            return Err(format!("The item no longer exists: {source}"));
        }
        _ => {
            let cleaned = clean_adb_stderr(&output.stderr);
            let lower = cleaned.to_ascii_lowercase();
            if lower.contains("no such file") {
                return Err(format!("The item no longer exists: {source}"));
            }
            if lower.contains("permission denied") || lower.contains("read-only") {
                return Err(format!(
                    "Permission denied: cannot rename \"{}\" in {parent}.",
                    remote_base_name(&source)
                ));
            }
            return Err(failure_message(
                &output,
                serial,
                &format!(
                    "Could not rename \"{}\" to \"{new_name}\"",
                    remote_base_name(&source)
                ),
            ));
        }
    }

    let text = output.stdout_text();
    let line = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    if let Some((kind, raw_size, modified)) = parse_type_size_time(line) {
        return Ok(FileEntry {
            name: new_name.to_string(),
            path: target,
            kind,
            size: if kind == FileKind::Folder { 0 } else { raw_size },
            modified,
        });
    }
    // `mv` already succeeded; a dangling symlink makes `stat -L` fail, so fall
    // back to a non-following stat and finally to a best-effort entry rather
    // than reporting the rename as failed.
    match stat_file_entry_lstat(&adb, serial, &target, new_name) {
        Ok(entry) => Ok(entry),
        Err(_) => Ok(FileEntry {
            name: new_name.to_string(),
            path: target,
            kind: FileKind::File,
            size: 0,
            modified: None,
        }),
    }
}

/// Stat a single path, following symlinks when possible and falling back to
/// lstat (so dangling symlinks still produce an entry).
fn stat_file_entry(
    adb: &Adb,
    serial: &str,
    path: &str,
    display_name: &str,
) -> Result<FileEntry, String> {
    let q = sh_quote(path);
    let script = format!(
        "if ! out=$(stat -Lc '%F|%s|%Y' -- {q} 2>/dev/null); then\n\
  out=$(stat -c '%F|%s|%Y' -- {q}) || exit $?\n\
fi\n\
printf '%s\\n' \"$out\"\n"
    );
    let output = adb.shell(serial, &script, T_STAT, None)?;
    if output.timed_out {
        return Err(format!("Reading information for {path} timed out."));
    }
    if !output.success() {
        return Err(failure_message(
            &output,
            serial,
            &format!("Could not read information for {path}"),
        ));
    }
    let text = output.stdout_text();
    let line = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    let Some((kind, raw_size, modified)) = parse_type_size_time(line) else {
        return Err(format!(
            "Could not understand the device's response for {path}."
        ));
    };
    Ok(FileEntry {
        name: display_name.to_string(),
        path: path.to_string(),
        kind,
        size: if kind == FileKind::Folder { 0 } else { raw_size },
        modified,
    })
}

/// Non-following stat (`lstat`), used as a fallback for dangling symlinks.
fn stat_file_entry_lstat(
    adb: &Adb,
    serial: &str,
    path: &str,
    display_name: &str,
) -> Result<FileEntry, String> {
    let q = sh_quote(path);
    let output = adb.shell(
        serial,
        &format!("stat -c '%F|%s|%Y' -- {q}"),
        T_STAT,
        None,
    )?;
    if output.timed_out {
        return Err(format!("Reading information for {path} timed out."));
    }
    if !output.success() {
        return Err(failure_message(
            &output,
            serial,
            &format!("Could not read information for {path}"),
        ));
    }
    let text = output.stdout_text();
    let line = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    let Some((kind, raw_size, modified)) = parse_type_size_time(line) else {
        return Err(format!(
            "Could not understand the device's response for {path}."
        ));
    };
    Ok(FileEntry {
        name: display_name.to_string(),
        path: path.to_string(),
        kind,
        size: if kind == FileKind::Folder { 0 } else { raw_size },
        modified,
    })
}

/// Stat a path and require it to resolve to a regular file (following
/// symlinks). Used to verify write targets before and after saving.
fn stat_regular_file_entry(
    adb: &Adb,
    serial: &str,
    path: &str,
    display_name: &str,
) -> Result<FileEntry, String> {
    let q = sh_quote(path);
    let output = adb.shell(
        serial,
        &format!("stat -Lc '%F|%s|%Y' -- {q}"),
        T_STAT,
        None,
    )?;
    if output.timed_out {
        return Err(format!("Reading information for {path} timed out."));
    }
    if !output.success() {
        return Err(failure_message(
            &output,
            serial,
            &format!("Could not read information for {path}"),
        ));
    }
    let text = output.stdout_text();
    let line = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    let type_field = line.split('|').next().unwrap_or_default().trim();
    if !type_field.starts_with("regular") {
        return Err(format!(
            "\"{display_name}\" is not a regular file (the device reports it as a {}).",
            if type_field.is_empty() {
                "unknown type"
            } else {
                type_field
            }
        ));
    }
    let Some((_, raw_size, modified)) = parse_type_size_time(line) else {
        return Err(format!(
            "Could not understand the device's response for {path}."
        ));
    };
    Ok(FileEntry {
        name: display_name.to_string(),
        path: path.to_string(),
        kind: FileKind::File,
        size: raw_size,
        modified,
    })
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

pub fn delete_items(device: &str, paths: &[String]) -> Result<(), String> {
    let serial = ensure_serial(device)?;
    let mut targets: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in paths {
        let normalized = normalize_remote_path(raw)?;
        ensure_not_protected(&normalized)?;
        if seen.insert(normalized.clone()) {
            targets.push(normalized);
        }
    }
    if targets.is_empty() {
        return Ok(());
    }
    let adb = Adb::locate()?;

    // Validate every path before this point; now remove each item, recording
    // per-item failures so the caller learns exactly what went wrong.
    let mut script = String::from("rc=0\n");
    for (index, path) in targets.iter().enumerate() {
        let q = sh_quote(path);
        script.push_str(&format!(
            "out=$(rm -rf -- {q} 2>&1) || {{ printf 'AFE_FAIL|{index}|%s\\n' \"$out\"; rc=1; }}\n"
        ));
    }
    script.push_str("exit $rc\n");

    let output = adb.shell(serial, &script, T_BULK, None)?;
    if output.timed_out {
        return Err(
            "Deleting the selected items timed out before they were all removed. Some items may already be deleted; refresh and try again."
                .to_string(),
        );
    }
    if output.success() {
        return Ok(());
    }

    let text = output.stdout_text();
    let mut failures: Vec<(usize, String)> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("AFE_FAIL|") {
            if let Some((index_part, message)) = rest.split_once('|') {
                if let Ok(index) = index_part.trim().parse::<usize>() {
                    failures.push((index, message.trim().to_string()));
                    continue;
                }
            }
        }
        // Continuation line belonging to a multi-line rm message.
        if let Some(last) = failures.last_mut() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                if !last.1.is_empty() {
                    last.1.push(' ');
                }
                last.1.push_str(trimmed);
            }
        }
    }

    if failures.is_empty() {
        return Err(failure_message(
            &output,
            serial,
            "Could not delete the selected items",
        ));
    }

    let mut messages: Vec<String> = Vec::new();
    for (index, raw_message) in failures {
        let path = targets
            .get(index)
            .map(|s| s.as_str())
            .unwrap_or("the selected item");
        let name = remote_base_name(path);
        messages.push(format!(
            "Could not delete \"{name}\" ({path}): {}",
            remote_reason(&raw_message)
        ));
    }
    Err(messages.join("\n"))
}

// ---------------------------------------------------------------------------
// Paste (copy / cut)
// ---------------------------------------------------------------------------

pub fn paste_items(
    device: &str,
    sources: &[String],
    dest_dir: &str,
    cut: bool,
) -> Result<PasteResult, String> {
    let serial = ensure_serial(device)?;
    let dest = normalize_remote_path(dest_dir)?;
    let verb = if cut { "move" } else { "copy" };
    let verb_past = if cut { "Moved" } else { "Copied" };

    let mut normalized_sources: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in sources {
        let source = normalize_remote_path(raw)?;
        if seen.insert(source.clone()) {
            normalized_sources.push(source);
        }
    }
    if normalized_sources.is_empty() {
        return Ok(PasteResult { new_paths: Vec::new() });
    }

    for source in &normalized_sources {
        if cut {
            ensure_not_protected(source)?;
        }
    }

    let adb = Adb::locate()?;

    // On-device canonicalisation via `readlink -m` (resolves existing symlink
    // prefixes and tolerates missing tails) so aliases such as
    // /sdcard <-> /storage/emulated/0 cannot bypass the relationship checks.
    // The canonical records are emitted before the existence checks so guard
    // errors are still reported for a not-yet-existing destination.
    let qd = sh_quote(&dest);
    let mut precheck = format!(
        "d={qd}\n\
c=$(readlink -m -- \"$d\" 2>/dev/null) || c=$(readlink -f -- \"$d\" 2>/dev/null) || c=\"$d\"\n\
printf 'C|D|%s\\0' \"$c\"\n"
    );
    for (index, source) in normalized_sources.iter().enumerate() {
        let qs = sh_quote(source);
        precheck.push_str(&format!(
            "c=$(readlink -m -- {qs} 2>/dev/null) || c=$(readlink -f -- {qs} 2>/dev/null) || c={qs}\n\
printf 'C|{index}|%s\\0' \"$c\"\n"
        ));
    }
    precheck.push_str(
        "if [ ! -d \"$d\" ]; then\n  if [ -e \"$d\" ]; then printf 'AFE_NOTDIR'; else printf 'AFE_NODEST'; fi\n  exit 20\nfi\n",
    );
    for (index, source) in normalized_sources.iter().enumerate() {
        let qs = sh_quote(source);
        precheck.push_str(&format!(
            "if [ ! -e {qs} ] && [ ! -L {qs} ]; then printf 'AFE_NOSRC|{index}'; exit 21; fi\n"
        ));
    }
    precheck.push_str("exit 0\n");

    let check = adb.shell(serial, &precheck, T_MUTATE, None)?;
    if check.timed_out {
        return Err(format!(
            "Preparing to {verb} the selected items timed out. The device may be busy or disconnected."
        ));
    }

    // Parse canonical paths. If a record is missing we fall back to the
    // normalised original path.
    let mut canonical_dest: Option<String> = None;
    let mut canonical_sources: HashMap<usize, String> = HashMap::new();
    for record in split_nul_bytes(&check.stdout) {
        let Some(rest) = record.strip_prefix("C|") else {
            continue;
        };
        let Some((key, value)) = rest.split_once('|') else {
            continue;
        };
        let Ok(normalized) = normalize_remote_path(value) else {
            continue;
        };
        if key == "D" {
            canonical_dest = Some(normalized);
        } else if let Ok(index) = key.parse::<usize>() {
            canonical_sources.insert(index, normalized);
        }
    }
    let canonical_dest = canonical_dest.unwrap_or_else(|| dest.clone());

    // Pure validation on both original and canonical paths: reject self or
    // descendant destinations, same-parent cuts, and nested batch selections
    // before any mutation so a cut can never partially move.
    for (index, source) in normalized_sources.iter().enumerate() {
        let name = remote_base_name(source);
        let source_c = canonical_sources
            .get(&index)
            .cloned()
            .unwrap_or_else(|| source.clone());
        if is_same_or_descendant(&dest, source)
            || is_same_or_descendant(&canonical_dest, &source_c)
        {
            return Err(format!(
                "Cannot {verb} \"{name}\" into itself or one of its subfolders."
            ));
        }
        if cut {
            let parent = parent_remote_path(source).unwrap_or_else(|| "/".to_string());
            let parent_c = parent_remote_path(&source_c).unwrap_or_else(|| "/".to_string());
            if parent == dest || parent_c == canonical_dest {
                return Err(format!("\"{name}\" is already in {dest}."));
            }
        }
        for (other_index, other) in normalized_sources.iter().enumerate() {
            if other_index == index {
                continue;
            }
            let other_c = canonical_sources
                .get(&other_index)
                .cloned()
                .unwrap_or_else(|| other.clone());
            let same_item = source_c == other_c;
            let nested = is_same_or_descendant(source, other)
                || (source_c != other_c && is_same_or_descendant(&source_c, &other_c));
            if nested || same_item {
                return Err(format!(
                    "Cannot {verb} \"{}\" and \"{}\" at the same time because one is inside the other or they are the same item.",
                    remote_base_name(other),
                    name
                ));
            }
        }
    }

    if !check.success() {
        let marker = check.stdout_text();
        if marker.contains("AFE_NOTDIR") {
            return Err(format!("{dest} is not a folder."));
        }
        if marker.contains("AFE_NODEST") {
            return Err(format!("The destination folder does not exist: {dest}"));
        }
        if let Some(rest) = marker.split("AFE_NOSRC|").nth(1) {
            if let Ok(index) = rest.trim().parse::<usize>() {
                if let Some(source) = normalized_sources.get(index) {
                    return Err(format!("The source item no longer exists: {source}"));
                }
            }
        }
        return Err(failure_message(
            &check,
            serial,
            &format!("Could not {verb} the selected items"),
        ));
    }

    let total = normalized_sources.len();
    let mut new_paths: Vec<String> = Vec::with_capacity(total);

    for (index, source) in normalized_sources.iter().enumerate() {
        let source_name = remote_base_name(source);
        let script = build_paste_item_script(&dest, source, source_name, cut);
        let output = adb.shell(serial, &script, T_BULK, None)?;

        if output.timed_out {
            if index == 0 {
                return Err(format!(
                    "Timed out while trying to {verb} \"{source_name}\". The device may be busy or disconnected."
                ));
            }
            return Err(format!(
                "{verb_past} {index} of {total} item(s), but \"{source_name}\" timed out. Some items may already have been {}.",
                if cut { "moved" } else { "copied" }
            ));
        }

        if output.success() {
            let stdout = output.stdout_text();
            let raw_final = stdout
                .strip_prefix("AFE_OK|")
                .or_else(|| stdout.split("AFE_OK|").nth(1));
            match raw_final {
                Some(raw) => {
                    let raw = raw.strip_suffix('\n').unwrap_or(raw);
                    let raw = raw.strip_suffix('\r').unwrap_or(raw);
                    let final_path = normalize_remote_path(raw).map_err(|_| {
                        format!(
                            "The item was {} but its new path could not be determined.",
                            if cut { "moved" } else { "copied" }
                        )
                    })?;
                    new_paths.push(final_path);
                    continue;
                }
                None => {
                    return Err(format!(
                        "The item was {} but its new path could not be determined.",
                        if cut { "moved" } else { "copied" }
                    ));
                }
            }
        }

        let detail = if output.exit_code == Some(19) {
            "No available name could be found in the destination folder.".to_string()
        } else if let Some(description) = describe_adb_failure(&output.stderr, serial) {
            description
        } else {
            let cleaned = clean_adb_stderr(&output.stderr);
            if cleaned.is_empty() {
                "The device reported an unknown error.".to_string()
            } else {
                remote_reason(&cleaned)
            }
        };

        if index == 0 {
            return Err(format!(
                "Could not {verb} \"{source_name}\" to {dest}: {detail}"
            ));
        }
        return Err(format!(
            "{verb_past} {index} of {total} item(s), but could not {verb} \"{source_name}\": {detail}"
        ));
    }

    Ok(PasteResult { new_paths })
}

/// Shell script that picks a unique destination name and copies/moves one item.
///
/// The same naming rules as [`crate::pathutil::unique_name`] are implemented in
/// POSIX shell: files keep their last extension (`name (1).ext`, dotfiles
/// without extension) while folders become `folder (1)`.
fn build_paste_item_script(dest: &str, source: &str, source_name: &str, cut: bool) -> String {
    let (stem, ext) = split_extension(source_name);
    let operation = if cut { "mv --" } else { "cp -R --" };
    let destination = sh_quote(dest);
    let source_q = sh_quote(source);
    let base_q = sh_quote(source_name);
    let stem_q = sh_quote(stem);
    let ext_q = sh_quote(ext);
    format!(
        "d={destination}\n\
src={source_q}\n\
base={base_q}\n\
stem={stem_q}\n\
ext={ext_q}\n\
if [ -d \"$src\" ]; then\n\
  name=\"$base\"\n\
  i=0\n\
  while [ -e \"$d/$name\" ] || [ -L \"$d/$name\" ]; do\n\
    i=$((i+1))\n\
    [ \"$i\" -gt 100000 ] && exit 19\n\
    name=\"$base ($i)\"\n\
  done\n\
else\n\
  name=\"$stem$ext\"\n\
  i=0\n\
  while [ -e \"$d/$name\" ] || [ -L \"$d/$name\" ]; do\n\
    i=$((i+1))\n\
    [ \"$i\" -gt 100000 ] && exit 19\n\
    name=\"$stem ($i)$ext\"\n\
  done\n\
fi\n\
final=\"$d/$name\"\n\
{operation} \"$src\" \"$final\" || exit $?\n\
printf 'AFE_OK|%s\\n' \"$final\"\n"
    )
}

// ---------------------------------------------------------------------------
// Text editing
// ---------------------------------------------------------------------------

pub fn read_text_file(device: &str, path: &str) -> Result<TextFile, String> {
    let serial = ensure_serial(device)?;
    let normalized = normalize_remote_path(path)?;
    let adb = Adb::locate()?;
    let name = remote_base_name(&normalized).to_string();
    let q = sh_quote(&normalized);

    let stat = adb.shell(
        serial,
        &format!("stat -Lc '%F|%s|%Y' -- {q}"),
        T_STAT,
        None,
    )?;
    if stat.timed_out {
        return Err(format!(
            "Opening \"{name}\" timed out. The device may be busy or disconnected."
        ));
    }
    if !stat.success() {
        let cleaned = clean_adb_stderr(&stat.stderr);
        let lower = cleaned.to_ascii_lowercase();
        if lower.contains("no such file") {
            return Err(format!("File not found: {normalized}"));
        }
        if lower.contains("permission denied") {
            return Err(format!("Permission denied: cannot open \"{name}\"."));
        }
        return Err(failure_message(
            &stat,
            serial,
            &format!("Cannot open \"{name}\""),
        ));
    }
    let stat_text = stat.stdout_text();
    let stat_line = stat_text
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();
    let type_field = stat_line.split('|').next().unwrap_or_default().trim();
    if type_field.starts_with("directory") {
        return Err(format!(
            "\"{name}\" is a folder. Only text files can be opened in the editor."
        ));
    }
    if !type_field.starts_with("regular") {
        return Err(format!(
            "\"{name}\" is not a regular file (the device reports it as a {}). Only regular text files can be opened in the editor.",
            if type_field.is_empty() {
                "unknown type"
            } else {
                type_field
            }
        ));
    }
    let Some((_, size, modified)) = parse_type_size_time(stat_line) else {
        return Err(format!(
            "Could not understand the device's response while opening \"{name}\"."
        ));
    };
    if size > MAX_EDITABLE_BYTES {
        return Err(too_large_message(&name, size));
    }

    // Stream the file over `adb shell cat` with a hard byte limit: the remote
    // exit status/stderr tell us about failures (never saved as content) and
    // the child is killed if the stream somehow exceeds the editor limit.
    let read = adb.read_remote_bounded(serial, &q, MAX_EDITABLE_BYTES, T_TEXT)?;
    if read.exceeded_limit {
        return Err(format!(
            "\"{name}\" is too large to open in the editor (it exceeds the {} limit). Download it to your computer instead.",
            format_bytes_human(MAX_EDITABLE_BYTES)
        ));
    }
    if read.timed_out {
        return Err(format!(
            "Reading \"{name}\" timed out. The device may be busy or disconnected."
        ));
    }
    if !read.success() {
        if let Some(description) = describe_adb_failure(&read.stderr, serial) {
            return Err(description);
        }
        let cleaned = clean_adb_stderr(&read.stderr);
        let lower = cleaned.to_ascii_lowercase();
        if lower.contains("no such file") {
            return Err(format!("File not found: {normalized}"));
        }
        if lower.contains("permission denied") {
            return Err(format!("Permission denied: cannot read \"{name}\"."));
        }
        return Err(format!(
            "Could not read \"{name}\"{}",
            if cleaned.is_empty() {
                ".".to_string()
            } else {
                format!(": {cleaned}")
            }
        ));
    }

    let bytes = read.data;
    if bytes.len() as u64 > MAX_EDITABLE_BYTES {
        return Err(too_large_message(&name, bytes.len() as u64));
    }
    if bytes.contains(&0) {
        return Err(format!(
            "\"{name}\" is not a text file (it contains binary data)."
        ));
    }
    let content = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(_) => {
            return Err(format!(
                "\"{name}\" is not a text file (it is not valid UTF-8 text)."
            ));
        }
    };
    let size = content.len() as u64;
    Ok(TextFile {
        content,
        size,
        modified,
    })
}

fn too_large_message(name: &str, size: u64) -> String {
    format!(
        "\"{name}\" is too large to open in the editor ({}, the limit is {}). Download it to your computer instead.",
        format_bytes_human(size),
        format_bytes_human(MAX_EDITABLE_BYTES)
    )
}

pub fn write_text_file(device: &str, path: &str, content: &str) -> Result<FileEntry, String> {
    let serial = ensure_serial(device)?;
    let normalized = normalize_remote_path(path)?;
    ensure_not_protected(&normalized)?;
    let name = remote_base_name(&normalized).to_string();
    if content.len() as u64 > MAX_EDITABLE_BYTES {
        return Err(format!(
            "The text is too large to save (the limit is {}).",
            format_bytes_human(MAX_EDITABLE_BYTES)
        ));
    }
    let adb = Adb::locate()?;
    let q = sh_quote(&normalized);

    // Pre-flight: the target must be absent or a regular file. Folders and
    // special files are rejected so `adb push` can never drop the file inside
    // a directory or overwrite a device node.
    let check_script = format!(
        "d={q}\n\
if [ ! -e \"$d\" ] && [ ! -L \"$d\" ]; then exit 0; fi\n\
t=$(stat -Lc '%F' -- \"$d\" 2>/dev/null) || t=\"\"\n\
printf '%s' \"$t\"\n\
case \"$t\" in\n\
  directory*) exit 23 ;;\n\
  regular*) exit 0 ;;\n\
  *) exit 24 ;;\n\
esac\n"
    );
    let check = adb.shell(serial, &check_script, T_STAT, None)?;
    if check.timed_out {
        return Err(format!(
            "Saving \"{name}\" timed out. The device may be busy or disconnected."
        ));
    }
    match check.exit_code {
        Some(0) => {}
        Some(23) => {
            return Err(format!("\"{name}\" is a folder. Only text files can be saved."));
        }
        Some(24) => {
            let kind = check.stdout_text().trim().to_string();
            return Err(if kind.is_empty() {
                format!(
                    "\"{name}\" is not a regular file (it may be a dangling symlink or special file). Only regular text files can be saved."
                )
            } else {
                format!(
                    "\"{name}\" is not a regular file (the device reports it as a {kind}). Only regular text files can be saved."
                )
            });
        }
        _ => {
            return Err(failure_message(
                &check,
                serial,
                &format!("Could not save \"{name}\""),
            ));
        }
    }

    let local_temp: PathBuf = std::env::temp_dir().join(format!(
        "adb-file-explorer-edit-{}.tmp",
        Uuid::new_v4()
    ));
    std::fs::write(&local_temp, content.as_bytes())
        .map_err(|e| format!("Could not prepare the file for saving: {e}"))?;

    // Push to a unique temporary name in the same folder, verify it, then
    // rename it over the target only after re-checking the target kind.
    let parent = parent_remote_path(&normalized).unwrap_or_else(|| "/".to_string());
    let remote_temp = join_remote_path(&parent, &format!(".afe-edit-{}.tmp", Uuid::new_v4()));
    let qt = sh_quote(&remote_temp);
    let push_result = adb.push(serial, &local_temp, &remote_temp, T_PUSH);
    let _ = std::fs::remove_file(&local_temp);
    let output = push_result?;
    if output.timed_out || !output.success() {
        remove_remote_temp(&adb, serial, &remote_temp);
        return Err(map_write_failure(
            serial,
            &output.stderr,
            &name,
            output.timed_out,
        ));
    }

    // Verify the pushed temp is a regular file with the expected size before
    // publishing it.
    match stat_regular_file_entry(&adb, serial, &remote_temp, &name) {
        Ok(entry) if entry.size == content.len() as u64 => {}
        Ok(entry) => {
            remove_remote_temp(&adb, serial, &remote_temp);
            return Err(format!(
                "Could not save \"{name}\": the device stored {} bytes instead of {}.",
                entry.size,
                content.len()
            ));
        }
        Err(error) => {
            remove_remote_temp(&adb, serial, &remote_temp);
            return Err(error);
        }
    }

    // Guarded rename: re-check that the target is still absent or a regular
    // file, then atomically replace it with our verified temp file.
    let rename_script = format!(
        "tmp={qt}\n\
t={q}\n\
if [ -e \"$t\" ] || [ -L \"$t\" ]; then\n\
  ty=$(stat -Lc '%F' -- \"$t\" 2>/dev/null) || ty=\"\"\n\
  case \"$ty\" in\n\
    regular*) ;;\n\
    *) printf '%s' \"$ty\"; exit 23 ;;\n\
  esac\n\
fi\n\
mv -- \"$tmp\" \"$t\" || exit $?\n"
    );
    let rename_output = adb.shell(serial, &rename_script, T_MUTATE, None)?;
    if rename_output.timed_out || !rename_output.success() {
        let stdout = rename_output.stdout_text();
        remove_remote_temp(&adb, serial, &remote_temp);
        if rename_output.exit_code == Some(23) && !rename_output.timed_out {
            let kind = stdout.trim();
            return Err(if kind.starts_with("directory") {
                format!("\"{name}\" is a folder. Only text files can be saved.")
            } else if kind.is_empty() {
                format!(
                    "\"{name}\" is not a regular file (it may be a dangling symlink or special file). Only regular text files can be saved."
                )
            } else {
                format!(
                    "\"{name}\" is not a regular file (the device reports it as a {kind}). Only regular text files can be saved."
                )
            });
        }
        return Err(map_write_failure(
            serial,
            &rename_output.stderr,
            &name,
            rename_output.timed_out,
        ));
    }

    // Post-push verification: the published target must be a regular file.
    let entry = stat_regular_file_entry(&adb, serial, &normalized, &name)?;
    if entry.size != content.len() as u64 {
        return Err(format!(
            "Could not verify \"{name}\" after saving: the device reports {} bytes instead of {}.",
            entry.size,
            content.len()
        ));
    }
    Ok(entry)
}

fn map_write_failure(serial: &str, stderr: &str, name: &str, timed_out: bool) -> String {
    if timed_out {
        return format!("Saving \"{name}\" timed out. The file may not have been saved.");
    }
    if let Some(description) = describe_adb_failure(stderr, serial) {
        return description;
    }
    let cleaned = clean_adb_stderr(stderr);
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("read-only") {
        return format!("Could not save \"{name}\": the location is read-only.");
    }
    if lower.contains("permission denied") {
        return format!("Could not save \"{name}\": permission denied.");
    }
    if lower.contains("no such file") {
        return format!("Could not save \"{name}\": the folder no longer exists.");
    }
    if lower.contains("no space left") {
        return format!("Could not save \"{name}\": there is not enough free space on the device.");
    }
    if lower.contains("is a directory") {
        return format!("\"{name}\" is a folder. Only text files can be saved.");
    }
    format!(
        "Could not save \"{name}\"{}",
        if cleaned.is_empty() {
            ".".to_string()
        } else {
            format!(": {cleaned}")
        }
    )
}

fn remove_remote_temp(adb: &Adb, serial: &str, remote_path: &str) {
    let script = format!("rm -f -- {}", sh_quote(remote_path));
    let _ = adb.shell(serial, &script, T_STAT, None);
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

/// Turn a raw tool error (`rm: /path: Permission denied`) into a short reason.
pub fn remote_reason(raw: &str) -> String {
    let mut cleaned = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    for prefix in ["rm: ", "cp: ", "mv: ", "mkdir: ", "stat: ", "cat: ", "find: ", "ls: "] {
        if let Some(rest) = cleaned.strip_prefix(prefix) {
            cleaned = rest.trim().to_string();
            break;
        }
    }
    if let Some((head, tail)) = cleaned.rsplit_once(": ") {
        if head.starts_with('/') && !tail.is_empty() {
            cleaned = tail.to_string();
        }
    }
    let lower = cleaned.to_ascii_lowercase();
    if cleaned.is_empty() {
        return "The device reported an unknown error.".to_string();
    }
    if lower.contains("read-only file system") {
        return "The location is read-only.".to_string();
    }
    if lower.contains("permission denied") {
        return "Permission denied.".to_string();
    }
    if lower.contains("no space left") {
        return "There is not enough free space on the device.".to_string();
    }
    if lower.contains("no such file") {
        return "The item no longer exists.".to_string();
    }
    if lower.contains("file exists") {
        return "A file or folder with that name already exists.".to_string();
    }
    if lower.contains("not a directory") {
        return "The destination is not a folder.".to_string();
    }
    if lower.contains("argument list too long") {
        return "The path is too long for the device.".to_string();
    }
    cleaned
}

/// Default local folder for downloads: `~/Downloads`, then home, then temp.
pub fn default_download_dir() -> String {
    let dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
        .unwrap_or_else(std::env::temp_dir);
    let dir = if dir.is_absolute() {
        dir
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(&dir))
            .unwrap_or(dir)
    };
    let _ = std::fs::create_dir_all(&dir);
    dir.to_string_lossy().into_owned()
}

/// Open the system file manager at the folder containing `path`.
pub fn reveal_download(path: &str) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("No downloaded item was provided to show.".to_string());
    }
    let target = PathBuf::from(path);
    let metadata = std::fs::metadata(&target)
        .map_err(|_| format!("The downloaded item could not be found: {path}"))?;
    let folder = if metadata.is_dir() {
        target
    } else {
        target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("."))
    };

    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = std::process::Command::new("open");
        c.arg(&folder);
        c
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut c = std::process::Command::new("explorer");
        c.arg(&folder);
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut command = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&folder);
        c
    };

    let mut child = command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| {
            format!(
                "Could not open the file manager to show \"{}\": {e}",
                folder.display()
            )
        })?;
    // Reap the viewer in the background so it never lingers as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paste_script_uses_unique_naming_for_files_and_folders() {
        let file_script = build_paste_item_script(
            "/sdcard/Download",
            "/sdcard/DCIM/photo.jpg",
            "photo.jpg",
            false,
        );
        assert!(file_script.contains("d='/sdcard/Download'"));
        assert!(file_script.contains("src='/sdcard/DCIM/photo.jpg'"));
        assert!(file_script.contains("stem='photo'"));
        assert!(file_script.contains("ext='.jpg'"));
        assert!(file_script.contains("name=\"$stem ($i)$ext\""));
        assert!(file_script.contains("cp -R -- \"$src\" \"$final\""));
        assert!(!file_script.contains("mv --"));

        let folder_script = build_paste_item_script(
            "/sdcard/Download",
            "/sdcard/DCIM/it's a 'folder'",
            "it's a 'folder'",
            true,
        );
        assert!(folder_script.contains("base='it'\\''s a '\\''folder'\\'''"));
        assert!(folder_script.contains("name=\"$base ($i)\""));
        assert!(folder_script.contains("mv -- \"$src\" \"$final\""));
        assert!(folder_script.contains("if [ -d \"$src\" ]; then"));

        let dotfile = build_paste_item_script("/sdcard", "/sdcard/.bashrc", ".bashrc", false);
        assert!(dotfile.contains("stem='.bashrc'"));
        assert!(dotfile.contains("ext=''"));

        let dotted = build_paste_item_script("/sdcard", "/sdcard/archive.tar.gz", "archive.tar.gz", false);
        assert!(dotted.contains("stem='archive.tar'"));
        assert!(dotted.contains("ext='.gz'"));
    }

    #[test]
    fn remote_reason_maps_common_tool_errors() {
        assert_eq!(
            remote_reason("rm: /sdcard/Download/x: Permission denied"),
            "Permission denied."
        );
        assert_eq!(
            remote_reason("cp: /system/zzz: Read-only file system"),
            "The location is read-only."
        );
        assert_eq!(
            remote_reason("cp: /sdcard/a: No space left on device"),
            "There is not enough free space on the device."
        );
        assert_eq!(
            remote_reason("mv: bad '/sdcard/nope': No such file or directory"),
            "The item no longer exists."
        );
        assert_eq!(
            remote_reason("cp: /sdcard/a: File exists"),
            "A file or folder with that name already exists."
        );
        assert_eq!(remote_reason(""), "The device reported an unknown error.");
        assert_eq!(remote_reason("cp: something odd happened"), "something odd happened");
    }

    #[test]
    fn default_download_dir_is_absolute() {
        let dir = default_download_dir();
        assert!(!dir.is_empty());
        assert!(
            std::path::Path::new(&dir).is_absolute(),
            "expected absolute path, got {dir}"
        );
    }

    #[test]
    fn reveal_download_reports_missing_paths() {
        let missing = std::env::temp_dir().join(format!("afe-missing-{}", Uuid::new_v4()));
        let err = reveal_download(&missing.to_string_lossy()).expect_err("missing path must fail");
        assert!(err.contains("could not be found"), "{err}");
        assert!(reveal_download("   ").is_err());
    }

    #[test]
    fn too_large_message_mentions_downloading_instead() {
        let message = too_large_message("big.log", 5 * 1024 * 1024);
        assert!(message.contains("too large"));
        assert!(message.contains("Download"));
        assert!(message.contains("5.0 MB"));
    }

    fn nul_records(parts: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for part in parts {
            out.extend_from_slice(part);
            out.push(0);
        }
        out
    }

    #[test]
    fn folder_summary_parser_handles_marker_names_and_failed_sections() {
        // Folder names containing the old marker, marker-like names and
        // newlines must not shift the section fields.
        let stdout = nul_records(&[
            b"AFE_SEC_DU",
            b"1234\t/sdcard/@@AFE@@/AFE_SEC_FILES\nline2\n",
            b"AFE_RC_DU|0",
            b"AFE_SEC_FILES",
            b"  17\n",
            b"AFE_SEC_DIRS",
            b"  3\n",
            b"AFE_SEC_END",
        ]);
        let stderr = "\nAFE_RC_FILES|0\n\nAFE_RC_DIRS|0\n";
        let summary = parse_folder_summary(&stdout, stderr, false);
        assert_eq!(
            summary,
            FolderSummary {
                size: Some(1234),
                file_count: Some(17),
                folder_count: Some(2),
                timed_out: false,
            }
        );

        // Failed sections report None instead of fabricated zeros.
        let failed = nul_records(&[
            b"AFE_SEC_DU",
            b"du: permission denied\n",
            b"AFE_RC_DU|1",
            b"AFE_SEC_FILES",
            b"  0\n",
            b"AFE_SEC_DIRS",
            b"  0\n",
            b"AFE_SEC_END",
        ]);
        let stderr = "\nAFE_RC_FILES|1\n\nAFE_RC_DIRS|1\n";
        let summary = parse_folder_summary(&failed, stderr, false);
        assert_eq!(summary.size, None);
        assert_eq!(summary.file_count, None);
        assert_eq!(summary.folder_count, None);
        assert!(!summary.timed_out);

        // Timeout with no completed sections: everything unknown.
        let summary = parse_folder_summary(b"AFE_SEC_DU\0", "", true);
        assert_eq!(
            summary,
            FolderSummary {
                size: None,
                file_count: None,
                folder_count: None,
                timed_out: true,
            }
        );

        // A section that completed before the timeout keeps its value while
        // incomplete sections stay None.
        let partial = nul_records(&[
            b"AFE_SEC_DU",
            b"12\t/sdcard/x\n",
            b"AFE_RC_DU|0",
            b"AFE_SEC_FILES",
            b"  5\n",
            b"AFE_SEC_DIRS",
        ]);
        let summary = parse_folder_summary(&partial, "\nAFE_RC_FILES|0\n", true);
        assert_eq!(summary.size, Some(12));
        assert_eq!(summary.file_count, Some(5));
        assert_eq!(summary.folder_count, None);
        assert!(summary.timed_out);
    }

    #[test]
    fn write_failure_messages_map_common_errors() {
        let serial = "FAKE";
        assert!(map_write_failure(serial, "adb: device offline", "x.txt", false)
            .contains("offline"));
        assert!(map_write_failure(serial, "td: read-only file system", "x.txt", false)
            .contains("read-only"));
        assert!(map_write_failure(
            serial,
            "adb: error: failed to copy '/tmp/x' to '/system/offline.txt': remote Read-only file system",
            "x.txt",
            false
        )
        .contains("read-only"));
        assert!(map_write_failure(serial, "", "x.txt", true).contains("timed out"));
    }
}
