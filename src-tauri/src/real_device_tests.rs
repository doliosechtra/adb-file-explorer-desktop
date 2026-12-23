//! Real-device smoke tests.
//!
//! These tests are `#[ignore]`d so `cargo test` never touches a device. Run
//! them explicitly with a connected Android device:
//!
//! ```text
//! cargo test --lib real_device -- --ignored --nocapture
//! ```
//!
//! The test only ever writes inside a unique `/sdcard/Download/afe_test_*`
//! folder and a unique local temp directory, and removes both when finished
//! (including on panic via the cleanup guard).

#![allow(clippy::cloned_ref_to_slice_refs)]

use crate::adb::Adb;
use crate::commands;
use crate::download::{self, DownloadOutcome};
use crate::models::*;
use crate::pathutil::join_remote_path;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Duration;
use uuid::Uuid;

struct Cleanup {
    adb: Adb,
    serial: String,
    remote: Option<String>,
    extra_remotes: Vec<String>,
    locals: Vec<PathBuf>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(remote) = &self.remote {
            let _ = commands::delete_items(&self.serial, &[remote.clone()]);
        }
        for extra in &self.extra_remotes {
            let script = format!("rm -f -- {}", crate::pathutil::sh_quote(extra));
            let _ = self.adb.shell(&self.serial, &script, Duration::from_secs(20), None);
        }
        for local in &self.locals {
            let _ = std::fs::remove_dir_all(local);
        }
    }
}

fn pick_device() -> (Adb, String) {
    let adb = Adb::locate().expect("adb executable must be available on PATH or via ADB_BIN");
    let devices = commands::list_devices().expect("list_devices should succeed");
    let device = devices
        .into_iter()
        .find(|device| device.state == "device")
        .expect("a connected Android device in state 'device' is required");
    (adb, device.serial)
}

#[test]
#[ignore = "requires a real Android device connected over adb; creates and removes /sdcard/Download/afe_test_*"]
fn real_device_end_to_end_smoke() {
    let (adb, serial) = pick_device();
    let uuid = Uuid::new_v4().simple().to_string();
    let suffix = &uuid[..10];
    let base_name = format!("afe_test_{suffix}");
    let base = format!("/sdcard/Download/{base_name}");
    let local_dir = std::env::temp_dir().join(format!("afe_dl_{suffix}"));
    let local_fixtures = std::env::temp_dir().join(format!("afe_fix_{suffix}"));
    let conc_dir = std::env::temp_dir().join(format!("afe_conc_{suffix}"));
    let cancel_dir = std::env::temp_dir().join(format!("afe_cancel_{suffix}"));

    let mut cleanup = Cleanup {
        adb: adb.clone(),
        serial: serial.clone(),
        remote: None,
        extra_remotes: Vec::new(),
        locals: vec![
            local_dir.clone(),
            local_fixtures.clone(),
            conc_dir.clone(),
            cancel_dir.clone(),
        ],
    };

    println!("smoke device: {serial}, base: {base}");

    // --- devices -----------------------------------------------------------
    let devices = commands::list_devices().expect("list_devices");
    let me = devices
        .iter()
        .find(|d| d.serial == serial)
        .expect("device present in listing");
    assert_eq!(me.state, "device");
    assert!(me.transport_id.is_some(), "transport_id expected");
    assert_eq!(me.is_network, serial.contains(':'));

    // --- create_folder + validation ---------------------------------------
    let created = commands::create_folder(&serial, "/sdcard/Download", &base_name)
        .expect("create base folder");
    cleanup.remote = Some(base.clone());
    assert_eq!(created.name, base_name);
    assert_eq!(created.path, base);
    assert_eq!(created.kind, FileKind::Folder);
    assert_eq!(created.size, 0);
    assert!(created.modified.is_some());

    let err = commands::create_folder(&serial, "/sdcard/Download", &base_name)
        .expect_err("creating an existing folder must fail");
    assert!(err.contains("already exists"), "{err}");
    assert!(commands::create_folder(&serial, "/sdcard/Download", "").is_err());
    assert!(commands::create_folder(&serial, "/sdcard/Download", "a/b").is_err());
    assert!(commands::create_folder(&serial, "/sdcard/Download", ".").is_err());
    assert!(commands::create_folder(&serial, "/sdcard/Download", "..").is_err());
    assert!(commands::create_folder(&serial, "/sdcard/Download", &"x".repeat(256)).is_err());
    assert!(commands::create_folder(&serial, "sdcard/Download", "relative").is_err());
    let err = commands::create_folder(&serial, &format!("{base}/no such parent"), "child")
        .expect_err("missing parent must fail");
    assert!(err.contains("does not exist") || err.contains("Could not create"), "{err}");

    // --- protected roots are refused for delete / cut / rename / write ----
    for protected in [
        "/",
        "/sdcard",
        "/storage",
        "/storage/emulated",
        "/storage/emulated/0",
        "/storage/self",
        "/storage/self/primary",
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
    ] {
        let err = commands::delete_items(&serial, &[protected.to_string()])
            .expect_err("protected delete must fail");
        assert!(err.contains("protected"), "{protected}: {err}");
        let err = commands::paste_items(&serial, &[protected.to_string()], &base, true)
            .expect_err("protected cut must fail");
        assert!(err.contains("protected"), "{protected}: {err}");
        let err = commands::rename_item(&serial, protected, "renamed")
            .expect_err("protected rename must fail");
        assert!(err.contains("protected"), "{protected}: {err}");
    }
    assert!(commands::write_text_file(&serial, "/sdcard", "nope").is_err());
    assert!(commands::write_text_file(&serial, "/", "nope").is_err());
    // A batch containing one protected path must be rejected before any deletion.
    let err = commands::delete_items(&serial, &[base.clone(), "/sdcard".to_string()])
        .expect_err("mixed batch with protected path must fail");
    assert!(err.contains("protected"), "{err}");
    assert!(
        commands::get_item_details(&serial, &base).is_ok(),
        "base must still exist because validation happens before deletion"
    );
    // Traversal back to a protected root is normalised before validation.
    let traversal = format!("{base}/../../..");
    let err = commands::delete_items(&serial, &[traversal]).expect_err("traversal to / must fail");
    assert!(err.contains("protected"), "{err}");

    // --- create fixtures ---------------------------------------------------
    let sub = commands::create_folder(&serial, &base, "sub folder").expect("sub folder");
    let inner = commands::create_folder(&serial, &sub.path, "inner 'quoted'").expect("inner");
    let empty_dir = commands::create_folder(&serial, &base, "empty dir").expect("empty dir");
    let bin_dir = commands::create_folder(&serial, &base, "bin d'ir").expect("bin dir");
    assert_eq!(sub.kind, FileKind::Folder);
    assert_eq!(inner.kind, FileKind::Folder);
    assert_eq!(empty_dir.path, format!("{base}/empty dir"));
    assert_eq!(bin_dir.path, format!("{base}/bin d'ir"));

    // --- text editor round trip -------------------------------------------
    let text_content = "Hello world\nIt's a 'test' with \"double quotes\" and ünïcödé 😀\n$HOME `cmd` \\backslash | pipe & semi;\nTabs\tand trailing spaces   \n".to_string();
    let notes_path = format!("{base}/notes.txt");
    let notes = commands::write_text_file(&serial, &notes_path, &text_content).expect("write text");
    assert_eq!(notes.name, "notes.txt");
    assert_eq!(notes.path, notes_path);
    assert_eq!(notes.kind, FileKind::File);
    assert_eq!(notes.size, text_content.len() as u64);
    assert!(notes.modified.is_some());

    let read = commands::read_text_file(&serial, &notes_path).expect("read text");
    assert_eq!(read.content, text_content);
    assert_eq!(read.size, text_content.len() as u64);
    assert_eq!(read.modified, notes.modified);

    // Overwrite existing file.
    let updated_content = "updated content\nsecond line\n".to_string();
    let updated = commands::write_text_file(&serial, &notes_path, &updated_content).expect("overwrite");
    assert_eq!(updated.size, updated_content.len() as u64);
    assert_eq!(commands::read_text_file(&serial, &notes_path).unwrap().content, updated_content);
    let notes = updated;

    // Empty file.
    let empty_file_path = format!("{base}/empty.txt");
    commands::write_text_file(&serial, &empty_file_path, "").expect("write empty");
    let empty_read = commands::read_text_file(&serial, &empty_file_path).expect("read empty");
    assert_eq!(empty_read.content, "");
    assert_eq!(empty_read.size, 0);

    // Nested file inside a folder with spaces and apostrophes.
    let nested_path = format!("{}/nested.txt", inner.path);
    commands::write_text_file(&serial, &nested_path, "nested content\n").expect("write nested");
    assert_eq!(
        commands::read_text_file(&serial, &nested_path).unwrap().content,
        "nested content\n"
    );

    // Reading a folder or missing file is a friendly error.
    let err = commands::read_text_file(&serial, &sub.path).expect_err("folder read must fail");
    assert!(err.contains("folder"), "{err}");
    let err = commands::read_text_file(&serial, &format!("{base}/nope.txt")).expect_err("missing read");
    assert!(err.contains("not found") || err.contains("File not found"), "{err}");
    // Writing into a folder path must not push the file inside that folder.
    let err = commands::write_text_file(&serial, &sub.path, "oops").expect_err("folder write must fail");
    assert!(err.contains("folder"), "{err}");
    assert!(commands::list_directory(&serial, &sub.path)
        .unwrap()
        .entries
        .iter()
        .all(|entry| !entry.name.starts_with("adb-file-explorer-edit-")
            && !entry.name.starts_with(".afe-edit-")));

    // Special files are rejected before any unbounded read/write.
    let special_start = std::time::Instant::now();
    let err = commands::read_text_file(&serial, "/dev/zero").expect_err("device node read must fail");
    assert!(err.contains("not a regular file") && err.contains("character device"), "{err}");
    println!("read /dev/zero rejected: {err}");
    assert!(
        special_start.elapsed() < Duration::from_secs(5),
        "reading /dev/zero must fail fast, not buffer forever"
    );
    let err = commands::read_text_file(&serial, "/dev/null").expect_err("null read must fail");
    assert!(err.contains("not a regular file"), "{err}");
    let err = commands::read_text_file(&serial, "/proc/1/mem").expect_err("/proc/1/mem read must fail");
    assert!(
        err.contains("Permission denied")
            || err.contains("not a regular file")
            || err.contains("Could not read"),
        "{err}"
    );
    assert!(err.starts_with("Permission denied") || err.contains("Permission denied"), "{err}");
    println!("read /proc/1/mem rejected: {err}");

    let err = commands::write_text_file(&serial, "/dev/zero", "nope").expect_err("device node write must fail");
    assert!(err.contains("not a regular file"), "{err}");
    let err = commands::write_text_file(&serial, "/dev/null", "nope").expect_err("null write must fail");
    assert!(err.contains("not a regular file"), "{err}");
    let err = commands::write_text_file(&serial, "/proc/1/mem", "nope").expect_err("proc mem write must fail");
    assert!(
        err.contains("not a regular file") || err.contains("Could not save"),
        "{err}"
    );

    // Creating entries at/inside protected roots is refused consistently.
    let err = commands::create_folder(&serial, "/", "etc").expect_err("protected root create must fail");
    assert!(err.contains("protected"), "{err}");
    let err = commands::create_folder(&serial, "/system", "afe_no").expect_err("protected system parent must fail");
    assert!(err.contains("protected"), "{err}");

    // --- local binary fixtures pushed to the device ------------------------
    std::fs::create_dir_all(&local_fixtures).unwrap();
    let bin_bytes: Vec<u8> = (0..300)
        .flat_map(|_| (0u8..=255).collect::<Vec<u8>>())
        .collect();
    let bin_local = local_fixtures.join("all bytes source.bin");
    std::fs::write(&bin_local, &bin_bytes).unwrap();
    let remote_bin = join_remote_path(&bin_dir.path, "all bytes' file.bin");
    let pushed = adb
        .push(&serial, &bin_local, &remote_bin, Duration::from_secs(60))
        .expect("adb push binary");
    assert!(pushed.success(), "push failed: stderr={}", pushed.stderr);

    // Binary file with NUL bytes is rejected by the text reader.
    let err = commands::read_text_file(&serial, &remote_bin).expect_err("binary read must fail");
    assert!(err.contains("not a text file"), "{err}");

    // Invalid UTF-8 without NUL bytes is rejected as well.
    let invalid_utf8_local = local_fixtures.join("invalid-utf8.txt");
    std::fs::write(&invalid_utf8_local, [0x80u8, 0xFF, 0xFE, 0x41]).unwrap();
    let invalid_utf8_remote = format!("{base}/invalid-utf8.txt");
    assert!(adb
        .push(&serial, &invalid_utf8_local, &invalid_utf8_remote, Duration::from_secs(30))
        .unwrap()
        .success());
    let err = commands::read_text_file(&serial, &invalid_utf8_remote).expect_err("invalid utf8 must fail");
    assert!(err.contains("not a text file"), "{err}");

    // Too large for the editor (> 2 MiB) -> friendly error mentioning Download.
    let big_local = local_fixtures.join("too-big.txt");
    std::fs::write(&big_local, vec![b'a'; (commands::MAX_EDITABLE_BYTES + 1) as usize]).unwrap();
    let too_big_remote = format!("{base}/too-big.txt");
    assert!(adb
        .push(&serial, &big_local, &too_big_remote, Duration::from_secs(60))
        .unwrap()
        .success());
    let err = commands::read_text_file(&serial, &too_big_remote).expect_err("too large read must fail");
    assert!(err.contains("too large") && err.contains("Download"), "{err}");
    let too_big_content = "b".repeat((commands::MAX_EDITABLE_BYTES + 1) as usize);
    let err = commands::write_text_file(&serial, &format!("{base}/new-too-big.txt"), &too_big_content)
        .expect_err("too large write must fail");
    assert!(err.contains("too large"), "{err}");
    assert!(commands::get_item_details(&serial, &format!("{base}/new-too-big.txt")).is_err());

    // --- listing -----------------------------------------------------------
    let listing = commands::list_directory(&serial, &base).expect("list base");
    assert_eq!(listing.device, serial);
    assert_eq!(listing.path, base);
    assert_eq!(listing.parent.as_deref(), Some("/sdcard/Download"));
    let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
    for expected in [
        "sub folder",
        "bin d'ir",
        "notes.txt",
        "empty.txt",
        "invalid-utf8.txt",
        "too-big.txt",
        "empty dir",
    ] {
        assert!(names.contains(&expected), "missing {expected:?} in {names:?}");
    }

    let sub_entry = listing
        .entries
        .iter()
        .find(|e| e.name == "sub folder")
        .unwrap();
    assert_eq!(sub_entry.kind, FileKind::Folder);
    assert_eq!(sub_entry.size, 0);
    assert_eq!(sub_entry.path, sub.path);
    assert!(sub_entry.modified.is_some());

    let file_entry = listing
        .entries
        .iter()
        .find(|e| e.name == "notes.txt")
        .unwrap();
    assert_eq!(file_entry.kind, FileKind::File);
    assert_eq!(file_entry.size, notes.size);
    assert_eq!(file_entry.path, notes_path);

    // The pushed binary inside the apostrophe folder is listed with its size.
    let bin_listing = commands::list_directory(&serial, &bin_dir.path).expect("list bin dir");
    let bin_entry = bin_listing
        .entries
        .iter()
        .find(|e| e.name == "all bytes' file.bin")
        .expect("binary entry listed");
    assert_eq!(bin_entry.kind, FileKind::File);
    assert_eq!(bin_entry.size, bin_bytes.len() as u64);
    assert_eq!(bin_entry.path, remote_bin);

    // Normalisation: duplicate slashes, `.` and a trailing slash.
    let weird_path = format!("//sdcard//Download/{base_name}/./sub folder/");
    let sub_listing = commands::list_directory(&serial, &weird_path).expect("list normalised");
    assert_eq!(sub_listing.path, sub.path);
    assert_eq!(sub_listing.parent.as_deref(), Some(base.as_str()));
    assert!(sub_listing
        .entries
        .iter()
        .any(|e| e.name == "inner 'quoted'" && e.kind == FileKind::Folder));
    let inner_listing = commands::list_directory(&serial, &inner.path).expect("list inner");
    assert!(inner_listing
        .entries
        .iter()
        .any(|e| e.name == "nested.txt" && e.kind == FileKind::File));

    let empty_listing = commands::list_directory(&serial, &empty_dir.path).expect("list empty dir");
    assert!(empty_listing.entries.is_empty());

    // Root listing: symlinked /sdcard reports as a folder, unreadable entries are skipped.
    let root_listing = commands::list_directory(&serial, "/").expect("list root");
    assert_eq!(root_listing.path, "/");
    assert_eq!(root_listing.parent, None);
    let sdcard_entry = root_listing
        .entries
        .iter()
        .find(|e| e.name == "sdcard")
        .expect("/sdcard in root listing");
    assert_eq!(sdcard_entry.kind, FileKind::Folder);
    assert_eq!(sdcard_entry.size, 0);
    assert_eq!(sdcard_entry.path, "/sdcard");

    // Listing errors.
    let err = commands::list_directory(&serial, &format!("{base}/does not exist"))
        .expect_err("missing folder listing must fail");
    assert!(err.contains("does not exist") || err.contains("Cannot open"), "{err}");
    let err = commands::list_directory(&serial, &notes_path).expect_err("file listing must fail");
    assert!(err.contains("not a folder") || err.contains("Cannot open"), "{err}");
    assert!(commands::list_directory(&serial, "").is_err());

    // --- paste: copy files and folders with conflict auto-rename ----------
    let src_folder = commands::create_folder(&serial, &base, "it's a folder").expect("apostrophe folder");
    commands::write_text_file(&serial, &format!("{}/inside.txt", src_folder.path), "inside\n").unwrap();

    let copied = commands::paste_items(&serial, &[src_folder.path.clone()], &base, false).expect("copy folder");
    assert_eq!(copied.new_paths, vec![format!("{base}/it's a folder (1)")]);
    assert_eq!(
        commands::read_text_file(&serial, &format!("{base}/it's a folder (1)/inside.txt"))
            .expect("copied file readable")
            .content,
        "inside\n"
    );
    let copied_again = commands::paste_items(&serial, &[src_folder.path.clone()], &base, false).expect("copy folder again");
    assert_eq!(copied_again.new_paths, vec![format!("{base}/it's a folder (2)")]);
    // Original untouched.
    assert_eq!(
        commands::read_text_file(&serial, &format!("{}/inside.txt", src_folder.path)).unwrap().content,
        "inside\n"
    );

    // File conflicts keep the last extension.
    let p1 = commands::paste_items(&serial, &[notes_path.clone()], &base, false).expect("copy file 1");
    assert_eq!(p1.new_paths, vec![format!("{base}/notes (1).txt")]);
    let p2 = commands::paste_items(&serial, &[notes_path.clone()], &base, false).expect("copy file 2");
    assert_eq!(p2.new_paths, vec![format!("{base}/notes (2).txt")]);
    assert_eq!(
        commands::read_text_file(&serial, &p1.new_paths[0]).unwrap().content,
        updated_content
    );

    // Dotfiles and multi-dot names.
    let dot_path = format!("{base}/.bashrc");
    commands::write_text_file(&serial, &dot_path, "export X=1\n").unwrap();
    let dot_copy = commands::paste_items(&serial, &[dot_path.clone()], &base, false).expect("copy dotfile");
    assert_eq!(dot_copy.new_paths, vec![format!("{base}/.bashrc (1)")]);
    let tgz_path = format!("{base}/archive.tar.gz");
    commands::write_text_file(&serial, &tgz_path, "tar\n").unwrap();
    let tgz_copy = commands::paste_items(&serial, &[tgz_path.clone()], &base, false).expect("copy tgz");
    assert_eq!(tgz_copy.new_paths, vec![format!("{base}/archive.tar (1).gz")]);

    // Folders with dots do not get an extension-style suffix.
    let dotted_folder = commands::create_folder(&serial, &base, "my.folder").unwrap();
    let dotted_copy = commands::paste_items(&serial, &[dotted_folder.path.clone()], &base, false).expect("copy dotted folder");
    assert_eq!(dotted_copy.new_paths, vec![format!("{base}/my.folder (1)")]);

    // Multiple sources in one call keep source order.
    let batch = commands::paste_items(
        &serial,
        &[src_folder.path.clone(), notes_path.clone()],
        &sub.path,
        false,
    )
    .expect("batch copy");
    assert_eq!(
        batch.new_paths,
        vec![format!("{}/it's a folder", sub.path), format!("{}/notes.txt", sub.path)]
    );
    let batch_again = commands::paste_items(
        &serial,
        &[src_folder.path.clone(), notes_path.clone()],
        &sub.path,
        false,
    )
    .expect("batch copy again");
    assert_eq!(
        batch_again.new_paths,
        vec![
            format!("{}/it's a folder (1)", sub.path),
            format!("{}/notes (1).txt", sub.path)
        ]
    );

    // --- paste: cut (move) -------------------------------------------------
    let cut_dir = commands::create_folder(&serial, &base, "cut me").expect("cut folder");
    commands::write_text_file(&serial, &format!("{}/file.txt", cut_dir.path), "cut content\n").unwrap();
    let moved = commands::paste_items(&serial, &[cut_dir.path.clone()], &sub.path, true).expect("cut folder");
    assert_eq!(moved.new_paths, vec![format!("{}/cut me", sub.path)]);
    assert!(commands::get_item_details(&serial, &cut_dir.path).is_err(), "source must be gone after cut");
    assert_eq!(
        commands::read_text_file(&serial, &format!("{}/cut me/file.txt", sub.path)).unwrap().content,
        "cut content\n"
    );

    // Cut into the same parent is rejected.
    let err = commands::paste_items(&serial, &[format!("{}/cut me", sub.path)], &sub.path, true)
        .expect_err("cut into same parent must fail");
    assert!(err.contains("already in"), "{err}");

    // Copy / cut into itself or a descendant is rejected.
    let err = commands::paste_items(&serial, &[src_folder.path.clone()], &src_folder.path, false)
        .expect_err("copy into itself must fail");
    assert!(err.contains("into itself") || err.contains("subfolder"), "{err}");
    let err = commands::paste_items(
        &serial,
        &[src_folder.path.clone()],
        &format!("{}/nested dest", src_folder.path),
        false,
    )
    .expect_err("copy into descendant must fail");
    assert!(err.contains("into itself") || err.contains("subfolder"), "{err}");
    let err = commands::paste_items(
        &serial,
        &[format!("{}/cut me", sub.path)],
        &format!("{}/cut me/inner dest", sub.path),
        true,
    )
    .expect_err("cut into descendant must fail");
    assert!(err.contains("into itself") || err.contains("subfolder"), "{err}");

    // Symlink aliases (/sdcard <-> /storage/emulated/0) must not bypass guards.
    let alias_base = format!("/storage/emulated/0/Download/{base_name}");
    let alias_src = format!("{base}/alias src");
    commands::create_folder(&serial, &base, "alias src").expect("alias src folder");
    commands::write_text_file(&serial, &format!("{alias_src}/inside.txt"), "alias content\n").unwrap();
    commands::create_folder(&serial, &alias_src, "sub").expect("alias src sub");
    let err = commands::paste_items(
        &serial,
        &[alias_src.clone()],
        &format!("{alias_base}/alias src/sub"),
        false,
    )
    .expect_err("alias copy into descendant must fail");
    assert!(err.contains("into itself") || err.contains("subfolder"), "{err}");
    assert!(
        commands::list_directory(&serial, &format!("{alias_src}/sub"))
            .unwrap()
            .entries
            .iter()
            .all(|entry| entry.name != "alias src"),
        "rejected alias copy must not recurse into itself"
    );
    let cut_alias_path = format!("{base}/cut alias.txt");
    commands::write_text_file(&serial, &cut_alias_path, "cut alias\n").unwrap();
    let err = commands::paste_items(&serial, &[cut_alias_path.clone()], &alias_base, true)
        .expect_err("alias cut into same parent must fail");
    assert!(err.contains("already in"), "{err}");
    assert_eq!(
        commands::read_text_file(&serial, &cut_alias_path).unwrap().content,
        "cut alias\n"
    );
    // A folder and one of its children in the same batch are rejected before
    // any mutation, so a cut can never partially move.
    let batch_dest = format!("{base}/empty renamed");
    let err = commands::paste_items(
        &serial,
        &[alias_src.clone(), format!("{alias_src}/inside.txt")],
        &batch_dest,
        true,
    )
    .expect_err("nested batch cut must fail");
    assert!(err.contains("at the same time"), "{err}");
    assert!(
        commands::read_text_file(&serial, &format!("{alias_src}/inside.txt")).is_ok(),
        "rejected nested cut must leave the source intact"
    );
    let err = commands::paste_items(
        &serial,
        &[format!("{alias_src}/inside.txt"), alias_src.clone()],
        &batch_dest,
        false,
    )
    .expect_err("nested batch copy must fail regardless of order");
    assert!(err.contains("at the same time"), "{err}");

    // Paste error cases.
    let err = commands::paste_items(&serial, &[format!("{base}/missing source")], &base, false)
        .expect_err("missing source must fail");
    assert!(err.contains("no longer exists"), "{err}");
    let err = commands::paste_items(&serial, &[notes_path.clone()], &format!("{base}/missing dest"), false)
        .expect_err("missing dest must fail");
    assert!(err.contains("does not exist"), "{err}");
    let err = commands::paste_items(&serial, &[src_folder.path.clone()], &notes_path, false)
        .expect_err("file dest must fail");
    assert!(err.contains("not a folder"), "{err}");
    assert!(commands::paste_items(&serial, &[], &base, false).unwrap().new_paths.is_empty());

    // A copy/move rejected by the device surfaces a clear per-item error and
    // leaves the source untouched (/system is a read-only mount).
    let err = commands::paste_items(&serial, &[notes_path.clone()], "/system", false)
        .expect_err("copy into read-only /system must fail");
    assert!(
        err.contains("Could not copy") && err.to_lowercase().contains("read-only"),
        "{err}"
    );
    let err = commands::paste_items(&serial, &[notes_path.clone()], "/system", true)
        .expect_err("move into read-only /system must fail");
    assert!(
        err.contains("Could not move") && err.to_lowercase().contains("read-only"),
        "{err}"
    );
    assert_eq!(
        commands::read_text_file(&serial, &notes_path).unwrap().content,
        updated_content,
        "source must be unchanged after a failed move"
    );

    // --- rename ------------------------------------------------------------
    let renamed = commands::rename_item(&serial, &notes_path, "renamed notes.txt").expect("rename file");
    assert_eq!(renamed.name, "renamed notes.txt");
    assert_eq!(renamed.path, format!("{base}/renamed notes.txt"));
    assert_eq!(renamed.kind, FileKind::File);
    assert_eq!(renamed.size, notes.size);
    assert_eq!(renamed.modified, notes.modified);
    assert!(commands::get_item_details(&serial, &notes_path).is_err());
    assert_eq!(
        commands::read_text_file(&serial, &renamed.path).unwrap().content,
        updated_content
    );
    // No-op rename returns the entry.
    let same = commands::rename_item(&serial, &renamed.path, "renamed notes.txt").expect("noop rename");
    assert_eq!(same.path, renamed.path);
    // Case-only rename works on both case-sensitive and case-insensitive storage.
    let upper = commands::rename_item(&serial, &p1.new_paths[0], "NOTES (1).TXT").expect("case-only rename");
    assert_eq!(upper.path, format!("{base}/NOTES (1).TXT"));
    assert_eq!(upper.kind, FileKind::File);
    assert_eq!(
        commands::read_text_file(&serial, &upper.path).unwrap().content,
        updated_content
    );
    // Existing target is rejected.
    let err = commands::rename_item(&serial, &renamed.path, "sub folder").expect_err("rename conflict");
    assert!(err.contains("already exists"), "{err}");
    // Invalid names / missing sources.
    assert!(commands::rename_item(&serial, &renamed.path, "bad/name").is_err());
    assert!(commands::rename_item(&serial, &renamed.path, "").is_err());
    assert!(commands::rename_item(&serial, &format!("{base}/missing item"), "new name").is_err());
    // Folder rename.
    let renamed_empty = commands::rename_item(&serial, &empty_dir.path, "empty renamed").expect("rename folder");
    assert_eq!(renamed_empty.kind, FileKind::Folder);
    assert_eq!(renamed_empty.size, 0);
    assert_eq!(renamed_empty.path, format!("{base}/empty renamed"));

    // --- item details ------------------------------------------------------
    let details = commands::get_item_details(&serial, &sub.path).expect("folder details");
    assert_eq!(details.path, sub.path);
    assert_eq!(details.name, "sub folder");
    assert_eq!(details.kind, FileKind::Folder);
    assert!(details.size > 0, "recursive folder size expected");
    assert!(details.modified.is_some());
    assert_eq!(details.permissions.len(), 9, "{}", details.permissions);
    assert!(details.permissions.starts_with("rwx") || details.permissions.starts_with("rw-"), "{}", details.permissions);
    assert!(!details.owner.is_empty());
    assert!(!details.group.is_empty());
    let file_count = details.file_count.expect("fileCount for folder");
    let folder_count = details.folder_count.expect("folderCount for folder");
    assert_eq!(file_count, 6, "files in sub folder: {details:?}");
    assert_eq!(folder_count, 4, "subfolders in sub folder: {details:?}");

    let file_details = commands::get_item_details(&serial, &renamed.path).expect("file details");
    assert_eq!(file_details.kind, FileKind::File);
    assert_eq!(file_details.name, "renamed notes.txt");
    assert_eq!(file_details.size, updated_content.len() as u64);
    assert_eq!(file_details.file_count, None);
    assert_eq!(file_details.folder_count, None);
    assert_eq!(file_details.permissions.len(), 9);
    assert!(!file_details.owner.is_empty());
    assert!(commands::get_item_details(&serial, &format!("{base}/missing")).is_err());

    // Folder names containing the old `@@AFE@@` marker (and section-marker
    // lookalikes) must not shift the summary fields.
    let marker_dir =
        commands::create_folder(&serial, &base, "marker @@AFE@@ AFE_SEC_FILES").expect("marker folder");
    commands::write_text_file(
        &serial,
        &format!("{}/inside.txt", marker_dir.path),
        "marker content\n",
    )
    .unwrap();
    let marker_details =
        commands::get_item_details(&serial, &marker_dir.path).expect("marker folder details");
    assert_eq!(marker_details.kind, FileKind::Folder);
    assert_eq!(marker_details.file_count, Some(1), "{marker_details:?}");
    assert_eq!(marker_details.folder_count, Some(0), "{marker_details:?}");
    assert!(marker_details.size > 0, "{marker_details:?}");

    // --- symlinked top-level folder: sizes/counts follow the link ----------
    let link = format!("/data/local/tmp/afe_link_{suffix}");
    cleanup.extra_remotes.push(link.clone());
    let link_script = format!(
        "ln -s -- {} {}",
        crate::pathutil::sh_quote(&base),
        crate::pathutil::sh_quote(&link)
    );
    let link_out = adb
        .shell(&serial, &link_script, Duration::from_secs(20), None)
        .expect("create symlink");
    assert!(link_out.success(), "symlink creation failed: {}", link_out.stderr);
    let link_details = commands::get_item_details(&serial, &link).expect("details through symlink");
    assert_eq!(link_details.kind, FileKind::Folder);
    assert!(
        link_details.size >= details.size,
        "folder size through a symlink must follow the target: {}",
        link_details.size
    );
    assert!(
        link_details.file_count.unwrap_or(0) >= 20,
        "file count through a symlink: {link_details:?}"
    );
    assert!(
        link_details.folder_count.unwrap_or(0) >= 12,
        "folder count through a symlink: {link_details:?}"
    );
    let link_sizes = commands::get_folder_sizes(&serial, &[link.clone()]).expect("sizes through symlink");
    assert!(
        link_sizes.get(&link).copied().unwrap_or(0) >= details.size,
        "du through a symlink must follow the target: {link_sizes:?}"
    );
    let link_rm = adb
        .shell(
            &serial,
            &format!("rm -f -- {}", crate::pathutil::sh_quote(&link)),
            Duration::from_secs(20),
            None,
        )
        .expect("remove symlink");
    assert!(link_rm.success());

    // Renaming a dangling symlink must succeed and still return an entry
    // (post-mv stat falls back to lstat instead of reporting failure).
    let dangling = format!("/data/local/tmp/afe_dangle_{suffix}");
    let dangling_renamed = format!("/data/local/tmp/afe_dangle_renamed_{suffix}");
    cleanup.extra_remotes.push(dangling.clone());
    cleanup.extra_remotes.push(dangling_renamed.clone());
    let dangling_script = format!(
        "ln -s -- {} {}",
        crate::pathutil::sh_quote("/nonexistent_afe_target"),
        crate::pathutil::sh_quote(&dangling)
    );
    let dangling_out = adb
        .shell(&serial, &dangling_script, Duration::from_secs(20), None)
        .expect("create dangling symlink");
    assert!(dangling_out.success(), "dangling symlink failed: {}", dangling_out.stderr);
    let renamed_link = commands::rename_item(
        &serial,
        &dangling,
        &format!("afe_dangle_renamed_{suffix}"),
    )
    .expect("renaming a dangling symlink must succeed");
    assert_eq!(renamed_link.path, dangling_renamed);
    assert_eq!(renamed_link.kind, FileKind::File);
    let still_link = adb
        .shell(
            &serial,
            &format!("test -L {}", crate::pathutil::sh_quote(&dangling_renamed)),
            Duration::from_secs(20),
            None,
        )
        .expect("check renamed symlink");
    assert!(still_link.success(), "renamed dangling symlink should still be a symlink");
    let cleanup_link = adb
        .shell(
            &serial,
            &format!("rm -f -- {}", crate::pathutil::sh_quote(&dangling_renamed)),
            Duration::from_secs(20),
            None,
        )
        .expect("remove renamed dangling symlink");
    assert!(cleanup_link.success());

    // --- folder sizes ------------------------------------------------------
    let missing_size_path = format!("{base}/missing size folder");
    let sub_slash = format!("{}/", sub.path);
    let sizes = commands::get_folder_sizes(
        &serial,
        &[
            "/sdcard".to_string(),
            base.clone(),
            sub.path.clone(),
            sub_slash.clone(),
            missing_size_path.clone(),
            renamed.path.clone(),
        ],
    )
    .expect("folder sizes never fail");
    // `/sdcard` is a symlink: `du -H` must report the target volume, not 21 bytes.
    assert!(
        sizes.get("/sdcard").copied().unwrap_or(0) > sizes.get(&base).copied().unwrap_or(u64::MAX),
        "/sdcard size should cover the whole volume: {sizes:?}"
    );
    assert!(
        sizes.get(&base).copied().unwrap_or(0) > bin_bytes.len() as u64,
        "base size should include the binary: {sizes:?}"
    );
    // Keys are the original input strings (both spellings map to one query).
    assert!(
        sizes.get(&sub.path).copied().unwrap_or(0) >= details.size,
        "sub folder size should at least match its du total: {sizes:?}"
    );
    assert_eq!(
        sizes.get(&sub.path),
        sizes.get(&sub_slash),
        "both original input spellings must be keyed: {sizes:?}"
    );
    assert!(!sizes.contains_key(&missing_size_path), "{sizes:?}");
    assert_eq!(
        sizes.get(&renamed.path).copied(),
        Some(updated_content.len() as u64),
        "{sizes:?}"
    );
    assert!(commands::get_folder_sizes(&serial, &[]).unwrap().is_empty());

    // --- storage info ------------------------------------------------------
    let storage = commands::get_storage_info(&serial).expect("storage info");
    assert!(storage.total_bytes > 0);
    assert!(storage.used_bytes > 0);
    assert!(storage.available_bytes > 0);
    assert!(storage.total_bytes >= storage.used_bytes);
    assert!(storage.total_bytes >= storage.available_bytes);
    println!(
        "storage: total={} used={} available={}",
        storage.total_bytes, storage.used_bytes, storage.available_bytes
    );

    // --- download engine against the real device ---------------------------
    println!("downloading to {}", local_dir.display());
    // A pre-existing `<name>.part` file must never be truncated or renamed.
    std::fs::create_dir_all(&local_dir).unwrap();
    let preexisting_part = local_dir.join("renamed notes.txt.part");
    std::fs::write(&preexisting_part, b"pre-existing partial data").unwrap();
    let cancel = AtomicBool::new(false);
    let mut events: Vec<DownloadProgress> = Vec::new();
    let download_paths = vec![
        sub.path.clone(),
        remote_bin.clone(),
        renamed.path.clone(),
        format!("{base}/empty renamed"),
    ];
    let outcome = {
        let mut emit = |progress: DownloadProgress| events.push(progress);
        download::run_download(
            &adb,
            &serial,
            &download_paths,
            &local_dir,
            "smoke-job",
            &cancel,
            &mut emit,
        )
    };
    assert_eq!(outcome, DownloadOutcome::Completed, "events: {events:#?}");
    assert_eq!(events.first().unwrap().status, DownloadStatus::Preparing);
    assert_eq!(events.first().unwrap().total_bytes, 0);
    let terminal = events.last().unwrap();
    assert_eq!(terminal.status, DownloadStatus::Completed);
    assert_eq!(terminal.job_id, "smoke-job");
    assert_eq!(terminal.error, None);
    assert_eq!(terminal.speed_bps, 0.0);
    assert_eq!(terminal.files_done, terminal.files_total);
    assert_eq!(terminal.bytes_downloaded, terminal.total_bytes);
    assert_eq!(terminal.files_total, 8, "{terminal:?}");
    assert!(terminal.total_bytes >= bin_bytes.len() as u64);
    assert!(terminal.average_speed_bps > 0.0);
    for event in &events {
        assert!(event.bytes_downloaded <= event.total_bytes);
        if event.status != DownloadStatus::Downloading {
            assert_eq!(event.speed_bps, 0.0);
        }
    }

    // Byte-for-byte checks.
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/notes.txt")).unwrap(),
        updated_content.as_bytes()
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/notes (1).txt")).unwrap(),
        updated_content.as_bytes()
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/it's a folder/inside.txt")).unwrap(),
        b"inside\n"
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/it's a folder (1)/inside.txt")).unwrap(),
        b"inside\n"
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/cut me/file.txt")).unwrap(),
        b"cut content\n"
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/inner 'quoted'/nested.txt")).unwrap(),
        b"nested content\n"
    );
    assert_eq!(std::fs::read(local_dir.join("all bytes' file.bin")).unwrap(), bin_bytes);
    assert_eq!(
        std::fs::read(local_dir.join("renamed notes.txt")).unwrap(),
        updated_content.as_bytes()
    );
    assert!(local_dir.join("empty renamed").is_dir());
    assert!(!local_dir.join("all bytes' file.bin.part").exists());
    assert_eq!(
        std::fs::read(&preexisting_part).unwrap(),
        b"pre-existing partial data",
        "pre-existing .part file must be untouched"
    );

    // Check that no `.afe-*` temp files remain anywhere in the destination and
    // that the only `.part` file is the pre-existing one we created.
    fn find_parts(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    find_parts(&path, out);
                } else if path.to_string_lossy().ends_with(".part") {
                    out.push(path);
                }
            }
        }
    }
    fn find_afe_temps(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    find_afe_temps(&path, out);
                } else if entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".afe-")
                {
                    out.push(path);
                }
            }
        }
    }
    let mut parts = Vec::new();
    find_parts(&local_dir, &mut parts);
    assert_eq!(parts, vec![preexisting_part.clone()], "unexpected .part files: {parts:?}");
    let mut temps = Vec::new();
    find_afe_temps(&local_dir, &mut temps);
    assert!(temps.is_empty(), "leftover temp files: {temps:?}");

    // A second download into the same local folder must auto-rename instead of overwriting.
    let mut events2: Vec<DownloadProgress> = Vec::new();
    let outcome2 = {
        let mut emit = |progress: DownloadProgress| events2.push(progress);
        download::run_download(
            &adb,
            &serial,
            &download_paths,
            &local_dir,
            "smoke-job-2",
            &cancel,
            &mut emit,
        )
    };
    assert_eq!(outcome2, DownloadOutcome::Completed, "events2: {events2:#?}");
    assert_eq!(
        std::fs::read(local_dir.join("sub folder (1)/inner 'quoted'/nested.txt")).unwrap(),
        b"nested content\n"
    );
    assert_eq!(
        std::fs::read(local_dir.join("all bytes' file (1).bin")).unwrap(),
        bin_bytes
    );
    assert!(local_dir.join("empty renamed (1)").is_dir());
    assert_eq!(
        std::fs::read(local_dir.join("renamed notes (1).txt")).unwrap(),
        updated_content.as_bytes()
    );
    assert_eq!(
        std::fs::read(local_dir.join("sub folder/inner 'quoted'/nested.txt")).unwrap(),
        b"nested content\n",
        "first download untouched"
    );
    assert_eq!(
        std::fs::read(&preexisting_part).unwrap(),
        b"pre-existing partial data",
        "pre-existing .part file must still be untouched"
    );

    // Two concurrent jobs into the same destination must not collide or corrupt.
    std::fs::create_dir_all(&conc_dir).unwrap();
    let shared_state = download::DownloadState::default();
    let mut handles = Vec::new();
    for job in ["conc-a", "conc-b"] {
        let adb_t = adb.clone();
        let serial_t = serial.clone();
        let dest_t = conc_dir.clone();
        let state_t = shared_state.clone();
        let paths_t = vec![remote_bin.clone(), renamed.path.clone()];
        handles.push(std::thread::spawn(move || {
            let cancel_t = AtomicBool::new(false);
            let mut events: Vec<DownloadProgress> = Vec::new();
            let outcome = {
                let mut emit = |progress: DownloadProgress| events.push(progress);
                download::run_download_with_state(
                    &adb_t,
                    &serial_t,
                    &paths_t,
                    &dest_t,
                    job,
                    &cancel_t,
                    &state_t,
                    &mut emit,
                )
            };
            (outcome, events)
        }));
    }
    for handle in handles {
        let (outcome, events) = handle.join().expect("concurrent worker");
        assert_eq!(outcome, DownloadOutcome::Completed, "events: {events:#?}");
    }
    let mut seen_bin = 0;
    let mut seen_notes = 0;
    for entry in std::fs::read_dir(&conc_dir).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        let bytes = std::fs::read(entry.path()).unwrap();
        if name == "all bytes' file.bin" || name == "all bytes' file (1).bin" {
            assert_eq!(bytes, bin_bytes, "{name}");
            seen_bin += 1;
        } else if name == "renamed notes.txt" || name == "renamed notes (1).txt" {
            assert_eq!(bytes, updated_content.as_bytes(), "{name}");
            seen_notes += 1;
        } else {
            panic!("unexpected file from concurrent jobs: {name}");
        }
    }
    assert_eq!(seen_bin, 2, "expected two distinct binary downloads");
    assert_eq!(seen_notes, 2, "expected two distinct text downloads");
    let mut conc_temps = Vec::new();
    find_afe_temps(&conc_dir, &mut conc_temps);
    assert!(conc_temps.is_empty(), "concurrent jobs left temp files: {conc_temps:?}");

    // Cancel from the initial downloading snapshot: the job's own temp file is
    // cleaned up while a pre-existing `.part` file is left untouched.
    std::fs::create_dir_all(&cancel_dir).unwrap();
    std::fs::write(cancel_dir.join("renamed notes.txt.part"), b"pre-existing cancel part").unwrap();
    let cancel_flag = AtomicBool::new(false);
    let mut cancel_events: Vec<DownloadProgress> = Vec::new();
    let cancel_outcome = {
        let mut emit = |progress: DownloadProgress| {
            if progress.status == DownloadStatus::Downloading {
                cancel_flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            cancel_events.push(progress);
        };
        download::run_download(
            &adb,
            &serial,
            &[renamed.path.clone()],
            &cancel_dir,
            "smoke-job-cancel",
            &cancel_flag,
            &mut emit,
        )
    };
    assert_eq!(
        cancel_outcome,
        DownloadOutcome::Cancelled,
        "events: {cancel_events:#?}"
    );
    assert_eq!(cancel_events.last().unwrap().status, DownloadStatus::Cancelled);
    assert!(
        !cancel_dir.join("renamed notes.txt").exists(),
        "cancelled job must not publish a final file"
    );
    assert_eq!(
        std::fs::read(cancel_dir.join("renamed notes.txt.part")).unwrap(),
        b"pre-existing cancel part",
        "cancel must only remove its own temp file"
    );
    let mut cancel_temps = Vec::new();
    find_afe_temps(&cancel_dir, &mut cancel_temps);
    assert!(cancel_temps.is_empty(), "cancel left temp files: {cancel_temps:?}");

    // Downloading a missing top-level target reports a friendly terminal error.
    let mut error_events: Vec<DownloadProgress> = Vec::new();
    let error_outcome = {
        let mut emit = |progress: DownloadProgress| error_events.push(progress);
        download::run_download(
            &adb,
            &serial,
            &[format!("{base}/not a real file.txt")],
            &local_dir,
            "smoke-job-err",
            &cancel,
            &mut emit,
        )
    };
    match error_outcome {
        DownloadOutcome::Error(message) => {
            println!("missing download target rejected: {message}");
            assert!(message.contains("not a real file.txt"), "{message}");
            assert!(
                message.contains("No such file or directory"),
                "missing download target must surface the tool error: {message}"
            );
            assert!(
                !message.contains("special file"),
                "missing target must not be reported as a special file: {message}"
            );
        }
        other => panic!("expected error outcome, got {other:?}"),
    }
    let error_terminal = error_events.last().unwrap();
    assert_eq!(error_terminal.status, DownloadStatus::Error);
    assert!(error_terminal.error.is_some());
    assert_eq!(error_terminal.speed_bps, 0.0);

    // A regular-looking but unreadable file must fail instead of saving the
    // remote tool's error text as the downloaded content.
    let proc_mem_dir = std::env::temp_dir().join(format!("afe_proc_{suffix}"));
    cleanup.locals.push(proc_mem_dir.clone());
    let mut proc_events: Vec<DownloadProgress> = Vec::new();
    let proc_outcome = {
        let mut emit = |progress: DownloadProgress| proc_events.push(progress);
        download::run_download(
            &adb,
            &serial,
            &["/proc/1/mem".to_string()],
            &proc_mem_dir,
            "smoke-job-proc",
            &cancel,
            &mut emit,
        )
    };
    match proc_outcome {
        DownloadOutcome::Error(message) => {
            println!("download /proc/1/mem rejected: {message}");
            assert!(
                message.contains("Permission denied") || message.contains("Could not download"),
                "{message}"
            );
            assert!(!message.contains("Device is offline"), "{message}");
        }
        other => panic!("expected error outcome for /proc/1/mem, got {other:?}"),
    }
    assert_eq!(proc_events.last().unwrap().status, DownloadStatus::Error);
    assert!(
        !proc_mem_dir.join("mem").exists(),
        "error text must never be published as downloaded content"
    );
    assert!(
        std::fs::read_dir(&proc_mem_dir)
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(true),
        "no temporary or partial files should remain after a failed read"
    );

    // --- delete (recursive) + cleanup verification -------------------------
    commands::delete_items(&serial, &[base.clone()]).expect("delete base folder");
    cleanup.remote = None;
    assert!(commands::get_item_details(&serial, &base).is_err(), "base must be gone");
    let download_listing = commands::list_directory(&serial, "/sdcard/Download").expect("list Download");
    assert!(
        !download_listing.entries.iter().any(|e| e.name == base_name),
        "base folder still present in /sdcard/Download"
    );
    for dir in [&local_dir, &local_fixtures, &conc_dir, &cancel_dir, &proc_mem_dir] {
        std::fs::remove_dir_all(dir).expect("remove local test dir");
    }
    cleanup.locals.clear();
    println!("smoke test finished and cleaned up {base}");
}
