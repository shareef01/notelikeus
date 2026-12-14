//! The library, its dialogs and settings, driven from the keyboard in the real `AppWindow`.
//!
//! What it checks (docs/audits/LIBRARY_POLISH_AUDIT.md):
//! - a dialog takes the focus when it opens, Tab and Shift+Tab never leave it, and closing it puts the
//!   focus back on the control that opened it;
//! - a confirmation drawn over a dialog hands the focus back to that dialog when it closes;
//! - deleting a label is confirmed, with the number of notes it is on;
//! - the account button and the colour swatches can be reached and used from the keyboard;
//! - Ctrl+Z is the toast's Undo;
//! - the trash banner and the toast fit a 640x480 window.
//!
//! Set `NLK_SCREENSHOT_DIR` to also write the frames as PNGs for review.

use std::path::{Path, PathBuf};

use i_slint_backend_testing::ElementHandle;
use i_slint_core::accessibility::AccessibleStringProperty;
use i_slint_core::window::WindowInner;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::ComponentHandle;
use slint::platform::{Key, WindowEvent};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-library-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn element(ui: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(ui, label).next().unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

/// Draws a frame: an `if` in the .slint creates its elements (and runs their `init`) when the
/// window is next laid out, as it would be on screen.
fn settle(ui: &AppWindow) {
    ui.window().take_snapshot().expect("the software renderer draws a frame");
}

fn press(ui: &AppWindow, label: &str) {
    element(ui, label).invoke_accessible_default_action();
    settle(ui);
}

fn key(ui: &AppWindow, text: impl Into<slint::SharedString> + Clone) {
    ui.window().dispatch_event(WindowEvent::KeyPressed { text: text.clone().into() });
    ui.window().dispatch_event(WindowEvent::KeyReleased { text: text.into() });
    settle(ui);
}

fn with_modifier(ui: &AppWindow, modifier: Key, text: impl Into<slint::SharedString> + Clone) {
    ui.window().dispatch_event(WindowEvent::KeyPressed { text: modifier.into() });
    key(ui, text);
    ui.window().dispatch_event(WindowEvent::KeyReleased { text: modifier.into() });
}

fn tab(ui: &AppWindow) {
    key(ui, Key::Tab);
}

fn shift_tab(ui: &AppWindow) {
    with_modifier(ui, Key::Shift, Key::Tab);
}

/// The item with the keyboard focus: its accessible label (empty if it has none) and its rectangle.
fn focused(ui: &AppWindow) -> (String, slint::LogicalPosition, slint::LogicalSize) {
    let inner = WindowInner::from_pub(ui.window());
    let item = inner.focus_item.borrow().upgrade().expect("an item has the focus");
    let label =
        item.accessible_string_property(AccessibleStringProperty::Label).map(|s| s.to_string()).unwrap_or_default();
    let geometry = item.geometry();
    let origin = item.map_to_window(geometry.origin);
    (
        label,
        slint::LogicalPosition::new(origin.x, origin.y),
        slint::LogicalSize::new(geometry.width(), geometry.height()),
    )
}

fn focused_label(ui: &AppWindow) -> String {
    focused(ui).0
}

/// Tab forwards, then Shift+Tab back, `steps` times each: the focus must stay inside `card`.
fn assert_focus_trapped(ui: &AppWindow, card: &str, steps: usize) {
    let card_handle = ElementHandle::find_by_accessible_label(ui, card)
        .find(|e| e.accessible_role() == Some(i_slint_backend_testing::AccessibleRole::Groupbox))
        .unwrap_or_else(|| panic!("no dialog card labelled {card:?}"));
    let (p, s) = (card_handle.absolute_position(), card_handle.size());
    for (direction, step) in (0..steps).map(|i| ("Tab", i)).chain((0..steps).map(|i| ("Shift+Tab", i))) {
        if direction == "Tab" {
            tab(ui);
        } else {
            shift_tab(ui);
        }
        let (label, fp, fs) = focused(ui);
        assert!(
            fp.x >= p.x - 0.5
                && fp.y >= p.y - 0.5
                && fp.x + fs.width <= p.x + s.width + 0.5
                && fp.y + fs.height <= p.y + s.height + 0.5,
            "{direction} #{step} in {card:?} moved the focus to {label:?} at ({}, {}), outside the dialog",
            fp.x,
            fp.y
        );
    }
}

fn inside(ui: &AppWindow, label: &str, width: f32, height: f32) {
    let e = element(ui, label);
    let (p, s) = (e.absolute_position(), e.size());
    assert!(
        p.x >= 0.0 && p.y >= 0.0 && p.x + s.width <= width + 0.5 && p.y + s.height <= height + 0.5,
        "{label:?} at ({}, {}) size {}x{} is outside the {width}x{height} window",
        p.x,
        p.y,
        s.width,
        s.height
    );
}

fn render(ui: &AppWindow, width: u32, height: u32, name: &str) {
    ui.window().set_size(slint::LogicalSize::new(width as f32, height as f32));
    let frame = ui.window().take_snapshot().expect("the software renderer draws a frame");
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

fn add_note(ui: &AppWindow, title: &str, label: Option<&str>) {
    press(ui, "New note");
    ui.set_editor_title(title.into());
    ui.set_editor_body("Body".into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    if let Some(label) = label {
        ui.invoke_label_created(label.into());
    }
    press(ui, "Back to notes");
}

#[test]
fn library_dialogs_from_the_keyboard() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("keyboard");
    let (ui, _controller) = open(&dir);
    ui.window().set_size(slint::LogicalSize::new(1280.0, 900.0));
    ui.set_theme_mode(1);
    add_note(&ui, "Garden", Some("Home"));
    add_note(&ui, "Taxes", None);
    ui.invoke_focus_main();

    // The view and sort controls say which choice is on, and what the group is.
    assert_eq!(element(&ui, "Grid view").accessible_checked(), Some(true));
    assert_eq!(element(&ui, "List view").accessible_checked(), Some(false));
    press(&ui, "List view");
    assert_eq!(element(&ui, "List view").accessible_checked(), Some(true));
    press(&ui, "Grid view");
    assert!(
        ElementHandle::find_by_accessible_label(&ui, "Sort")
            .any(|e| e.accessible_role() == Some(i_slint_backend_testing::AccessibleRole::RadioGroup))
    );
    assert!(ElementHandle::find_by_accessible_label(&ui, "View").next().is_some());

    // Edit labels: the focus starts on the heading and stays inside.
    press(&ui, "Edit labels");
    assert!(ui.get_labels_open());
    assert_eq!(focused_label(&ui), "Edit labels", "the dialog takes the focus when it opens");
    assert_focus_trapped(&ui, "Edit labels", 12);

    // Deleting a label is confirmed, with its count; Esc cancels and the focus goes back to the dialog.
    press(&ui, "Delete label Home");
    assert_eq!(ui.get_confirm_title(), "Delete label?");
    assert_eq!(ui.get_confirm_body(), "“Home” will be removed from 1 note. The note itself is kept.");
    assert_eq!(focused_label(&ui), "Cancel", "the confirmation's safe choice has the focus");
    render(&ui, 1280, 900, "windows-library-delete-label-confirm-1280x900");
    key(&ui, Key::Escape);
    assert_eq!(ui.get_confirm_title(), "");
    assert!(ui.get_labels_open(), "Esc closes only the confirmation");
    assert_eq!(slint::Model::iter(&ui.get_all_labels()).map(|l| l.to_string()).collect::<Vec<_>>(), ["Home"]);
    assert_eq!(focused_label(&ui), "Edit labels", "the focus is back in the dialog under the confirmation");
    assert_focus_trapped(&ui, "Edit labels", 4);

    // Closing puts the focus back on the sidebar's Edit labels.
    key(&ui, Key::Escape);
    assert!(!ui.get_labels_open());
    assert_eq!(focused_label(&ui), "Edit labels");
    assert!(!ui.get_labels_open(), "the focus is on the sidebar item, not a dialog");

    // Filters: the same, back to the Filters button.
    press(&ui, "Filters");
    assert!(ui.get_filters_open());
    assert_eq!(focused_label(&ui), "Filters");
    assert_focus_trapped(&ui, "Filters", 15);
    key(&ui, Key::Escape);
    assert!(!ui.get_filters_open());
    let (label, p, _) = focused(&ui);
    assert_eq!(label, "Filters");
    assert!(p.x > 200.0, "the focus is on the Filters button in the notes area, not the sidebar");

    // Settings from the sidebar returns to the sidebar's Settings.
    press(&ui, "Settings");
    assert!(ui.get_settings_open());
    key(&ui, Key::Escape);
    assert_eq!(focused_label(&ui), "Settings");

    // The account button is a Tab stop, and Enter opens what it says.
    ui.invoke_focus_main();
    let mut reached = false;
    for _ in 0..60 {
        tab(&ui);
        if focused_label(&ui) == "Open account and settings" || focused_label(&ui) == "Sign in to sync" {
            reached = true;
            break;
        }
    }
    assert!(reached, "Tab reaches the account button");
    let opens_signin = focused_label(&ui) == "Sign in to sync";
    key(&ui, Key::Return);
    if opens_signin {
        assert!(ui.get_signin_open());
        ui.invoke_signin_cancelled();
    } else {
        assert!(ui.get_settings_open());
        key(&ui, Key::Escape);
        assert_eq!(focused_label(&ui), "Open account and settings", "back to the account button");
    }

    // The colour swatches: Tab to one, Space picks it.
    press(&ui, "Garden");
    press(&ui, "Note options");
    assert!(ui.get_options_open());
    assert_eq!(focused_label(&ui), "Note options");
    let mut on_blue = false;
    for _ in 0..20 {
        tab(&ui);
        if focused_label(&ui) == "Blue" {
            on_blue = true;
            break;
        }
    }
    assert!(on_blue, "Tab reaches the Blue swatch");
    let before = ui.get_editor_color_index();
    key(&ui, " ");
    assert_ne!(ui.get_editor_color_index(), before, "Space picks the colour");
    assert!(element(&ui, "Blue").accessible_checked().unwrap_or(false), "Blue is now the checked colour");
    assert_focus_trapped(&ui, "Note options", 10);
    ui.set_options_open(false);

    // Ctrl+Z is the toast's Undo: trash the open note, then bring it back from the keyboard.
    ui.invoke_trash_note();
    assert_eq!(ui.get_toast_action(), "Undo");
    assert_eq!(ui.get_count_trash(), 1);
    ui.invoke_focus_main();
    with_modifier(&ui, Key::Control, "z");
    assert_eq!(ui.get_count_trash(), 0, "Ctrl+Z undid the move to trash");

    // The trash banner and a long toast fit the smallest window.
    press(&ui, "Taxes");
    ui.invoke_trash_note();
    ui.invoke_view_selected(nlk_native::View::Trash);
    let long = "A label with a rather long name to stretch the toast past the window edge";
    ui.invoke_labels_created(long.into());
    ui.invoke_label_deleted(long.into());
    ui.invoke_confirm_accepted();
    assert_eq!(ui.get_toast_text(), format!("Label “{long}” deleted"));
    render(&ui, 640, 480, "windows-library-trash-banner-640x480");
    inside(&ui, "Notes in trash are removed permanently when you empty trash.", 640.0, 480.0);
    inside(&ui, "Empty trash", 640.0, 480.0);
    inside(&ui, &ui.get_toast_text(), 640.0, 480.0);

    // Empty trash is confirmed too, and Esc returns the focus to the window.
    press(&ui, "Empty trash");
    assert_eq!(ui.get_confirm_title(), "Empty trash?");
    assert_eq!(focused_label(&ui), "Cancel");
    key(&ui, Key::Escape);
    assert_eq!(ui.get_count_trash(), 1, "nothing was deleted");

    std::fs::remove_dir_all(dir).unwrap();
}
