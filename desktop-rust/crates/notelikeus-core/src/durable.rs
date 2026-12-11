//! Crash-consistent file replacement for the sealed store, the session vault and image blobs.
//!
//! `sync_all` alone is not enough. A file's data can be on disk while the rename that published it
//! is still only in memory, so after a power loss the old name, the new name, or neither can be what
//! the directory holds. The rules here:
//!
//! 1. New bytes go to a fresh temporary file opened with `create_new`, and are `sync_all`ed
//!    (`FlushFileBuffers` on Windows) before anything refers to them.
//! 2. Replacement is a single rename. On Windows it is `MoveFileExW(MOVEFILE_REPLACE_EXISTING |
//!    MOVEFILE_WRITE_THROUGH)`, which does not return until the rename is flushed. On Unix the parent
//!    directory is `fsync`ed after the rename, which is what makes a rename durable there.
//! 3. On Windows a rename can fail for a moment while an antivirus or indexer holds the file just
//!    written (`ERROR_SHARING_VIOLATION`, `ERROR_ACCESS_DENIED`, `ERROR_LOCK_VIOLATION`). Those are
//!    retried with a short, bounded backoff; anything else, and the last failure, is returned.
//!
//! In tests, named fault points can be armed to fail or to panic (a stand-in for the process dying
//! at that step: nothing after it runs, no cleanup included). Outside tests they compile to nothing.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

/// Writes `bytes` to a new file at `temp` and syncs it. Removes `temp` on failure.
pub(crate) fn write_new_synced(temp: &Path, bytes: &[u8]) -> io::Result<()> {
    let result = (|| -> io::Result<()> {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(temp)?;
        fault("write")?;
        file.write_all(bytes)?;
        // `File::flush` is a no-op for `std::fs::File`; only `sync_all` reaches the disk.
        file.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

/// Atomically and durably renames `from` onto `to`, replacing it.
pub(crate) fn replace(from: &Path, to: &Path) -> io::Result<()> {
    fault("replace")?;
    let mut delay_ms = 10;
    let mut attempt = 0;
    loop {
        match rename_write_through(from, to) {
            Ok(()) => break,
            Err(error) if attempt < RENAME_RETRIES && is_transient_lock(&error) => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                delay_ms *= 2;
            }
            Err(error) => return Err(error),
        }
    }
    sync_parent(to)
}

/// Up to ~1.3 s in total (10+20+40+80+160+320+640 ms) for a scanner to let go of the file.
const RENAME_RETRIES: u32 = 7;

#[cfg(windows)]
fn is_transient_lock(error: &io::Error) -> bool {
    // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33).
    matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

#[cfg(not(windows))]
fn is_transient_lock(_error: &io::Error) -> bool {
    false
}

#[cfg(windows)]
fn rename_write_through(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW};

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
    }
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both buffers are NUL-terminated UTF-16 paths that outlive the call.
    let ok = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) };
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(not(windows))]
fn rename_write_through(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

/// Makes a rename in `path`'s directory durable. Windows has no directory handle to flush for this;
/// `MOVEFILE_WRITE_THROUGH` above does that job.
#[cfg(unix)]
fn sync_parent(path: &Path) -> io::Result<()> {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => fs::File::open(parent)?.sync_all(),
        _ => Ok(()),
    }
}

#[cfg(not(unix))]
fn sync_parent(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// Removes temporary files a crashed writer left in `dir` whose names start with one of `prefixes`
/// and end in `.tmp` (an empty prefix matches any name). A file named for this process is left alone, as is one modified in the last
/// minute: the app allows one instance per data folder, and this keeps even a misbehaving second
/// one from losing a write in progress. Returns how many were removed.
pub(crate) fn remove_stale_temps(dir: &Path, prefixes: &[&str]) -> usize {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    let own = format!(".{}.", std::process::id());
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.ends_with(".tmp") || !prefixes.iter().any(|p| p.is_empty() || name.starts_with(&format!("{p}."))) {
            continue;
        }
        if name.contains(&own) {
            continue;
        }
        let recent = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_none_or(|age| age < STALE_AFTER);
        if !recent && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(not(test))]
const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(60);
#[cfg(test)]
const STALE_AFTER: std::time::Duration = std::time::Duration::ZERO;

/// What an armed fault point does.
#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fault {
    /// Return an I/O error (disk full, permission denied) and let the caller clean up.
    Fail,
    /// Panic: the process "dies" here and nothing after this step runs.
    Crash,
}

#[cfg(test)]
thread_local! {
    static ARMED: std::cell::RefCell<Vec<(&'static str, u32, Fault)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Arms `point` to trigger on its `nth` hit from now (1 = the next one) on this thread.
#[cfg(test)]
pub(crate) fn arm(point: &'static str, nth: u32, fault: Fault) {
    ARMED.with(|armed| armed.borrow_mut().push((point, nth, fault)));
}

#[cfg(test)]
pub(crate) fn disarm_all() {
    ARMED.with(|armed| armed.borrow_mut().clear());
}

#[cfg(test)]
pub(crate) fn fault(point: &'static str) -> io::Result<()> {
    let fire = ARMED.with(|armed| {
        let mut armed = armed.borrow_mut();
        let mut fire = None;
        armed.retain_mut(|(name, nth, fault)| {
            if *name != point {
                return true;
            }
            *nth -= 1;
            if *nth == 0 {
                fire = Some(*fault);
                false
            } else {
                true
            }
        });
        fire
    });
    match fire {
        Some(Fault::Fail) => Err(io::Error::other(format!("injected failure at {point}"))),
        Some(Fault::Crash) => panic!("injected crash at {point}"),
        None => Ok(()),
    }
}

#[cfg(not(test))]
#[inline(always)]
pub(crate) fn fault(_point: &'static str) -> io::Result<()> {
    Ok(())
}
