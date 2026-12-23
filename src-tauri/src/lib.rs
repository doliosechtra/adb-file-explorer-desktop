//! ADB File Explorer — Tauri backend entry point.
//!
//! Every `#[tauri::command]` below maps 1:1 to `src/lib/tauri.ts`. Blocking adb
//! work is dispatched to Tauri's blocking thread pool so the UI event loop
//! stays responsive; downloads run on their own worker thread and report
//! progress through the `download-progress` event.

mod adb;
mod commands;
mod download;
mod models;
mod parse;
mod pathutil;
#[cfg(test)]
mod real_device_tests;

use download::DownloadState;
use models::{
    DeviceInfo, DirectoryListing, DownloadStart, FileEntry, ItemDetails, PasteResult, StorageInfo,
    TextFile,
};
use std::collections::HashMap;

/// Run a blocking closure on Tauri's blocking thread pool.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("The operation failed unexpectedly: {error}"))?
}

#[tauri::command]
async fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    blocking(commands::list_devices).await
}

#[tauri::command]
async fn list_directory(device: String, path: String) -> Result<DirectoryListing, String> {
    blocking(move || commands::list_directory(&device, &path)).await
}

#[tauri::command]
async fn get_folder_sizes(device: String, paths: Vec<String>) -> Result<HashMap<String, u64>, String> {
    blocking(move || commands::get_folder_sizes(&device, &paths)).await
}

#[tauri::command]
async fn get_storage_info(device: String) -> Result<StorageInfo, String> {
    blocking(move || commands::get_storage_info(&device)).await
}

#[tauri::command]
async fn get_item_details(device: String, path: String) -> Result<ItemDetails, String> {
    blocking(move || commands::get_item_details(&device, &path)).await
}

#[tauri::command]
async fn create_folder(device: String, parent: String, name: String) -> Result<FileEntry, String> {
    blocking(move || commands::create_folder(&device, &parent, &name)).await
}

#[tauri::command]
async fn rename_item(device: String, path: String, new_name: String) -> Result<FileEntry, String> {
    blocking(move || commands::rename_item(&device, &path, &new_name)).await
}

#[tauri::command]
async fn delete_items(device: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || commands::delete_items(&device, &paths)).await
}

#[tauri::command]
async fn paste_items(
    device: String,
    sources: Vec<String>,
    dest_dir: String,
    cut: bool,
) -> Result<PasteResult, String> {
    blocking(move || commands::paste_items(&device, &sources, &dest_dir, cut)).await
}

#[tauri::command]
async fn read_text_file(device: String, path: String) -> Result<TextFile, String> {
    blocking(move || commands::read_text_file(&device, &path)).await
}

#[tauri::command]
async fn write_text_file(device: String, path: String, content: String) -> Result<FileEntry, String> {
    blocking(move || commands::write_text_file(&device, &path, &content)).await
}

#[tauri::command]
fn start_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadState>,
    device: String,
    paths: Vec<String>,
    dest_dir: String,
) -> Result<DownloadStart, String> {
    download::start_download(app, state.inner().clone(), device, paths, dest_dir)
}

#[tauri::command]
fn cancel_download(state: tauri::State<'_, DownloadState>, job_id: String) -> Result<(), String> {
    state.cancel(&job_id);
    Ok(())
}

#[tauri::command]
fn default_download_dir() -> String {
    commands::default_download_dir()
}

#[tauri::command]
fn reveal_download(path: String) -> Result<(), String> {
    commands::reveal_download(&path)
}

/// Application entry point used by `main.rs` and mobile entry points.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DownloadState::default())
        .invoke_handler(tauri::generate_handler![
            list_devices,
            list_directory,
            get_folder_sizes,
            get_storage_info,
            get_item_details,
            create_folder,
            rename_item,
            delete_items,
            paste_items,
            read_text_file,
            write_text_file,
            start_download,
            cancel_download,
            default_download_dir,
            reveal_download
        ])
        .run(tauri::generate_context!())
        .expect("error while running ADB File Explorer");
}
