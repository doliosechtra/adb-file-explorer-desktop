import type { Backend } from './backend'
import {
  isSameOrDescendant,
  joinRemotePath,
  normalizeRemotePath,
  parentRemotePath,
  pathDisplayName,
  remoteBaseName,
} from './path'
import {
  MAX_EDITABLE_BYTES,
  type DeviceInfo,
  type DirectoryListing,
  type DownloadProgress,
  type DownloadStart,
  type DownloadStatus,
  type FileEntry,
  type ItemDetails,
  type PasteResult,
  type StorageInfo,
  type TextFile,
} from '../types'

/**
 * In-memory demo backend used when the app runs in a plain browser (no Tauri
 * shell, no Android device). `bridge.ts` selects it automatically outside the
 * Tauri runtime. Everything is mutable, state lives for the lifetime of the
 * page, and every `Backend` method behaves like its Rust counterpart:
 * realistic latency, validation rules and streamed download progress.
 */

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

const DEMO_DOWNLOAD_DIR = '/home/demo/Downloads'
const DEMO_DESKTOP_DIR = '/home/demo/Desktop'

const STORAGE_TOTAL_BYTES = 128 * GB
const STORAGE_USED_BYTES = 87 * GB + 412 * MB
const STORAGE_AVAILABLE_BYTES = STORAGE_TOTAL_BYTES - STORAGE_USED_BYTES

const TICK_MS = 100
const MIN_DOWNLOAD_MS = 1200
const MAX_DOWNLOAD_MS = 9000
const EMPTY_DOWNLOAD_MS = 450

const MOCK_DEVICE: DeviceInfo = {
  serial: '10.251.186.81:5555',
  state: 'device',
  model: 'SM_M515F',
  product: 'm51nsxx',
  device: 'm51',
  transportId: '1',
  isNetwork: true,
}

/**
 * Paths that must never be renamed, moved or deleted from the demo device.
 * Kept in sync with the Rust backend's own protection list.
 */
const PROTECTED_PATHS: readonly string[] = [
  '/',
  '/sdcard',
  '/storage',
  '/storage/emulated',
  '/storage/emulated/0',
  '/system',
  '/system/bin',
  '/system/etc',
  '/system/app',
  '/data',
  '/data/local',
  '/data/local/tmp',
  '/data/misc',
  '/sdcard/Android',
  '/sdcard/Android/data',
  '/sdcard/Android/obb',
]

// ---------------------------------------------------------------------------
// Demo text content
// ---------------------------------------------------------------------------

const TRAVEL_CHECKLIST = `# Travel checklist — Lisbon trip

Packing and prep notes for the December trip. Keep this file in sync with the shared plan.

## Before leaving
- [x] Book airport transfer (confirmed for 06:40 pickup)
- [x] Check passport validity (expires 2029-04-18)
- [x] Download offline maps for Lisbon and Sintra
- [x] Share the itinerary with the dog sitter
- [ ] Charge power bank and camera batteries
- [ ] Save boarding passes to the phone wallet
- [ ] Set an out-of-office reply

## Packing
- Passport, boarding passes, travel insurance printout
- USB-C charger and universal adapter (type C/F)
- Light rain jacket, comfortable walking shoes
- Reusable water bottle, small first-aid kit
- Camera with 35mm lens and two spare cards

## Notes
- Hotel check-in starts at 15:00; luggage drop is available earlier.
- Tram 28 gets crowded before 09:00. Go early or take the metro to Martim Moniz.
- Day trip to Sintra: book Pena Palace tickets online, trains leave from Rossio every 20 minutes.
- Keep about 40 EUR in cash for small cafes and pastries.
- Backup plan for rain: Museu Nacional do Azulejo and the Time Out Market.
`

const BACKUP_NOTES = `BACKUP NOTES - updated December 2026
====================================

What was backed up
------------------
- Photos and videos from DCIM/Camera (last export: 2026-12-20)
- Documents folder, including the Work reports and config sample
- Contacts export (contacts-backup.json) and the reading list
- Phone settings and saved Wi-Fi networks (encrypted archive)

Where things live
-----------------
1. This phone: /sdcard/Download/device-backup-2026-12-20.zip
2. Laptop: ~/Backups/phone/2026-12-20/
3. External SSD: /Volumes/Archive/phone/2026-12-20/

Restore checklist
-----------------
[ ] Verify the archive checksum before copying anything back
[ ] Restore Documents and Pictures first, then DCIM/Camera
[ ] Reinstall apps from the Play Store or the saved APKs in Download
[ ] Reconnect Wi-Fi, Bluetooth and banking apps on the new device
[ ] Test alarms - the Alarms folder holds the alarm sounds

Reminders
---------
- Export new photos at the end of every month.
- The .nomedia file at the root keeps gallery apps from scanning stray folders.
- Do not delete the Android/data folder; apps store offline caches there.
- Keep at least 15 GB free so system updates can install.
`

const NOTES_TXT = `Project notes — ADB File Explorer demo
======================================

Goals for this week
- Polish the file list: clear sizes, friendly dates, fast keyboard navigation.
- Finish the text editor with an unsaved-changes guard.
- Verify folder sizes are computed recursively and shown in the inspector.

Open questions
1. Should copying a folder into a folder with the same name auto-rename it?
   Yes — use "Folder (1)" style suffixes instead of overwriting anything.
2. How large a file can the editor open? Keep the limit at 2 MB.
3. What should the footer show when nothing is selected?
   Storage free space plus the total size of the current folder.

Scratchpad
- 2026-12-23: Added Wi-Fi device support (10.251.186.81:5555).
- 2026-12-22: Screenshot export tested, sizes look correct.
- 2026-12-21: Rename + copy flows pass on the Pixel emulator.
- 2026-12-20: Backup archive created in Download.
`

const README_MD = `# Demo Documents

This folder is part of the **ADB File Explorer** preview data. It exists so the
built-in text editor, the inspector and the download simulation all have
something realistic to work with.

## Contents

| File | Purpose |
| --- | --- |
| notes.txt | Plain-text working notes |
| README.md | This overview |
| budget-2027.csv | Sample spreadsheet |
| meeting-notes-2026-12-18.md | Team meeting notes |
| contacts-backup.json | Exported contacts |
| Work/ | Reports and configuration samples |

## Editing

Select any .txt, .md, .json, .csv or .yaml file and press Enter to open it in
the editor. Files larger than 2 MB are refused because they are too large to
load comfortably on a phone connection.

> Tip: use Shift-click to select a range of files and check the footer totals.
`

const BUDGET_CSV = `category,item,planned,actual,notes
Transport,Flights (round trip),420.00,438.50,Booked 2026-11-02
Transport,Airport transfer,36.00,32.40,Paid online
Lodging,Hotel Alfama (4 nights),560.00,560.00,Includes breakfast
Food,Restaurants,180.00,0.00,Estimate 45 EUR per day
Food,Supermarket,40.00,0.00,
Activities,Tram 28 day pass,6.80,0.00,
Activities,Sintra Pena Palace ticket,20.00,0.00,Book online
Shopping,Souvenirs,80.00,0.00,
Buffer,Contingency,50.00,0.00,
Total,,1392.80,1030.90,
`

const MEETING_NOTES = `# Team meeting - 18 December 2026

**Attendees:** Priya, Daniel, Mei, Tomas
**Absent:** Jonas (on leave)

## Agenda
1. Demo review of the file explorer prototype
2. Download manager behaviour on slow Wi-Fi
3. Planning for the January build

## Decisions
- Folder sizes are calculated recursively and shown in the inspector.
- Copying into a folder that already has an item with the same name never
  overwrites; the new item is saved as "name (1).ext".
- The text editor refuses files larger than 2 MB and warns about unsaved changes.
- Deletion always asks for confirmation, with a separate count for folders and files.

## Action items
- [ ] Priya: add keyboard shortcuts help sheet (due 2027-01-08)
- [ ] Daniel: test cancel-download on a 200 MB folder (due 2027-01-09)
- [ ] Mei: polish empty states for Music and Podcasts (due 2027-01-12)
- [ ] Tomas: write restore steps for the backup notes (due 2027-01-15)

## Next meeting
Thursday 8 January 2027, 10:00, room 4B.
`

const CONTACTS_JSON = `{
  "exportedAt": "2026-12-14T18:22:05Z",
  "device": "SM_M515F",
  "contacts": [
    { "name": "Maya Chen", "phone": "+1 415 555 0142", "email": "maya.chen@example.com" },
    { "name": "Daniel Okafor", "phone": "+1 415 555 0188", "email": "daniel.okafor@example.com" },
    { "name": "Priya Raman", "phone": "+44 20 7946 0311", "email": "priya.raman@example.com" },
    { "name": "Tomas Lindqvist", "phone": "+46 8 555 0199", "email": "tomas.lindqvist@example.com" },
    { "name": "Mei Watanabe", "phone": "+81 3 5555 0124", "email": "mei.watanabe@example.com" },
    { "name": "Jonas Berg", "phone": "+47 21 555 0177", "email": "jonas.berg@example.com" },
    { "name": "Dr. Amara Diallo", "phone": "+33 1 55 55 01 23", "email": "amara.diallo@example.com" }
  ]
}
`

const READING_LIST = `Reading list - winter 2026
==========================

Design and interfaces
- Refactoring UI - Adam Wathan and Steve Schoger (re-read chapters 2-4)
- Designing Data-Intensive Applications - Martin Kleppmann (chapter 5)
- The Humane Interface - Jef Raskin

Engineering
- Crafting Interpreters - Robert Nystrom (part II)
- Rust in Action - Tim McNamara (chapters on files and processes)
- A Philosophy of Software Design - John Ousterhout

Fiction
- Piranesi - Susanna Clarke
- The Left Hand of Darkness - Ursula K. Le Guin
- Project Hail Mary - Andy Weir (audiobook, copied to Movies by mistake)

Notes
- Library due dates: 2027-01-04 for the first two, renew online if needed.
- Borrowed "Rust in Action" from Tomas; return at the January meeting.
`

const ROADMAP_MD = `# Product roadmap - first half of 2027

## Q1
- Ship the desktop client for Windows, macOS and Linux
- Add Wi-Fi device pairing with a QR code
- Improve the download manager: pause and resume, history, open folder button
- Folder size caching with background refresh

## Q2
- Batch rename with a pattern preview
- Drag and drop from the file list to the desktop
- Built-in image preview for JPG, PNG and WebP
- Optional grid thumbnails for photos and videos

## Ideas parking lot
- Archive extraction (zip and tar) inside the app
- Sync presets between phone folders and local folders
- Plugin API for custom file actions
- Search across the whole device with saved filters

## Success measures
- Median time to open a folder under 300 ms on a USB 2.0 connection
- Fewer than 1 in 200 sessions ends with a failed transfer
- Crash-free sessions above 99.5%
`

const CONFIG_YAML = `app:
  name: adb-file-explorer
  theme: midnight
  previewMode: auto
browser:
  defaultView: list
  showHiddenFiles: false
  foldersFirst: true
downloads:
  directory: /home/demo/Downloads
  verifyAfterCopy: true
  keepFolderStructure: false
editor:
  maxFileSizeBytes: 2097152
  tabSize: 2
  wordWrap: true
logging:
  level: info
  keepDays: 14
`

const UPDATE_NOTES_TXT = `Release notes - December 2026 update
====================================

Version 2.4.0 (2026-12-23)
- New: folder sizes are computed for every folder in the list.
- New: download progress shows current file, speed and remaining time.
- New: text editor with unsaved-changes warning and dark midnight theme.
- Improved: copying a folder with many files no longer freezes the window.
- Improved: built-in shortcuts help and clearer empty folder messages.
- Fixed: renaming a file to a name that already exists now shows an error.
- Fixed: hidden files toggle remembers its state between sessions.

Installation
------------
1. Copy F-Droid_1.20.1.apk to the phone and allow installs from this source.
2. Tap the package, review permissions, then install.
3. Open the app and connect over Wi-Fi to 10.251.186.81:5555.

Support
-------
Send logs from the About screen or save a report with the "Export diagnostics"
button in Settings. Logs are kept for 14 days and never include file contents.

Previous versions
-----------------
- 2.3.1: fixed a crash when deleting the last item in a folder.
- 2.3.0: added the grid view and breadcrumb shortcuts.
`

const SUBSCRIPTIONS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>Demo podcast subscriptions</title>
    <dateCreated>Wed, 03 Dec 2026 08:30:00 GMT</dateCreated>
  </head>
  <body>
    <outline text="Tech Weekly" title="Tech Weekly" type="rss" xmlUrl="https://example.com/feeds/tech-weekly.xml" />
    <outline text="Design Notes" title="Design Notes" type="rss" xmlUrl="https://example.com/feeds/design-notes.xml" />
    <outline text="The Long View" title="The Long View" type="rss" xmlUrl="https://example.com/feeds/the-long-view.xml" />
    <outline text="History in Ten" title="History in Ten" type="rss" xmlUrl="https://example.com/feeds/history-in-ten.xml" />
  </body>
</opml>
`

const DRAFT_TXT = `Quick draft - notes from the commute

Remember to ask the design team about the empty-state illustration.
Check whether folder sizes should refresh after a paste. Yes: the listing
returns fresh entries, and the UI can request sizes again for the current folder.

TODO before Friday:
- add the "Recent" shortcut to the sidebar
- confirm the minimum window size (looks best at 1100 x 720)
- trim the intro animation so it stays under 250 ms
`

const BUILD_PROP = `# begin build properties
ro.build.id=UP1A.231005.007
ro.build.display.id=UP1A.231005.007.M515FXXU8EXK2
ro.build.version.incremental=M515FXXU8EXK2
ro.build.version.sdk=34
ro.build.version.release=14
ro.build.version.security_patch=2026-11-01
ro.product.model=SM-M515F
ro.product.brand=samsung
ro.product.name=m51nsxx
ro.product.device=m51
ro.product.board=sdm732
ro.product.cpu.abi=arm64-v8a
ro.product.cpu.abilist=arm64-v8a,armeabi-v7a,armeabi
ro.product.manufacturer=samsung
ro.product.locale=en-US
ro.build.type=user
ro.build.tags=release-keys
ro.debuggable=0
ro.secure=1
# end build properties
`

const HOSTS_FILE = `127.0.0.1       localhost
::1             ip6-localhost
# Demo hosts file for the preview device.
`

const TMP_HELLO = `adb shell echo hello > /data/local/tmp/hello.txt
`

// ---------------------------------------------------------------------------
// Seed filesystem
// ---------------------------------------------------------------------------

interface SeedFile {
  name: string
  modified: number
  /** Byte size for binary demo files. Ignored when `content` is provided. */
  size?: number
  content?: string
}

interface SeedFolder {
  name: string
  children: SeedEntry[]
}

type SeedEntry = SeedFolder | SeedFile

/** Relative timestamps on the day `daysAgo` ago, so "Today"/"Yesterday" show up. */
type TimestampFactory = (daysAgo: number, hours: number, minutes: number) => number

function isSeedFolder(entry: SeedEntry): entry is SeedFolder {
  return 'children' in entry
}

function mb(value: number): number {
  return Math.round(value * MB)
}

function buildSeedTree(at: TimestampFactory): SeedEntry[] {
  return [
    {
      name: 'sdcard',
      children: [
        {
          name: 'DCIM',
          children: [
            {
              name: 'Camera',
              children: [
                { name: 'IMG_20261223_093012.jpg', size: mb(4.2), modified: at(0, 9, 30) },
                { name: 'IMG_20261223_093013.jpg', size: mb(4.1), modified: at(0, 9, 30) },
                { name: 'IMG_20261222_174511.jpg', size: mb(3.8), modified: at(1, 17, 45) },
                { name: 'IMG_20261221_140233.jpg', size: mb(4.6), modified: at(2, 14, 2) },
                { name: 'IMG_20261220_101200.jpg', size: mb(5.1), modified: at(3, 10, 12) },
                { name: 'VID_20261222_184500.mp4', size: mb(84.3), modified: at(1, 18, 45) },
                { name: 'VID_20261215_112045.mp4', size: mb(46.8), modified: at(8, 11, 20) },
              ],
            },
            {
              name: 'Screenshots',
              children: [
                { name: 'Screenshot_20261223-081545.png', size: mb(1.8), modified: at(0, 8, 15) },
                { name: 'Screenshot_20261222-213410.png', size: mb(2.4), modified: at(1, 21, 34) },
                { name: 'Screenshot_20261219-170002.png', size: mb(1.1), modified: at(4, 17, 0) },
                { name: 'Screenshot_20261210-091500.png', size: mb(0.9), modified: at(13, 9, 15) },
              ],
            },
            {
              name: '.thumbnails',
              children: [{ name: '.thumbdata', size: 32 * KB, modified: at(0, 9, 31) }],
            },
          ],
        },
        {
          name: 'Download',
          children: [
            { name: 'F-Droid_1.20.1.apk', size: mb(9.6), modified: at(4, 16, 22) },
            { name: 'device-backup-2026-12-20.zip', size: mb(38.6), modified: at(3, 22, 8) },
            { name: 'Kotlin_Coroutines_Guide.pdf', size: mb(12.4), modified: at(6, 11, 5) },
            { name: 'podcast-intro.mp4', size: mb(6.3), modified: at(9, 19, 40) },
            { name: 'phone-invoice-november.pdf', size: 88 * KB, modified: at(16, 9, 12) },
            { name: 'wifi-qr-setup.pdf', size: 412 * KB, modified: at(2, 13, 31) },
            { name: 'update-notes.txt', content: UPDATE_NOTES_TXT, modified: at(0, 7, 50) },
          ],
        },
        {
          name: 'Documents',
          children: [
            { name: 'notes.txt', content: NOTES_TXT, modified: at(0, 8, 42) },
            { name: 'README.md', content: README_MD, modified: at(1, 15, 10) },
            { name: 'budget-2027.csv', content: BUDGET_CSV, modified: at(5, 10, 25) },
            { name: 'meeting-notes-2026-12-18.md', content: MEETING_NOTES, modified: at(5, 16, 45) },
            { name: 'contacts-backup.json', content: CONTACTS_JSON, modified: at(9, 18, 22) },
            { name: 'reading-list.txt', content: READING_LIST, modified: at(11, 21, 5) },
            { name: 'passport-scan.pdf', size: mb(2.6), modified: at(20, 12, 0) },
            { name: 'vehicle-insurance.pdf', size: 420 * KB, modified: at(34, 8, 30) },
            {
              name: 'Work',
              children: [
                { name: 'quarterly-report.pdf', size: mb(1.2), modified: at(7, 14, 20) },
                { name: 'roadmap.md', content: ROADMAP_MD, modified: at(2, 11, 15) },
                { name: 'config.yaml', content: CONFIG_YAML, modified: at(12, 9, 45) },
              ],
            },
          ],
        },
        {
          name: 'Pictures',
          children: [
            { name: 'profile-2026.jpg', size: mb(1.6), modified: at(10, 17, 30) },
            { name: 'family-dinner.heic', size: mb(2.9), modified: at(1, 20, 15) },
            { name: 'holiday-card.png', size: mb(1.4), modified: at(25, 12, 0) },
            {
              name: 'Wallpapers',
              children: [
                { name: 'midnight-ink.png', size: mb(2.8), modified: at(6, 13, 5) },
                { name: 'iris-glow.png', size: mb(3.1), modified: at(6, 13, 6) },
                { name: 'teal-dunes.jpg', size: mb(1.9), modified: at(15, 10, 40) },
                { name: 'material-you-01.png', size: mb(2.2), modified: at(40, 9, 0) },
              ],
            },
            {
              name: 'Saved',
              children: [
                { name: 'meme-20261222.jpg', size: 240 * KB, modified: at(1, 22, 5) },
                { name: 'screenshot-recipe.png', size: 780 * KB, modified: at(3, 19, 18) },
              ],
            },
          ],
        },
        {
          name: 'Music',
          children: [
            { name: 'Neon Drift - Afterhours.mp3', size: mb(8.2), modified: at(14, 15, 20) },
            { name: 'Ringside - Paper Planes.m4a', size: mb(5.9), modified: at(22, 12, 10) },
            { name: 'Aurora Fields - Glass Houses.flac', size: mb(19.6), modified: at(400, 18, 0) },
            {
              name: 'Lo-Fi Beats',
              children: [
                { name: 'midnight-study.mp3', size: mb(6.4), modified: at(3, 23, 12) },
                { name: 'rainy-window.mp3', size: mb(7.1), modified: at(3, 23, 18) },
                { name: 'slow-morning.flac', size: mb(24.8), modified: at(30, 8, 5) },
              ],
            },
          ],
        },
        {
          name: 'Movies',
          children: [
            { name: 'Deep Ocean (1080p).mp4', size: mb(62.4), modified: at(18, 20, 30) },
            { name: 'Signal Lost (short film).mkv', size: mb(48.2), modified: at(45, 21, 15) },
            { name: 'Coastline Drone Footage.mp4', size: mb(18.6), modified: at(5, 14, 50) },
          ],
        },
        {
          name: 'Podcasts',
          children: [
            { name: 'Tech Weekly - Episode 142.mp3', size: mb(18.4), modified: at(1, 7, 0) },
            { name: 'Design Notes - Episode 37.mp3', size: mb(12.7), modified: at(4, 7, 0) },
            { name: 'subscriptions.xml', content: SUBSCRIPTIONS_XML, modified: at(20, 9, 30) },
          ],
        },
        {
          name: 'Alarms',
          children: [
            { name: 'morning-alarm.mp3', size: 86 * KB, modified: at(90, 7, 0) },
            { name: 'backup-alarm.mp3', size: 64 * KB, modified: at(90, 7, 2) },
            { name: 'weekday-wake.ogg', size: 48 * KB, modified: at(120, 6, 45) },
          ],
        },
        {
          name: 'Android',
          children: [
            {
              name: 'data',
              children: [
                {
                  name: 'com.example.notes',
                  children: [
                    {
                      name: 'cache',
                      children: [{ name: 'session.tmp', size: 24 * KB, modified: at(0, 8, 40) }],
                    },
                    {
                      name: 'files',
                      children: [{ name: 'draft.txt', content: DRAFT_TXT, modified: at(0, 8, 38) }],
                    },
                  ],
                },
                {
                  name: 'com.android.chrome',
                  children: [{ name: 'cache', children: [] }],
                },
              ],
            },
            { name: 'obb', children: [] },
          ],
        },
        { name: 'travel-checklist.md', content: TRAVEL_CHECKLIST, modified: at(2, 19, 5) },
        { name: 'backup-notes.txt', content: BACKUP_NOTES, modified: at(6, 22, 15) },
        { name: 'logcat-2026-12-22.txt', size: mb(2.4), modified: at(1, 22, 10) },
        { name: '.nomedia', size: 0, modified: at(120, 12, 0) },
      ],
    },
    {
      name: 'system',
      children: [
        { name: 'build.prop', content: BUILD_PROP, modified: at(210, 12, 0) },
        { name: 'bin', children: [{ name: 'toybox', size: mb(1.4), modified: at(210, 12, 0) }] },
        { name: 'etc', children: [{ name: 'hosts', content: HOSTS_FILE, modified: at(210, 12, 0) }] },
        {
          name: 'app',
          children: [
            {
              name: 'Settings',
              children: [{ name: 'Settings.apk', size: mb(14.2), modified: at(200, 12, 0) }],
            },
          ],
        },
      ],
    },
    {
      name: 'data',
      children: [
        {
          name: 'local',
          children: [
            {
              name: 'tmp',
              children: [{ name: 'hello.txt', content: TMP_HELLO, modified: at(4, 10, 15) }],
            },
          ],
        },
        { name: 'misc', children: [] },
      ],
    },
  ]
}

// ---------------------------------------------------------------------------
// In-memory filesystem
// ---------------------------------------------------------------------------

interface MockNode {
  name: string
  path: string
  kind: 'folder' | 'file'
  /** Byte size for files (0 for folders). */
  size: number
  /** Unix timestamp in seconds. */
  modified: number
  /** Present for text files that can be opened in the editor. */
  content?: string
}

const utf8Encoder = new TextEncoder()

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function buildSeedNodes(): Map<string, MockNode> {
  const map = new Map<string, MockNode>()
  const today = new Date()
  const startOfTodayMs = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const at: TimestampFactory = (daysAgo, hours, minutes) => {
    const date = new Date(today)
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - daysAgo)
    date.setHours(hours, minutes, 0, 0)
    const timestamp = Math.floor(date.getTime() / 1000)
    if (daysAgo !== 0) return timestamp
    // "Today" entries must never sit in the future (e.g. when the app is opened
    // at 01:00 and the seed says 09:30). Cap them at ten minutes ago instead.
    const capped = Math.max(Math.floor(startOfTodayMs / 1000), Math.floor((Date.now() - 10 * 60 * 1000) / 1000))
    return Math.min(timestamp, capped)
  }

  const addEntry = (parentPath: string, entry: SeedEntry): number => {
    const path = joinRemotePath(parentPath, entry.name)
    if (isSeedFolder(entry)) {
      map.set(path, { name: entry.name, path, kind: 'folder', size: 0, modified: 0 })
      let latest = 0
      for (const child of entry.children) {
        latest = Math.max(latest, addEntry(path, child))
      }
      const folder = map.get(path)
      if (folder) folder.modified = latest || at(30, 12, 0)
      return latest
    }
    const size = entry.content !== undefined ? utf8ByteLength(entry.content) : (entry.size ?? 0)
    map.set(path, {
      name: entry.name,
      path,
      kind: 'file',
      size,
      modified: entry.modified,
      content: entry.content,
    })
    return entry.modified
  }

  for (const root of buildSeedTree(at)) {
    addEntry('/', root)
  }
  return map
}

let nodes: Map<string, MockNode> = buildSeedNodes()

/** Returns the node at `path`, synthesising a virtual folder for the device root. */
function resolveNode(path: string): MockNode | undefined {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') {
    let modified = 0
    for (const node of nodes.values()) modified = Math.max(modified, node.modified)
    return { name: '/', path: '/', kind: 'folder', size: 0, modified }
  }
  return nodes.get(normalized)
}

function requireNode(path: string): MockNode {
  const node = resolveNode(path)
  if (!node) throw new Error(`"${path}" doesn't exist on this device.`)
  return node
}

function toEntry(node: MockNode): FileEntry {
  return {
    name: node.name,
    path: node.path,
    kind: node.kind,
    size: node.kind === 'folder' ? 0 : node.size,
    modified: node.modified,
  }
}

function touchParent(path: string, timestamp: number): void {
  const parent = parentRemotePath(path)
  if (!parent) return
  const folder = nodes.get(parent)
  if (folder) nodes.set(parent, { ...folder, modified: timestamp })
}

/** Recursive totals for everything strictly inside `folderPath`. */
function subtreeStats(folderPath: string): { bytes: number; files: number; folders: number } {
  let bytes = 0
  let files = 0
  let folders = 0
  for (const node of nodes.values()) {
    if (node.path === folderPath) continue
    if (!isSameOrDescendant(node.path, folderPath)) continue
    if (node.kind === 'file') {
      files += 1
      bytes += node.size
    } else {
      folders += 1
    }
  }
  return { bytes, files, folders }
}

// ---------------------------------------------------------------------------
// Validation and naming helpers
// ---------------------------------------------------------------------------

function splitExtension(name: string, isFolder: boolean): { stem: string; extension: string } {
  if (isFolder || name.startsWith('.')) return { stem: name, extension: '' }
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: '' }
  return { stem: name.slice(0, dot), extension: name.slice(dot) }
}

function validateName(raw: string): string {
  const name = raw.trim()
  if (!name) throw new Error("The name can't be empty.")
  if (name === '.' || name === '..') throw new Error(`"${name}" isn't a valid name.`)
  if (name.includes('/')) throw new Error('Names can\'t contain "/".')
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error("Names can't contain control characters.")
  if (utf8ByteLength(name) > 255) throw new Error("Names can't be longer than 255 bytes.")
  return name
}

function uniqueRemoteName(parentPath: string, desiredName: string, isFolder: boolean): string {
  if (!nodes.has(joinRemotePath(parentPath, desiredName))) return desiredName
  const { stem, extension } = splitExtension(desiredName, isFolder)
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${stem} (${index})${extension}`
    if (!nodes.has(joinRemotePath(parentPath, candidate))) return candidate
  }
  throw new Error(`Couldn't find an available name for "${desiredName}".`)
}

function assertMutable(path: string, verb: 'rename' | 'delete' | 'move'): void {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') {
    throw new Error(`You can't ${verb} the device root.`)
  }
  for (const protectedPath of PROTECTED_PATHS) {
    if (isSameOrDescendant(protectedPath, normalized)) {
      const label = pathDisplayName(normalized)
      const past = verb === 'rename' ? 'renamed' : verb === 'delete' ? 'deleted' : 'moved'
      throw new Error(`"${label}" is protected and can't be ${past}.`)
    }
  }
}

// ---------------------------------------------------------------------------
// Tree mutation helpers
// ---------------------------------------------------------------------------

/** Moves `sourcePath` (and all descendants) to `destPath`, renaming the root node. */
function moveSubtree(sourcePath: string, destPath: string, newName: string): void {
  const next = new Map<string, MockNode>()
  for (const [key, node] of nodes) {
    if (key === sourcePath) {
      next.set(destPath, { ...node, path: destPath, name: newName })
    } else if (key.startsWith(sourcePath + '/')) {
      const movedPath = destPath + key.slice(sourcePath.length)
      next.set(movedPath, { ...node, path: movedPath })
    } else {
      next.set(key, node)
    }
  }
  nodes = next
}

/** Deep-copies `sourcePath` (and all descendants) to `destPath` with fresh timestamps. */
function copySubtree(sourcePath: string, destPath: string, timestamp: number): void {
  const source = nodes.get(sourcePath)
  if (!source) return
  const copies: Array<[string, MockNode]> = [
    [destPath, { ...source, path: destPath, name: remoteBaseName(destPath), modified: timestamp }],
  ]
  for (const node of nodes.values()) {
    if (node.path === sourcePath) continue
    if (!node.path.startsWith(sourcePath + '/')) continue
    const copiedPath = destPath + node.path.slice(sourcePath.length)
    copies.push([copiedPath, { ...node, path: copiedPath, modified: timestamp }])
  }
  const next = new Map(nodes)
  for (const [key, node] of copies) next.set(key, node)
  nodes = next
}

function removePaths(paths: string[]): void {
  const next = new Map<string, MockNode>()
  for (const [key, node] of nodes) {
    const removed = paths.some((path) => key === path || key.startsWith(path + '/'))
    if (!removed) next.set(key, node)
  }
  nodes = next
}

// ---------------------------------------------------------------------------
// Download simulation
// ---------------------------------------------------------------------------

type ProgressHandler = (progress: DownloadProgress) => void

interface DownloadFilePlan {
  remotePath: string
  localName: string
  size: number
}

interface DownloadJob {
  jobId: string
  files: DownloadFilePlan[]
  totalBytes: number
  filesTotal: number
  destination: string
  durationMs: number
  startTime: number
  timer: ReturnType<typeof setTimeout> | null
  bytesDownloaded: number
  lastTickTime: number
  lastTickBytes: number
  smoothedSpeed: number
  cancelled: boolean
  finished: boolean
}

const progressHandlers = new Set<ProgressHandler>()
const activeJobs = new Map<string, DownloadJob>()
const downloadNameSets = new Map<string, Set<string>>()
let downloadJobSequence = 0

function emitProgress(progress: DownloadProgress): void {
  for (const handler of [...progressHandlers]) {
    try {
      handler(progress)
    } catch {
      // A broken listener must not interrupt the transfer or other listeners.
    }
  }
}

function normalizeLocalDir(input: string | undefined): string {
  const trimmed = (input ?? '').trim()
  if (!trimmed) return ''
  const stripped = trimmed.replace(/\/+$/, '')
  return stripped || '/'
}

function uniqueLocalName(destKey: string, sourceName: string): string {
  let names = downloadNameSets.get(destKey)
  if (!names) {
    names = new Set<string>()
    downloadNameSets.set(destKey, names)
  }
  const { stem, extension } = splitExtension(sourceName, false)
  let candidate = sourceName
  let index = 1
  while (names.has(candidate.toLowerCase())) {
    candidate = `${stem} (${index})${extension}`
    index += 1
  }
  names.add(candidate.toLowerCase())
  return candidate
}

function collectFiles(node: MockNode, out: MockNode[], seen: Set<string>): void {
  if (node.kind === 'file') {
    if (!seen.has(node.path)) {
      seen.add(node.path)
      out.push(node)
    }
    return
  }
  for (const candidate of nodes.values()) {
    if (candidate.path === node.path) continue
    if (candidate.kind !== 'file') continue
    if (!isSameOrDescendant(candidate.path, node.path)) continue
    if (seen.has(candidate.path)) continue
    seen.add(candidate.path)
    out.push(candidate)
  }
}

function computeDownloadDuration(totalBytes: number): number {
  if (totalBytes <= 0) return EMPTY_DOWNLOAD_MS
  // Vary the simulated link speed between 24 and 42 MB/s, then clamp.
  const speed = (24 + Math.random() * 18) * MB
  const rawDuration = (totalBytes / speed) * 1000
  return Math.round(Math.min(MAX_DOWNLOAD_MS, Math.max(MIN_DOWNLOAD_MS, rawDuration)))
}

function locateProgress(
  files: DownloadFilePlan[],
  bytes: number,
  totalBytes: number,
): { currentFile: string | null; currentFileBytes: number; currentFileTotal: number; filesDone: number } {
  if (bytes >= totalBytes) {
    return { currentFile: null, currentFileBytes: 0, currentFileTotal: 0, filesDone: files.length }
  }
  let cumulative = 0
  let filesDone = 0
  for (const file of files) {
    const end = cumulative + file.size
    if (bytes >= end) {
      filesDone += 1
      cumulative = end
      continue
    }
    return {
      currentFile: file.localName,
      currentFileBytes: Math.max(0, bytes - cumulative),
      currentFileTotal: file.size,
      filesDone,
    }
  }
  return { currentFile: null, currentFileBytes: 0, currentFileTotal: 0, filesDone: files.length }
}

function progressPayload(
  job: DownloadJob,
  status: DownloadStatus,
  bytes: number,
  speedBps: number,
  averageSpeedBps: number,
  elapsedMs: number,
): DownloadProgress {
  const location = locateProgress(job.files, bytes, job.totalBytes)
  const preparing = status === 'preparing'
  const firstFile = job.files[0]
  return {
    jobId: job.jobId,
    status,
    bytesDownloaded: bytes,
    totalBytes: job.totalBytes,
    speedBps,
    averageSpeedBps,
    currentFile: preparing ? (firstFile?.localName ?? null) : location.currentFile,
    currentFileBytes: preparing ? 0 : location.currentFileBytes,
    currentFileTotal: preparing ? (firstFile?.size ?? 0) : location.currentFileTotal,
    filesDone: preparing ? 0 : location.filesDone,
    filesTotal: job.filesTotal,
    destination: job.destination,
    elapsedMs,
    error: null,
  }
}

function scheduleTick(job: DownloadJob): void {
  job.timer = setTimeout(() => {
    job.timer = null
    runTick(job)
  }, TICK_MS)
}

function finishJob(job: DownloadJob, now: number): void {
  if (job.finished || job.cancelled) return
  job.finished = true
  if (job.timer !== null) {
    clearTimeout(job.timer)
    job.timer = null
  }
  const elapsed = Math.max(0, now - job.startTime)
  const averageSpeedBps = elapsed > 0 ? Math.round(job.totalBytes / (elapsed / 1000)) : 0
  job.bytesDownloaded = job.totalBytes
  job.lastTickTime = now
  job.lastTickBytes = job.totalBytes
  job.smoothedSpeed = 0
  activeJobs.delete(job.jobId)
  emitProgress(progressPayload(job, 'completed', job.totalBytes, 0, averageSpeedBps, elapsed))
}

function runTick(job: DownloadJob): void {
  if (job.cancelled || job.finished) return
  const now = Date.now()
  const elapsed = Math.max(0, now - job.startTime)
  if (elapsed >= job.durationMs) {
    finishJob(job, now)
    return
  }
  if (job.totalBytes === 0) {
    // Nothing to stream (e.g. only empty folders): wait out the short delay.
    scheduleTick(job)
    return
  }
  const fraction = Math.min(1, elapsed / job.durationMs)
  let bytes = Math.floor(job.totalBytes * fraction)
  if (bytes < job.bytesDownloaded) bytes = job.bytesDownloaded
  if (bytes >= job.totalBytes) {
    finishJob(job, now)
    return
  }
  const deltaTime = Math.max(1, now - job.lastTickTime)
  const deltaBytes = Math.max(0, bytes - job.lastTickBytes)
  const instantSpeed = (deltaBytes * 1000) / deltaTime
  job.smoothedSpeed = job.smoothedSpeed > 0 ? job.smoothedSpeed * 0.6 + instantSpeed * 0.4 : instantSpeed
  const speedBps = Math.max(0, Math.round(job.smoothedSpeed))
  const averageSpeedBps = elapsed > 0 ? Math.max(0, Math.round(bytes / (elapsed / 1000))) : 0
  job.bytesDownloaded = bytes
  job.lastTickTime = now
  job.lastTickBytes = bytes
  emitProgress(progressPayload(job, 'downloading', bytes, speedBps, averageSpeedBps, elapsed))
  scheduleTick(job)
}

// ---------------------------------------------------------------------------
// Simulated latency
// ---------------------------------------------------------------------------

function isTestEnvironment(): boolean {
  try {
    return typeof process !== 'undefined' && process.env?.NODE_ENV === 'test'
  } catch {
    return false
  }
}

const TEST_ENVIRONMENT = isTestEnvironment()

/**
 * Waits a short, human-noticeable time so loading states are exercised in the
 * preview. Unit tests skip the wait to stay fast.
 */
function simulateLatency(minMs: number, maxMs: number): Promise<void> {
  if (TEST_ENVIRONMENT) return Promise.resolve()
  const ms = Math.round(minMs + Math.random() * (maxMs - minMs))
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

// ---------------------------------------------------------------------------
// Backend implementation
// ---------------------------------------------------------------------------

export const mockBackend: Backend = {
  listDevices: async () => {
    await simulateLatency(60, 110)
    return [{ ...MOCK_DEVICE }]
  },

  listDirectory: async (device, path) => {
    await simulateLatency(60, 120)
    const normalized = normalizeRemotePath(path)
    const node = resolveNode(normalized)
    if (!node) throw new Error(`The folder "${normalized}" doesn't exist on this device.`)
    if (node.kind !== 'folder') throw new Error(`"${normalized}" is a file, not a folder.`)
    const entries: FileEntry[] = []
    for (const child of nodes.values()) {
      if (parentRemotePath(child.path) === normalized) entries.push(toEntry(child))
    }
    const listing: DirectoryListing = {
      device,
      path: normalized,
      parent: parentRemotePath(normalized),
      entries,
    }
    return listing
  },

  getFolderSizes: async (_device, paths) => {
    await simulateLatency(50, 110)
    const result: Record<string, number> = {}
    for (const raw of paths) {
      // This call must never reject: a bad path is simply omitted.
      try {
        const normalized = normalizeRemotePath(raw)
        const node = resolveNode(normalized)
        if (!node) continue
        result[normalized] = node.kind === 'folder' ? subtreeStats(normalized).bytes : node.size
      } catch {
        // Ignore malformed input and keep resolving the remaining paths.
      }
    }
    return result
  },

  getStorageInfo: async (_device) => {
    await simulateLatency(40, 90)
    const info: StorageInfo = {
      totalBytes: STORAGE_TOTAL_BYTES,
      usedBytes: STORAGE_USED_BYTES,
      availableBytes: STORAGE_AVAILABLE_BYTES,
    }
    return info
  },

  getItemDetails: async (_device, path) => {
    await simulateLatency(50, 100)
    const normalized = normalizeRemotePath(path)
    const node = requireNode(normalized)
    if (node.kind === 'folder') {
      const stats = subtreeStats(normalized)
      const details: ItemDetails = {
        path: normalized,
        name: node.name,
        kind: 'folder',
        size: stats.bytes,
        modified: node.modified,
        permissions: 'rwxrwx---',
        owner: 'root',
        group: 'everybody',
        fileCount: stats.files,
        folderCount: stats.folders,
      }
      return details
    }
    return {
      path: normalized,
      name: node.name,
      kind: 'file',
      size: node.size,
      modified: node.modified,
      permissions: 'rw-rw----',
      owner: 'root',
      group: 'everybody',
      fileCount: null,
      folderCount: null,
    }
  },

  createFolder: async (_device, parent, name) => {
    await simulateLatency(90, 160)
    const parentPath = normalizeRemotePath(parent)
    const parentNode = resolveNode(parentPath)
    if (!parentNode) throw new Error(`The folder "${parentPath}" doesn't exist on this device.`)
    if (parentNode.kind !== 'folder') throw new Error(`"${parentPath}" is a file, not a folder.`)
    const desired = validateName(name)
    const path = joinRemotePath(parentPath, desired)
    if (nodes.has(path)) {
      throw new Error(`A file or folder named "${desired}" already exists in ${parentPath}.`)
    }
    const timestamp = nowSeconds()
    const node: MockNode = { name: desired, path, kind: 'folder', size: 0, modified: timestamp }
    nodes.set(path, node)
    touchParent(path, timestamp)
    return toEntry(node)
  },

  renameItem: async (_device, path, newName) => {
    await simulateLatency(90, 160)
    const normalized = normalizeRemotePath(path)
    const node = requireNode(normalized)
    assertMutable(normalized, 'rename')
    const cleanName = validateName(newName)
    if (cleanName === node.name) return toEntry(node)
    const parent = parentRemotePath(normalized)
    if (parent === null) throw new Error("The device root can't be renamed.")
    const targetPath = joinRemotePath(parent, cleanName)
    if (nodes.has(targetPath)) {
      throw new Error(`An item named "${cleanName}" already exists in this folder.`)
    }
    moveSubtree(normalized, targetPath, cleanName)
    touchParent(targetPath, nowSeconds())
    const renamed = nodes.get(targetPath)
    if (!renamed) throw new Error(`"${normalized}" could not be renamed.`)
    return toEntry(renamed)
  },

  deleteItems: async (_device, paths) => {
    await simulateLatency(100, 180)
    const uniquePaths: string[] = []
    for (const raw of paths) {
      const normalized = normalizeRemotePath(raw)
      if (!uniquePaths.includes(normalized)) uniquePaths.push(normalized)
    }
    // Validate everything before touching the tree so a bad path can't leave
    // a partially deleted selection behind.
    for (const path of uniquePaths) {
      if (!resolveNode(path)) throw new Error(`"${path}" doesn't exist on this device.`)
      assertMutable(path, 'delete')
    }
    if (uniquePaths.length === 0) return
    const timestamp = nowSeconds()
    const parents = new Set<string>()
    for (const path of uniquePaths) {
      const parent = parentRemotePath(path)
      if (parent) parents.add(parent)
    }
    removePaths(uniquePaths)
    for (const parent of parents) {
      const folder = nodes.get(parent)
      if (folder) nodes.set(parent, { ...folder, modified: timestamp })
    }
  },

  pasteItems: async (_device, sources, destDir, cut) => {
    await simulateLatency(110, 190)
    const verb = cut ? 'move' : 'copy'
    const destination = normalizeRemotePath(destDir)
    const destNode = resolveNode(destination)
    if (!destNode) throw new Error(`The destination folder "${destination}" doesn't exist on this device.`)
    if (destNode.kind !== 'folder') throw new Error(`"${destination}" is a file, not a folder.`)

    const normalizedSources: string[] = []
    for (const raw of sources) {
      const source = normalizeRemotePath(raw)
      if (!normalizedSources.includes(source)) normalizedSources.push(source)
    }
    if (normalizedSources.length === 0) return { newPaths: [] }

    // Validate the whole batch before mutating anything.
    for (let index = 0; index < normalizedSources.length; index += 1) {
      const source = normalizedSources[index]
      const node = resolveNode(source)
      if (!node) throw new Error(`"${source}" doesn't exist on this device.`)
      if (cut) assertMutable(source, 'move')
      if (node.kind === 'folder' && isSameOrDescendant(destination, source)) {
        throw new Error(`You can't ${verb} a folder into itself.`)
      }
      if (cut && parentRemotePath(source) === destination) {
        throw new Error(`"${node.name}" is already in "${destination}".`)
      }
      for (let other = 0; other < normalizedSources.length; other += 1) {
        if (other === index) continue
        const candidate = normalizedSources[other]
        if (candidate !== source && isSameOrDescendant(candidate, source)) {
          throw new Error(`You can't ${verb} a folder and its contents at the same time.`)
        }
      }
    }

    const timestamp = nowSeconds()
    const newPaths: string[] = []
    for (const source of normalizedSources) {
      const node = nodes.get(source)
      if (!node) continue
      const finalName = uniqueRemoteName(destination, node.name, node.kind === 'folder')
      const target = joinRemotePath(destination, finalName)
      if (cut) {
        moveSubtree(source, target, finalName)
      } else {
        copySubtree(source, target, timestamp)
      }
      newPaths.push(target)
    }

    if (cut) {
      for (const source of normalizedSources) {
        touchParent(source, timestamp)
      }
    }
    const destFolder = nodes.get(destination)
    if (destFolder) nodes.set(destination, { ...destFolder, modified: timestamp })
    const result: PasteResult = { newPaths }
    return result
  },

  readTextFile: async (_device, path) => {
    await simulateLatency(50, 100)
    const normalized = normalizeRemotePath(path)
    const node = requireNode(normalized)
    if (node.kind === 'folder') throw new Error(`"${normalized}" is a folder, not a file.`)
    if (node.size > MAX_EDITABLE_BYTES) {
      throw new Error(`"${node.name}" is too large to open in the editor (max 2 MB).`)
    }
    if (node.content === undefined) {
      if (node.size !== 0) throw new Error(`"${node.name}" isn't a plain-text file.`)
      const empty: TextFile = { content: '', size: 0, modified: node.modified }
      return empty
    }
    const file: TextFile = { content: node.content, size: node.size, modified: node.modified }
    return file
  },

  writeTextFile: async (_device, path, content) => {
    await simulateLatency(80, 140)
    const normalized = normalizeRemotePath(path)
    const node = requireNode(normalized)
    if (node.kind === 'folder') throw new Error(`"${normalized}" is a folder, not a file.`)
    const size = utf8ByteLength(content)
    if (size > MAX_EDITABLE_BYTES) {
      throw new Error(`"${node.name}" is too large to save (max 2 MB).`)
    }
    const updated: MockNode = { ...node, content, size, modified: nowSeconds() }
    nodes.set(normalized, updated)
    return toEntry(updated)
  },

  startDownload: async (_device, paths, destDir) => {
    await simulateLatency(70, 130)
    const destination = normalizeLocalDir(destDir)
    if (!destination) throw new Error('Choose a download folder first.')
    if (paths.length === 0) throw new Error('Select at least one file or folder to download.')

    const files: MockNode[] = []
    const seen = new Set<string>()
    for (const raw of paths) {
      const source = normalizeRemotePath(raw)
      const node = resolveNode(source)
      if (!node) throw new Error(`"${source}" doesn't exist on this device.`)
      collectFiles(node, files, seen)
    }

    const destKey = destination.toLowerCase()
    const plan: DownloadFilePlan[] = files.map((file) => ({
      remotePath: file.path,
      localName: uniqueLocalName(destKey, file.name),
      size: file.size,
    }))
    const totalBytes = plan.reduce((sum, file) => sum + file.size, 0)
    const startTime = Date.now()
    downloadJobSequence += 1
    const job: DownloadJob = {
      jobId: `demo-download-${downloadJobSequence}`,
      files: plan,
      totalBytes,
      filesTotal: plan.length,
      destination,
      durationMs: computeDownloadDuration(totalBytes),
      startTime,
      timer: null,
      bytesDownloaded: 0,
      lastTickTime: startTime,
      lastTickBytes: 0,
      smoothedSpeed: 0,
      cancelled: false,
      finished: false,
    }
    activeJobs.set(job.jobId, job)
    emitProgress(progressPayload(job, 'preparing', 0, 0, 0, 0))
    scheduleTick(job)
    const started: DownloadStart = { jobId: job.jobId }
    return started
  },

  cancelDownload: async (jobId) => {
    const job = activeJobs.get(jobId)
    if (!job || job.cancelled || job.finished) return
    job.cancelled = true
    if (job.timer !== null) {
      clearTimeout(job.timer)
      job.timer = null
    }
    const now = Date.now()
    const elapsed = Math.max(0, now - job.startTime)
    const averageSpeedBps = elapsed > 0 ? Math.round(job.bytesDownloaded / (elapsed / 1000)) : 0
    activeJobs.delete(jobId)
    emitProgress(progressPayload(job, 'cancelled', job.bytesDownloaded, 0, averageSpeedBps, elapsed))
  },

  defaultDownloadDir: async () => {
    await simulateLatency(20, 50)
    return DEMO_DOWNLOAD_DIR
  },

  revealDownload: async (_path) => {
    await simulateLatency(30, 60)
  },

  pickFolder: async (current) => {
    await simulateLatency(60, 120)
    const normalized = normalizeLocalDir(current)
    if (!normalized) return DEMO_DOWNLOAD_DIR
    if (normalized === DEMO_DOWNLOAD_DIR) return DEMO_DESKTOP_DIR
    return normalized
  },

  onDownloadProgress: async (handler) => {
    progressHandlers.add(handler)
    return () => {
      progressHandlers.delete(handler)
    }
  },
}

/**
 * Test-only helper: restores the pristine demo filesystem and clears download
 * jobs, timers, listeners and name reservations. Not used by the UI.
 */
export function __resetMockForTests(): void {
  for (const job of activeJobs.values()) {
    if (job.timer !== null) clearTimeout(job.timer)
    job.timer = null
    job.cancelled = true
  }
  activeJobs.clear()
  progressHandlers.clear()
  downloadNameSets.clear()
  downloadJobSequence = 0
  nodes = buildSeedNodes()
}
