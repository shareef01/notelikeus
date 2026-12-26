//! A note's pictures: adding one (the Windows file picker, or bytes from a test), showing them on cards
//! and in the editor's strip, the full-size viewer, and removing one.
//!
//! Pixels are decoded on a worker thread and kept in memory per image; an uploaded picture this device
//! has not got yet is fetched from the attachments Worker and kept sealed for next time.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};

use notelikeus_app::{ImageView, MAX_ATTACHMENTS_PER_NOTE, NoteView, format_note_text_for_clipboard};
use notelikeus_core::attachments::{MAX_ATTACHMENT_BYTES, PlacementBody, can_preview};
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer, SharedString};

use super::{Confirm, Controller, model};
use crate::Picture;
use crate::clipboard::{ClipboardAdapter, ClipboardRead, prepare_clipboard_image_bytes};
use crate::images::{self, THUMBNAIL_SIDE, VIEWER_SIDE};

enum Pic {
    Loading,
    Ready(Image),
    FailedPermanent(String),
    FailedTransient(String),
}

#[derive(Default)]
pub(super) struct PicturesState {
    thumbnails: RefCell<HashMap<String, Pic>>,
    /// The note whose pictures the viewer shows, its pictures, and which one.
    viewer: RefCell<Option<(String, Vec<ImageView>, usize)>>,
    /// A picture arrived while the grid was being built: build it again once that is done.
    dirty: Cell<bool>,
}

impl PicturesState {
    pub(super) fn clear(&self) {
        self.thumbnails.borrow_mut().clear();
        self.viewer.borrow_mut().take();
        self.dirty.set(false);
    }

    /// Drops the decoded pixels of every picture not in `keep` (PERF-02). A thumbnail is up to
    /// 640x640 RGBA, about 1.2 MiB, and every one ever shown used to stay in memory: 200 picture notes
    /// held about 240 MiB. Pictures still loading, and ones that failed, hold no pixels and stay.
    pub(super) fn keep_thumbnails(&self, keep: &HashSet<String>) {
        self.thumbnails.borrow_mut().retain(|id, pic| !matches!(pic, Pic::Ready(_)) || keep.contains(id));
    }

    pub(super) fn clear_transient_failures(&self) {
        self.thumbnails.borrow_mut().retain(|_, pic| !matches!(pic, Pic::FailedTransient(_)));
    }
}

fn picture(id: &str, pic: Option<&Pic>) -> Picture {
    let (image, ready, problem) = match pic {
        Some(Pic::Ready(image)) => (image.clone(), true, SharedString::new()),
        Some(Pic::FailedPermanent(problem) | Pic::FailedTransient(problem)) => {
            (Image::default(), false, problem.as_str().into())
        }
        Some(Pic::Loading) | None => (Image::default(), false, SharedString::new()),
    };
    let size = image.size();
    let aspect = if ready { size.width as f32 / size.height.max(1) as f32 } else { 1.0 };
    Picture { id: id.into(), image, ready, problem, aspect, ..Default::default() }
}

fn unshowable(mime_type: &str) -> String {
    let kind = mime_type.strip_prefix("image/").unwrap_or(mime_type).to_uppercase();
    format!("{kind} pictures can't be shown here yet.")
}

impl Controller {
    /// How `image` (on note `note_id`) shows now, starting to load it if it has not been asked for.
    pub(super) fn picture(&self, note_id: &str, image: &ImageView) -> Picture {
        if let Some(pic) = self.pictures.thumbnails.borrow().get(&image.id) {
            return picture(&image.id, Some(pic));
        }
        if !can_preview(&image.mime_type) {
            let failed = Pic::FailedPermanent(unshowable(&image.mime_type));
            let shown = picture(&image.id, Some(&failed));
            self.pictures.thumbnails.borrow_mut().insert(image.id.clone(), failed);
            return shown;
        }
        self.pictures.thumbnails.borrow_mut().insert(image.id.clone(), Pic::Loading);
        let (source, expected_generation) = {
            let svc = self.svc();
            (svc.image_source(), svc.account_generation())
        };
        let (note, id) = (note_id.to_string(), image.id.clone());
        let key = id.clone();
        self.in_background(
            move || source.bytes(&note, &id).and_then(|bytes| images::decode(&bytes, THUMBNAIL_SIDE)),
            move |c, decoded: Result<SharedPixelBuffer<Rgba8Pixel>, String>| {
                // Reading the notes while a sync holds them would freeze the window until it ends.
                c.when_notes_free(move |c| {
                    if c.svc().account_generation() != expected_generation {
                        return;
                    }
                    let pic = match decoded {
                        Ok(pixels) => Pic::Ready(Image::from_rgba8(pixels)),
                        Err(problem) => Pic::FailedTransient(problem),
                    };
                    c.pictures.thumbnails.borrow_mut().insert(key, pic);
                    c.pictures_arrived();
                });
            },
        );
        // Whatever it is now: a job that ran at once has already finished.
        picture(&image.id, self.pictures.thumbnails.borrow().get(&image.id))
    }

    /// A picture finished loading: show it on its card and in the editor.
    fn pictures_arrived(&self) {
        if self.refreshing.get() {
            self.pictures.dirty.set(true);
            return;
        }
        self.refresh();
        if let Some(note) = self.editing_id().and_then(|id| self.svc().note(&id))
            && let Some(ui) = self.ui()
        {
            self.show_pictures(&ui, &note);
        }
    }

    /// Whether a picture arrived during the grid build that just ended (and clears it).
    pub(super) fn take_pictures_dirty(&self) -> bool {
        self.pictures.dirty.replace(false)
    }

    pub(super) fn mark_pictures_dirty(&self) {
        self.pictures.dirty.set(true);
    }

    pub(super) fn show_pictures(&self, ui: &crate::AppWindow, note: &NoteView) {
        let mut pictures: Vec<_> = note
            .images
            .iter()
            .enumerate()
            .map(|(index, image)| Picture { index: index as i32, ..self.picture(&note.id, image) })
            .collect();
        if note.checklist.is_empty() && note.images.iter().any(|image| image.placement.is_some()) {
            let body = PlacementBody::new(&note.content);
            let offsets: HashMap<_, _> = crate::document::picture_offsets(&note.content, &body)
                .into_iter()
                .map(|(byte, scalar)| (scalar, byte))
                .collect();
            let mut ordered: Vec<_> = note
                .images
                .iter()
                .enumerate()
                .filter_map(|(index, image)| {
                    let placement = image.placement.as_ref().filter(|placement| body.matches(placement))?;
                    Some((*offsets.get(&placement.offset)?, placement.ordinal, &image.id, index))
                })
                .collect();
            ordered.sort_unstable();
            for (order, (byte, _, _, index)) in ordered.into_iter().enumerate() {
                pictures[index].inline_byte = byte as i32;
                pictures[index].inline_order = order as i32;
            }
        }
        ui.set_editor_picture_body(note.content.as_str().into());
        ui.set_editor_unplaced_pictures(model(
            pictures.iter().filter(|picture| picture.inline_byte == 0).cloned().collect(),
        ));
        ui.set_editor_pictures(model(pictures));
    }

    pub(super) fn set_picture_position(&self, picture_id: &str, cursor: Option<i32>) {
        let Some(ui) = self.ui() else { return };
        if self.jobs.holds_notes() {
            return self.show_toast("Sync is finishing. Try again in a moment.", None, None);
        }
        if !self.save_now() {
            return;
        }
        let Some(id) = self.editing_id() else { return };
        let offset = if let Some(cursor) = cursor {
            let text = ui.get_editor_body();
            let cursor = cursor.max(0) as usize;
            let body = PlacementBody::new(&text);
            let boundary = crate::document::picture_offsets(&text, &body)
                .into_iter()
                .find(|&(byte, _)| byte > cursor || byte == text.len());
            let Some((_, offset)) = boundary else {
                return self.show_toast("Put the cursor in a text block to place the picture.", None, None);
            };
            Some(offset)
        } else {
            None
        };
        let result = self.svc().set_image_placement(&id, picture_id, offset);
        match result {
            Ok(note) => {
                self.show_pictures(&ui, &note);
                if offset.is_some() {
                    ui.set_editor_reading(true);
                }
                self.show_toast(
                    if offset.is_some() { "Picture placed in note" } else { "Picture moved to attachment strip" },
                    None,
                    None,
                );
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    /// The editor's Add image: the Windows file picker, then [`Controller::add_image_bytes`].
    pub fn pick_image(&self) {
        let Some(ui) = self.ui() else { return };
        if ui.get_editor_mode() == crate::View::Trash {
            return;
        }
        let dialog = rfd::FileDialog::new()
            .set_title("Add a picture")
            .add_filter("Pictures", &["png", "jpg", "jpeg", "gif", "webp"]);
        let handle = ui.window().window_handle();
        let dialog = dialog.set_parent(&handle);
        let picked = dialog.pick_file();
        let Some(path) = picked else { return };
        let too_big = std::fs::metadata(&path).map(|m| m.len() > MAX_ATTACHMENT_BYTES as u64).unwrap_or(false);
        if too_big {
            return self.show_toast("That image is larger than 10 MB.", None, None);
        }
        match std::fs::read(&path) {
            Ok(bytes) => self.add_image_bytes(&bytes),
            Err(error) => self.show_toast(&format!("Couldn't read that file: {error}"), None, None),
        }
    }

    /// Adds a picture to the open note (a draft is saved first, so it has somewhere to go).
    /// How many decoded thumbnails are held in memory, for the tests of PERF-02.
    #[doc(hidden)]
    pub fn decoded_thumbnails_for_tests(&self) -> usize {
        self.pictures.thumbnails.borrow().values().filter(|pic| matches!(pic, Pic::Ready(_))).count()
    }

    pub fn add_image_bytes(&self, bytes: &[u8]) {
        let Some(ui) = self.ui() else { return };
        if self.save_editor(true).is_none() {
            return;
        }
        let Some(id) = self.editing_id() else { return };
        let added = self.svc().add_image(&id, bytes);
        match added {
            Ok(note) => {
                ui.set_editor_saved_once(true);
                self.show_note_details(&ui, &note);
                self.refresh();
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    // --- Clipboard integration (Copy note text & Paste clipboard images) -----------------------------

    /// Replaces the clipboard adapter (for deterministic automated tests).
    #[doc(hidden)]
    pub fn set_clipboard_for_tests(&self, adapter: std::sync::Arc<dyn ClipboardAdapter>) {
        *self.clipboard.borrow_mut() = adapter;
    }

    /// Pumps finished background jobs in headless tests that run without a Slint event loop.
    #[doc(hidden)]
    pub fn drain_background_for_tests(&self) {
        self.background_done();
    }

    /// Whether the active editor is open, editable (not Trash), and not obstructed by a modal or multi-select.
    fn can_paste_image_in_editor(&self, ui: &crate::AppWindow) -> bool {
        ui.get_editor_open()
            && !ui.get_editor_reading()
            && ui.get_editor_mode() != crate::View::Trash
            && self.state.borrow().selected_ids.is_empty()
            && !ui.get_options_open()
            && !ui.get_reminder_open()
            && !ui.get_link_dialog_open()
            && !ui.get_viewer_open()
            && !ui.get_review_open()
            && !ui.get_settings_open()
            && !ui.get_about_open()
            && !ui.get_diagnostics_open()
            && !ui.get_delete_account_open()
            && !ui.get_signin_open()
            && ui.get_confirm_title().is_empty()
    }

    /// Copies the currently open note's user-visible text to the clipboard without internal metadata
    /// or attachment binary data.
    pub fn copy_open_note_text(&self) {
        let Some(ui) = self.ui() else { return };
        if !ui.get_editor_open() {
            return;
        }
        let (title, content, checklist) = {
            let state = self.state.borrow();
            let Some(editing) = state.editing.as_ref() else { return };
            let title = ui.get_editor_title().to_string();
            let content = if editing.is_checklist { String::new() } else { ui.get_editor_body().to_string() };
            let checklist = if editing.is_checklist { editing.checklist.clone() } else { Vec::new() };
            (title, content, checklist)
        };
        let text = format_note_text_for_clipboard(&title, &content, &checklist);
        if text.is_empty() {
            return self.show_toast("Nothing to copy", None, None);
        }
        let adapter = self.clipboard.borrow().clone();
        match adapter.write_text(&text) {
            Ok(()) => self.show_toast("Note copied to clipboard", None, None),
            Err(_) => self.show_toast("Couldn't copy note text", None, None),
        }
    }

    /// Copies a specific stored note's text to the clipboard, fenced by `expected_generation` so a
    /// stale callback from a prior account can never copy content after an account switch.
    pub fn copy_note_text_with_generation(&self, id: &str, expected_generation: u64) {
        let text = {
            let svc = self.svc();
            if svc.account_generation() != expected_generation {
                return;
            }
            let Some(note) = svc.note(id) else { return };
            format_note_text_for_clipboard(&note.title, &note.content, &note.checklist)
        };
        if text.is_empty() {
            return self.show_toast("Nothing to copy", None, None);
        }
        let adapter = self.clipboard.borrow().clone();
        match adapter.write_text(&text) {
            Ok(()) => self.show_toast("Note copied to clipboard", None, None),
            Err(_) => self.show_toast("Couldn't copy note text", None, None),
        }
    }

    /// Invoked on `Ctrl+V` inside the active editor: claims the shortcut only when the clipboard
    /// holds an image without plain text, preserving normal text paste whenever text is available.
    pub fn try_ctrl_v_image_paste(&self) -> bool {
        let Some(ui) = self.ui() else { return false };
        if !self.can_paste_image_in_editor(&ui) {
            return false;
        }
        let adapter = self.clipboard.borrow().clone();
        if adapter.has_text() || !adapter.has_image() {
            return false;
        }
        self.paste_clipboard_image(false);
        true
    }

    /// Pastes a supported image from the clipboard into the active editable note.
    ///
    /// Whether the editor can take a picture is asked once, here. After that the paste belongs to this
    /// note for as long as it stays open: it waits for a running sync, and a dialog or reading mode
    /// opened before the image is ready must not drop it without a word.
    pub fn paste_clipboard_image(&self, explicit: bool) {
        let Some(ui) = self.ui() else { return };
        if !self.can_paste_image_in_editor(&ui) {
            return;
        }
        let editor_session_id = self.editor_session_id.get();
        self.when_notes_free(move |c| {
            if c.editor_session_id.get() == editor_session_id {
                c.start_image_paste(explicit);
            }
        });
    }

    /// Runs clipboard reading, decoding, and validation off the UI thread, fenced by account owner,
    /// account generation, note ID, and editor session ID.
    fn start_image_paste(&self, explicit: bool) {
        if self.save_editor(true).is_none() {
            return;
        }
        let Some(note_id) = self.editing_id() else { return };

        let (owner_id, account_generation, existing_images) = {
            let svc = self.svc();
            let Some(note) = svc.note(&note_id) else {
                return self.show_toast("That note no longer exists.", None, None);
            };
            if note.is_trashed {
                return self.show_toast("Restore this note from the trash before adding images.", None, None);
            }
            (svc.owner_id(), svc.account_generation(), note.images.len())
        };

        let in_flight = *self.in_flight_pastes.borrow().get(&note_id).unwrap_or(&0);
        if existing_images.saturating_add(in_flight) >= MAX_ATTACHMENTS_PER_NOTE {
            return self.show_toast(&format!("A note can have at most {MAX_ATTACHMENTS_PER_NOTE} images."), None, None);
        }

        let editor_session_id = self.editor_session_id.get();
        *self.in_flight_pastes.borrow_mut().entry(note_id.clone()).or_insert(0) += 1;
        let adapter = self.clipboard.borrow().clone();
        let fence_note_id = note_id.clone();

        self.in_background_unbounded(
            move || -> Result<Option<Vec<u8>>, String> {
                let image = match adapter.read_image_state()? {
                    ClipboardRead::Image(img) => img,
                    ClipboardRead::TextAndImage(img) if explicit => img,
                    ClipboardRead::TextAndImage(_) => return Ok(None),
                    ClipboardRead::Empty | ClipboardRead::TextOnly => {
                        return if explicit { Err("No image found on the clipboard.".into()) } else { Ok(None) };
                    }
                    ClipboardRead::Unsupported => {
                        return Err("Clipboard doesn't contain a supported image (PNG, JPEG, GIF or WebP).".into());
                    }
                };
                prepare_clipboard_image_bytes(image).map(Some)
            },
            move |c, outcome: Result<Option<Vec<u8>>, String>| {
                c.when_notes_free(move |c| {
                    // Always release the in-flight slot if still in the same account generation.
                    let same_account = {
                        let svc = c.svc();
                        svc.account_generation() == account_generation && svc.owner_id() == owner_id
                    };
                    if same_account {
                        let mut map = c.in_flight_pastes.borrow_mut();
                        if let Some(count) = map.get_mut(&fence_note_id) {
                            *count = count.saturating_sub(1);
                            if *count == 0 {
                                map.remove(&fence_note_id);
                            }
                        }
                    }

                    // Mandatory security fence: revalidate account, generation, editor session, and target note.
                    if !same_account
                        || c.editor_session_id.get() != editor_session_id
                        || c.editing_id().as_deref() != Some(fence_note_id.as_str())
                    {
                        return;
                    }
                    let Some(ui) = c.ui() else { return };

                    match outcome {
                        Ok(Some(bytes)) => {
                            let added = c.svc().add_image(&fence_note_id, &bytes);
                            match added {
                                Ok(note) => {
                                    ui.set_editor_saved_once(true);
                                    c.show_note_details(&ui, &note);
                                    c.refresh();
                                    c.show_toast("Image pasted from clipboard", None, None);
                                }
                                Err(message) => c.show_toast(&message, None, None),
                            }
                        }
                        Ok(None) => {}
                        Err(message) => c.show_toast(&message, None, None),
                    }
                });
            },
        );
    }

    // --- The viewer -----------------------------------------------------------------------------------

    pub fn open_picture(&self, index: usize) {
        let Some(note) = self.editing_id().and_then(|id| self.svc().note(&id)) else { return };
        if index >= note.images.len() {
            return;
        }
        *self.pictures.viewer.borrow_mut() = Some((note.id.clone(), note.images, index));
        self.show_viewer();
    }

    pub fn move_viewer(&self, step: i32) {
        if let Some((_, images, index)) = self.pictures.viewer.borrow_mut().as_mut() {
            let count = images.len() as i32;
            *index = (*index as i32 + step).rem_euclid(count.max(1)) as usize;
        }
        self.show_viewer();
    }

    fn show_viewer(&self) {
        let Some(ui) = self.ui() else { return };
        let Some((note_id, images, index)) = self.pictures.viewer.borrow().clone() else { return };
        let Some(image) = images.get(index).cloned() else { return };
        ui.set_viewer_zoom_index(0);
        ui.set_viewer_index(index as i32);
        ui.set_viewer_count(images.len() as i32);
        ui.set_viewer_read_only(ui.get_editor_mode() == crate::View::Trash);
        ui.set_viewer_open(true);
        if !can_preview(&image.mime_type) {
            ui.set_viewer_picture(picture(&image.id, Some(&Pic::FailedPermanent(unshowable(&image.mime_type)))));
            return;
        }
        ui.set_viewer_picture(picture(&image.id, None));
        let (source, expected_generation) = {
            let svc = self.svc();
            (svc.image_source(), svc.account_generation())
        };
        let shown = image.id.clone();
        self.in_background(
            move || source.bytes(&note_id, &image.id).and_then(|bytes| images::decode(&bytes, VIEWER_SIDE)),
            move |c, decoded: Result<SharedPixelBuffer<Rgba8Pixel>, String>| {
                c.when_notes_free(move |c| {
                    if c.svc().account_generation() != expected_generation {
                        return;
                    }
                    let Some(ui) = c.ui() else { return };
                    // Only if the viewer still shows this picture.
                    let current = c
                        .pictures
                        .viewer
                        .borrow()
                        .as_ref()
                        .and_then(|(_, images, i)| images.get(*i).map(|a| a.id.clone()));
                    if !ui.get_viewer_open() || current.as_deref() != Some(shown.as_str()) {
                        return;
                    }
                    let pic = match decoded {
                        Ok(pixels) => Pic::Ready(Image::from_rgba8(pixels)),
                        Err(problem) => Pic::FailedTransient(problem),
                    };
                    ui.set_viewer_picture(picture(&shown, Some(&pic)));
                });
            },
        );
    }

    pub fn ask_remove_picture(&self) {
        let Some((note_id, images, index)) = self.pictures.viewer.borrow().clone() else { return };
        let Some(image) = images.get(index) else { return };
        let body = if image.pending {
            "It's removed from this note."
        } else {
            "It's removed from this note on every device at the next sync."
        };
        self.ask("Remove this image?", body, "Remove", Confirm::RemoveImage(note_id, image.id.clone()));
    }

    pub(super) fn remove_picture(&self, note_id: &str, image_id: &str) {
        let removed = self.svc().remove_image(note_id, image_id);
        if let Some(ui) = self.ui() {
            ui.set_viewer_open(false);
        }
        self.pictures.viewer.borrow_mut().take();
        match removed {
            Ok(note) => {
                self.pictures.thumbnails.borrow_mut().remove(image_id);
                if let Some(ui) = self.ui() {
                    self.show_note_details(&ui, &note);
                }
                self.refresh();
                self.show_toast("Image removed", None, None);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }
}
