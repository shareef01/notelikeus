//! App logic for the Rust client's front end (the native Slint app):
//! which account's notes are open, saving every change, sign-in, and sync. No UI code here.

pub mod clock;
pub mod service;

pub use notelikeus_core::model::ChecklistItem;
pub use notelikeus_core::query;
pub use notelikeus_core::writer::WriterStatus;
pub use service::{
    AccountView, AppInfo, BackupAttachmentSource, BackupBundlePlan, BackupFetchError, BackupImage, BackupImportReport,
    BulkMutationReport, CloudBackupAttachment, ConflictReview, DeleteAccountReport, DraftBase, DraftSaved, GUEST,
    GuestNotesOffer, ImageSource, ImageView, MAX_ATTACHMENTS_PER_NOTE, MAX_CHECKLIST_ITEM_CHARS, MAX_CHECKLIST_ITEMS,
    MAX_CHECKLIST_POSITION, MAX_CONTENT_CHARS, MAX_DELIVERED_REMINDER_MARKERS, MAX_LABEL_CHARS, MAX_LABELS_PER_NOTE,
    MAX_TITLE_CHARS, NoteView, NotesService, REMINDER_CATCHUP_LOOKBACK_MS, ReminderDeliveryBatch, ReorderNoteReport,
    Scope, ScopeCounts, SearchView, SortOrder, SyncConfig, SyncSummary, SystemIds, data_dir_named,
    format_note_text_for_clipboard, generic_reminder_notification, label_key,
};
