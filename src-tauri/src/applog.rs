//! The app's log file (autonomous plan AM7.7): what went wrong while nobody watched,
//! kept where it can be read afterwards. Before it, a warning from the page went to
//! a DevTools console nobody had open, and was gone with the page.
//!
//! - `logs/workbench.log` in the app-data folder (`workbench.dev.log` for a debug
//!   build, like the databases). Over [`MAX_BYTES`] it moves to `….1.log` (the one
//!   before is dropped), so the two hold the last few MB.
//! - The page sends its warnings and errors, uncaught ones included, in batches
//!   ([`app_log_write`]; `src/state/appLog.ts`). Its lines come with their time.
//! - This side writes its own lines with [`note`]: a panic (the hook from
//!   [`install`]) and the renderer watchdog's recoveries, which reload the page.
//! - [`app_log_tail`] reads the end back, for a run's diagnostics file.
//!
//! Times are UTC (`2026-12-06T14:03:22.123Z`), the page's and this side's alike.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

/// Past this the file moves aside and a new one starts.
const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// The most lines one call writes (a page in a loop of errors can't fill the disk).
const BATCH_MAX: usize = 500;
/// The longest line kept.
const LINE_MAX: usize = 8_000;

const NAME: &str = if cfg!(debug_assertions) { "workbench.dev" } else { "workbench" };

/// The log file, once [`install`] has run.
static FILE: OnceLock<PathBuf> = OnceLock::new();
/// One writer at a time, the rotation included.
static WRITING: Mutex<()> = Mutex::new(());

pub fn path(app_data: &Path) -> PathBuf {
    app_data.join("logs").join(format!("{NAME}.log"))
}

fn previous(file: &Path) -> PathBuf {
    file.with_file_name(format!("{NAME}.1.log"))
}

/// `ms` since the epoch as `2026-12-06T14:03:22.123Z`.
pub fn stamp(ms: u128) -> String {
    let secs = (ms / 1000) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Days to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem / 60 % 60, rem % 60, ms % 1000)
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn clip(line: &str) -> String {
    let one = line.replace('\r', "");
    if one.len() <= LINE_MAX {
        return one;
    }
    let mut end = LINE_MAX;
    while !one.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… ({} bytes)", &one[..end], one.len())
}

/// Add `lines` to `file`, moving it aside first when it's past [`MAX_BYTES`].
pub fn append(file: &Path, lines: &[String]) -> io::Result<()> {
    let _held = WRITING.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::metadata(file).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        let old = previous(file);
        let _ = fs::remove_file(&old);
        fs::rename(file, &old)?;
    }
    let mut f = OpenOptions::new().create(true).append(true).open(file)?;
    let mut text = String::new();
    for l in lines.iter().take(BATCH_MAX) {
        text.push_str(&clip(l));
        text.push('\n');
    }
    if lines.len() > BATCH_MAX {
        text.push_str(&format!("{} … {} more lines dropped\n", stamp(now_ms()), lines.len() - BATCH_MAX));
    }
    f.write_all(text.as_bytes())
}

/// The last `n` lines, the moved-aside file's included when the current one is short.
pub fn tail(file: &Path, n: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    for p in [previous(file), file.to_path_buf()] {
        if let Ok(t) = fs::read_to_string(&p) {
            lines.extend(t.lines().map(str::to_owned));
        }
    }
    let from = lines.len().saturating_sub(n);
    lines[from..].join("\n")
}

/// A line of this side's own, stamped now: in the file once [`install`] ran, and
/// on stderr (a dev build's console) always.
pub fn note(level: &str, text: &str) {
    eprintln!("{text}");
    if let Some(file) = FILE.get() {
        let _ = append(file, &[format!("{} {} [app] {text}", stamp(now_ms()), level.to_uppercase())]);
    }
}

/// Open the log for this run of the app, and keep panics in it.
pub fn install(app_data: &Path) {
    let file = path(app_data);
    let _ = append(&file, &[format!("{} INFO [app] started (version {})", stamp(now_ms()), env!("CARGO_PKG_VERSION"))]);
    let _ = FILE.set(file);
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info.location().map(|l| format!(" at {}:{}", l.file(), l.line())).unwrap_or_default();
        let what = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "(no message)".into());
        let thread = std::thread::current().name().unwrap_or("?").to_owned();
        if let Some(file) = FILE.get() {
            let _ = append(file, &[format!("{} ERROR [app] panic on thread {thread}{at}: {what}", stamp(now_ms()))]);
        }
        before(info);
    }));
}

/// The page's lines, each already stamped and levelled by the page.
#[tauri::command]
pub fn app_log_write(app: AppHandle, lines: Vec<String>) -> Result<(), String> {
    let file = match FILE.get() {
        Some(f) => f.clone(),
        None => path(&app.path().app_data_dir().map_err(|e| e.to_string())?),
    };
    append(&file, &lines).map_err(|e| e.to_string())
}

/// The log's last `lines` lines, and where it is.
#[tauri::command]
pub fn app_log_tail(app: AppHandle, lines: usize) -> Result<(String, String), String> {
    let file = match FILE.get() {
        Some(f) => f.clone(),
        None => path(&app.path().app_data_dir().map_err(|e| e.to_string())?),
    };
    Ok((file.display().to_string(), tail(&file, lines.clamp(1, 20_000))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps_utc() {
        assert_eq!(stamp(0), "1970-01-01T00:00:00.000Z");
        // 2026-12-06T14:03:22.123Z
        assert_eq!(stamp(1_796_565_802_123), "2026-12-06T14:03:22.123Z");
        assert_eq!(stamp(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn appends_rotates_and_tails() {
        let dir = std::env::temp_dir().join(format!("wb-applog-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let file = path(&dir);
        append(&file, &["one".into(), "two\r".into()]).unwrap();
        assert_eq!(tail(&file, 10), "one\ntwo");
        // Past the limit: moved aside, a new file started, the tail reads across both.
        fs::write(&file, "x".repeat(MAX_BYTES as usize + 1)).unwrap();
        append(&file, &["three".into()]).unwrap();
        assert!(previous(&file).exists());
        assert_eq!(fs::read_to_string(&file).unwrap(), "three\n");
        assert_eq!(tail(&file, 1), "three");
        // A long line is cut, and a flood is capped.
        append(&file, &["y".repeat(LINE_MAX + 50)]).unwrap();
        assert!(tail(&file, 1).ends_with(&format!("… ({} bytes)", LINE_MAX + 50)));
        let flood: Vec<String> = (0..BATCH_MAX + 3).map(|i| i.to_string()).collect();
        append(&file, &flood).unwrap();
        assert!(tail(&file, 1).ends_with("… 3 more lines dropped"));
        let _ = fs::remove_dir_all(&dir);
    }
}
