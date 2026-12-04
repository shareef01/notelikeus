//! Where the keyboard focus goes after the window rebuilds or closes something, in the real `AppWindow`
//! (docs/audits/2026-12-04/REPORT.md):
//! - UX27-34: closing a note puts the focus on that note's card, not on the window;
//! - UX27-27: a refresh (every sync, every picture that loads) rebuilds the cards, and the card that had
//!   the focus keeps it;
//! - UX27-31: closing a dialog opened from the editor puts the focus back in the note;
//! - UX27-29: the sidebar's Collapse button and the Filters sheet's colours work from the keyboard.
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
use slint::platform::{Key, PointerEventButton, WindowEvent};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-focus-{name}-{}", std::process::id()));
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

/// Draws a frame, so `if` elements are created and their `init` runs, as on screen.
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

fn click(ui: &AppWindow, label: &str) {
    let e = element(ui, label);
    let (p, s) = (e.absolute_position(), e.size());
    let position = slint::LogicalPosition::new(p.x + s.width / 2.0, p.y + s.height / 2.0);
    ui.window().dispatch_event(WindowEvent::PointerMoved { position });
    ui.window().dispatch_event(WindowEvent::PointerPressed { position, button: PointerEventButton::Left });
    ui.window().dispatch_event(WindowEvent::PointerReleased { position, button: PointerEventButton::Left });
    settle(ui);
}

/// The accessible label of the item with the keyboard focus, or "" when nothing (or the window) has it.
fn focused_label(ui: &AppWindow) -> String {
    let inner = WindowInner::from_pub(ui.window());
    let item = inner.focus_item.borrow().upgrade();
    item.and_then(|item| item.accessible_string_property(AccessibleStringProperty::Label))
        .map(|s| s.to_string())
        .unwrap_or_default()
}

fn render(ui: &AppWindow, name: &str) {
    let frame = ui.window().take_snapshot().expect("the software renderer draws a frame");
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

fn add_note(ui: &AppWindow, title: &str) {
    press(ui, "New note");
    ui.set_editor_title(title.into());
    ui.set_editor_body("Body".into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    press(ui, "Back to notes");
}

#[test]
fn the_focus_stays_where_the_user_is() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("focus");
    let (ui, controller) = open(&dir);
    ui.window().set_size(slint::LogicalSize::new(1280.0, 900.0));
    add_note(&ui, "Garden");
    add_note(&ui, "Taxes");

    // UX27-34: back on the card of the note that was open.
    press(&ui, "Garden");
    assert!(ui.get_editor_open());
    press(&ui, "Back to notes");
    assert_eq!(focused_label(&ui), "Garden", "closing a note focuses its card");

    // UX27-27: a refresh builds new cards; the focus moves to the new card for the same note.
    controller.refresh();
    settle(&ui);
    assert_eq!(focused_label(&ui), "Garden", "a refresh keeps the focused card focused");
    render(&ui, "focus-card-after-refresh");

    // UX27-31: Esc on Insert link goes back to the note's words, so typing carries on. An existing
    // note opens for reading, where Insert link isn't offered: edit it first.
    press(&ui, "Garden");
    press(&ui, "Edit note");
    assert!(!ui.get_editor_reading());
    ui.set_link_dialog_open(true);
    settle(&ui);
    key(&ui, Key::Escape);
    assert!(!ui.get_link_dialog_open());
    assert!(ui.get_editor_open(), "Esc closed only the dialog");
    assert_eq!(focused_label(&ui), "Note", "the note's body has the focus again");
    press(&ui, "Back to notes");

    // UX27-29: the Collapse button takes the focus and answers Enter.
    click(&ui, "Collapse sidebar");
    assert!(ui.get_sidebar_collapsed());
    assert_eq!(focused_label(&ui), "Expand sidebar", "the button keeps the focus");
    render(&ui, "focus-collapse-button");
    key(&ui, Key::Return);
    assert!(!ui.get_sidebar_collapsed(), "Enter expands it again");

    // UX27-29: a colour in the Filters sheet takes the focus and answers Space.
    ui.set_filters_open(true);
    settle(&ui);
    click(&ui, "Red");
    assert_eq!(focused_label(&ui), "Red");
    render(&ui, "focus-filter-swatch");
    let ticked = element(&ui, "Red").accessible_checked();
    key(&ui, Key::Space);
    assert_ne!(element(&ui, "Red").accessible_checked(), ticked, "Space toggles the colour");
    std::fs::remove_dir_all(dir).unwrap();
}
