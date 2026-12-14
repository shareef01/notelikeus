//! Rendered-window checks for the Windows text-size setting (Settings → Accessibility → Text size): the
//! real `AppWindow`, drawn by Slint's software renderer, with every type role scaled (`Type.scale`).
//!
//! What it asserts (no reference images, so a font or anti-aliasing change cannot fail it):
//! - the factor reaches the type roles: a title is drawn taller at 2.0 than at 1.0;
//! - at a 2.0 factor, the controls the library, settings, the editor and the dialogs must never lose lie
//!   inside the window, from the 640x480 minimum to 2560x1440, in light and dark.
//!
//! Set `NLK_SCREENSHOT_DIR` to also write each frame as a PNG for review (docs/audits/…), at 1.0, 1.5,
//! 2.0 and 2.25.

use std::path::{Path, PathBuf};

use i_slint_backend_testing::ElementHandle;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode, apply_text_scale};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::ComponentHandle;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-text-scale-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// The last element with this label, for its geometry: a dialog is declared after the screen under it, so
/// where both carry a label (the editor's "Set reminder" icon and the reminder dialog's button) the
/// dialog's is checked.
fn find(ui: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(ui, label).last().unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn press(ui: &AppWindow, label: &str) {
    ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
        .invoke_accessible_default_action();
}

fn open(dir: &Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn add_note(ui: &AppWindow, title: &str, body: &str) {
    press(ui, "New note");
    ui.set_editor_title(title.into());
    ui.set_editor_body(body.into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    press(ui, "Back to notes");
}

fn render(ui: &AppWindow, width: u32, height: u32) -> slint::SharedPixelBuffer<slint::Rgba8Pixel> {
    let window = ui.window();
    window.set_size(slint::LogicalSize::new(width as f32, height as f32));
    let frame = window.take_snapshot().expect("the software renderer draws a frame");
    assert_eq!((frame.width(), frame.height()), (width, height), "frame size at {width}x{height}");
    frame
}

fn inside(ui: &AppWindow, label: &str, width: u32, height: u32, context: &str) {
    let element = find(ui, label);
    let (p, s) = (element.absolute_position(), element.size());
    assert!(
        p.x >= -0.5
            && p.y >= -0.5
            && p.x + s.width <= width as f32 + 0.5
            && p.y + s.height <= height as f32 + 0.5
            && s.width > 0.0
            && s.height > 0.0,
        "{label:?} at ({}, {}) size {}x{} is outside the {width}x{height} window ({context})",
        p.x,
        p.y,
        s.width,
        s.height
    );
}

/// Like `inside`, but for a control that may first need scrolling to: a dialog taller than a small
/// window scrolls, so its buttons must be reachable with the mouse wheel rather than on screen at once.
fn reachable(ui: &AppWindow, label: &str, width: u32, height: u32, context: &str) {
    let centre = slint::LogicalPosition::new(width as f32 / 2.0, height as f32 / 2.0);
    for _ in 0..12 {
        if let Some(element) = ElementHandle::find_by_accessible_label(ui, label).last() {
            let (p, s) = (element.absolute_position(), element.size());
            if p.y >= -0.5 && p.y + s.height <= height as f32 + 0.5 {
                break;
            }
        }
        ui.window().dispatch_event(slint::platform::WindowEvent::PointerScrolled {
            position: centre,
            delta_x: 0.0,
            delta_y: -120.0,
        });
        ui.window().take_snapshot().unwrap();
    }
    inside(ui, label, width, height, context);
}

/// Asserts that `label` lies across inside the element labelled `card` (a dialog's card).
fn across(ui: &AppWindow, label: &str, card: &str, context: &str) {
    let (e, c) = (find(ui, label), find(ui, card));
    let (ex, ew, cx, cw) = (e.absolute_position().x, e.size().width, c.absolute_position().x, c.size().width);
    assert!(
        ex >= cx - 0.5 && ex + ew <= cx + cw + 0.5,
        "{label:?} spans x {ex}..{} outside its card {card:?} at {cx}..{} ({context})",
        ex + ew,
        cx + cw
    );
}

fn save(frame: &slint::SharedPixelBuffer<slint::Rgba8Pixel>, name: &str) {
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

/// One screen to check: how to open it, the labels that must stay inside the window, how to close it.
struct Screen {
    name: &'static str,
    open: fn(&AppWindow),
    essential: &'static [&'static str],
    /// For a dialog, its title: the essential controls must also lie across inside its card, where
    /// anything wider is clipped.
    card: Option<&'static str>,
    close: fn(&AppWindow),
}

const SIZES: [(u32, u32); 5] = [(640, 480), (800, 600), (1280, 720), (1920, 1080), (2560, 1440)];

fn screens() -> Vec<Screen> {
    vec![
        Screen {
            name: "library",
            open: |_| {},
            essential: &["New note", "Search notes", "Filters"],
            card: None,
            close: |_| {},
        },
        Screen {
            name: "settings",
            open: |ui| ui.invoke_settings_requested(),
            essential: &["Back from settings", "Dark"],
            card: None,
            close: |ui| press(ui, "Back from settings"),
        },
        Screen {
            name: "about",
            open: |ui| {
                // Opened directly: at large text the About button is scrolled out of the settings page, and
                // the sidebar's Settings row out of its scrolling list, where an element lookup cannot see them.
                ui.invoke_settings_requested();
                ui.set_about_open(true);
            },
            essential: &["About Notelikeus", "Done"],
            card: Some("About Notelikeus"),
            close: |ui| {
                ui.set_about_open(false);
                press(ui, "Back from settings");
            },
        },
        Screen {
            name: "sign-in",
            open: |ui| ui.set_signin_open(true),
            essential: &["Email", "Send code"],
            card: Some("Sign in to Notelikeus"),
            close: |ui| ui.set_signin_open(false),
        },
        Screen {
            name: "confirm",
            open: |ui| {
                ui.set_confirm_title("Empty trash?".into());
                ui.set_confirm_body("Every note in the trash will be deleted for good. This cannot be undone.".into());
                ui.set_confirm_action("Empty trash".into());
            },
            essential: &["Empty trash", "Cancel"],
            card: Some("Empty trash?"),
            close: |ui| ui.set_confirm_title("".into()),
        },
        Screen {
            name: "reading",
            open: |ui| press(ui, "Weekend plans"),
            essential: &["Back to notes", "Edit note", "Pin", "Save status"],
            card: None,
            close: |ui| press(ui, "Back to notes"),
        },
        Screen {
            name: "editor",
            open: |ui| {
                press(ui, "Weekend plans");
                press(ui, "Edit note");
            },
            essential: &["Back to notes", "Pin", "More note actions", "Bold", "Read note", "Save status"],
            card: None,
            close: |ui| press(ui, "Back to notes"),
        },
        Screen {
            name: "reminder",
            open: |ui| {
                press(ui, "Weekend plans");
                ui.set_reminder_open(true);
            },
            essential: &["In 1 hour", "Tomorrow 9:00", "Next week", "Cancel", "Set reminder"],
            card: Some("Set a reminder"),
            close: |ui| {
                ui.set_reminder_open(false);
                press(ui, "Back to notes");
            },
        },
    ]
}

#[test]
fn text_size_scales_the_type_and_the_essential_controls_stay_inside_the_window() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("matrix");
    let (ui, _controller) = open(&dir);
    ui.window().set_size(slint::LogicalSize::new(1280.0, 900.0));
    add_note(
        &ui,
        "Weekend plans",
        "Leave **Friday after lunch** so we miss the traffic.\n\n- Book the cabin\n- Pack the camera",
    );
    add_note(&ui, "Reading notes on everyday design", "Affordances vs signifiers: a flat plate says push.");
    add_note(&ui, "Packing list", "- [ ] Passport\n- [x] Phone charger\n- [ ] Rain jacket");

    // The factor reaches the type: a note card, whose height follows its text, grows with it.
    render(&ui, 1280, 720);
    let at_one = find(&ui, "Weekend plans").size().height;
    apply_text_scale(&ui, 2.0);
    render(&ui, 1280, 720);
    assert!(ui.get_text_scale() == 2.0);
    let at_two = find(&ui, "Weekend plans").size().height;
    assert!(at_two > at_one * 1.4, "a note card grows with its text: {at_one} at 1.0, {at_two} at 2.0");

    let review = std::env::var_os("NLK_SCREENSHOT_DIR").is_some();
    let factors: &[f32] = if review { &[1.0, 1.5, 2.0, 2.25] } else { &[2.0] };
    for theme in [1, 2] {
        ui.set_theme_mode(theme);
        let theme_name = if theme == 1 { "light" } else { "dark" };
        for &factor in factors {
            apply_text_scale(&ui, factor);
            let percent = (factor * 100.0).round() as u32;
            for screen in screens() {
                (screen.open)(&ui);
                for (w, h) in SIZES {
                    let frame = render(&ui, w, h);
                    // Saved before the checks, so a failing size leaves its frame to look at.
                    if review && (theme == 1 || w == 640) {
                        save(&frame, &format!("text-{percent}-{}-{theme_name}-{w}x{h}", screen.name));
                    }
                    if factor >= 2.0 {
                        let context = format!("{} at {percent}% text, {theme_name}", screen.name);
                        for label in screen.essential {
                            reachable(&ui, label, w, h, &context);
                            if let Some(card) = screen.card {
                                across(&ui, label, card, &context);
                            }
                        }
                    }
                }
                render(&ui, 1280, 900);
                (screen.close)(&ui);
            }
        }
    }

    std::fs::remove_dir_all(dir).unwrap();
}
