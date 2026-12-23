//! Remote (Android) POSIX path helpers, validation and shell quoting.
//!
//! The normalisation rules mirror `src/lib/path.ts` so that paths produced by
//! the backend are byte-for-byte identical to the ones the frontend computes.

/// Locations that must never be deleted, moved or renamed.
///
/// The first block is the contract list; the second block adds well-known
/// aliases of the internal storage volume and core system roots so that a
/// path like `/storage/self/primary` cannot be used to bypass `/sdcard`.
pub const PROTECTED_ROOTS: &[&str] = &[
    "/",
    "/sdcard",
    "/storage",
    "/storage/emulated",
    "/storage/emulated/0",
    "/storage/self",
    "/storage/self/primary",
    "/system",
    "/system_ext",
    "/vendor",
    "/data",
    "/data/media",
    "/data/media/0",
    "/etc",
    "/proc",
    "/sys",
    "/dev",
    "/mnt",
    "/mnt/shell",
    "/mnt/shell/emulated",
    "/mnt/shell/emulated/0",
    "/product",
    "/odm",
    "/apex",
    "/metadata",
    "/linkerconfig",
    "/init",
];

/// Normalise an absolute remote path: collapse `//`, drop `.` segments,
/// resolve `..` (clamped at `/`) and remove any trailing slash (except `/`).
///
/// Returns a human readable error for empty, relative or NUL-containing paths.
pub fn normalize_remote_path(input: &str) -> Result<String, String> {
    if input.is_empty() {
        return Err("A path is required.".to_string());
    }
    if input.contains('\0') {
        return Err("The path contains an invalid character.".to_string());
    }
    if !input.starts_with('/') {
        return Err(format!("The path must be absolute: {input}"));
    }
    let mut parts: Vec<&str> = Vec::new();
    for segment in input.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        Ok("/".to_string())
    } else {
        Ok(format!("/{}", parts.join("/")))
    }
}

/// Parent of an already-normalised remote path, or `None` for `/`.
pub fn parent_remote_path(normalized: &str) -> Option<String> {
    if normalized == "/" {
        return None;
    }
    match normalized.rfind('/') {
        Some(0) | None => Some("/".to_string()),
        Some(index) => Some(normalized[..index].to_string()),
    }
}

/// Append a single name to a normalised directory path.
pub fn join_remote_path(dir: &str, name: &str) -> String {
    if dir == "/" {
        format!("/{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// Last path segment of a normalised remote path (`/` for the root itself).
pub fn remote_base_name(normalized: &str) -> &str {
    if normalized == "/" {
        return "/";
    }
    match normalized.rfind('/') {
        Some(index) => &normalized[index + 1..],
        None => normalized,
    }
}

/// True when `candidate` is `ancestor` itself or lives anywhere inside it.
pub fn is_same_or_descendant(candidate: &str, ancestor: &str) -> bool {
    if ancestor == "/" {
        return true;
    }
    candidate == ancestor
        || (candidate.len() > ancestor.len()
            && candidate.starts_with(ancestor)
            && candidate.as_bytes()[ancestor.len()] == b'/')
}

/// True when the normalised path is a protected root or system location.
pub fn is_protected_path(normalized: &str) -> bool {
    PROTECTED_ROOTS.contains(&normalized)
}

/// Shared-storage roots that are protected from delete/move/rename themselves
/// but where users may still create new entries (e.g. a new folder at the top
/// of internal storage).
pub fn is_shared_storage_root(normalized: &str) -> bool {
    matches!(
        normalized,
        "/sdcard" | "/storage/emulated/0" | "/storage/self/primary"
    )
}

/// Reject protected paths for destructive operations.
pub fn ensure_not_protected(normalized: &str) -> Result<(), String> {
    if is_protected_path(normalized) {
        Err(format!(
            "\"{normalized}\" is a protected system location and cannot be changed."
        ))
    } else {
        Ok(())
    }
}

/// Validate a single file or folder name used by create / rename.
pub fn validate_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("The name cannot be empty.".to_string());
    }
    if name.contains('\0') {
        return Err("The name contains an invalid character.".to_string());
    }
    if name.contains('/') {
        return Err("The name cannot contain \"/\".".to_string());
    }
    if name == "." || name == ".." {
        return Err("The name cannot be \".\" or \"..\".".to_string());
    }
    if name.len() > 255 {
        return Err("The name is too long (maximum 255 bytes).".to_string());
    }
    Ok(())
}

/// Split a file name into `(stem, extension_with_dot)` using the last dot.
///
/// Dotfiles (`.bashrc`) have no extension; names like `.config.json` use the
/// last extension only, and trailing dots (`file.`) count as no extension.
pub fn split_extension(name: &str) -> (&str, &str) {
    if let Some(dot) = name.rfind('.') {
        // The stem needs at least one non-dot character so that dotfiles such as
        // `.bashrc` and `..hidden` are treated as extension-less names.
        if dot > 0 && dot + 1 < name.len() && name[..dot].chars().any(|c| c != '.') {
            return (&name[..dot], &name[dot..]);
        }
    }
    (name, "")
}

/// Maximum length of a single local path component in bytes (common filesystem limit).
pub const MAX_LOCAL_NAME_BYTES: usize = 255;

/// Truncate `value` to at most `max_bytes` without splitting a UTF-8 character.
pub fn truncate_utf8(value: &str, max_bytes: usize) -> &str {
    if value.len() <= max_bytes {
        return value;
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

/// Build `stem + suffix + ext` while keeping the name within `max_bytes`.
///
/// The stem is truncated first (on a UTF-8 boundary); the extension is only
/// truncated when it cannot fit alongside the suffix at all.
pub fn fit_name(stem: &str, suffix: &str, ext: &str, max_bytes: usize) -> String {
    let mut ext_trimmed = ext;
    if ext_trimmed.len() + suffix.len() > max_bytes {
        ext_trimmed = truncate_utf8(ext_trimmed, max_bytes.saturating_sub(suffix.len()));
    }
    let budget = max_bytes
        .saturating_sub(suffix.len())
        .saturating_sub(ext_trimmed.len());
    let stem_trimmed = truncate_utf8(stem, budget);
    let mut out = String::with_capacity(stem_trimmed.len() + suffix.len() + ext_trimmed.len());
    out.push_str(stem_trimmed);
    out.push_str(suffix);
    out.push_str(ext_trimmed);
    if out.is_empty() {
        out.push('_');
    }
    if out == "." || out == ".." {
        out.push('_');
    }
    if out.len() > max_bytes {
        // Only possible for the tiny degenerate cases above; keep the bound.
        return truncate_utf8(&out, max_bytes).to_string();
    }
    out
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name);
    let upper = stem.trim_end_matches(' ').to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    let bytes = upper.as_bytes();
    (upper.starts_with("COM") || upper.starts_with("LPT"))
        && bytes.len() == 4
        && matches!(bytes[3], b'1'..=b'9')
}

/// Convert an arbitrary remote path segment into a safe local file name:
/// replaces characters that are path separators/control characters on common
/// hosts, neutralises `.`/`..`, trailing dots/spaces and Windows reserved
/// device names, and enforces the 255-byte component limit.
pub fn sanitize_local_component(name: &str) -> String {
    let mut cleaned = String::with_capacity(name.len());
    for ch in name.chars() {
        match ch {
            '\\' | '/' | '\0' => cleaned.push('_'),
            c if (c as u32) < 0x20 => cleaned.push('_'),
            c => cleaned.push(c),
        }
    }
    if cleaned.is_empty() {
        return "_".to_string();
    }
    // Replace trailing dots/spaces (Windows silently strips them) with
    // underscores so names remain portable and distinct. This also turns "."
    // and ".." into safe names.
    let trailing_start = cleaned
        .char_indices()
        .rev()
        .take_while(|(_, ch)| *ch == '.' || *ch == ' ')
        .last()
        .map(|(idx, _)| idx);
    if let Some(idx) = trailing_start {
        let mut fixed: String = cleaned[..idx].to_string();
        for ch in cleaned[idx..].chars() {
            fixed.push(if ch == '.' || ch == ' ' { '_' } else { ch });
        }
        cleaned = fixed;
    }
    if is_windows_reserved_name(&cleaned) {
        cleaned.insert(0, '_');
    }
    cleaned
}

/// Sanitise a remote path segment and fit it into the local component limit,
/// preserving a trailing extension when the name has to be shortened.
pub fn local_component_name(name: &str) -> String {
    let sanitized = sanitize_local_component(name);
    let (stem, ext) = split_extension(&sanitized);
    fit_name(stem, "", ext, MAX_LOCAL_NAME_BYTES)
}

/// Pick the first non-conflicting name: `name`, `name (1).ext`, `name (2).ext`, ...
///
/// Folders use `folder (1)` style names; files keep their last extension.
/// Every candidate is kept within [`MAX_LOCAL_NAME_BYTES`]; long stems are
/// truncated (preserving the extension) to make room for the suffix.
pub fn unique_name(original: &str, is_dir: bool, exists: &dyn Fn(&str) -> bool) -> String {
    unique_name_with_limit(original, is_dir, MAX_LOCAL_NAME_BYTES, exists)
}

/// [`unique_name`] with an explicit byte limit for the resulting component.
pub fn unique_name_with_limit(
    original: &str,
    is_dir: bool,
    max_bytes: usize,
    exists: &dyn Fn(&str) -> bool,
) -> String {
    let (stem, ext) = if is_dir {
        (original, "")
    } else {
        split_extension(original)
    };
    let base = fit_name(stem, "", ext, max_bytes);
    if !exists(&base) {
        return base;
    }
    let mut counter: u64 = 1;
    loop {
        let suffix = format!(" ({counter})");
        let candidate = fit_name(stem, &suffix, ext, max_bytes);
        if !exists(&candidate) {
            return candidate;
        }
        counter += 1;
        if counter > 100_000 {
            // Pathological directory: return the last candidate rather than looping forever.
            return candidate;
        }
    }
}

/// POSIX single-quote escaping. Safe inside Android's mksh/sh for any string
/// (including spaces, quotes, globs, `$`, newlines and non-ASCII characters).
pub fn sh_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Format a byte count for user-facing error messages.
pub fn format_bytes_human(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if value >= 10.0 {
        format!("{value:.0} {}", UNITS[unit])
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn normalizes_paths_like_the_frontend() {
        assert_eq!(normalize_remote_path("/").unwrap(), "/");
        assert_eq!(normalize_remote_path("///").unwrap(), "/");
        assert_eq!(normalize_remote_path("/sdcard/").unwrap(), "/sdcard");
        assert_eq!(
            normalize_remote_path("/sdcard//Download/./afe_test/").unwrap(),
            "/sdcard/Download/afe_test"
        );
        assert_eq!(
            normalize_remote_path("/sdcard/Download/../DCIM/./x/..").unwrap(),
            "/sdcard/DCIM"
        );
        assert_eq!(normalize_remote_path("/../../sdcard").unwrap(), "/sdcard");
        assert_eq!(
            normalize_remote_path("/sdcard/a b/it's a 'test'/file|name.txt").unwrap(),
            "/sdcard/a b/it's a 'test'/file|name.txt"
        );
        // Trailing spaces are preserved (they are legal in remote names).
        assert_eq!(normalize_remote_path("/sdcard/name ").unwrap(), "/sdcard/name ");
        assert!(normalize_remote_path("").is_err());
        assert!(normalize_remote_path("sdcard/Download").is_err());
        assert!(normalize_remote_path("./sdcard").is_err());
        assert!(normalize_remote_path("/sdcard/\0bad").is_err());
    }

    #[test]
    fn parent_and_base_name() {
        assert_eq!(parent_remote_path("/"), None);
        assert_eq!(parent_remote_path("/sdcard"), Some("/".to_string()));
        assert_eq!(
            parent_remote_path("/sdcard/Download/file.txt"),
            Some("/sdcard/Download".to_string())
        );
        assert_eq!(remote_base_name("/"), "/");
        assert_eq!(remote_base_name("/sdcard"), "sdcard");
        assert_eq!(remote_base_name("/sdcard/Download/file.tar.gz"), "file.tar.gz");
        assert_eq!(join_remote_path("/", "sdcard"), "/sdcard");
        assert_eq!(join_remote_path("/sdcard/Download", "a b"), "/sdcard/Download/a b");
    }

    #[test]
    fn same_or_descendant_checks() {
        assert!(is_same_or_descendant("/sdcard/Download", "/sdcard/Download"));
        assert!(is_same_or_descendant("/sdcard/Download/sub", "/sdcard/Download"));
        assert!(!is_same_or_descendant("/sdcard/Downloads", "/sdcard/Download"));
        assert!(!is_same_or_descendant("/sdcard", "/sdcard/Download"));
        assert!(is_same_or_descendant("/anything", "/"));
    }

    #[test]
    fn protected_roots_are_refused() {
        for path in [
            "/",
            "/sdcard",
            "/storage",
            "/storage/emulated",
            "/storage/emulated/0",
            "/storage/self",
            "/system",
            "/vendor",
            "/data",
            "/etc",
            "/proc",
            "/sys",
            "/dev",
            "/mnt",
            "/product",
            "/odm",
            "/apex",
            "/metadata",
            "/storage/self/primary",
            "/data/media/0",
        ] {
            assert!(is_protected_path(path), "{path} should be protected");
            assert!(ensure_not_protected(path).is_err(), "{path} should be refused");
        }
        for path in [
            "/sdcard/Download",
            "/sdcard/Download/afe_test",
            "/storage/emulated/0/Download",
            "/system/build.prop",
            "/data/local/tmp/x",
        ] {
            assert!(!is_protected_path(path), "{path} should be allowed");
            assert!(ensure_not_protected(path).is_ok());
        }
        // A `..` suffix normalises back to the protected root before validation.
        assert_eq!(normalize_remote_path("/sdcard/Download/..").unwrap(), "/sdcard");
    }

    #[test]
    fn name_validation_rules() {
        assert!(validate_name("normal name.txt").is_ok());
        assert!(validate_name("it's fine").is_ok());
        assert!(validate_name("emoji-😀").is_ok());
        assert!(validate_name(&"a".repeat(255)).is_ok());
        assert!(validate_name("").is_err());
        assert!(validate_name(".").is_err());
        assert!(validate_name("..").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("/").is_err());
        assert!(validate_name("bad\0name").is_err());
        assert!(validate_name(&"a".repeat(256)).is_err());
    }

    #[test]
    fn extension_splitting_handles_dotfiles_and_multiple_dots() {
        assert_eq!(split_extension("file.txt"), ("file", ".txt"));
        assert_eq!(split_extension("archive.tar.gz"), ("archive.tar", ".gz"));
        assert_eq!(split_extension(".bashrc"), (".bashrc", ""));
        assert_eq!(split_extension(".config.json"), (".config", ".json"));
        assert_eq!(split_extension("README"), ("README", ""));
        assert_eq!(split_extension("file."), ("file.", ""));
        assert_eq!(split_extension("..hidden"), ("..hidden", ""));
        assert_eq!(split_extension("my file (copy).PNG"), ("my file (copy)", ".PNG"));
    }

    #[test]
    fn unique_names_for_files_folders_and_dotfiles() {
        let taken: HashSet<&str> = ["photo.jpg", "photo (1).jpg", "folder", ".bashrc"]
            .into_iter()
            .collect();
        let exists = |n: &str| taken.contains(n);
        assert_eq!(unique_name("other.jpg", false, &exists), "other.jpg");
        assert_eq!(unique_name("photo.jpg", false, &exists), "photo (2).jpg");
        assert_eq!(unique_name("folder", true, &exists), "folder (1)");
        let folder_txt = |n: &str| n == "folder.txt";
        assert_eq!(unique_name("folder.txt", true, &folder_txt), "folder.txt (1)");
        assert_eq!(unique_name(".bashrc", false, &exists), ".bashrc (1)");
        assert_eq!(unique_name(".config.json", false, &exists), ".config.json");
        assert_eq!(
            unique_name("archive.tar.gz", false, &|n| n == "archive.tar.gz"),
            "archive.tar (1).gz"
        );
        // Only existing names produce suffixes; folders ignore dots entirely.
        let only_dotted = |n: &str| n == "my.folder";
        assert_eq!(unique_name("my.folder", true, &only_dotted), "my.folder (1)");
    }

    #[test]
    fn local_name_sanitising_and_length_limits() {
        assert_eq!(sanitize_local_component("normal name.txt"), "normal name.txt");
        assert_eq!(sanitize_local_component(".hidden"), ".hidden");
        assert_eq!(sanitize_local_component("a\\b"), "a_b");
        assert_eq!(sanitize_local_component(".."), "__");
        assert_eq!(sanitize_local_component("."), "_");
        assert_eq!(sanitize_local_component(""), "_");
        assert_eq!(sanitize_local_component("trail. "), "trail__");
        assert_eq!(sanitize_local_component("CON"), "_CON");
        assert_eq!(sanitize_local_component("con.txt"), "_con.txt");
        assert_eq!(sanitize_local_component("COM1"), "_COM1");
        assert_eq!(sanitize_local_component("COM0"), "COM0");
        assert_eq!(sanitize_local_component("LPT9.log"), "_LPT9.log");
        assert_eq!(sanitize_local_component("nul"), "_nul");

        // Long names keep their extension and fit the byte limit.
        let long = format!("{}.txt", "a".repeat(300));
        let fit = local_component_name(&long);
        assert_eq!(fit.len(), MAX_LOCAL_NAME_BYTES);
        assert!(fit.ends_with(".txt"));

        // Multibyte characters are never split.
        let unicode = format!("{}.txt", "é".repeat(200));
        let fit = local_component_name(&unicode);
        assert!(fit.len() <= MAX_LOCAL_NAME_BYTES);
        assert!(fit.ends_with(".txt"));
        assert!(std::str::from_utf8(fit.as_bytes()).is_ok());

        // Unique suffixes are added without exceeding the limit.
        let original = format!("{}.txt", "b".repeat(251));
        assert_eq!(original.len(), 255);
        let exists = |name: &str| name == original;
        let unique = unique_name(&original, false, &exists);
        assert_eq!(unique.len(), MAX_LOCAL_NAME_BYTES);
        assert!(unique.ends_with(" (1).txt"), "{unique}");
        let folder = "c".repeat(255);
        let folder_exists = |name: &str| name == folder;
        let unique_folder = unique_name(&folder, true, &folder_exists);
        assert_eq!(unique_folder.len(), MAX_LOCAL_NAME_BYTES);
        assert!(unique_folder.ends_with(" (1)"));

        // `fit_name` with an oversized name still preserves the extension.
        let fitted = fit_name(&"d".repeat(400), " (2)", ".json", 64);
        assert_eq!(fitted.len(), 64);
        assert!(fitted.ends_with(" (2).json"));
    }

    #[test]
    fn shared_storage_roots_are_distinct_from_system_protected_roots() {
        assert!(is_shared_storage_root("/sdcard"));
        assert!(is_shared_storage_root("/storage/emulated/0"));
        assert!(!is_shared_storage_root("/system"));
        assert!(!is_shared_storage_root("/sdcard/Download"));
    }

    #[test]
    fn shell_quoting_is_posix_safe() {
        assert_eq!(sh_quote("/sdcard/Download"), "'/sdcard/Download'");
        assert_eq!(sh_quote("a b"), "'a b'");
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
        assert_eq!(
            sh_quote("it's a 'test'|pipe.txt"),
            "'it'\\''s a '\\''test'\\''|pipe.txt'"
        );
        assert_eq!(sh_quote("$HOME; rm -rf /"), "'$HOME; rm -rf /'");
        assert_eq!(sh_quote("line1\nline2"), "'line1\nline2'");
        assert_eq!(sh_quote(""), "''");
    }

    #[test]
    fn human_bytes() {
        assert_eq!(format_bytes_human(512), "512 B");
        assert_eq!(format_bytes_human(1024), "1.0 KB");
        assert_eq!(format_bytes_human(2 * 1024 * 1024 + 1), "2.0 MB");
        assert_eq!(format_bytes_human(15 * 1024 * 1024), "15 MB");
    }
}
