//! The native window driven headlessly (Slint's testing backend), through the same accessible labels a
//! screen reader uses: the controller, the Slint UI and the encrypted store together.

use std::path::{Path, PathBuf};

use i_slint_backend_testing::ElementHandle;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-ui-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    // Tall enough that the Filters sheet needs no scrolling: the element search skips what is scrolled out
    // of view, as it is not visible.
    slint::ComponentHandle::window(&ui).set_size(slint::LogicalSize::new(1280.0, 1600.0));
    // Pictures load in the background; with no event loop here, jobs run inline instead.
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

/// A clean restart runs the same final flush as the production event loop. Merely dropping the
/// window can leave the prior controller and its async writer alive while the next store opens.
fn close_for_restart(ui: AppWindow, controller: std::rc::Rc<Controller>) {
    controller.flush_to_disk_blocking().expect("clean shutdown must persist accepted edits");
    drop(ui);
    drop(controller);
}

fn press(ui: &AppWindow, label: &str) {
    let element = ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    element.invoke_accessible_default_action();
}

/// Archive and trash live in the editor's overflow menu: open it, then choose.
fn press_in_menu(ui: &AppWindow, label: &str) {
    press(ui, "More note actions");
    press(ui, label);
    assert!(!ui.get_editor_menu_open(), "choosing {label:?} closes the menu");
}

fn has(ui: &AppWindow, label: &str) -> bool {
    ElementHandle::find_by_accessible_label(ui, label).next().is_some()
}

fn checkbox_handle(ui: &AppWindow, label: &str) -> Option<ElementHandle> {
    ElementHandle::find_by_accessible_label(ui, label).find(|e| e.accessible_checkable() == Some(true))
}

/// Whether the checkbox labelled `label` is ticked (`None` when there is none).
fn checkbox(ui: &AppWindow, label: &str) -> Option<bool> {
    checkbox_handle(ui, label).and_then(|e| e.accessible_checked())
}

fn tick(ui: &AppWindow, label: &str) {
    checkbox_handle(ui, label)
        .unwrap_or_else(|| panic!("no checkbox labelled {label:?}"))
        .invoke_accessible_default_action();
}

/// Types into the editor the way the window does: the text, then its `edited` callback.
fn type_note(ui: &AppWindow, title: &str, body: &str) {
    ui.set_editor_title(title.into());
    ui.set_editor_body(body.into());
    ui.invoke_editor_edited();
}

fn all_cards(ui: &AppWindow) -> Vec<nlk_native::NoteCard> {
    use slint::Model;
    ui.get_pinned_columns()
        .iter()
        .chain(ui.get_columns().iter())
        .flat_map(|column| column.cards.iter().collect::<Vec<_>>())
        .collect()
}

fn card_titles(ui: &AppWindow) -> Vec<String> {
    all_cards(ui).into_iter().map(|card| card.title.to_string()).collect()
}

/// What a restart would read. Saves land on a background writer, so wait for the disk first.
fn stored_titles(controller: &Controller, dir: &Path) -> Vec<String> {
    controller.flush_to_disk_blocking().unwrap();
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    service.list().into_iter().map(|n| n.title).collect()
}

/// One test function: Slint's testing platform is set once per process.
#[test]
fn the_native_window_end_to_end() {
    i_slint_backend_testing::init_no_event_loop();
    creating_editing_and_reopening();
    a_draft_left_empty_is_not_a_note();
    pin_search_delete_and_undo();
    archive_trash_restore_and_empty();
    colours_and_labels();
    checklists();
    search_views_and_saved_filters();
    reviewing_a_conflicted_copy();
    a_sync_under_an_open_draft_keeps_both_versions();
    edits_while_a_sync_holds_the_notes();
    escape_does_not_cancel_a_code_being_checked();
    pictures_on_notes();
    pictures_between_paragraphs();
    appearance_density_sort_and_sidebar_persistence();
    failed_local_write_keeps_the_note_open_until_it_can_be_saved();
    pinned_others_sections_and_sort_orders();
    markdown_formatting_and_safe_href_validation();
    dual_content_and_checklist_preserved_across_ui_edits();
    diagnostics_dialog_and_non_leak_check();
    cloud_wipe_banner_and_modal_shortcut_gating();
    a_windows_contrast_theme_replaces_the_palette();
    a_large_library_builds_the_grid_a_page_at_a_time();
    only_the_pictures_on_screen_keep_their_pixels();
    missed_reminders_catch_up_on_startup_and_respect_at_most_once();
    a_missed_reminder_waits_for_the_window_before_it_counts_as_delivered();
    a_due_reminder_that_cannot_be_saved_is_not_retried_at_once();
    multi_select_bulk_actions_undo_and_accessibility();
    bulk_options_keep_their_notes_when_a_filter_drops_them();
    a_note_trashed_while_bulk_options_are_open_does_not_hold_a_label();
    manual_reordering_ui_boundaries_undo_and_multi_select_gating();
    clipboard_copy_paste_ui_gating_and_account_isolation();
    clipboard_async_lifecycle_fencing_and_concurrent_limits();
    a_paste_lands_under_a_dialog_or_in_reading_mode();
    a_paste_during_a_sync_waits_for_it();
}

fn failed_local_write_keeps_the_note_open_until_it_can_be_saved() {
    let dir = temp_dir("failed-draft-save");
    let (ui, _controller) = open(&dir);
    let state = dir.join("accounts").join(notelikeus_app::GUEST).join("state.nlkr");
    // A directory at the destination prevents replacing it with the saved state.
    std::fs::create_dir(&state).unwrap();
    press(&ui, "New note");
    ui.set_editor_title("Keep this draft".into());
    ui.set_editor_body("These words should survive a failed write.".into());
    ui.invoke_editor_edited();
    press(&ui, "Back to notes");
    assert!(ui.get_editor_open());
    assert_eq!(ui.get_editor_title(), "Keep this draft");
    assert!(ui.get_editor_footer().starts_with("Not saved"));
    ui.invoke_new_note();
    assert_eq!(ui.get_editor_title(), "Keep this draft");

    std::fs::remove_dir(&state).unwrap();
    press(&ui, "Back to notes");
    assert!(!ui.get_editor_open());
    let service = NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    assert_eq!(service.list()[0].content, "These words should survive a failed write.");
    remove_test_dir(dir);
}

fn appearance_density_sort_and_sidebar_persistence() {
    let dir = temp_dir("settings-persist");
    let (ui, _c) = open(&dir);
    press(&ui, "Settings");
    assert!(ui.get_settings_open());
    press(&ui, "Dark");
    press(&ui, "Blue");
    tick(&ui, "Pure black");
    press(&ui, "Back from settings");
    assert!(!ui.get_settings_open());
    assert_eq!((ui.get_theme_mode(), ui.get_theme_accent(), ui.get_theme_amoled()), (2, 1, true));

    press(&ui, "Collapse sidebar");
    assert!(ui.get_sidebar_collapsed());
    press(&ui, "List view");
    assert_eq!(ui.get_view_density(), 1);
    press(&ui, "Compact view");
    assert_eq!(ui.get_view_density(), 2);
    press(&ui, "Oldest");
    assert_eq!(ui.get_sort_order(), 2);

    close_for_restart(ui, _c);
    let (ui, _c) = open(&dir);
    assert_eq!(ui.get_theme_mode(), 2);
    assert_eq!(ui.get_theme_accent(), 1);
    assert!(ui.get_theme_amoled());
    assert!(ui.get_sidebar_collapsed());
    assert_eq!(ui.get_view_density(), 2);
    assert_eq!(ui.get_sort_order(), 2);
    remove_test_dir(dir);
}

fn pinned_others_sections_and_sort_orders() {
    use slint::Model;
    let dir = temp_dir("pinned-sections");
    let (ui, _c) = open(&dir);
    for title in ["First", "Second", "Third"] {
        press(&ui, "New note");
        type_note(&ui, title, "body");
        press(&ui, "Back to notes");
    }
    press(&ui, "First");
    press(&ui, "Pin");
    press(&ui, "Back to notes");

    assert!(ui.get_has_pinned_section());
    assert!(ui.get_has_other_section());
    let pinned: Vec<String> = ui
        .get_pinned_columns()
        .iter()
        .flat_map(|c| c.cards.iter().map(|card| card.title.to_string()).collect::<Vec<_>>())
        .collect();
    assert_eq!(pinned, ["First"]);

    press(&ui, "Newest");
    let others_newest: Vec<String> = ui
        .get_columns()
        .iter()
        .flat_map(|c| c.cards.iter().map(|card| card.title.to_string()).collect::<Vec<_>>())
        .collect();
    assert_eq!(others_newest, ["Third", "Second"]);

    press(&ui, "Oldest");
    let others_oldest: Vec<String> = ui
        .get_columns()
        .iter()
        .flat_map(|c| c.cards.iter().map(|card| card.title.to_string()).collect::<Vec<_>>())
        .collect();
    assert_eq!(others_oldest, ["Second", "Third"]);
    remove_test_dir(dir);
}

fn markdown_formatting_and_safe_href_validation() {
    let dir = temp_dir("markdown-format");
    let (ui, _c) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Formatted", "hello world");

    let hello_len = "hello ".len() as i32;
    let world_end = "hello world".len() as i32;
    ui.invoke_format_bold(hello_len, world_end);
    assert_eq!(ui.get_editor_body(), "hello **world**");
    ui.invoke_format_italic(0, "hello".len() as i32);
    assert_eq!(ui.get_editor_body(), "_hello_ **world**");

    ui.invoke_open_link_dialog(0, 0);
    assert!(ui.get_link_dialog_open());
    ui.set_link_label_text("Bad".into());
    ui.set_link_url_text("javascript:alert(1)".into());
    ui.invoke_insert_link_submitted();
    assert!(ui.get_link_dialog_open(), "unsafe scheme keeps the dialog open");
    assert!(!ui.get_link_error().is_empty());

    ui.set_link_label_text("Docs".into());
    ui.set_link_url_text("example.com".into());
    ui.invoke_insert_link_submitted();
    assert!(!ui.get_link_dialog_open());
    assert!(ui.get_editor_body().contains("[Docs](https://example.com)"));

    ui.invoke_format_bullet(0, 0);
    assert!(ui.get_editor_body().starts_with("• "));
    press(&ui, "Back to notes");

    let card = first_card(&ui);
    assert!(!card.preview.contains("**"));
    assert!(!card.preview.contains("https://example.com"));
    assert!(card.preview.contains("Docs"));
    assert!(card.preview.contains("hello"));
    assert!(card.preview.contains("world"));
    remove_test_dir(dir);
}

fn dual_content_and_checklist_preserved_across_ui_edits() {
    let dir = temp_dir("dual-content");
    {
        let mut service =
            NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
        let backup = serde_json::json!({
            "version": 3,
            "exportedAt": 1_767_225_600_000_i64,
            "app": "Notelikeus",
            "appVersion": "1.0.0",
            "labels": [],
            "notes": [{
                "id": 1,
                "title": "Dual Note",
                "content": "preserved underlying prose",
                "timestamp": 1_767_225_000_000_i64,
                "color": 0,
                "isPinned": false,
                "isArchived": false,
                "isTrashed": false,
                "position": 0,
                "labels": [],
                "checklist": [{ "text": "item one", "isChecked": false, "position": 0 }]
            }]
        });
        service.import_backup_v3(backup.to_string().as_bytes()).unwrap();
    }
    let (ui, _c) = open(&dir);
    press(&ui, "Dual Note");
    assert!(ui.get_editor_is_checklist());
    ui.set_editor_title("Updated dual title".into());
    ui.invoke_editor_edited();
    use slint::Model;
    let first_pos = ui.get_editor_rows().row_data(0).unwrap().position;
    ui.invoke_item_toggled(first_pos);
    press(&ui, "Back to notes");
    close_for_restart(ui, _c);

    let service = NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let note = service.list().into_iter().find(|n| n.title == "Updated dual title").unwrap();
    assert_eq!(note.content, "preserved underlying prose");
    assert!(note.checklist[0].is_checked);
    remove_test_dir(dir);
}

fn diagnostics_dialog_and_non_leak_check() {
    let dir = temp_dir("diagnostics-ui");
    let (ui, _c) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "schemaVersion", "my private secret note");
    press(&ui, "Back to notes");

    press(&ui, "Settings");
    press(&ui, "View diagnostics");
    assert!(ui.get_diagnostics_open());
    let report = ui.get_diagnostics_report().to_string();
    let parsed: serde_json::Value = serde_json::from_str(&report).expect("valid diagnostics json");
    assert_eq!(parsed["schemaVersion"], 1);
    assert!(parsed["sync"]["wipeGeneration"].is_number());
    assert!(!report.contains("my private secret note"));
    ui.invoke_diagnostics_copied();
    assert_eq!(ui.get_toast_text(), "Diagnostics copied to clipboard");
    remove_test_dir(dir);
}

fn send_escape(ui: &AppWindow) {
    let window = slint::ComponentHandle::window(ui);
    window.dispatch_event(slint::platform::WindowEvent::KeyPressed { text: slint::platform::Key::Escape.into() });
    window.dispatch_event(slint::platform::WindowEvent::KeyReleased { text: slint::platform::Key::Escape.into() });
}

fn send_ctrl_n(ui: &AppWindow) {
    let window = slint::ComponentHandle::window(ui);
    window.dispatch_event(slint::platform::WindowEvent::KeyPressed { text: slint::platform::Key::Control.into() });
    window.dispatch_event(slint::platform::WindowEvent::KeyPressed { text: "n".into() });
    window.dispatch_event(slint::platform::WindowEvent::KeyReleased { text: "n".into() });
    window.dispatch_event(slint::platform::WindowEvent::KeyReleased { text: slint::platform::Key::Control.into() });
}

fn cloud_wipe_banner_and_modal_shortcut_gating() {
    let dir = temp_dir("wipe-banner-modals");
    let (ui, _c) = open(&dir);
    ui.set_account_mode(2);
    ui.set_uploads_blocked_after_wipe(true);
    assert!(has(&ui, "Re-upload local notes"));

    press(&ui, "Settings");
    assert!(ui.get_settings_open());
    send_ctrl_n(&ui);
    assert!(!ui.get_editor_open(), "Ctrl+N must be gated while a modal is open");

    press(&ui, "View diagnostics");
    assert!(ui.get_diagnostics_open());
    send_escape(&ui);
    assert!(!ui.get_diagnostics_open(), "Escape dismisses topmost diagnostics dialog first");
    assert!(ui.get_settings_open(), "underlying settings dialog remains open");
    send_escape(&ui);
    assert!(!ui.get_settings_open());

    ui.invoke_focus_main();
    send_ctrl_n(&ui);
    assert!(ui.get_editor_open(), "Ctrl+N works when no modal is open");
    remove_test_dir(dir);
}

/// SDI-01: a sync that changes (or deletes) the open note while the user is typing must not let the
/// next autosave write the draft over the other device's words.
fn a_sync_under_an_open_draft_keeps_both_versions() {
    let dir = temp_dir("draft-under-sync");
    let (ui, controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Trip", "passport");
    ui.invoke_autosave_due();
    let id = controller.with_service_for_tests(|s| s.list()[0].id.clone());

    // Typing continues; before the autosave fires, a sync brings in another device's edit.
    type_note(
        &ui,
        "Trip",
        "passport
sunscreen",
    );
    controller.with_service_for_tests(|s| {
        s.update(
            &id,
            "Trip",
            "passport
tickets",
        )
        .unwrap()
    });
    ui.invoke_autosave_due();
    assert_eq!(ui.get_toast_text(), "This note changed on another device. Your words were saved as a conflicted copy.");
    assert_eq!(ui.get_editor_title(), "Trip (conflicted copy)");
    let stored = |id: &str| controller.with_service_for_tests(|s| s.note(id).map(|n| n.content));
    assert_eq!(
        stored(&id).as_deref(),
        Some(
            "passport
tickets"
        ),
        "the other device's words stay"
    );
    let copy = controller.with_service_for_tests(|s| s.list().into_iter().find(|n| n.id != id).unwrap());
    assert_eq!(
        copy.content,
        "passport
sunscreen"
    );

    // The editor now edits the copy: later typing is an ordinary save of the copy, no further forks.
    type_note(
        &ui,
        "Trip (conflicted copy)",
        "passport
sunscreen
hat",
    );
    ui.invoke_autosave_due();
    assert_eq!(
        stored(&copy.id).as_deref(),
        Some(
            "passport
sunscreen
hat"
        )
    );
    assert_eq!(controller.with_service_for_tests(|s| s.list().len()), 2);

    // Deleted elsewhere with nothing typed since: the editor closes and says why.
    press(&ui, "Back to notes");
    press(&ui, "Trip");
    controller.with_service_for_tests(|s| s.delete(&id).unwrap());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    assert!(!ui.get_editor_open());
    assert_eq!(ui.get_toast_text(), "That note was deleted on another device.");
    assert_eq!(controller.with_service_for_tests(|s| s.list().len()), 1, "nothing resurrected");
    remove_test_dir(dir);
}

fn reviewing_a_conflicted_copy() {
    use slint::Model;
    let dir = temp_dir("review");
    let (ui, _controller) = open(&dir);
    assert_eq!(ui.get_account_mode(), 0, "a build without sync says notes stay on this device");
    for (title, body) in [("Groceries", "milk\neggs"), ("Groceries (conflicted copy)", "milk\nbread")] {
        press(&ui, "New note");
        type_note(&ui, title, body);
        press(&ui, "Back to notes");
    }

    // An ordinary note has no banner; the copy has one, and its comparison.
    press(&ui, "Groceries");
    assert!(!ui.get_editor_conflict());
    press(&ui, "Back to notes");
    press(&ui, "Groceries (conflicted copy)");
    assert!(ui.get_editor_conflict());
    press(&ui, "Compare with the current note");
    assert!(ui.get_review_open());
    assert!(ui.get_review_has_original());
    let lines = |rows: slint::ModelRc<nlk_native::ReviewRow>| {
        rows.iter().map(|r| (r.text.to_string(), r.changed)).collect::<Vec<_>>()
    };
    assert_eq!(lines(ui.get_review_original_lines()), [("milk".to_string(), false), ("eggs".to_string(), true)]);
    assert_eq!(lines(ui.get_review_copy_lines()), [("milk".to_string(), false), ("bread".to_string(), true)]);

    // "Decide later" changes nothing; keeping the copy trashes the original and takes its title.
    press(&ui, "Decide later");
    assert!(!ui.get_review_open() && ui.get_editor_open());
    press(&ui, "Compare with the current note");
    press(&ui, "Keep conflicted copy");
    assert!(!ui.get_editor_open());
    assert_eq!(ui.get_toast_text(), "Kept the copy. The other version is in Trash.");
    assert_eq!(card_titles(&ui), ["Groceries"]);
    assert_eq!(ui.get_count_trash(), 1, "the other version can still be restored");
    press(&ui, "Groceries");
    assert_eq!(ui.get_editor_body(), "milk\nbread");
    remove_test_dir(dir);
}

fn search(ui: &AppWindow, text: &str) {
    ui.set_query(text.into());
    ui.invoke_query_edited(text.into());
}

fn sorted_titles(ui: &AppWindow) -> Vec<String> {
    let mut titles = card_titles(ui);
    titles.sort();
    titles
}

fn search_views_and_saved_filters() {
    use slint::Model;
    let dir = temp_dir("search");
    let (ui, _controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Quarterly report", "slides for monday");
    ui.invoke_autosave_due();
    press(&ui, "Note options");
    ui.invoke_label_created("Work".into());
    press(&ui, "Done");
    press(&ui, "Back to notes");
    press(&ui, "New note");
    type_note(&ui, "Packing", "passport\ncharger");
    press(&ui, "Make a checklist");
    press(&ui, "Back to notes");
    press(&ui, "New note");
    type_note(&ui, "Receipts", "scanned");
    ui.invoke_autosave_due();
    press_in_menu(&ui, "Archive note");

    // Operators narrow; what the box cannot use is named; a typo shows near matches and says so.
    search(&ui, "label:work");
    assert_eq!(card_titles(&ui), ["Quarterly report"]);
    search(&ui, "in:all");
    assert_eq!(sorted_titles(&ui), ["Packing", "Quarterly report", "Receipts"]);
    search(&ui, "slides is:nonsense");
    assert_eq!(card_titles(&ui), ["Quarterly report"]);
    assert_eq!(ui.get_notice_ignored(), "Ignored: is:nonsense");
    search(&ui, "quartrly");
    assert_eq!(card_titles(&ui), ["Quarterly report"]);
    assert!(ui.get_notice_fuzzy().starts_with("No exact match for “quartrly”"));
    search(&ui, "");
    assert_eq!(ui.get_notice_fuzzy(), "");

    // A smart view is its search, typed into the box; Notes leaves it.
    let views: Vec<(String, i32)> = ui.get_smart_views().iter().map(|r| (r.label.to_string(), r.count)).collect();
    assert_eq!(views, [("Reminders".into(), 0), ("Unfinished".into(), 1), ("Unlabelled".into(), 1)]);
    press(&ui, "Unfinished");
    assert_eq!(ui.get_query(), "has:unchecked");
    assert_eq!(card_titles(&ui), ["Packing"]);
    assert!(!ui.get_library_current(), "the view, not Notes, is what is on screen");
    press(&ui, "Notes");
    assert_eq!(ui.get_query(), "");
    assert!(ui.get_library_current());

    // The Filters sheet: choices apply at once, and can be saved by name.
    press(&ui, "Filters");
    assert!(ui.get_filters_open());
    tick(&ui, "Has checklist");
    assert_eq!(card_titles(&ui), ["Packing"]);
    assert_eq!(ui.get_filter_count(), 1);
    press(&ui, "Save these filters");
    assert!(ui.get_naming());
    ui.set_filter_name("Lists".into());
    press(&ui, "Save");
    assert!(!ui.get_naming());
    assert_eq!(ui.get_saved_filters().iter().map(|r| r.label.to_string()).collect::<Vec<_>>(), ["Lists"]);
    assert!(ui.get_saved_filters().row_data(0).unwrap().current, "what is on screen is the saved filter");
    // Saving under a taken name says it replaces it.
    press(&ui, "Save these filters");
    ui.invoke_filter_name_edited("LISTS".into());
    assert_eq!(ui.get_filter_name_hint(), "Replaces the filter already saved as “Lists”");
    ui.set_naming(false);

    press(&ui, "Clear all");
    assert_eq!(ui.get_filter_count(), 0);
    assert_eq!(sorted_titles(&ui), ["Packing", "Quarterly report"]);
    tick(&ui, "Today");
    assert_eq!(ui.get_note_count(), 2, "everything was edited today");
    tick(&ui, "Any time");
    tick(&ui, "Work");
    assert_eq!(card_titles(&ui), ["Quarterly report"]);
    press(&ui, "Show 1 note");
    assert!(!ui.get_filters_open());
    press(&ui, "Clear filters");
    assert_eq!(ui.get_note_count(), 2);

    // A saved filter comes back from the sidebar after a restart, and can be deleted there.
    close_for_restart(ui, _controller);
    let (ui, _controller) = open(&dir);
    press(&ui, "Lists");
    assert_eq!(card_titles(&ui), ["Packing"]);
    press(&ui, "Delete saved filter Lists");
    assert_eq!(ui.get_saved_filters().row_count(), 0);
    remove_test_dir(dir);
}

fn creating_editing_and_reopening() {
    let dir = temp_dir("create");
    let (ui, _controller) = open(&dir);
    assert_eq!(ui.get_note_count(), 0, "a new install starts empty");

    press(&ui, "New note");
    assert!(ui.get_editor_open(), "New note opens the editor");
    assert!(!has(&ui, "Move to trash"), "a draft that was never saved has nothing to trash");
    type_note(&ui, "Groceries", "Oat milk, eggs");
    press(&ui, "Back to notes");
    assert!(!ui.get_editor_open());
    assert_eq!(card_titles(&ui), ["Groceries"], "closing the editor saves the draft");
    assert_eq!(stored_titles(&_controller, &dir), ["Groceries"], "and it is on disk");

    // Open it from its card, change it, and the change is saved too.
    press(&ui, "Groceries");
    assert!(ui.get_editor_open());
    assert_eq!(ui.get_editor_body(), "Oat milk, eggs");
    assert!(ui.get_editor_footer().starts_with("Saved on this device"));
    type_note(&ui, "Groceries", "Oat milk, eggs, sourdough");
    press(&ui, "Back to notes");

    // A restart shows the same notes.
    close_for_restart(ui, _controller);
    let (ui, _controller) = open(&dir);
    assert_eq!(card_titles(&ui), ["Groceries"]);
    press(&ui, "Groceries");
    assert_eq!(ui.get_editor_body(), "Oat milk, eggs, sourdough");
    remove_test_dir(dir);
}

fn a_draft_left_empty_is_not_a_note() {
    let dir = temp_dir("empty-draft");
    let (ui, _controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "", "");
    press(&ui, "Back to notes");
    assert_eq!(ui.get_note_count(), 0);
    assert!(stored_titles(&_controller, &dir).is_empty());
    remove_test_dir(dir);
}

fn pin_search_delete_and_undo() {
    let dir = temp_dir("pin-delete");
    let (ui, _controller) = open(&dir);
    for (title, body) in [("Trip", "pack"), ("Groceries", "milk"), ("Reading list", "books")] {
        press(&ui, "New note");
        type_note(&ui, title, body);
        press(&ui, "Back to notes");
    }
    assert_eq!(ui.get_note_count(), 3);

    // Pinning the oldest note puts it first.
    press(&ui, "Trip");
    press(&ui, "Pin");
    assert!(ui.get_editor_pinned());
    assert!(has(&ui, "Unpin"), "the button now offers the opposite");
    press(&ui, "Back to notes");
    assert_eq!(card_titles(&ui).first().map(String::as_str), Some("Trip"));
    // Narrator hears the pin as words, not only as an icon, and the accessible name stays the title.
    let card_description = |title: &str| {
        ElementHandle::find_by_accessible_label(&ui, title)
            .find(|e| e.accessible_description().is_some_and(|d| !d.is_empty()))
            .and_then(|e| e.accessible_description())
            .map(|d| d.to_string())
    };
    assert_eq!(card_description("Trip").as_deref(), Some("Pinned. pack"));
    assert_eq!(card_description("Groceries").as_deref(), Some("milk"));

    // Search narrows the grid, and says so when nothing matches.
    ui.set_query("milk".into());
    ui.invoke_query_edited("milk".into());
    assert_eq!(card_titles(&ui), ["Groceries"]);
    ui.set_query("nothing like this".into());
    ui.invoke_query_edited("nothing like this".into());
    assert_eq!(ui.get_note_count(), 0);
    assert!(ui.get_searching());
    ui.set_query("".into());
    ui.invoke_query_edited("".into());

    // Move to trash, then Undo brings it back.
    press(&ui, "Groceries");
    press_in_menu(&ui, "Move to trash");
    assert!(!ui.get_editor_open());
    assert!(!card_titles(&ui).contains(&"Groceries".to_string()));
    assert_eq!(ui.get_toast_text(), "Note moved to trash");
    assert_eq!(ui.get_count_trash(), 1);
    press(&ui, "Undo");
    assert!(card_titles(&ui).contains(&"Groceries".to_string()), "Undo restores the note");
    assert_eq!(ui.get_toast_text(), "", "and the toast goes");
    assert_eq!(ui.get_count_trash(), 0);
    let mut stored = stored_titles(&_controller, &dir);
    stored.sort();
    assert_eq!(stored, ["Groceries", "Reading list", "Trip"]);
    remove_test_dir(dir);
}

fn titles_in(ui: &AppWindow, view: &str) -> Vec<String> {
    press(ui, view);
    card_titles(ui)
}

fn archive_trash_restore_and_empty() {
    let dir = temp_dir("archive-trash");
    let (ui, _controller) = open(&dir);
    for title in ["Old receipts", "Passwords hint", "Draft speech"] {
        press(&ui, "New note");
        type_note(&ui, title, "words");
        press(&ui, "Back to notes");
    }

    // Archive leaves Notes and shows up in Archive, where it can be unarchived.
    press(&ui, "Old receipts");
    press_in_menu(&ui, "Archive note");
    assert!(!ui.get_editor_open());
    assert_eq!(ui.get_toast_text(), "Note archived");
    assert!(!card_titles(&ui).contains(&"Old receipts".to_string()));
    assert_eq!(titles_in(&ui, "Archive"), ["Old receipts"]);
    assert_eq!((ui.get_count_notes(), ui.get_count_archive()), (2, 1));
    press(&ui, "Old receipts");
    press_in_menu(&ui, "Unarchive note");
    assert!(card_titles(&ui).is_empty(), "the archive is empty again");
    assert!(titles_in(&ui, "Notes").contains(&"Old receipts".to_string()));

    // A trashed note opens read-only: Restore or Delete forever, nothing else.
    press(&ui, "Passwords hint");
    press_in_menu(&ui, "Move to trash");
    press(&ui, "Draft speech");
    press_in_menu(&ui, "Move to trash");
    assert_eq!(ui.get_count_trash(), 2);
    let mut trashed = titles_in(&ui, "Trash");
    trashed.sort();
    assert_eq!(trashed, ["Draft speech", "Passwords hint"]);
    assert!(has(&ui, "Empty trash"), "the trash banner offers Empty trash");
    press(&ui, "Draft speech");
    assert!(has(&ui, "Restore") && has(&ui, "Delete forever"));
    assert!(!has(&ui, "Pin") && !has(&ui, "Note options") && !has(&ui, "Move to trash"));
    press(&ui, "Restore");
    assert_eq!(card_titles(&ui), ["Passwords hint"]);

    // Delete forever asks first; Cancel keeps the note.
    press(&ui, "Passwords hint");
    press(&ui, "Delete forever");
    assert_eq!(ui.get_confirm_title(), "Delete forever?");
    ui.invoke_confirm_cancelled();
    assert_eq!(ui.get_confirm_title(), "");
    assert_eq!(ui.get_count_trash(), 1);
    press(&ui, "Back to notes");

    // Empty trash asks too, then removes every trashed note for good.
    press(&ui, "Empty trash");
    assert_eq!(ui.get_confirm_title(), "Empty trash?");
    assert!(ui.get_confirm_body().starts_with("1 note will be deleted"));
    ui.invoke_confirm_accepted();
    assert_eq!(ui.get_count_trash(), 0);
    assert!(card_titles(&ui).is_empty());
    let mut stored = stored_titles(&_controller, &dir);
    stored.sort();
    assert_eq!(stored, ["Draft speech", "Old receipts"], "the emptied note is gone from disk");
    remove_test_dir(dir);
}

fn first_card(ui: &AppWindow) -> nlk_native::NoteCard {
    all_cards(ui).into_iter().next().expect("a card")
}

fn colours_and_labels() {
    let dir = temp_dir("colours-labels");
    let (ui, _controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Garden", "tomatoes");
    // What the autosave timer does once typing stops (the test has no event loop to run it).
    ui.invoke_autosave_due();
    assert!(ui.get_editor_saved_once());

    // Note options: a colour, then a new label that goes on the note at once.
    press(&ui, "Note options");
    assert!(ui.get_options_open());
    press(&ui, "Green");
    assert!(ui.get_editor_has_color());
    ui.set_new_label("  Home  ".into());
    ui.invoke_label_created(ui.get_new_label());
    assert_eq!(ui.get_new_label(), "", "the field clears");
    use slint::Model;
    assert_eq!(ui.get_editor_labels().iter().map(|l| l.to_string()).collect::<Vec<_>>(), ["Home"]);
    // The name was tidied; its checkbox in the sheet is ticked, and unticking takes it off.
    assert_eq!(checkbox(&ui, "Home"), Some(true));
    tick(&ui, "Home");
    assert_eq!(ui.get_editor_labels().row_count(), 0);
    assert_eq!(checkbox(&ui, "Home"), Some(false));
    // Creating a label that exists under another case reuses it.
    ui.invoke_label_created("HOME".into());
    assert_eq!(ui.get_editor_labels().iter().map(|l| l.to_string()).collect::<Vec<_>>(), ["Home"]);
    press(&ui, "Done");
    press(&ui, "Back to notes");

    let card = first_card(&ui);
    assert!(card.has_color, "the card shows the colour");
    assert_eq!(card.labels.iter().map(|l| l.to_string()).collect::<Vec<_>>(), ["Home"]);

    // Edit labels renames and deletes everywhere; deleting a label keeps its notes.
    press(&ui, "Edit labels");
    assert!(ui.get_labels_open());
    ui.invoke_label_renamed("Home".into(), "House".into());
    assert_eq!(first_card(&ui).labels.iter().map(|l| l.to_string()).collect::<Vec<_>>(), ["House"]);
    // Deleting edits every note that carries the label, so it is confirmed first, with the count.
    press(&ui, "Delete label House");
    assert_eq!(ui.get_confirm_title(), "Delete label?");
    assert_eq!(ui.get_confirm_body(), "“House” will be removed from 1 note. The note itself is kept.");
    assert_eq!(first_card(&ui).labels.row_count(), 1, "nothing is deleted before the confirmation");
    press(&ui, "Delete");
    assert_eq!(first_card(&ui).labels.row_count(), 0);
    assert_eq!(card_titles(&ui), ["Garden"]);
    ui.set_labels_open(false);

    // A restart keeps the colour.
    close_for_restart(ui, _controller);
    let (ui, _controller) = open(&dir);
    assert!(first_card(&ui).has_color);
    remove_test_dir(dir);
}

fn checklists() {
    use slint::Model;
    let dir = temp_dir("checklists");
    let (ui, _controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Packing", "passport\n\n  charger \n");

    // Text to checklist: each non-empty line becomes an unticked item.
    press(&ui, "Make a checklist");
    assert!(ui.get_editor_is_checklist());
    let rows =
        |ui: &AppWindow| ui.get_editor_rows().iter().map(|r| (r.text.to_string(), r.checked)).collect::<Vec<_>>();
    assert_eq!(rows(&ui), [("passport".into(), false), ("charger".into(), false)]);

    // Ticking moves an item below the unticked ones; adding focuses a new empty row.
    let passport = ui.get_editor_rows().row_data(0).unwrap().position;
    ui.invoke_item_toggled(passport);
    assert_eq!(rows(&ui), [("charger".into(), false), ("passport".into(), true)]);
    press(&ui, "+ List item");
    let added = ui.get_editor_rows().iter().find(|r| r.text.is_empty()).expect("an empty row");
    assert!(added.focus);
    ui.invoke_item_edited(added.position, "socks".into());
    press(&ui, "Back to notes");

    let card = first_card(&ui);
    assert_eq!(card.preview, "", "a checklist card shows items, not text");
    assert_eq!(
        card.checklist.iter().map(|l| (l.text.to_string(), l.checked)).collect::<Vec<_>>(),
        [("charger".into(), false), ("socks".into(), false), ("passport".into(), true)]
    );

    // Remove an item, then back to text: the ticks are dropped.
    press(&ui, "Packing");
    press(&ui, "Remove charger");
    press(&ui, "Convert to text");
    assert!(!ui.get_editor_is_checklist());
    let mut lines = ui.get_editor_body().lines().map(str::to_string).collect::<Vec<_>>();
    lines.sort();
    assert_eq!(lines, ["passport", "socks"]);
    press(&ui, "Back to notes");
    assert_eq!(first_card(&ui).checklist.row_count(), 0);

    // An empty draft turned into a checklist gets one empty item, and is a note from then on.
    press(&ui, "New note");
    press(&ui, "Make a checklist");
    assert_eq!(rows(&ui), [(String::new(), false)]);
    press(&ui, "Back to notes");
    assert_eq!(ui.get_note_count(), 2);
    remove_test_dir(dir);
}

/// While a sync holds the notes, typing in a checklist row must count as an edit at once: if it waits
/// for the sync, the end of the sync sees a clean editor and rebuilds the rows from the stored text.
fn edits_while_a_sync_holds_the_notes() {
    use slint::Model;
    let dir = temp_dir("edits-under-sync");
    let (ui, controller) = open(&dir);
    press(&ui, "New note");
    type_note(&ui, "Packing", "passport");
    press(&ui, "Make a checklist");
    let passport = ui.get_editor_rows().row_data(0).unwrap().position;
    assert_ne!(ui.get_editor_footer(), "Saving…");

    controller.while_a_sync_holds_the_notes_for_tests(|| {
        ui.invoke_item_edited(passport, "passport and visa".into());
        assert_eq!(ui.get_editor_footer(), "Saving…", "the row edit registered while the sync ran");
    });
    ui.invoke_autosave_due();
    let stored = controller.with_service_for_tests(|s| s.list()[0].checklist[0].text.clone());
    assert_eq!(stored, "passport and visa");
    remove_test_dir(dir);
}

/// A code being checked can't be called back, so Escape and Cancel must not pretend to cancel it: the
/// sign-in would land after the dialog closed.
fn escape_does_not_cancel_a_code_being_checked() {
    let dir = temp_dir("signin-escape");
    let (ui, _controller) = open(&dir);
    ui.set_signin_open(true);
    ui.set_signin_step(2);
    ui.set_signin_busy(true);
    send_escape(&ui);
    assert!(ui.get_signin_open(), "Escape is ignored while the code is checked");
    let cancel = ElementHandle::find_by_accessible_label(&ui, "Cancel").next().expect("a Cancel button");
    assert_eq!(cancel.accessible_enabled(), Some(false), "and Cancel is disabled");
    ui.set_signin_busy(false);
    send_escape(&ui);
    assert!(!ui.get_signin_open(), "otherwise Escape cancels");
    remove_test_dir(dir);
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let picture = image::RgbaImage::from_pixel(width, height, image::Rgba([200, 80, 40, 255]));
    let mut bytes = Vec::new();
    picture.write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
    bytes
}

fn pictures_on_notes() {
    use slint::platform::WindowEvent;
    use slint::{ComponentHandle, Model};
    let dir = temp_dir("pictures");
    let (ui, controller) = open(&dir);

    // A draft gets a picture: it becomes a note, and the picture shows in the strip and on its card.
    press(&ui, "New note");
    controller.add_image_bytes(&png(1200, 800));
    assert!(ui.get_editor_saved_once(), "the draft was saved so the picture has a note");
    let strip = ui.get_editor_pictures();
    assert_eq!(strip.row_count(), 1);
    assert!(strip.row_data(0).unwrap().ready, "decoded and shown");
    controller.add_image_bytes(b"%PDF-1.7 not a picture");
    assert!(ui.get_toast_text().contains("PNG, JPEG, GIF or WebP"), "{}", ui.get_toast_text());
    controller.add_image_bytes(&png(300, 300));
    assert_eq!(ui.get_editor_pictures().row_count(), 2);
    type_note(&ui, "Garden plan", "raised beds");
    press(&ui, "Back to notes");
    let card = first_card(&ui);
    assert!(card.has_cover && card.cover.ready, "the first picture leads the card");
    assert_eq!(card.more_images, 1);

    // The viewer: both pictures, one step apart; removing one asks first.
    press(&ui, "Garden plan");
    press(&ui, "Picture 1 of 2");
    assert!(ui.get_viewer_open());
    assert!(ui.get_viewer_picture().ready);
    assert_eq!((ui.get_viewer_index(), ui.get_viewer_count()), (0, 2));
    let enlarged = || ElementHandle::find_by_accessible_label(&ui, "Enlarged picture").next().unwrap();
    let fitted = enlarged().size().height;
    assert!(fitted > 0.0);
    press(&ui, "Zoom in");
    assert_eq!(ui.get_viewer_zoom_index(), 1);
    assert!((enlarged().size().height / fitted - 1.5).abs() < 0.02);
    let canvas = ElementHandle::find_by_accessible_label(&ui, "Picture canvas").next().unwrap();
    let origin = canvas.absolute_position();
    let size = canvas.size();
    let before_pan = enlarged().absolute_position().x;
    ui.window().dispatch_event(WindowEvent::PointerScrolled {
        position: slint::LogicalPosition::new(origin.x + size.width / 2.0, origin.y + size.height / 2.0),
        delta_x: -80.0,
        delta_y: 0.0,
    });
    assert!(enlarged().absolute_position().x < before_pan, "the wheel pans the enlarged picture");
    press(&ui, "Zoom out");
    assert_eq!(ui.get_viewer_zoom_index(), 0);
    press(&ui, "Zoom in");
    press(&ui, "Next picture");
    assert_eq!(ui.get_viewer_index(), 1);
    assert_eq!(ui.get_viewer_zoom_index(), 0, "a different picture opens fitted");
    press(&ui, "Next picture");
    assert_eq!(ui.get_viewer_index(), 0, "round to the first");
    press(&ui, "Remove image");
    assert_eq!(ui.get_confirm_title(), "Remove this image?");
    ui.invoke_confirm_accepted();
    assert!(!ui.get_viewer_open());
    assert_eq!(ui.get_toast_text(), "Image removed");
    assert_eq!(ui.get_editor_pictures().row_count(), 1);
    press(&ui, "Back to notes");

    // A restart keeps the picture; a trashed note's pictures can be looked at, not changed.
    close_for_restart(ui, controller);
    let (ui, _controller) = open(&dir);
    press(&ui, "Garden plan");
    assert_eq!(ui.get_editor_pictures().row_count(), 1);
    press_in_menu(&ui, "Move to trash");
    press(&ui, "Trash");
    press(&ui, "Garden plan");
    assert!(!has(&ui, "Add image"));
    press(&ui, "Picture 1 of 1");
    assert!(ui.get_viewer_open() && ui.get_viewer_read_only());
    assert!(!has(&ui, "Remove image"));
    remove_test_dir(dir);
}

fn pictures_between_paragraphs() {
    use slint::Model;
    let dir = temp_dir("picture-placement");
    let (ui, controller) = open(&dir);
    press(&ui, "New note");
    let first = "First 🧭";
    let body = format!("{first}\n\nSecond");
    type_note(&ui, "Trip pictures", &body);
    controller.add_image_bytes(&png(300, 200));
    controller.add_image_bytes(&png(100, 100));
    ui.set_editor_body_sel_anchor(first.len() as i32);
    ui.set_editor_body_sel_focus(first.len() as i32);
    ui.set_editor_body_sel_seq(ui.get_editor_body_sel_seq() + 1);
    press(&ui, "Place after cursor paragraph for picture 1");
    assert!(ui.get_editor_reading());
    assert_eq!(ui.get_editor_body(), body.as_str());
    let y = |label| ElementHandle::find_by_accessible_label(&ui, label).next().unwrap().absolute_position().y;
    assert!(y(first) < y("Picture 1 of 2") && y("Picture 1 of 2") < y("Second"));
    assert_eq!(ui.get_editor_unplaced_pictures().row_count(), 1);
    press(&ui, "Picture 2 of 2");
    assert_eq!(ui.get_viewer_index(), 1, "the strip still uses the gallery's original picture index");
    press(&ui, "Close picture");

    press(&ui, "Edit note");
    let revised = format!("{first} updated\n\nSecond");
    type_note(&ui, "Trip pictures", &revised);
    press(&ui, "Read note");
    assert!(y("First 🧭 updated") < y("Picture 1 of 2") && y("Picture 1 of 2") < y("Second"));
    press(&ui, "Back to notes");
    close_for_restart(ui, controller);

    let (ui, _controller) = open(&dir);
    press(&ui, "Trip pictures");
    assert!(has(&ui, "Move to attachment strip"));
    press(&ui, "Move to attachment strip");
    assert_eq!(ui.get_editor_unplaced_pictures().row_count(), 2);
    assert_eq!(ui.get_editor_body(), revised.as_str());
    remove_test_dir(dir);
}

/// Under a Windows contrast theme every role takes the user's system colour and note colours stop
/// tinting cards; turning the theme off restores the app palette.
fn a_windows_contrast_theme_replaces_the_palette() {
    use nlk_native::contrast::SystemColors;
    use slint::{Color, ComponentHandle};
    let dir = temp_dir("contrast");
    let (ui, _controller) = open(&dir);
    ui.set_theme_mode(1);
    let theme = ui.global::<nlk_native::Theme>();
    let light_background = theme.get_background();
    assert!(theme.get_note_tint());

    // A dark contrast theme: black window, white text, cyan selection, yellow links (COLORREFs are BGR).
    let colors = SystemColors {
        window: 0x0000_0000,
        window_text: 0x00FF_FFFF,
        button_face: 0x0000_0000,
        button_text: 0x00FF_FFFF,
        highlight: 0x00FF_FF00,
        highlight_text: 0x0000_0000,
        gray_text: 0x0080_8080,
        hotlight: 0x0000_FFFF,
    };
    nlk_native::controller::apply_contrast(&ui, Some(colors));
    assert!(theme.get_high_contrast());
    assert!(theme.get_dark(), "a black window reads as dark whatever the app's own theme setting is");
    assert_eq!(theme.get_background(), Color::from_rgb_u8(0, 0, 0));
    assert_eq!(theme.get_surface(), Color::from_rgb_u8(0, 0, 0));
    assert_eq!(theme.get_on_surface(), Color::from_rgb_u8(255, 255, 255));
    assert_eq!(theme.get_muted(), Color::from_rgb_u8(255, 255, 255), "no grey secondary text under a contrast theme");
    assert_eq!(theme.get_outline(), Color::from_rgb_u8(255, 255, 255), "borders are drawn in the text colour");
    assert_eq!(theme.get_accent(), Color::from_rgb_u8(0, 255, 255));
    assert_eq!(theme.get_danger(), Color::from_rgb_u8(255, 255, 0));
    assert!(!theme.get_note_tint(), "note colours do not tint cards under a contrast theme");
    assert_eq!(theme.get_caution_fill().alpha(), 0);

    nlk_native::controller::apply_contrast(&ui, None);
    assert!(!theme.get_high_contrast());
    assert_eq!(theme.get_background(), light_background);
    assert!(theme.get_note_tint());
    remove_test_dir(dir);
}

/// Removes a test folder while a notes service's writer thread may still be finishing a save into it.
fn remove_test_dir(dir: impl AsRef<std::path::Path>) {
    for _ in 0..200 {
        match std::fs::remove_dir_all(dir.as_ref()) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(5)),
        }
    }
    panic!("could not remove {}", dir.as_ref().display());
}

/// PERF-01: a large library builds a page of cards, not one card per note, and grows as it is asked to.
fn a_large_library_builds_the_grid_a_page_at_a_time() {
    let dir = temp_dir("grid-pages");
    {
        let mut service =
            NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
        for i in 0..450 {
            service.create(&format!("Note {i:03}"), "words").unwrap();
        }
        // Found by title: notes made in the same millisecond tie on timestamp and then sort by random id.
        let oldest = service.list().into_iter().find(|n| n.title == "Note 000").unwrap().id;
        service.set_pinned(&oldest, true).unwrap();
    }
    let (ui, _controller) = open(&dir);
    assert_eq!(ui.get_note_count(), 450, "the count is every match");
    assert_eq!(all_cards(&ui).len(), 200, "one page of cards is built");
    assert_eq!(ui.get_more_notes(), 250);
    assert_eq!(card_titles(&ui)[0], "Note 000", "the pinned note is on the first page, first");

    // The "Show more notes" button sits below the cards (out of the element search's view here), and
    // scrolling near the end calls the same callback.
    ui.invoke_show_more_notes();
    assert_eq!(all_cards(&ui).len(), 400);
    let first_page: Vec<_> = card_titles(&ui).into_iter().take(5).collect();
    ui.invoke_show_more_notes();
    assert_eq!(all_cards(&ui).len(), 450);
    assert_eq!(ui.get_more_notes(), 0);
    assert_eq!(card_titles(&ui).into_iter().take(5).collect::<Vec<_>>(), first_page, "a longer page moves nothing");

    // A new search starts again from one page.
    ui.invoke_query_edited("Note".into());
    assert_eq!(all_cards(&ui).len(), 200);
    let _ = std::fs::remove_dir_all(&dir);
}

/// PERF-02: decoded thumbnails are kept for the cards that are built, not for every picture shown once.
fn only_the_pictures_on_screen_keep_their_pixels() {
    let dir = temp_dir("thumbnail-memory");
    {
        let mut service =
            NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
        let picture = png(64, 48);
        for i in 0..230 {
            let id = service.create(&format!("Picture {i:03}"), "").unwrap().id;
            service.add_image(&id, &picture).unwrap();
        }
    }
    let (ui, controller) = open(&dir);
    assert_eq!(all_cards(&ui).len(), 200);
    assert!(all_cards(&ui).iter().all(|card| card.has_cover && card.cover.ready), "every built card shows its picture");
    assert_eq!(controller.decoded_thumbnails_for_tests(), 200);
    ui.invoke_show_more_notes();
    assert_eq!(controller.decoded_thumbnails_for_tests(), 230);
    ui.invoke_query_edited("Picture 00".into());
    let shown = all_cards(&ui).len();
    assert!((10..30).contains(&shown), "{shown}");
    assert_eq!(controller.decoded_thumbnails_for_tests(), shown, "pictures no longer on a built card are let go");
    let _ = std::fs::remove_dir_all(&dir);
}

fn missed_reminders_catch_up_on_startup_and_respect_at_most_once() {
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};

    let dir = temp_dir("reminder-catchup-ui");
    let base = 1_750_000_000_000i64;
    let clock_ms = Arc::new(AtomicI64::new(base));

    // Seed an active note with a future reminder while app is open, then close cleanly.
    {
        let mut service =
            NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
        let n1 = service.create("Private Payroll", "Confidential numbers").unwrap();
        let n2 = service.create("Doctor Appt", "Private clinic").unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
        service.set_reminder_timestamp(&n1.id, now + 60_000).unwrap();
        service.set_reminder_timestamp(&n2.id, now + 120_000).unwrap();
        clock_ms.store(now + 180_000, Ordering::SeqCst);
        service.flush_to_disk(std::time::Duration::from_secs(5)).unwrap();
    }

    // Reopen after both reminders became overdue: catch-up fires once with generic privacy-safe copy.
    let (ui, controller) = open(&dir);
    let notices: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let notices_sink = Rc::clone(&notices);
    let clock_ref = Arc::clone(&clock_ms);
    controller.set_reminder_test_hooks_for_tests(
        Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        Rc::new(move |title, body| {
            notices_sink.borrow_mut().push((title.to_string(), body.to_string()));
            Ok(())
        }),
    );
    controller.run_reminder_catchup_for_tests();
    assert_eq!(notices.borrow().len(), 1, "multiple overdue reminders collapse into one notice");
    assert_eq!(notices.borrow()[0], ("Reminder".into(), "You have 2 note reminders".into()));
    assert!(!notices.borrow()[0].1.contains("Payroll") && !notices.borrow()[0].1.contains("Doctor"));

    // Repeating catch-up / heartbeat does not re-fire.
    controller.run_reminder_catchup_for_tests();
    assert_eq!(notices.borrow().len(), 1);

    // Restart: persisted markers prevent re-firing on next cold start.
    close_for_restart(ui, controller);
    let (ui, controller) = open(&dir);
    let notices2: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let notices2_sink = Rc::clone(&notices2);
    let clock_ref2 = Arc::clone(&clock_ms);
    controller.set_reminder_test_hooks_for_tests(
        Arc::new(move || clock_ref2.load(Ordering::SeqCst)),
        Rc::new(move |title, body| {
            notices2_sink.borrow_mut().push((title.to_string(), body.to_string()));
            Ok(())
        }),
    );
    controller.run_reminder_catchup_for_tests();
    assert!(notices2.borrow().is_empty(), "restart must not re-fire delivered reminders");

    // Notification adapter failure still obeys at-most-once (no infinite retry spam on next heartbeat).
    let fail_calls = Rc::new(std::cell::Cell::new(0usize));
    let fail_calls_sink = Rc::clone(&fail_calls);
    let now3 = clock_ms.load(Ordering::SeqCst);
    controller.with_service_for_tests(|svc| {
        let n3 = svc.create("Retry Guard", "Secret").unwrap();
        svc.set_reminder_timestamp(&n3.id, now3 + 60_000).unwrap();
    });
    clock_ms.store(now3 + 120_000, Ordering::SeqCst);
    let clock_ref3 = Arc::clone(&clock_ms);
    controller.set_reminder_test_hooks_for_tests(
        Arc::new(move || clock_ref3.load(Ordering::SeqCst)),
        Rc::new(move |_, _| {
            fail_calls_sink.set(fail_calls_sink.get() + 1);
            Err("simulated OS notification failure".into())
        }),
    );
    controller.run_reminder_catchup_for_tests();
    controller.run_reminder_catchup_for_tests();
    assert_eq!(fail_calls.get(), 1, "failed OS notification must not spam on subsequent heartbeats");

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

/// A note whose reminder passed while the app was closed. The store refuses a reminder in the past, so
/// this sets one just ahead and waits for it.
fn store_with_a_missed_reminder(dir: &Path) {
    let mut service =
        NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let note = service.create("Missed", "").unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    service.set_reminder_timestamp(&note.id, now + 200).unwrap();
    service.flush_to_disk(std::time::Duration::from_secs(5)).unwrap();
    drop(service);
    std::thread::sleep(std::time::Duration::from_millis(300));
}

fn a_missed_reminder_waits_for_the_window_before_it_counts_as_delivered() {
    use std::cell::Cell;
    use std::rc::Rc;
    use std::sync::Arc;

    let dir = temp_dir("reminder-before-window");
    store_with_a_missed_reminder(&dir);

    // Attaching refreshes the grid before there is a native window to show a notification from.
    let (ui, controller) = open(&dir);
    let notices = Rc::new(Cell::new(0));
    let sink = Rc::clone(&notices);
    controller.set_reminder_test_hooks_for_tests(
        Arc::new(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64),
        Rc::new(move |_, _| {
            sink.set(sink.get() + 1);
            Ok(())
        }),
    );
    controller.refresh();
    ui.invoke_reminder_due();
    assert_eq!(notices.get(), 0, "nothing is delivered before the window exists");

    ui.invoke_window_ready();
    assert_eq!(notices.get(), 1, "the missed reminder is shown once the window exists");
    controller.refresh();
    ui.invoke_reminder_due();
    assert_eq!(notices.get(), 1);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

fn a_due_reminder_that_cannot_be_saved_is_not_retried_at_once() {
    use std::cell::Cell;
    use std::rc::Rc;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let dir = temp_dir("reminder-save-fails");
    store_with_a_missed_reminder(&dir);
    let (ui, controller) = open(&dir);
    // The clock is read once per check, so it counts them.
    let checks = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&checks);
    let notices = Rc::new(Cell::new(0));
    let sink = Rc::clone(&notices);
    controller.set_reminder_test_hooks_for_tests(
        Arc::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
        }),
        Rc::new(move |_, _| {
            sink.set(sink.get() + 1);
            Ok(())
        }),
    );

    // The first layout refreshes the grid once, which is a check of its own: let that pass first.
    i_slint_backend_testing::mock_elapsed_time(std::time::Duration::from_millis(100));
    // A directory in place of the state file makes every save fail.
    controller.flush_to_disk_blocking().unwrap();
    let state_path = dir.join("accounts").join(notelikeus_app::GUEST).join("state.nlkr");
    std::fs::remove_file(&state_path).unwrap();
    std::fs::create_dir(&state_path).unwrap();

    ui.invoke_window_ready();
    assert_eq!((checks.load(Ordering::SeqCst), notices.get()), (1, 0), "not shown without a saved marker");
    for _ in 0..5 {
        i_slint_backend_testing::mock_elapsed_time(std::time::Duration::from_millis(100));
    }
    assert_eq!(checks.load(Ordering::SeqCst), 1, "the next try is the heartbeat's, not an immediate one");

    // The heartbeat raises this callback; saving works again by then.
    std::fs::remove_dir(&state_path).unwrap();
    ui.invoke_reminder_due();
    assert_eq!(notices.get(), 1);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

fn multi_select_bulk_actions_undo_and_accessibility() {
    let dir = temp_dir("multi-select-ui");
    let (ui, controller) = open(&dir);
    let (id_a, id_b, id_c) = controller.with_service_for_tests(|svc| {
        let a = svc.create("Alpha Note", "first").unwrap();
        let b = svc.create("Beta Note", "second").unwrap();
        let c = svc.create("Gamma Note", "third").unwrap();
        svc.set_pinned(&a.id, true).unwrap();
        (a.id, b.id, c.id)
    });
    ui.invoke_query_edited("".into());

    // Normal single-click opens the note when selection mode is inactive.
    press(&ui, "Beta Note");
    assert!(ui.get_editor_open(), "normal click still opens note");
    press(&ui, "Back to notes");
    assert!(!ui.get_editor_open());

    // Enter multi-select via explicit selection callback: mixed pin state offers "Pin selected".
    ui.invoke_toggle_note_selected(id_a.as_str().into());
    ui.invoke_toggle_note_selected(id_b.as_str().into());
    assert_eq!(ui.get_selected_count(), 2);
    assert!(ui.get_bulk_can_pin(), "mixed pinned+unpinned selection offers Pin");
    assert!(has(&ui, "2 selected"));
    assert!(has(&ui, "Pin selected"));

    // Accessible card description includes "Selected. " for selected cards only.
    let alpha_card = ElementHandle::find_by_accessible_label(&ui, "Alpha Note").next().unwrap();
    let gamma_card = ElementHandle::find_by_accessible_label(&ui, "Gamma Note").next().unwrap();
    assert!(alpha_card.accessible_description().unwrap().starts_with("Selected. "));
    assert!(!gamma_card.accessible_description().unwrap().starts_with("Selected. "));

    // Bulk pin pins remaining unpinned note and offers Undo.
    press(&ui, "Pin selected");
    assert_eq!(ui.get_selected_count(), 0);
    assert!(controller.with_service_for_tests(|svc| svc.note(&id_b).unwrap().is_pinned));
    ui.invoke_toast_acted();
    assert!(!controller.with_service_for_tests(|svc| svc.note(&id_b).unwrap().is_pinned), "Undo reversed bulk pin");

    // Select all selects all 3 visible notes, and Clear selection clears & restores focus.
    ui.invoke_select_all_notes();
    assert_eq!(ui.get_selected_count(), 3);
    press(&ui, "Clear selection");
    assert_eq!(ui.get_selected_count(), 0);

    // Bulk color & labels via shared OptionsSheet.
    ui.invoke_toggle_note_selected(id_a.as_str().into());
    ui.invoke_toggle_note_selected(id_c.as_str().into());
    press(&ui, "Color and labels for selected");
    assert!(ui.get_options_open());
    press(&ui, "Green");
    ui.invoke_label_created("Project".into());
    press(&ui, "Done");
    assert!(!ui.get_options_open());
    controller.with_service_for_tests(|svc| {
        assert_ne!(svc.note(&id_a).unwrap().color, 0);
        assert_ne!(svc.note(&id_c).unwrap().color, 0);
        assert_eq!(svc.note(&id_b).unwrap().color, 0);
        assert_eq!(svc.note(&id_a).unwrap().labels, vec!["Project"]);
        assert_eq!(svc.note(&id_c).unwrap().labels, vec!["Project"]);
    });

    // Bulk archive + Undo.
    press(&ui, "Archive selected");
    assert_eq!(ui.get_count_archive(), 2);
    assert_eq!(ui.get_count_notes(), 1);
    ui.invoke_toast_acted();
    assert_eq!(ui.get_count_archive(), 0);
    assert_eq!(ui.get_count_notes(), 3);

    // Bulk move to trash, switch to Trash view, and bulk restore.
    ui.invoke_toggle_note_selected(id_b.as_str().into());
    ui.invoke_toggle_note_selected(id_c.as_str().into());
    press(&ui, "Move selected to trash");
    assert_eq!(ui.get_count_trash(), 2);
    assert_eq!(ui.get_selected_count(), 0);
    press(&ui, "Trash");
    ui.invoke_select_all_notes();
    assert_eq!(ui.get_selected_count(), 2);
    assert!(ui.get_bulk_has_trashed());
    press(&ui, "Restore selected");
    assert_eq!(ui.get_count_trash(), 0);
    assert_eq!(ui.get_count_notes(), 3);

    // Remotely deleted selected note is pruned cleanly on refresh.
    press(&ui, "Notes");
    ui.invoke_toggle_note_selected(id_c.as_str().into());
    assert_eq!(ui.get_selected_count(), 1);
    controller.with_service_for_tests(|svc| {
        svc.move_to_trash(&id_c).unwrap();
        svc.delete(&id_c).unwrap();
    });
    ui.invoke_query_edited("".into());
    assert_eq!(ui.get_selected_count(), 0, "deleted selected note pruned from selection");

    // Account-boundary reset clears both pending selection and pending bulk undo.
    ui.invoke_toggle_note_selected(id_a.as_str().into());
    press(&ui, "Archive selected");
    assert_eq!(ui.get_count_archive(), 1);
    controller.reset_account_state_for_tests();
    assert_eq!(ui.get_selected_count(), 0);
    assert_eq!(ui.get_toast_action(), "");
    ui.invoke_toast_acted();
    assert_eq!(ui.get_count_archive(), 1, "cross-account undo must not mutate prior account");

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

/// Unticking the label that the grid is filtered by takes the notes out of the grid, not out of the open sheet.
fn bulk_options_keep_their_notes_when_a_filter_drops_them() {
    use slint::Model;
    let dir = temp_dir("bulk-options-filter");
    let (ui, controller) = open(&dir);
    let ids = controller.with_service_for_tests(|svc| {
        svc.create_label("Work").unwrap();
        svc.create_label("Home").unwrap();
        let ids = ["Alpha Note", "Beta Note"].map(|title| svc.create(title, "text").unwrap().id);
        svc.bulk_set_label(&ids, "Work", true).unwrap();
        ids
    });
    let labels = || controller.with_service_for_tests(|svc| ids.clone().map(|id| svc.note(&id).unwrap().labels));
    let ticked = |name: &str| ui.get_label_choices().iter().find(|c| c.name == name).unwrap().on;

    ui.invoke_filter_label_toggled("Work".into());
    ui.invoke_select_all_notes();
    assert_eq!(ui.get_selected_count(), 2);
    press(&ui, "Color and labels for selected");
    assert!(ticked("Work"));

    // Moving the notes from one label to another, and giving them a colour, all in the same sheet.
    ui.invoke_label_toggled("Work".into());
    assert_eq!(labels(), [Vec::<String>::new(), Vec::new()]);
    assert_eq!(ui.get_selected_count(), 0, "a note that is not shown is not counted as selected");
    assert!(ui.get_options_open());
    ui.invoke_label_toggled("Home".into());
    assert_eq!(labels(), [["Home"], ["Home"]]);
    assert!(ticked("Home") && !ticked("Work"));
    press(&ui, "Green");
    controller.with_service_for_tests(|svc| assert!(ids.iter().all(|id| svc.note(id).unwrap().color != 0)));
    ui.invoke_label_created("New".into());
    assert!(labels().iter().all(|l| l.contains(&"New".to_string())));

    // Ticking the label again brings the notes back, still selected.
    ui.invoke_label_toggled("Work".into());
    assert!(ticked("Work"));
    assert_eq!(ui.get_selected_count(), 2);

    // Once the sheet is closed, only what is shown can be selected.
    ui.invoke_label_toggled("Work".into());
    press(&ui, "Done");
    assert_eq!(ui.get_selected_count(), 0);
    ui.invoke_filter_label_toggled("Work".into());
    assert_eq!(ui.get_selected_count(), 0, "notes from a closed sheet do not come back selected");

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

/// A sync can trash a selected note while the sheet is open. The labels of the others can still be ticked and unticked.
fn a_note_trashed_while_bulk_options_are_open_does_not_hold_a_label() {
    use slint::Model;
    let dir = temp_dir("bulk-options-trashed");
    let (ui, controller) = open(&dir);
    let [kept, trashed] = controller.with_service_for_tests(|svc| {
        svc.create_label("Work").unwrap();
        ["Kept Note", "Trashed Note"].map(|title| svc.create(title, "text").unwrap().id)
    });
    let labels = |id: &str| controller.with_service_for_tests(|svc| svc.note(id).unwrap().labels);
    let ticked = || ui.get_label_choices().iter().find(|c| c.name == "Work").unwrap().on;

    ui.invoke_query_edited("".into());
    ui.invoke_select_all_notes();
    assert_eq!(ui.get_selected_count(), 2);
    press(&ui, "Color and labels for selected");
    controller.with_service_for_tests(|svc| svc.move_to_trash(&trashed).unwrap());
    controller.refresh();
    assert_eq!(ui.get_selected_count(), 1);

    ui.invoke_label_toggled("Work".into());
    assert_eq!(labels(&kept), ["Work"]);
    assert!(ticked(), "the trashed note must not keep the label from showing as ticked");
    ui.invoke_label_toggled("Work".into());
    assert!(labels(&kept).is_empty(), "the label can be taken off again");
    assert!(!ticked());
    assert!(labels(&trashed).is_empty(), "the trashed note is left alone");

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

fn manual_reordering_ui_boundaries_undo_and_multi_select_gating() {
    let dir = temp_dir("manual-reorder-ui");
    let (ui, controller) = open(&dir);
    let (id_a, id_b, id_c) = controller.with_service_for_tests(|svc| {
        let a = svc.create("First Note", "1").unwrap();
        let b = svc.create("Second Note", "2").unwrap();
        let c = svc.create("Third Note", "3").unwrap();
        (a.id, b.id, c.id)
    });
    ui.invoke_query_edited("".into());

    // Under non-manual sort (Newest = 1), Move up / Move down controls are not exposed.
    ui.invoke_sort_picked(1);
    assert!(!has(&ui, "Move First Note up"));
    assert!(!has(&ui, "Move Second Note up"));

    // Switch to Manual sort: Move up / Move down controls appear with accurate boundary states.
    ui.invoke_sort_picked(0);
    let titles_before = card_titles(&ui);
    assert_eq!(titles_before.len(), 3);
    let first_title = titles_before[0].clone();
    let second_title = titles_before[1].clone();
    let last_title = titles_before[2].clone();

    let first_up = ElementHandle::find_by_accessible_label(&ui, &format!("Move {first_title} up")).next().unwrap();
    let last_down = ElementHandle::find_by_accessible_label(&ui, &format!("Move {last_title} down")).next().unwrap();
    assert_eq!(first_up.accessible_enabled(), Some(false), "first note Move up must be disabled");
    assert_eq!(last_down.accessible_enabled(), Some(false), "last note Move down must be disabled");

    // Move second note up: swaps with first note and offers Undo.
    press(&ui, &format!("Move {second_title} up"));
    let titles_after = card_titles(&ui);
    assert_eq!(titles_after[0], second_title);
    assert_eq!(titles_after[1], first_title);
    assert_eq!(ui.get_toast_text(), "Moved note up");

    // Undo restores previous order.
    ui.invoke_toast_acted();
    assert_eq!(card_titles(&ui), titles_before);

    // Filtered/search view disables manual movement controls.
    ui.invoke_query_edited("Note".into());
    assert!(!has(&ui, &format!("Move {second_title} up")), "filtered view hides Move up/down");
    ui.invoke_query_edited("".into());
    assert!(has(&ui, &format!("Move {second_title} up")));

    // Multi-select mode disables manual movement controls cleanly.
    ui.invoke_toggle_note_selected(id_a.as_str().into());
    assert!(!has(&ui, &format!("Move {second_title} up")), "multi-select hides Move up/down");
    ui.invoke_clear_selection();
    assert!(has(&ui, &format!("Move {second_title} up")));

    // Keep id_b & id_c referenced.
    assert_ne!(id_b, id_c);
    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

#[derive(Default)]
struct MockClipboardState {
    written_texts: Vec<String>,
    fail_write: bool,
    has_text: bool,
    has_image: bool,
    read_result: Option<Result<nlk_native::clipboard::ClipboardRead, String>>,
    read_calls: usize,
    barrier: Option<std::sync::Arc<std::sync::Barrier>>,
    finished: Option<std::sync::Arc<std::sync::Barrier>>,
}

struct MockClipboard {
    inner: std::sync::Mutex<MockClipboardState>,
}

impl MockClipboard {
    fn new() -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self { inner: std::sync::Mutex::new(MockClipboardState::default()) })
    }
}

impl nlk_native::clipboard::ClipboardAdapter for MockClipboard {
    fn write_text(&self, text: &str) -> Result<(), String> {
        let mut s = self.inner.lock().unwrap();
        if s.fail_write {
            return Err("Simulated clipboard busy".into());
        }
        s.written_texts.push(text.to_string());
        Ok(())
    }

    fn has_text(&self) -> bool {
        self.inner.lock().unwrap().has_text
    }

    fn has_image(&self) -> bool {
        self.inner.lock().unwrap().has_image
    }

    fn read_image_state(&self) -> Result<nlk_native::clipboard::ClipboardRead, String> {
        let (barrier, finished, res) = {
            let mut s = self.inner.lock().unwrap();
            s.read_calls += 1;
            let res = s.read_result.clone().unwrap_or(Ok(nlk_native::clipboard::ClipboardRead::Empty));
            (s.barrier.take(), s.finished.take(), res)
        };
        if let Some(b) = barrier {
            // Rendezvous 1: signal main thread that worker entered clipboard read.
            b.wait();
            // Rendezvous 2: wait until main thread finishes mutating account/editor state.
            b.wait();
        }
        let out = res;
        if let Some(f) = finished {
            // Signal main thread after preparing to return.
            f.wait();
        }
        out
    }
}

fn clipboard_copy_paste_ui_gating_and_account_isolation() {
    use nlk_native::clipboard::{ClipboardImage, ClipboardRead};

    let dir = temp_dir("clipboard-ui");
    let (ui, controller) = open(&dir);
    let mock = MockClipboard::new();
    controller.set_clipboard_for_tests(mock.clone());

    // Create a note with Unicode/RTL + an attached image, and open it.
    let (note_id, empty_id, checklist_id) = controller.with_service_for_tests(|svc| {
        let n = svc.create("ملاحظة Note", "Line 1\nLine 2 🚀").unwrap();
        svc.add_image(&n.id, &png(32, 32)).unwrap();
        let e = svc.create("", "").unwrap();
        let c = svc.create("Tasks", "").unwrap();
        svc.set_checklist(
            &c.id,
            vec![
                notelikeus_app::ChecklistItem { text: "Alpha".into(), is_checked: true, position: 1 },
                notelikeus_app::ChecklistItem { text: "Beta".into(), is_checked: false, position: 2 },
            ],
        )
        .unwrap();
        (n.id, e.id, c.id)
    });
    ui.invoke_query_edited("".into());

    // Opening and editing notes must never trigger background clipboard reads.
    controller.open_note(&note_id);
    assert_eq!(mock.inner.lock().unwrap().read_calls, 0, "no background clipboard polling");

    // Copy note text via accessible overflow menu action: includes title + body, excludes note ID and image bytes.
    press(&ui, "More note actions");
    press(&ui, "Copy note text");
    assert_eq!(ui.get_toast_text(), "Note copied to clipboard");
    {
        let s = mock.inner.lock().unwrap();
        assert_eq!(s.written_texts.last().unwrap(), "ملاحظة Note\n\nLine 1\nLine 2 🚀");
        assert!(!s.written_texts.last().unwrap().contains(&note_id));
    }

    // Clipboard write failure reports generic error without leaking note content.
    mock.inner.lock().unwrap().fail_write = true;
    press(&ui, "More note actions");
    press(&ui, "Copy note text");
    assert_eq!(ui.get_toast_text(), "Couldn't copy note text");
    assert!(!ui.get_toast_text().contains("ملاحظة"));
    mock.inner.lock().unwrap().fail_write = false;

    // Checklist note copies deterministic - [x] / - [ ] items.
    controller.open_note(&checklist_id);
    press(&ui, "More note actions");
    press(&ui, "Copy note text");
    assert_eq!(mock.inner.lock().unwrap().written_texts.last().unwrap(), "Tasks\n\n- [x] Alpha\n- [ ] Beta");

    // Empty note refuses to overwrite clipboard and reports "Nothing to copy".
    let writes_before = mock.inner.lock().unwrap().written_texts.len();
    controller.open_note(&empty_id);
    press(&ui, "More note actions");
    press(&ui, "Copy note text");
    assert_eq!(ui.get_toast_text(), "Nothing to copy");
    assert_eq!(mock.inner.lock().unwrap().written_texts.len(), writes_before);

    // Stale callback after account transition cannot copy prior account's note.
    let stale_gen = controller.with_service_for_tests(|svc| svc.account_generation());
    controller.with_service_for_tests(|svc| {
        svc.switch_account_for_tests("acct-copy").unwrap();
    });
    controller.reset_account_state_for_tests();
    controller.copy_note_text_with_generation(&note_id, stale_gen);
    assert_eq!(mock.inner.lock().unwrap().written_texts.len(), writes_before);
    controller.with_service_for_tests(|svc| svc.sign_out().unwrap());
    controller.reset_account_state_for_tests();

    // Image paste in active editor via accessible Paste image button + Ctrl+V routing.
    controller.open_note(&note_id);
    // In Read mode, Paste image is hidden and Ctrl+V image paste is gated off.
    assert!(!has(&ui, "Paste image"), "Read mode hides Paste image");
    press(&ui, "Edit note");
    assert!(has(&ui, "Paste image"), "Edit mode shows Paste image");
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_text = false;
        s.has_image = true;
        s.read_result = Some(Ok(ClipboardRead::Image(ClipboardImage::Encoded(png(24, 24)))));
    }
    press(&ui, "Paste image");
    assert_eq!(ui.get_toast_text(), "Image pasted from clipboard");
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 2);

    // Ctrl+V with image-only clipboard claims shortcut and pastes RGBA image (DIB path).
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_text = false;
        s.has_image = true;
        s.read_result =
            Some(Ok(ClipboardRead::Image(ClipboardImage::Rgba { width: 2, height: 2, pixels: vec![255; 16] })));
    }
    assert!(controller.try_ctrl_v_image_paste(), "Ctrl+V claims image-only clipboard");
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 3);

    // Ctrl+V with TextAndImage preserves normal text paste (returns false); explicit Paste image still pastes image.
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_text = true;
        s.has_image = true;
        s.read_result = Some(Ok(ClipboardRead::TextAndImage(ClipboardImage::Encoded(png(16, 16)))));
    }
    assert!(!controller.try_ctrl_v_image_paste(), "Ctrl+V prefers text paste when text is present");
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 3);
    press(&ui, "Paste image");
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 4);

    // Malformed / empty / unsupported clipboard shows clear error without mutating note.
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_text = false;
        s.has_image = true;
        s.read_result = Some(Ok(ClipboardRead::Image(ClipboardImage::Encoded(b"not-a-valid-png".to_vec()))));
    }
    press(&ui, "Paste image");
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 4);
    assert!(ui.get_toast_text().contains("supported image"));

    // Modal gating: options dialog open blocks Ctrl+V image paste and explicit paste.
    ui.set_options_open(true);
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_text = false;
        s.has_image = true;
        s.read_result = Some(Ok(ClipboardRead::Image(ClipboardImage::Encoded(png(16, 16)))));
    }
    assert!(!controller.try_ctrl_v_image_paste(), "modal open blocks image paste");
    controller.paste_clipboard_image(true);
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len()), 4);
    ui.set_options_open(false);

    // Diagnostics report never contains copied note text or clipboard payloads.
    controller.open_diagnostics();
    let diag = ui.get_diagnostics_report().to_string();
    assert!(!diag.contains("ملاحظة"));
    assert!(!diag.contains("Line 2"));
    ui.set_diagnostics_open(false);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

fn clipboard_async_lifecycle_fencing_and_concurrent_limits() {
    use nlk_native::clipboard::{ClipboardImage, ClipboardRead};
    use nlk_native::controller::Mode;
    use std::sync::{Arc, Barrier};

    let dir = temp_dir("clipboard-async-fence");
    let service = NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Threads);
    let mock = MockClipboard::new();
    controller.set_clipboard_for_tests(mock.clone());

    let (note_a, note_b) = controller
        .with_service_for_tests(|svc| (svc.create("Note A", "a").unwrap().id, svc.create("Note B", "b").unwrap().id));

    // 1. Account switch during in-flight clipboard read must NOT commit to either account.
    controller.open_note(&note_a);
    ui.set_editor_reading(false);
    let b1 = Arc::new(Barrier::new(2));
    let f1 = Arc::new(Barrier::new(2));
    {
        let mut s = mock.inner.lock().unwrap();
        s.read_result = Some(Ok(ClipboardRead::Image(ClipboardImage::Encoded(png(16, 16)))));
        s.barrier = Some(b1.clone());
        s.finished = Some(f1.clone());
    }
    controller.paste_clipboard_image(true);
    b1.wait(); // Worker is now mid-read.
    controller.with_service_for_tests(|svc| {
        svc.switch_account_for_tests("acct-fence").unwrap();
    });
    controller.reset_account_state_for_tests();
    b1.wait(); // Release worker.
    f1.wait(); // Worker ready to finish.
    // Wait briefly for worker thread to push into finished queue, then drain deterministically.
    std::thread::yield_now();
    for _ in 0..50 {
        controller.drain_background_for_tests();
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert_eq!(controller.with_service_for_tests(|svc| svc.list().len()), 0, "new account received nothing");
    controller.with_service_for_tests(|svc| svc.sign_out().unwrap());
    controller.reset_account_state_for_tests();
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_a).unwrap().images.len()), 0);

    // 2. Switching to Note B during in-flight paste on Note A commits to neither note.
    controller.open_note(&note_a);
    ui.set_editor_reading(false);
    let b2 = Arc::new(Barrier::new(2));
    let f2 = Arc::new(Barrier::new(2));
    {
        let mut s = mock.inner.lock().unwrap();
        s.barrier = Some(b2.clone());
        s.finished = Some(f2.clone());
    }
    controller.paste_clipboard_image(true);
    b2.wait();
    controller.open_note(&note_b);
    b2.wait();
    f2.wait();
    for _ in 0..50 {
        controller.drain_background_for_tests();
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_a).unwrap().images.len()), 0);
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_b).unwrap().images.len()), 0);

    // 3. Closing editor during in-flight paste discards result cleanly.
    controller.open_note(&note_a);
    ui.set_editor_reading(false);
    let b3 = Arc::new(Barrier::new(2));
    let f3 = Arc::new(Barrier::new(2));
    {
        let mut s = mock.inner.lock().unwrap();
        s.barrier = Some(b3.clone());
        s.finished = Some(f3.clone());
    }
    controller.paste_clipboard_image(true);
    b3.wait();
    controller.close_editor();
    b3.wait();
    f3.wait();
    for _ in 0..50 {
        controller.drain_background_for_tests();
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_a).unwrap().images.len()), 0);

    // 4. Concurrent paste requests near the 20-image limit: 19 existing + 1 in-flight blocks 2nd paste.
    controller.with_service_for_tests(|svc| {
        let p = png(8, 8);
        for _ in 0..19 {
            svc.add_image(&note_a, &p).unwrap();
        }
    });
    controller.open_note(&note_a);
    ui.set_editor_reading(false);
    let b4 = Arc::new(Barrier::new(2));
    let f4 = Arc::new(Barrier::new(2));
    {
        let mut s = mock.inner.lock().unwrap();
        s.barrier = Some(b4.clone());
        s.finished = Some(f4.clone());
    }
    controller.paste_clipboard_image(true);
    b4.wait();
    // Second concurrent paste while #1 is in-flight must be rejected immediately.
    controller.paste_clipboard_image(true);
    assert_eq!(ui.get_toast_text(), "A note can have at most 20 images.");
    b4.wait();
    f4.wait();
    for _ in 0..50 {
        controller.drain_background_for_tests();
        if controller.with_service_for_tests(|svc| svc.note(&note_a).unwrap().images.len()) == 20 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert_eq!(controller.with_service_for_tests(|svc| svc.note(&note_a).unwrap().images.len()), 20);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

/// A paste belongs to the note it was started in: a dialog opened over that note, or reading mode, before the
/// image is ready must not lose it, or the reason it failed, without a word.
fn a_paste_lands_under_a_dialog_or_in_reading_mode() {
    use nlk_native::clipboard::{ClipboardImage, ClipboardRead};
    use std::sync::{Arc, Barrier};
    use std::time::{Duration, Instant};

    let dir = temp_dir("clipboard-dialogs");
    let service = NotesService::open(&dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Threads);
    let mock = MockClipboard::new();
    controller.set_clipboard_for_tests(mock.clone());
    let note_id = controller.with_service_for_tests(|svc| {
        let note = svc.create("Note", "Some words").unwrap();
        svc.add_image(&note.id, &png(8, 8)).unwrap();
        note.id
    });
    let images = || controller.with_service_for_tests(|svc| svc.note(&note_id).unwrap().images.len());
    let picture = || ClipboardRead::Image(ClipboardImage::Encoded(png(16, 16)));

    // Pastes into the open note, runs `meanwhile` while the clipboard is being read, and returns the toast
    // that ends the paste (empty when nothing was said).
    let paste_during = |read: ClipboardRead, meanwhile: &dyn Fn()| {
        controller.open_note(&note_id);
        ui.set_editor_reading(false);
        ui.set_viewer_open(false);
        ui.set_settings_open(false);
        ui.set_toast_text("".into());
        let barrier = Arc::new(Barrier::new(2));
        {
            let mut s = mock.inner.lock().unwrap();
            s.read_result = Some(Ok(read));
            s.barrier = Some(barrier.clone());
        }
        controller.paste_clipboard_image(true);
        barrier.wait(); // The worker is now mid-read.
        meanwhile();
        barrier.wait(); // Let it finish.
        let deadline = Instant::now() + Duration::from_secs(5);
        while ui.get_toast_text().is_empty() && Instant::now() < deadline {
            controller.drain_background_for_tests();
            std::thread::sleep(Duration::from_millis(2));
        }
        ui.get_toast_text().to_string()
    };

    type Open = fn(&AppWindow);
    type IsOpen = fn(&AppWindow) -> bool;
    let openings: [(&str, Open, IsOpen); 6] = [
        ("note options", |ui| ui.invoke_open_options(), |ui| ui.get_options_open()),
        ("the reminder dialog", |ui| ui.invoke_open_reminder(), |ui| ui.get_reminder_open()),
        ("the link dialog", |ui| ui.invoke_open_link_dialog(0, 0), |ui| ui.get_link_dialog_open()),
        ("the picture viewer", |ui| ui.invoke_picture_opened(0), |ui| ui.get_viewer_open()),
        ("Settings", |ui| ui.invoke_settings_requested(), |ui| ui.get_settings_open()),
        ("reading mode", |ui| ui.invoke_read_requested(), |ui| ui.get_editor_reading()),
    ];
    for (name, open, is_open) in openings {
        let before = images();
        let toast = paste_during(picture(), &|| {
            open(&ui);
            assert!(is_open(&ui), "{name} opens during the paste");
        });
        assert_eq!(toast, "Image pasted from clipboard", "with {name} open");
        assert_eq!(images(), before + 1, "with {name} open");
        assert!(is_open(&ui), "the paste leaves {name} open");
    }

    // An image that can't be used says so there too.
    let before = images();
    let toast = paste_during(ClipboardRead::Unsupported, &|| ui.invoke_open_options());
    assert!(toast.contains("supported image"), "{toast:?}");
    assert_eq!(images(), before);

    // A note another device moved to the trash meanwhile still takes no picture, and says why.
    let toast = paste_during(picture(), &|| {
        controller.with_service_for_tests(|svc| svc.move_to_trash(&note_id).unwrap());
        ui.set_editor_mode(nlk_native::View::Trash);
    });
    assert_eq!(toast, "Restore this note from the trash before adding images.");
    assert_eq!(images(), before);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}

/// A paste asked for while a sync holds the notes waits for its end, by the button and by Ctrl+V alike.
fn a_paste_during_a_sync_waits_for_it() {
    use nlk_native::clipboard::{ClipboardImage, ClipboardRead};

    let dir = temp_dir("clipboard-sync");
    let (ui, controller) = open(&dir);
    let mock = MockClipboard::new();
    controller.set_clipboard_for_tests(mock.clone());
    {
        let mut s = mock.inner.lock().unwrap();
        s.has_image = true;
        s.read_result = Some(Ok(ClipboardRead::Image(ClipboardImage::Encoded(png(16, 16)))));
    }
    let (note_id, other_id) = controller.with_service_for_tests(|svc| {
        (svc.create("Note", "Some words").unwrap().id, svc.create("Other", "More words").unwrap().id)
    });
    let images = |id: &str| controller.with_service_for_tests(|svc| svc.note(id).unwrap().images.len());
    // Opens the note for editing, runs `meanwhile` as if a sync held the notes, and returns the toast after it.
    let during_a_sync = |meanwhile: &dyn Fn()| {
        controller.open_note(&note_id);
        ui.set_editor_reading(false);
        ui.set_toast_text("".into());
        controller.while_a_sync_holds_the_notes_for_tests(|| {
            meanwhile();
            assert_eq!(ui.get_toast_text(), "", "nothing is pasted before the sync ends");
        });
        ui.get_toast_text().to_string()
    };

    let toast = during_a_sync(&|| assert!(controller.try_ctrl_v_image_paste(), "Ctrl+V takes the image"));
    assert_eq!((toast.as_str(), images(&note_id)), ("Image pasted from clipboard", 1));

    // Reading mode does not wait for the sync, so it is there first.
    let toast = during_a_sync(&|| {
        ui.invoke_image_paste_requested();
        ui.invoke_read_requested();
        assert!(ui.get_editor_reading());
    });
    assert_eq!((toast.as_str(), images(&note_id)), ("Image pasted from clipboard", 2));
    assert!(ui.get_editor_reading(), "the paste leaves reading mode on");

    // Text is still the text field's to paste.
    mock.inner.lock().unwrap().has_text = true;
    during_a_sync(&|| assert!(!controller.try_ctrl_v_image_paste(), "Ctrl+V leaves text alone"));
    mock.inner.lock().unwrap().has_text = false;

    // Another note is open by the time the sync ends: the picture goes to neither.
    during_a_sync(&|| {
        ui.invoke_image_paste_requested();
        controller.open_note(&other_id);
    });
    assert_eq!((images(&note_id), images(&other_id)), (2, 0));

    // The sync moved the note to the trash: it takes no picture, and says why.
    let toast = during_a_sync(&|| {
        ui.invoke_image_paste_requested();
        controller.with_service_for_tests(|svc| svc.move_to_trash(&note_id).unwrap());
    });
    assert_eq!(toast, "Restore this note from the trash before adding images.");
    assert_eq!(images(&note_id), 2);

    close_for_restart(ui, controller);
    remove_test_dir(dir);
}
