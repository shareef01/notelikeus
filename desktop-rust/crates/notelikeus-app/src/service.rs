//! What the window's commands do, without any UI: open the right account's store, list, create, update
//! and delete notes (saving after every change), sign in with an emailed code, sync, and sign out.
//! Kept apart from `main.rs` so it is unit-tested directly.
//!
//! Each account has its own sealed store (`accounts/<owner>`); guest notes live under `__guest__`.
//! Signing in switches to the account's store and signing out switches back: notes written as a guest
//! are not merged into an account, and an account's notes stay sealed on disk after sign-out.

mod backup;
mod diagnostics;
mod guest;
mod settings;

pub use backup::{BackupAttachmentSource, BackupBundlePlan, BackupImage, BackupImportReport, CloudBackupAttachment};
pub use guest::GuestNotesOffer;
pub use settings::DeleteAccountReport;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notelikeus_core::Error as CoreError;
use notelikeus_core::attachments::{self, Attachment, Location, MAX_ATTACHMENT_BYTES};
use notelikeus_core::auth::{AuthClient, AuthError};
use notelikeus_core::captcha::checked_page_url;
use notelikeus_core::conflict;
use notelikeus_core::crypto::KeyProtector;
use notelikeus_core::http::{
    AttachmentError, AttachmentsClient, SupabaseTransport, checked_base_url, checked_publishable_key,
};
use notelikeus_core::model::{ChecklistItem, Note};
use notelikeus_core::query::{self, Filters, NoteScope, SavedFilter};

use crate::clock::LocalDays;
use notelikeus_core::store::{LocalState, Session, SessionVault, Store, TombstoneOrigin};
use notelikeus_core::sync::{self, IdSource, SyncError, TransportError};
use notelikeus_core::writer::{StateWriter, WriterStatus};
use serde::Serialize;

pub const GUEST: &str = "__guest__";
/// `validate_note_payload` limits (Postgres `char_length`, so Unicode scalar values).
pub const MAX_TITLE_CHARS: usize = 2_000;
pub const MAX_CONTENT_CHARS: usize = 100_000;
/// Maximum age of a missed reminder eligible for catch-up delivery on startup/resume (30 days).
/// Overdue reminders older than this are marked suppressed without notifying, preventing a burst
/// of ancient alerts on legacy store upgrades or large forward clock jumps.
pub const REMINDER_CATCHUP_LOOKBACK_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// Upper bound on persisted `delivered_reminders` markers per account store.
pub const MAX_DELIVERED_REMINDER_MARKERS: usize = 2_000;

/// One durably claimed batch of due reminders for the active owner.
///
/// Delivery follows an at-most-once policy: markers are durably persisted to this account's sealed
/// store *before* any OS notification is dispatched, and the active owner + account generation are
/// revalidated immediately before dispatch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReminderDeliveryBatch {
    pub owner_id: String,
    pub account_generation: u64,
    /// `(note_id, scheduled_timestamp)` pairs claimed for notification, sorted by `(timestamp, id)`.
    pub delivered: Vec<(String, i64)>,
    /// Overdue reminders older than [`REMINDER_CATCHUP_LOOKBACK_MS`] suppressed without notifying.
    pub suppressed_stale: usize,
    /// Earliest future undelivered reminder timestamp (`> now`) for the active owner, if any.
    pub next_due_at: Option<i64>,
}

impl ReminderDeliveryBatch {
    /// Generic, privacy-preserving notification title and body for this batch. Never includes
    /// note titles, body content, labels, or account identifiers.
    pub fn generic_notification(&self) -> Option<(&'static str, String)> {
        if self.delivered.is_empty() {
            return None;
        }
        Some(generic_reminder_notification(self.delivered.len()))
    }
}

/// Result of an atomic bulk mutation over a set of selected note IDs for the active owner.
///
/// All eligible mutations in a batch are applied together in memory and committed in a single
/// durable save; if persistence fails, the entire batch rolls back so in-memory state stays
/// consistent with disk and no failed mutation is reported as successful.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BulkMutationReport {
    pub owner_id: String,
    pub account_generation: u64,
    /// Number of unique non-empty note IDs requested.
    pub requested: usize,
    /// Note IDs actually mutated and durably persisted.
    pub changed_ids: Vec<String>,
    /// Requested note IDs skipped because they were missing, ineligible, or already in the target state.
    pub skipped_ids: Vec<String>,
}

/// Result of an atomic manual-order move (`move_note_up` / `move_note_down`) for the active owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReorderNoteReport {
    pub owner_id: String,
    pub account_generation: u64,
    pub moved_id: String,
    /// `(note_id, previous_position)` pairs for every note whose `position` changed.
    /// Empty when the move was a boundary no-op (first or last in its group).
    pub previous_positions: Vec<(String, i64)>,
}

/// Formats a note's user-visible text for the system clipboard (matching Web `formatNoteForSharing`).
/// Preserves Unicode, RTL, multiline bodies, and checklist item ordering/state without including
/// internal identifiers, timestamps, account metadata, signed URLs, or attachment binary data.
pub fn format_note_text_for_clipboard(title: &str, content: &str, checklist: &[ChecklistItem]) -> String {
    let mut parts: Vec<String> = Vec::new();
    let trimmed_title = title.trim();
    if !trimmed_title.is_empty() {
        parts.push(trimmed_title.to_string());
    }
    if !checklist.is_empty() {
        let mut sorted: Vec<&ChecklistItem> = checklist.iter().collect();
        sorted.sort_by_key(|item| item.position);
        let list_lines: Vec<String> = sorted
            .into_iter()
            .map(|item| format!("- [{}] {}", if item.is_checked { 'x' } else { ' ' }, item.text))
            .collect();
        parts.push(list_lines.join("\n"));
    } else {
        let trimmed_content = content.trim();
        if !trimmed_content.is_empty() {
            parts.push(trimmed_content.to_string());
        }
    }
    parts.join("\n\n").trim().to_string()
}

/// Generic, privacy-preserving notification copy for `count` due reminders.
pub fn generic_reminder_notification(count: usize) -> (&'static str, String) {
    if count <= 1 {
        ("Reminder", "You have a note reminder".to_string())
    } else {
        ("Reminder", format!("You have {count} note reminders"))
    }
}

/// The Supabase project this build syncs with. None: the build has no sync at all.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncConfig {
    pub url: String,
    pub publishable_key: String,
    /// The web app's Turnstile challenge page (`NLK_CAPTCHA_PAGE_URL`), which the hosted project
    /// requires before it emails a code. None for a local stack, which has no captcha.
    pub captcha_page_url: Option<String>,
    /// The attachments Worker (`NLK_ATTACHMENTS_URL`). None: images stay on this device.
    pub attachments_url: Option<String>,
}

impl SyncConfig {
    /// `NLK_SUPABASE_URL` and `NLK_SUPABASE_KEY`, read at run time, falling back to the values a
    /// build was compiled with, or a `local.properties` file when running locally during development.
    /// Unset in all places, or invalid URLs/secret keys, mean no sync.
    pub fn from_env() -> Option<SyncConfig> {
        let local_props = read_local_properties();
        let get_cfg = |env_name: &str, compiled: Option<&str>, prop_key: &str| -> Option<String> {
            std::env::var(env_name)
                .ok()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| compiled.map(str::to_string).filter(|s| !s.trim().is_empty()))
                .or_else(|| local_props.get(prop_key).cloned().filter(|s| !s.trim().is_empty()))
        };
        let raw_url = get_cfg("NLK_SUPABASE_URL", option_env!("NLK_SUPABASE_URL"), "notelikeus.supabaseUrl")?;
        let raw_key = get_cfg("NLK_SUPABASE_KEY", option_env!("NLK_SUPABASE_KEY"), "notelikeus.supabaseAnonKey")?;
        let url = checked_base_url(&raw_url).ok()?;
        let publishable_key = checked_publishable_key(&raw_key).ok()?;
        let captcha_page_url =
            get_cfg("NLK_CAPTCHA_PAGE_URL", option_env!("NLK_CAPTCHA_PAGE_URL"), "notelikeus.captchaPageUrl")
                .and_then(|page| checked_page_url(page.trim()).ok());
        let attachments_url =
            get_cfg("NLK_ATTACHMENTS_URL", option_env!("NLK_ATTACHMENTS_URL"), "notelikeus.attachmentsWorkerUrl")
                .and_then(|u| checked_base_url(u.trim()).ok());
        Some(SyncConfig { url, publishable_key, captcha_page_url, attachments_url })
    }
}

fn read_local_properties() -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Ok(mut dir) = std::env::current_dir() else { return map };
    for _ in 0..6 {
        let candidate = dir.join("local.properties");
        if candidate.is_file() {
            if let Ok(content) = std::fs::read_to_string(&candidate) {
                for raw_line in content.lines() {
                    let line = raw_line.trim();
                    if line.is_empty() || line.starts_with('#') || line.starts_with('!') {
                        continue;
                    }
                    if let Some((k, v)) = line.split_once('=') {
                        let unescaped = v.trim().replace("\\:", ":").replace("\\=", "=").replace("\\\\", "\\");
                        if !unescaped.is_empty() {
                            map.insert(k.trim().to_string(), unescaped);
                        }
                    }
                }
            }
            break;
        }
        if !dir.pop() {
            break;
        }
    }
    map
}

/// The words of an editor draft (title, body, checklist), and the words it was built on: what the
/// editor opened or last saved. [`NotesService::save_draft`] compares the stored note against it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DraftBase {
    pub title: String,
    pub content: String,
    pub checklist: Vec<ChecklistItem>,
}

impl DraftBase {
    pub fn of(note: &NoteView) -> Self {
        DraftBase { title: note.title.clone(), content: note.content.clone(), checklist: note.checklist.clone() }
    }

    fn of_note(note: &Note) -> Self {
        DraftBase { title: note.title.clone(), content: note.content.clone(), checklist: note.checklist.clone() }
    }
}

/// What [`NotesService::save_draft`] did with a draft.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DraftSaved {
    /// Written over the note, which had not moved on.
    Saved(NoteView),
    /// The note changed (or was deleted) on another device: the draft is this new conflicted copy.
    Forked(NoteView),
    /// Deleted on another device, and the draft added nothing to it.
    Gone,
}

/// What the UI is shown of a note. Ids are strings: they exceed JavaScript's safe-integer range
/// only in theory, but a string never rounds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteView {
    pub id: String,
    pub title: String,
    pub content: String,
    pub timestamp: i64,
    /// When this note should remind the user, in epoch milliseconds.
    pub reminder_timestamp: Option<i64>,
    pub is_pinned: bool,
    /// Saved here but not confirmed by the cloud. Always true in guest mode, which never syncs.
    pub unsynced: bool,
    /// The stored ARGB (see `notelikeus_core::palette`); 0 for no colour.
    pub color: i32,
    pub is_archived: bool,
    pub is_trashed: bool,
    pub labels: Vec<String>,
    /// A note is text or a checklist: when this is non-empty, `content` is empty.
    pub checklist: Vec<ChecklistItem>,
    /// The note's images, in the order they were added.
    pub images: Vec<ImageView>,
}

/// One image on a note.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageView {
    pub id: String,
    pub mime_type: String,
    pub size_bytes: u64,
    /// Only on this device so far (a guest's images always are).
    pub pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placement: Option<attachments::AttachmentPlacement>,
}

/// What a background thread needs to show an image without holding the notes: this account's sealed
/// files, and the Worker to fetch an uploaded image this device has not got yet.
#[derive(Clone)]
pub struct ImageSource {
    blobs: notelikeus_core::attachments::Blobs,
    worker: Option<(String, String)>,
}

impl std::fmt::Debug for ImageSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImageSource")
            .field("blobs", &self.blobs)
            .field("worker_configured", &self.worker.is_some())
            .finish()
    }
}

impl ImageSource {
    /// The image's bytes: from this device, or fetched from the Worker and kept (sealed) for next time.
    pub fn bytes(&self, note_id: &str, image_id: &str) -> Result<Vec<u8>, String> {
        if let Some(bytes) = self.blobs.get(image_id).map_err(|e| e.to_string())? {
            return Ok(bytes);
        }
        let (url, token) = self.worker.as_ref().ok_or("This image is on another device and sync isn't on.")?;
        let client = AttachmentsClient::new(url, token).map_err(|e| e.to_string())?;
        let bytes = client.download(note_id, image_id).map_err(|e| match e {
            AttachmentError::Network(_) => "Offline: this image will show once you're back online.".to_string(),
            other => other.to_string(),
        })?;
        // A copy that cannot be kept still shows.
        let _ = self.blobs.put_cached(image_id, &bytes);
        Ok(bytes)
    }

    /// Puts an uploaded image on this device for a backup (NLK-08): fetched from the Worker when it is
    /// not here yet, and kept only when its type is a picture and its size is the one the note records.
    pub fn fetch_for_backup(&self, note_id: &str, image: &ImageView) -> Result<(), BackupFetchError> {
        use BackupFetchError::{Picture, Unavailable};
        if matches!(self.blobs.get(&image.id), Ok(Some(_))) {
            return Ok(());
        }
        let (url, token) = self.worker.as_ref().ok_or(Unavailable("Sync isn't on.".into()))?;
        let client = AttachmentsClient::new(url, token).map_err(|e| Unavailable(e.to_string()))?;
        let bytes = client.download(note_id, &image.id).map_err(|e| match e {
            AttachmentError::Network(_) | AttachmentError::Unauthorized => Unavailable(e.to_string()),
            other => Picture(other.to_string()),
        })?;
        // A listing without a size records 0; then only the type can be checked.
        if (image.size_bytes != 0 && bytes.len() as u64 != image.size_bytes)
            || attachments::sniff_mime(&bytes).is_none()
        {
            return Err(Picture("The downloaded image does not match the one on the note.".into()));
        }
        self.blobs.put_cached(&image.id, &bytes).map_err(|e| Picture(e.to_string()))
    }
}

/// Why a picture could not be fetched for a backup.
#[derive(Debug, PartialEq, Eq)]
pub enum BackupFetchError {
    /// Offline, signed out or the session refused: every later fetch would fail the same way.
    Unavailable(String),
    /// This picture only.
    Picture(String),
}

/// What a search shows: the notes, whether they are near misses, and what the box could not use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchView {
    pub notes: Vec<NoteView>,
    pub is_fuzzy: bool,
    pub search_text: String,
    pub unknown: Vec<String>,
    /// The scope searched, which `in:all` or `is:archived` typed in the box may have changed.
    pub scope: NoteScope,
}

/// A conflicted copy beside the note it was split from: each version's lines, marked `true` where the
/// other version has no such line. `original` is None when no single live note matches.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConflictReview {
    pub copy: NoteView,
    pub original: Option<NoteView>,
    pub original_lines: Vec<(String, bool)>,
    pub copy_lines: Vec<(String, bool)>,
}

/// Which notes a view shows, as the web app's sidebar: Notes, Archive and Trash.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum Scope {
    #[default]
    Notes,
    Archive,
    Trash,
}

/// How many notes each view holds, for the sidebar.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ScopeCounts {
    pub notes: usize,
    pub archive: usize,
    pub trash: usize,
}

/// `validate_note_payload`'s limits on labels, checklists, and attachments.
pub const MAX_LABELS_PER_NOTE: usize = 100;
pub const MAX_CHECKLIST_ITEMS: usize = 500;
pub const MAX_CHECKLIST_ITEM_CHARS: usize = 2_000;
pub const MAX_CHECKLIST_POSITION: i64 = 1_000_000_000;
pub const MAX_LABEL_CHARS: usize = 2_000;
pub const MAX_ATTACHMENTS_PER_NOTE: usize = 20;
pub const MAX_TIMESTAMP_MS: i64 = 9_999_999_999_999;

/// How notes are ordered inside a scope when not searching by typed relevance.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum SortOrder {
    #[default]
    Manual,
    Newest,
    Oldest,
}

/// The form two label names are compared in, as the Kotlin client compares them: trimmed, inner
/// whitespace collapsed, lower case. "Work", " work " and "WORK" are one label.
pub fn label_key(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// A label name as stored: trimmed, inner whitespace collapsed, case kept.
fn tidy_label(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub data_file: String,
    pub note_count: usize,
    pub mode: &'static str,
}

/// The account part of the window: whether sync exists in this build, who is signed in, how it went.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub sync_available: bool,
    pub signed_in: bool,
    pub email: Option<String>,
    /// Edits and deletes saved here that the cloud has not confirmed yet.
    pub waiting: usize,
    /// Epoch millis of the last sync that finished.
    pub last_synced_at: Option<i64>,
    pub last_error: Option<String>,
    /// Set when another device wiped the cloud account and uploads are paused until the user acts.
    pub uploads_blocked_after_wipe: bool,
}

/// What one sync did, in the words the UI shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub uploaded: usize,
    pub downloaded: usize,
    pub conflicted_copies: usize,
    pub deleted_elsewhere: usize,
    pub restored_by_cloud: usize,
    /// Images still only on this device: not uploaded yet, or no image service in this build.
    pub images_waiting: usize,
}

pub struct SystemIds;

impl IdSource for SystemIds {
    fn now_millis(&mut self) -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
    }
    fn random_below_1000(&mut self) -> u32 {
        notelikeus_core::crypto::random_bytes::<4>().map(u32::from_le_bytes).unwrap_or(0) % 1000
    }
}

pub struct NotesService {
    root: PathBuf,
    protector: Box<dyn KeyProtector + Send + Sync>,
    vault: SessionVault,
    config: Option<SyncConfig>,
    session: Option<Session>,
    store: Store,
    /// The account's state. Shared with the writer thread while it saves a snapshot; edits use
    /// `Arc::make_mut`, which copies only if a save of an older snapshot is still running.
    state: Arc<LocalState>,
    /// Writes snapshots of `state` off the caller's thread, newest wins (see `notelikeus_core::writer`).
    writer: StateWriter,
    ids: Box<dyn IdSource + Send>,
    last_synced_at: Option<i64>,
    last_error: Option<String>,
    account_generation: u64,
    /// How many guest notes the last sign-in moved into the account, until the UI takes it.
    /// The server-side end of the last sign-out, still running (SEC-01). Tests wait on it.
    revoking: Option<std::thread::JoinHandle<Result<(), AuthError>>>,
}

/// `%APPDATA%\<folder>`, or `NLK_RUST_DATA_DIR` when set (tests, side-by-side runs). Each front end has
/// its own folder, so two of them never write the same files.
/// How long a step that needs its state on disk (switching accounts, signing out, the end of a sync)
/// waits for the writer before failing. Long, because failing means refusing the step.
const DURABLE_WAIT: Duration = Duration::from_secs(30);

pub fn data_dir_named(folder: &str) -> PathBuf {
    if let Some(dir) = std::env::var_os("NLK_RUST_DATA_DIR") {
        return PathBuf::from(dir);
    }
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(".")).join(folder)
}

fn check_lengths(title: &str, content: &str) -> Result<(), String> {
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("The title is longer than {MAX_TITLE_CHARS} characters."));
    }
    if content.chars().count() > MAX_CONTENT_CHARS {
        return Err(format!("The note is longer than {MAX_CONTENT_CHARS} characters."));
    }
    Ok(())
}

fn auth_message(error: AuthError) -> String {
    error.to_string()
}

impl NotesService {
    /// Opens the signed-in account's notes, or the guest notes when nobody is signed in. Only a
    /// permanently unreadable saved session is cleared; transient I/O errors fail loudly without
    /// forgetting the sign-in.
    pub fn open(
        root: &Path,
        protector: Box<dyn KeyProtector + Send + Sync>,
        ids: Box<dyn IdSource + Send>,
        config: Option<SyncConfig>,
    ) -> Result<Self, String> {
        let vault = SessionVault::open(root, protector.as_ref()).map_err(|e| e.to_string())?;
        let mut last_error = None;
        let session = match vault.load() {
            Ok(session) => session,
            Err(error @ (CoreError::Crypto(_) | CoreError::Json(_) | CoreError::Corrupt(_))) => {
                let _ = vault.clear();
                last_error = Some(format!("The saved sign-in could not be read ({error}); sign in again."));
                None
            }
            Err(error) => return Err(format!("Could not read the saved sign-in: {error}")),
        };
        let owner = session.as_ref().map_or(GUEST.to_string(), |s| s.user_id.clone());
        let store = Store::open(root, &owner, protector.as_ref()).map_err(|e| e.to_string())?;
        let state = store.load().map_err(|e| e.to_string())?;
        Ok(NotesService {
            root: root.to_path_buf(),
            protector,
            vault,
            config,
            session,
            writer: StateWriter::spawn(store.clone()),
            store,
            state: Arc::new(state),
            ids,
            last_synced_at: None,
            last_error,
            account_generation: 0,
            revoking: None,
        })
    }

    pub fn root_dir(&self) -> &Path {
        &self.root
    }

    pub fn account_generation(&self) -> u64 {
        self.account_generation
    }

    pub fn owner_id(&self) -> String {
        self.state.owner_id.clone()
    }

    #[doc(hidden)]
    pub fn switch_account_for_tests(&mut self, user_id: &str) -> Result<AccountView, String> {
        self.signed_in(Session {
            access_token: "test-token".into(),
            refresh_token: None,
            user_id: user_id.into(),
            email: None,
            expires_at_ms: 9_999_999_999_999,
        })
    }

    pub fn uploads_blocked_after_wipe(&self) -> bool {
        self.state.uploads_blocked_after_wipe
    }

    /// Whether a reminder in Notes is still to come after `now` (epoch millis), which is what keeps the
    /// app in the tray when its window closes. A reminder stays on its note after it fires (the card
    /// shows it as overdue), so one that is already due must not count, or the app would never exit.
    pub fn has_pending_reminders(&self, now: i64) -> bool {
        self.state
            .notes
            .values()
            .any(|n| !n.is_trashed && !n.is_archived && n.reminder_timestamp.is_some_and(|at| at > now))
    }

    /// Earliest undelivered active reminder timestamp for the current owner (including eligible
    /// overdue reminders within [`REMINDER_CATCHUP_LOOKBACK_MS`] not yet marked delivered).
    pub fn next_undelivered_reminder_at(&self, now: i64) -> Option<i64> {
        let cutoff = now.saturating_sub(REMINDER_CATCHUP_LOOKBACK_MS);
        self.state
            .notes
            .values()
            .filter(|n| !n.is_trashed && !n.is_archived)
            .filter_map(|n| n.reminder_timestamp.map(|at| (&n.id, at)))
            .filter(|(id, at)| self.state.delivered_reminders.get(*id) != Some(at) && (*at > now || *at >= cutoff))
            .map(|(_, at)| at)
            .min()
    }

    /// Revalidates that the active owner and account generation still match `batch` before
    /// dispatching an OS notification.
    pub fn is_reminder_batch_owner_current(&self, batch: &ReminderDeliveryBatch) -> bool {
        self.state.owner_id == batch.owner_id && self.account_generation == batch.account_generation
    }

    /// Evaluates active reminders at `now`, prunes stale delivery markers, durably persists new
    /// delivery/suppression markers to this account's sealed store, and returns the claimed batch.
    ///
    /// Fail-closed: if durable persistence fails, the in-memory markers are rolled back and an
    /// `Err` is returned so no notification is dispatched without a persisted delivery marker.
    pub fn claim_due_reminders(&mut self, now: i64) -> Result<ReminderDeliveryBatch, String> {
        let owner_id = self.state.owner_id.clone();
        let account_generation = self.account_generation;
        let cutoff = now.saturating_sub(REMINDER_CATCHUP_LOOKBACK_MS);

        let previous_markers = self.state.delivered_reminders.clone();
        let mut next_markers = previous_markers.clone();

        // 1. Prune stale markers whose note was deleted, archived, trashed, cleared, or rescheduled.
        next_markers.retain(|note_id, delivered_at| {
            self.state.notes.get(note_id).is_some_and(|note| {
                !note.is_trashed && !note.is_archived && note.reminder_timestamp == Some(*delivered_at)
            })
        });

        // 2. Collect due active reminders not yet delivered for their current scheduled timestamp.
        let mut delivered = Vec::new();
        let mut suppressed_stale = 0usize;
        let mut next_due_at: Option<i64> = None;

        for note in self.state.notes.values() {
            if note.is_trashed || note.is_archived {
                continue;
            }
            let Some(at) = note.reminder_timestamp else {
                continue;
            };
            if next_markers.get(&note.id) == Some(&at) {
                continue;
            }
            if at <= now {
                next_markers.insert(note.id.clone(), at);
                if at < cutoff {
                    suppressed_stale += 1;
                } else {
                    delivered.push((note.id.clone(), at));
                }
            } else {
                next_due_at = Some(next_due_at.map_or(at, |best| best.min(at)));
            }
        }

        delivered.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

        // 3. Enforce bounded marker storage by evicting the oldest entries if over the cap.
        if next_markers.len() > MAX_DELIVERED_REMINDER_MARKERS {
            let mut by_age: Vec<(i64, String)> = next_markers.iter().map(|(id, ts)| (*ts, id.clone())).collect();
            by_age.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            let excess = next_markers.len() - MAX_DELIVERED_REMINDER_MARKERS;
            for (_, id) in by_age.into_iter().take(excess) {
                next_markers.remove(&id);
            }
        }

        // 4. Persist durably BEFORE any notification is dispatched (at-most-once, fail-closed).
        if next_markers != previous_markers {
            Arc::make_mut(&mut self.state).delivered_reminders = next_markers;
            if let Err(err) = self.persist_durably() {
                Arc::make_mut(&mut self.state).delivered_reminders = previous_markers;
                self.persist();
                return Err(err);
            }
        }

        Ok(ReminderDeliveryBatch { owner_id, account_generation, delivered, suppressed_stale, next_due_at })
    }

    fn switch_to(&mut self, owner: &str) -> Result<(), String> {
        self.flush_before_switch()?;
        let store = Store::open(&self.root, owner, self.protector.as_ref()).map_err(|e| e.to_string())?;
        let state = store.load().map_err(|e| e.to_string())?;
        self.install_store(store, state);
        self.last_synced_at = None;
        self.account_generation = self.account_generation.saturating_add(1);
        Ok(())
    }

    /// Everything accepted for the current account must be on disk before its store is closed:
    /// otherwise switching would drop edits that only exist in memory. Refuses the switch if not.
    fn flush_before_switch(&self) -> Result<(), String> {
        self.writer
            .flush(DURABLE_WAIT)
            .map_err(|e| format!("Could not save this account's notes before switching: {e}"))
    }

    /// Replaces the open store. The old writer is dropped here, which joins its thread after any
    /// write it still had (there is none: callers flush first).
    fn install_store(&mut self, store: Store, state: LocalState) {
        self.writer = StateWriter::spawn(store.clone());
        self.store = store;
        self.state = Arc::new(state);
    }

    fn view(&self, note: &Note) -> NoteView {
        NoteView {
            id: note.id.clone(),
            title: note.title.clone(),
            content: note.content.clone(),
            timestamp: note.timestamp,
            reminder_timestamp: note.reminder_timestamp,
            is_pinned: note.is_pinned,
            unsynced: self.state.pending.contains_key(&note.id),
            color: note.color,
            is_archived: note.is_archived,
            is_trashed: note.is_trashed,
            labels: note.labels.clone(),
            checklist: note.checklist.clone(),
            images: self
                .state
                .attachments
                .get(&note.id)
                .map(|images| {
                    images
                        .iter()
                        .map(|a| ImageView {
                            id: a.id.clone(),
                            mime_type: a.mime_type.clone(),
                            size_bytes: a.size_bytes,
                            pending: a.is_pending(),
                            placement: a.placement.clone(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }
    }

    // --- Images -------------------------------------------------------------------------------------------

    /// Adds an image to a note: its type is read from the bytes, at most 10 MB and 20 per note,
    /// sealed on this device until a sync uploads it. Adding an image is an edit, so the note syncs too.
    pub fn add_image(&mut self, id: &str, bytes: &[u8]) -> Result<NoteView, String> {
        let Some(note) = self.state.notes.get(id) else {
            return Err("That note no longer exists.".into());
        };
        if note.is_trashed {
            return Err("Restore this note from the trash before adding images.".into());
        }
        if self.state.attachments.get(id).map_or(0, Vec::len) >= MAX_ATTACHMENTS_PER_NOTE {
            return Err(format!("A note can have at most {MAX_ATTACHMENTS_PER_NOTE} images."));
        }
        if bytes.is_empty() {
            return Err("That file isn't a picture Notelikeus can attach. Use PNG, JPEG, GIF or WebP.".into());
        }
        if bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err("That image is larger than 10 MB.".into());
        }
        let mime_type = attachments::sniff_mime(bytes)
            .filter(|m| attachments::can_preview(m))
            .ok_or("That file isn't a picture Notelikeus can attach. Use PNG, JPEG, GIF or WebP.")?;
        let image_id = attachments::new_attachment_id().map_err(|e| e.to_string())?;
        let blobs = self.store.blobs();
        blobs.put_pending(&image_id, bytes).map_err(|e| format!("Could not keep the image: {e}"))?;
        let before = Arc::clone(&self.state);
        Arc::make_mut(&mut self.state).attachments.entry(id.to_string()).or_default().push(Attachment {
            id: image_id.clone(),
            mime_type: mime_type.to_string(),
            size_bytes: bytes.len() as u64,
            location: Location::Pending,
            placement: None,
        });
        let now = self.ids.now_millis();
        if let Err(error) = sync::edit_note(Arc::make_mut(&mut self.state), id, now, |_| {}) {
            self.state = before;
            let _ = blobs.remove(&image_id);
            return Err(error.to_string());
        }
        if let Err(message) = self.persist_durably() {
            self.state = before;
            self.persist();
            let _ = blobs.remove(&image_id);
            return Err(message);
        }
        Ok(self.view(&self.state.notes[id]))
    }

    /// Takes an image off a note. An uploaded one is deleted from the cloud at the next sync, and kept
    /// out of the note until then.
    pub fn remove_image(&mut self, id: &str, image_id: &str) -> Result<NoteView, String> {
        let position = self
            .state
            .attachments
            .get(id)
            .and_then(|images| images.iter().position(|a| a.id == image_id))
            .ok_or("That image is no longer on the note.")?;
        let before = Arc::clone(&self.state);
        let removed = Arc::make_mut(&mut self.state).attachments.get_mut(id).map(|images| images.remove(position));
        if self.state.attachments.get(id).is_some_and(Vec::is_empty) {
            Arc::make_mut(&mut self.state).attachments.remove(id);
        }
        if let Some(removed) = &removed
            && !removed.is_pending()
        {
            Arc::make_mut(&mut self.state)
                .attachment_removals
                .entry(id.to_string())
                .or_default()
                .push(removed.id.clone());
        }
        let now = self.ids.now_millis();
        if let Err(error) = sync::edit_note(Arc::make_mut(&mut self.state), id, now, |_| {}) {
            self.state = before;
            return Err(error.to_string());
        }
        self.commit()?;
        self.remove_blobs_once_durable(&[image_id.to_string()]);
        Ok(self.view(&self.state.notes[id]))
    }

    /// For showing images off the window's thread.
    pub fn image_source(&self) -> ImageSource {
        let worker = match (&self.config, &self.session) {
            (Some(config), Some(session)) => {
                config.attachments_url.clone().map(|url| (url, session.access_token.clone()))
            }
            _ => None,
        };
        ImageSource { blobs: self.store.blobs(), worker }
    }

    /// Every uploaded image whose bytes are not readable on this device, with its note's id: what a
    /// backup with pictures fetches before it is written. Pending images are always here.
    pub fn images_missing_locally(&self) -> Vec<(String, ImageView)> {
        let blobs = self.store.blobs();
        self.state
            .attachments
            .iter()
            .filter(|(note_id, _)| self.state.notes.contains_key(*note_id))
            .flat_map(|(note_id, images)| images.iter().map(move |image| (note_id, image)))
            .filter(|(_, image)| !image.is_pending() && !matches!(blobs.get(&image.id), Ok(Some(_))))
            .map(|(note_id, image)| {
                let view = ImageView {
                    id: image.id.clone(),
                    mime_type: image.mime_type.clone(),
                    size_bytes: image.size_bytes,
                    pending: false,
                    placement: image.placement.clone(),
                };
                (note_id.clone(), view)
            })
            .collect()
    }

    /// A note's images go when the note is deleted for good: this device's copies now, the cloud's at
    /// the next sync.
    fn forget_images_of(&mut self, id: &str) -> Vec<String> {
        let images = Arc::make_mut(&mut self.state).attachments.remove(id).unwrap_or_default();
        let uploaded: Vec<String> = images.iter().filter(|a| !a.is_pending()).map(|a| a.id.clone()).collect();
        if !uploaded.is_empty() {
            Arc::make_mut(&mut self.state).attachment_removals.entry(id.to_string()).or_default().extend(uploaded);
        }
        images.into_iter().map(|a| a.id).collect()
    }

    /// Uploads pending images for either already-known notes (before note push) or newly created/forked
    /// notes (after note push). Never uploads while `uploads_blocked_after_wipe` is set.
    fn upload_pending_images(
        &mut self,
        client: &AttachmentsClient,
        only_existing_notes: bool,
    ) -> Result<usize, AttachmentError> {
        if self.state.uploads_blocked_after_wipe {
            return Ok(self.state.attachments.values().flatten().filter(|a| a.is_pending()).count());
        }
        let blobs = self.store.blobs();
        let mut uploaded_ids = Vec::new();
        let mut failed = 0;
        let pending: Vec<(String, Attachment)> = self
            .state
            .attachments
            .iter()
            .filter(|(note_id, _)| {
                !only_existing_notes
                    || self.state.revisions.contains_key(*note_id)
                    || self.state.known_cloud_ids.contains(*note_id)
            })
            .flat_map(|(note, images)| images.iter().filter(|a| a.is_pending()).map(move |a| (note.clone(), a.clone())))
            .collect();
        for (note_id, image) in pending {
            let Ok(Some(bytes)) = blobs.get_pending(&image.id) else {
                failed += 1;
                continue;
            };
            match client.upload(&note_id, &image.id, &image.mime_type, &bytes) {
                Ok(reply) => {
                    let object_key = reply
                        .object_key
                        .unwrap_or_else(|| format!("owners/{}/notes/{note_id}/{}", self.state.owner_id, image.id));
                    if let Some(entry) = Arc::make_mut(&mut self.state)
                        .attachments
                        .get_mut(&note_id)
                        .and_then(|images| images.iter_mut().find(|a| a.id == image.id))
                    {
                        entry.location = Location::Uploaded { object_key };
                        entry.size_bytes = reply.size_bytes.unwrap_or(entry.size_bytes);
                    }
                    // The note's next push names the upload, which is what makes it permanent.
                    if self.state.notes.contains_key(&note_id) && !self.state.pending.contains_key(&note_id) {
                        let now = self.ids.now_millis();
                        let _ = sync::edit_note(Arc::make_mut(&mut self.state), &note_id, now, |_| {});
                    }
                    uploaded_ids.push(image.id.clone());
                }
                Err(AttachmentError::Unauthorized) => {
                    if !uploaded_ids.is_empty() && self.persist_durably().is_ok() {
                        for id in &uploaded_ids {
                            let _ = blobs.release_pending(id);
                        }
                    }
                    return Err(AttachmentError::Unauthorized);
                }
                Err(_) => failed += 1,
            }
        }
        // The pending copies go only once the state that points at the uploads is on disk (AUD-011).
        if !uploaded_ids.is_empty() && self.persist_durably().is_ok() {
            for id in &uploaded_ids {
                let _ = blobs.release_pending(id);
            }
        }
        Ok(failed)
    }

    /// Runs AFTER `sync::sync` (`push_deletes`) so delete conflicts that resurrect a note preserve its
    /// R2 objects. Also purges stale soft-deleted rows once confirmed absent.
    fn flush_attachment_removals(
        &mut self,
        client: &AttachmentsClient,
        transport: &SupabaseTransport,
    ) -> Result<(), AttachmentError> {
        let mut remaining: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
        let removals = std::mem::take(&mut Arc::make_mut(&mut self.state).attachment_removals);
        let mut unauthorized = false;

        for (note_id, ids) in removals {
            for id in ids {
                if unauthorized {
                    remaining.entry(note_id.clone()).or_default().push(id);
                    continue;
                }
                let resurrected = self.state.notes.contains_key(&note_id)
                    && self.state.attachments.get(&note_id).is_some_and(|list| list.iter().any(|a| a.id == id));
                if resurrected {
                    continue;
                }
                match client.delete(&note_id, &id) {
                    Ok(()) | Err(AttachmentError::NotFound) => {}
                    Err(AttachmentError::Unauthorized) => {
                        unauthorized = true;
                        remaining.entry(note_id.clone()).or_default().push(id);
                    }
                    Err(_) => {
                        remaining.entry(note_id.clone()).or_default().push(id);
                    }
                }
            }
        }
        Arc::make_mut(&mut self.state).attachment_removals = remaining;
        if unauthorized {
            return Err(AttachmentError::Unauthorized);
        }

        if let Ok(pending_deleted) = transport.list_pending_deleted_attachments() {
            for row in pending_deleted {
                if !self.state.notes.contains_key(&row.note_id)
                    && matches!(
                        client.delete(&row.note_id, &row.attachment_id),
                        Ok(()) | Err(AttachmentError::NotFound)
                    )
                {
                    let _ = transport.purge_deleted_note_attachment(&row.note_id, &row.attachment_id);
                }
            }
        }
        Ok(())
    }

    /// Copies locally available attachment bytes onto conflicted copies created during sync.
    fn clone_forked_conflict_images(&mut self, forked: &[(String, String)]) {
        let now = self.ids.now_millis();
        for (original_id, copy_id) in forked {
            if self.copy_images_onto(original_id, copy_id, &[]) {
                let _ = sync::edit_note(Arc::make_mut(&mut self.state), copy_id, now, |_| {});
            }
        }
    }

    /// Gives `copy_id` its own staged copy of each of `original_id`'s pictures that this device holds
    /// the bytes of, under fresh attachment ids (an id is an immutable identity, never shared). A
    /// placement is kept when it fits the copy's text as is, or after rebasing it from one of
    /// `rebase_from` (the texts the original's placements may have been made against); otherwise the
    /// picture comes along unplaced. Returns whether any picture was added.
    fn copy_images_onto(&mut self, original_id: &str, copy_id: &str, rebase_from: &[&str]) -> bool {
        let Some(copy_note) = self.state.notes.get(copy_id) else { return false };
        let copy_content = copy_note.content.clone();
        let copy_body = copy_note.checklist.is_empty().then(|| attachments::PlacementBody::new(&copy_content));
        let Some(orig_images) = self.state.attachments.get(original_id).cloned() else { return false };
        let existing = self.state.attachments.get(copy_id).map_or(0, Vec::len);
        if existing >= MAX_ATTACHMENTS_PER_NOTE {
            return false;
        }
        let blobs = self.store.blobs();
        let mut added_any = false;
        for image in orig_images.into_iter().take(MAX_ATTACHMENTS_PER_NOTE - existing) {
            let Ok(Some(bytes)) = blobs.get(&image.id) else {
                continue;
            };
            let Ok(new_id) = attachments::new_attachment_id() else {
                continue;
            };
            if blobs.put_pending(&new_id, &bytes).is_err() {
                continue;
            }
            let placement = copy_body.as_ref().and_then(|body| {
                let fits = |p: &Option<attachments::AttachmentPlacement>| p.as_ref().is_some_and(|p| body.matches(p));
                if fits(&image.placement) {
                    return image.placement.clone();
                }
                rebase_from.iter().find_map(|old| {
                    let mut moved = [image.clone()];
                    attachments::rebase_placements(&mut moved, old, &copy_content);
                    let [moved] = moved;
                    fits(&moved.placement).then_some(moved.placement)?
                })
            });
            Arc::make_mut(&mut self.state).attachments.entry(copy_id.to_string()).or_default().push(Attachment {
                id: new_id,
                mime_type: image.mime_type,
                size_bytes: bytes.len() as u64,
                location: Location::Pending,
                placement,
            });
            added_any = true;
        }
        added_any
    }

    /// Rebuilds each note's images from the account's committed uploads, keeping what only this device has.
    fn hydrate_images(&mut self, transport: &SupabaseTransport) -> Result<(), String> {
        let remote = transport.list_user_attachments().map_err(|e| e.to_string())?;
        let awaiting: std::collections::BTreeSet<String> = self.state.pending.keys().cloned().collect();
        let live: std::collections::BTreeSet<String> = self.state.notes.keys().cloned().collect();
        Arc::make_mut(&mut self.state).attachments = attachments::merge_listing(
            &self.state.attachments,
            &remote,
            &self.state.attachment_removals,
            &awaiting,
            &live,
        );
        Ok(())
    }

    fn in_scope(note: &Note, scope: Scope) -> bool {
        match scope {
            Scope::Notes => !note.is_trashed && !note.is_archived,
            Scope::Archive => !note.is_trashed && note.is_archived,
            Scope::Trash => note.is_trashed,
        }
    }

    fn compare_notes(a: &Note, b: &Note, pin_first: bool, sort: SortOrder) -> std::cmp::Ordering {
        let pin = if pin_first { b.is_pinned.cmp(&a.is_pinned) } else { std::cmp::Ordering::Equal };
        pin.then_with(|| match sort {
            SortOrder::Manual => a.position.cmp(&b.position).then(b.timestamp.cmp(&a.timestamp)).then(b.id.cmp(&a.id)),
            SortOrder::Newest => b.timestamp.cmp(&a.timestamp).then(b.id.cmp(&a.id)),
            SortOrder::Oldest => a.timestamp.cmp(&b.timestamp).then(a.id.cmp(&b.id)),
        })
    }

    /// The notes one view shows: in Notes, pinned first; then most recently edited.
    pub fn list_in(&self, scope: Scope) -> Vec<NoteView> {
        self.list_in_sorted(scope, SortOrder::Newest)
    }

    /// The notes one view shows ordered according to `sort` (with pinned first in `Scope::Notes`).
    pub fn list_in_sorted(&self, scope: Scope, sort: SortOrder) -> Vec<NoteView> {
        let mut notes: Vec<&Note> = self.state.notes.values().filter(|n| Self::in_scope(n, scope)).collect();
        notes.sort_by(|a, b| Self::compare_notes(a, b, scope == Scope::Notes, sort));
        notes.into_iter().map(|n| self.view(n)).collect()
    }

    fn in_sorted_order(&self, sort: SortOrder) -> Vec<&Note> {
        let mut notes: Vec<&Note> = self.state.notes.values().collect();
        notes.sort_by(|a, b| {
            let leads = |n: &Note| n.is_pinned && !n.is_archived && !n.is_trashed;
            leads(b).cmp(&leads(a)).then_with(|| match sort {
                SortOrder::Manual => {
                    a.position.cmp(&b.position).then(b.timestamp.cmp(&a.timestamp)).then(b.id.cmp(&a.id))
                }
                SortOrder::Newest => b.timestamp.cmp(&a.timestamp).then(b.id.cmp(&a.id)),
                SortOrder::Oldest => a.timestamp.cmp(&b.timestamp).then(a.id.cmp(&b.id)),
            })
        });
        notes
    }

    /// The notes `filters` picks out, search box operators included, as of `now` (epoch millis).
    pub fn search(&self, filters: &Filters, now: i64) -> SearchView {
        self.search_sorted(filters, SortOrder::Newest, now)
    }

    /// The notes `filters` picks out, ordered by `sort` when the text box is empty and by relevance otherwise.
    pub fn search_sorted(&self, filters: &Filters, sort: SortOrder, now: i64) -> SearchView {
        let labels = self.label_names();
        let outcome = query::search(self.in_sorted_order(sort), filters, &labels, now, &LocalDays::at(now));
        SearchView {
            notes: outcome.notes.iter().map(|n| self.view(n)).collect(),
            is_fuzzy: outcome.is_fuzzy,
            search_text: outcome.search_text,
            unknown: outcome.unknown,
            scope: outcome.scope,
        }
    }

    /// Whether the note is a copy kept from a sync conflict, by its title, as every client marks them.
    pub fn is_conflicted_copy(&self, id: &str) -> bool {
        self.state.notes.get(id).is_some_and(|n| conflict::is_conflicted_copy_title(&n.title))
    }

    /// A conflicted copy beside the note it was most likely split from, line by line.
    pub fn conflict_review(&self, copy_id: &str) -> Option<ConflictReview> {
        let copy = self.state.notes.get(copy_id).filter(|n| conflict::is_conflicted_copy_title(&n.title))?;
        let original = conflict::find_original(copy, self.state.notes.values());
        let (original_lines, copy_lines) = match original {
            Some(original) => conflict::compare_versions(original, copy),
            None => (Vec::new(), conflict::compare_versions(copy, copy).0),
        };
        Some(ConflictReview {
            copy: self.view(copy),
            original: original.map(|n| self.view(n)),
            original_lines: original_lines.into_iter().map(|l| (l.text, l.changed)).collect(),
            copy_lines: copy_lines.into_iter().map(|l| (l.text, l.changed)).collect(),
        })
    }

    /// The copy's title without the suffix: what it becomes when it is kept as an ordinary note.
    fn retitle_copy(&mut self, copy_id: &str, now: i64) -> Result<(), String> {
        let Some(note) = self.state.notes.get(copy_id) else {
            return Err("That note no longer exists.".into());
        };
        let Some(title) = conflict::original_title_of(&note.title).map(str::to_string) else {
            return Err("That note is not a conflicted copy.".into());
        };
        sync::edit_note(Arc::make_mut(&mut self.state), copy_id, now, |n| n.title = title).map_err(|e| e.to_string())
    }

    /// Keeps both versions: the copy loses its suffix and becomes an ordinary note.
    pub fn keep_both(&mut self, copy_id: &str) -> Result<(), String> {
        let now = self.ids.now_millis();
        self.retitle_copy(copy_id, now)?;
        self.commit()
    }

    /// Keeps the copy's version: the original goes to the trash and the copy takes its title.
    pub fn keep_copy(&mut self, copy_id: &str, original_id: &str) -> Result<(), String> {
        if copy_id == original_id {
            return Err("Choose two different notes.".into());
        }
        if !self.is_conflicted_copy(copy_id) {
            return Err("That note is not a conflicted copy.".into());
        }
        if !self.state.notes.contains_key(original_id) {
            return Err("The original note no longer exists.".into());
        }
        let before = Arc::clone(&self.state);
        let now = self.ids.now_millis();
        let result = sync::edit_note(Arc::make_mut(&mut self.state), original_id, now, |n| n.is_trashed = true)
            .map_err(|e| e.to_string())
            .and_then(|()| self.retitle_copy(copy_id, now));
        if let Err(message) = result {
            self.state = before;
            return Err(message);
        }
        self.commit()
    }

    /// Keeps the current note: the copy goes to the trash, where it can still be restored.
    pub fn keep_original(&mut self, copy_id: &str) -> Result<(), String> {
        self.move_to_trash(copy_id).map(|_| ())
    }

    /// Active notes in each smart view (Reminders, Unfinished, Unlabelled).
    pub fn smart_view_counts(&self, now: i64) -> [usize; 3] {
        query::smart_view_counts(self.state.notes.values(), now)
    }

    /// Saved filters, newest first.
    pub fn saved_filters(&self) -> &[SavedFilter] {
        &self.state.saved_filters
    }

    /// Saves `filters` under `name`, replacing a filter of the same name (ignoring case).
    pub fn save_filter(&mut self, name: &str, filters: &Filters) -> Result<(), String> {
        if name.trim().is_empty() {
            return Err("A saved filter needs a name.".into());
        }
        Arc::make_mut(&mut self.state).saved_filters = query::with_saved(&self.state.saved_filters, name, filters);
        self.commit()
    }

    pub fn delete_saved_filter(&mut self, name: &str) -> Result<(), String> {
        Arc::make_mut(&mut self.state).saved_filters = query::without_saved(&self.state.saved_filters, name);
        self.commit()
    }

    pub fn counts(&self) -> ScopeCounts {
        let mut counts = ScopeCounts::default();
        for note in self.state.notes.values() {
            if Self::in_scope(note, Scope::Trash) {
                counts.trash += 1;
            } else if Self::in_scope(note, Scope::Archive) {
                counts.archive += 1;
            } else {
                counts.notes += 1;
            }
        }
        counts
    }

    pub fn note(&self, id: &str) -> Option<NoteView> {
        self.state.notes.get(id).map(|n| self.view(n))
    }

    /// Changes one note through the sync engine (so the change is queued for upload and re-stamped)
    /// and saves, putting everything back if the save fails.
    fn modify(&mut self, id: &str, change: impl FnOnce(&mut Note)) -> Result<NoteView, String> {
        if !self.state.notes.contains_key(id) {
            return Err("That note no longer exists.".into());
        }
        let now = self.ids.now_millis();
        sync::edit_note(Arc::make_mut(&mut self.state), id, now, change).map_err(|e| e.to_string())?;
        self.commit()?;
        Ok(self.view(&self.state.notes[id]))
    }

    pub fn set_color(&mut self, id: &str, color: i32) -> Result<NoteView, String> {
        match self.state.notes.get(id) {
            Some(note) if note.color == color => Ok(self.view(note)),
            _ => self.modify(id, |n| n.color = color),
        }
    }

    /// Schedules a reminder for an active note. Delivery is handled by the running desktop app.
    pub fn set_reminder_timestamp(&mut self, id: &str, timestamp: i64) -> Result<NoteView, String> {
        if timestamp <= self.ids.now_millis() || timestamp > MAX_TIMESTAMP_MS {
            return Err("Choose a valid time in the future.".into());
        }
        match self.state.notes.get(id) {
            Some(note) if note.is_archived || note.is_trashed => Err("Only notes in Notes can have reminders.".into()),
            Some(note) if note.reminder_timestamp == Some(timestamp) => Ok(self.view(note)),
            Some(_) => {
                Arc::make_mut(&mut self.state).delivered_reminders.remove(id);
                self.modify(id, |n| n.reminder_timestamp = Some(timestamp))
            }
            None => Err("That note no longer exists.".into()),
        }
    }

    pub fn clear_reminder(&mut self, id: &str) -> Result<NoteView, String> {
        match self.state.notes.get(id) {
            Some(note) if note.reminder_timestamp.is_none() => Ok(self.view(note)),
            Some(_) => {
                Arc::make_mut(&mut self.state).delivered_reminders.remove(id);
                self.modify(id, |n| n.reminder_timestamp = None)
            }
            None => Err("That note no longer exists.".into()),
        }
    }

    pub fn set_archived(&mut self, id: &str, archived: bool) -> Result<NoteView, String> {
        self.modify(id, |n| n.is_archived = archived)
    }

    /// Moving to the trash is an edit like any other: the note syncs as trashed and can come back.
    pub fn move_to_trash(&mut self, id: &str) -> Result<NoteView, String> {
        self.modify(id, |n| n.is_trashed = true)
    }

    pub fn restore_from_trash(&mut self, id: &str) -> Result<NoteView, String> {
        self.modify(id, |n| n.is_trashed = false)
    }

    /// Applies an eligible mutation across deduplicated `ids` in a single atomic local save.
    /// Returns without writing to disk when no notes actually change, and rolls back in-memory
    /// state if durable persistence fails.
    fn bulk_modify<F>(
        &mut self,
        ids: &[String],
        mut eligible: impl FnMut(&Note) -> bool,
        mut change: F,
        clear_delivered_reminder: bool,
    ) -> Result<BulkMutationReport, String>
    where
        F: FnMut(&mut Note),
    {
        let owner_id = self.state.owner_id.clone();
        let account_generation = self.account_generation;

        // Deduplicate preserving request order.
        let mut unique_ids = Vec::with_capacity(ids.len());
        let mut seen = std::collections::HashSet::with_capacity(ids.len());
        for id in ids {
            if !id.is_empty() && seen.insert(id.as_str()) {
                unique_ids.push(id.clone());
            }
        }
        let requested = unique_ids.len();
        if unique_ids.is_empty() {
            return Ok(BulkMutationReport {
                owner_id,
                account_generation,
                requested: 0,
                changed_ids: Vec::new(),
                skipped_ids: Vec::new(),
            });
        }

        let previous_state = Arc::clone(&self.state);
        let now = self.ids.now_millis();
        let mut changed_ids = Vec::new();
        let mut skipped_ids = Vec::new();

        for id in &unique_ids {
            let is_eligible = self.state.notes.get(id).is_some_and(&mut eligible);
            if !is_eligible {
                skipped_ids.push(id.clone());
                continue;
            }
            if clear_delivered_reminder {
                Arc::make_mut(&mut self.state).delivered_reminders.remove(id);
            }
            if let Err(e) = sync::edit_note(Arc::make_mut(&mut self.state), id, now, &mut change) {
                self.state = previous_state;
                return Err(e.to_string());
            }
            changed_ids.push(id.clone());
        }

        if !changed_ids.is_empty()
            && let Err(err) = self.persist_durably()
        {
            self.state = previous_state;
            self.persist();
            return Err(err);
        }

        Ok(BulkMutationReport { owner_id, account_generation, requested, changed_ids, skipped_ids })
    }

    /// Pins or unpins eligible active (non-trashed, non-archived) notes in one atomic save.
    pub fn bulk_set_pinned(&mut self, ids: &[String], pinned: bool) -> Result<BulkMutationReport, String> {
        self.bulk_modify(
            ids,
            |n| !n.is_trashed && !n.is_archived && n.is_pinned != pinned,
            |n| n.is_pinned = pinned,
            false,
        )
    }

    /// Archives or unarchives eligible non-trashed notes in one atomic save.
    pub fn bulk_set_archived(&mut self, ids: &[String], archived: bool) -> Result<BulkMutationReport, String> {
        self.bulk_modify(ids, |n| !n.is_trashed && n.is_archived != archived, |n| n.is_archived = archived, archived)
    }

    /// Moves eligible non-trashed notes to trash in one atomic save.
    pub fn bulk_move_to_trash(&mut self, ids: &[String]) -> Result<BulkMutationReport, String> {
        self.bulk_modify(ids, |n| !n.is_trashed, |n| n.is_trashed = true, true)
    }

    /// Restores eligible trashed notes from trash in one atomic save.
    pub fn bulk_restore_from_trash(&mut self, ids: &[String]) -> Result<BulkMutationReport, String> {
        self.bulk_modify(ids, |n| n.is_trashed, |n| n.is_trashed = false, false)
    }

    /// Sets the note color on eligible non-trashed notes in one atomic save.
    pub fn bulk_set_color(&mut self, ids: &[String], color: i32) -> Result<BulkMutationReport, String> {
        self.bulk_modify(ids, |n| !n.is_trashed && n.color != color, |n| n.color = color, false)
    }

    /// Applies or removes a label across eligible non-trashed notes in one atomic save.
    pub fn bulk_set_label(&mut self, ids: &[String], name: &str, on: bool) -> Result<BulkMutationReport, String> {
        let name = Self::check_label(name)?;
        let key = label_key(&name);
        let canonical = self.label_names().into_iter().find(|existing| label_key(existing) == key).unwrap_or(name);
        self.bulk_modify(
            ids,
            |n| {
                if n.is_trashed {
                    return false;
                }
                let has = n.labels.iter().any(|l| label_key(l) == key);
                if on { !has && n.labels.len() < MAX_LABELS_PER_NOTE } else { has }
            },
            |n| {
                if on {
                    n.labels.push(canonical.clone());
                } else {
                    n.labels.retain(|l| label_key(l) != key);
                }
            },
            false,
        )
    }

    /// Moves an active note one slot earlier within its own group (`PINNED` or `OTHERS`) under
    /// [`SortOrder::Manual`]. First position is a safe no-op with zero disk writes.
    pub fn move_note_up(&mut self, id: &str) -> Result<ReorderNoteReport, String> {
        self.move_note_step(id, true)
    }

    /// Moves an active note one slot later within its own group (`PINNED` or `OTHERS`) under
    /// [`SortOrder::Manual`]. Last position is a safe no-op with zero disk writes.
    pub fn move_note_down(&mut self, id: &str) -> Result<ReorderNoteReport, String> {
        self.move_note_step(id, false)
    }

    fn move_note_step(&mut self, id: &str, up: bool) -> Result<ReorderNoteReport, String> {
        let owner_id = self.state.owner_id.clone();
        let account_generation = self.account_generation;
        let Some(target) = self.state.notes.get(id) else {
            return Err("That note no longer exists.".into());
        };
        if target.is_trashed || target.is_archived {
            return Err("Only notes in Notes can be reordered.".into());
        }
        let target_pinned = target.is_pinned;

        // Build deterministic manual order for this note's group only (PINNED vs OTHERS).
        let mut group: Vec<(String, i64, i64)> = self
            .state
            .notes
            .values()
            .filter(|n| !n.is_trashed && !n.is_archived && n.is_pinned == target_pinned)
            .map(|n| (n.id.clone(), n.position, n.timestamp))
            .collect();
        group.sort_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2)).then(b.0.cmp(&a.0)));

        let Some(idx) = group.iter().position(|(nid, _, _)| nid == id) else {
            return Err("That note no longer exists.".into());
        };
        let neighbor_idx = if up {
            if idx == 0 {
                return Ok(ReorderNoteReport {
                    owner_id,
                    account_generation,
                    moved_id: id.to_string(),
                    previous_positions: Vec::new(),
                });
            }
            idx - 1
        } else {
            if idx + 1 >= group.len() {
                return Ok(ReorderNoteReport {
                    owner_id,
                    account_generation,
                    moved_id: id.to_string(),
                    previous_positions: Vec::new(),
                });
            }
            idx + 1
        };

        let (_, cur_pos, _) = group[idx];
        let (neighbor_id, neighbor_pos, _) = group[neighbor_idx].clone();

        // Fast path: if both positions are distinct and unique within the group, swap just those 2 notes.
        let cur_unique = group.iter().filter(|(_, p, _)| *p == cur_pos).count() == 1;
        let neighbor_unique = group.iter().filter(|(_, p, _)| *p == neighbor_pos).count() == 1;

        let (updates, undo_positions) = if cur_pos != neighbor_pos && cur_unique && neighbor_unique {
            (
                vec![(id.to_string(), neighbor_pos), (neighbor_id.clone(), cur_pos)],
                vec![(id.to_string(), cur_pos), (neighbor_id, neighbor_pos)],
            )
        } else {
            // Ties or exhausted positions: record spaced pre-move positions for deterministic Undo
            // (so Undo restores the exact visual order regardless of timestamp updates), then swap
            // in the sorted group and assign spaced post-move positions (step 1000).
            let undo_positions: Vec<(String, i64)> = group
                .iter()
                .enumerate()
                .map(|(i, (nid, _, _))| (nid.clone(), (i as i64).saturating_mul(1_000)))
                .collect();
            group.swap(idx, neighbor_idx);
            let updates: Vec<(String, i64)> = group
                .iter()
                .enumerate()
                .filter_map(|(i, (nid, old_pos, _))| {
                    let new_pos = (i as i64).saturating_mul(1_000);
                    if *old_pos != new_pos { Some((nid.clone(), new_pos)) } else { None }
                })
                .collect();
            (updates, undo_positions)
        };

        if updates.is_empty() {
            return Ok(ReorderNoteReport {
                owner_id,
                account_generation,
                moved_id: id.to_string(),
                previous_positions: Vec::new(),
            });
        }

        let previous_state = Arc::clone(&self.state);
        let now = self.ids.now_millis();
        for (nid, new_pos) in updates {
            if let Err(e) = sync::edit_note(Arc::make_mut(&mut self.state), &nid, now, |n| n.position = new_pos) {
                self.state = previous_state;
                return Err(e.to_string());
            }
        }

        if let Err(err) = self.persist_durably() {
            self.state = previous_state;
            self.persist();
            return Err(err);
        }

        Ok(ReorderNoteReport {
            owner_id,
            account_generation,
            moved_id: id.to_string(),
            previous_positions: undo_positions,
        })
    }

    /// Restores previous `position` values for active notes in one atomic save (used by Undo).
    pub fn restore_note_positions(&mut self, previous_positions: &[(String, i64)]) -> Result<usize, String> {
        if previous_positions.is_empty() {
            return Ok(0);
        }
        let previous_state = Arc::clone(&self.state);
        let now = self.ids.now_millis();
        let mut restored = 0usize;
        for (nid, old_pos) in previous_positions {
            let eligible =
                self.state.notes.get(nid).is_some_and(|n| !n.is_trashed && !n.is_archived && n.position != *old_pos);
            if !eligible {
                continue;
            }
            if let Err(e) = sync::edit_note(Arc::make_mut(&mut self.state), nid, now, |n| n.position = *old_pos) {
                self.state = previous_state;
                return Err(e.to_string());
            }
            restored += 1;
        }
        if restored > 0
            && let Err(err) = self.persist_durably()
        {
            self.state = previous_state;
            self.persist();
            return Err(err);
        }
        Ok(restored)
    }

    /// Deletes every note in the trash for good, in one save. Returns how many went.
    pub fn empty_trash(&mut self) -> Result<usize, String> {
        let trashed: Vec<String> = self.state.notes.values().filter(|n| n.is_trashed).map(|n| n.id.clone()).collect();
        if trashed.is_empty() {
            return Ok(0);
        }
        let now = self.ids.now_millis();
        let mut images = Vec::new();
        for id in &trashed {
            sync::delete_note(Arc::make_mut(&mut self.state), id, now).map_err(|e| e.to_string())?;
            images.extend(self.forget_images_of(id));
        }
        self.commit()?;
        self.remove_blobs_once_durable(&images);
        Ok(trashed.len())
    }

    /// Every label: the registry and every label on a note, one per name (compared as [`label_key`]),
    /// sorted ignoring case.
    pub fn label_names(&self) -> Vec<String> {
        let mut seen = std::collections::BTreeMap::new();
        let on_notes = self.state.notes.values().filter(|n| !n.is_trashed).flat_map(|n| n.labels.iter());
        for name in self.state.label_registry.iter().chain(on_notes) {
            seen.entry(label_key(name)).or_insert_with(|| tidy_label(name));
        }
        seen.into_values().collect()
    }

    fn check_label(name: &str) -> Result<String, String> {
        let name = tidy_label(name);
        if name.is_empty() {
            return Err("A label needs a name.".into());
        }
        if name.chars().count() > MAX_LABEL_CHARS {
            return Err(format!("A label can be at most {MAX_LABEL_CHARS} characters."));
        }
        Ok(name)
    }

    /// Adds a label to the registry. A name that already exists (ignoring case and spacing) returns
    /// the existing one rather than a near-duplicate.
    pub fn create_label(&mut self, name: &str) -> Result<String, String> {
        let name = Self::check_label(name)?;
        if let Some(existing) = self.label_names().into_iter().find(|n| label_key(n) == label_key(&name)) {
            if !self.state.label_registry.iter().any(|n| label_key(n) == label_key(&existing)) {
                Arc::make_mut(&mut self.state).label_registry.push(existing.clone());
                self.commit()?;
            }
            return Ok(existing);
        }
        Arc::make_mut(&mut self.state).label_registry.push(name.clone());
        self.commit()?;
        Ok(name)
    }

    /// Puts a label on a note, or takes it off.
    pub fn set_note_label(&mut self, id: &str, name: &str, on: bool) -> Result<NoteView, String> {
        let name = Self::check_label(name)?;
        let key = label_key(&name);
        let note = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        let has = note.labels.iter().any(|l| label_key(l) == key);
        if has == on {
            return Ok(self.view(note));
        }
        if on && note.labels.len() >= MAX_LABELS_PER_NOTE {
            return Err(format!("A note can have at most {MAX_LABELS_PER_NOTE} labels."));
        }
        self.modify(id, |n| {
            if on {
                n.labels.push(name);
            } else {
                n.labels.retain(|l| label_key(l) != key);
            }
        })
    }

    /// Renames a label everywhere: the registry and every note carrying it (each such note syncs).
    /// Renaming onto an existing label merges the two.
    pub fn rename_label(&mut self, old: &str, new: &str) -> Result<(), String> {
        let new = Self::check_label(new)?;
        let (old_key, new_key) = (label_key(old), label_key(&new));
        let now = self.ids.now_millis();
        let carrying: Vec<String> = self
            .state
            .notes
            .values()
            .filter(|n| n.labels.iter().any(|l| label_key(l) == old_key))
            .map(|n| n.id.clone())
            .collect();
        for id in carrying {
            sync::edit_note(Arc::make_mut(&mut self.state), &id, now, |n| {
                n.labels.retain(|l| label_key(l) != old_key && label_key(l) != new_key);
                n.labels.push(new.clone());
            })
            .map_err(|e| e.to_string())?;
        }
        Arc::make_mut(&mut self.state).label_registry.retain(|l| label_key(l) != old_key && label_key(l) != new_key);
        Arc::make_mut(&mut self.state).label_registry.push(new);
        self.commit()
    }

    /// How many notes carry a label (any case), counting archived and trashed ones: the notes
    /// `delete_label` would edit.
    pub fn label_note_count(&self, name: &str) -> usize {
        let key = label_key(name);
        self.state.notes.values().filter(|n| n.labels.iter().any(|l| label_key(l) == key)).count()
    }

    /// Deletes a label: off every note (each syncs) and out of the registry. The notes stay.
    pub fn delete_label(&mut self, name: &str) -> Result<(), String> {
        let key = label_key(name);
        let now = self.ids.now_millis();
        let carrying: Vec<String> = self
            .state
            .notes
            .values()
            .filter(|n| n.labels.iter().any(|l| label_key(l) == key))
            .map(|n| n.id.clone())
            .collect();
        for id in carrying {
            sync::edit_note(Arc::make_mut(&mut self.state), &id, now, |n| n.labels.retain(|l| label_key(l) != key))
                .map_err(|e| e.to_string())?;
        }
        Arc::make_mut(&mut self.state).label_registry.retain(|l| label_key(l) != key);
        self.commit()
    }

    /// Replaces a checklist note's items (the editor's ticks, edits, additions and removals).
    pub fn set_checklist(&mut self, id: &str, items: Vec<ChecklistItem>) -> Result<NoteView, String> {
        if items.len() > MAX_CHECKLIST_ITEMS {
            return Err(format!("A checklist can have at most {MAX_CHECKLIST_ITEMS} items."));
        }
        if let Some(item) = items.iter().find(|i| i.text.chars().count() > MAX_CHECKLIST_ITEM_CHARS) {
            let start: String = item.text.chars().take(20).collect();
            return Err(format!("A checklist item is longer than {MAX_CHECKLIST_ITEM_CHARS} characters ({start}…)."));
        }
        match self.state.notes.get(id) {
            Some(note) if note.checklist == items => Ok(self.view(note)),
            _ => self.modify(id, |n| n.checklist = items),
        }
    }

    /// Saves a checklist note's title and items together while preserving its `content` field.
    pub fn update_checklist_note(
        &mut self,
        id: &str,
        title: &str,
        items: Vec<ChecklistItem>,
    ) -> Result<NoteView, String> {
        check_lengths(title, "")?;
        if items.len() > MAX_CHECKLIST_ITEMS {
            return Err(format!("A checklist can have at most {MAX_CHECKLIST_ITEMS} items."));
        }
        if let Some(item) = items.iter().find(|i| i.text.chars().count() > MAX_CHECKLIST_ITEM_CHARS) {
            let start: String = item.text.chars().take(20).collect();
            return Err(format!("A checklist item is longer than {MAX_CHECKLIST_ITEM_CHARS} characters ({start}…)."));
        }
        let current = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if current.title == title && current.checklist == items {
            return Ok(self.view(current));
        }
        self.modify(id, |n| {
            n.title = title.to_string();
            n.checklist = items;
        })
    }

    /// Text to checklist, as the web editor converts: each non-empty line, trimmed, becomes an unticked
    /// item; an empty note gets one empty item.
    pub fn convert_to_checklist(&mut self, id: &str) -> Result<NoteView, String> {
        let note = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if !note.checklist.is_empty() {
            return Ok(self.view(note));
        }
        let mut lines: Vec<String> =
            note.content.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect();
        if lines.is_empty() {
            lines.push(String::new());
        }
        if lines.len() > MAX_CHECKLIST_ITEMS {
            return Err(format!("A checklist can have at most {MAX_CHECKLIST_ITEMS} items."));
        }
        if let Some(line) = lines.iter().find(|l| l.chars().count() > MAX_CHECKLIST_ITEM_CHARS) {
            let start: String = line.chars().take(20).collect();
            return Err(format!("A checklist item is longer than {MAX_CHECKLIST_ITEM_CHARS} characters ({start}…)."));
        }
        self.modify(id, move |n| {
            n.content.clear();
            n.checklist = lines
                .into_iter()
                .enumerate()
                .map(|(position, text)| ChecklistItem { text, is_checked: false, position: position as i64 })
                .collect();
        })
    }

    /// Checklist to text: the item texts, trimmed, one per line. The ticks are not kept.
    pub fn convert_to_text(&mut self, id: &str) -> Result<NoteView, String> {
        let note = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if note.checklist.is_empty() {
            return Ok(self.view(note));
        }
        let mut items = note.checklist.clone();
        items.sort_by_key(|i| i.position);
        let content = items.iter().map(|i| i.text.trim()).collect::<Vec<_>>().join("\n");
        if content.chars().count() > MAX_CONTENT_CHARS {
            return Err(format!("The note is longer than {MAX_CONTENT_CHARS} characters."));
        }
        self.modify(id, move |n| {
            n.checklist.clear();
            n.content = content;
        })
    }

    /// Pinned first, then most recently edited.
    pub fn list(&self) -> Vec<NoteView> {
        let mut notes: Vec<&Note> = self.state.notes.values().filter(|n| !n.is_trashed).collect();
        notes.sort_by(|a, b| b.is_pinned.cmp(&a.is_pinned).then(b.timestamp.cmp(&a.timestamp)).then(b.id.cmp(&a.id)));
        notes.into_iter().map(|n| self.view(n)).collect()
    }

    /// Hands the current state to the writer thread. The change is accepted in memory at once and is
    /// on disk once [`NotesService::persistence`] says so; a failed write is retried and reported
    /// there, never dropped. Callers that must not continue until the disk has it use
    /// [`NotesService::persist_durably`].
    fn commit(&mut self) -> Result<(), String> {
        self.persist();
        Ok(())
    }

    /// Deletes this device's copies of images only once the state that no longer refers to them is on
    /// disk. Otherwise a crash could bring back a note pointing at a file that is gone (for an image
    /// never uploaded, a permanent loss). If the save cannot be confirmed the files stay; the orphan
    /// sweep after the next sync removes them.
    fn remove_blobs_once_durable(&mut self, ids: &[String]) {
        if ids.is_empty() || self.persist_durably().is_err() {
            return;
        }
        let blobs = self.store.blobs();
        for id in ids {
            let _ = blobs.remove(id);
        }
    }

    fn persist(&mut self) -> u64 {
        self.writer.submit(Arc::clone(&self.state))
    }

    /// Submits the state and waits until it is on disk.
    fn persist_durably(&mut self) -> Result<(), String> {
        let seq = self.persist();
        self.writer.wait_durable(seq, DURABLE_WAIT).map_err(|e| format!("Could not save: {e}"))
    }

    /// Where saving stands: what has been handed to the writer, what is on disk, and the last error.
    pub fn persistence(&self) -> WriterStatus {
        self.writer.status()
    }

    /// If anything is not on disk yet, writes the current state now (waking a writer that is backing
    /// off after a failure) and waits up to `timeout` for it.
    pub fn save_outstanding(&mut self, timeout: Duration) -> Result<(), String> {
        if self.writer.status().is_idle() {
            return Ok(());
        }
        let seq = self.persist();
        self.writer.wait_durable(seq, timeout).map_err(|e| format!("Could not save: {e}"))
    }

    /// Blocks until everything accepted so far is on disk (shutdown, account switches).
    pub fn flush_to_disk(&self, timeout: Duration) -> Result<(), String> {
        self.writer.flush(timeout).map_err(|e| format!("Could not save: {e}"))
    }

    pub fn create(&mut self, title: &str, content: &str) -> Result<NoteView, String> {
        check_lengths(title, content)?;
        let id = sync::create_note(Arc::make_mut(&mut self.state), self.ids.as_mut(), |n| {
            n.title = title.to_string();
            n.content = content.to_string();
        });
        self.commit()?;
        Ok(self.view(&self.state.notes[&id]))
    }

    /// No-op when nothing changed, so an autosave of identical text does not re-stamp the note.
    pub fn update(&mut self, id: &str, title: &str, content: &str) -> Result<NoteView, String> {
        check_lengths(title, content)?;
        let current = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if current.title == title && current.content == content {
            return Ok(self.view(current));
        }
        if self.state.attachments.contains_key(id) {
            let old_content = current.content.clone();
            if let Some(images) = Arc::make_mut(&mut self.state).attachments.get_mut(id) {
                attachments::rebase_placements(images, &old_content, content);
            }
        }
        let now = self.ids.now_millis();
        sync::edit_note(Arc::make_mut(&mut self.state), id, now, |n| {
            n.title = title.to_string();
            n.content = content.to_string();
        })
        .map_err(|e| e.to_string())?;
        self.commit()?;
        Ok(self.view(&self.state.notes[id]))
    }

    /// Saves an editor draft of note `id` that was typed against `base`.
    ///
    /// The editor holds its draft while a sync runs on a worker. A pull can replace the stored note
    /// underneath it (another device's edit) or delete it. A plain [`update`](Self::update) would
    /// then write the draft over the newer words, queued against the newer revision, so the server
    /// would accept it and the other device's edit would be gone (SDI-01). Like the web's
    /// `decideEditorSave` and Android's `EditorViewModel`, a draft whose note moved on is kept as a
    /// "(conflicted copy)" and the note keeps the other device's version.
    pub fn save_draft(
        &mut self,
        id: &str,
        base: &DraftBase,
        draft: &DraftBase,
        is_checklist: bool,
    ) -> Result<DraftSaved, String> {
        check_lengths(&draft.title, if is_checklist { "" } else { &draft.content })?;
        let stored = self.state.notes.get(id).map(DraftBase::of_note);
        match stored {
            Some(stored) if stored == *base || stored == *draft => {
                let saved = if is_checklist {
                    self.update_checklist_note(id, &draft.title, draft.checklist.clone())?
                } else {
                    self.update(id, &draft.title, &draft.content)?
                };
                Ok(DraftSaved::Saved(saved))
            }
            // Deleted elsewhere and nothing typed since: there is nothing of this device's to keep.
            None if draft == base => Ok(DraftSaved::Gone),
            _ => {
                let mut source = self.state.notes.get(id).cloned().unwrap_or_else(|| Note::new(0, 0));
                source.title = draft.title.clone();
                source.content = if is_checklist { String::new() } else { draft.content.clone() };
                source.checklist = draft.checklist.clone();
                source.is_trashed = false;
                let stored_content = self.state.notes.get(id).map(|n| n.content.clone());
                let copy_id = sync::create_note(Arc::make_mut(&mut self.state), self.ids.as_mut(), |n| {
                    let copy = conflict::conflicted_copy_of(&source, n.local_id);
                    *n = Note { timestamp: n.timestamp, ..copy };
                });
                // The copy gets its own staged copy of each picture this device still holds (SDI-04);
                // the original keeps its own. Placements typed against the draft's base text follow it.
                let rebase_from: Vec<&str> =
                    [Some(base.content.as_str()), stored_content.as_deref()].into_iter().flatten().collect();
                self.copy_images_onto(id, &copy_id, &rebase_from);
                // Accepted in memory and handed to the writer, which retries a failed write and
                // reports it (see `commit`); there is no synchronous failure to roll back here.
                self.commit()?;
                Ok(DraftSaved::Forked(self.view(&self.state.notes[&copy_id])))
            }
        }
    }

    pub fn set_image_placement(&mut self, id: &str, image_id: &str, offset: Option<u64>) -> Result<NoteView, String> {
        let note = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if note.is_trashed || !note.checklist.is_empty() {
            return Err("Picture placement is available in text notes.".into());
        }
        let images = self.state.attachments.get(id).ok_or("That picture no longer exists.")?;
        let index = images.iter().position(|image| image.id == image_id).ok_or("That picture no longer exists.")?;
        let placement = if let Some(offset) = offset {
            let body = attachments::PlacementBody::new(&note.content);
            let ordinal = images
                .iter()
                .filter_map(|image| image.placement.as_ref())
                .filter(|placement| placement.offset == offset && body.matches(placement))
                .map(|placement| placement.ordinal)
                .max()
                .map_or(0, |last| (last + 1).min((1 << 53) - 1));
            Some(body.at(offset, ordinal).ok_or("Choose a position between text blocks.")?)
        } else {
            None
        };
        if images[index].placement == placement {
            return Ok(self.view(note));
        }
        let now = self.ids.now_millis();
        Arc::make_mut(&mut self.state).attachments.get_mut(id).unwrap()[index].placement = placement;
        sync::edit_note(Arc::make_mut(&mut self.state), id, now, |_| {}).map_err(|e| e.to_string())?;
        self.commit()?;
        Ok(self.view(&self.state.notes[id]))
    }

    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<NoteView, String> {
        let current = self.state.notes.get(id).ok_or("That note no longer exists.")?;
        if current.is_pinned == pinned {
            return Ok(self.view(current));
        }
        let now = self.ids.now_millis();
        sync::edit_note(Arc::make_mut(&mut self.state), id, now, |n| n.is_pinned = pinned)
            .map_err(|e| e.to_string())?;
        self.commit()?;
        Ok(self.view(&self.state.notes[id]))
    }

    /// Returns the deleted note so the UI can offer Undo by re-creating it.
    pub fn delete(&mut self, id: &str) -> Result<NoteView, String> {
        let removed = self.view(self.state.notes.get(id).ok_or("That note no longer exists.")?);
        let now = self.ids.now_millis();
        sync::delete_note(Arc::make_mut(&mut self.state), id, now).map_err(|e| e.to_string())?;
        let images = self.forget_images_of(id);
        self.commit()?;
        self.remove_blobs_once_durable(&images);
        Ok(removed)
    }

    pub fn info(&self) -> AppInfo {
        AppInfo {
            data_file: self.store.state_path().display().to_string(),
            note_count: self.state.notes.len(),
            mode: if self.session.is_some() { "account" } else { "guest" },
        }
    }

    pub fn account(&self) -> AccountView {
        let unconfirmed_deletes =
            self.state.tombstones.values().filter(|t| t.origin == TombstoneOrigin::Local { confirmed: false }).count();
        AccountView {
            sync_available: self.config.is_some(),
            signed_in: self.session.is_some(),
            email: self.session.as_ref().and_then(|s| s.email.clone()),
            waiting: if self.session.is_some() { self.state.pending.len() + unconfirmed_deletes } else { 0 },
            last_synced_at: self.last_synced_at,
            last_error: self.last_error.clone(),
            uploads_blocked_after_wipe: self.state.uploads_blocked_after_wipe,
        }
    }

    fn auth(&self) -> Result<AuthClient, String> {
        let config = self.config.as_ref().ok_or("Sync isn't set up in this build.")?;
        AuthClient::new(&config.url, &config.publishable_key).map_err(auth_message)
    }

    /// The challenge page to open before asking for a code, when this build's project needs one.
    pub fn captcha_page_url(&self) -> Option<String> {
        self.config.as_ref().and_then(|c| c.captcha_page_url.clone())
    }

    /// Emails a sign-in code. `captcha_token` is the Turnstile token when the project requires one.
    pub fn request_code(&self, email: &str, captcha_token: Option<&str>) -> Result<(), String> {
        if !email.contains('@') {
            return Err("Enter your email address.".into());
        }
        if self.captcha_page_url().is_some() && captcha_token.is_none() {
            return Err("Sign-in needs a quick security check before we can email a code. Try again.".into());
        }
        self.auth()?.request_email_code(email, captcha_token).map_err(auth_message)
    }

    pub fn verify_code(&mut self, email: &str, code: &str) -> Result<AccountView, String> {
        let session = self.auth()?.verify_email_code(email, code).map_err(auth_message)?;
        self.signed_in(session)
    }

    #[cfg(test)]
    fn sign_in_with_password(&mut self, email: &str, password: &str) -> Result<AccountView, String> {
        let session = self.auth()?.sign_in_with_password(email, password).map_err(auth_message)?;
        self.signed_in(session)
    }

    fn signed_in(&mut self, session: Session) -> Result<AccountView, String> {
        let owner = session.user_id.clone();
        self.flush_before_switch()?;
        let store = Store::open(&self.root, &owner, self.protector.as_ref()).map_err(|e| e.to_string())?;
        let state = store.load().map_err(|e| e.to_string())?;
        self.vault.save(&session).map_err(|e| format!("Could not save the sign-in: {e}"))?;
        self.install_store(store, state);
        self.session = Some(session);
        self.last_synced_at = None;
        self.last_error = None;
        self.account_generation = self.account_generation.saturating_add(1);
        Ok(self.account())
    }

    /// Signs out: forgets the session here, shows the guest notes, and ends the session on the server.
    /// The account's notes stay sealed on disk.
    ///
    /// Ending it on the server is what makes the sign-out hold (SEC-01): until then the refresh token
    /// still works, so a copy taken from this device beforehand could keep the account open. It runs
    /// on its own thread, because the window calls this directly and the network can take its time,
    /// and it is best effort: signing out never waits for, or fails on, the network.
    pub fn sign_out(&mut self) -> Result<AccountView, String> {
        self.flush_before_switch()?;
        let ended = self.session.clone();
        let view = self.forget_session()?;
        if let Some(session) = ended {
            self.revoke_in_background(session);
        }
        Ok(view)
    }

    fn revoke_in_background(&mut self, session: Session) {
        let Ok(auth) = self.auth() else { return };
        self.revoking = Some(std::thread::spawn(move || {
            let result = auth.sign_out(&session);
            if let Err(error) = &result {
                eprintln!("[notelikeus] The server-side sign-out did not complete: {error}");
            }
            result
        }));
    }

    /// Waits for the background server-side sign-out started by [`Self::sign_out`], if any.
    #[cfg(test)]
    fn finish_revoking(&mut self) -> Option<Result<(), AuthError>> {
        self.revoking.take().map(|handle| handle.join().expect("the revoke thread panicked"))
    }

    /// Forgets the session on this device and shows the guest notes, without telling the server: for
    /// a session the server has already ended (a refused refresh, a deleted account).
    fn forget_session(&mut self) -> Result<AccountView, String> {
        let guest_store = Store::open(&self.root, GUEST, self.protector.as_ref()).map_err(|e| e.to_string())?;
        let guest_state = guest_store.load().map_err(|e| e.to_string())?;
        self.vault.clear().map_err(|e| e.to_string())?;
        self.install_store(guest_store, guest_state);
        self.session = None;
        self.last_synced_at = None;
        self.last_error = None;
        self.account_generation = self.account_generation.saturating_add(1);
        Ok(self.account())
    }

    fn refreshed(&mut self, auth: &AuthClient) -> Result<Session, String> {
        let current = self.session.clone().ok_or("Sign in to sync.")?;
        let token = current.refresh_token.as_deref().ok_or("The sign-in has ended; sign in again.")?;
        match auth.refresh(token) {
            Ok(session) => {
                if session.user_id != current.user_id {
                    let _ = self.persist_durably();
                    let _ = self.forget_session();
                    // The refresh handed back a live session nobody asked for; end it on the server too.
                    self.revoke_in_background(session);
                    return Err("The signed-in account changed unexpectedly; sign in again.".into());
                }
                self.vault.save(&session).map_err(|e| e.to_string())?;
                self.session = Some(session.clone());
                Ok(session)
            }
            Err(AuthError::SessionExpired | AuthError::Refused { .. }) => {
                // Save already-completed progress on the account before switching back to guest. The
                // server has already ended this session, so there is nothing to revoke.
                let _ = self.persist_durably();
                let _ = self.forget_session();
                Err("The sign-in has ended; sign in again. Your notes are still on this device.".into())
            }
            Err(other) => Err(auth_message(other)),
        }
    }

    fn handle_account_deleted_from_sync(&mut self) -> String {
        let _ = self.vault.clear();
        // Stop the writer first, or a save still in flight could recreate the files just removed.
        // The account is gone server-side, so its local state is not needed even if this fails.
        let _ = self.writer.flush(DURABLE_WAIT);
        let _ = self.store.remove_account_data();
        self.session = None;
        self.last_synced_at = None;
        let _ = self.switch_to(GUEST);
        let message = "This account was deleted. Signed out and returned to guest notes.".to_string();
        self.last_error = Some(message.clone());
        message
    }

    /// One full sync of the signed-in account. Progress made before a failure is kept on disk, so
    /// the next sync carries on from there.
    pub fn sync_now(&mut self) -> Result<SyncSummary, String> {
        let result = self.sync_once();
        if result.is_err() {
            // A run can stop on any `?` part-way through: a token refresh that fails on the network,
            // an attachments client that cannot be built. Whatever the cloud confirmed before that
            // (revisions, cleared queue entries) is written now, not left in memory (SDI-05). The
            // store is whichever account is open now: after a sign-out on an ended session it is the
            // guest's, and that save is harmless. The run's own error message is kept. It goes through
            // the writer, like every save, so it cannot land out of order with one already queued.
            let _ = self.persist_durably();
        }
        result
    }

    fn sync_once(&mut self) -> Result<SyncSummary, String> {
        let config = self.config.clone().ok_or("Sync isn't set up in this build.")?;
        let auth = self.auth()?;
        let mut session = self.session.clone().ok_or("Sign in to sync.")?;
        if self.state.owner_id != session.user_id {
            return Err("Signed-in account mismatch; sign in again.".into());
        }
        if session.needs_refresh(self.ids.now_millis()) {
            session = self.refreshed(&auth)?;
        }
        // Nothing goes to the server that is not already on this disk. Otherwise a crash after the
        // upload could leave an older pending edit on disk that is pushed again against a newer
        // cloud revision and comes back as a conflicted copy.
        self.persist_durably()?;
        let mut transport = SupabaseTransport::new(&config.url, &config.publishable_key, &session.access_token)
            .map_err(|e| e.to_string())?;
        // Step A: upload pending images ONLY for notes already known on the server (new notes wait
        // until Step D after `sync::sync` creates their note row).
        if let Some(url) = &config.attachments_url
            && !self.state.uploads_blocked_after_wipe
        {
            let mut client = AttachmentsClient::new(url, &session.access_token).map_err(|e| e.to_string())?;
            if matches!(self.upload_pending_images(&client, true), Err(AttachmentError::Unauthorized)) {
                session = self.refreshed(&auth)?;
                transport.set_access_token(&session.access_token);
                client.set_access_token(&session.access_token);
                let _ = self.upload_pending_images(&client, true);
            }
        }

        // Step B: pull, conflict-resolve, push pending edits, and push deletes.
        let mut result = sync::sync(Arc::make_mut(&mut self.state), &mut transport, self.ids.as_mut());
        if matches!(result, Err(SyncError::Transport(TransportError::Unauthorized))) {
            session = self.refreshed(&auth)?;
            transport.set_access_token(&session.access_token);
            result = sync::sync(Arc::make_mut(&mut self.state), &mut transport, self.ids.as_mut());
        }
        if matches!(result, Err(SyncError::Transport(TransportError::AccountDeleted))) {
            return Err(self.handle_account_deleted_from_sync());
        }

        let mut hydrated_images = false;
        // Step C & D: only when sync succeeded, clone conflict images, upload remaining pending images
        // (for newly created notes or forks), flush confirmed attachment removals, and hydrate.
        if let Ok(report) = &result {
            self.clone_forked_conflict_images(&report.forked_sources);
            if let Some(url) = &config.attachments_url {
                let mut client = AttachmentsClient::new(url, &session.access_token).map_err(|e| e.to_string())?;
                if !self.state.uploads_blocked_after_wipe
                    && matches!(self.upload_pending_images(&client, false), Err(AttachmentError::Unauthorized))
                {
                    session = self.refreshed(&auth)?;
                    transport.set_access_token(&session.access_token);
                    client.set_access_token(&session.access_token);
                    let _ = self.upload_pending_images(&client, false);
                }
                if matches!(self.flush_attachment_removals(&client, &transport), Err(AttachmentError::Unauthorized)) {
                    session = self.refreshed(&auth)?;
                    transport.set_access_token(&session.access_token);
                    client.set_access_token(&session.access_token);
                    let _ = self.flush_attachment_removals(&client, &transport);
                }
            }
            hydrated_images = self.hydrate_images(&transport).is_ok();
        }

        let images_waiting = self.state.attachments.values().flatten().filter(|a| a.is_pending()).count();
        // Saved whatever happened: a half-finished run's confirmed pushes must not be forgotten.
        let saved = self.persist_durably();
        match result {
            Ok(report) => {
                saved?;
                // The old on-disk listing still needs these cached files until the new one is durable.
                if hydrated_images {
                    let keep_ids: BTreeSet<String> =
                        self.state.attachments.values().flatten().map(|a| a.id.clone()).collect();
                    let _ = self.store.blobs().prune_orphans(&keep_ids);
                }
                self.last_synced_at = Some(self.ids.now_millis());
                self.last_error = None;
                Ok(SyncSummary {
                    uploaded: report.pushed.len(),
                    downloaded: report.pulled,
                    conflicted_copies: report.conflicted_copies.len(),
                    deleted_elsewhere: report.deleted_remotely.len(),
                    restored_by_cloud: report.restored_by_cloud.len(),
                    images_waiting,
                })
            }
            Err(error) => {
                let message = match error {
                    SyncError::Transport(TransportError::Network(_)) => {
                        "Offline. Your changes are saved here and will sync later.".to_string()
                    }
                    SyncError::Transport(TransportError::WipeGenerationStale) => {
                        "This account's cloud notes were deleted on another device. Nothing was uploaded.".to_string()
                    }
                    SyncError::Transport(TransportError::ReauthenticationRequired) => {
                        "Your sign-in is too old for this action. Sign out and sign in again.".to_string()
                    }
                    SyncError::Transport(TransportError::AccountNoteLimit) => {
                        "This account has reached its cloud storage limit. Delete notes you no longer need to sync new ones."
                            .to_string()
                    }
                    other => format!("Sync failed: {other}"),
                };
                self.last_error = Some(message.clone());
                Err(message)
            }
        }
    }

    /// Wipes all cloud notes, tombstones, and remote attachments for the signed-in account, leaving
    /// local notes intact on this device and recording the new `wipe_generation`.
    pub fn delete_cloud_data(&mut self) -> Result<(), String> {
        let config = self.config.clone().ok_or("Sync isn't set up in this build.")?;
        let auth = self.auth()?;
        let mut session = self.session.clone().ok_or("Sign in to manage cloud data.")?;
        if self.state.owner_id != session.user_id {
            return Err("Signed-in account mismatch; sign in again.".into());
        }
        if session.needs_refresh(self.ids.now_millis()) {
            session = self.refreshed(&auth)?;
        }
        let mut transport = SupabaseTransport::new(&config.url, &config.publishable_key, &session.access_token)
            .map_err(|e| e.to_string())?;
        let wipe_res = match transport.delete_all_user_cloud_data() {
            Err(TransportError::Unauthorized) => {
                session = self.refreshed(&auth)?;
                transport.set_access_token(&session.access_token);
                transport.delete_all_user_cloud_data()
            }
            other => other,
        };
        let new_gen = match wipe_res {
            Ok(gen_val) => gen_val,
            Err(TransportError::AccountDeleted) => return Err(self.handle_account_deleted_from_sync()),
            Err(TransportError::ReauthenticationRequired) => {
                return Err("Your sign-in is too old to wipe cloud data. Sign out and sign in again.".into());
            }
            Err(TransportError::Network(_)) => return Err("Offline. Check your connection and try again.".into()),
            Err(other) => return Err(format!("Could not delete cloud data: {other}")),
        };

        if let Some(url) = &config.attachments_url
            && let Ok(client) = AttachmentsClient::new(url, &session.access_token)
        {
            if let Ok(pending_deleted) = transport.list_pending_deleted_attachments() {
                for row in pending_deleted {
                    let _ = client.delete(&row.note_id, &row.attachment_id);
                }
            }
            let _ = transport.finalize_cloud_wipe();
        }

        let blobs = self.store.blobs();
        let old_attachments = std::mem::take(&mut Arc::make_mut(&mut self.state).attachments);
        for (note_id, images) in old_attachments {
            let mut kept = Vec::new();
            for mut image in images {
                if image.is_pending() {
                    kept.push(image);
                } else if let Ok(Some(bytes)) = blobs.get(&image.id)
                    && blobs.put_pending(&image.id, &bytes).is_ok()
                {
                    image.location = Location::Pending;
                    kept.push(image);
                }
            }
            if !kept.is_empty() {
                Arc::make_mut(&mut self.state).attachments.insert(note_id, kept);
            }
        }

        Arc::make_mut(&mut self.state).wipe_generation = new_gen;
        Arc::make_mut(&mut self.state).last_remote_revision = 0;
        Arc::make_mut(&mut self.state).revisions.clear();
        Arc::make_mut(&mut self.state).synced_timestamps.clear();
        Arc::make_mut(&mut self.state).known_cloud_ids.clear();
        Arc::make_mut(&mut self.state).pending.clear();
        Arc::make_mut(&mut self.state).tombstones.clear();
        Arc::make_mut(&mut self.state).attachment_removals.clear();
        Arc::make_mut(&mut self.state).uploads_blocked_after_wipe = false;
        self.persist_durably()?;
        self.last_error = None;
        Ok(())
    }

    /// Adopts the current server `wipe_generation`, clears the wipe block, queues all local notes for
    /// upload, and syncs.
    pub fn reupload_after_wipe(&mut self) -> Result<SyncSummary, String> {
        let config = self.config.clone().ok_or("Sync isn't set up in this build.")?;
        let auth = self.auth()?;
        let mut session = self.session.clone().ok_or("Sign in to sync.")?;
        if self.state.owner_id != session.user_id {
            return Err("Signed-in account mismatch; sign in again.".into());
        }
        if session.needs_refresh(self.ids.now_millis()) {
            session = self.refreshed(&auth)?;
        }
        let mut transport = SupabaseTransport::new(&config.url, &config.publishable_key, &session.access_token)
            .map_err(|e| e.to_string())?;
        let gen_res = match transport.get_sync_generation() {
            Err(TransportError::Unauthorized) => {
                session = self.refreshed(&auth)?;
                transport.set_access_token(&session.access_token);
                transport.get_sync_generation()
            }
            other => other,
        };
        let remote_gen = match gen_res {
            Ok(gen_val) => gen_val,
            Err(TransportError::AccountDeleted) => return Err(self.handle_account_deleted_from_sync()),
            Err(TransportError::Network(_)) => return Err("Offline. Check your connection and try again.".into()),
            Err(other) => return Err(format!("Could not reach the server: {other}")),
        };

        Arc::make_mut(&mut self.state).wipe_generation = remote_gen;
        Arc::make_mut(&mut self.state).last_remote_revision = 0;
        Arc::make_mut(&mut self.state).uploads_blocked_after_wipe = false;
        Arc::make_mut(&mut self.state).revisions.clear();
        Arc::make_mut(&mut self.state).synced_timestamps.clear();
        Arc::make_mut(&mut self.state).known_cloud_ids.clear();
        Arc::make_mut(&mut self.state).tombstones.clear();
        Arc::make_mut(&mut self.state).pending.clear();
        let note_ids: Vec<String> = self.state.notes.keys().cloned().collect();
        for id in note_ids {
            Arc::make_mut(&mut self.state).push_seq = self.state.push_seq.saturating_add(1);
            let seq = self.state.push_seq;
            Arc::make_mut(&mut self.state)
                .pending
                .insert(id, notelikeus_core::store::PendingPush { base_revision: None, seq });
        }
        self.persist_durably()?;
        self.sync_now()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notelikeus_core::crypto::PlaintextKeyProtectorForTests;

    struct TestIds(i64);
    impl IdSource for TestIds {
        fn now_millis(&mut self) -> i64 {
            self.0 += 1;
            self.0
        }
        fn random_below_1000(&mut self) -> u32 {
            1
        }
    }

    fn root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nlk-app-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// Removes a test folder while a service's writer thread may still be finishing a save into it.
    fn remove_test_dir(dir: impl AsRef<Path>) {
        for _ in 0..200 {
            match std::fs::remove_dir_all(dir.as_ref()) {
                Ok(()) => return,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        panic!("could not remove {}", dir.as_ref().display());
    }

    fn open_with(dir: &Path, config: Option<SyncConfig>, ids: Box<dyn IdSource + Send>) -> NotesService {
        NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), ids, config).unwrap()
    }

    fn open(dir: &Path) -> NotesService {
        open_with(dir, None, Box::new(TestIds(1_000)))
    }

    /// The native app runs sync and sign-in on a worker thread, so the service must be able to move there.
    #[test]
    fn the_service_can_move_to_a_worker_thread() {
        fn is_send<T: Send>() {}
        is_send::<NotesService>();
    }

    /// Closing the window hides the app to the tray only while a reminder is still to come. A reminder
    /// stays on its note after it fires, so an overdue one must not keep the app running for ever.
    #[test]
    fn only_a_reminder_still_to_come_keeps_the_app_in_the_tray() {
        let dir = root("pending-reminders");
        let mut service = open(&dir);
        let note = service.create("Dentist", "call").unwrap();
        assert!(!service.has_pending_reminders(5_000), "no reminder set");

        service.set_reminder_timestamp(&note.id, 10_000).unwrap();
        assert!(service.has_pending_reminders(5_000), "due later");
        assert!(!service.has_pending_reminders(10_000), "due now: the timer delivers it, nothing is left to wait for");
        assert!(!service.has_pending_reminders(20_000), "already fired and still on the note, shown as overdue");

        service.set_archived(&note.id, true).unwrap();
        assert!(!service.has_pending_reminders(5_000), "archived notes do not remind");
        drop(service);
        remove_test_dir(dir);
    }

    /// A real 1x1 PNG.
    pub(crate) const TINY_PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00,
        0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0xF8, 0xCF, 0xC0, 0xF0, 0x1F, 0x00, 0x05, 0x00, 0x01, 0xFF,
        0x89, 0x99, 0x3D, 0x1D, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn images_are_kept_sealed_on_the_note_and_go_with_it() {
        let dir = root("images");
        let mut service = open(&dir);
        let note = service.create("Garden", "beds").unwrap();
        assert!(service.add_image(&note.id, b"%PDF-1.7 not a picture").unwrap_err().contains("PNG, JPEG, GIF or WebP"));
        assert!(service.add_image(&note.id, &vec![0u8; MAX_ATTACHMENT_BYTES + 1]).unwrap_err().contains("10 MB"));
        let with = service.add_image(&note.id, TINY_PNG).unwrap();
        assert_eq!(with.images.len(), 1);
        assert_eq!((with.images[0].mime_type.as_str(), with.images[0].pending), ("image/png", true));
        let image = with.images[0].id.clone();
        assert_eq!(service.image_source().bytes(&note.id, &image).unwrap(), TINY_PNG, "readable here, offline");

        // After a restart it is still there; removing it forgets the bytes too.
        drop(service);
        let mut service = open(&dir);
        assert_eq!(service.note(&note.id).unwrap().images.len(), 1);
        let without = service.remove_image(&note.id, &image).unwrap();
        assert!(without.images.is_empty());
        assert!(service.image_source().bytes(&note.id, &image).is_err());
        assert!(service.state.attachment_removals.is_empty(), "a pending image has nothing in the cloud to delete");

        // Deleting a note for good takes its images; an uploaded one is queued for the cloud's delete.
        let second = service.add_image(&note.id, TINY_PNG).unwrap().images[0].id.clone();
        if let Some(images) = Arc::make_mut(&mut service.state).attachments.get_mut(&note.id) {
            images[0].location = Location::Uploaded { object_key: "owners/x/notes/n/i".into() };
        }
        service.move_to_trash(&note.id).unwrap();
        service.empty_trash().unwrap();
        assert!(service.state.attachments.is_empty());
        assert_eq!(service.state.attachment_removals.get(&note.id), Some(&vec![second.clone()]));
        assert!(service.image_source().bytes(&note.id, &second).is_err());
        remove_test_dir(dir);
    }

    #[test]
    fn a_conflict_review_keeps_one_version_or_both_and_trashes_nothing_for_good() {
        let dir = root("review");
        let mut service = open(&dir);
        let original = service.create("Groceries", "milk").unwrap();
        let copy = service.create("Groceries (conflicted copy)", "milk\neggs").unwrap();
        assert!(service.is_conflicted_copy(&copy.id) && !service.is_conflicted_copy(&original.id));
        let review = service.conflict_review(&copy.id).unwrap();
        assert_eq!(review.original.as_ref().map(|n| n.id.as_str()), Some(original.id.as_str()));
        assert_eq!(review.copy_lines, [("milk".to_string(), false), ("eggs".to_string(), true)]);
        assert!(service.conflict_review(&original.id).is_none(), "only a copy is reviewed");

        // Keep the copy: the original goes to the trash and the copy takes its title.
        service.keep_copy(&copy.id, &original.id).unwrap();
        assert!(service.note(&original.id).unwrap().is_trashed);
        assert_eq!(service.note(&copy.id).unwrap().title, "Groceries");

        // Keep both: the suffix goes. Keep the original: the copy goes to the trash.
        let second = service.create("Groceries (conflicted copy)", "bread").unwrap();
        service.keep_both(&second.id).unwrap();
        assert_eq!(service.note(&second.id).unwrap().title, "Groceries");
        let third = service.create("Trip (conflicted copy)", "").unwrap();
        service.keep_original(&third.id).unwrap();
        assert!(service.note(&third.id).unwrap().is_trashed);
        remove_test_dir(dir);
    }

    #[test]
    fn search_uses_operators_and_saved_filters_survive_a_restart() {
        let dir = root("search");
        let mut service = open(&dir);
        let work = service.create("Quarterly report", "slides").unwrap();
        service.set_note_label(&work.id, "Work", true).unwrap();
        let list = service.create("Packing", "passport\ncharger").unwrap();
        service.convert_to_checklist(&list.id).unwrap();
        let old = service.create("Receipts", "scanned").unwrap();
        service.set_archived(&old.id, true).unwrap();

        let ids = |view: SearchView| view.notes.into_iter().map(|n| n.title).collect::<Vec<_>>();
        let now = 2_000_000_000_000;
        let typed = |text: &str| Filters { search: text.into(), ..Filters::default() };
        assert_eq!(ids(service.search(&typed("label:work"), now)), ["Quarterly report"]);
        assert_eq!(ids(service.search(&typed("has:unchecked"), now)), ["Packing"]);
        let archived = service.search(&typed("is:archived"), now);
        assert_eq!(archived.scope, NoteScope::Archive);
        assert_eq!(ids(archived), ["Receipts"]);
        assert_eq!(service.search(&typed("in:all"), now).notes.len(), 3);
        assert_eq!(service.smart_view_counts(now), [0, 1, 1], "reminders, unfinished, unlabelled (active only)");

        let filters = typed("label:work");
        service.save_filter("Work stuff", &filters).unwrap();
        assert!(service.save_filter("  ", &filters).is_err());
        drop(service);
        let mut service = open(&dir);
        assert_eq!(service.saved_filters().len(), 1);
        assert_eq!(service.saved_filters()[0].filters.search, "label:work");
        service.delete_saved_filter("Work stuff").unwrap();
        assert!(service.saved_filters().is_empty());
        remove_test_dir(dir);
    }

    #[test]
    fn notes_persist_across_restarts() {
        let dir = root("persist");
        let mut service = open(&dir);
        let note = service.create("Trip", "pack").unwrap();
        service.update(&note.id, "Trip", "pack, passport").unwrap();
        drop(service);
        let reopened = open(&dir);
        let listed = reopened.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].content, "pack, passport");
        assert!(listed[0].unsynced, "guest notes are never confirmed by a cloud");
        remove_test_dir(dir);
    }

    #[test]
    fn an_unchanged_autosave_does_not_restamp_the_note() {
        let dir = root("noop");
        let mut service = open(&dir);
        let note = service.create("A", "b").unwrap();
        let again = service.update(&note.id, "A", "b").unwrap();
        assert_eq!(again.timestamp, note.timestamp);
        remove_test_dir(dir);
    }

    #[test]
    fn pinned_notes_come_first_then_newest() {
        let dir = root("order");
        let mut service = open(&dir);
        let old = service.create("old", "").unwrap();
        let _mid = service.create("mid", "").unwrap();
        let _new = service.create("new", "").unwrap();
        service.set_pinned(&old.id, true).unwrap();
        let titles: Vec<String> = service.list().into_iter().map(|n| n.title).collect();
        assert_eq!(titles, ["old", "new", "mid"]);
        remove_test_dir(dir);
    }

    #[test]
    fn delete_returns_the_note_and_removes_it_for_good() {
        let dir = root("delete");
        let mut service = open(&dir);
        let note = service.create("gone", "soon").unwrap();
        let removed = service.delete(&note.id).unwrap();
        assert_eq!(removed.content, "soon");
        assert!(service.list().is_empty());
        assert!(open(&dir).list().is_empty());
        assert!(service.update(&note.id, "x", "y").is_err());
        remove_test_dir(dir);
    }

    #[test]
    fn over_long_notes_are_refused_before_anything_is_saved() {
        let dir = root("limits");
        let mut service = open(&dir);
        assert!(service.create(&"t".repeat(MAX_TITLE_CHARS + 1), "").is_err());
        assert!(service.create("", &"c".repeat(MAX_CONTENT_CHARS + 1)).is_err());
        // Counted in characters, as Postgres char_length does: 2000 emoji is a valid title.
        assert!(service.create(&"😀".repeat(MAX_TITLE_CHARS), "").is_ok());
        assert_eq!(service.list().len(), 1);
        remove_test_dir(dir);
    }

    #[test]
    fn a_failed_save_is_reported_kept_in_memory_and_retried() {
        let dir = root("failed-save");
        let mut service = open(&dir);
        service.create("kept", "").unwrap();
        service.flush_to_disk(Duration::from_secs(10)).unwrap();
        // Block rotation of `state.nlkr` to `state.nlkr.prev` by putting a directory in its way.
        let prev = service.store.state_path().with_extension("nlkr.prev");
        std::fs::create_dir_all(&prev).unwrap();
        // The edit is accepted in memory, but the disk does not have it, and that is reported.
        service.create("pending", "").unwrap();
        let error = service.flush_to_disk(Duration::from_millis(500)).unwrap_err();
        assert!(error.starts_with("Could not save"), "{error}");
        let status = service.persistence();
        assert!(status.error.is_some() && !status.is_idle(), "{status:?}");
        let mut titles: Vec<String> = service.list().into_iter().map(|n| n.title).collect();
        titles.sort();
        assert_eq!(titles, ["kept", "pending"], "nothing is rolled back or dropped");
        // Switching account is refused while this account's edits are not on disk.
        assert!(service.sign_out().is_err());
        // Once the obstacle is gone the writer's retry lands it.
        std::fs::remove_dir(&prev).unwrap();
        service.flush_to_disk(Duration::from_secs(30)).unwrap();
        assert_eq!(service.persistence().error, None);
        drop(service);
        let mut titles: Vec<String> = open(&dir).list().into_iter().map(|n| n.title).collect();
        titles.sort();
        assert_eq!(titles, ["kept", "pending"]);
        remove_test_dir(dir);
    }

    #[test]
    fn without_a_configured_project_there_is_no_sync() {
        let dir = root("no-sync");
        let mut service = open(&dir);
        let account = service.account();
        assert!(!account.sync_available && !account.signed_in);
        assert!(service.request_code("someone@example.test", None).is_err());
        assert!(service.sync_now().is_err());
        remove_test_dir(dir);
    }

    #[test]
    fn a_project_that_needs_the_security_check_never_asks_without_a_token() {
        let dir = root("needs-captcha");
        let config = SyncConfig {
            // Port 9 (discard): if the check were skipped, the request would fail as a network error instead.
            url: "http://127.0.0.1:9".into(),
            publishable_key: "k".into(),
            captcha_page_url: Some("https://notelikeus.pages.dev/captcha".into()),
            attachments_url: None,
        };
        let service = open_with(&dir, Some(config), Box::new(TestIds(1)));
        assert_eq!(service.captcha_page_url().as_deref(), Some("https://notelikeus.pages.dev/captcha"));
        let error = service.request_code("someone@example.test", None).unwrap_err();
        assert!(error.contains("security check"), "{error}");
        remove_test_dir(dir);
    }

    #[test]
    fn an_unreadable_saved_session_is_forgotten_and_the_notes_still_open() {
        let dir = root("bad-session");
        let mut service = open(&dir);
        service.create("guest note", "").unwrap();
        drop(service);
        std::fs::write(dir.join("session.nlkr"), b"damaged").unwrap();
        let reopened = open(&dir);
        assert!(!reopened.account().signed_in);
        assert!(reopened.account().last_error.is_some());
        assert_eq!(reopened.list().len(), 1);
        assert!(!dir.join("session.nlkr").exists());
        remove_test_dir(dir);
    }

    /// Against a LOCAL Supabase stack only; see crates/notelikeus-core/tests/live_supabase.rs.
    fn live_config() -> Option<SyncConfig> {
        let url = std::env::var("NLK_TEST_SUPABASE_URL").ok()?;
        assert!(url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:"));
        Some(SyncConfig {
            url,
            publishable_key: std::env::var("NLK_TEST_SUPABASE_KEY").ok()?,
            captcha_page_url: None,
            attachments_url: std::env::var("NLK_TEST_ATTACHMENTS_URL").ok(),
        })
    }

    #[test]
    fn signed_in_notes_sync_between_installs_and_stay_apart_from_guest_notes() {
        let Some(config) = live_config() else {
            eprintln!("skipped: set NLK_TEST_SUPABASE_URL and NLK_TEST_SUPABASE_KEY");
            return;
        };
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let email = format!("nlk-app-{nanos}@example.test");
        AuthClient::new(&config.url, &config.publishable_key)
            .unwrap()
            .sign_up(&email, "a-long-test-password-1")
            .unwrap();

        let (dir_a, dir_b) = (root("live-a"), root("live-b"));
        let mut laptop = open_with(&dir_a, Some(config.clone()), Box::new(TestIds(1_000_000)));
        laptop.create("written as a guest", "").unwrap();
        laptop.sign_in_with_password(&email, "a-long-test-password-1").unwrap();
        assert!(laptop.list().is_empty(), "guest notes are not merged into the account without Import");
        assert_eq!(laptop.account().waiting, 0, "signing in queues no guest notes for upload");
        assert_eq!(
            laptop.guest_notes_offer().unwrap(),
            Some(GuestNotesOffer { notes: 1, pictures: 0 }),
            "the guest note stays in guest mode until the user chooses Import",
        );
        laptop.create("Groceries", "milk").unwrap();
        assert_eq!(laptop.account().waiting, 1);
        let summary = laptop.sync_now().unwrap();
        assert_eq!(summary.uploaded, 1);
        assert_eq!(laptop.account().waiting, 0);

        // Another install signs in to the same account and gets only the account's note, not the
        // guest note, until Import is chosen explicitly.
        let mut desktop = open_with(&dir_b, Some(config.clone()), Box::new(TestIds(9_000_000)));
        desktop.sign_in_with_password(&email, "a-long-test-password-1").unwrap();
        desktop.sync_now().unwrap();
        let mut titles: Vec<String> = desktop.list().into_iter().map(|n| n.title).collect();
        titles.sort();
        assert_eq!(titles, ["Groceries"]);

        // Import is the explicit choice that copies guest notes into the account and uploads them.
        let report = laptop.import_guest_notes().unwrap();
        assert_eq!(report.notes_imported, 1);
        let summary = laptop.sync_now().unwrap();
        assert_eq!(summary.uploaded, 1);
        desktop.sync_now().unwrap();
        let mut titles: Vec<String> = desktop.list().into_iter().map(|n| n.title).collect();
        titles.sort();
        assert_eq!(titles, ["Groceries", "written as a guest"]);

        // The sign-in survives a restart; Import cleared the guest store, so signing out shows no
        // duplicate.
        drop(laptop);
        let mut laptop = open_with(&dir_a, Some(config), Box::new(TestIds(2_000_000)));
        assert!(laptop.account().signed_in);
        assert_eq!(laptop.list().len(), 2);
        laptop.sign_out().unwrap();
        assert!(laptop.list().is_empty(), "the guest note now lives in the account, not twice");

        remove_test_dir(dir_a);
        remove_test_dir(dir_b);
    }

    #[test]
    fn signed_in_images_upload_between_installs_and_delete_through_local_worker() {
        let Some(config) = live_config() else {
            eprintln!("skipped: set NLK_TEST_SUPABASE_URL and NLK_TEST_SUPABASE_KEY");
            return;
        };
        let Some(worker) = config.attachments_url.as_deref() else {
            eprintln!("skipped: set NLK_TEST_ATTACHMENTS_URL to a local attachments Worker");
            return;
        };
        assert!(
            worker.starts_with("http://127.0.0.1:") || worker.starts_with("http://localhost:"),
            "this test uploads and deletes data, so it only runs against a local Worker, not {worker}"
        );

        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let email = format!("nlk-native-images-{nanos}@example.test");
        let auth = AuthClient::new(&config.url, &config.publishable_key).unwrap();
        auth.sign_up(&email, "a-long-test-password-1").unwrap();

        let (dir_a, dir_b) = (root("images-live-a"), root("images-live-b"));
        let mut laptop = open_with(&dir_a, Some(config.clone()), Box::new(TestIds(1_000_000)));
        laptop.sign_in_with_password(&email, "a-long-test-password-1").unwrap();
        let note = laptop.create("A picture", "kept sealed on each device").unwrap();
        laptop.sync_now().unwrap(); // The Worker only accepts uploads for a note that already exists.
        let with_image = laptop.add_image(&note.id, TINY_PNG).unwrap();
        let image_id = with_image.images[0].id.clone();
        assert!(with_image.images[0].pending);

        let uploaded = laptop.sync_now().unwrap();
        assert_eq!(uploaded.images_waiting, 0, "the Worker accepted the image");
        assert!(!laptop.note(&note.id).unwrap().images[0].pending, "the upload is sealed in the local cache");

        let mut desktop = open_with(&dir_b, Some(config.clone()), Box::new(TestIds(9_000_000)));
        desktop.sign_in_with_password(&email, "a-long-test-password-1").unwrap();
        desktop.sync_now().unwrap();
        let remote_image = desktop.note(&note.id).unwrap().images[0].clone();
        assert_eq!(remote_image.id, image_id);
        assert!(!remote_image.pending, "the other install got the committed image listing");
        assert_eq!(desktop.image_source().bytes(&note.id, &image_id).unwrap(), TINY_PNG);

        // Check the Worker itself after the app cached a copy, then remove through the other install.
        let access_token = desktop.session.as_ref().unwrap().access_token.clone();
        let client = AttachmentsClient::new(worker, &access_token).unwrap();
        assert_eq!(client.download(&note.id, &image_id).unwrap(), TINY_PNG);
        desktop.remove_image(&note.id, &image_id).unwrap();
        desktop.sync_now().unwrap();
        assert_eq!(client.download(&note.id, &image_id).unwrap_err(), AttachmentError::NotFound);
        assert!(desktop.note(&note.id).unwrap().images.is_empty());

        laptop.delete(&note.id).unwrap();
        laptop.sync_now().unwrap();
        drop((laptop, desktop));
        remove_test_dir(dir_a);
        remove_test_dir(dir_b);
    }

    #[test]
    fn views_count_notes_archive_and_trash_and_list_what_each_shows() {
        let dir = root("scopes");
        let mut service = open(&dir);
        let a = service.create("Active", "").unwrap();
        let b = service.create("Archived", "").unwrap();
        let c = service.create("Trashed", "").unwrap();
        service.set_archived(&b.id, true).unwrap();
        service.move_to_trash(&c.id).unwrap();
        assert_eq!(service.counts(), ScopeCounts { notes: 1, archive: 1, trash: 1 });
        let titles = |s: &NotesService, scope| s.list_in(scope).into_iter().map(|n| n.title).collect::<Vec<_>>();
        assert_eq!(titles(&service, Scope::Notes), ["Active"]);
        assert_eq!(titles(&service, Scope::Archive), ["Archived"]);
        assert_eq!(titles(&service, Scope::Trash), ["Trashed"]);
        // Restored notes come back to where they were; trash wins over archive while trashed.
        service.restore_from_trash(&c.id).unwrap();
        service.move_to_trash(&b.id).unwrap();
        assert_eq!(service.counts(), ScopeCounts { notes: 2, archive: 0, trash: 1 });
        assert!(service.note(&b.id).unwrap().is_archived, "a trashed archived note keeps its archive flag");
        let _ = a;
        remove_test_dir(dir);
    }

    #[test]
    fn colour_archive_and_trash_survive_a_restart_and_are_queued_for_sync() {
        let dir = root("flags-persist");
        let mut service = open(&dir);
        let note = service.create("Note", "words").unwrap();
        let green = notelikeus_core::palette::to_store(4, false);
        service.set_color(&note.id, green).unwrap();
        service.set_archived(&note.id, true).unwrap();
        drop(service);
        let service = open(&dir);
        let reopened = service.note(&note.id).unwrap();
        assert_eq!((reopened.color, reopened.is_archived), (green, true));
        assert!(reopened.unsynced);
        remove_test_dir(dir);
    }

    #[test]
    fn emptying_the_trash_deletes_only_trashed_notes_for_good() {
        let dir = root("empty-trash");
        let mut service = open(&dir);
        let keep = service.create("Keep", "").unwrap();
        for title in ["Gone 1", "Gone 2"] {
            let n = service.create(title, "").unwrap();
            service.move_to_trash(&n.id).unwrap();
        }
        assert_eq!(service.empty_trash().unwrap(), 2);
        assert_eq!(service.counts(), ScopeCounts { notes: 1, archive: 0, trash: 0 });
        assert!(service.note(&keep.id).is_some());
        assert_eq!(open(&dir).counts().trash, 0, "on disk too");
        assert_eq!(service.empty_trash().unwrap(), 0);
        remove_test_dir(dir);
    }

    #[test]
    fn labels_are_one_per_name_and_rename_and_delete_reach_every_note() {
        let dir = root("labels");
        let mut service = open(&dir);
        assert_eq!(service.create_label("  Work  ").unwrap(), "Work");
        assert_eq!(service.create_label("WORK").unwrap(), "Work", "the same name in another case is the same label");
        assert!(service.create_label("   ").is_err());
        service.create_label("Home").unwrap();
        assert_eq!(service.label_names(), ["Home", "Work"]);

        let a = service.create("A", "").unwrap();
        let b = service.create("B", "").unwrap();
        service.set_note_label(&a.id, "work", true).unwrap();
        service.set_note_label(&b.id, "Work", true).unwrap();
        service.set_note_label(&b.id, "Errands", true).unwrap();
        assert_eq!(service.note(&b.id).unwrap().labels, ["Work", "Errands"]);
        assert_eq!(service.label_names(), ["Errands", "Home", "Work"], "a label used on a note is known");

        service.rename_label("Work", "Job").unwrap();
        assert_eq!(service.note(&a.id).unwrap().labels, ["Job"]);
        assert_eq!(service.label_names(), ["Errands", "Home", "Job"]);
        // Renaming onto an existing label merges: no note ends up with it twice.
        service.rename_label("Errands", "job").unwrap();
        assert_eq!(service.note(&b.id).unwrap().labels, ["job"]);

        service.delete_label("JOB").unwrap();
        assert!(service.note(&a.id).unwrap().labels.is_empty());
        assert!(service.note(&b.id).unwrap().labels.is_empty());
        assert_eq!(service.label_names(), ["Home"]);
        drop(service);
        assert_eq!(open(&dir).label_names(), ["Home"], "the registry is saved");
        remove_test_dir(dir);
    }

    #[test]
    fn a_note_holds_at_most_the_servers_number_of_labels() {
        let dir = root("label-limit");
        let mut service = open(&dir);
        let note = service.create("Many", "").unwrap();
        for i in 0..MAX_LABELS_PER_NOTE {
            service.set_note_label(&note.id, &format!("l{i}"), true).unwrap();
        }
        assert!(service.set_note_label(&note.id, "one too many", true).is_err());
        remove_test_dir(dir);
    }

    #[test]
    fn checklists_convert_both_ways_as_the_web_editor_does() {
        let dir = root("checklist");
        let mut service = open(&dir);
        let note = service.create("Groceries", "  milk \n\n eggs\nbread  ").unwrap();
        let list = service.convert_to_checklist(&note.id).unwrap();
        assert_eq!(list.content, "");
        let texts: Vec<_> = list.checklist.iter().map(|i| (i.text.as_str(), i.is_checked, i.position)).collect();
        assert_eq!(texts, [("milk", false, 0), ("eggs", false, 1), ("bread", false, 2)]);

        let mut items = list.checklist.clone();
        items[1].is_checked = true;
        items.push(ChecklistItem { text: "lemons".into(), is_checked: false, position: 3 });
        let ticked = service.set_checklist(&note.id, items).unwrap();
        assert_eq!(ticked.checklist.len(), 4);
        assert!(ticked.checklist[1].is_checked);

        let text = service.convert_to_text(&note.id).unwrap();
        assert!(text.checklist.is_empty());
        assert_eq!(text.content, "milk\neggs\nbread\nlemons", "ticks are not kept, order is");

        let empty = service.create("Empty", "").unwrap();
        let one = service.convert_to_checklist(&empty.id).unwrap();
        assert_eq!(one.checklist.len(), 1, "an empty note becomes one empty item");
        assert!(
            service
                .set_checklist(
                    &note.id,
                    vec![
                        ChecklistItem { text: String::new(), is_checked: false, position: 0 };
                        MAX_CHECKLIST_ITEMS + 1
                    ]
                )
                .is_err()
        );
        remove_test_dir(dir);
    }

    fn contracts_dir() -> PathBuf {
        let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        loop {
            let candidate = dir.join("contracts");
            if candidate.join("README.md").exists() {
                return candidate;
            }
            assert!(dir.pop(), "contracts/ not found");
        }
    }

    #[test]
    fn backup_limits_match_contracts_fixture() {
        let text = std::fs::read_to_string(contracts_dir().join("backup/import-limits.json")).unwrap();
        let limits: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(MAX_TITLE_CHARS as u64, limits["maxNoteTitleChars"].as_u64().unwrap());
        assert_eq!(MAX_CONTENT_CHARS as u64, limits["maxNoteContentChars"].as_u64().unwrap());
        assert_eq!(MAX_CHECKLIST_ITEMS as u64, limits["maxNoteChecklistItems"].as_u64().unwrap());
        assert_eq!(MAX_LABELS_PER_NOTE as u64, limits["maxNoteLabels"].as_u64().unwrap());
        assert_eq!(
            backup::contract_limits(),
            (
                limits["maxJsonDepth"].as_u64().unwrap() as usize,
                limits["maxBackupNotes"].as_u64().unwrap() as usize,
                limits["maxBackupLabels"].as_u64().unwrap() as usize,
            )
        );
    }

    #[test]
    fn v3_kotlin_and_web_fixtures_match_expected_normal_form() {
        let contracts = contracts_dir();
        let expected: serde_json::Value =
            serde_json::from_slice(&std::fs::read(contracts.join("backup/v3-expected-notes.json")).unwrap()).unwrap();

        for fixture_path in ["backup/v3-kotlin-export.json", "backup/v3-web-export.json"] {
            let dir = root("v3-contract");
            let mut service =
                NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
            let report = service.import_backup_v3(&std::fs::read(contracts.join(fixture_path)).unwrap()).unwrap();
            assert_eq!(report.labels_created, expected["labelsCreated"].as_u64().unwrap() as usize, "{fixture_path}");
            let mut actual: Vec<serde_json::Value> = [Scope::Notes, Scope::Archive, Scope::Trash]
                .into_iter()
                .flat_map(|scope| service.list_in_sorted(scope, SortOrder::Oldest))
                .map(|note| {
                    let mut labels = note.labels;
                    labels.sort();
                    serde_json::json!({
                        "title": note.title,
                        "content": note.content,
                        "timestamp": note.timestamp,
                        "color": note.color,
                        "isPinned": note.is_pinned,
                        "isArchived": note.is_archived,
                        "isTrashed": note.is_trashed,
                        "reminderTimestamp": note.reminder_timestamp,
                        "labels": labels,
                        "checklist": note.checklist,
                    })
                })
                .collect();
            actual.sort_by_key(|v| v["timestamp"].as_i64().unwrap_or_default());
            assert_eq!(serde_json::Value::Array(actual), expected["notes"], "{fixture_path}");
            remove_test_dir(dir);
        }

        let dir = root("v3-rich");
        let mut service = open(&dir);
        let rich = service
            .import_backup_v3(&std::fs::read(contracts.join("backup/v3-cross-platform-rich.json")).unwrap())
            .unwrap();
        assert!(rich.notes_imported >= 3);
        remove_test_dir(dir);
    }

    #[test]
    fn update_checklist_note_preserves_dual_content() {
        let dir = root("dual-update");
        let mut service = open(&dir);
        let backup = serde_json::json!({
            "version": 3,
            "exportedAt": 1_767_225_600_000_i64,
            "labels": [],
            "notes": [{
                "id": 1,
                "title": "Dual",
                "content": "keep this prose intact",
                "timestamp": 1_767_225_000_000_i64,
                "color": 0,
                "isPinned": false,
                "isArchived": false,
                "isTrashed": false,
                "position": 0,
                "labels": [],
                "checklist": [{ "text": "step 1", "isChecked": false, "position": 0 }]
            }]
        });
        service.import_backup_v3(backup.to_string().as_bytes()).unwrap();
        let id = service.list()[0].id.clone();
        let updated = service
            .update_checklist_note(
                &id,
                "Dual Edited",
                vec![ChecklistItem { text: "step 1".into(), is_checked: true, position: 0 }],
            )
            .unwrap();
        assert_eq!(updated.content, "keep this prose intact");
        assert_eq!(updated.title, "Dual Edited");
        assert!(updated.checklist[0].is_checked);
        remove_test_dir(dir);
    }

    #[test]
    fn diagnostics_allows_sensitive_words_inside_note_text() {
        let dir = root("diag-false-positive");
        let mut service = open(&dir);
        service.create("schemaVersion", "token password secret @ example.com").unwrap();
        let json = service.diagnostics_json().unwrap();
        let report: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(report["notes"]["total"], 1);
        assert!(!json.contains("password"));
        remove_test_dir(dir);
    }

    #[test]
    fn convert_to_checklist_errors_instead_of_truncating_overflow() {
        let dir = root("checklist-overflow");
        let mut service = open(&dir);
        let many_lines = (0..=MAX_CHECKLIST_ITEMS).map(|i| format!("item {i}")).collect::<Vec<_>>().join("\n");
        let n1 = service.create("Too many lines", &many_lines).unwrap();
        assert!(service.convert_to_checklist(&n1.id).is_err());
        assert!(service.note(&n1.id).unwrap().checklist.is_empty());

        let long_line = "x".repeat(MAX_CHECKLIST_ITEM_CHARS + 1);
        let n2 = service.create("Long line", &long_line).unwrap();
        assert!(service.convert_to_checklist(&n2.id).is_err());
        assert_eq!(service.note(&n2.id).unwrap().content, long_line);
        remove_test_dir(dir);
    }

    #[test]
    fn failed_signed_in_store_load_preserves_guest_notes() {
        let dir = root("signin-corrupt-account");
        let mut service = open(&dir);
        service.create("Guest Keep", "stay safe").unwrap();

        let corrupt_store = Store::open(&dir, "corrupt-user-1", &PlaintextKeyProtectorForTests).unwrap();
        std::fs::write(corrupt_store.state_path(), b"damaged-account-bytes").unwrap();

        let bad_session = Session {
            access_token: "a".into(),
            refresh_token: Some("r".into()),
            user_id: "corrupt-user-1".into(),
            email: Some("u@example.test".into()),
            expires_at_ms: 9_999_999_999_999,
        };
        assert!(service.signed_in(bad_session).is_err());
        assert!(!service.account().signed_in);
        let guest_notes = service.list();
        assert_eq!(guest_notes.len(), 1);
        assert_eq!(guest_notes[0].title, "Guest Keep");
        remove_test_dir(dir);
    }

    /// Edit latency on the caller's (UI) thread versus time until the disk has it, at 1k-50k notes.
    /// `NLK_BENCH_DIR=<on-disk folder> cargo test -p notelikeus-app --release -- --ignored --nocapture edit_latency_versus_durability`
    #[test]
    #[ignore]
    fn edit_latency_versus_durability() {
        use std::time::Instant;
        fn pct(v: &mut [Duration], p: f64) -> Duration {
            v.sort();
            v[((v.len() as f64 - 1.0) * p).round() as usize]
        }
        let base = std::env::var_os("NLK_BENCH_DIR").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        for count in [1_000usize, 10_000, 50_000] {
            let dir = base.join(format!("nlk-edit-bench-{count}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let mut service = open(&dir);
            {
                let state = Arc::make_mut(&mut service.state);
                for i in 0..count {
                    let mut note = Note::new(i as i64 + 1, 100);
                    note.title = format!("Note {i}");
                    note.content = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(8);
                    state.notes.insert(note.id.clone(), note);
                }
            }
            service.persist_durably().unwrap();
            let id = "1".to_string();
            // Autosave cadence: each edit waits for the previous save to land first.
            let (mut edit, mut durable) = (Vec::new(), Vec::new());
            for i in 0..15 {
                let started = Instant::now();
                service.update(&id, "t", &format!("paced {i}")).unwrap();
                edit.push(started.elapsed());
                service.flush_to_disk(Duration::from_secs(60)).unwrap();
                durable.push(started.elapsed());
            }
            // Fast typing: edits arrive while a save is still being written (copy-on-write cost).
            let mut burst = Vec::new();
            for i in 0..15 {
                let started = Instant::now();
                service.update(&id, "t", &format!("burst {i}")).unwrap();
                burst.push(started.elapsed());
            }
            service.flush_to_disk(Duration::from_secs(60)).unwrap();
            println!(
                "notes={count:>6} edit_p50={:?} edit_p95={:?} burst_edit_p50={:?} burst_edit_p95={:?} durable_p50={:?} durable_p95={:?}",
                pct(&mut edit.clone(), 0.5),
                pct(&mut edit, 0.95),
                pct(&mut burst.clone(), 0.5),
                pct(&mut burst, 0.95),
                pct(&mut durable.clone(), 0.5),
                pct(&mut durable, 0.95),
            );
            drop(service);
            remove_test_dir(&dir);
        }
    }

    fn session_for(user: &str) -> Session {
        Session {
            access_token: "a".into(),
            refresh_token: Some("r".into()),
            user_id: user.into(),
            email: Some(format!("{user}@example.test")),
            expires_at_ms: 9_999_999_999_999,
        }
    }

    fn guest_titles(dir: &Path) -> Vec<String> {
        let store = Store::open(dir, GUEST, &PlaintextKeyProtectorForTests).unwrap();
        let mut titles: Vec<String> = store.load().unwrap().notes.values().map(|n| n.title.clone()).collect();
        titles.sort();
        titles
    }

    fn titles(service: &NotesService) -> Vec<String> {
        let mut titles: Vec<String> = service.list().into_iter().map(|n| n.title).collect();
        titles.sort();
        titles
    }

    /// Guest adoption contract (docs/GUEST_ADOPTION.md): signing in moves and uploads nothing by itself.
    #[test]
    fn signing_in_offers_the_guest_notes_and_moves_nothing() {
        let dir = root("guest-offer");
        let mut service = open(&dir);
        let note = service.create("Shopping", "milk").unwrap();
        service.add_image(&note.id, TINY_PNG).unwrap();
        service.create("Ideas", "").unwrap();
        assert_eq!(service.guest_notes_offer().unwrap(), None, "a guest is not offered their own notes");

        service.signed_in(session_for("acct-1")).unwrap();
        assert!(service.list().is_empty(), "the account opens with its own notes only");
        assert!(service.state.pending.is_empty(), "nothing is queued for upload");
        assert_eq!(service.guest_notes_offer().unwrap(), Some(GuestNotesOffer { notes: 2, pictures: 1 }));
        assert_eq!(guest_titles(&dir), ["Ideas", "Shopping"]);
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn importing_copies_durably_then_clears_the_guest_store_once() {
        let dir = root("guest-import");
        let mut service = open(&dir);
        let note = service.create("Shopping", "milk").unwrap();
        service.add_image(&note.id, TINY_PNG).unwrap();
        service.signed_in(session_for("acct-1")).unwrap();

        let report = service.import_guest_notes().unwrap();
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert_eq!((report.notes_imported, report.attachments_imported, report.attachments_skipped), (1, 1, 0));
        assert_eq!(titles(&service), ["Shopping"]);
        assert_eq!(service.state.pending.len(), 1, "imported notes upload with the next sync, by the user's choice");
        assert_eq!(service.list()[0].images.len(), 1);
        assert!(guest_titles(&dir).is_empty(), "guest copies are removed once the account copy is durable");
        assert_eq!(service.guest_notes_offer().unwrap(), None);
        assert_eq!(service.import_guest_notes().unwrap().notes_imported, 0, "a second import adds nothing");

        // On disk, not only in memory.
        drop(service);
        let mut reopened = open(&dir);
        reopened.signed_in(session_for("acct-1")).unwrap();
        assert_eq!(titles(&reopened), ["Shopping"]);
        drop(reopened);
        remove_test_dir(dir);
    }

    #[test]
    fn keeping_separate_leaves_guest_notes_local_and_asks_again_only_for_new_ones() {
        let dir = root("guest-separate");
        let mut service = open(&dir);
        service.create("Diary", "private").unwrap();
        service.signed_in(session_for("acct-1")).unwrap();

        service.keep_guest_notes_separate().unwrap();
        assert_eq!(service.guest_notes_offer().unwrap(), None);
        assert!(service.list().is_empty());
        assert!(service.state.pending.is_empty());

        service.sign_out().unwrap();
        assert_eq!(titles(&service), ["Diary"], "kept guest notes are there after signing out");
        service.signed_in(session_for("acct-1")).unwrap();
        assert_eq!(service.guest_notes_offer().unwrap(), None, "the same notes are not asked about twice");

        service.sign_out().unwrap();
        service.create("Later", "").unwrap();
        service.signed_in(session_for("acct-1")).unwrap();
        assert_eq!(service.guest_notes_offer().unwrap(), Some(GuestNotesOffer { notes: 2, pictures: 0 }));

        // Another account's decision is its own.
        service.sign_out().unwrap();
        service.signed_in(session_for("acct-2")).unwrap();
        assert!(service.guest_notes_offer().unwrap().is_some());
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_failed_import_keeps_the_guest_notes_and_can_be_retried_without_duplicates() {
        let dir = root("guest-import-fail");
        let mut service = open(&dir);
        service.create("Only copy", "keep me").unwrap();
        service.signed_in(session_for("acct-1")).unwrap();
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        // The account cannot be written: a folder sits where its state file goes.
        let state_path = service.store.state_path();
        let _ = std::fs::remove_file(&state_path);
        std::fs::create_dir_all(&state_path).unwrap();
        let error = service.import_guest_notes().unwrap_err();
        assert!(error.contains("still in guest mode"), "{error}");
        assert_eq!(guest_titles(&dir), ["Only copy"], "nothing left the guest store");
        assert!(service.list().is_empty(), "the account is put back as it was");

        std::fs::remove_dir(&state_path).unwrap();
        service.save_outstanding(DURABLE_WAIT).unwrap();
        assert_eq!(service.import_guest_notes().unwrap().notes_imported, 1);
        assert_eq!(titles(&service), ["Only copy"]);
        assert!(guest_titles(&dir).is_empty());
        drop(service);
        remove_test_dir(dir);
    }

    // ---- SDI-01: an editor draft must not overwrite what a sync brought in underneath it ----------

    /// Serves one fixed pull page; pushes are not part of these scenarios.
    struct OnePage(Vec<notelikeus_core::model::CloudChange>);
    impl sync::Transport for OnePage {
        fn apply_note_change(
            &mut self,
            _: &notelikeus_core::model::ApplyNoteChangeArgs,
        ) -> Result<sync::ApplyOutcome, TransportError> {
            Err(TransportError::Network("push not expected".into()))
        }
        fn apply_note_delete(
            &mut self,
            _: &str,
            _: Option<i64>,
            _: i64,
        ) -> Result<sync::DeleteOutcome, TransportError> {
            Err(TransportError::Network("push not expected".into()))
        }
        fn pull_changes(&mut self, _: i64, _: u32) -> Result<sync::PullPage, TransportError> {
            Ok(sync::PullPage { changes: std::mem::take(&mut self.0), has_more: false, wipe_generation: 0 })
        }
    }

    fn cloud_row(id: &str, revision: i64, title: &str, content: &str) -> notelikeus_core::model::CloudNoteRow {
        notelikeus_core::model::CloudNoteRow {
            note_id: id.into(),
            local_id: id.parse().unwrap(),
            revision: Some(revision),
            title: title.into(),
            content: content.into(),
            client_timestamp: 5_000_000,
            color: 0,
            is_pinned: false,
            is_archived: false,
            is_trashed: false,
            position: 0,
            reminder_timestamp: None,
            server_updated_at: Some(revision * 1_000),
            labels: Vec::new(),
            checklist: Vec::new(),
        }
    }

    fn pull(service: &mut NotesService, change: notelikeus_core::model::CloudChange) {
        let mut page = OnePage(vec![change]);
        sync::pull_only(Arc::make_mut(&mut service.state), &mut page, service.ids.as_mut()).unwrap();
    }

    /// A note this device synced at revision 1: saved, then confirmed by the cloud.
    fn synced_note(service: &mut NotesService, title: &str, content: &str) -> NoteView {
        let note = service.create(title, content).unwrap();
        pull(service, notelikeus_core::model::CloudChange::Note(cloud_row(&note.id, 1, title, content)));
        assert!(service.state.pending.is_empty());
        service.note(&note.id).unwrap()
    }

    fn words(title: &str, content: &str) -> DraftBase {
        DraftBase { title: title.into(), content: content.into(), checklist: Vec::new() }
    }

    #[test]
    fn a_draft_typed_before_a_pull_keeps_both_versions() {
        let dir = root("draft-fork");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Trip", "passport");
        let base = DraftBase::of(&note);
        // The user types; before the autosave fires, a sync pulls another device's edit (revision 2).
        pull(
            &mut service,
            notelikeus_core::model::CloudChange::Note(cloud_row(&note.id, 2, "Trip", "passport\ntickets")),
        );
        assert_eq!(service.note(&note.id).unwrap().content, "passport\ntickets");

        let saved = service.save_draft(&note.id, &base, &words("Trip", "passport\nsunscreen"), false).unwrap();
        let DraftSaved::Forked(copy) = saved else { panic!("expected a conflicted copy, got {saved:?}") };
        assert_eq!(copy.title, "Trip (conflicted copy)");
        assert_eq!(copy.content, "passport\nsunscreen");
        assert_ne!(copy.id, note.id);
        assert_eq!(service.note(&note.id).unwrap().content, "passport\ntickets", "the other device's words stay");
        assert!(!service.state.pending.contains_key(&note.id), "the original is not queued over revision 2");
        assert!(service.state.pending.contains_key(&copy.id));

        // Negative control: the old save path (`update`) writes the draft over revision 2 and queues
        // it against revision 2, so the server would accept it and the other device's edit is lost.
        service.update(&note.id, "Trip", "passport\nsunscreen").unwrap();
        assert_eq!(service.note(&note.id).unwrap().content, "passport\nsunscreen");
        assert_eq!(service.state.pending[&note.id].base_revision, Some(2));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_draft_on_an_unchanged_note_is_an_ordinary_save() {
        let dir = root("draft-save");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Trip", "passport");
        let base = DraftBase::of(&note);
        // A pull that changes only the colour (or this device's own push echoing back) is no conflict.
        let mut row = cloud_row(&note.id, 2, "Trip", "passport");
        row.color = 7;
        pull(&mut service, notelikeus_core::model::CloudChange::Note(row));
        let saved = service.save_draft(&note.id, &base, &words("Trip", "passport\nsunscreen"), false).unwrap();
        let DraftSaved::Saved(view) = saved else { panic!("expected a plain save, got {saved:?}") };
        assert_eq!((view.id.as_str(), view.content.as_str(), view.color), (note.id.as_str(), "passport\nsunscreen", 7));
        assert_eq!(service.state.notes.len(), 1, "no copy");
        assert_eq!(service.state.pending[&note.id].base_revision, Some(2));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_draft_of_a_note_deleted_elsewhere_survives_as_a_copy() {
        let dir = root("draft-deleted");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Trip", "passport");
        let base = DraftBase::of(&note);
        let tombstone = notelikeus_core::model::CloudChange::Tombstone(notelikeus_core::model::CloudTombstoneRow {
            note_id: note.id.clone(),
            revision: Some(2),
            deleted_at: Some(9),
        });
        pull(&mut service, tombstone);
        assert!(service.note(&note.id).is_none());
        // Negative control: the old path refuses, and the words exist only in the editor.
        assert!(service.update(&note.id, "Trip", "passport\nsunscreen").is_err());

        assert_eq!(service.save_draft(&note.id, &base, &base, false).unwrap(), DraftSaved::Gone, "nothing typed");
        let saved = service.save_draft(&note.id, &base, &words("Trip", "passport\nsunscreen"), false).unwrap();
        let DraftSaved::Forked(copy) = saved else { panic!("expected a conflicted copy, got {saved:?}") };
        assert_eq!((copy.title.as_str(), copy.content.as_str()), ("Trip (conflicted copy)", "passport\nsunscreen"));
        assert!(service.state.tombstones.contains_key(&note.id), "the delete stands; no resurrection");
        drop(service);
        let service = open(&dir);
        assert!(service.note(&copy.id).is_some(), "the copy is on disk");
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_checklist_draft_follows_the_same_rule() {
        let dir = root("draft-checklist");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Shop", "");
        let item = |text: &str, position| ChecklistItem { text: text.into(), is_checked: false, position };
        let mut base = DraftBase::of(&service.set_checklist(&note.id, vec![item("milk", 0)]).unwrap());
        // Unchanged underneath: a plain save.
        let draft = DraftBase { checklist: vec![item("milk", 0), item("eggs", 1)], ..base.clone() };
        let DraftSaved::Saved(view) = service.save_draft(&note.id, &base, &draft, true).unwrap() else { panic!() };
        assert_eq!(view.checklist.len(), 2);
        base = DraftBase::of(&view);
        // Another device rewrites the list; this draft forks.
        let mut row = cloud_row(&note.id, 3, "Shop", "");
        row.checklist = vec![item("bread", 0)];
        pull(&mut service, notelikeus_core::model::CloudChange::Note(row));
        let draft = DraftBase { checklist: vec![item("milk", 0), item("eggs", 1), item("tea", 2)], ..base.clone() };
        let DraftSaved::Forked(copy) = service.save_draft(&note.id, &base, &draft, true).unwrap() else { panic!() };
        assert_eq!(copy.checklist.len(), 3);
        assert_eq!(service.note(&note.id).unwrap().checklist, vec![item("bread", 0)]);
        drop(service);
        remove_test_dir(dir);
    }

    // ---- SDI-04: a copy made by the editor keeps the note's pictures ----------------------------------

    #[test]
    fn an_editor_copy_keeps_the_pictures_with_their_place_in_the_text() {
        let dir = root("draft-fork-pictures");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Trip", "passport");
        let image = service.add_image(&note.id, TINY_PNG).unwrap().images[0].id.clone();
        let placed = service.set_image_placement(&note.id, &image, Some(8)).unwrap();
        assert!(placed.images[0].placement.is_some());
        // The cloud confirms that version, then another device edits the words (revision 3).
        pull(&mut service, notelikeus_core::model::CloudChange::Note(cloud_row(&note.id, 2, "Trip", "passport")));
        let base = DraftBase::of(&service.note(&note.id).unwrap());
        pull(
            &mut service,
            notelikeus_core::model::CloudChange::Note(cloud_row(&note.id, 3, "Trip", "passport\ntickets")),
        );

        let saved = service.save_draft(&note.id, &base, &words("Trip", "passport\nsunscreen"), false).unwrap();
        let DraftSaved::Forked(copy) = saved else { panic!("expected a conflicted copy, got {saved:?}") };
        assert_eq!(copy.images.len(), 1, "the copy has the picture too");
        let copied = &copy.images[0];
        assert_ne!(copied.id, image, "under its own attachment id");
        assert!(copied.pending, "staged here, uploaded with the copy");
        assert_eq!(copied.placement.as_ref().map(|p| p.offset), Some(9), "still right after \"passport\"");
        let source = service.image_source();
        assert_eq!(source.bytes(&copy.id, &copied.id).unwrap(), TINY_PNG);
        let original = service.note(&note.id).unwrap();
        assert_eq!(original.images.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), [image.as_str()], "untouched");

        // After a restart both notes still show their own picture.
        drop(service);
        let service = open(&dir);
        assert_eq!(service.image_source().bytes(&copy.id, &copied.id).unwrap(), TINY_PNG);
        assert_eq!(service.image_source().bytes(&note.id, &image).unwrap(), TINY_PNG);
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn an_editor_copy_of_a_note_deleted_elsewhere_keeps_the_pictures_still_here() {
        let dir = root("draft-deleted-pictures");
        let mut service = open(&dir);
        let note = synced_note(&mut service, "Trip", "passport");
        service.add_image(&note.id, TINY_PNG).unwrap();
        pull(&mut service, notelikeus_core::model::CloudChange::Note(cloud_row(&note.id, 2, "Trip", "passport")));
        let base = DraftBase::of(&service.note(&note.id).unwrap());
        let tombstone = notelikeus_core::model::CloudChange::Tombstone(notelikeus_core::model::CloudTombstoneRow {
            note_id: note.id.clone(),
            revision: Some(3),
            deleted_at: Some(9),
        });
        pull(&mut service, tombstone);
        let saved = service.save_draft(&note.id, &base, &words("Trip", "passport\nsunscreen"), false).unwrap();
        let DraftSaved::Forked(copy) = saved else { panic!("expected a conflicted copy, got {saved:?}") };
        assert_eq!(copy.images.len(), 1);
        assert_eq!(copy.images[0].placement, None, "an unplaced picture stays unplaced");
        assert_eq!(service.image_source().bytes(&copy.id, &copy.images[0].id).unwrap(), TINY_PNG);
        drop(service);
        remove_test_dir(dir);
    }

    // ---- SDI-05: a sync that stops part-way keeps what the cloud already confirmed ------------------

    /// A stand-in Supabase on 127.0.0.1: `pull_changes` is empty, the first `apply_note_change` is
    /// applied (revision 7) and every later one answers 401, and the token refresh drops the
    /// connection unanswered, as a network that went away would.
    fn flaky_supabase() -> String {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut applies = 0;
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                let mut length = 0;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':')
                        && name.eq_ignore_ascii_case("content-length")
                    {
                        length = value.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let path = request_line.split_whitespace().nth(1).unwrap_or_default().to_string();
                let (status, reply) = if path.starts_with("/auth/v1/token") {
                    continue; // Dropped without a reply.
                } else if path == "/rest/v1/rpc/pull_changes" {
                    ("200 OK", r#"{"changes":[],"has_more":false,"wipe_generation":0}"#.to_string())
                } else if path == "/rest/v1/rpc/apply_note_change" {
                    applies += 1;
                    if applies == 1 {
                        ("200 OK", r#"{"status":"applied","revision":7,"server_updated_at":7000}"#.to_string())
                    } else {
                        ("401 Unauthorized", r#"{"code":"PGRST301","message":"JWT expired"}"#.to_string())
                    }
                } else {
                    ("404 Not Found", "{}".to_string())
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                );
            }
        });
        url
    }

    #[test]
    fn a_refresh_that_fails_mid_sync_keeps_the_confirmed_pushes_on_disk() {
        let dir = root("refresh-network-error");
        let config = SyncConfig {
            url: flaky_supabase(),
            publishable_key: "sb_publishable_local_test".into(),
            captcha_page_url: None,
            attachments_url: None,
        };
        let mut service = open_with(&dir, Some(config.clone()), Box::new(TestIds(1_000)));
        let session = Session {
            access_token: "expired-access".into(),
            refresh_token: Some("refresh".into()),
            user_id: "11111111-1111-4111-8111-111111111111".into(),
            email: None,
            expires_at_ms: i64::MAX / 2,
        };
        service.signed_in(session).unwrap();
        let first = service.create("First", "confirmed by the cloud").unwrap();
        let second = service.create("Second", "refused: the token expired").unwrap();

        // The first push lands (revision 7); the second meets 401; the refresh fails on the network.
        let error = service.sync_now().unwrap_err();
        assert!(!error.contains("sign in again"), "a network failure keeps the session: {error}");
        assert_eq!(service.state.revisions.get(&first.id), Some(&7));

        // What a restart (or a crash now) would load: the confirmed push is not queued again.
        drop(service);
        let reopened = open_with(&dir, Some(config), Box::new(TestIds(2_000)));
        assert!(reopened.account().signed_in);
        assert_eq!(reopened.state.revisions.get(&first.id), Some(&7), "the cloud's revision is on disk");
        assert!(!reopened.state.pending.contains_key(&first.id), "the confirmed push is not queued again");
        assert!(reopened.state.pending.contains_key(&second.id), "the refused one still waits");
        drop(reopened);
        remove_test_dir(dir);
    }

    // ---- Account switching: one account's notes never reach another -------------------------------

    fn bare_session(user: &str) -> Session {
        Session {
            access_token: "access".into(),
            refresh_token: Some("refresh".into()),
            user_id: user.into(),
            email: None,
            expires_at_ms: i64::MAX / 2,
        }
    }

    const ALICE: &str = "aaaaaaaa-1111-4111-8111-111111111111";
    const BOB: &str = "bbbbbbbb-2222-4222-8222-222222222222";

    #[test]
    fn switching_accounts_never_moves_one_accounts_notes_into_another() {
        let dir = root("adopt-guest-switch");
        let mut service = open(&dir);
        service.signed_in(bare_session(ALICE)).unwrap();
        service.create("Alice's", "private").unwrap();
        // Bob signs in without going through the guest notes (as a refresh that changed user would).
        service.signed_in(bare_session(BOB)).unwrap();
        assert!(service.list().is_empty(), "Bob sees none of Alice's notes");
        service.signed_in(bare_session(ALICE)).unwrap();
        assert_eq!(service.list().len(), 1, "and Alice still has hers");
        drop(service);
        remove_test_dir(dir);
    }

    // ---- SEC-01: signing out ends the session on the server too ------------------------------------

    /// One request a stand-in GoTrue saw: the path and the bearer it carried.
    #[derive(Clone, Debug, PartialEq)]
    struct Seen {
        path: String,
        bearer: Option<String>,
    }

    /// A stand-in GoTrue on 127.0.0.1 that records every request and answers with `reply(path, bearer)`.
    fn recording_auth(
        reply: impl Fn(&str, Option<&str>) -> (&'static str, String) + Send + 'static,
    ) -> (String, std::sync::Arc<std::sync::Mutex<Vec<Seen>>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                let (mut length, mut bearer) = (0, None);
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().unwrap_or(0);
                        } else if name.eq_ignore_ascii_case("authorization") {
                            bearer = value.trim().strip_prefix("Bearer ").map(str::to_string);
                        }
                    }
                }
                let mut body = vec![0; length];
                let _ = reader.read_exact(&mut body);
                let path = request_line.split_whitespace().nth(1).unwrap_or_default().to_string();
                let (status, body) = reply(&path, bearer.as_deref());
                log.lock().unwrap().push(Seen { path, bearer });
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (url, seen)
    }

    fn config_at(url: String) -> SyncConfig {
        SyncConfig {
            url,
            publishable_key: "sb_publishable_local_test".into(),
            captcha_page_url: None,
            attachments_url: None,
        }
    }

    const LOGOUT: &str = "/auth/v1/logout?scope=local";

    #[test]
    fn signing_out_ends_the_session_on_the_server() {
        let dir = root("sign-out-revokes");
        let (url, seen) = recording_auth(|_, _| ("204 No Content", String::new()));
        let mut service = open_with(&dir, Some(config_at(url)), Box::new(TestIds(1_000)));
        service.signed_in(bare_session(ALICE)).unwrap();

        let view = service.sign_out().unwrap();
        assert!(!view.signed_in, "signed out here at once");
        let revoked = service.finish_revoking();
        assert_eq!(
            *seen.lock().unwrap(),
            [Seen { path: LOGOUT.into(), bearer: Some("access".into()) }],
            "the session's own access token ends it on the server"
        );
        assert_eq!(revoked, Some(Ok(())));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn an_expired_access_token_is_refreshed_and_the_new_session_ended() {
        let dir = root("sign-out-refreshes");
        let (url, seen) = recording_auth(|path, bearer| match (path, bearer) {
            (LOGOUT, Some("access")) => ("401 Unauthorized", r#"{"error_code":"bad_jwt"}"#.into()),
            ("/auth/v1/token?grant_type=refresh_token", _) => (
                "200 OK",
                format!(
                    r#"{{"access_token":"fresh","refresh_token":"r2","expires_in":3600,"user":{{"id":"{ALICE}"}}}}"#
                ),
            ),
            (LOGOUT, Some("fresh")) => ("204 No Content", String::new()),
            _ => ("404 Not Found", "{}".into()),
        });
        let mut service = open_with(&dir, Some(config_at(url)), Box::new(TestIds(1_000)));
        service.signed_in(bare_session(ALICE)).unwrap();

        service.sign_out().unwrap();
        let revoked = service.finish_revoking();
        let seen = seen.lock().unwrap().clone();
        assert_eq!(
            seen,
            [
                Seen { path: LOGOUT.into(), bearer: Some("access".into()) },
                Seen { path: "/auth/v1/token?grant_type=refresh_token".into(), bearer: None },
                Seen { path: LOGOUT.into(), bearer: Some("fresh".into()) },
            ],
            "the expired token is refused, refreshed, and the fresh session is the one ended"
        );
        assert_eq!(revoked, Some(Ok(())));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn signing_out_offline_still_signs_out_here() {
        let dir = root("sign-out-offline");
        // A port nothing listens on: the connection is refused at once.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let mut service = open_with(&dir, Some(config_at(url)), Box::new(TestIds(1_000)));
        service.signed_in(bare_session(ALICE)).unwrap();
        service.create("Kept", "sealed on this device").unwrap();

        let view = service.sign_out().unwrap();
        assert!(!view.signed_in);
        assert!(matches!(service.finish_revoking(), Some(Err(AuthError::Network(_)))));
        assert!(service.list().is_empty(), "the guest notes are showing");
        service.signed_in(bare_session(ALICE)).unwrap();
        assert_eq!(service.list().len(), 1, "the account's notes are still on this device");
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_session_the_server_already_ended_is_not_revoked_again() {
        let dir = root("sign-out-after-refused-refresh");
        let (url, seen) = recording_auth(|path, _| match path {
            "/auth/v1/token?grant_type=refresh_token" => {
                ("400 Bad Request", r#"{"error_code":"refresh_token_not_found"}"#.into())
            }
            _ => ("404 Not Found", "{}".into()),
        });
        let mut service = open_with(&dir, Some(config_at(url)), Box::new(TestIds(1_000)));
        let mut expired = bare_session(ALICE);
        expired.expires_at_ms = 0;
        service.signed_in(expired).unwrap();
        let auth = service.auth().unwrap();
        let error = service.refreshed(&auth).unwrap_err();
        assert!(error.contains("sign in again"), "{error}");
        assert!(!service.account().signed_in);
        assert!(service.finish_revoking().is_none(), "nothing left to end on the server");
        assert!(seen.lock().unwrap().iter().all(|s| s.path != LOGOUT));
        drop(service);
        remove_test_dir(dir);
    }

    // ---- NLK-08: a backup with pictures fetches the ones only the cloud has ------------------------

    /// A stand-in attachments Worker that answers every request with `body`.
    fn worker_serving(body: Vec<u8>) -> String {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                        break;
                    }
                }
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        url
    }

    /// A signed-in service whose one note has an uploaded picture this device has no bytes for.
    fn with_cloud_only_picture(dir: &Path, worker: String) -> (NotesService, String) {
        let config = SyncConfig { attachments_url: Some(worker), ..config_at("http://127.0.0.1:9".into()) };
        let mut service = open_with(dir, Some(config), Box::new(TestIds(1_000)));
        service.signed_in(bare_session(ALICE)).unwrap();
        let note = service.create("Trip", "photos").unwrap();
        let image = service.add_image(&note.id, TINY_PNG).unwrap().images[0].id.clone();
        if let Some(images) = Arc::make_mut(&mut service.state).attachments.get_mut(&note.id) {
            images[0].location = Location::Uploaded { object_key: format!("owners/{ALICE}/notes/{}/{image}", note.id) };
        }
        service.store.blobs().remove(&image).unwrap();
        (service, note.id)
    }

    #[test]
    fn a_cloud_only_picture_is_fetched_and_kept_for_the_backup() {
        let dir = root("backup-fetch");
        let (service, note_id) = with_cloud_only_picture(&dir, worker_serving(TINY_PNG.to_vec()));
        let missing = service.images_missing_locally();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].0, note_id);
        assert_eq!(service.local_backup_attachments().0.len(), 0, "before: the backup would skip it");

        service.image_source().fetch_for_backup(&missing[0].0, &missing[0].1).unwrap();
        assert!(service.images_missing_locally().is_empty());
        let (included, skipped) = service.local_backup_attachments();
        assert_eq!((included.len(), skipped), (1, 0), "after: the backup carries it");
        assert_eq!(included[0].bytes, TINY_PNG);
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn a_fetched_picture_that_does_not_match_the_note_is_not_kept() {
        for (case, body) in [("not a picture", b"%PDF-1.7 nope".to_vec()), ("wrong size", [TINY_PNG, b"x"].concat())] {
            let dir = root("backup-fetch-mismatch");
            let (service, _) = with_cloud_only_picture(&dir, worker_serving(body));
            let (note_id, image) = service.images_missing_locally().remove(0);
            assert!(
                matches!(service.image_source().fetch_for_backup(&note_id, &image), Err(BackupFetchError::Picture(_))),
                "{case}: only this picture"
            );
            assert_eq!(service.images_missing_locally().len(), 1, "{case}: nothing was kept");
            drop(service);
            remove_test_dir(dir);
        }
    }

    #[test]
    fn an_unreachable_worker_stops_the_fetch_for_every_picture() {
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let dir = root("backup-fetch-offline");
        let (service, _) = with_cloud_only_picture(&dir, url);
        let (note_id, image) = service.images_missing_locally().remove(0);
        assert!(matches!(
            service.image_source().fetch_for_backup(&note_id, &image),
            Err(BackupFetchError::Unavailable(_))
        ));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn pending_pictures_are_never_listed_as_missing() {
        let dir = root("backup-fetch-pending");
        let mut service = open(&dir);
        let note = service.create("Local", "only").unwrap();
        service.add_image(&note.id, TINY_PNG).unwrap();
        assert!(service.images_missing_locally().is_empty());
        drop(service);
        remove_test_dir(dir);
    }

    /// An image's file is deleted only after the state without it is on disk (Phase 3 review).
    #[test]
    fn a_removed_image_keeps_its_file_until_the_removal_is_on_disk() {
        let dir = root("remove-image-order");
        let mut service = open(&dir);
        let note = service.create("Pic", "").unwrap();
        let image_id = service.add_image(&note.id, TINY_PNG).unwrap().images[0].id.clone();
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        let state_path = service.store.state_path();
        std::fs::remove_file(&state_path).unwrap();
        std::fs::create_dir_all(&state_path).unwrap();
        service.remove_image(&note.id, &image_id).unwrap();
        assert!(service.store.blobs().get(&image_id).unwrap().is_some(), "the file outlives an unsaved removal");

        std::fs::remove_dir(&state_path).unwrap();
        service.save_outstanding(DURABLE_WAIT).unwrap();
        service.remove_blobs_once_durable(std::slice::from_ref(&image_id));
        assert!(service.store.blobs().get(&image_id).unwrap().is_none());
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn sync_keeps_cached_images_when_the_new_listing_cannot_be_saved() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dir = root("sync-image-prune-order");
        let config = SyncConfig {
            url: format!("http://{}", listener.local_addr().unwrap()),
            publishable_key: "sb_publishable_test".into(),
            captcha_page_url: None,
            attachments_url: None,
        };
        let mut service = open_with(&dir, Some(config), Box::new(TestIds(1_000)));
        service
            .signed_in(Session {
                access_token: "test".into(),
                refresh_token: None,
                user_id: "sync-test-user".into(),
                email: None,
                expires_at_ms: 9_999_999_999_999,
            })
            .unwrap();
        let note = service.create("Pic", "").unwrap();
        let image_id = service.add_image(&note.id, TINY_PNG).unwrap().images[0].id.clone();
        let state = Arc::make_mut(&mut service.state);
        state.pending.clear();
        state.last_remote_revision = 1;
        state.attachments.get_mut(&note.id).unwrap()[0].location = Location::Uploaded { object_key: "pic".into() };
        service.store.blobs().release_pending(&image_id).unwrap();
        service.persist_durably().unwrap();

        let state_path = service.store.state_path();
        let blocked_path = state_path.clone();
        let prior_state = state_path.with_extension("saved");
        let saved_path = prior_state.clone();
        let server = std::thread::spawn(move || {
            for (rpc, reply) in [
                ("pull_changes", r#"{"changes":[],"has_more":false,"wipe_generation":0}"#),
                ("list_user_attachments", "[]"),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut reader = BufReader::new(&mut stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("POST /rest/v1/rpc/{rpc} ")), "{line}");
                let mut content_length = 0;
                loop {
                    line.clear();
                    assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':')
                        && name.eq_ignore_ascii_case("content-length")
                    {
                        content_length = value.trim().parse().unwrap();
                    }
                }
                reader.read_exact(&mut vec![0; content_length]).unwrap();
                if rpc == "list_user_attachments" {
                    std::fs::rename(&blocked_path, &saved_path).unwrap();
                    std::fs::create_dir(&blocked_path).unwrap();
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        });

        let error = service.sync_now().unwrap_err();
        assert!(error.starts_with("Could not save:"), "{error}");
        server.join().unwrap();
        assert!(service.note(&note.id).unwrap().images.is_empty());
        let retained = service.store.blobs().get(&image_id).unwrap();

        std::fs::remove_dir(&state_path).unwrap();
        std::fs::rename(prior_state, state_path).unwrap();
        service.save_outstanding(DURABLE_WAIT).unwrap();
        drop(service);
        remove_test_dir(dir);
        assert_eq!(retained.as_deref(), Some(TINY_PNG), "failed sync save must not prune a previously referenced blob");
    }

    #[test]
    fn overdue_reminders_catch_up_once_and_survive_restart() {
        let dir = root("reminder-catchup-restart");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let n1 = service.create("Secret Tax Filing", "SSN 123-45-6789").unwrap();
        let n2 = service.create("Dentist Visit", "Private clinic").unwrap();
        let future = service.create("Next Week", "Later").unwrap();
        service.set_reminder_timestamp(&n1.id, base + 60_000).unwrap();
        service.set_reminder_timestamp(&n2.id, base + 120_000).unwrap();
        service.set_reminder_timestamp(&future.id, base + 900_000).unwrap();
        service.flush_to_disk(DURABLE_WAIT).unwrap();
        drop(service);

        // Simulate app closed while n1 and n2 became overdue, then reopened at base + 300_000.
        let mut reopened = open_with(&dir, None, Box::new(TestIds(base + 300_000)));
        let batch = reopened.claim_due_reminders(base + 300_000).unwrap();
        assert_eq!(batch.delivered, vec![(n1.id.clone(), base + 60_000), (n2.id.clone(), base + 120_000)]);
        assert_eq!(batch.suppressed_stale, 0);
        assert_eq!(batch.next_due_at, Some(base + 900_000), "future reminder not delivered prematurely");

        // Generic privacy-safe notification collapses burst and leaks zero note content.
        let (title, body) = batch.generic_notification().expect("batch has notification");
        assert_eq!(title, "Reminder");
        assert_eq!(body, "You have 2 note reminders");
        assert!(!body.contains("Secret") && !body.contains("SSN") && !body.contains("Dentist"));

        // Immediate repeat does not re-fire.
        let second = reopened.claim_due_reminders(base + 301_000).unwrap();
        assert!(second.delivered.is_empty());
        assert_eq!(second.next_due_at, Some(base + 900_000));
        drop(reopened);

        // Restart again: persisted delivery markers survive restart and prevent re-firing.
        let mut restarted = open_with(&dir, None, Box::new(TestIds(base + 400_000)));
        let after_restart = restarted.claim_due_reminders(base + 400_000).unwrap();
        assert!(after_restart.delivered.is_empty(), "already-delivered reminders must not repeat after restart");

        // Rescheduling n1 to a new timestamp makes the new occurrence eligible again.
        restarted.set_reminder_timestamp(&n1.id, base + 500_000).unwrap();
        let rescheduled = restarted.claim_due_reminders(base + 500_000).unwrap();
        assert_eq!(rescheduled.delivered, vec![(n1.id.clone(), base + 500_000)]);
        let (_, single_body) = rescheduled.generic_notification().unwrap();
        assert_eq!(single_body, "You have a note reminder");

        drop(restarted);
        remove_test_dir(dir);
    }

    #[test]
    fn archived_trashed_deleted_and_cancelled_reminders_are_excluded_and_pruned() {
        let dir = root("reminder-exclusions");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let archived = service.create("Archived", "").unwrap();
        let trashed = service.create("Trashed", "").unwrap();
        let deleted = service.create("Deleted", "").unwrap();
        let cancelled = service.create("Cancelled", "").unwrap();
        for id in [&archived.id, &trashed.id, &deleted.id, &cancelled.id] {
            service.set_reminder_timestamp(id, base + 10_000).unwrap();
        }
        service.set_archived(&archived.id, true).unwrap();
        service.move_to_trash(&trashed.id).unwrap();
        service.move_to_trash(&deleted.id).unwrap();
        service.delete(&deleted.id).unwrap();
        service.clear_reminder(&cancelled.id).unwrap();

        let batch = service.claim_due_reminders(base + 20_000).unwrap();
        assert!(batch.delivered.is_empty(), "archived, trashed, deleted, and cancelled notes must not fire");
        assert!(service.state.delivered_reminders.is_empty(), "no stale markers retained");
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn reminder_delivery_isolates_guest_and_accounts_across_a_b_a_switching() {
        let dir = root("reminder-owner-isolation");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));

        // Guest reminder
        let guest_note = service.create("Guest private", "").unwrap();
        service.set_reminder_timestamp(&guest_note.id, base + 10_000).unwrap();
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        // Sign in Account A
        let session_a = Session {
            access_token: "tok-a".into(),
            refresh_token: None,
            user_id: "account-a".into(),
            email: None,
            expires_at_ms: 9_999_999_999_999,
        };
        let session_b = Session {
            access_token: "tok-b".into(),
            refresh_token: None,
            user_id: "account-b".into(),
            email: None,
            expires_at_ms: 9_999_999_999_999,
        };
        service.signed_in(session_a.clone()).unwrap();
        let note_a = service.create("Account A private", "").unwrap();
        service.set_reminder_timestamp(&note_a.id, base + 20_000).unwrap();
        let batch_a = service.claim_due_reminders(base + 25_000).unwrap();
        assert_eq!(batch_a.owner_id, "account-a");
        assert_eq!(batch_a.delivered, vec![(note_a.id.clone(), base + 20_000)]);
        assert!(service.is_reminder_batch_owner_current(&batch_a));

        // Switch to Account B: invalidates Account A's batch and does not expose A or guest reminders.
        service.sign_out().unwrap();
        assert!(!service.is_reminder_batch_owner_current(&batch_a), "sign-out must invalidate prior owner batch");
        service.signed_in(session_b).unwrap();
        let note_b = service.create("Account B private", "").unwrap();
        service.set_reminder_timestamp(&note_b.id, base + 22_000).unwrap();
        let batch_b = service.claim_due_reminders(base + 25_000).unwrap();
        assert_eq!(batch_b.owner_id, "account-b");
        assert_eq!(batch_b.delivered, vec![(note_b.id.clone(), base + 22_000)]);

        // Switch back B -> A: Account A's marker persisted; note_a does not re-fire.
        service.sign_out().unwrap();
        service.signed_in(session_a).unwrap();
        let batch_a_again = service.claim_due_reminders(base + 30_000).unwrap();
        assert!(batch_a_again.delivered.is_empty(), "Account A marker preserved across A -> B -> A switch");

        // Sign out to guest: guest's undelivered reminder is still isolated and now eligible for guest.
        service.sign_out().unwrap();
        let batch_guest = service.claim_due_reminders(base + 30_000).unwrap();
        assert_eq!(batch_guest.owner_id, GUEST);
        assert_eq!(batch_guest.delivered, vec![(guest_note.id.clone(), base + 10_000)]);

        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn stale_reminders_and_clock_shifts_are_handled_safely() {
        let dir = root("reminder-stale-clock");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let stale = service.create("Ancient reminder", "").unwrap();
        let recent = service.create("Recent reminder", "").unwrap();
        service.set_reminder_timestamp(&stale.id, base + 1_000).unwrap();
        service.set_reminder_timestamp(&recent.id, base + REMINDER_CATCHUP_LOOKBACK_MS + 10_000).unwrap();

        // Jump clock forward beyond 30-day lookback for `stale`, while `recent` is within lookback.
        let now = base + REMINDER_CATCHUP_LOOKBACK_MS + 20_000;
        let batch = service.claim_due_reminders(now).unwrap();
        assert_eq!(batch.suppressed_stale, 1, "ancient reminder older than lookback is suppressed without notifying");
        assert_eq!(batch.delivered, vec![(recent.id.clone(), base + REMINDER_CATCHUP_LOOKBACK_MS + 10_000)]);

        // Backward clock shift must not re-fire already delivered or suppressed reminders.
        let backward = service.claim_due_reminders(base + 5_000).unwrap();
        assert!(backward.delivered.is_empty());

        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn reminder_claim_fails_closed_when_persistence_fails() {
        let dir = root("reminder-persist-fail");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let note = service.create("Important", "").unwrap();
        service.set_reminder_timestamp(&note.id, base + 10_000).unwrap();
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        // Block durable save by replacing state.nlkr with a directory.
        let state_path = service.store.state_path();
        std::fs::remove_file(&state_path).unwrap();
        std::fs::create_dir_all(&state_path).unwrap();

        let err = service.claim_due_reminders(base + 20_000).unwrap_err();
        assert!(err.starts_with("Could not save:"), "{err}");
        assert!(
            service.state.delivered_reminders.is_empty(),
            "in-memory markers must roll back when durable persistence fails"
        );

        // Restore disk writability: next catch-up succeeds cleanly.
        std::fs::remove_dir(&state_path).unwrap();
        let recovered = service.claim_due_reminders(base + 20_000).unwrap();
        assert_eq!(recovered.delivered, vec![(note.id.clone(), base + 10_000)]);
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn bulk_mutations_are_atomic_deduplicated_synced_and_survive_restart() {
        let dir = root("bulk-mutations-core");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let n1 = service.create("Alpha", "one").unwrap();
        let n2 = service.create("Beta", "two").unwrap();
        let n3 = service.create("Gamma", "three").unwrap();
        service.set_pinned(&n1.id, true).unwrap();
        service.set_reminder_timestamp(&n2.id, base + 60_000).unwrap();

        // Empty selection is a clean no-op.
        let empty = service.bulk_set_pinned(&[], true).unwrap();
        assert_eq!((empty.requested, empty.changed_ids.len(), empty.skipped_ids.len()), (0, 0, 0));

        // Mixed pin state + duplicate ID + missing ID: only n2 changes, n1 & missing skipped.
        let pin_rep =
            service.bulk_set_pinned(&[n1.id.clone(), n2.id.clone(), n2.id.clone(), "missing-id".into()], true).unwrap();
        assert_eq!(pin_rep.requested, 3);
        assert_eq!(pin_rep.changed_ids, vec![n2.id.clone()]);
        assert_eq!(pin_rep.skipped_ids, vec![n1.id.clone(), "missing-id".to_string()]);
        assert!(service.note(&n1.id).unwrap().is_pinned && service.note(&n2.id).unwrap().is_pinned);

        // Bulk color & bulk label add/remove.
        let color_rep = service.bulk_set_color(&[n1.id.clone(), n2.id.clone()], 0xFF112233u32 as i32).unwrap();
        assert_eq!(color_rep.changed_ids, vec![n1.id.clone(), n2.id.clone()]);
        let lbl_add = service.bulk_set_label(&[n1.id.clone(), n2.id.clone()], "Work", true).unwrap();
        assert_eq!(lbl_add.changed_ids, vec![n1.id.clone(), n2.id.clone()]);
        let lbl_rm = service.bulk_set_label(std::slice::from_ref(&n1.id), "work", false).unwrap();
        assert_eq!(lbl_rm.changed_ids, vec![n1.id.clone()]);
        assert!(service.note(&n1.id).unwrap().labels.is_empty());
        assert_eq!(service.note(&n2.id).unwrap().labels, vec!["Work"]);

        // Bulk archive & unarchive; archiving clears reminder eligibility.
        let arch_rep = service.bulk_set_archived(&[n2.id.clone(), n3.id.clone()], true).unwrap();
        assert_eq!(arch_rep.changed_ids, vec![n2.id.clone(), n3.id.clone()]);
        assert!(service.claim_due_reminders(base + 120_000).unwrap().delivered.is_empty());
        let unarch_rep = service.bulk_set_archived(&[n2.id.clone(), n3.id.clone()], false).unwrap();
        assert_eq!(unarch_rep.changed_ids, vec![n2.id.clone(), n3.id.clone()]);

        // Bulk trash & restore.
        let trash_rep = service.bulk_move_to_trash(&[n1.id.clone(), n2.id.clone()]).unwrap();
        assert_eq!(trash_rep.changed_ids, vec![n1.id.clone(), n2.id.clone()]);
        // Trashed notes cannot be pinned, colored, or labeled.
        assert!(service.bulk_set_pinned(std::slice::from_ref(&n1.id), false).unwrap().changed_ids.is_empty());
        assert!(service.bulk_set_color(std::slice::from_ref(&n1.id), 0).unwrap().changed_ids.is_empty());
        assert!(service.bulk_set_label(std::slice::from_ref(&n1.id), "Blocked", true).unwrap().changed_ids.is_empty());
        let rest_rep = service.bulk_restore_from_trash(&[n1.id.clone(), n2.id.clone()]).unwrap();
        assert_eq!(rest_rep.changed_ids, vec![n1.id.clone(), n2.id.clone()]);

        // Pending sync changes exist for offline mutations.
        assert!(service.state.pending.contains_key(&n1.id) && service.state.pending.contains_key(&n2.id));
        drop(service);

        // Restart preserves all bulk mutations.
        let reopened = open_with(&dir, None, Box::new(TestIds(base + 200_000)));
        assert!(reopened.note(&n2.id).unwrap().is_pinned);
        assert_eq!(reopened.note(&n2.id).unwrap().color, 0xFF112233u32 as i32);
        assert_eq!(reopened.note(&n2.id).unwrap().labels, vec!["Work"]);
        drop(reopened);
        remove_test_dir(dir);
    }

    #[test]
    fn bulk_mutation_rolls_back_atomically_on_persistence_failure_and_handles_large_batch() {
        let dir = root("bulk-rollback-large");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let mut ids = Vec::new();
        for i in 0..80 {
            ids.push(service.create(&format!("Batch {i}"), "body").unwrap().id);
        }
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        // Block durable save and verify full rollback.
        let state_path = service.store.state_path();
        std::fs::remove_file(&state_path).unwrap();
        std::fs::create_dir_all(&state_path).unwrap();
        let err = service.bulk_set_pinned(&ids, true).unwrap_err();
        assert!(err.starts_with("Could not save:"), "{err}");
        assert!(
            ids.iter().all(|id| !service.note(id).unwrap().is_pinned),
            "failed bulk persistence must roll back all in-memory mutations"
        );

        // Restore writability and execute the 80-note batch in one atomic save.
        std::fs::remove_dir(&state_path).unwrap();
        let report = service.bulk_set_pinned(&ids, true).unwrap();
        assert_eq!(report.changed_ids.len(), 80);
        assert!(ids.iter().all(|id| service.note(id).unwrap().is_pinned));
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn bulk_mutations_are_strictly_isolated_across_guest_and_accounts() {
        let dir = root("bulk-account-isolation");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let guest_note = service.create("Guest Note", "").unwrap();
        service.flush_to_disk(DURABLE_WAIT).unwrap();

        let session_a = Session {
            access_token: "tok-a".into(),
            refresh_token: None,
            user_id: "acct-a".into(),
            email: None,
            expires_at_ms: 9_999_999_999_999,
        };
        service.signed_in(session_a).unwrap();
        // Passing guest_note.id while signed into acct-a must skip it cleanly.
        let rep = service.bulk_move_to_trash(std::slice::from_ref(&guest_note.id)).unwrap();
        assert_eq!(rep.owner_id, "acct-a");
        assert!(rep.changed_ids.is_empty());
        assert_eq!(rep.skipped_ids, vec![guest_note.id.clone()]);

        // Sign out back to guest: guest note is completely untouched.
        service.sign_out().unwrap();
        assert!(!service.note(&guest_note.id).unwrap().is_trashed);
        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn manual_reordering_preserves_groups_ties_sync_undo_and_restart() {
        let dir = root("manual-reorder-core");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));

        // Create 2 pinned and 3 unpinned notes (all initially at position 0 -> tie-breaking path).
        let p1 = service.create("Pinned 1", "body p1").unwrap();
        let p2 = service.create("Pinned 2", "body p2").unwrap();
        service.set_pinned(&p1.id, true).unwrap();
        service.set_pinned(&p2.id, true).unwrap();

        let _u1 = service.create("Unpinned 1", "body u1").unwrap();
        let u2 = service.create("Unpinned 2", "body u2").unwrap();
        let _u3 = service.create("Unpinned 3", "body u3").unwrap();
        service.set_color(&u2.id, 0xFF224466u32 as i32).unwrap();
        service.set_note_label(&u2.id, "Keep", true).unwrap();
        service.set_reminder_timestamp(&u2.id, base + 90_000).unwrap();

        let order_titles = |svc: &NotesService| -> Vec<String> {
            svc.list_in_sorted(Scope::Notes, SortOrder::Manual).into_iter().map(|n| n.title).collect()
        };
        let initial = order_titles(&service);
        assert_eq!(initial.len(), 5);
        let first_pinned_id = service.list_in_sorted(Scope::Notes, SortOrder::Manual)[0].id.clone();
        let last_pinned_id = service.list_in_sorted(Scope::Notes, SortOrder::Manual)[1].id.clone();
        let first_unpinned_id = service.list_in_sorted(Scope::Notes, SortOrder::Manual)[2].id.clone();
        let mid_unpinned_id = service.list_in_sorted(Scope::Notes, SortOrder::Manual)[3].id.clone();
        let last_unpinned_id = service.list_in_sorted(Scope::Notes, SortOrder::Manual)[4].id.clone();

        // Boundary no-ops: first pinned up, last pinned down, first unpinned up, last unpinned down.
        assert!(service.move_note_up(&first_pinned_id).unwrap().previous_positions.is_empty());
        assert!(service.move_note_down(&last_pinned_id).unwrap().previous_positions.is_empty());
        assert!(service.move_note_up(&first_unpinned_id).unwrap().previous_positions.is_empty());
        assert!(service.move_note_down(&last_unpinned_id).unwrap().previous_positions.is_empty());

        // Move mid_unpinned_id up: normalizes ties into spaced positions and swaps into slot 2.
        let rep = service.move_note_up(&mid_unpinned_id).unwrap();
        assert!(!rep.previous_positions.is_empty());
        assert_eq!(service.list_in_sorted(Scope::Notes, SortOrder::Manual)[2].id, mid_unpinned_id);
        assert_eq!(service.list_in_sorted(Scope::Notes, SortOrder::Manual)[3].id, first_unpinned_id);
        // Pin status and unrelated metadata are preserved.
        assert!(!service.note(&mid_unpinned_id).unwrap().is_pinned);
        assert_eq!(service.note(&u2.id).unwrap().color, 0xFF224466u32 as i32);
        assert_eq!(service.note(&u2.id).unwrap().labels, vec!["Keep"]);
        assert_eq!(service.note(&u2.id).unwrap().reminder_timestamp, Some(base + 90_000));

        // Subsequent move hits the fast 2-note swap path (only 2 positions changed).
        let fast = service.move_note_down(&mid_unpinned_id).unwrap();
        assert_eq!(fast.previous_positions.len(), 2, "distinct spaced positions swap only 2 notes");
        assert_eq!(service.list_in_sorted(Scope::Notes, SortOrder::Manual)[3].id, mid_unpinned_id);

        // Undo restores the previous positions atomically.
        let restored = service.restore_note_positions(&fast.previous_positions).unwrap();
        assert_eq!(restored, 2);
        assert_eq!(service.list_in_sorted(Scope::Notes, SortOrder::Manual)[2].id, mid_unpinned_id);

        // Pending sync changes exist for reordered notes.
        assert!(service.state.pending.contains_key(&mid_unpinned_id));

        // Restart preserves exact manual order.
        let before_restart: Vec<String> =
            service.list_in_sorted(Scope::Notes, SortOrder::Manual).into_iter().map(|n| n.id).collect();
        drop(service);
        let reopened = open_with(&dir, None, Box::new(TestIds(base + 200_000)));
        let after_restart: Vec<String> =
            reopened.list_in_sorted(Scope::Notes, SortOrder::Manual).into_iter().map(|n| n.id).collect();
        assert_eq!(before_restart, after_restart);

        drop(reopened);
        remove_test_dir(dir);
    }

    #[test]
    fn manual_reordering_handles_rollback_exclusions_isolation_and_large_collections() {
        let dir = root("manual-reorder-guards");
        let base = 1_750_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));

        // Archived and trashed notes cannot be reordered.
        let arch = service.create("Arch", "").unwrap();
        let trashed = service.create("Trashed", "").unwrap();
        service.set_archived(&arch.id, true).unwrap();
        service.move_to_trash(&trashed.id).unwrap();
        assert!(service.move_note_up(&arch.id).is_err());
        assert!(service.move_note_down(&trashed.id).is_err());
        assert!(service.move_note_up("nonexistent-id").is_err());

        // Large 50-note collection with spaced positions: moving one note writes only 2 notes.
        let mut ids = Vec::new();
        for i in 0..50 {
            let n = service.create(&format!("Item {i:02}"), "").unwrap();
            Arc::make_mut(&mut service.state).notes.get_mut(&n.id).unwrap().position = (i as i64) * 1_000;
            ids.push(n.id);
        }
        Arc::make_mut(&mut service.state).pending.clear();
        service.persist_durably().unwrap();

        let rep = service.move_note_up(&ids[25]).unwrap();
        assert_eq!(rep.previous_positions.len(), 2, "large library move touches only the 2 swapped notes");
        assert_eq!(service.state.pending.len(), 2, "only the 2 swapped notes enter pending sync");

        // Durable persistence failure rolls back in-memory positions cleanly.
        let state_path = service.store.state_path();
        std::fs::remove_file(&state_path).unwrap();
        std::fs::create_dir_all(&state_path).unwrap();
        let pos_before = service.state.notes[&ids[25]].position;
        let err = service.move_note_up(&ids[25]).unwrap_err();
        assert!(err.starts_with("Could not save:"), "{err}");
        assert_eq!(service.state.notes[&ids[25]].position, pos_before, "rollback preserves original position");
        std::fs::remove_dir(&state_path).unwrap();

        // Account isolation: switching accounts rejects guest note ID cleanly.
        service
            .signed_in(Session {
                access_token: "tok-r".into(),
                refresh_token: None,
                user_id: "acct-reorder".into(),
                email: None,
                expires_at_ms: 9_999_999_999_999,
            })
            .unwrap();
        assert!(service.move_note_up(&ids[0]).is_err());
        service.sign_out().unwrap();
        assert_eq!(service.state.notes[&ids[25]].position, pos_before);

        drop(service);
        remove_test_dir(dir);
    }

    #[test]
    fn clipboard_text_formatting_covers_notes_checklists_unicode_rtl_and_no_metadata() {
        // Normal multiline note with Unicode + RTL.
        let formatted = format_note_text_for_clipboard("  مرحبا 🌍  ", "Line 1\nLine 2\nשלום", &[]);
        assert_eq!(formatted, "مرحبا 🌍\n\nLine 1\nLine 2\nשלום");

        // Title-only note.
        assert_eq!(format_note_text_for_clipboard("Only Title", "   \n  ", &[]), "Only Title");

        // Body-only note.
        assert_eq!(format_note_text_for_clipboard("   ", "Body line", &[]), "Body line");

        // Empty / whitespace-only note produces empty string.
        assert_eq!(format_note_text_for_clipboard("  ", "\n\t  ", &[]), "");

        // Checklist note sorts by position deterministically and formats checked/unchecked state.
        let items = vec![
            ChecklistItem { text: "Second".into(), is_checked: false, position: 2 },
            ChecklistItem { text: "First".into(), is_checked: true, position: 1 },
            ChecklistItem { text: "Third 🚀".into(), is_checked: true, position: 3 },
        ];
        let checklist_text = format_note_text_for_clipboard("Groceries", "ignored body", &items);
        assert_eq!(checklist_text, "Groceries\n\n- [x] First\n- [ ] Second\n- [x] Third 🚀");
        assert!(!checklist_text.contains("ignored body"));
    }

    #[test]
    fn add_image_enforces_exact_limits_rollback_blob_cleanup_and_restart() {
        let dir = root("clipboard-add-image");
        let base = 1_760_000_000_000i64;
        let mut service = open_with(&dir, None, Box::new(TestIds(base)));
        let note = service.create("Photo Note", "body").unwrap();

        // Minimal valid PNG bytes (magic header + bytes); exact 10 MiB accepted, 10 MiB + 1 rejected.
        let mut exact_max = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        exact_max.resize(notelikeus_core::attachments::MAX_ATTACHMENT_BYTES, 0);
        let ok_max = service.add_image(&note.id, &exact_max).unwrap();
        assert_eq!(ok_max.images.len(), 1);
        assert!(ok_max.images[0].pending);
        assert!(service.state.pending.contains_key(&note.id), "adding an image schedules sync");

        let mut over_max = exact_max;
        over_max.push(0);
        assert_eq!(service.add_image(&note.id, &over_max).unwrap_err(), "That image is larger than 10 MB.");
        assert_eq!(service.note(&note.id).unwrap().images.len(), 1);

        // Durable persistence failure rolls back state AND cleans up the newly created pending blob,
        // while preserving the pre-existing attachment.
        let existing_blob_id = ok_max.images[0].id.clone();
        let attach_dir = dir.join("accounts").join(GUEST).join("attachments");
        let blobs_before: usize = std::fs::read_dir(&attach_dir).unwrap().count();
        let state_path = service.store.state_path();
        std::fs::remove_file(&state_path).unwrap();
        std::fs::create_dir_all(&state_path).unwrap();
        let small_png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        let err = service.add_image(&note.id, &small_png).unwrap_err();
        assert!(err.starts_with("Could not save:"), "{err}");
        assert_eq!(service.note(&note.id).unwrap().images.len(), 1, "rollback preserves original image count");
        assert_eq!(service.note(&note.id).unwrap().images[0].id, existing_blob_id);
        let blobs_after: usize = std::fs::read_dir(&attach_dir).unwrap().count();
        assert_eq!(blobs_after, blobs_before, "failed save cleans up newly written pending blob");
        std::fs::remove_dir(&state_path).unwrap();

        // Fill up to exact MAX_ATTACHMENTS_PER_NOTE (20); 21st is rejected.
        for _ in 1..MAX_ATTACHMENTS_PER_NOTE {
            service.add_image(&note.id, &small_png).unwrap();
        }
        assert_eq!(service.note(&note.id).unwrap().images.len(), MAX_ATTACHMENTS_PER_NOTE);
        assert_eq!(
            service.add_image(&note.id, &small_png).unwrap_err(),
            format!("A note can have at most {MAX_ATTACHMENTS_PER_NOTE} images.")
        );

        // Trashed note cannot receive images.
        let trashed = service.create("Trashed", "").unwrap();
        service.move_to_trash(&trashed.id).unwrap();
        assert!(service.add_image(&trashed.id, &small_png).is_err());

        // Restart preserves all 20 offline pending attachments.
        drop(service);
        let reopened = open_with(&dir, None, Box::new(TestIds(base + 50_000)));
        assert_eq!(reopened.note(&note.id).unwrap().images.len(), MAX_ATTACHMENTS_PER_NOTE);
        drop(reopened);
        remove_test_dir(dir);
    }
}
