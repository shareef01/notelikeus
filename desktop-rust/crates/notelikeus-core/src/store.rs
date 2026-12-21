//! The encrypted local store: one sealed file per account, written atomically.
//!
//! Deliberately its own format in its own folder. It never opens, migrates or writes the Kotlin
//! client's Room/SQLCipher database (`~/.notelikeus`), and [`Store::open`] refuses a data folder
//! inside it, so running this experiment cannot touch the data of the client that ships today.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::Error;
use crate::crypto::{self, KEY_LEN, KeyProtector};
use crate::durable;
use crate::model::Note;

const FORMAT: &str = "nlkr-state-v1";
const STATE_FILE: &str = "state.nlkr";
const PREVIOUS_FILE: &str = "state.nlkr.prev";
const KEY_FILE: &str = "data-key.protected";
static SAVE_TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Why a note id is locally deleted. The web client once kept no origin, read a tombstone a pull had
/// merged as "deleted on this device", and dropped the unsynced edit under it (AUD-I01).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TombstoneOrigin {
    /// The user deleted it here; the delete still has to reach the cloud unless `confirmed`.
    Local { confirmed: bool },
    /// Another device deleted it; the cloud told us.
    Cloud,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tombstone {
    pub deleted_at: i64,
    pub origin: TombstoneOrigin,
    /// The revision the delete was made against, when known.
    pub base_revision: Option<i64>,
    /// Authored content digest when deleted locally before the server revision was known.
    #[serde(default)]
    pub content_digest: Option<String>,
}

/// An edit the cloud has not confirmed. `base_revision` is the revision it was made on and never
/// moves forward on its own: the server decides whether that is still current.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPush {
    pub base_revision: Option<i64>,
    pub seq: u64,
}

/// Everything one account's local data consists of. Serialized whole and sealed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalState {
    pub owner_id: String,
    pub notes: BTreeMap<String, Note>,
    /// Note id → the last revision the cloud confirmed for it.
    pub revisions: BTreeMap<String, i64>,
    /// Note id → client timestamp of the version last known identical to the cloud's.
    pub synced_timestamps: BTreeMap<String, i64>,
    pub pending: BTreeMap<String, PendingPush>,
    pub tombstones: BTreeMap<String, Tombstone>,
    pub last_remote_revision: i64,
    pub wipe_generation: i64,
    pub push_seq: u64,
    /// Note ids known to be present in the cloud. Defaulted for older stores.
    #[serde(default)]
    pub known_cloud_ids: BTreeSet<String>,
    /// Set when the cloud wipe generation moved ahead of this device; blocks uploads until the user
    /// chooses to re-upload. Defaulted for older stores.
    #[serde(default)]
    pub uploads_blocked_after_wipe: bool,
    /// Labels created on this device, used or not, like the web app's label registry. The cloud only
    /// stores labels on notes, so this list is local; a label in use is known from its notes anyway.
    /// Defaulted, so state written before it existed still opens.
    #[serde(default)]
    pub label_registry: Vec<String>,
    /// Filters the user named, newest first. Device-local like the other clients' copies; defaulted.
    #[serde(default)]
    pub saved_filters: Vec<crate::query::SavedFilter>,
    /// Each note's images (note id → images). Defaulted.
    #[serde(default)]
    pub attachments: BTreeMap<String, Vec<crate::attachments::Attachment>>,
    /// Uploaded images removed here whose remote delete has not gone through yet (note id → ids): kept
    /// out of the next listing until it has. Defaulted.
    #[serde(default)]
    pub attachment_removals: BTreeMap<String, Vec<String>>,
    /// Fingerprint of the guest notes this account already decided about (imported or kept
    /// separate), so the same guest notes are offered once. Account stores only; defaulted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guest_notes_settled: Option<String>,
    /// What this device and the cloud last agreed each note was (its words' digest and its flags),
    /// so a conflict can tell which side changed what and merge the flags (SDI-03). Defaulted: a
    /// note without one resolves as before.
    #[serde(default)]
    pub synced_bases: BTreeMap<String, crate::conflict::SyncedBase>,
    /// Reminders already delivered or suppressed as stale on this device for this account
    /// (`note_id -> scheduled reminder timestamp` in epoch millis). Local to this device and
    /// sealed per owner (never synced to Supabase) so reminders missed while closed or suspended
    /// can be caught up once on startup/resume without re-firing on later launches. Defaulted so
    /// stores written before this field existed open without migration.
    #[serde(default)]
    pub delivered_reminders: BTreeMap<String, i64>,
}

#[derive(Deserialize)]
struct Envelope {
    format: String,
    state: LocalState,
}

/// The same wire shape as [`Envelope`], borrowed: serializing a save must not deep-clone every note
/// first, which doubled peak memory for a large library on each keystroke-driven save.
#[derive(Serialize)]
struct EnvelopeRef<'a> {
    format: &'a str,
    state: &'a LocalState,
}

/// Cloning gives another handle to the same account folder and key (the state writer thread holds
/// one). Each handle wipes its copy of the key when dropped.
#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
    owner_id: String,
    key: [u8; KEY_LEN],
}

impl Drop for Store {
    fn drop(&mut self) {
        crypto::wipe(&mut self.key);
    }
}

fn valid_owner_id(owner: &str) -> bool {
    !owner.is_empty() && owner.len() <= 64 && owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The Kotlin desktop client's data folder. Never ours.
pub fn kotlin_client_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|home| PathBuf::from(home).join(".notelikeus"))
}

fn strip_verbatim(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

fn normalize_path(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else if let Ok(cwd) = std::env::current_dir() {
        cwd.join(path)
    } else {
        path.to_path_buf()
    };

    // Canonicalize the deepest existing ancestor so symlinks/junctions are resolved too.
    let mut existing = abs.as_path();
    let mut tail = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else { break };
        tail.push(name.to_os_string());
        let Some(parent) = existing.parent() else { break };
        existing = parent;
    }
    let base = if existing.exists() {
        fs::canonicalize(existing).map(strip_verbatim).unwrap_or_else(|_| strip_verbatim(existing.to_path_buf()))
    } else {
        strip_verbatim(abs)
    };
    let mut combined = base;
    for part in tail.into_iter().rev() {
        combined.push(part);
    }

    let mut clean = PathBuf::new();
    for component in combined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(clean.components().next_back(), Some(Component::Prefix(_) | Component::RootDir) | None) {
                    clean.pop();
                }
            }
            other => clean.push(other.as_os_str()),
        }
    }
    clean
}

fn is_inside(path: &Path, parent: &Path) -> bool {
    let norm = |p: &Path| {
        let s = normalize_path(p).to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    let (p, q) = (norm(path), norm(parent));
    p == q || p.starts_with(&(q + "\\"))
}

fn now_epoch_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

impl Store {
    /// Opens (or creates) the store for `owner_id` under `root`.
    ///
    /// The data key lives at `root/data-key.protected`, wrapped by `protector`. A missing key next to
    /// existing account data is refused rather than replaced: a new key would make that data
    /// unreadable, and the user should learn that instead of seeing an empty library.
    pub fn open(root: &Path, owner_id: &str, protector: &dyn KeyProtector) -> Result<Store, Error> {
        if !valid_owner_id(owner_id) {
            return Err(Error::InvalidInput("owner id must be 1-64 characters of A-Z, a-z, 0-9, - or _".into()));
        }
        let key = open_data_key(root, protector)?;
        let dir = root.join("accounts").join(owner_id);
        fs::create_dir_all(&dir)?;
        // Temp files a crash left behind: never read, so removing them loses nothing.
        durable::remove_stale_temps(&dir, &[STATE_FILE, PREVIOUS_FILE]);
        durable::remove_stale_temps(&dir.join("attachments"), &[""]);
        durable::remove_stale_temps(&dir.join("attachments").join("cache"), &[""]);
        Ok(Store { dir, owner_id: owner_id.to_string(), key })
    }

    fn aad(&self) -> Vec<u8> {
        format!("{FORMAT}|{}", self.owner_id).into_bytes()
    }

    fn read_file(&self, name: &str) -> Result<Option<LocalState>, Error> {
        let path = self.dir.join(name);
        if !path.exists() {
            return Ok(None);
        }
        let mut plain = crypto::open(&self.key, &self.aad(), &fs::read(path)?)?;
        let parsed: Result<Envelope, _> = serde_json::from_slice(&plain);
        crypto::wipe(&mut plain);
        let envelope = parsed?;
        if envelope.format != FORMAT || envelope.state.owner_id != self.owner_id {
            return Err(Error::Corrupt("state file belongs to another format or account".into()));
        }
        Ok(Some(envelope.state))
    }

    /// The account's state. Falls back to the previous version when the current file is missing or
    /// damaged (a crash between the two renames in [`Store::save`]), quarantining a damaged current
    /// file so the next save cannot overwrite the good backup; never falls back to an empty library
    /// while a file exists that could not be read.
    pub fn load(&self) -> Result<LocalState, Error> {
        match self.read_file(STATE_FILE) {
            Ok(Some(state)) => Ok(state),
            Ok(None) => match self.read_file(PREVIOUS_FILE)? {
                Some(state) => Ok(state),
                None => Ok(LocalState { owner_id: self.owner_id.clone(), ..LocalState::default() }),
            },
            Err(current_error) => match self.read_file(PREVIOUS_FILE) {
                Ok(Some(state)) => {
                    // A failed quarantine is not fatal here: `save` re-checks the current file and
                    // refuses to write until the damaged one is set aside.
                    let _ = self.quarantine_current();
                    Ok(state)
                }
                _ => Err(current_error),
            },
        }
    }

    /// Moves the current file aside as `state.nlkr.corrupt-<ms>`, keeping its bytes for recovery.
    fn quarantine_current(&self) -> Result<(), Error> {
        let corrupt = self.dir.join(format!("{STATE_FILE}.corrupt-{}", now_epoch_ms()));
        fs::rename(self.dir.join(STATE_FILE), corrupt)?;
        sync_dir(&self.dir)
    }

    /// Whether the current file is a sealed state of this account. Only authenticates; does not parse.
    fn current_is_authentic(&self, current: &Path) -> Result<bool, Error> {
        match crypto::open(&self.key, &self.aad(), &fs::read(current)?) {
            Ok(mut plain) => {
                crypto::wipe(&mut plain);
                Ok(true)
            }
            Err(_) => Ok(false),
        }
    }

    /// Seals and writes `state` crash-consistently (see [`crate::durable`]):
    ///
    /// 1. the sealed bytes go to a new temp file and are synced;
    /// 2. the current file, if any, is renamed to `.prev` (durably);
    /// 3. the temp file is renamed to the current name (durably).
    ///
    /// A crash before 2 leaves the old current file; between 2 and 3, no current file and the old
    /// one as `.prev`, which [`Store::load`] reads; after 3, the new file. Rotating by rename rather
    /// than by copying the current file also halves the bytes written per save.
    ///
    /// A current file that does not authenticate is never rotated into `.prev` (that would replace
    /// the last good backup); it is quarantined instead, and the save fails if it cannot be.
    pub fn save(&self, state: &LocalState) -> Result<(), Error> {
        if state.owner_id != self.owner_id {
            return Err(Error::InvalidInput("state belongs to another account".into()));
        }
        let mut plain = serde_json::to_vec(&EnvelopeRef { format: FORMAT, state })?;
        let sealed_result = crypto::seal(&self.key, &self.aad(), &plain);
        crypto::wipe(&mut plain);
        let sealed = sealed_result?;

        let current = self.dir.join(STATE_FILE);
        let prev = self.dir.join(PREVIOUS_FILE);
        // Only a regular file is rotated: renaming whatever else sits there (a folder, say) to `.prev`
        // would move it out of the way silently and could replace a good `.prev`.
        for path in [&current, &prev] {
            if fs::symlink_metadata(path).is_ok_and(|m| !m.is_file()) {
                return Err(Error::InvalidInput(format!("{} is not a file", path.display())));
            }
        }
        let seq = SAVE_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp = self.dir.join(format!("{STATE_FILE}.{}.{seq}.tmp", std::process::id()));
        durable::write_new_synced(&temp, &sealed)?;

        if current.exists() {
            let rotated = match self.current_is_authentic(&current) {
                Ok(true) => durable::replace(&current, &prev).map_err(Error::from),
                Ok(false) => self.quarantine_current(),
                Err(err) => Err(err),
            };
            if let Err(err) = rotated {
                let _ = fs::remove_file(&temp);
                return Err(err);
            }
        }
        if let Err(err) = durable::replace(&temp, &current) {
            let _ = fs::remove_file(&temp);
            return Err(err.into());
        }
        sync_dir(&self.dir)
    }

    /// The account's sealed image files.
    pub fn blobs(&self) -> crate::attachments::Blobs {
        crate::attachments::Blobs::new(self.dir.join("attachments"), &self.owner_id, self.key)
    }

    pub fn state_path(&self) -> PathBuf {
        self.dir.join(STATE_FILE)
    }

    /// Removes this account's sealed notes and image blobs after the server accepted account deletion.
    /// Guest data is never removed by this operation.
    pub fn remove_account_data(&self) -> Result<(), Error> {
        if self.owner_id == "__guest__" {
            return Err(Error::InvalidInput("refusing to remove guest data as an account".into()));
        }
        match fs::remove_dir_all(&self.dir) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

/// The install's data key, created on first use. Refuses the Kotlin client's folder, and refuses to
/// replace a missing key while account data or a saved session exists.
fn open_data_key(root: &Path, protector: &dyn KeyProtector) -> Result<[u8; KEY_LEN], Error> {
    if let Some(kotlin) = kotlin_client_dir()
        && is_inside(root, &kotlin)
    {
        return Err(Error::InvalidInput(format!(
            "refusing to use {}: it belongs to the Kotlin desktop client",
            root.display()
        )));
    }
    fs::create_dir_all(root)?;
    durable::remove_stale_temps(root, &[KEY_FILE, SESSION_FILE]);
    let key_path = root.join(KEY_FILE);
    if key_path.exists() {
        return protector.unprotect(&fs::read(&key_path)?);
    }
    if has_account_data(root)? || root.join(SESSION_FILE).exists() {
        return Err(Error::KeyMissing(root.display().to_string()));
    }
    let mut key = crypto::random_bytes::<KEY_LEN>()?;
    let protected = protector.protect(&key);
    let protected = match protected {
        Ok(p) => p,
        Err(err) => {
            crypto::wipe(&mut key);
            return Err(err);
        }
    };
    if let Err(err) = write_atomically(root, &key_path, &protected) {
        crypto::wipe(&mut key);
        return Err(err);
    }
    Ok(key)
}

const SESSION_FILE: &str = "session.nlkr";
const SESSION_FORMAT: &str = "nlkr-session-v1";

/// A signed-in Supabase session. Tokens never leave the sealed file or process memory, and are not
/// printed: `Debug` is written by hand to leave them out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub user_id: String,
    pub email: Option<String>,
    /// Epoch millis.
    pub expires_at_ms: i64,
}

impl Drop for Session {
    fn drop(&mut self) {
        crypto::wipe_string(&mut self.access_token);
        if let Some(refresh) = &mut self.refresh_token {
            crypto::wipe_string(refresh);
        }
    }
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("user_id", &self.user_id)
            .field("expires_at_ms", &self.expires_at_ms)
            .finish_non_exhaustive()
    }
}

impl Session {
    /// Refresh a minute early, so a request never leaves with a token about to lapse.
    pub fn needs_refresh(&self, now_ms: i64) -> bool {
        self.expires_at_ms.saturating_sub(60_000) <= now_ms
    }
}

/// The saved session: one signed-in account per install, sealed with the data key and bound to its
/// purpose by the associated data, so a state file cannot be read as a session or the reverse.
pub struct SessionVault {
    root: PathBuf,
    key: [u8; KEY_LEN],
}

impl Drop for SessionVault {
    fn drop(&mut self) {
        crypto::wipe(&mut self.key);
    }
}

impl SessionVault {
    pub fn open(root: &Path, protector: &dyn KeyProtector) -> Result<SessionVault, Error> {
        Ok(SessionVault { root: root.to_path_buf(), key: open_data_key(root, protector)? })
    }

    pub fn load(&self) -> Result<Option<Session>, Error> {
        let path = self.root.join(SESSION_FILE);
        if !path.exists() {
            return Ok(None);
        }
        let mut plain = crypto::open(&self.key, SESSION_FORMAT.as_bytes(), &fs::read(path)?)?;
        let parsed: Result<Session, _> = serde_json::from_slice(&plain);
        crypto::wipe(&mut plain);
        let session = parsed?;
        if !valid_owner_id(&session.user_id) {
            return Err(Error::Corrupt("saved session names an invalid account".into()));
        }
        Ok(Some(session))
    }

    pub fn save(&self, session: &Session) -> Result<(), Error> {
        if !valid_owner_id(&session.user_id) {
            return Err(Error::InvalidInput("session account id is not a valid owner id".into()));
        }
        let mut plain = serde_json::to_vec(session)?;
        let sealed_result = crypto::seal(&self.key, SESSION_FORMAT.as_bytes(), &plain);
        crypto::wipe(&mut plain);
        let sealed = sealed_result?;
        write_atomically(&self.root, &self.root.join(SESSION_FILE), &sealed)
    }

    /// Signing out forgets the session. The account's notes stay sealed on disk for its next sign-in.
    pub fn clear(&self) -> Result<(), Error> {
        match fs::remove_file(self.root.join(SESSION_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

fn dir_has_nla(dir: &Path) -> Result<bool, Error> {
    if !dir.is_dir() {
        return Ok(false);
    }
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().and_then(|e| e.to_str()) == Some("nla") {
            return Ok(true);
        }
    }
    Ok(false)
}

fn has_account_data(root: &Path) -> Result<bool, Error> {
    let accounts = root.join("accounts");
    if !accounts.exists() {
        return Ok(false);
    }
    for entry in fs::read_dir(accounts)? {
        let dir = entry?.path();
        if dir.join(STATE_FILE).exists()
            || dir.join(PREVIOUS_FILE).exists()
            || dir_has_nla(&dir.join("attachments"))?
            || dir_has_nla(&dir.join("attachments").join("cache"))?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn write_atomically(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), Error> {
    let seq = SAVE_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let base = target.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let temp = dir.join(format!("{base}.{}.{seq}.tmp", std::process::id()));
    durable::write_new_synced(&temp, bytes)?;
    if let Err(err) = durable::replace(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(err.into());
    }
    sync_dir(dir)
}

/// Makes a rename in `dir` durable. POSIX needs the folder synced; on Windows NTFS journals the
/// rename itself and a folder cannot be opened as a file without extra flags, so there is nothing to do.
pub(crate) fn sync_dir(dir: &Path) -> Result<(), Error> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

#[cfg(test)]
mod crash_tests {
    //! Fault injection at every persistence step. `Crash` panics at the step, so nothing after it runs
    //! (no cleanup either), as when the process is killed; reopening and loading must then give the
    //! old state or the new one, never an error or an empty library.

    use super::*;
    use crate::crypto::PlaintextKeyProtectorForTests;
    use crate::durable::{self, Fault};
    use crate::model::Note;

    fn root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nlkr-crash-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn state(words: &str) -> LocalState {
        let mut note = Note::new(1, 100);
        note.content = words.into();
        let mut state = LocalState { owner_id: "owner".into(), ..Default::default() };
        state.notes.insert(note.id.clone(), note);
        state
    }

    fn content(store: &Store) -> String {
        store.load().expect("a crash must never make the library unreadable").notes["1"].content.clone()
    }

    /// A restart is a new process: re-label this process's leftover temp files as another one's.
    fn as_if_restarted(dir: &Path) {
        let own = format!(".{}.", std::process::id());
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".tmp") && name.contains(&own) {
                fs::rename(entry.path(), dir.join(name.replace(&own, ".999999."))).unwrap();
            }
        }
    }

    fn temps(dir: &Path) -> usize {
        fs::read_dir(dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count()
    }

    /// Saves "old" twice (so `.prev` exists too), then crashes saving "new" at `point`'s `nth` hit.
    fn crash_during_save(name: &str, point: &'static str, nth: u32) -> (PathBuf, String) {
        let root = root(name);
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        store.save(&state("older")).unwrap();
        store.save(&state("old")).unwrap();
        durable::arm(point, nth, Fault::Crash);
        let crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| store.save(&state("new"))));
        durable::disarm_all();
        assert!(crashed.is_err(), "the injected crash fired");
        drop(store);
        as_if_restarted(&root.join("accounts").join("owner"));
        let reopened = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        let seen = content(&reopened);
        (root, seen)
    }

    #[test]
    fn crash_while_writing_the_temp_file_keeps_the_old_state_and_cleans_up() {
        let (root, seen) = crash_during_save("write", "write", 1);
        assert_eq!(seen, "old");
        assert_eq!(temps(&root.join("accounts").join("owner")), 0, "reopening removed the crashed temp file");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn crash_before_rotating_keeps_the_old_state() {
        let (root, seen) = crash_during_save("rotate", "replace", 1);
        assert_eq!(seen, "old");
        assert_eq!(temps(&root.join("accounts").join("owner")), 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn crash_between_rotation_and_publish_reads_the_previous_file() {
        let (root, seen) = crash_during_save("publish", "replace", 2);
        // The current file was moved to `.prev` and the new one never published: `load` reads `.prev`.
        assert_eq!(seen, "old");
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        store.save(&state("after recovery")).unwrap();
        assert_eq!(content(&store), "after recovery", "the next save works normally");
        let _ = fs::remove_dir_all(root);
    }

    const CRASH_ROOT_ENV: &str = "NLK_STORE_INTERRUPTED_SAVE_TEST_ROOT";
    const INTERRUPTED_EXIT_CODE: i32 = 73;
    const INTERRUPTED_CHILD_TEST: &str = "store::crash_tests::interrupted_save_child";

    #[test]
    #[ignore = "subprocess entry point; invoked by the recovery test"]
    fn interrupted_save_child() {
        let root = PathBuf::from(std::env::var_os(CRASH_ROOT_ENV).expect("parent must supply the test root"));
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        let default_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if info.payload().downcast_ref::<String>().is_some_and(|s| s == "injected crash at replace")
                || info.payload().downcast_ref::<&str>() == Some(&"injected crash at replace")
            {
                // Terminate at the selected fault, before any Rust unwinding or test cleanup.
                std::process::exit(INTERRUPTED_EXIT_CODE);
            }
            default_hook(info);
        }));
        // The first replace durably rotates current to .prev; the second would publish the temp.
        durable::arm("replace", 2, Fault::Crash);
        store.save(&state("new")).expect("save should terminate at the publish fault, not return an error");
        panic!("save published without hitting the fault");
    }

    #[test]
    fn subprocess_exit_between_rotation_and_publish_recovers_previous_state() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        let root = root("subprocess-publish");
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        store.save(&state("older")).unwrap();
        store.save(&state("old")).unwrap();
        let current = store.state_path();
        drop(store);

        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", INTERRUPTED_CHILD_TEST, "--ignored", "--nocapture"])
            .env(CRASH_ROOT_ENV, &root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .expect("start the interrupted save subprocess");
        let deadline = Instant::now() + Duration::from_secs(30);
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                result => {
                    let _ = child.kill();
                    let reap_deadline = Instant::now() + Duration::from_secs(2);
                    while matches!(child.try_wait(), Ok(None)) && Instant::now() < reap_deadline {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    panic!("interrupted save subprocess did not report an exit by the deadline: {result:?}");
                }
            }
        };
        assert_eq!(status.code(), Some(INTERRUPTED_EXIT_CODE), "child must exit at the armed fault: {status}");
        assert!(!current.try_exists().unwrap(), "rotation finished but the new state was not published");
        let dir = current.parent().unwrap();
        assert_eq!(temps(dir), 1, "the interrupted process left its staged state behind");

        let reopened = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        assert_eq!(content(&reopened), "old", "reopening reads the just-rotated state, not the older backup");
        assert_eq!(temps(dir), 0, "reopening removed the actual child process's leftover temp file");
        reopened.save(&state("new")).unwrap();
        drop(reopened);
        let reopened = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        assert_eq!(content(&reopened), "new", "a later publish survives reopening");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_failed_write_disk_full_reports_an_error_and_changes_nothing() {
        for (point, nth) in [("write", 1), ("replace", 1), ("replace", 2)] {
            let root = root(&format!("fail-{point}-{nth}"));
            let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
            store.save(&state("old")).unwrap();
            store.save(&state("old")).unwrap();
            durable::arm(point, nth, Fault::Fail);
            assert!(store.save(&state("new")).is_err(), "{point}#{nth}: the failure is reported");
            durable::disarm_all();
            assert_eq!(content(&store), "old", "{point}#{nth}");
            assert_eq!(temps(&root.join("accounts").join("owner")), 0, "{point}#{nth}: temp removed");
            store.save(&state("new")).unwrap();
            assert_eq!(content(&store), "new", "{point}#{nth}: a later save succeeds");
            let _ = fs::remove_dir_all(root);
        }
    }

    #[test]
    fn a_crash_while_creating_the_data_key_never_strands_data() {
        let root = root("key");
        durable::arm("replace", 1, Fault::Crash);
        let crashed = std::panic::catch_unwind(|| Store::open(&root, "owner", &PlaintextKeyProtectorForTests));
        durable::disarm_all();
        assert!(crashed.is_err());
        as_if_restarted(&root);
        // No key was published and no account data exists yet, so a fresh key is created safely.
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        store.save(&state("first")).unwrap();
        assert_eq!(content(&store), "first");
        assert_eq!(temps(&root), 0, "the half-written key temp file was removed");
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_folder_fails_the_save_and_keeps_the_library() {
        use std::os::unix::fs::PermissionsExt;
        let root = root("readonly");
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        store.save(&state("old")).unwrap();
        let dir = root.join("accounts").join("owner");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
        let result = store.save(&state("new"));
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        if result.is_ok() {
            // Running as root: permissions are not enforced, so there is nothing to observe.
            let _ = fs::remove_dir_all(root);
            return;
        }
        assert_eq!(content(&store), "old");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn stale_temps_from_another_process_are_removed_but_ours_are_not() {
        let root = root("stale");
        let store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        let dir = root.join("accounts").join("owner");
        fs::write(dir.join(format!("{STATE_FILE}.999999.1.tmp")), b"x").unwrap();
        fs::write(dir.join(format!("{STATE_FILE}.{}.7.tmp", std::process::id())), b"x").unwrap();
        fs::write(dir.join("unrelated.tmp"), b"x").unwrap();
        drop(store);
        let _store = Store::open(&root, "owner", &PlaintextKeyProtectorForTests).unwrap();
        let mut left: Vec<String> =
            fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert!(!left.iter().any(|n| n.contains(".999999.")), "{left:?}");
        assert!(left.iter().any(|n| n.contains(&format!(".{}.7.", std::process::id()))), "{left:?}");
        assert!(left.iter().any(|n| n == "unrelated.tmp"), "{left:?}");
        let _ = fs::remove_dir_all(root);
    }
}
