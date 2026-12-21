//! The encrypted store on a real filesystem, with the real DPAPI on Windows.

use std::fs;
use std::path::PathBuf;

use notelikeus_core::Error;
use notelikeus_core::crypto::{KeyProtector, PlaintextKeyProtectorForTests};
use notelikeus_core::model::Note;
use notelikeus_core::store::{LocalState, Store};

fn temp_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlkr-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn protector() -> Box<dyn KeyProtector> {
    #[cfg(windows)]
    {
        Box::new(notelikeus_core::crypto::DpapiKeyProtector)
    }
    #[cfg(not(windows))]
    {
        Box::new(PlaintextKeyProtectorForTests)
    }
}

fn state_with(owner: &str, words: &str) -> LocalState {
    let mut note = Note::new(1, 100);
    note.content = words.into();
    let mut state = LocalState { owner_id: owner.into(), ..Default::default() };
    state.notes.insert(note.id.clone(), note);
    state
}

#[test]
fn notes_round_trip_and_are_not_on_disk_in_plain_text() {
    let root = temp_root("roundtrip");
    let protector = protector();
    let store = Store::open(&root, "owner-a", protector.as_ref()).unwrap();
    store.save(&state_with("owner-a", "secret words 12345")).unwrap();

    let reopened = Store::open(&root, "owner-a", protector.as_ref()).unwrap();
    assert_eq!(reopened.load().unwrap().notes["1"].content, "secret words 12345");
    let raw = fs::read(store.state_path()).unwrap();
    assert!(!raw.windows(12).any(|w| w == b"secret words"), "plaintext leaked to disk");
    let key = fs::read(root.join("data-key.protected")).unwrap();
    #[cfg(windows)]
    assert!(key.len() > 32, "the key is wrapped by DPAPI, not stored raw");
    let _ = key;
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn one_accounts_file_does_not_open_as_another_account() {
    let root = temp_root("owner-binding");
    let p = PlaintextKeyProtectorForTests;
    let a = Store::open(&root, "owner-a", &p).unwrap();
    let b = Store::open(&root, "owner-b", &p).unwrap();
    a.save(&state_with("owner-a", "a's words")).unwrap();
    fs::copy(a.state_path(), b.state_path()).unwrap();
    assert!(matches!(b.load(), Err(Error::Crypto(_))));
    assert!(matches!(b.save(&state_with("owner-a", "x")), Err(Error::InvalidInput(_))));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_damaged_current_file_falls_back_to_the_previous_version() {
    let root = temp_root("fallback");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    store.save(&state_with("owner", "first")).unwrap();
    store.save(&state_with("owner", "second")).unwrap();
    // A torn write: the current file is garbage, the previous one is intact.
    fs::write(store.state_path(), b"torn").unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "first");
    // Both damaged: an error, never an empty library.
    fs::write(store.state_path().with_extension("nlkr.prev"), b"torn").unwrap();
    assert!(store.load().is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_missing_key_next_to_existing_data_is_refused_not_replaced() {
    let root = temp_root("key-loss");
    let p = PlaintextKeyProtectorForTests;
    Store::open(&root, "owner", &p).unwrap().save(&state_with("owner", "keep")).unwrap();
    fs::remove_file(root.join("data-key.protected")).unwrap();
    assert!(matches!(Store::open(&root, "owner", &p), Err(Error::KeyMissing(_))));
    assert!(!root.join("data-key.protected").exists(), "no replacement key was written");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn the_kotlin_clients_folder_is_refused() {
    let Some(kotlin) = notelikeus_core::store::kotlin_client_dir() else { return };
    let p = PlaintextKeyProtectorForTests;
    for dir in [kotlin.clone(), kotlin.join("rust")] {
        assert!(matches!(Store::open(&dir, "owner", &p), Err(Error::InvalidInput(_))), "{}", dir.display());
    }
}

#[test]
fn owner_ids_cannot_escape_the_accounts_folder() {
    let root = temp_root("owner-id");
    let p = PlaintextKeyProtectorForTests;
    for bad in ["", "..", "../other", "a/b", "a\\b", "c:", &"x".repeat(65)] {
        assert!(matches!(Store::open(&root, bad, &p), Err(Error::InvalidInput(_))), "{bad:?}");
    }
    assert!(Store::open(&root, "__guest__", &p).is_ok());
    assert!(Store::open(&root, "9c1f7a3e-2b44-4d1a-9f6e-0c8b2d4e6a10", &p).is_ok());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(windows)]
#[test]
fn dpapi_unwraps_what_it_wrapped_and_rejects_tampering() {
    let p = notelikeus_core::crypto::DpapiKeyProtector;
    let key = [7u8; 32];
    let mut blob = p.protect(&key).unwrap();
    assert_eq!(p.unprotect(&blob).unwrap(), key);
    let last = blob.len() - 1;
    blob[last] ^= 0xff;
    assert!(p.unprotect(&blob).is_err());
}

#[test]
fn a_session_round_trips_sealed_and_cannot_be_read_as_account_data() {
    use notelikeus_core::store::{Session, SessionVault};
    let root = temp_root("session");
    let p = protector();
    let vault = SessionVault::open(&root, p.as_ref()).unwrap();
    assert_eq!(vault.load().unwrap(), None);
    let session = Session {
        access_token: "access-token-abcdef".into(),
        refresh_token: Some("refresh-token-123456".into()),
        user_id: "9c1f7a3e-2b44-4d1a-9f6e-0c8b2d4e6a10".into(),
        email: Some("someone@example.test".into()),
        expires_at_ms: 1_000,
    };
    vault.save(&session).unwrap();
    assert_eq!(SessionVault::open(&root, p.as_ref()).unwrap().load().unwrap(), Some(session.clone()));
    let raw = fs::read(root.join("session.nlkr")).unwrap();
    for secret in ["access-token", "refresh-token", "someone@example"] {
        assert!(!raw.windows(secret.len()).any(|w| w == secret.as_bytes()), "{secret} on disk in plaintext");
    }
    assert!(!format!("{session:?}").contains("token"), "Debug must not print tokens");
    // The same bytes placed where an account's state lives are refused, not parsed.
    let store = Store::open(&root, "owner", p.as_ref()).unwrap();
    fs::copy(root.join("session.nlkr"), store.state_path()).unwrap();
    assert!(store.load().is_err());
    vault.clear().unwrap();
    vault.clear().unwrap();
    assert_eq!(vault.load().unwrap(), None);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_missing_key_next_to_a_saved_session_is_refused() {
    use notelikeus_core::store::{Session, SessionVault};
    let root = temp_root("session-key-loss");
    let p = PlaintextKeyProtectorForTests;
    let session = Session {
        access_token: "a".into(),
        refresh_token: None,
        user_id: "user-1".into(),
        email: None,
        expires_at_ms: 0,
    };
    SessionVault::open(&root, &p).unwrap().save(&session).unwrap();
    fs::remove_file(root.join("data-key.protected")).unwrap();
    assert!(matches!(SessionVault::open(&root, &p), Err(Error::KeyMissing(_))));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn state_written_before_the_label_registry_still_opens() {
    let mut value = serde_json::to_value(state_with("owner", "old words")).unwrap();
    value.as_object_mut().unwrap().remove("label_registry");
    let old: LocalState = serde_json::from_value(value).unwrap();
    assert!(old.label_registry.is_empty());
    assert_eq!(old.notes["1"].content, "old words");
}

#[test]
fn state_written_before_synced_bases_still_opens() {
    // SDI-03 added `synced_bases`; a file from an older build has none, and every note then
    // resolves conflicts by the old rule until its next confirmed sync records one.
    let mut value = serde_json::to_value(state_with("owner", "old words")).unwrap();
    value.as_object_mut().unwrap().remove("synced_bases");
    let old: LocalState = serde_json::from_value(value).unwrap();
    assert!(old.synced_bases.is_empty());
    assert_eq!(old.notes["1"].content, "old words");
}

#[test]
fn corrupt_current_file_is_quarantined_before_fallback() {
    let root = temp_root("quarantine");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    store.save(&state_with("owner", "good backup")).unwrap();
    store.save(&state_with("owner", "latest")).unwrap();
    fs::write(store.state_path(), b"corrupt-current-bytes").unwrap();

    let recovered = store.load().unwrap();
    assert_eq!(recovered.notes["1"].content, "good backup");
    let account_dir = store.state_path().parent().unwrap().to_path_buf();
    let quarantined = fs::read_dir(&account_dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("state.nlkr.corrupt-")))
        .expect("damaged state file must be quarantined");
    assert_eq!(fs::read(quarantined).unwrap(), b"corrupt-current-bytes");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn attachment_blobs_reject_traversal_segments() {
    let root = temp_root("blob-traversal");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    let blobs = store.blobs();
    for bad in ["", "..", "../other", "a/b", "a\\b", "foo.bar"] {
        assert!(blobs.put_pending(bad, b"bytes").is_err(), "{bad:?}");
        assert!(blobs.get(bad).is_err(), "{bad:?}");
        assert!(blobs.remove(bad).is_err(), "{bad:?}");
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn every_save_rotates_a_readable_previous_version() {
    // Regression for the durability fix: the `.prev` copy is now synced before it replaces the old
    // one, and the borrowed envelope must write the same format the loader reads.
    let root = temp_root("prev-rotation");
    let protector = protector();
    let store = Store::open(&root, "owner-a", protector.as_ref()).unwrap();
    store.save(&state_with("owner-a", "first")).unwrap();
    store.save(&state_with("owner-a", "second")).unwrap();
    store.save(&state_with("owner-a", "third")).unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "third");

    // Damage the current file: the previous version, "second", must be what comes back.
    fs::write(store.state_path(), b"not a sealed file").unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "second");
    let leftovers: Vec<_> = fs::read_dir(store.state_path().parent().unwrap())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "no temp files are left behind");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn legacy_store_without_delivered_reminders_opens_and_persists_markers() {
    // Backward compatibility: pre-existing nlkr-state-v1 JSON without `delivered_reminders`
    // must deserialize cleanly with an empty map and round-trip newly persisted markers.
    let root = temp_root("legacy-delivered-reminders");
    let protector = protector();
    let store = Store::open(&root, "owner-a", protector.as_ref()).unwrap();
    let mut state = state_with("owner-a", "Remember milk");
    state.notes.get_mut("1").unwrap().reminder_timestamp = Some(1_700_000_000_000);
    store.save(&state).unwrap();

    // Re-serialize the state without `delivered_reminders` to simulate a pre-catchup store.
    let mut json: serde_json::Value = serde_json::to_value(&state).unwrap();
    json.as_object_mut().unwrap().remove("delivered_reminders");
    let legacy: LocalState = serde_json::from_value(json).unwrap();
    assert!(legacy.delivered_reminders.is_empty());

    let mut updated = legacy;
    updated.delivered_reminders.insert("1".into(), 1_700_000_000_000);
    store.save(&updated).unwrap();

    let reloaded = store.load().unwrap();
    assert_eq!(reloaded.delivered_reminders.get("1"), Some(&1_700_000_000_000));
    let _ = fs::remove_dir_all(&root);
}

/// Measures whole-state save and load at library sizes from 100 to 50,000 notes.
/// `cargo test -p notelikeus-core --release --test store -- --ignored --nocapture save_and_load_timings`
#[test]
#[ignore]
fn save_and_load_timings() {
    use std::time::Instant;
    for count in [100usize, 1_000, 10_000, 50_000] {
        let root = temp_root(&format!("bench-{count}"));
        let protector = protector();
        let store = Store::open(&root, "owner-a", protector.as_ref()).unwrap();
        let mut state = LocalState { owner_id: "owner-a".into(), ..Default::default() };
        for i in 0..count {
            let mut note = Note::new(i as i64 + 1, 100);
            note.title = format!("Note {i}");
            note.content = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(8);
            note.labels = vec!["Work".into()];
            state.notes.insert(note.id.clone(), note);
        }
        let mut saves = Vec::new();
        for _ in 0..5 {
            let started = Instant::now();
            store.save(&state).unwrap();
            saves.push(started.elapsed());
        }
        let started = Instant::now();
        let cloned = state.clone();
        let clone = started.elapsed();
        drop(cloned);
        let started = Instant::now();
        let loaded = store.load().unwrap();
        let load = started.elapsed();
        assert_eq!(loaded.notes.len(), count);
        saves.sort();
        let bytes = fs::metadata(store.state_path()).unwrap().len();
        println!(
            "notes={count:>6} file={:>8} KiB save_median={:?} save_max={:?} load={:?} clone={:?}",
            bytes / 1024,
            saves[2],
            saves[4],
            load,
            clone
        );
        let _ = fs::remove_dir_all(&root);
    }
}

fn files_starting_with(dir: &std::path::Path, prefix: &str) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(prefix)))
        .collect()
}

#[test]
fn a_save_never_rotates_an_unreadable_current_file_over_the_good_backup() {
    let root = temp_root("rotate-corrupt");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    store.save(&state_with("owner", "first")).unwrap();
    store.save(&state_with("owner", "second")).unwrap();
    // Damaged after it was read (or a quarantine at load failed): the next save must not make it `.prev`.
    fs::write(store.state_path(), b"damaged-after-load").unwrap();
    store.save(&state_with("owner", "third")).unwrap();

    let dir = store.state_path().parent().unwrap().to_path_buf();
    let quarantined = files_starting_with(&dir, "state.nlkr.corrupt-");
    assert_eq!(quarantined.len(), 1, "the damaged file is kept aside, not destroyed");
    assert_eq!(fs::read(&quarantined[0]).unwrap(), b"damaged-after-load");
    // The backup is still a readable version: damage the current file and it is what loads.
    fs::write(store.state_path(), b"torn").unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "first");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_failed_replacement_leaves_the_current_file_and_no_temp_files() {
    let root = temp_root("failed-replace");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    store.save(&state_with("owner", "kept")).unwrap();
    let dir = store.state_path().parent().unwrap().to_path_buf();
    // A directory where the backup goes makes the rotation fail, like a locked or denied file.
    fs::create_dir(dir.join("state.nlkr.prev")).unwrap();
    assert!(store.save(&state_with("owner", "lost?")).is_err(), "a failed rotation is reported");
    assert_eq!(store.load().unwrap().notes["1"].content, "kept");
    assert!(files_starting_with(&dir, "state.nlkr").iter().all(|p| !p.to_string_lossy().ends_with(".tmp")));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn an_interrupted_save_leaves_a_temp_file_that_does_not_affect_loading() {
    let root = temp_root("interrupted");
    let p = PlaintextKeyProtectorForTests;
    let store = Store::open(&root, "owner", &p).unwrap();
    store.save(&state_with("owner", "durable")).unwrap();
    let dir = store.state_path().parent().unwrap().to_path_buf();
    // Process killed mid-write: a half-written temp file is left beside the real one.
    fs::write(dir.join("state.nlkr.999.0.tmp"), b"half-writ").unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "durable");
    store.save(&state_with("owner", "next")).unwrap();
    assert_eq!(store.load().unwrap().notes["1"].content, "next");
    fs::remove_dir_all(root).unwrap();
}

/// Save and load latency by library size (NLK-A09). Run in release:
/// `cargo test -p notelikeus-core --release --test store -- --ignored --nocapture save_latency`
#[test]
#[ignore = "performance measurement; run explicitly in release"]
fn save_latency_by_library_size() {
    use std::time::{Duration, Instant};
    let p = PlaintextKeyProtectorForTests;
    println!("\n| notes | file KiB | save median ms | save p95 ms | save max ms | load ms |");
    println!("|---:|---:|---:|---:|---:|---:|");
    for count in [100usize, 1_000, 10_000, 50_000] {
        let root = temp_root(&format!("perf-{count}"));
        let store = Store::open(&root, "owner", &p).unwrap();
        let mut state = LocalState { owner_id: "owner".into(), ..Default::default() };
        for i in 0..count {
            let mut note = Note::new(i as i64 + 1, 1_700_000_000_000 + i as i64);
            note.title = format!("Note {i}");
            note.content =
                format!("Line one of note {i}\nSecond line with a few more words to be realistic.\n- [ ] task {i}");
            state.notes.insert(note.id.clone(), note);
        }
        store.save(&state).unwrap();
        let runs = if count >= 50_000 { 7 } else { 21 };
        let mut times: Vec<Duration> = (0..runs)
            .map(|_| {
                let t = Instant::now();
                store.save(&state).unwrap();
                t.elapsed()
            })
            .collect();
        times.sort();
        let t = Instant::now();
        assert_eq!(store.load().unwrap().notes.len(), count);
        let load = t.elapsed();
        let kib = fs::metadata(store.state_path()).unwrap().len() / 1024;
        let ms = |d: Duration| format!("{:.1}", d.as_secs_f64() * 1000.0);
        let p95 = times[((times.len() as f64) * 0.95).ceil() as usize - 1];
        println!(
            "| {count} | {kib} | {} | {} | {} | {} |",
            ms(times[times.len() / 2]),
            ms(p95),
            ms(*times.last().unwrap()),
            ms(load)
        );
        fs::remove_dir_all(root).unwrap();
    }
}
