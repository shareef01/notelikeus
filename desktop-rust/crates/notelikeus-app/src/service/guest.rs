//! Guest notes at sign-in: the user chooses, explicitly, between importing them into the account
//! and keeping them separate. Nothing is uploaded until they choose to import (docs/GUEST_ADOPTION.md).
//!
//! Guarantees:
//! - Signing in never moves or uploads guest notes by itself; the account opens with its own notes.
//! - Import copies the guest notes and their pictures into the account as new notes (queued for
//!   upload like any new note) and waits until that copy is on disk. Only then are the guest copies
//!   removed. If anything fails first, the guest store is untouched and the import can be retried.
//! - Either choice is remembered for exactly that set of guest notes, so it is asked once; guest notes
//!   written later are offered again.

use std::sync::Arc;

use notelikeus_core::store::{LocalState, Store};
use sha2::{Digest, Sha256};

use super::backup::{attachment_plan, export_v3};
use super::{BackupImage, BackupImportReport, DURABLE_WAIT, GUEST, NotesService};

/// What signing in found in this device's guest store, not yet decided about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuestNotesOffer {
    pub notes: usize,
    pub pictures: usize,
}

fn fingerprint(guest: &LocalState) -> String {
    let mut hasher = Sha256::new();
    for (id, note) in &guest.notes {
        hasher.update(id.as_bytes());
        hasher.update(note.timestamp.to_le_bytes());
        hasher.update([0]);
    }
    for (id, images) in &guest.attachments {
        hasher.update(id.as_bytes());
        for image in images {
            hasher.update(image.id.as_bytes());
        }
        hasher.update([1]);
    }
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

impl NotesService {
    fn open_guest(&self) -> Result<(Store, LocalState), String> {
        let store = Store::open(&self.root, GUEST, self.protector.as_ref()).map_err(|e| e.to_string())?;
        let state = store.load().map_err(|e| e.to_string())?;
        Ok((store, state))
    }

    /// After sign-in: the guest notes this account has not yet decided about, if there are any.
    pub fn guest_notes_offer(&self) -> Result<Option<GuestNotesOffer>, String> {
        if self.session.is_none() {
            return Ok(None);
        }
        let (_, guest) = self.open_guest()?;
        if guest.notes.is_empty() || self.state.guest_notes_settled.as_deref() == Some(fingerprint(&guest).as_str()) {
            return Ok(None);
        }
        let pictures =
            guest.attachments.iter().filter(|(id, _)| guest.notes.contains_key(*id)).map(|(_, v)| v.len()).sum();
        Ok(Some(GuestNotesOffer { notes: guest.notes.len(), pictures }))
    }

    /// "Keep separate": the guest notes stay in the guest store, never uploaded, visible after
    /// signing out; this account is not asked about them again.
    pub fn keep_guest_notes_separate(&mut self) -> Result<(), String> {
        if self.session.is_none() {
            return Err("Sign in first.".into());
        }
        let (_, guest) = self.open_guest()?;
        Arc::make_mut(&mut self.state).guest_notes_settled = Some(fingerprint(&guest));
        self.persist_durably()
    }

    /// "Import guest notes": copies them into this account (they upload with the next sync), and
    /// removes the guest copies only once the account's copy is on disk.
    pub fn import_guest_notes(&mut self) -> Result<BackupImportReport, String> {
        if self.session.is_none() {
            return Err("Sign in first.".into());
        }
        let (guest_store, guest) = self.open_guest()?;
        if guest.notes.is_empty() {
            return Ok(BackupImportReport::default());
        }
        let print = fingerprint(&guest);
        if self.state.guest_notes_settled.as_deref() == Some(print.as_str()) {
            return Err("These guest notes were already dealt with for this account.".into());
        }
        let json = export_v3(&guest)?;
        let guest_blobs = guest_store.blobs();
        let pictures = attachment_plan(&guest, &guest_blobs);

        // 1. Copy into the account, all of it, then 2. make sure that copy is durable.
        let before = Arc::clone(&self.state);
        let mut report = self.import_backup_v3(&json)?;
        let images: Vec<BackupImage> = pictures
            .local
            .iter()
            .filter_map(|picture| {
                let note_id = report.new_note_id_by_old_id.get(&picture.note_id.to_string())?;
                Some(BackupImage {
                    note_id: note_id.clone(),
                    bytes: picture.bytes.clone(),
                    placement: picture.placement.clone(),
                })
            })
            .collect();
        let copied = self.add_backup_images(&images).map(|(imported, skipped, _)| {
            report.attachments_imported += imported;
            report.attachments_skipped += skipped + (pictures.local.len() - images.len()) + pictures.skipped;
        });
        Arc::make_mut(&mut self.state).guest_notes_settled = Some(print);
        let durable = copied.and_then(|()| self.persist_durably()).and_then(|()| self.flush_to_disk(DURABLE_WAIT));
        if let Err(error) = durable {
            // Nothing was removed from the guest store. Put the account back as it was, so a retry
            // does not make a second copy, and say so.
            self.state = before;
            let _ = self.persist_durably();
            return Err(format!("Could not import the guest notes; they are still in guest mode. {error}"));
        }

        // 3. Only now remove the guest copies. A failure here leaves duplicates in the guest store,
        // never a loss, and the marker keeps this account from importing them twice.
        // Labels and saved filters are device preferences, not notes: they stay with the guest.
        let emptied = LocalState {
            owner_id: guest.owner_id.clone(),
            label_registry: guest.label_registry.clone(),
            saved_filters: guest.saved_filters.clone(),
            ..LocalState::default()
        };
        if let Err(error) = guest_store.save(&emptied) {
            report.warnings.push(format!("The guest copies could not be removed: {error}"));
        } else {
            for images in guest.attachments.values() {
                for image in images {
                    let _ = guest_blobs.remove(&image.id);
                }
            }
        }
        Ok(report)
    }
}
