//! Rendered-window checks for the native app: the real `AppWindow`, drawn by Slint's software renderer
//! in the testing backend, at the window sizes and scale factors the design review checks by eye.
//!
//! What it asserts (no reference images, so a font or anti-aliasing change cannot fail it):
//! - every size renders a frame of the expected pixel size;
//! - the controls that must never be lost — "New note" and the search field — lie inside the window;
//! - under a Windows contrast theme the canvas is drawn in the system window colour, not the app palette.
//!
//! Set `NLK_SCREENSHOT_DIR` to also write each frame as a PNG for review (docs/audits/…).

use std::path::{Path, PathBuf};

use i_slint_backend_testing::ElementHandle;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::ComponentHandle;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-screens-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn press(ui: &AppWindow, label: &str) {
    let element = ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    element.invoke_accessible_default_action();
}

fn open(dir: &Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn add_note(ui: &AppWindow, title: &str, body: &str, colour: Option<&str>, pin: bool) {
    press(ui, "New note");
    ui.set_editor_title(title.into());
    ui.set_editor_body(body.into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    if let Some(colour) = colour {
        press(ui, "Note options");
        press(ui, colour);
        ui.set_options_open(false);
    }
    if pin {
        press(ui, "Pin");
    }
    press(ui, "Back to notes");
}

/// Sets the logical window size, then renders a frame at 1x.
///
/// Display scaling is covered through the logical size it produces (a 1920x1080 screen at 200% is a
/// 960x540 window), which is what decides layout. The testing backend does not apply a changed scale
/// factor to its snapshot buffer consistently, so 2x pixel density itself (text crispness) is not drawn.
fn render(ui: &AppWindow, width: u32, height: u32) -> slint::SharedPixelBuffer<slint::Rgba8Pixel> {
    let window = ui.window();
    window.set_size(slint::LogicalSize::new(width as f32, height as f32));
    let frame = window.take_snapshot().expect("the software renderer draws a frame");
    assert_eq!((frame.width(), frame.height()), (width, height), "frame size at {width}x{height}");
    frame
}

fn inside(ui: &AppWindow, label: &str, width: u32, height: u32) {
    let element = ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    let (p, s) = (element.absolute_position(), element.size());
    assert!(
        p.x >= 0.0 && p.y >= 0.0 && p.x + s.width <= width as f32 + 0.5 && p.y + s.height <= height as f32 + 0.5,
        "{label:?} at ({}, {}) size {}x{} is outside the {width}x{height} window",
        p.x,
        p.y,
        s.width,
        s.height
    );
}

fn save(frame: &slint::SharedPixelBuffer<slint::Rgba8Pixel>, name: &str) {
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

#[test]
fn the_window_renders_at_every_reviewed_size_scale_and_theme() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("matrix");
    let (ui, controller) = open(&dir);
    ui.window().set_size(slint::LogicalSize::new(1280.0, 900.0));
    let shopping = "## Shopping\n\n> **Check the pantry** before leaving.\n>\n> > Bring a reusable bag.\n\n- Oat milk\n\n  ```text\n  2 cartons\n    keep one chilled\n  ```\n\n- Sourdough\n- Lemons\n\n```text\n# shopping reminder\n    check quantities\n```\n\n---\n\n## Sunday lunch\n\nKeep the **shopping list** handy while planning the week.";
    add_note(&ui, "Weekend groceries", shopping, Some("Yellow"), true);
    add_note(
        &ui,
        "Reading notes on everyday design",
        "Affordances vs signifiers. A flat plate says push; a handle says pull, and people pull it anyway.",
        None,
        false,
    );
    add_note(&ui, "Packing list", "- [ ] Passport\n- [x] Phone charger\n- [ ] Rain jacket", Some("Blue"), false);
    add_note(&ui, "Groceries", "Short title test", Some("Green"), false);

    for theme in [1, 2] {
        ui.set_theme_mode(theme);
        let theme_name = if theme == 1 { "light" } else { "dark" };
        // 800x600 … 1920x1080 at 100%; 960x540 = 1920x1080 at 200%; 853x480 = 1280x720 at 150%;
        // 640x480 = the window's minimum size.
        for (w, h) in [(800, 600), (1024, 768), (1280, 720), (1920, 1080), (960, 540), (853, 480), (640, 480)] {
            let frame = render(&ui, w, h);
            // Saved before the checks, so a failing size leaves its frame to look at.
            save(&frame, &format!("windows-{theme_name}-{w}x{h}"));
            inside(&ui, "New note", w, h);
            inside(&ui, "Search notes", w, h);
        }
        render(&ui, 1280, 900);
        press(&ui, "Weekend groceries");
        for (w, h) in [(640, 480), (1280, 720)] {
            let frame = render(&ui, w, h);
            inside(&ui, "Back to notes", w, h);
            inside(&ui, "Edit note", w, h);
            inside(&ui, "Shopping", w, h);
            if w == 1280 {
                inside(&ui, "Check the pantry before leaving.", w, h);
                inside(&ui, "Bring a reusable bag.", w, h);
                inside(&ui, "# shopping reminder\n    check quantities", w, h);
                inside(&ui, "Divider", w, h);
            }
            save(&frame, &format!("document-{theme_name}-{w}x{h}"));
        }
        press(&ui, "Edit note");
        assert_eq!(ui.get_editor_body(), shopping);
        press(&ui, "Back to notes");

        press(&ui, "Settings");
        for (w, h) in [(640, 480), (1280, 720)] {
            let frame = render(&ui, w, h);
            inside(&ui, "Back from settings", w, h);
            inside(&ui, "Dark", w, h);
            save(&frame, &format!("settings-{theme_name}-{w}x{h}"));
        }
        press(&ui, "Back from settings");
    }

    // A dark contrast theme: the canvas must be the system window colour, and the controls still fit.
    let colors = nlk_native::contrast::SystemColors {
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
    let frame = render(&ui, 1280, 720);
    inside(&ui, "New note", 1280, 720);
    let corner = frame.as_slice()[(frame.height() as usize - 2) * frame.width() as usize + frame.width() as usize - 2];
    assert_eq!((corner.r, corner.g, corner.b), (0, 0, 0), "the canvas uses the contrast theme's window colour");
    save(&frame, "windows-contrast-1280x720");
    nlk_native::controller::apply_contrast(&ui, None);

    ui.set_theme_mode(1);
    press(&ui, "New note");
    ui.set_editor_title("Field notes".into());
    ui.set_editor_body("First stop: the river.\n\nNext stop: the trail.".into());
    ui.invoke_editor_edited();
    let photo = image::RgbaImage::from_pixel(600, 300, image::Rgba([36, 112, 128, 255]));
    let mut png = std::io::Cursor::new(Vec::new());
    photo.write_to(&mut png, image::ImageFormat::Png).unwrap();
    controller.add_image_bytes(png.get_ref());
    let editing = render(&ui, 640, 480);
    inside(&ui, "Place after cursor paragraph for picture 1", 640, 480);
    save(&editing, "windows-inline-picture-edit-640x480");
    press(&ui, "Place after cursor paragraph for picture 1");
    let reading = render(&ui, 1280, 720);
    inside(&ui, "First stop: the river.", 1280, 720);
    inside(&ui, "Picture 1 of 1", 1280, 720);
    inside(&ui, "Next stop: the trail.", 1280, 720);
    save(&reading, "windows-inline-picture-read-1280x720");
    press(&ui, "Back to notes");

    // The guest-notes question after sign-in (AUD-11): three choices, none destructive-styled, all in
    // the window at the smallest size. Set as `offer_guest_notes` sets it; the decision logic itself is
    // covered by notelikeus-app's guest tests.
    ui.set_confirm_title("Notes from guest mode".into());
    ui.set_confirm_body("This device has 2 notes and 1 picture written without an account. Import them into this account (they will sync to your other devices), or keep them separate on this device (shown again after you sign out). Nothing is uploaded unless you import.".into());
    ui.set_confirm_action("Import guest notes".into());
    ui.set_confirm_secondary("Keep separate".into());
    ui.set_confirm_danger(false);
    ui.set_confirm_cancel_text("Not now".into());
    for (w, h) in [(640, 480), (1280, 720)] {
        let frame = render(&ui, w, h);
        for label in ["Import guest notes", "Keep separate", "Not now"] {
            inside(&ui, label, w, h);
        }
        save(&frame, &format!("guest-notes-dialog-{w}x{h}"));
    }
    ui.invoke_confirm_cancelled();
    assert_eq!(ui.get_confirm_title(), "", "Not now closes the question without deciding");

    // A complete backup in progress: the toast shows how far it is and offers Cancel.
    ui.set_toast_text("Backing up pictures from the cloud: 3 of 12".into());
    ui.set_toast_action("Cancel".into());
    let frame = render(&ui, 640, 480);
    save(&frame, "backup-progress-toast-640x480");
    ui.set_toast_text("".into());
    ui.set_toast_action("".into());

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
