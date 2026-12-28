//! Connects the window to the app logic: the views (Notes, Archive, Trash), the grid, the editor (autosave,
//! pin, colour, labels, checklists, archive and trash with Undo, delete forever), Edit labels, and search.
//! It saves before anything that would lose an edit: closing the editor or the window, opening another
//! note, converting between text and checklist.

mod account;
mod background;
mod pictures;

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::path::PathBuf;
use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use chrono::{TimeZone, Timelike};

pub use background::Mode;

use notelikeus_app::clock::LocalDays;
use notelikeus_app::query::{self, DateField, DatePreset, Filters, LabelMatch, NoteFlag, NoteScope, SMART_VIEWS};
use notelikeus_app::{ChecklistItem, DraftBase, DraftSaved, NoteView, NotesService, label_key};
use notelikeus_core::palette;
use slint::{Color, ComponentHandle, Model, ModelRc, SharedString, Timer, TimerMode, VecModel};

use crate::view;
use crate::{
    AppWindow, CardColumn, ChecklistLine, Choice, ChoiceRow, EditRow, LabelChoice, NoteCard, SidebarRow, Swatch, View,
};

const AUTOSAVE_AFTER: Duration = Duration::from_millis(400);
/// Injectable clock for deterministic reminder scheduling and catch-up tests.
pub type ReminderClock = Arc<dyn Fn() -> i64 + Send + Sync>;
/// Injectable notification sink for deterministic reminder delivery tests.
pub type ReminderNotifier = Rc<dyn Fn(&str, &str) -> Result<(), String>>;
/// How often the footer re-checks a save the background writer has not finished.
const PERSIST_POLL: Duration = Duration::from_millis(150);
/// How long quitting waits for the writer before refusing to quit.
const EXIT_FLUSH_WAIT: Duration = Duration::from_secs(15);
/// How long leaving the editor waits for the disk before letting a slow (not failed) save finish
/// in the background.
const LEAVE_EDITOR_WAIT: Duration = Duration::from_millis(400);
/// A retry must reach disk before dismissing the editor after a known failure. Allow time for
/// file and directory syncs that take longer than the ordinary background-save grace period.
const LEAVE_EDITOR_RETRY_WAIT: Duration = Duration::from_secs(2);
const TOAST_FOR: Duration = Duration::from_secs(6);
const CARD_LABELS: usize = 3;
const CARD_ITEMS: usize = 6;
/// Cards built per page of the grid (PERF-01): a few screens even at the compact density.
const GRID_PAGE: usize = 200;

/// The note in the editor: `id` is `None` until a draft's first save gives it one.
#[derive(Default)]
struct Editing {
    id: Option<String>,
    dirty: bool,
    /// The checklist as edited, for a checklist note (empty for text).
    checklist: Vec<ChecklistItem>,
    is_checklist: bool,
    /// The words the draft was built on: what the editor opened, reloaded or last saved (SDI-01).
    base: DraftBase,
}

/// What the toast's Undo does.
enum Undo {
    Restore(String),
    Unarchive(String),
    Rearchive(String),
    BulkRestore(Vec<String>),
    BulkUnarchive(Vec<String>),
    BulkRearchive(Vec<String>),
    BulkPin(Vec<String>, bool),
    RestorePositions(Vec<(String, i64)>),
}

/// What the confirmation dialog will do when accepted.
enum Confirm {
    EmptyTrash,
    DeleteForever(String),
    SignOut,
    RemoveImage(String, String),
    ImportBackup(PathBuf),
    /// After sign-in: import the guest notes (accept) or keep them separate (secondary).
    GuestNotes,
    /// A "with pictures" backup that could not include every picture: save it anyway?
    SaveIncompleteBackup(PathBuf, Vec<u8>),
    DeleteCloudData,
    DeleteLabel(String),
}

#[derive(Default)]
struct State {
    editing: Option<Editing>,
    undo: Option<(u64, Undo)>,
    confirm: Option<Confirm>,
    /// What the grid shows: the sidebar's view, the search box and the Filters sheet, in one place.
    filters: Filters,
    /// Saved character selection `[start, end]` when opening the Insert Link dialog.
    link_selection: Option<(usize, usize)>,
    /// Selected note IDs in the active account's current grid. Cleared on account switch/sign-out.
    selected_ids: std::collections::BTreeSet<String>,
    /// The notes the bulk "Color & labels" sheet was opened for. It keeps working on them when its own
    /// change takes them out of the filtered grid. Only meaningful while that sheet is open.
    sheet_ids: Vec<String>,
    /// Ordered IDs of all notes currently matching the active filter/search (for Select All & pruning).
    visible_ids: Vec<String>,
}

pub struct Controller {
    ui: slint::Weak<AppWindow>,
    /// Shared with the worker thread that syncs and signs in; the window never waits for it (see
    /// [`background`]).
    service: Arc<Mutex<NotesService>>,
    data_dir: PathBuf,
    state: RefCell<State>,
    settings: RefCell<crate::settings::AppSettings>,
    editor_dirty_hint: Cell<bool>,
    tray_available: Cell<bool>,
    #[cfg_attr(not(windows), allow(dead_code))] // read only by the Windows tray notice
    tray_explained: Cell<bool>,
    autosave: Timer,
    /// Runs while the background writer has not yet put the latest save on disk.
    persist_poll: Timer,
    /// The edit time the editor footer reports once the disk has it.
    persist_saved_at: Cell<Option<i64>>,
    /// The write error already shown in a toast, so a retrying failure is announced once.
    persist_error_shown: RefCell<Option<String>>,
    /// Set while a complete backup runs: the toast's action then cancels it.
    backup_cancel: RefCell<Option<Arc<std::sync::atomic::AtomicBool>>>,
    toast: Timer,
    reminder_timer: Timer,
    reminder_heartbeat: Timer,
    notification_timer: Timer,
    /// Re-reads the Windows contrast theme and text size every couple of seconds (src/contrast.rs, src/text_scale.rs).
    contrast_timer: Timer,
    reminder_clock: RefCell<ReminderClock>,
    reminder_notifier: RefCell<Option<ReminderNotifier>>,
    reminder_delivery_in_flight: Cell<bool>,
    /// Set once the native window exists; see [`Controller::start_reminders`].
    reminders_started: Cell<bool>,
    scheduled_reminder: Cell<Option<i64>>,
    #[cfg(windows)]
    active_notify_hwnd: Cell<Option<isize>>,
    jobs: background::Jobs,
    account: account::AccountState,
    pictures: pictures::PicturesState,
    clipboard: RefCell<Arc<dyn crate::clipboard::ClipboardAdapter>>,
    /// Monotonic counter bumped on every editor open/switch/close and account transition so
    /// asynchronous clipboard pastes cannot commit to a different editor session or note.
    editor_session_id: Cell<u64>,
    /// Per-note count of in-flight clipboard image pastes (enforces the 20-image cap under concurrency).
    in_flight_pastes: RefCell<std::collections::HashMap<String, usize>>,
    /// While the grid is being built (a picture arriving then waits for it to finish).
    refreshing: Cell<bool>,
    /// How many cards the grid builds (PERF-01). Every built card is a live Slint component that each
    /// frame walks, so a 10,000-note library used to build 10,000 of them: about 32 ms a frame and
    /// 200 MiB. The grid builds a page and grows as the user scrolls towards its end; a new filter,
    /// view or sort starts again from one page.
    grid_limit: Cell<usize>,
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.cleanup_notifications();
    }
}

fn scope_of(view: View) -> NoteScope {
    match view {
        View::Notes => NoteScope::Active,
        View::Archive => NoteScope::Archive,
        View::Trash => NoteScope::Trash,
    }
}

fn view_of_scope(scope: NoteScope) -> View {
    match scope {
        NoteScope::Archive => View::Archive,
        NoteScope::Trash => View::Trash,
        NoteScope::Active | NoteScope::All => View::Notes,
    }
}

fn now_millis() -> i64 {
    chrono::Local::now().timestamp_millis()
}

fn reminder_time_input(timestamp: i64) -> String {
    chrono::Local
        .timestamp_millis_opt(timestamp)
        .single()
        .map(|time| time.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

fn reminder_card_time(timestamp: i64) -> String {
    chrono::Local
        .timestamp_millis_opt(timestamp)
        .single()
        .map(|time| time.format("%b %-d, %-I:%M %p").to_string())
        .unwrap_or_default()
}

/// Resolves local wall time through DST gaps and repeated hours.
fn resolve_local_time(mut local: chrono::NaiveDateTime) -> Option<chrono::DateTime<chrono::Local>> {
    for _ in 0..=180 {
        match chrono::Local.from_local_datetime(&local) {
            chrono::LocalResult::Single(time) => return Some(time),
            chrono::LocalResult::Ambiguous(first, second) => {
                return Some(if first.timestamp_millis() <= second.timestamp_millis() { first } else { second });
            }
            chrono::LocalResult::None => {
                local = local.checked_add_signed(chrono::Duration::minutes(1))?;
            }
        }
    }
    None
}

fn reminder_preset_time(index: usize) -> Option<i64> {
    use chrono::NaiveTime;
    let now = chrono::Local::now();
    let local = match index {
        0 => return Some((now + chrono::Duration::hours(1)).timestamp_millis()),
        1 => now.date_naive().checked_add_days(chrono::Days::new(1))?.and_time(NaiveTime::from_hms_opt(9, 0, 0)?),
        2 => now.date_naive().checked_add_days(chrono::Days::new(7))?.and_hms_opt(now.hour(), now.minute(), 0)?,
        _ => return None,
    };
    resolve_local_time(local).map(|time| time.timestamp_millis())
}

/// Chips wrapped into rows that fit the Filters sheet; `index` is each chip's place in `items`.
fn chip_rows(items: Vec<(String, bool)>) -> Vec<ChoiceRow> {
    view::wrap_chips(&items.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>())
        .into_iter()
        .map(|range| ChoiceRow {
            items: model(
                range.map(|i| Choice { text: items[i].0.as_str().into(), on: items[i].1, index: i as i32 }).collect(),
            ),
        })
        .collect()
}

fn view_of(note: &NoteView) -> View {
    if note.is_trashed {
        View::Trash
    } else if note.is_archived {
        View::Archive
    } else {
        View::Notes
    }
}

/// Applies the Windows text-size factor (src/text_scale.rs) to every type role. Writes only on a change,
/// so the poll does not re-lay-out an unchanged window.
pub fn apply_text_scale(ui: &AppWindow, factor: f32) {
    if (ui.get_text_scale() - factor).abs() > f32::EPSILON {
        ui.set_text_scale(factor);
    }
}

/// Applies a Windows contrast theme's colours to the window, or returns it to the app palette with `None`.
/// Writes only on a change, so the poll does not re-render an unchanged window.
pub fn apply_contrast(ui: &AppWindow, colors: Option<crate::contrast::SystemColors>) {
    let theme = ui.global::<crate::Theme>();
    let Some(c) = colors else {
        if theme.get_high_contrast() {
            theme.set_high_contrast(false);
            crate::sync_window_chrome(ui);
        }
        return;
    };
    let rgb = |colorref: u32| {
        let (r, g, b) = crate::contrast::rgb(colorref);
        Color::from_rgb_u8(r, g, b)
    };
    let palette = crate::ContrastPalette {
        window: rgb(c.window),
        window_text: rgb(c.window_text),
        button_face: rgb(c.button_face),
        button_text: rgb(c.button_text),
        highlight: rgb(c.highlight),
        highlight_text: rgb(c.highlight_text),
        gray_text: rgb(c.gray_text),
        hotlight: rgb(c.hotlight),
        dark: crate::contrast::is_dark(c.window),
    };
    if theme.get_contrast() != palette {
        theme.set_contrast(palette);
    }
    if !theme.get_high_contrast() {
        theme.set_high_contrast(true);
        crate::sync_window_chrome(ui);
    }
}

fn argb(value: i32) -> Color {
    Color::from_argb_encoded(value as u32)
}

fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

/// Labels sorted as the web app shows them: by name, ignoring case.
/// The Delete label confirmation's body, in Android's `delete_label_message_count` wording.
fn delete_label_body(name: &str, count: usize) -> String {
    match count {
        0 => format!("No notes carry “{name}”. Only the label is deleted."),
        1 => format!("“{name}” will be removed from 1 note. The note itself is kept."),
        n => format!("“{name}” will be removed from {n} notes. The notes themselves are kept."),
    }
}

fn sorted_labels(labels: &[String]) -> Vec<String> {
    let mut labels = labels.to_vec();
    labels.sort_by_key(|l| label_key(l));
    labels
}

/// Checklist items in the order the web app shows them: unticked first, then by position.
fn sorted_items(items: &[ChecklistItem]) -> Vec<ChecklistItem> {
    let mut items = items.to_vec();
    items.sort_by_key(|i| (i.is_checked, i.position));
    items
}

impl Controller {
    /// Wires every callback of `ui` and shows the notes, with sign-in and sync on a worker thread.
    /// The window holds the controller alive.
    pub fn attach(ui: &AppWindow, service: NotesService) -> Rc<Controller> {
        Self::attach_with(ui, service, Mode::Threads)
    }

    /// As [`Controller::attach`]; [`Mode::Inline`] runs sign-in and sync on the calling thread, for
    /// tests that have no event loop to hand results back on.
    /// The notes, for tests that stand in for a sync landing while the window is open.
    #[doc(hidden)]
    pub fn with_service_for_tests<R>(&self, f: impl FnOnce(&mut NotesService) -> R) -> R {
        f(&mut self.svc())
    }

    /// Injects a deterministic clock and notification sink for headless reminder regression tests.
    #[doc(hidden)]
    pub fn set_reminder_test_hooks_for_tests(&self, clock: ReminderClock, notifier: ReminderNotifier) {
        *self.reminder_clock.borrow_mut() = clock;
        *self.reminder_notifier.borrow_mut() = Some(notifier);
    }

    /// Runs one deterministic reminder catch-up and rescheduling cycle (mirrors startup/heartbeat).
    #[doc(hidden)]
    pub fn run_reminder_catchup_for_tests(&self) {
        self.start_reminders();
    }

    /// Simulates an account-boundary reset (sign-out / account switch) for regression tests.
    #[doc(hidden)]
    pub fn reset_account_state_for_tests(&self) {
        self.reset_reminders();
    }

    pub fn attach_with(ui: &AppWindow, service: NotesService, mode: Mode) -> Rc<Controller> {
        let data_dir = service.root_dir().to_path_buf();
        let initial_settings = crate::settings::load_settings(&data_dir);
        let controller = Rc::new(Controller {
            ui: ui.as_weak(),
            service: Arc::new(Mutex::new(service)),
            data_dir,
            state: RefCell::default(),
            settings: RefCell::new(initial_settings.clone()),
            editor_dirty_hint: Cell::new(false),
            tray_available: Cell::new(false),
            tray_explained: Cell::new(false),
            autosave: Timer::default(),
            persist_poll: Timer::default(),
            persist_saved_at: Cell::new(None),
            persist_error_shown: RefCell::new(None),
            backup_cancel: RefCell::new(None),
            toast: Timer::default(),
            reminder_timer: Timer::default(),
            reminder_heartbeat: Timer::default(),
            notification_timer: Timer::default(),
            contrast_timer: Timer::default(),
            reminder_clock: RefCell::new(Arc::new(now_millis)),
            reminder_notifier: RefCell::new(None),
            reminder_delivery_in_flight: Cell::new(false),
            reminders_started: Cell::new(false),
            scheduled_reminder: Cell::new(None),
            #[cfg(windows)]
            active_notify_hwnd: Cell::new(None),
            jobs: background::Jobs::new(mode),
            account: account::AccountState::default(),
            pictures: pictures::PicturesState::default(),
            clipboard: RefCell::new(crate::clipboard::system_clipboard()),
            editor_session_id: Cell::new(0),
            in_flight_pastes: RefCell::default(),
            refreshing: Cell::new(false),
            grid_limit: Cell::new(GRID_PAGE),
        });
        ui.set_swatches(model(
            palette::NOTE_COLORS
                .iter()
                .map(|c| Swatch { name: c.name.into(), none: c.light == 0, light: argb(c.light), dark: argb(c.dark) })
                .collect(),
        ));
        ui.set_theme_mode(initial_settings.theme_mode);
        ui.set_theme_accent(initial_settings.accent);
        ui.set_theme_amoled(initial_settings.amoled);
        apply_contrast(ui, crate::contrast::current());
        apply_text_scale(ui, crate::text_scale::current());
        ui.set_sort_order(initial_settings.sort_order);
        ui.set_view_density(initial_settings.view_density);
        ui.set_sidebar_collapsed(initial_settings.sidebar_collapsed);
        if let Some(w) = initial_settings.window {
            // Before the window is shown; main.rs then pulls it onto a monitor if that one is gone.
            ui.window().set_position(slint::PhysicalPosition::new(w.x, w.y));
            ui.window().set_size(slint::PhysicalSize::new(w.width, w.height));
            ui.window().set_maximized(w.maximized);
        }
        ui.set_app_version(env!("CARGO_PKG_VERSION").into());

        // While a worker holds the notes (a sync, a sign-in), service-touching requests wait in a queue
        // and run when the worker is done so the window never blocks. Pure UI/settings callbacks use `wire_ui!`.
        macro_rules! wire {
            ($setter:ident, |$c:ident $(, $arg:ident)*| $body:expr) => {{
                let weak: Weak<Controller> = Rc::downgrade(&controller);
                ui.$setter(move |$($arg),*| {
                    if let Some($c) = weak.upgrade() {
                        if $c.jobs.holds_notes() {
                            $c.jobs.defer(Box::new(move |$c: &Controller| {
                                $body;
                            }));
                        } else {
                            $body;
                        }
                    }
                });
            }};
        }
        macro_rules! wire_ui {
            ($setter:ident, |$c:ident $(, $arg:ident)*| $body:expr) => {{
                let weak: Weak<Controller> = Rc::downgrade(&controller);
                ui.$setter(move |$($arg),*| {
                    if let Some($c) = weak.upgrade() {
                        $body;
                    }
                });
            }};
        }
        wire!(on_new_note, |c| c.new_note());
        wire!(on_open_note, |c, id| c.open_note(&id));
        wire!(on_toggle_note_selected, |c, id| c.toggle_note_selected(&id));
        wire!(on_move_note_up, |c, id| c.move_note(&id, true));
        wire!(on_move_note_down, |c, id| c.move_note(&id, false));
        wire!(on_select_all_notes, |c| c.select_all_notes());
        wire_ui!(on_clear_selection, |c| c.clear_selection());
        wire!(on_bulk_pin_toggled, |c| c.bulk_toggle_pin());
        wire!(on_bulk_archive_toggled, |c| c.bulk_toggle_archive());
        wire!(on_bulk_trash, |c| c.bulk_trash());
        wire!(on_bulk_restore, |c| c.bulk_restore());
        wire!(on_bulk_options_opened, |c| c.open_bulk_options());
        wire!(on_show_more_notes, |c| c.show_more_notes());
        wire_ui!(on_editor_edited, |c| c.edited());
        wire!(on_close_editor, |c| c.close_editor());
        wire!(on_toggle_pin, |c| c.toggle_pin());
        wire!(on_archive_toggled, |c| c.toggle_archive());
        wire!(on_trash_note, |c| c.trash_note());
        wire!(on_restore_note, |c| c.restore_note());
        wire!(on_delete_forever, |c| c.ask_delete_forever());
        wire!(on_empty_trash, |c| c.ask_empty_trash());
        wire!(on_confirm_accepted, |c| c.confirm_accepted());
        wire_ui!(on_confirm_cancelled, |c| c.confirm_cancelled());
        wire!(on_confirm_secondary_chosen, |c| c.confirm_secondary_chosen());
        wire!(on_view_selected, |c, view| c.select_view(view));
        wire!(on_open_options, |c| c.open_options());
        wire!(on_color_picked, |c, index, dark| c.pick_color(index as usize, dark));
        wire!(on_label_toggled, |c, name| c.toggle_label(&name));
        wire!(on_label_created, |c, name| c.create_label_for_note(&name));
        // Touches only the draft, like `on_editor_edited`: deferring it past a sync would let the sync's
        // end see a clean editor and rebuild the rows from the stored text.
        wire_ui!(on_item_edited, |c, position, text| c.item_edited(position as i64, &text));
        wire!(on_item_toggled, |c, position| c.item_toggled(position as i64));
        wire!(on_item_removed, |c, position| c.item_removed(position as i64));
        wire!(on_item_added, |c| c.item_added());
        wire!(on_to_checklist, |c| c.to_checklist());
        wire!(on_to_text, |c| c.to_text());
        wire_ui!(on_format_bold, |c, anchor, focus| c.format_markdown(anchor, focus, view::toggle_bold));
        wire_ui!(on_format_italic, |c, anchor, focus| c.format_markdown(anchor, focus, view::toggle_italic));
        wire_ui!(on_format_bullet, |c, anchor, focus| c.format_markdown(anchor, focus, view::toggle_bullet_list));
        wire_ui!(on_open_link_dialog, |c, anchor, focus| c.open_link_dialog(anchor, focus));
        wire_ui!(on_insert_link_submitted, |c| c.insert_link_submitted());
        ui.on_render_preview(|body, pictures| {
            model(crate::document::blocks_with_pictures(&body, pictures.iter().collect()))
        });
        ui.on_text_is_rtl(|text| view::text_is_rtl(text.as_str()));
        wire_ui!(on_read_requested, |c| {
            if c.save_now()
                && let Some(ui) = c.ui()
            {
                ui.set_editor_reading(true);
            }
        });
        wire_ui!(on_open_preview_link, |c, url| c.open_preview_link(&url));
        wire!(on_open_labels, |c| c.open_labels());
        wire!(on_labels_created, |c, name| c.labels_created(&name));
        wire!(on_label_renamed, |c, old, new| c.label_renamed(&old, &new));
        wire!(on_label_deleted, |c, name| c.ask_delete_label(&name));
        wire!(on_toast_acted, |c| c.undo());
        wire!(on_autosave_due, |c| c.save_now());
        wire_ui!(on_persistence_poll_due, |c| c.poll_persistence());
        wire_ui!(on_toast_expired, |c| c.toast_expired());
        wire!(on_columns_changed, |c, _count| c.refresh());
        wire!(on_query_edited, |c, query| c.search_edited(&query));
        wire!(on_smart_view_picked, |c, index| c.smart_view(index as usize));
        wire!(on_saved_applied, |c, name| c.apply_saved(&name));
        wire!(on_saved_deleted, |c, name| c.delete_saved(&name));
        wire!(on_filter_color_toggled, |c, index| c.change_filters(|f| f.toggle_color(index as usize)));
        wire!(on_filter_label_toggled, |c, name| c.change_filters(|f| f.toggle_label(&name)));
        wire!(on_filter_label_match_toggled, |c| c.change_filters(|f| {
            f.label_match = if f.label_match == LabelMatch::All { LabelMatch::Any } else { LabelMatch::All }
        }));
        wire!(on_filter_flag_toggled, |c, index| c.change_filters(|f| {
            if let Some(flag) = NoteFlag::ALL.get(index as usize) {
                f.toggle_flag(*flag);
            }
        }));
        wire!(on_filter_date_field_picked, |c, index| c.change_filters(|f| {
            if let Some(field) = DateField::ALL.get(index as usize) {
                f.date_field = *field;
            }
        }));
        wire!(on_filter_preset_picked, |c, index| c.pick_preset(index as usize));
        wire!(on_filters_cleared, |c| c.clear_filters());
        wire!(on_filter_name_edited, |c, name| c.filter_name_edited(&name));
        wire!(on_filter_saved, |c, name| c.save_filter(&name));
        wire!(on_sync_requested, |c| c.sync_now());
        wire!(on_sign_out_requested, |c| c.ask_sign_out());
        wire!(on_reupload_after_wipe_requested, |c| c.reupload_after_wipe());
        wire!(on_delete_cloud_data_requested, |c| c.ask_delete_cloud_data());
        wire!(on_backup_export_json_requested, |c| c.export_json_backup());
        wire!(on_backup_export_bundle_requested, |c| c.export_bundle_backup());
        wire!(on_backup_import_requested, |c| c.pick_backup_to_import());
        wire!(on_signin_opened, |c| c.open_sign_in());
        wire!(on_signin_send, |c| c.send_code(false));
        wire!(on_signin_resend, |c| c.send_code(true));
        wire!(on_signin_verify, |c| c.verify_code());
        wire_ui!(on_signin_change_email, |c| c.change_email());
        wire_ui!(on_signin_cancelled, |c| c.cancel_sign_in());
        wire!(on_review_opened, |c| c.open_review());
        wire!(on_review_keep_original, |c| c.review_keep_original());
        wire!(on_review_keep_copy, |c| c.review_keep_copy());
        wire!(on_review_keep_both, |c| c.review_keep_both());
        wire!(on_settings_requested, |c| c.open_settings());
        wire_ui!(on_theme_picked, |c, mode| c.pick_theme(mode));
        wire_ui!(on_accent_picked, |c, accent| c.pick_accent(accent));
        wire_ui!(on_amoled_toggled, |c| c.toggle_amoled());
        wire_ui!(on_sidebar_toggled, |c| c.toggle_sidebar());
        wire_ui!(on_sort_picked, |c, sort| c.pick_sort(sort));
        wire_ui!(on_density_picked, |c, density| c.pick_density(density));
        wire!(on_diagnostics_requested, |c| c.open_diagnostics());
        wire_ui!(on_diagnostics_copied, |c| c.show_toast("Diagnostics copied to clipboard", None, None));
        wire!(on_diagnostics_export_requested, |c| c.export_diagnostics());
        wire!(on_delete_account_opened, |c| c.open_delete_account());
        wire!(on_delete_account_confirmed, |c| c.delete_account_confirmed());
        wire!(on_sync_due, |c| c.sync_now());
        wire_ui!(on_resend_tick, |c| c.resend_tick());
        wire!(on_image_add_requested, |c| c.pick_image());
        // Looks at the editor at once and waits for the notes itself.
        wire_ui!(on_image_paste_requested, |c| c.paste_clipboard_image(true));
        wire!(on_copy_note_text_requested, |c| c.copy_open_note_text());
        {
            let weak = Rc::downgrade(&controller);
            ui.on_try_ctrl_v_image_paste(move || weak.upgrade().is_some_and(|c| c.try_ctrl_v_image_paste()));
        }
        wire!(on_picture_opened, |c, index| c.open_picture(index.max(0) as usize));
        wire_ui!(on_picture_positioned, |c, id, cursor| c.set_picture_position(&id, Some(cursor)));
        wire_ui!(on_picture_unpositioned, |c, id| c.set_picture_position(&id, None));
        wire!(on_viewer_moved, |c, step| c.move_viewer(step));
        wire!(on_picture_remove_requested, |c| c.ask_remove_picture());
        wire!(on_open_reminder, |c| c.open_reminder());
        wire!(on_reminder_preset, |c, index| c.reminder_preset(index as usize));
        wire!(on_reminder_save, |c| c.save_reminder_input());
        wire!(on_reminder_remove, |c| c.remove_reminder());
        wire_ui!(on_reminder_cancel, |c| c.cancel_reminder_dialog());
        wire!(on_reminder_due, |c| c.deliver_due_reminders());
        wire!(on_window_ready, |c| c.start_reminders());
        {
            // Never deferred: this is how a worker's result comes back.
            let weak = Rc::downgrade(&controller);
            ui.on_background_done(move || {
                if let Some(c) = weak.upgrade() {
                    c.background_done();
                }
            });
        }
        {
            let weak = Rc::downgrade(&controller);
            ui.window().on_close_requested(move || {
                if let Some(c) = weak.upgrade() {
                    return c.on_window_close_requested();
                }
                slint::CloseRequestResponse::HideWindow
            });
        }
        if mode == Mode::Threads {
            // Turning a contrast theme on or off, switching between them, or moving the text-size slider
            // takes effect within two seconds without a restart.
            let weak = controller.ui.clone();
            controller.contrast_timer.start(TimerMode::Repeated, Duration::from_secs(2), move || {
                if let Some(ui) = weak.upgrade() {
                    apply_contrast(&ui, crate::contrast::current());
                    apply_text_scale(&ui, crate::text_scale::current());
                }
            });
        }
        if mode == Mode::Threads {
            let weak = controller.ui.clone();
            controller.reminder_heartbeat.start(TimerMode::Repeated, Duration::from_secs(60), move || {
                if let Some(ui) = weak.upgrade() {
                    ui.invoke_reminder_due();
                }
            });
        }

        controller.refresh();
        controller.start_account();
        controller
    }

    pub fn set_tray_available(&self, available: bool) {
        self.tray_available.set(available);
    }

    fn on_window_close_requested(&self) -> slint::CloseRequestResponse {
        // Persist open draft edits cleanly before closing or minimizing to tray.
        if !self.save_now() {
            return slint::CloseRequestResponse::KeepWindowShown;
        }
        self.remember_window_geometry();
        if !self.tray_available.get() || self.jobs.holds_notes() || !self.svc().has_pending_reminders(now_millis()) {
            if !self.jobs.holds_notes() && !self.flush_for_exit() {
                return slint::CloseRequestResponse::KeepWindowShown;
            }
            self.cleanup_notifications();
            let _ = slint::quit_event_loop();
            return slint::CloseRequestResponse::HideWindow;
        }
        #[cfg(windows)]
        if !self.tray_explained.replace(true)
            && let Some(ui) = self.ui()
        {
            self.replace_active_notice(crate::win_notify::show_notice_for_window(
                &ui,
                "Notelikeus",
                "Notelikeus is still running in the tray for scheduled reminders.",
            ));
        }
        slint::CloseRequestResponse::HideWindow
    }

    /// Keeps where the window is for the next launch (UX27-28). Maximised, the window's own rectangle is
    /// the screen's, so the last restored rectangle is kept under the flag.
    fn remember_window_geometry(&self) {
        let Some(ui) = self.ui() else { return };
        let window = ui.window();
        if window.is_minimized() {
            return;
        }
        let previous = self.settings.borrow().window;
        let (position, size) = (window.position(), window.size());
        let restored = crate::settings::WindowGeometry {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: false,
        };
        let geometry = match (window.is_maximized(), previous) {
            (true, Some(previous)) => crate::settings::WindowGeometry { maximized: true, ..previous },
            (true, None) => crate::settings::WindowGeometry { maximized: true, ..restored },
            (false, _) => restored,
        };
        if geometry.width == 0 || geometry.height == 0 || previous == Some(geometry) {
            return;
        }
        self.settings.borrow_mut().window = Some(geometry);
        self.save_current_settings();
    }

    fn save_current_settings(&self) {
        let current = self.settings.borrow().clone();
        if let Err(message) = crate::settings::save_settings(&self.data_dir, &current) {
            self.show_toast(&message, None, None);
        }
    }

    /// The notes. Never called while a worker holds them (the `wire!` queue sees to that), so on the
    /// window's thread this does not wait.
    fn svc(&self) -> MutexGuard<'_, NotesService> {
        self.service.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn ui(&self) -> Option<AppWindow> {
        self.ui.upgrade()
    }

    /// Opens Settings after saving any words currently in the editor.
    pub fn open_settings(&self) {
        if !self.save_now() {
            return;
        }
        let Some(ui) = self.ui() else { return };
        ui.set_can_delete_account(self.svc().can_delete_account());
        ui.set_deleting_account(false);
        ui.set_settings_open(true);
    }

    /// Applies a theme choice immediately and remembers it for the next launch.
    pub fn pick_theme(&self, mode: i32) {
        let mode = mode.clamp(crate::settings::THEME_SYSTEM, crate::settings::THEME_DARK);
        let Some(ui) = self.ui() else { return };
        ui.set_theme_mode(mode);
        crate::sync_window_chrome(&ui);
        self.settings.borrow_mut().theme_mode = mode;
        self.save_current_settings();
    }

    pub fn pick_accent(&self, accent: i32) {
        let accent = accent.clamp(crate::settings::ACCENT_NEUTRAL, crate::settings::ACCENT_GREEN);
        let Some(ui) = self.ui() else { return };
        ui.set_theme_accent(accent);
        crate::sync_window_chrome(&ui);
        self.settings.borrow_mut().accent = accent;
        self.save_current_settings();
    }

    pub fn toggle_amoled(&self) {
        let Some(ui) = self.ui() else { return };
        let next = !self.settings.borrow().amoled;
        ui.set_theme_amoled(next);
        crate::sync_window_chrome(&ui);
        self.settings.borrow_mut().amoled = next;
        self.save_current_settings();
    }

    pub fn toggle_sidebar(&self) {
        let Some(ui) = self.ui() else { return };
        let next = !self.settings.borrow().sidebar_collapsed;
        ui.set_sidebar_collapsed(next);
        self.settings.borrow_mut().sidebar_collapsed = next;
        self.save_current_settings();
    }

    pub fn pick_sort(&self, sort: i32) {
        let sort = sort.clamp(crate::settings::SORT_MANUAL, crate::settings::SORT_OLDEST);
        let Some(ui) = self.ui() else { return };
        ui.set_sort_order(sort);
        self.settings.borrow_mut().sort_order = sort;
        self.save_current_settings();
        self.grid_limit.set(GRID_PAGE);
        if self.jobs.holds_notes() {
            self.jobs.defer(Box::new(|c| c.refresh()));
        } else {
            self.refresh();
        }
    }

    pub fn pick_density(&self, density: i32) {
        let density = density.clamp(crate::settings::DENSITY_GRID, crate::settings::DENSITY_COMPACT);
        let Some(ui) = self.ui() else { return };
        ui.set_view_density(density);
        self.settings.borrow_mut().view_density = density;
        self.save_current_settings();
        if self.jobs.holds_notes() {
            self.jobs.defer(Box::new(|c| c.refresh()));
        } else {
            self.refresh();
        }
    }

    pub fn open_diagnostics(&self) {
        let Some(ui) = self.ui() else { return };
        match self.svc().diagnostics_json() {
            Ok(report) => {
                ui.set_diagnostics_report(report.into());
                ui.set_diagnostics_open(true);
            }
            Err(error) => self.show_toast(&error, None, None),
        }
    }

    pub fn export_diagnostics(&self) {
        let Some(ui) = self.ui() else { return };
        let filename = format!("Notelikeus-diagnostics-{}.json", chrono::Local::now().format("%Y-%m-%d"));
        let handle = ui.window().window_handle();
        let Some(path) = rfd::FileDialog::new()
            .set_title("Export diagnostics")
            .set_file_name(filename)
            .add_filter("JSON report", &["json"])
            .set_parent(&handle)
            .save_file()
        else {
            return;
        };
        let report = match self.svc().diagnostics_json() {
            Ok(report) => report,
            Err(error) => return self.show_toast(&error, None, None),
        };
        match std::fs::write(path, report) {
            Ok(()) => self.show_toast("Diagnostics report saved", None, None),
            Err(error) => self.show_toast(&format!("Couldn't save diagnostics: {error}"), None, None),
        }
    }

    pub fn open_delete_account(&self) {
        let Some(ui) = self.ui() else { return };
        if !self.svc().can_delete_account() {
            self.show_toast("Account deletion isn't available in this build.", None, None);
            return;
        }
        ui.set_delete_account_confirmation("".into());
        ui.set_deleting_account(false);
        ui.set_delete_account_open(true);
    }

    pub fn delete_account_confirmed(&self) {
        let Some(ui) = self.ui() else { return };
        if ui.get_delete_account_confirmation().as_str() != "DELETE" || !self.svc().can_delete_account() {
            return;
        }
        if !self.save_now() {
            return;
        }
        ui.set_deleting_account(true);
        self.with_notes_in_background(
            |service| service.delete_account(),
            |controller, result| {
                controller.delete_account_finished(result);
            },
        );
    }

    fn delete_account_finished(&self, result: Result<notelikeus_app::DeleteAccountReport, String>) {
        let Some(ui) = self.ui() else { return };
        ui.set_deleting_account(false);
        match result {
            Ok(report) => {
                self.account.reset_after_deletion();
                self.pictures.clear();
                self.reset_reminders();
                ui.set_delete_account_open(false);
                ui.set_delete_account_confirmation("".into());
                ui.set_settings_open(false);
                self.close_sheet();
                self.show_account();
                if let Some(warning) = report.warning {
                    self.show_toast(&warning, None, None);
                } else {
                    self.show_toast("Account deleted. Guest notes remain on this device.", None, None);
                }
            }
            Err(message) if message.to_ascii_lowercase().contains("sign in again") => {
                ui.set_delete_account_open(false);
                ui.set_delete_account_confirmation("".into());
                ui.set_settings_open(false);
                self.show_toast(&message, None, None);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    fn editing_id(&self) -> Option<String> {
        self.state.borrow().editing.as_ref().and_then(|e| e.id.clone())
    }

    fn card(
        &self,
        note: &NoteView,
        now: &chrono::DateTime<chrono::Local>,
        now_ms: i64,
        can_move_up: bool,
        can_move_down: bool,
    ) -> NoteCard {
        let labels = sorted_labels(&note.labels);
        let items = sorted_items(&note.checklist);
        let cover = note.images.first().map(|image| self.picture(&note.id, image));
        let title = view::card_title(&note.title);
        let preview = if note.checklist.is_empty() { view::preview(&note.content) } else { String::new() };
        NoteCard {
            id: note.id.as_str().into(),
            has_cover: cover.is_some(),
            cover: cover.unwrap_or_default(),
            more_images: note.images.len().saturating_sub(1) as i32,
            title_rtl: view::text_is_rtl(&title),
            title: title.as_str().into(),
            preview_rtl: view::text_is_rtl(&preview),
            preview: preview.as_str().into(),
            time: view::card_time(note.timestamp, now).into(),
            reminder: note.reminder_timestamp.map_or_else(String::new, reminder_card_time).into(),
            reminder_overdue: view::is_overdue(note.reminder_timestamp, now_ms),
            pinned: note.is_pinned,
            has_color: note.color != 0,
            color_light: argb(palette::for_theme(note.color, false)),
            color_dark: argb(palette::for_theme(note.color, true)),
            labels: model(labels.iter().take(CARD_LABELS).map(|l| SharedString::from(l.as_str())).collect()),
            more_labels: labels.len().saturating_sub(CARD_LABELS) as i32,
            checklist: model(
                items
                    .iter()
                    .take(CARD_ITEMS)
                    .map(|i| ChecklistLine {
                        text: i.text.as_str().into(),
                        checked: i.is_checked,
                        rtl: view::text_is_rtl(&i.text),
                    })
                    .collect(),
            ),
            more_items: items.len().saturating_sub(CARD_ITEMS) as i32,
            selected: self.state.borrow().selected_ids.contains(&note.id),
            can_move_up,
            can_move_down,
        }
    }

    /// Rebuilds everything the filters decide: the grid (laid out in as many columns as fit), the notices,
    /// the sidebar's counts, views and saved filters, and the Filters sheet's choices.
    pub fn refresh(&self) {
        // A picture can arrive while the grid is built (at once, when jobs run inline): build again
        // after, rather than inside, this build.
        if self.refreshing.replace(true) {
            self.mark_pictures_dirty();
            return;
        }
        loop {
            self.build_grid();
            if !self.take_pictures_dirty() {
                break;
            }
        }
        self.refreshing.set(false);
        // The build replaced every card; the one that had the focus gets it back (UX27-27).
        if let Some(ui) = self.ui() {
            ui.invoke_restore_card_focus();
        }
    }

    fn build_grid(&self) {
        let Some(ui) = self.ui() else { return };
        let filters = self.state.borrow().filters.clone();
        let (sort, density) = {
            let s = self.settings.borrow();
            (s.to_sort_order(), s.view_density)
        };
        let now = now_millis();
        let service = self.svc();
        let counts = service.counts();
        let found = service.search_sorted(&filters, sort, now);
        let view_counts = service.smart_view_counts(now);
        let saved = service.saved_filters().to_vec();
        let labels = service.label_names();
        drop(service);
        self.reconcile_reminders();

        ui.set_count_notes(counts.notes as i32);
        ui.set_count_archive(counts.archive as i32);
        ui.set_count_trash(counts.trash as i32);
        let local_now = chrono::Local::now();
        let shown = found.notes.len();
        // Reconcile selection against notes still visible in the current scope/filter and update
        // bulk toolbar state before constructing cards so card.selected reflects current state.
        {
            let visible_set: HashSet<&str> = found.notes.iter().map(|n| n.id.as_str()).collect();
            let mut st = self.state.borrow_mut();
            st.visible_ids = found.notes.iter().map(|n| n.id.clone()).collect();
            if ui.get_options_open() && st.editing.is_none() {
                // Notes that a change in the open sheet brought back into the grid are selected again.
                let sheet_ids = st.sheet_ids.clone();
                st.selected_ids.extend(sheet_ids);
            }
            st.selected_ids.retain(|id| visible_set.contains(id.as_str()));
        }
        self.sync_selection_ui(&ui, &found.notes);
        let cols = if density == crate::settings::DENSITY_LIST { 1 } else { ui.get_column_count().max(1) as usize };
        // Manual Move up / Move down is enabled only in unfiltered Notes view under Manual sort
        // while multi-select is inactive, preventing surprising hidden-note reorders.
        let manual_reorder_active = sort == notelikeus_app::SortOrder::Manual
            && filters.scope == NoteScope::Active
            && !filters.has_active()
            && self.state.borrow().selected_ids.is_empty();
        let make_cols = |notes: Vec<NoteView>| -> Vec<CardColumn> {
            let mut move_bounds: std::collections::HashMap<String, (bool, bool)> = std::collections::HashMap::new();
            if manual_reorder_active && notes.len() > 1 {
                for (i, n) in notes.iter().enumerate() {
                    move_bounds.insert(n.id.clone(), (i > 0, i + 1 < notes.len()));
                }
            }
            view::masonry(notes, cols, view::card_height)
                .into_iter()
                .map(|column| CardColumn {
                    cards: model(
                        column
                            .iter()
                            .map(|n| {
                                let (up, down) = move_bounds.get(&n.id).copied().unwrap_or((false, false));
                                self.card(n, &local_now, now, up, down)
                            })
                            .collect(),
                    ),
                })
                .collect()
        };
        // Only the first pages are built (see `grid_limit`). Pinned notes come first in the grid, so the
        // limit takes them first; masonry places cards in order, so a longer page never moves a card
        // that was already on screen.
        let limit = self.grid_limit.get().max(GRID_PAGE);
        let mut notes = found.notes;
        if filters.scope == NoteScope::Active {
            notes.sort_by_key(|n| !n.is_pinned);
        }
        let more = notes.len().saturating_sub(limit);
        notes.truncate(limit);
        ui.set_more_notes(more as i32);
        let found_notes = notes;
        // Only the pictures the grid and the open editor show keep their pixels (PERF-02).
        let mut keep: HashSet<String> =
            found_notes.iter().filter_map(|n| n.images.first().map(|image| image.id.clone())).collect();
        if let Some(open) = self.editing_id().and_then(|id| self.svc().note(&id)) {
            keep.extend(open.images.iter().map(|image| image.id.clone()));
        }
        self.pictures.keep_thumbnails(&keep);
        if filters.scope == NoteScope::Active {
            let (pinned, others): (Vec<_>, Vec<_>) = found_notes.into_iter().partition(|n| n.is_pinned);
            let has_pinned = !pinned.is_empty();
            let has_other = !others.is_empty();
            ui.set_has_pinned_section(has_pinned);
            ui.set_has_other_section(has_other);
            ui.set_pinned_columns(model(if has_pinned { make_cols(pinned) } else { Vec::new() }));
            ui.set_columns(model(if has_other { make_cols(others) } else { Vec::new() }));
        } else {
            let has_other = !found_notes.is_empty();
            ui.set_has_pinned_section(false);
            ui.set_has_other_section(has_other);
            ui.set_pinned_columns(model(Vec::new()));
            ui.set_columns(model(if has_other { make_cols(found_notes) } else { Vec::new() }));
        }
        ui.set_note_count(shown as i32);
        ui.set_searching(filters.has_active());
        ui.set_notice_ignored(if found.unknown.is_empty() {
            SharedString::new()
        } else {
            format!("Ignored: {}", found.unknown.join(", ")).into()
        });
        ui.set_notice_fuzzy(if found.is_fuzzy {
            format!("No exact match for “{}” — showing near matches", found.search_text).into()
        } else {
            SharedString::new()
        });

        // The sidebar: which row is what is on screen.
        let current_view = query::active_smart_view(&filters);
        let current_saved = query::current_saved(&saved, &filters).map(|f| f.name.clone());
        ui.set_library_current(current_view.is_none() && current_saved.is_none());
        ui.set_smart_views(model(
            SMART_VIEWS
                .iter()
                .enumerate()
                .map(|(i, v)| SidebarRow {
                    label: v.label.into(),
                    count: view_counts[i] as i32,
                    current: current_view == Some(i),
                })
                .collect(),
        ));
        ui.set_saved_filters(model(
            saved
                .iter()
                .map(|f| SidebarRow {
                    label: f.name.as_str().into(),
                    count: 0,
                    current: current_saved.as_deref() == Some(f.name.as_str()),
                })
                .collect(),
        ));

        // The Filters sheet.
        let days = LocalDays::at(now);
        ui.set_filters_active(filters.has_active());
        ui.set_filter_count(filters.sheet_count() as i32);
        ui.set_filter_colors(model((0..palette::NOTE_COLORS.len()).map(|i| filters.colors.contains(&i)).collect()));
        ui.set_filter_label_rows(model(chip_rows(labels.iter().map(|l| (l.clone(), filters.has_label(l))).collect())));
        ui.set_filter_label_count(filters.label_names.len() as i32);
        ui.set_filter_label_all(filters.label_match == LabelMatch::All);
        ui.set_filter_flag_rows(model(chip_rows(
            NoteFlag::ALL.iter().map(|f| (f.label().to_string(), filters.flags.contains(f))).collect(),
        )));
        ui.set_filter_date_fields(model(
            DateField::ALL
                .iter()
                .enumerate()
                .map(|(i, f)| Choice { text: f.label().into(), on: filters.date_field == *f, index: i as i32 })
                .collect(),
        ));
        let preset = DatePreset::of(filters.date_range, &days);
        ui.set_filter_presets(model(
            DatePreset::ALL
                .iter()
                .enumerate()
                .map(|(i, p)| Choice { text: p.label().into(), on: preset == Some(*p), index: i as i32 })
                .collect(),
        ));
        self.after_change();
    }

    /// Puts `filters` on screen: the sidebar's view and the search box follow them.
    fn set_filters(&self, filters: Filters) {
        if let Some(ui) = self.ui() {
            ui.set_view(view_of_scope(filters.scope));
            if ui.get_query().as_str() != filters.search {
                ui.set_query(filters.search.as_str().into());
            }
        }
        self.state.borrow_mut().filters = filters;
        self.grid_limit.set(GRID_PAGE);
        self.refresh();
    }

    /// The next page of cards, when the grid is scrolled near its end or "Show more notes" is chosen.
    pub fn show_more_notes(&self) {
        let Some(ui) = self.ui() else { return };
        if ui.get_more_notes() <= 0 {
            return;
        }
        self.grid_limit.set(self.grid_limit.get().saturating_add(GRID_PAGE));
        self.refresh();
    }

    fn change_filters(&self, change: impl FnOnce(&mut Filters)) {
        let mut filters = self.state.borrow().filters.clone();
        change(&mut filters);
        self.set_filters(filters);
    }

    /// Notes, Archive or Trash, keeping the other filters as the web app does; leaving a smart view leaves
    /// its search behind too.
    pub fn select_view(&self, view: View) {
        self.change_filters(|f| {
            if query::active_smart_view(f).is_some() {
                f.search.clear();
            }
            f.scope = scope_of(view);
        });
    }

    pub fn search_edited(&self, text: &str) {
        self.change_filters(|f| f.search = text.to_string());
    }

    /// A smart view is a destination, not a refinement: it replaces the other filters.
    pub fn smart_view(&self, index: usize) {
        let Some(view) = SMART_VIEWS.get(index) else { return };
        self.change_filters(|f| *f = view.filters(f));
    }

    pub fn apply_saved(&self, name: &str) {
        let saved = self.svc().saved_filters().iter().find(|f| f.name == name).cloned();
        if let Some(saved) = saved {
            self.set_filters(saved.filters);
        }
    }

    pub fn delete_saved(&self, name: &str) {
        let deleted = self.svc().delete_saved_filter(name);
        match deleted {
            Ok(()) => self.show_toast(&format!("Deleted saved filter “{name}”"), None, None),
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
    }

    pub fn pick_preset(&self, index: usize) {
        let Some(preset) = DatePreset::ALL.get(index).copied() else { return };
        let range = preset.range(&LocalDays::at(now_millis()));
        self.change_filters(|f| f.date_range = range);
    }

    pub fn clear_filters(&self) {
        self.change_filters(|f| *f = f.cleared());
    }

    /// What saving under `name` will do, said before it is done.
    pub fn filter_name_edited(&self, name: &str) {
        let Some(ui) = self.ui() else { return };
        let service = self.svc();
        let saved = service.saved_filters();
        let hint = match query::find_saved(saved, name) {
            Some(existing) if !name.trim().is_empty() => {
                format!("Replaces the filter already saved as “{}”", existing.name)
            }
            _ if saved.len() >= query::SAVED_FILTER_MAX => {
                format!("{} saved already. Saving replaces the oldest.", saved.len())
            }
            _ => String::new(),
        };
        ui.set_filter_name_hint(hint.into());
    }

    pub fn save_filter(&self, name: &str) {
        let Some(ui) = self.ui() else { return };
        let filters = self.state.borrow().filters.clone();
        let saved = self.svc().save_filter(name, &filters);
        match saved {
            Ok(()) => {
                ui.set_naming(false);
                ui.set_filter_name("".into());
                self.show_toast(&format!("Saved “{}”", name.trim()), None, None);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
    }

    fn saved_footer(timestamp: i64) -> SharedString {
        format!("Saved on this device · {}", view::card_time(timestamp, &chrono::Local::now())).into()
    }

    /// Shows the editor's colour, labels, checklist and flags for `note` (everything but the title and
    /// body text, which [`Controller::show_editor`] sets once so typing is never overwritten).
    fn show_note_details(&self, ui: &AppWindow, note: &NoteView) {
        ui.set_editor_mode(view_of(note));
        ui.set_editor_pinned(note.is_pinned);
        ui.set_editor_reminder_set(note.reminder_timestamp.is_some());
        ui.set_reminder_set(note.reminder_timestamp.is_some());
        ui.set_editor_has_color(note.color != 0);
        ui.set_editor_color_light(argb(palette::for_theme(note.color, false)));
        ui.set_editor_color_dark(argb(palette::for_theme(note.color, true)));
        ui.set_editor_color_index(palette::index_of(note.color).map_or(-1, |i| i as i32));
        ui.set_editor_labels(model(
            sorted_labels(&note.labels).iter().map(|l| SharedString::from(l.as_str())).collect(),
        ));
        ui.set_editor_footer(Self::saved_footer(note.timestamp));
        ui.set_editor_conflict(notelikeus_core::conflict::is_conflicted_copy_title(&note.title));
        self.show_pictures(ui, note);
    }

    fn show_rows(&self, ui: &AppWindow, focus: Option<i64>) {
        let state = self.state.borrow();
        let Some(editing) = state.editing.as_ref() else { return };
        ui.set_editor_is_checklist(editing.is_checklist);
        ui.set_editor_rows(model(
            sorted_items(&editing.checklist)
                .iter()
                .map(|i| EditRow {
                    position: i.position as i32,
                    text: i.text.as_str().into(),
                    checked: i.is_checked,
                    focus: focus == Some(i.position),
                })
                .collect(),
        ));
        drop(state);
        self.show_stats(ui);
    }

    /// Keeps the editor's title and body alignment in step with their text. Slint 1.19 has no
    /// content-based direction, so the window is told whether each field reads right to left.
    fn sync_editor_direction(&self, ui: &AppWindow) {
        ui.set_editor_title_rtl(view::text_is_rtl(ui.get_editor_title().as_str()));
        ui.set_editor_body_rtl(view::text_is_rtl(ui.get_editor_body().as_str()));
    }

    /// The status line's count: words in a text note, ticked items in a checklist.
    fn show_stats(&self, ui: &AppWindow) {
        let checklist = self
            .state
            .borrow()
            .editing
            .as_ref()
            .filter(|e| e.is_checklist)
            .map(|e| (e.checklist.iter().filter(|i| i.is_checked).count(), e.checklist.len()));
        ui.set_editor_stats(view::note_stats(ui.get_editor_body().as_str(), checklist).into());
    }

    fn byte_to_char_idx(text: &str, byte_idx: i32) -> usize {
        let mut boundary = (byte_idx.max(0) as usize).min(text.len());
        while boundary > 0 && !text.is_char_boundary(boundary) {
            boundary -= 1;
        }
        text[..boundary].chars().count()
    }

    fn char_to_byte_offset(text: &str, char_idx: usize) -> i32 {
        text.char_indices().nth(char_idx).map_or(text.len(), |(byte_idx, _)| byte_idx) as i32
    }

    fn apply_body_selection(&self, ui: &AppWindow, text: &str, start_char: usize, end_char: usize) {
        ui.set_editor_body_sel_anchor(Self::char_to_byte_offset(text, start_char));
        ui.set_editor_body_sel_focus(Self::char_to_byte_offset(text, end_char));
        ui.set_editor_body_sel_seq(ui.get_editor_body_sel_seq().wrapping_add(1));
    }

    pub fn format_markdown(
        &self,
        anchor_byte: i32,
        focus_byte: i32,
        transform: fn(&str, usize, usize) -> (String, usize, usize),
    ) {
        let Some(ui) = self.ui() else { return };
        if ui.get_editor_mode() == View::Trash || ui.get_editor_is_checklist() {
            return;
        }
        let body = ui.get_editor_body().to_string();
        let start_char = Self::byte_to_char_idx(&body, anchor_byte);
        let end_char = Self::byte_to_char_idx(&body, focus_byte);
        let (updated, new_start, new_end) = transform(&body, start_char, end_char);
        ui.set_editor_body(updated.as_str().into());
        self.apply_body_selection(&ui, &updated, new_start, new_end);
        self.edited();
    }

    pub fn open_link_dialog(&self, anchor_byte: i32, focus_byte: i32) {
        let Some(ui) = self.ui() else { return };
        if ui.get_editor_mode() == View::Trash || ui.get_editor_is_checklist() {
            return;
        }
        let body = ui.get_editor_body().to_string();
        let a = Self::byte_to_char_idx(&body, anchor_byte);
        let b = Self::byte_to_char_idx(&body, focus_byte);
        let (start, end) = (a.min(b), a.max(b));
        self.state.borrow_mut().link_selection = Some((start, end));
        let selected: String = body.chars().skip(start).take(end - start).collect();
        ui.set_link_label_text(selected.trim().into());
        ui.set_link_url_text("".into());
        ui.set_link_error("".into());
        ui.set_link_dialog_open(true);
    }

    pub fn insert_link_submitted(&self) {
        let Some(ui) = self.ui() else { return };
        if ui.get_editor_mode() == View::Trash || ui.get_editor_is_checklist() {
            return;
        }
        let body = ui.get_editor_body().to_string();
        let (start, end) = self.state.borrow().link_selection.unwrap_or_else(|| {
            let len = body.chars().count();
            (len, len)
        });
        let label = ui.get_link_label_text().to_string();
        let url = ui.get_link_url_text().to_string();
        match view::insert_link(&body, start, end, &label, &url) {
            Ok((updated, caret_start, caret_end)) => {
                self.state.borrow_mut().link_selection = None;
                ui.set_link_error("".into());
                ui.set_link_dialog_open(false);
                ui.set_editor_body(updated.as_str().into());
                self.apply_body_selection(&ui, &updated, caret_start, caret_end);
                self.edited();
            }
            Err(message) => {
                ui.set_link_error(message.into());
            }
        }
    }

    fn show_editor(&self, ui: &AppWindow, note: Option<&NoteView>) {
        self.editor_dirty_hint.set(false);
        self.state.borrow_mut().link_selection = None;
        ui.set_editor_title(note.map(|n| n.title.as_str()).unwrap_or_default().into());
        ui.set_editor_body(note.map(|n| n.content.as_str()).unwrap_or_default().into());
        self.sync_editor_direction(ui);
        ui.set_editor_saved_once(note.is_some());
        match note {
            Some(n) => self.show_note_details(ui, n),
            None => {
                ui.set_editor_mode(View::Notes);
                ui.set_editor_pinned(false);
                ui.set_editor_reminder_set(false);
                ui.set_reminder_set(false);
                ui.set_editor_has_color(false);
                ui.set_editor_color_index(0);
                ui.set_editor_labels(model(Vec::new()));
                ui.set_editor_pictures(model(Vec::new()));
                ui.set_editor_unplaced_pictures(model(Vec::new()));
                ui.set_editor_picture_body("".into());
                ui.set_editor_conflict(false);
                ui.set_editor_footer("Not saved yet".into());
            }
        }
        self.show_rows(ui, None);
        ui.set_editor_menu_open(false);
        ui.set_options_open(false);
        ui.set_reminder_open(false);
        ui.set_link_dialog_open(false);
        ui.set_editor_reading(note.is_some_and(|n| n.checklist.is_empty() && !n.content.trim().is_empty()));
        ui.set_editor_open(true);
    }

    pub(super) fn reload_open_note(&self, note: &NoteView) {
        let Some(ui) = self.ui() else { return };
        self.editor_dirty_hint.set(false);
        let is_checklist = !note.checklist.is_empty();
        let base = DraftBase::of(note);
        let same_words = self.state.borrow().editing.as_ref().is_some_and(|e| e.base == base);
        if let Some(editing) = self.state.borrow_mut().editing.as_mut() {
            editing.dirty = false;
            editing.is_checklist = is_checklist;
            editing.checklist = note.checklist.clone();
            editing.base = base;
        }
        self.show_note_details(&ui, note);
        // Every sync reloads the open note. With the same words, rebuilding the rows would only take
        // the focus and caret out of the checklist (UX27-27).
        if !same_words {
            ui.set_editor_title(note.title.as_str().into());
            ui.set_editor_body(note.content.as_str().into());
            self.sync_editor_direction(&ui);
            self.show_rows(&ui, None);
        }
    }

    pub fn new_note(&self) {
        if !self.save_before_leaving_editor() {
            return;
        }
        let Some(ui) = self.ui() else { return };
        if self.state.borrow().filters.scope != NoteScope::Active {
            // A new note lands in Notes, so show it there.
            self.change_filters(|f| f.scope = NoteScope::Active);
        }
        self.bump_editor_session();
        self.state.borrow_mut().editing = Some(Editing::default());
        self.show_editor(&ui, None);
    }

    pub fn open_note(&self, id: &str) {
        if !self.save_before_leaving_editor() {
            return;
        }
        let Some(ui) = self.ui() else { return };
        let Some(note) = self.svc().note(id) else { return };
        self.bump_editor_session();
        self.state.borrow_mut().editing = Some(Editing {
            id: Some(note.id.clone()),
            dirty: false,
            is_checklist: !note.checklist.is_empty(),
            checklist: note.checklist.clone(),
            base: DraftBase::of(&note),
        });
        self.show_editor(&ui, Some(&note));
    }

    /// Typing in the editor: save shortly after the typing stops.
    pub fn edited(&self) {
        self.editor_dirty_hint.set(true);
        if let Some(editing) = self.state.borrow_mut().editing.as_mut() {
            editing.dirty = true;
        }
        if let Some(ui) = self.ui() {
            self.sync_editor_direction(&ui);
            ui.set_editor_footer("Saving…".into());
            self.show_stats(&ui);
        }
        let weak = self.ui.clone();
        // The window owns the controller; reach it back through the window's callback rather than an Rc.
        self.autosave.start(TimerMode::SingleShot, AUTOSAVE_AFTER, move || {
            if let Some(ui) = weak.upgrade() {
                ui.invoke_autosave_due();
            }
        });
    }

    /// Saves what the editor shows, if it changed. A draft becomes a note on its first words (or when
    /// `force`, for a draft turned into a checklist before anything was typed).
    fn save_editor(&self, force: bool) -> Option<NoteView> {
        self.autosave.stop();
        let ui = self.ui()?;
        let (id, dirty, is_checklist, checklist, base) = {
            let state = self.state.borrow();
            let e = state.editing.as_ref()?;
            (e.id.clone(), e.dirty || self.editor_dirty_hint.get(), e.is_checklist, e.checklist.clone(), e.base.clone())
        };
        if !dirty && !force {
            self.editor_dirty_hint.set(false);
            return id.and_then(|id| self.svc().note(&id));
        }
        let title = ui.get_editor_title().to_string();
        let body = if is_checklist { String::new() } else { ui.get_editor_body().to_string() };
        let result = match &id {
            None if !force && title.trim().is_empty() && body.trim().is_empty() => {
                self.editor_dirty_hint.set(false);
                if let Some(e) = self.state.borrow_mut().editing.as_mut() {
                    e.dirty = false;
                }
                ui.set_editor_footer("Not saved yet".into());
                return None;
            }
            None => self.svc().create(&title, &body).map(DraftSaved::Saved),
            Some(id) => {
                let draft = DraftBase { title, content: body, checklist };
                self.svc().save_draft(id, &base, &draft, is_checklist)
            }
        };
        let result = match result {
            Ok(DraftSaved::Saved(saved)) => Ok(saved),
            Ok(DraftSaved::Forked(copy)) => {
                // The note changed on another device while this draft was open: the editor moves onto
                // the copy, which holds these words, and the original keeps the other version.
                ui.set_editor_title(copy.title.as_str().into());
                self.sync_editor_direction(&ui);
                self.show_note_details(&ui, &copy);
                self.show_toast(
                    "This note changed on another device. Your words were saved as a conflicted copy.",
                    None,
                    None,
                );
                Ok(copy)
            }
            Ok(DraftSaved::Gone) => {
                self.editor_dirty_hint.set(false);
                if let Some(e) = self.state.borrow_mut().editing.as_mut() {
                    e.dirty = false;
                }
                self.close_sheet();
                self.show_toast("That note was deleted on another device.", None, None);
                return None;
            }
            Err(message) => Err(message),
        };
        match result {
            Ok(saved) => {
                self.editor_dirty_hint.set(false);
                if let Some(e) = self.state.borrow_mut().editing.as_mut() {
                    e.id = Some(saved.id.clone());
                    e.dirty = false;
                    e.base = DraftBase::of(&saved);
                }
                ui.set_editor_saved_once(true);
                self.show_persisted(&ui, saved.timestamp);
                self.show_pictures(&ui, &saved);
                self.refresh();
                Some(saved)
            }
            Err(message) => {
                ui.set_editor_footer(format!("Not saved: {message}").into());
                self.show_toast(&format!("Not saved: {message}"), None, None);
                None
            }
        }
    }

    /// "Saved" only once the background writer reports the state on disk; until then "Saving…", and
    /// a write failure is shown in the footer and once as a toast (the writer keeps retrying).
    fn show_persisted(&self, ui: &AppWindow, timestamp: i64) {
        self.persist_saved_at.set(Some(timestamp));
        let status = self.svc().persistence();
        self.render_persistence(ui, &status);
        if !status.is_idle() {
            let weak = self.ui.clone();
            self.persist_poll.start(TimerMode::Repeated, PERSIST_POLL, move || {
                if let Some(ui) = weak.upgrade() {
                    ui.invoke_persistence_poll_due();
                }
            });
        }
    }

    fn poll_persistence(&self) {
        // Never wait on the window's thread: a sync worker may hold the notes; try again next tick.
        let Ok(service) = self.service.try_lock() else { return };
        let status = service.persistence();
        drop(service);
        if let Some(ui) = self.ui() {
            self.render_persistence(&ui, &status);
        }
        if status.is_idle() {
            self.persist_poll.stop();
        }
    }

    fn render_persistence(&self, ui: &AppWindow, status: &notelikeus_app::WriterStatus) {
        let editing_clean = !self.editor_is_dirty() && self.state.borrow().editing.is_some();
        if status.is_idle() {
            self.persist_error_shown.replace(None);
            if editing_clean && let Some(at) = self.persist_saved_at.get() {
                ui.set_editor_footer(Self::saved_footer(at));
            }
            return;
        }
        match &status.error {
            Some(error) => {
                if editing_clean {
                    ui.set_editor_footer(format!("Not saved to disk yet: {error} · retrying").into());
                }
                let already = self.persist_error_shown.borrow().as_deref() == Some(error.as_str());
                if !already {
                    self.persist_error_shown.replace(Some(error.clone()));
                    self.show_toast(
                        &format!(
                            "Notelikeus can't write your notes to disk ({error}). It keeps them open and retries."
                        ),
                        None,
                        None,
                    );
                }
            }
            None if editing_clean => ui.set_editor_footer("Saving…".into()),
            None => {}
        }
    }

    /// Before the app exits: waits for every accepted change to reach the disk. False (with a toast)
    /// when it cannot, so the caller keeps the app open rather than lose edits held only in memory.
    pub fn flush_for_exit(&self) -> bool {
        match self.svc().flush_to_disk(EXIT_FLUSH_WAIT) {
            Ok(()) => true,
            Err(error) => {
                self.show_toast(
                    &format!(
                        "{error}. Notelikeus stays open so nothing is lost; check free disk space, then try again."
                    ),
                    None,
                    None,
                );
                false
            }
        }
    }

    /// Saves the editor and, before its words leave the screen, gives the writer a moment to put them
    /// on disk. A write that fails keeps the editor open with its words (as a failed save always has);
    /// a write that is merely slow (a very large library on a slow disk) carries on in the background.
    fn save_before_leaving_editor(&self) -> bool {
        if !self.save_now() {
            return false;
        }
        if self.jobs.holds_notes() {
            return true;
        }
        let mut service = self.svc();
        let wait = if service.persistence().error.is_some() { LEAVE_EDITOR_RETRY_WAIT } else { LEAVE_EDITOR_WAIT };
        if service.save_outstanding(wait).is_ok() {
            return true;
        }
        let Some(error) = service.persistence().error else { return true };
        drop(service);
        if let Some(ui) = self.ui() {
            ui.set_editor_footer(format!("Not saved: {error}").into());
        }
        // Keep the words on screen and the change marked unsaved, so leaving again retries.
        self.editor_dirty_hint.set(true);
        self.show_toast(&format!("Not saved: {error}"), None, None);
        false
    }

    /// The final flush after the event loop ends. Waits for a running sync to let go of the notes.
    pub fn flush_to_disk_blocking(&self) -> Result<(), String> {
        self.svc().flush_to_disk(EXIT_FLUSH_WAIT)
    }

    fn editor_is_dirty(&self) -> bool {
        self.editor_dirty_hint.get() || self.state.borrow().editing.as_ref().is_some_and(|editing| editing.dirty)
    }

    /// False leaves the editor and its draft available so the operation can be retried.
    pub fn save_now(&self) -> bool {
        if !self.editor_is_dirty() {
            return true;
        }
        if self.jobs.holds_notes() {
            self.show_toast("Sync is finishing. Try again in a moment to save this note.", None, None);
            return false;
        }
        self.save_editor(false);
        !self.editor_is_dirty()
    }

    pub fn open_reminder(&self) {
        self.save_now();
        let Some(ui) = self.ui() else { return };
        let Some(id) = self.editing_id() else {
            self.show_toast("Save the note before setting a reminder.", None, None);
            return;
        };
        let Some(note) = self.svc().note(&id) else { return };
        let input = note
            .reminder_timestamp
            .map(reminder_time_input)
            .or_else(|| reminder_preset_time(1).map(reminder_time_input))
            .unwrap_or_default();
        ui.set_reminder_input(input.into());
        ui.set_reminder_error("".into());
        ui.set_reminder_delivery_note(view::reminder_delivery_note(self.tray_available.get()).into());
        ui.set_reminder_open(true);
    }

    pub fn reminder_preset(&self, index: usize) {
        let Some(timestamp) = reminder_preset_time(index) else { return };
        self.set_reminder(timestamp);
    }

    pub fn save_reminder_input(&self) {
        let Some(ui) = self.ui() else { return };
        let input = ui.get_reminder_input().to_string();
        let Ok(local) = chrono::NaiveDateTime::parse_from_str(input.trim(), "%Y-%m-%d %H:%M") else {
            ui.set_reminder_error("Use YYYY-MM-DD HH:MM in your local time.".into());
            return;
        };
        let Some(time) = resolve_local_time(local) else {
            ui.set_reminder_error("That local time could not be resolved.".into());
            return;
        };
        let existing = self
            .editing_id()
            .and_then(|id| self.svc().note(&id))
            .and_then(|note| note.reminder_timestamp)
            .and_then(|timestamp| chrono::Local.timestamp_millis_opt(timestamp).single())
            .filter(|existing| {
                let current = existing.naive_local();
                current.date() == local.date() && current.hour() == local.hour() && current.minute() == local.minute()
            });
        let timestamp = existing.map_or_else(|| time.timestamp_millis(), |existing| existing.timestamp_millis());
        if timestamp <= now_millis() {
            ui.set_reminder_error("Choose a time in the future.".into());
            return;
        }
        self.set_reminder(timestamp);
    }

    fn set_reminder(&self, timestamp: i64) {
        let Some(ui) = self.ui() else { return };
        let Some(id) = self.editing_id() else {
            self.show_toast("Save the note before setting a reminder.", None, None);
            return;
        };
        match self.svc().set_reminder_timestamp(&id, timestamp) {
            Ok(note) => {
                self.show_note_details(&ui, &note);
                ui.set_reminder_open(false);
                self.show_toast(view::reminder_set_message(self.tray_available.get()), None, None);
                self.refresh();
            }
            Err(message) => ui.set_reminder_error(message.into()),
        }
    }

    pub fn remove_reminder(&self) {
        let Some(ui) = self.ui() else { return };
        let Some(id) = self.editing_id() else { return };
        match self.svc().clear_reminder(&id) {
            Ok(note) => {
                self.show_note_details(&ui, &note);
                ui.set_reminder_open(false);
                self.show_toast("Reminder removed.", None, None);
                self.refresh();
            }
            Err(message) => ui.set_reminder_error(message.into()),
        }
    }

    pub fn cancel_reminder_dialog(&self) {
        if let Some(ui) = self.ui() {
            ui.set_reminder_open(false);
        }
    }

    fn reminder_now(&self) -> i64 {
        (self.reminder_clock.borrow())()
    }

    fn arm_reminder_timer(&self, next_timestamp: Option<i64>, now: i64) {
        if self.scheduled_reminder.get() == next_timestamp {
            return;
        }
        self.reminder_timer.stop();
        self.scheduled_reminder.set(next_timestamp);
        let Some(timestamp) = next_timestamp else { return };
        let weak = self.ui.clone();
        self.reminder_timer.start(
            TimerMode::SingleShot,
            Duration::from_millis(timestamp.saturating_sub(now).max(0) as u64),
            move || {
                if let Some(ui) = weak.upgrade() {
                    ui.invoke_reminder_due();
                }
            },
        );
    }

    /// Evaluates active reminders for the current owner, durably persists delivery markers before
    /// dispatching a single generic notification (at-most-once, fail-closed), and arms the timer
    /// for the next upcoming reminder. Safe against re-entrant timer/heartbeat/refresh overlap.
    fn reconcile_reminders(&self) {
        if !self.reminders_started.get() || self.reminder_delivery_in_flight.replace(true) {
            return;
        }
        let now = self.reminder_now();
        let outcome = self.svc().claim_due_reminders(now);
        match outcome {
            Ok(batch) => {
                if let Some((title, body)) = batch.generic_notification() {
                    // Revalidate active owner & account generation immediately before dispatch.
                    let owner_still_current = self.svc().is_reminder_batch_owner_current(&batch);
                    if owner_still_current {
                        let _ = self.show_reminder_notification(title, &body);
                    }
                }
                self.arm_reminder_timer(batch.next_due_at, now);
            }
            Err(_) => {
                // Fail closed on persistence error: do not dispatch an unrecorded notification. The
                // 60-second heartbeat tries again; a timer for a reminder already due would fire at
                // once and keep this thread retrying the save.
                self.arm_reminder_timer(None, now);
            }
        }
        self.reminder_delivery_in_flight.set(false);
    }

    /// Starts delivering reminders, beginning with those missed while the app was closed. A Windows
    /// notification belongs to the native window, which Slint creates only once the event loop runs.
    /// A reminder checked before that would be marked as delivered and never shown.
    fn start_reminders(&self) {
        self.reminders_started.set(true);
        self.deliver_due_reminders();
    }

    fn deliver_due_reminders(&self) {
        self.scheduled_reminder.set(None);
        self.reconcile_reminders();
    }

    pub(super) fn bump_editor_session(&self) -> u64 {
        let next = self.editor_session_id.get().wrapping_add(1);
        self.editor_session_id.set(next);
        next
    }

    pub(super) fn reset_reminders(&self) {
        self.reminder_timer.stop();
        self.scheduled_reminder.set(None);
        self.cleanup_notifications();
        // Never carry selected note identifiers, pending undo state, or in-flight clipboard pastes
        // across account switch, sign-out, or deletion.
        self.bump_editor_session();
        self.in_flight_pastes.borrow_mut().clear();
        self.state.borrow_mut().undo = None;
        self.hide_toast();
        self.clear_selection_state();
    }

    fn clear_selection_state(&self) {
        {
            let mut st = self.state.borrow_mut();
            st.selected_ids.clear();
            st.sheet_ids.clear();
        }
        if let Some(ui) = self.ui() {
            ui.set_selected_count(0);
            ui.set_bulk_can_pin(false);
            ui.set_bulk_has_active(false);
            ui.set_bulk_has_archived(false);
            ui.set_bulk_has_trashed(false);
            if !ui.get_editor_open() {
                ui.set_options_open(false);
            }
        }
    }

    fn sync_selection_ui(&self, ui: &AppWindow, visible_notes: &[NoteView]) {
        let selected_ids = self.state.borrow().selected_ids.clone();
        let count = selected_ids.len();
        if count == 0 {
            ui.set_selected_count(0);
            ui.set_bulk_can_pin(false);
            ui.set_bulk_has_active(false);
            ui.set_bulk_has_archived(false);
            ui.set_bulk_has_trashed(false);
            return;
        }
        let mut can_pin = false;
        let mut has_active = false;
        let mut has_archived = false;
        let mut has_trashed = false;
        for note in visible_notes.iter().filter(|n| selected_ids.contains(&n.id)) {
            if note.is_trashed {
                has_trashed = true;
            } else if note.is_archived {
                has_archived = true;
            } else {
                has_active = true;
                if !note.is_pinned {
                    can_pin = true;
                }
            }
        }
        ui.set_selected_count(count as i32);
        ui.set_bulk_can_pin(can_pin);
        ui.set_bulk_has_active(has_active);
        ui.set_bulk_has_archived(has_archived);
        ui.set_bulk_has_trashed(has_trashed);
    }

    fn selected_id_list(&self) -> Vec<String> {
        self.state.borrow().selected_ids.iter().cloned().collect()
    }

    /// The notes a colour or label choice applies to: those the open sheet was opened for.
    fn bulk_option_ids(&self) -> Vec<String> {
        if self.ui().is_some_and(|ui| ui.get_options_open()) {
            return self.state.borrow().sheet_ids.clone();
        }
        self.selected_id_list()
    }

    /// The notes that decide whether a label is ticked in the bulk sheet. A sync can trash one while the
    /// sheet is open; no choice changes it then, so it must not keep a label from showing as ticked.
    fn bulk_option_notes(service: &NotesService, ids: &[String]) -> Vec<NoteView> {
        ids.iter().filter_map(|id| service.note(id)).filter(|n| !n.is_trashed).collect()
    }

    pub fn toggle_note_selected(&self, id: &str) {
        if id.is_empty() {
            return;
        }
        {
            let mut st = self.state.borrow_mut();
            if !st.selected_ids.remove(id) {
                st.selected_ids.insert(id.to_string());
            }
        }
        self.refresh();
    }

    pub fn select_all_notes(&self) {
        {
            let mut st = self.state.borrow_mut();
            let all: Vec<String> = st.visible_ids.clone();
            st.selected_ids.extend(all);
        }
        self.refresh();
    }

    pub fn clear_selection(&self) {
        let had_selection = !self.state.borrow().selected_ids.is_empty();
        self.clear_selection_state();
        if had_selection {
            self.refresh();
            if let Some(ui) = self.ui() {
                ui.invoke_focus_main();
                ui.invoke_restore_card_focus();
            }
        }
    }

    pub fn bulk_toggle_pin(&self) {
        let ids = self.selected_id_list();
        if ids.is_empty() {
            return;
        }
        let pin = self.ui().is_none_or(|ui| ui.get_bulk_can_pin());
        let result = self.svc().bulk_set_pinned(&ids, pin);
        match result {
            Ok(report) if !report.changed_ids.is_empty() => {
                let n = report.changed_ids.len();
                let verb = if pin { "Pinned" } else { "Unpinned" };
                let label = if n == 1 { format!("{verb} 1 note") } else { format!("{verb} {n} notes") };
                self.show_toast(&label, Some("Undo"), Some(Undo::BulkPin(report.changed_ids, !pin)));
                self.clear_selection_state();
            }
            Ok(_) => self.clear_selection_state(),
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
        if let Some(ui) = self.ui() {
            ui.invoke_focus_main();
        }
    }

    pub fn bulk_toggle_archive(&self) {
        let ids = self.selected_id_list();
        if ids.is_empty() {
            return;
        }
        let archive = self.ui().is_none_or(|ui| ui.get_bulk_has_active());
        let result = self.svc().bulk_set_archived(&ids, archive);
        match result {
            Ok(report) if !report.changed_ids.is_empty() => {
                let n = report.changed_ids.len();
                let verb = if archive { "Archived" } else { "Unarchived" };
                let label = if n == 1 { format!("{verb} 1 note") } else { format!("{verb} {n} notes") };
                let undo = if archive {
                    Undo::BulkUnarchive(report.changed_ids)
                } else {
                    Undo::BulkRearchive(report.changed_ids)
                };
                self.show_toast(&label, Some("Undo"), Some(undo));
                self.clear_selection_state();
            }
            Ok(_) => self.clear_selection_state(),
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
        if let Some(ui) = self.ui() {
            ui.invoke_focus_main();
        }
    }

    pub fn bulk_trash(&self) {
        let ids = self.selected_id_list();
        if ids.is_empty() {
            return;
        }
        let result = self.svc().bulk_move_to_trash(&ids);
        match result {
            Ok(report) if !report.changed_ids.is_empty() => {
                let n = report.changed_ids.len();
                let label =
                    if n == 1 { "Moved 1 note to trash".to_string() } else { format!("Moved {n} notes to trash") };
                self.show_toast(&label, Some("Undo"), Some(Undo::BulkRestore(report.changed_ids)));
                self.clear_selection_state();
            }
            Ok(_) => self.clear_selection_state(),
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
        if let Some(ui) = self.ui() {
            ui.invoke_focus_main();
        }
    }

    pub fn bulk_restore(&self) {
        let ids = self.selected_id_list();
        if ids.is_empty() {
            return;
        }
        let result = self.svc().bulk_restore_from_trash(&ids);
        match result {
            Ok(report) if !report.changed_ids.is_empty() => {
                let n = report.changed_ids.len();
                let label = if n == 1 { "Restored 1 note".to_string() } else { format!("Restored {n} notes") };
                self.show_toast(&label, None, None);
                self.clear_selection_state();
            }
            Ok(_) => self.clear_selection_state(),
            Err(message) => self.show_toast(&message, None, None),
        }
        self.refresh();
        if let Some(ui) = self.ui() {
            ui.invoke_focus_main();
        }
    }

    pub fn open_bulk_options(&self) {
        if self.state.borrow().selected_ids.is_empty() {
            return;
        }
        let Some(ui) = self.ui() else { return };
        let ids = self.selected_id_list();
        self.state.borrow_mut().sheet_ids = ids;
        self.show_label_choices(&ui);
        ui.set_editor_color_index(-1);
        ui.set_new_label("".into());
        ui.set_options_open(true);
    }

    pub fn move_note(&self, id: &str, up: bool) {
        // Reordering is disabled in multi-select, filtered/search views, non-Notes scopes, or non-Manual sort.
        if !self.state.borrow().selected_ids.is_empty() {
            return;
        }
        let sort = self.settings.borrow().to_sort_order();
        let filters = self.state.borrow().filters.clone();
        if sort != notelikeus_app::SortOrder::Manual || filters.scope != NoteScope::Active || filters.has_active() {
            return;
        }
        let result = if up { self.svc().move_note_up(id) } else { self.svc().move_note_down(id) };
        match result {
            Ok(report) if !report.previous_positions.is_empty() => {
                let label = if up { "Moved note up" } else { "Moved note down" };
                self.show_toast(label, Some("Undo"), Some(Undo::RestorePositions(report.previous_positions)));
                self.refresh();
                if let Some(ui) = self.ui() {
                    ui.invoke_focus_card(id.into());
                }
            }
            Ok(_) => {}
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    #[cfg(windows)]
    fn replace_active_notice(&self, next: Option<windows_sys::Win32::Foundation::HWND>) {
        if let Some(prev) = self.active_notify_hwnd.replace(next.map(|h| h as isize)) {
            crate::win_notify::remove(prev as windows_sys::Win32::Foundation::HWND);
        }
    }

    pub fn cleanup_notifications(&self) {
        self.notification_timer.stop();
        #[cfg(windows)]
        if let Some(hwnd) = self.active_notify_hwnd.take() {
            crate::win_notify::remove(hwnd as windows_sys::Win32::Foundation::HWND);
        }
    }

    fn show_reminder_notification(&self, title: &str, body: &str) -> Result<(), String> {
        if let Some(notifier) = self.reminder_notifier.borrow().as_ref().cloned() {
            return notifier(title, body);
        }
        #[cfg(windows)]
        if let Some(ui) = self.ui() {
            if let Some(hwnd) = crate::win_notify::show_notice_for_window(&ui, title, body) {
                self.replace_active_notice(Some(hwnd));
                let hwnd_val = hwnd as isize;
                self.notification_timer.start(TimerMode::SingleShot, Duration::from_secs(20), move || {
                    crate::win_notify::remove(hwnd_val as windows_sys::Win32::Foundation::HWND);
                });
                return Ok(());
            }
            return Err("Windows notification icon could not be shown".into());
        }
        #[cfg(not(windows))]
        let _ = (title, body);
        Ok(())
    }

    fn close_sheet(&self) {
        self.bump_editor_session();
        self.editor_dirty_hint.set(false);
        let mut state = self.state.borrow_mut();
        let closed = state.editing.take().and_then(|editing| editing.id);
        state.link_selection = None;
        drop(state);
        if let Some(ui) = self.ui() {
            ui.set_options_open(false);
            ui.set_reminder_open(false);
            ui.set_link_dialog_open(false);
            ui.set_editor_open(false);
            ui.invoke_focus_main();
        }
        self.refresh();
        // Back on the card the user opened, so the keyboard carries on from there (UX27-34).
        if let (Some(ui), Some(id)) = (self.ui(), closed) {
            ui.invoke_focus_card(id.as_str().into());
        }
    }

    pub fn close_editor(&self) {
        if self.save_before_leaving_editor() {
            self.close_sheet();
        }
    }

    /// Applies a change to the open note and shows the result in the editor and the grid.
    fn change_open_note(
        &self,
        change: impl FnOnce(&mut NotesService, &str) -> Result<NoteView, String>,
    ) -> Option<NoteView> {
        if !self.save_now() {
            return None;
        }
        let ui = self.ui()?;
        let id = self.editing_id()?;
        let result = change(&mut self.svc(), &id);
        match result {
            Ok(note) => {
                self.show_note_details(&ui, &note);
                self.refresh();
                Some(note)
            }
            Err(message) => {
                self.show_toast(&message, None, None);
                None
            }
        }
    }

    pub fn toggle_pin(&self) {
        let pinned = self.ui().is_some_and(|ui| ui.get_editor_pinned());
        self.change_open_note(|s, id| s.set_pinned(id, !pinned));
    }

    /// Archive or unarchive, close the editor, and offer Undo, as the web app does.
    pub fn toggle_archive(&self) {
        let Some(ui) = self.ui() else { return };
        let archiving = ui.get_editor_mode() != View::Archive;
        let Some(note) = self.change_open_note(|s, id| s.set_archived(id, archiving)) else { return };
        self.close_sheet();
        if archiving {
            self.show_toast("Note archived", Some("Undo"), Some(Undo::Unarchive(note.id)));
        } else {
            self.show_toast("Note unarchived", Some("Undo"), Some(Undo::Rearchive(note.id)));
        }
    }

    pub fn trash_note(&self) {
        let Some(note) = self.change_open_note(|s, id| s.move_to_trash(id)) else { return };
        self.close_sheet();
        self.show_toast("Note moved to trash", Some("Undo"), Some(Undo::Restore(note.id)));
    }

    pub fn restore_note(&self) {
        if self.change_open_note(|s, id| s.restore_from_trash(id)).is_some() {
            self.close_sheet();
            self.show_toast("Note restored", None, None);
        }
    }

    fn ask(&self, title: &str, body: &str, action: &str, confirm: Confirm) {
        let Some(ui) = self.ui() else { return };
        self.state.borrow_mut().confirm = Some(confirm);
        ui.set_confirm_secondary("".into());
        ui.set_confirm_danger(true);
        ui.set_confirm_cancel_text("Cancel".into());
        ui.set_confirm_body(body.into());
        ui.set_confirm_action(action.into());
        ui.set_confirm_title(title.into());
    }

    pub fn ask_delete_forever(&self) {
        let Some(id) = self.editing_id() else { return };
        self.ask(
            "Delete forever?",
            "This note will be deleted for good. This can't be undone.",
            "Delete forever",
            Confirm::DeleteForever(id),
        );
    }

    pub fn ask_empty_trash(&self) {
        let count = self.svc().counts().trash;
        let body = if count == 1 {
            "1 note will be deleted for good. This can't be undone.".to_string()
        } else {
            format!("{count} notes will be deleted for good. This can't be undone.")
        };
        self.ask("Empty trash?", &body, "Empty trash", Confirm::EmptyTrash);
    }

    pub fn confirm_cancelled(&self) {
        let cancelled = self.state.borrow_mut().confirm.take();
        if matches!(cancelled, Some(Confirm::SaveIncompleteBackup(..))) {
            self.show_toast("Backup not saved", None, None);
        }
        if let Some(ui) = self.ui() {
            ui.set_confirm_title("".into());
        }
    }

    /// The dialog's middle choice; only the guest-notes question has one.
    pub fn confirm_secondary_chosen(&self) {
        let confirm = self.state.borrow_mut().confirm.take();
        if let Some(ui) = self.ui() {
            ui.set_confirm_title("".into());
        }
        if let Some(Confirm::GuestNotes) = confirm {
            self.with_notes_in_background(
                |service| service.keep_guest_notes_separate(),
                |controller, result| match result {
                    Ok(()) => {
                        controller.show_toast("Guest notes kept on this device, separate from your account", None, None)
                    }
                    Err(message) => controller.show_toast(&message, None, None),
                },
            );
        }
    }

    /// After sign-in: asks once what to do with notes written as a guest. Nothing moves or uploads
    /// until the user picks "Import"; "Not now" asks again at the next sign-in.
    pub(crate) fn offer_guest_notes(&self) {
        self.with_notes_in_background(
            |service| service.guest_notes_offer(),
            |controller, offer| {
                let Ok(Some(offer)) = offer else { return };
                let notes = if offer.notes == 1 { "1 note".to_string() } else { format!("{} notes", offer.notes) };
                let pictures = match offer.pictures {
                    0 => String::new(),
                    1 => " and 1 picture".to_string(),
                    n => format!(" and {n} pictures"),
                };
                let body = format!(
                    "This device has {notes}{pictures} written without an account. Import them into this account \
                     (they will sync to your other devices), or keep them separate on this device (shown again \
                     after you sign out). Nothing is uploaded unless you import."
                );
                controller.ask("Notes from guest mode", &body, "Import guest notes", Confirm::GuestNotes);
                if let Some(ui) = controller.ui() {
                    ui.set_confirm_secondary("Keep separate".into());
                    ui.set_confirm_danger(false);
                    ui.set_confirm_cancel_text("Not now".into());
                }
            },
        );
    }

    fn import_guest_notes(&self) {
        self.with_notes_in_background(
            |service| service.import_guest_notes(),
            |controller, result| {
                match result {
                    Ok(report) => {
                        let mut text = format!(
                            "Imported {} guest note{}",
                            report.notes_imported,
                            if report.notes_imported == 1 { "" } else { "s" }
                        );
                        if report.attachments_skipped > 0 {
                            text.push_str(&format!("; {} picture(s) could not be copied", report.attachments_skipped));
                        }
                        if let Some(warning) = report.warnings.first() {
                            text.push_str(&format!(". {warning}"));
                        }
                        controller.show_toast(&text, None, None);
                    }
                    Err(message) => controller.show_toast(&message, None, None),
                }
                controller.refresh();
                controller.sync_now();
            },
        );
    }

    pub fn confirm_accepted(&self) {
        let confirm = self.state.borrow_mut().confirm.take();
        if let Some(ui) = self.ui() {
            ui.set_confirm_title("".into());
        }
        match confirm {
            Some(Confirm::DeleteForever(id)) => {
                let result = self.svc().delete(&id);
                match result {
                    Ok(_) => {
                        self.close_sheet();
                        self.show_toast("Note deleted forever", None, None);
                    }
                    Err(message) => self.show_toast(&message, None, None),
                }
            }
            Some(Confirm::EmptyTrash) => {
                let result = self.svc().empty_trash();
                match result {
                    Ok(0) => {}
                    Ok(n) => self.show_toast(&format!("Trash emptied ({n})"), None, None),
                    Err(message) => self.show_toast(&message, None, None),
                }
                self.refresh();
            }
            Some(Confirm::SignOut) => self.sign_out(),
            Some(Confirm::RemoveImage(note, image)) => self.remove_picture(&note, &image),
            Some(Confirm::ImportBackup(path)) => self.import_backup(&path),
            Some(Confirm::GuestNotes) => self.import_guest_notes(),
            Some(Confirm::SaveIncompleteBackup(path, bundle)) => self.in_background_unbounded(
                move || crate::backup::save_incomplete(&bundle, &path),
                |controller, result| match result {
                    Ok(()) => controller.show_toast("Incomplete backup saved", None, None),
                    Err(message) => controller.show_toast(&message, None, None),
                },
            ),
            Some(Confirm::DeleteCloudData) => self.delete_cloud_data_confirmed(),
            Some(Confirm::DeleteLabel(name)) => self.label_deleted(&name),
            None => {}
        }
    }

    pub fn export_json_backup(&self) {
        let Some(ui) = self.ui() else { return };
        let filename = format!("Notelikeus-backup-{}.json", chrono::Local::now().format("%Y-%m-%d"));
        let handle = ui.window().window_handle();
        let Some(path) = rfd::FileDialog::new()
            .set_title("Export JSON backup")
            .set_file_name(filename)
            .add_filter("JSON backup", &["json"])
            .set_parent(&handle)
            .save_file()
        else {
            return;
        };
        self.with_notes_in_background(
            move |service| crate::backup::export_json(service, &path),
            |controller, result| match result {
                Ok(()) => controller.show_toast("JSON backup saved", None, None),
                Err(message) => controller.show_toast(&message, None, None),
            },
        );
    }

    pub fn export_bundle_backup(&self) {
        let Some(ui) = self.ui() else { return };
        let filename = format!("Notelikeus-backup-{}.nlkbak", chrono::Local::now().format("%Y-%m-%d"));
        let handle = ui.window().window_handle();
        let Some(path) = rfd::FileDialog::new()
            .set_title("Export backup with pictures")
            .set_file_name(filename)
            .add_filter("Notelikeus backup bundle", &["nlkbak"])
            .set_parent(&handle)
            .save_file()
        else {
            return;
        };
        if self.backup_cancel.borrow().is_some() {
            self.show_toast("A backup is already being made", None, None);
            return;
        }
        // Gather the plan while holding the notes (quick), then download and write without them.
        self.with_notes_in_background(
            |service| service.backup_bundle_plan(),
            move |controller, plan| match plan {
                Ok(plan) => controller.run_complete_backup(plan, path),
                Err(message) => controller.show_toast(&message, None, None),
            },
        );
    }

    fn run_complete_backup(&self, plan: notelikeus_app::BackupBundlePlan, path: PathBuf) {
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.backup_cancel.replace(Some(cancel.clone()));
        self.state.borrow_mut().undo = None;
        self.toast.stop();
        if let Some(ui) = self.ui() {
            ui.set_toast_text("Making the backup…".into());
            ui.set_toast_action("Cancel".into());
        }
        let weak = self.ui.clone();
        let path_for_consent = path.clone();
        self.in_background_unbounded(
            move || {
                let progress = move |done: usize, total: usize| {
                    let weak = weak.clone();
                    // Fails only once the window is gone.
                    let _ = slint::invoke_from_event_loop(move || {
                        if let Some(ui) = weak.upgrade() {
                            ui.set_toast_text(format!("Backing up pictures from the cloud: {done} of {total}").into());
                            ui.set_toast_action("Cancel".into());
                        }
                    });
                };
                crate::backup::export_complete_bundle(plan, &path, &progress, &cancel)
            },
            |controller, result| {
                controller.backup_cancel.replace(None);
                match result {
                    Ok(crate::backup::CompleteExport::Incomplete { report, bundle }) => {
                        controller.hide_toast();
                        controller.ask(
                            "Save an incomplete backup?",
                            &incomplete_backup_question(&report),
                            "Save incomplete backup",
                            Confirm::SaveIncompleteBackup(path_for_consent, bundle),
                        );
                        if let Some(ui) = controller.ui() {
                            ui.set_confirm_danger(false);
                            ui.set_confirm_cancel_text("Don't save".into());
                        }
                    }
                    other => controller.show_toast(&backup_outcome_message(&other), None, None),
                }
            },
        );
    }

    pub fn pick_backup_to_import(&self) {
        let Some(ui) = self.ui() else { return };
        let handle = ui.window().window_handle();
        let Some(path) = rfd::FileDialog::new()
            .set_title("Import a backup")
            .add_filter("Notelikeus backups", &["json", "nlkbak"])
            .set_parent(&handle)
            .pick_file()
        else {
            return;
        };
        self.ask(
            "Import this backup?",
            "This adds copies of its notes. Importing the same backup again adds more copies. Some pictures may be skipped if their files are missing or invalid.",
            "Import copies",
            Confirm::ImportBackup(path),
        );
    }

    fn import_backup(&self, path: &std::path::Path) {
        let path = path.to_path_buf();
        self.with_notes_in_background(
            move |service| crate::backup::import_file(service, &path),
            |controller, result| match result {
                Ok(report) if report.notes_imported == 0 => {
                    controller.show_toast("No notes were found in that backup", None, None)
                }
                Ok(report) => {
                    controller.refresh();
                    let message = if report.attachments_skipped > 0 {
                        format!(
                            "Imported {} notes; {} pictures skipped",
                            report.notes_imported, report.attachments_skipped
                        )
                    } else if report.attachments_imported > 0 {
                        format!("Imported {} notes and {} pictures", report.notes_imported, report.attachments_imported)
                    } else {
                        format!("Imported {} notes", report.notes_imported)
                    };
                    controller.show_toast(&message, None, None);
                }
                Err(message) => controller.show_toast(&message, None, None),
            },
        );
    }

    // --- Note options: colour and labels --------------------------------------------------------------

    fn show_label_choices(&self, ui: &AppWindow) {
        let service = self.svc();
        let on: Vec<String> = if let Some(id) = self.editing_id() {
            service.note(&id).map(|n| n.labels.iter().map(|l| label_key(l)).collect()).unwrap_or_default()
        } else {
            let ids = self.bulk_option_ids();
            if ids.is_empty() {
                Vec::new()
            } else {
                // In bulk mode, a label is ticked only when every selected note carries it.
                let selected_notes = Self::bulk_option_notes(&service, &ids);
                service
                    .label_names()
                    .into_iter()
                    .map(|name| label_key(&name))
                    .filter(|key| {
                        !selected_notes.is_empty()
                            && selected_notes.iter().all(|n| n.labels.iter().any(|l| label_key(l) == *key))
                    })
                    .collect()
            }
        };
        ui.set_label_choices(model(
            service
                .label_names()
                .into_iter()
                .map(|name| LabelChoice { on: on.contains(&label_key(&name)), name: name.into() })
                .collect(),
        ));
    }

    pub fn open_options(&self) {
        self.save_now();
        let Some(ui) = self.ui() else { return };
        self.show_label_choices(&ui);
        ui.set_new_label("".into());
        ui.set_options_open(true);
    }

    /// The picker stores the colour variant it showed, as the web app's picker does.
    pub fn pick_color(&self, index: usize, dark: bool) {
        let color = palette::to_store(index, dark);
        if self.editing_id().is_some() {
            self.change_open_note(|s, id| s.set_color(id, color));
            return;
        }
        let ids = self.bulk_option_ids();
        if ids.is_empty() {
            return;
        }
        let result = self.svc().bulk_set_color(&ids, color);
        match result {
            Ok(report) => {
                if let Some(ui) = self.ui() {
                    ui.set_editor_color_index(index as i32);
                }
                if !report.changed_ids.is_empty() {
                    let n = report.changed_ids.len();
                    let label =
                        if n == 1 { "Updated color on 1 note".into() } else { format!("Updated color on {n} notes") };
                    self.show_toast(&label, None, None);
                }
                self.refresh();
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    pub fn toggle_label(&self, name: &str) {
        if self.editing_id().is_some() {
            let on = self
                .editing_id()
                .and_then(|id| self.svc().note(&id))
                .is_some_and(|n| n.labels.iter().any(|l| label_key(l) == label_key(name)));
            self.change_open_note(|s, id| s.set_note_label(id, name, !on));
            if let Some(ui) = self.ui() {
                self.show_label_choices(&ui);
            }
            return;
        }
        let ids = self.bulk_option_ids();
        if ids.is_empty() {
            return;
        }
        let all_have = {
            let service = self.svc();
            let key = label_key(name);
            let notes = Self::bulk_option_notes(&service, &ids);
            !notes.is_empty() && notes.iter().all(|n| n.labels.iter().any(|l| label_key(l) == key))
        };
        let result = self.svc().bulk_set_label(&ids, name, !all_have);
        match result {
            Ok(_) => {
                self.refresh();
                if let Some(ui) = self.ui() {
                    self.show_label_choices(&ui);
                }
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    /// A label created in the options sheet is put on the note (or selected notes) too.
    pub fn create_label_for_note(&self, name: &str) {
        let Some(ui) = self.ui() else { return };
        let created = self.svc().create_label(name);
        match created {
            Ok(name) => {
                if self.editing_id().is_some() {
                    self.change_open_note(|s, id| s.set_note_label(id, &name, true));
                } else {
                    let ids = self.bulk_option_ids();
                    if !ids.is_empty() {
                        if let Err(message) = self.svc().bulk_set_label(&ids, &name, true) {
                            self.show_toast(&message, None, None);
                        }
                        self.refresh();
                    }
                }
                ui.set_new_label("".into());
                self.show_label_choices(&ui);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    // --- Checklists -----------------------------------------------------------------------------------

    pub fn item_edited(&self, position: i64, text: &str) {
        if let Some(editing) = self.state.borrow_mut().editing.as_mut()
            && let Some(item) = editing.checklist.iter_mut().find(|i| i.position == position)
        {
            item.text = text.to_string();
        }
        // The row already shows the text: no model rebuild while typing, so the caret stays put.
        self.edited();
    }

    fn change_items(&self, focus: Option<i64>, change: impl FnOnce(&mut Vec<ChecklistItem>)) {
        {
            let mut state = self.state.borrow_mut();
            let Some(editing) = state.editing.as_mut() else { return };
            change(&mut editing.checklist);
            editing.dirty = true;
        }
        self.save_now();
        if let Some(ui) = self.ui() {
            self.show_rows(&ui, focus);
        }
    }

    pub fn item_toggled(&self, position: i64) {
        self.change_items(None, |items| {
            if let Some(item) = items.iter_mut().find(|i| i.position == position) {
                item.is_checked = !item.is_checked;
            }
        });
    }

    pub fn item_removed(&self, position: i64) {
        self.change_items(None, |items| items.retain(|i| i.position != position));
    }

    pub fn item_added(&self) {
        let (count, next) = {
            let state = self.state.borrow();
            let Some(editing) = state.editing.as_ref() else { return };
            let next = editing
                .checklist
                .iter()
                .map(|i| i.position.saturating_add(1))
                .max()
                .unwrap_or(0)
                .min(notelikeus_app::MAX_CHECKLIST_POSITION);
            (editing.checklist.len(), next)
        };
        if count >= notelikeus_app::MAX_CHECKLIST_ITEMS {
            self.show_toast("A checklist can't hold any more items.", None, None);
            return;
        }
        self.change_items(Some(next), |items| {
            items.push(ChecklistItem { text: String::new(), is_checked: false, position: next });
        });
    }

    pub fn to_checklist(&self) {
        let Some(ui) = self.ui() else { return };
        // A draft becomes a note first, so there is something to convert.
        if self.save_editor(true).is_none() {
            return;
        }
        let Some(id) = self.editing_id() else { return };
        let converted = self.svc().convert_to_checklist(&id);
        match converted {
            Ok(note) => {
                if let Some(e) = self.state.borrow_mut().editing.as_mut() {
                    e.is_checklist = true;
                    e.checklist = note.checklist.clone();
                    e.base = DraftBase::of(&note);
                }
                ui.set_editor_body("".into());
                self.sync_editor_direction(&ui);
                self.show_note_details(&ui, &note);
                self.show_rows(&ui, note.checklist.first().map(|i| i.position));
                self.refresh();
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    pub fn to_text(&self) {
        if !self.save_now() {
            return;
        }
        let Some(ui) = self.ui() else { return };
        let Some(id) = self.editing_id() else { return };
        let converted = self.svc().convert_to_text(&id);
        match converted {
            Ok(note) => {
                if let Some(e) = self.state.borrow_mut().editing.as_mut() {
                    e.is_checklist = false;
                    e.checklist.clear();
                    e.base = DraftBase::of(&note);
                }
                ui.set_editor_body(note.content.as_str().into());
                self.sync_editor_direction(&ui);
                self.show_note_details(&ui, &note);
                self.show_rows(&ui, None);
                self.refresh();
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    // --- Edit labels ----------------------------------------------------------------------------------

    fn show_all_labels(&self, ui: &AppWindow) {
        let names = self.svc().label_names();
        ui.set_all_labels(model(names.iter().map(|n| SharedString::from(n.as_str())).collect()));
    }

    /// After a label changed everywhere: the grid, and the open note's chips if any.
    fn labels_changed(&self, ui: &AppWindow) {
        self.show_all_labels(ui);
        if let Some(note) = self.editing_id().and_then(|id| self.svc().note(&id)) {
            self.show_note_details(ui, &note);
        }
        self.refresh();
    }

    pub fn open_labels(&self) {
        let Some(ui) = self.ui() else { return };
        self.show_all_labels(&ui);
        ui.set_labels_new("".into());
        ui.set_labels_open(true);
    }

    pub fn labels_created(&self, name: &str) {
        let Some(ui) = self.ui() else { return };
        let created = self.svc().create_label(name);
        match created {
            Ok(_) => {
                ui.set_labels_new("".into());
                self.show_all_labels(&ui);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    pub fn label_renamed(&self, old: &str, new: &str) {
        let Some(ui) = self.ui() else { return };
        let renamed = self.svc().rename_label(old, new);
        match renamed {
            Ok(()) => self.labels_changed(&ui),
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    /// Deleting a label edits every note that carries it, and there is no undo, so it is asked
    /// first, with the count, as on Android.
    pub fn ask_delete_label(&self, name: &str) {
        let count = self.svc().label_note_count(name);
        let body = delete_label_body(name, count);
        self.ask("Delete label?", &body, "Delete", Confirm::DeleteLabel(name.to_string()));
    }

    pub fn label_deleted(&self, name: &str) {
        let Some(ui) = self.ui() else { return };
        let deleted = self.svc().delete_label(name);
        match deleted {
            Ok(()) => {
                self.labels_changed(&ui);
                self.show_toast(&format!("Label “{name}” deleted"), None, None);
            }
            Err(message) => self.show_toast(&message, None, None),
        }
    }

    // --- The toast ------------------------------------------------------------------------------------

    fn show_toast(&self, text: &str, action: Option<&str>, undo: Option<Undo>) {
        let Some(ui) = self.ui() else { return };
        let scoped_undo = undo.map(|u| (self.svc().account_generation(), u));
        self.state.borrow_mut().undo = scoped_undo;
        ui.set_toast_text(text.into());
        ui.set_toast_action(action.unwrap_or_default().into());
        let weak = self.ui.clone();
        self.toast.start(TimerMode::SingleShot, TOAST_FOR, move || {
            if let Some(ui) = weak.upgrade() {
                ui.invoke_toast_expired();
            }
        });
    }

    fn hide_toast(&self) {
        self.toast.stop();
        if let Some(ui) = self.ui() {
            ui.set_toast_text("".into());
            ui.set_toast_action("".into());
        }
    }

    /// The toast's Undo: the archive or trash move it announced is reversed.
    pub fn undo(&self) {
        // While a backup runs, the toast's action is its Cancel.
        if let Some(cancel) = self.backup_cancel.borrow().as_ref() {
            cancel.store(true, std::sync::atomic::Ordering::Relaxed);
            if let Some(ui) = self.ui() {
                ui.set_toast_text("Cancelling the backup…".into());
                ui.set_toast_action("".into());
            }
            return;
        }
        let Some((expected_generation, undo)) = self.state.borrow_mut().undo.take() else { return };
        self.hide_toast();
        let result: Result<(), String> = {
            let mut service = self.svc();
            if service.account_generation() != expected_generation {
                return;
            }
            match undo {
                Undo::Restore(id) => service.restore_from_trash(&id).map(|_| ()),
                Undo::Unarchive(id) => service.set_archived(&id, false).map(|_| ()),
                Undo::Rearchive(id) => service.set_archived(&id, true).map(|_| ()),
                Undo::BulkRestore(ids) => service.bulk_restore_from_trash(&ids).map(|_| ()),
                Undo::BulkUnarchive(ids) => service.bulk_set_archived(&ids, false).map(|_| ()),
                Undo::BulkRearchive(ids) => service.bulk_set_archived(&ids, true).map(|_| ()),
                Undo::BulkPin(ids, pinned) => service.bulk_set_pinned(&ids, pinned).map(|_| ()),
                Undo::RestorePositions(prev) => service.restore_note_positions(&prev).map(|_| ()),
            }
        };
        if let Err(message) = result {
            self.show_toast(&message, None, None);
        }
        self.refresh();
    }

    /// The toast timed out: its Undo is no longer offered.
    pub fn toast_expired(&self) {
        self.state.borrow_mut().undo = None;
        self.hide_toast();
    }
}

/// What the toast says when a "with pictures" backup ends: whether the file is complete, and if not,
/// how many pictures it lacks and why.
pub(crate) fn backup_outcome_message(result: &Result<crate::backup::CompleteExport, String>) -> String {
    let plural = |n: usize| if n == 1 { "" } else { "s" };
    match result {
        Err(message) => message.clone(),
        Ok(crate::backup::CompleteExport::Saved(report)) => {
            format!("Complete backup saved with {} picture{}", report.images_included, plural(report.images_included))
        }
        // Not shown as a toast: the user is asked first (`incomplete_backup_question`).
        Ok(crate::backup::CompleteExport::Incomplete { report, .. }) => incomplete_backup_question(report),
    }
}

/// The question asked before an incomplete "with pictures" backup is saved.
pub(crate) fn incomplete_backup_question(report: &crate::backup::BackupExportReport) -> String {
    let missing = report.images_skipped + report.images_unavailable;
    let why = if report.images_unavailable > 0 {
        "could not be downloaded (check you're online and signed in)"
    } else {
        "are not on this device or in the cloud"
    };
    format!(
        "{missing} picture{} {why}. The backup would have your notes and {} picture{}, but it would not be \
         complete. Nothing has been saved yet, and an existing file is left as it is unless you save.",
        if missing == 1 { "" } else { "s" },
        report.images_included,
        if report.images_included == 1 { "" } else { "s" },
    )
}
