//! Parsers for the textual output of adb and toybox tools.
//!
//! All parsers are pure functions so they can be unit tested without a device.

use crate::models::{DeviceInfo, FileKind, StorageInfo};

/// Parse `adb devices -l`.
///
/// Example lines:
/// ```text
/// List of devices attached
/// 10.251.186.81:5555     device product:m51nsxx model:SM_M515F device:m51 transport_id:1
/// emulator-5554          unauthorized
/// 192.168.1.4:5555       offline
/// ????????????           no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html]
/// R58M12345AB            recovery product:beyond1lte model:SM_G973F device:beyond1lte transport_id:2
/// ```
pub fn parse_devices(output: &str) -> Vec<DeviceInfo> {
    let mut devices = Vec::new();
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with('*')
            || line.starts_with("List of devices")
            || line.starts_with("adb:")
            || line.starts_with("adb server")
        {
            continue;
        }
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 2 {
            continue;
        }
        let serial = tokens[0];
        if serial.is_empty() || serial == "List" {
            continue;
        }

        let (state, extras_start) = if tokens[1] == "no"
            && tokens
                .get(2)
                .map(|t| t.starts_with("permissions"))
                .unwrap_or(false)
        {
            ("no permissions".to_string(), 3)
        } else {
            (tokens[1].to_string(), 2)
        };

        let mut model = None;
        let mut product = None;
        let mut device = None;
        let mut transport_id = None;
        for token in tokens.iter().skip(extras_start) {
            if let Some((key, value)) = token.split_once(':') {
                if value.is_empty() {
                    continue;
                }
                match key {
                    "model" => model = Some(value.to_string()),
                    "product" => product = Some(value.to_string()),
                    "device" => device = Some(value.to_string()),
                    "transport_id" => transport_id = Some(value.to_string()),
                    _ => {}
                }
            }
        }

        let is_network = serial.contains(':') || serial.contains("_adb-tls-connect");
        devices.push(DeviceInfo {
            serial: serial.to_string(),
            state,
            model,
            product,
            device,
            transport_id,
            is_network,
        });
    }
    devices
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListingRecord {
    pub kind: FileKind,
    pub size: u64,
    pub modified: Option<i64>,
    pub name: String,
}

/// Parse one line of `stat -Lc '%F|%s|%Y|%n'`.
///
/// `splitn(4, '|')` keeps any `|` characters inside the file name intact.
pub fn parse_listing_line(line: &str) -> Option<ListingRecord> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    if line.is_empty() {
        return None;
    }
    let mut parts = line.splitn(4, '|');
    let type_field = parts.next()?;
    let size_field = parts.next()?;
    let time_field = parts.next()?;
    let name = parts.next()?;
    if name.is_empty() {
        return None;
    }
    let kind = if type_field.starts_with("directory") {
        FileKind::Folder
    } else {
        FileKind::File
    };
    let parsed_size = parse_u64(size_field).unwrap_or(0);
    let size = if kind == FileKind::Folder { 0 } else { parsed_size };
    let modified = parse_i64(time_field);
    Some(ListingRecord {
        kind,
        size,
        modified,
        name: name.to_string(),
    })
}

/// Parse `%F|%s|%Y` (used after mkdir / mv / write).
pub fn parse_type_size_time(line: &str) -> Option<(FileKind, u64, Option<i64>)> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.is_empty() {
        return None;
    }
    let mut parts = line.splitn(3, '|');
    let type_field = parts.next()?;
    let size_field = parts.next()?;
    let time_field = parts.next()?;
    let kind = if type_field.starts_with("directory") {
        FileKind::Folder
    } else {
        FileKind::File
    };
    let size = parse_u64(size_field)?;
    Some((kind, size, parse_i64(time_field)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsStat {
    pub kind: FileKind,
    pub size: u64,
    pub modified: Option<i64>,
    pub mode: String,
    pub owner: String,
    pub group: String,
}

/// Parse `stat -Lc '%F|%s|%Y|%a|%U|%G'`.
pub fn parse_details_stat(line: &str) -> Option<DetailsStat> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.is_empty() {
        return None;
    }
    let parts: Vec<&str> = line.splitn(6, '|').collect();
    if parts.len() < 6 {
        return None;
    }
    let kind = if parts[0].starts_with("directory") {
        FileKind::Folder
    } else {
        FileKind::File
    };
    let owner = parts[4].trim();
    let group = parts[5].trim();
    Some(DetailsStat {
        kind,
        size: parse_u64(parts[1])?,
        modified: parse_i64(parts[2]),
        mode: parts[3].trim().to_string(),
        owner: if owner.is_empty() {
            "unknown".to_string()
        } else {
            owner.to_string()
        },
        group: if group.is_empty() {
            "unknown".to_string()
        } else {
            group.to_string()
        },
    })
}

/// Convert an octal mode (`660`, `0755`) to an `ls`-style string (`rw-rw----`).
/// Returns the input unchanged when it is not valid octal.
pub fn parse_permissions(mode: &str) -> String {
    let trimmed = mode.trim();
    let Ok(bits) = u32::from_str_radix(trimmed, 8) else {
        return trimmed.to_string();
    };
    let special = (bits >> 9) & 0o7;
    let perms = bits & 0o777;
    let mut out = String::with_capacity(9);
    for (index, shift) in [6u32, 3, 0].into_iter().enumerate() {
        let triad = (perms >> shift) & 0o7;
        let read = triad & 0o4 != 0;
        let write = triad & 0o2 != 0;
        let execute = triad & 0o1 != 0;
        let special_set = (special >> (2 - index as u32)) & 1 != 0;
        out.push(if read { 'r' } else { '-' });
        out.push(if write { 'w' } else { '-' });
        out.push(match (execute, special_set) {
            (true, true) => {
                if index == 2 {
                    't'
                } else {
                    's'
                }
            }
            (false, true) => {
                if index == 2 {
                    'T'
                } else {
                    'S'
                }
            }
            (true, false) => 'x',
            (false, false) => '-',
        });
    }
    out
}

/// Parse one line of `du -sb`: `<bytes>\t<path>`.
pub fn parse_du_line(line: &str) -> Option<(u64, String)> {
    let line = line.trim_end_matches(['\r', '\n']);
    let (size_part, path) = line.split_once('\t')?;
    let size = size_part.trim().parse::<u64>().ok()?;
    if path.is_empty() {
        return None;
    }
    Some((size, path.to_string()))
}

/// Parse a `df -k` number token that may carry a unit suffix (`12G`, `5M`).
pub fn parse_size_token(token: &str) -> Option<u64> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = trimmed.parse::<u64>() {
        return Some(value);
    }
    let last = trimmed.chars().next_back()?;
    let (number_part, power) = if last.is_ascii_digit() {
        (trimmed, 0i32)
    } else {
        let exponent = match last.to_ascii_uppercase() {
            'K' => 1,
            'M' => 2,
            'G' => 3,
            'T' => 4,
            'P' => 5,
            'E' => 6,
            _ => return None,
        };
        (&trimmed[..trimmed.len() - last.len_utf8()], exponent)
    };
    let value = number_part.parse::<f64>().ok()?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    let scaled = value * 1024f64.powi(power);
    if !scaled.is_finite() || scaled > u64::MAX as f64 {
        return None;
    }
    Some(scaled.round() as u64)
}

/// Convert one `df` size token into bytes.
///
/// Plain numbers are 1K blocks (from `df -k`) and are multiplied by 1024.
/// Tokens with a unit suffix (`112G`, `5M`) are already byte quantities and
/// must not be multiplied again.
fn parse_df_size_token(token: &str) -> Option<u64> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        let blocks = trimmed.parse::<u64>().ok()?;
        return Some(blocks.saturating_mul(1024));
    }
    parse_size_token(trimmed)
}

/// Parse `df -k /sdcard` output into [`StorageInfo`] (values in bytes).
///
/// Works for wrapped lines and for wrapped mount points: all non-header tokens
/// are flattened and the three numbers preceding the `NN%` token are used.
/// Plain `df -k` numbers are 1K blocks and are multiplied by 1024; suffixed
/// tokens such as `112G` are already bytes.
pub fn parse_df(output: &str) -> Option<StorageInfo> {
    let mut tokens: Vec<&str> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("Filesystem") {
            continue;
        }
        tokens.extend(trimmed.split_whitespace());
    }
    let percent_index = tokens.iter().rposition(|token| {
        token
            .strip_suffix('%')
            .map(|n| !n.is_empty() && n.parse::<f64>().is_ok())
            .unwrap_or(false)
    })?;
    if percent_index < 3 {
        return None;
    }
    let total_bytes = parse_df_size_token(tokens[percent_index - 3])?;
    let used_bytes = parse_df_size_token(tokens[percent_index - 2])?;
    let available_bytes = parse_df_size_token(tokens[percent_index - 1])?;
    Some(StorageInfo {
        total_bytes,
        used_bytes,
        available_bytes,
    })
}

fn parse_u64(field: &str) -> Option<u64> {
    field.trim().parse::<u64>().ok()
}

fn parse_i64(field: &str) -> Option<i64> {
    let trimmed = field.trim();
    if trimmed.is_empty() {
        return None;
    }
    trimmed.parse::<i64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_device_list_with_network_usb_and_special_states() {
        let output = "\
List of devices attached
10.251.186.81:5555     device product:m51nsxx model:SM_M515F device:m51 transport_id:1
R58M12345AB            device usb:1-1 product:beyond1lte model:SM_G973F device:beyond1lte transport_id:2
emulator-5554          unauthorized
192.168.1.20:5555      offline
adb-ABC123-XYZ._adb-tls-connect._tcp device model:Pixel_7 transport_id:4
????????????           no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html]
R58M00000AB            recovery product:star2qlte model:SM_G965F device:star2qlte transport_id:5
R58M00001AB            sideload
";
        let devices = parse_devices(output);
        assert_eq!(devices.len(), 8);

        let wifi = &devices[0];
        assert_eq!(wifi.serial, "10.251.186.81:5555");
        assert_eq!(wifi.state, "device");
        assert_eq!(wifi.model.as_deref(), Some("SM_M515F"));
        assert_eq!(wifi.product.as_deref(), Some("m51nsxx"));
        assert_eq!(wifi.device.as_deref(), Some("m51"));
        assert_eq!(wifi.transport_id.as_deref(), Some("1"));
        assert!(wifi.is_network);

        let usb = &devices[1];
        assert_eq!(usb.serial, "R58M12345AB");
        assert_eq!(usb.model.as_deref(), Some("SM_G973F"));
        assert_eq!(usb.transport_id.as_deref(), Some("2"));
        assert!(!usb.is_network);

        let unauthorized = &devices[2];
        assert_eq!(unauthorized.state, "unauthorized");
        assert!(unauthorized.model.is_none());
        assert!(unauthorized.product.is_none());
        assert!(unauthorized.device.is_none());
        assert!(unauthorized.transport_id.is_none());
        assert!(!unauthorized.is_network);

        assert_eq!(devices[3].state, "offline");
        assert_eq!(devices[4].state, "device");
        assert_eq!(devices[4].model.as_deref(), Some("Pixel_7"));
        assert!(devices[4].is_network);

        let no_perms = &devices[5];
        assert_eq!(no_perms.state, "no permissions");
        assert_eq!(no_perms.serial, "????????????");
        assert!(no_perms.model.is_none());

        assert_eq!(devices[6].state, "recovery");
        assert_eq!(devices[6].model.as_deref(), Some("SM_G965F"));
        assert_eq!(devices[7].state, "sideload");
        assert!(!devices[7].is_network);
    }

    #[test]
    fn parses_empty_and_noisy_device_lists() {
        assert!(parse_devices("List of devices attached\n\n").is_empty());
        assert!(parse_devices("").is_empty());
        let noisy = "* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\nadb server version (41) doesn't match this client (37); killing...\nemulator-5554\tdevice\n";
        let devices = parse_devices(noisy);
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].serial, "emulator-5554");
        assert_eq!(devices[0].state, "device");
    }

    #[test]
    fn parses_listing_lines_including_pipes_hidden_and_unicode() {
        let folder = parse_listing_line("directory|3488|1797963634|sub dir").unwrap();
        assert_eq!(folder.kind, FileKind::Folder);
        assert_eq!(folder.size, 0);
        assert_eq!(folder.modified, Some(1797963634));
        assert_eq!(folder.name, "sub dir");

        let broken = parse_listing_line("broken symbolic link|10|1700000000|dangling").unwrap();
        assert_eq!(broken.kind, FileKind::File);
        assert_eq!(broken.size, 10);

        let pipe = parse_listing_line("regular file|42|1700000000|we|ird|name.txt").unwrap();
        assert_eq!(pipe.kind, FileKind::File);
        assert_eq!(pipe.size, 42);
        assert_eq!(pipe.name, "we|ird|name.txt");

        let hidden = parse_listing_line("regular file|1|1700000000|.hidden").unwrap();
        assert_eq!(hidden.name, ".hidden");

        let unicode = parse_listing_line("regular file|7|1700000000|uni-üñî-😀.txt").unwrap();
        assert_eq!(unicode.name, "uni-üñî-😀.txt");
        assert_eq!(unicode.modified, Some(1700000000));

        let no_time = parse_listing_line("regular file|0||empty.txt").unwrap();
        assert_eq!(no_time.modified, None);
        assert_eq!(no_time.size, 0);

        assert!(parse_listing_line("").is_none());
        assert!(parse_listing_line("garbage").is_none());
        assert!(parse_listing_line("regular file|1|2|").is_none());
    }

    #[test]
    fn parses_type_size_time_for_mutations() {
        let (kind, size, modified) = parse_type_size_time("regular file|123|1700000001").unwrap();
        assert_eq!(kind, FileKind::File);
        assert_eq!(size, 123);
        assert_eq!(modified, Some(1700000001));

        let (kind, size, modified) = parse_type_size_time("directory|4096|1700000002").unwrap();
        assert_eq!(kind, FileKind::Folder);
        assert_eq!(size, 4096);
        assert_eq!(modified, Some(1700000002));

        let (_, _, modified) = parse_type_size_time("regular empty file|0|").unwrap();
        assert_eq!(modified, None);
        assert!(parse_type_size_time("nope").is_none());
        assert!(parse_type_size_time("").is_none());
    }

    #[test]
    fn parses_item_details_stat_lines() {
        let stat = parse_details_stat("regular file|508033|1700000003|660|root|everybody").unwrap();
        assert_eq!(stat.kind, FileKind::File);
        assert_eq!(stat.size, 508033);
        assert_eq!(stat.modified, Some(1700000003));
        assert_eq!(stat.mode, "660");
        assert_eq!(stat.owner, "root");
        assert_eq!(stat.group, "everybody");

        let dir = parse_details_stat("directory|8192|1797894726|770|root|everybody").unwrap();
        assert_eq!(dir.kind, FileKind::Folder);
        assert_eq!(dir.size, 8192);
        assert_eq!(dir.mode, "770");

        assert!(parse_details_stat("too|few|fields").is_none());
        assert!(parse_details_stat("").is_none());
    }

    #[test]
    fn converts_octal_modes_to_rwx_strings() {
        assert_eq!(parse_permissions("660"), "rw-rw----");
        assert_eq!(parse_permissions("755"), "rwxr-xr-x");
        assert_eq!(parse_permissions("644"), "rw-r--r--");
        assert_eq!(parse_permissions("770"), "rwxrwx---");
        assert_eq!(parse_permissions("000"), "---------");
        assert_eq!(parse_permissions("777"), "rwxrwxrwx");
        assert_eq!(parse_permissions("4755"), "rwsr-xr-x");
        assert_eq!(parse_permissions("2755"), "rwxr-sr-x");
        assert_eq!(parse_permissions("1777"), "rwxrwxrwt");
        assert_eq!(parse_permissions("4644"), "rwSr--r--");
        assert_eq!(parse_permissions("not-octal"), "not-octal");
    }

    #[test]
    fn parses_du_output() {
        assert_eq!(
            parse_du_line("20941\t/sdcard/Download/afe probe"),
            Some((20941, "/sdcard/Download/afe probe".to_string()))
        );
        assert_eq!(
            parse_du_line("0\t/sdcard/Download/empty\r\n"),
            Some((0, "/sdcard/Download/empty".to_string()))
        );
        assert_eq!(
            parse_du_line("12\t/sdcard/we|ird; 'name' $x"),
            Some((12, "/sdcard/we|ird; 'name' $x".to_string()))
        );
        assert_eq!(parse_du_line("du: /nope: No such file or directory"), None);
        assert_eq!(parse_du_line("not a number\t/path"), None);
        assert_eq!(parse_du_line("12\t"), None);
    }

    #[test]
    fn parses_df_for_single_wrapped_and_suffixed_output() {
        let standard = "Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/fuse      114971516 90984912  23855532  80% /storage/emulated\n";
        let info = parse_df(standard).unwrap();
        assert_eq!(info.total_bytes, 114971516 * 1024);
        assert_eq!(info.used_bytes, 90984912 * 1024);
        assert_eq!(info.available_bytes, 23855532 * 1024);

        // Filesystem name wrapped onto its own line.
        let wrapped = "Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/block/dm-9\n               115938432 93164256  22774176  81% /storage/emulated/0\n";
        let info = parse_df(wrapped).unwrap();
        assert_eq!(info.total_bytes, 115938432 * 1024);
        assert_eq!(info.used_bytes, 93164256 * 1024);
        assert_eq!(info.available_bytes, 22774176 * 1024);

        // Every row wrapped into two lines (mount point on its own line).
        let fully_wrapped = "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 100 40 60\n80%\n/storage/emulated\n";
        let info = parse_df(fully_wrapped).unwrap();
        assert_eq!(info.total_bytes, 100 * 1024);
        assert_eq!(info.used_bytes, 40 * 1024);
        assert_eq!(info.available_bytes, 60 * 1024);

        // Suffixed tokens are already byte quantities (e.g. `112G`) and must
        // not be multiplied by 1024 again, unlike plain 1K-block counts.
        let suffixed = "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 112G 88.5G 23.5G 79% /data\n";
        let info = parse_df(suffixed).unwrap();
        let gib = 1024u64 * 1024 * 1024;
        assert_eq!(info.total_bytes, 112 * gib);
        assert_eq!(info.used_bytes, (88.5 * gib as f64).round() as u64);
        assert_eq!(info.available_bytes, (23.5 * gib as f64).round() as u64);
        // Mixed plain and suffixed tokens are handled independently.
        let mixed = "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 1000 1G 500M 50% /data\n";
        let info = parse_df(mixed).unwrap();
        assert_eq!(info.total_bytes, 1000 * 1024);
        assert_eq!(info.used_bytes, gib);
        assert_eq!(info.available_bytes, 500 * 1024 * 1024);

        assert!(parse_df("").is_none());
        assert!(parse_df("Filesystem 1K-blocks Used Available Use% Mounted on\n").is_none());
        assert!(parse_df("garbage output without numbers").is_none());
        assert!(parse_df("Filesystem x y z 10% /mnt\n").is_none());
    }

    #[test]
    fn parses_size_tokens() {
        assert_eq!(parse_size_token("1024"), Some(1024));
        assert_eq!(parse_size_token("2K"), Some(2048));
        assert_eq!(parse_size_token("3M"), Some(3 * 1024 * 1024));
        assert_eq!(parse_size_token("1.5G"), Some((1.5 * 1024.0 * 1024.0 * 1024.0) as u64));
        assert_eq!(parse_size_token("2t"), Some(2 * 1024u64.pow(4)));
        assert_eq!(parse_size_token("-5"), None);
        assert_eq!(parse_size_token("abc"), None);
        assert_eq!(parse_size_token("12X"), None);
        assert_eq!(parse_size_token(""), None);
    }
}
