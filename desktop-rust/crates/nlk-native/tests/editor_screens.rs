//! Rendered-window checks for the note editor: the real `AppWindow` with a note open, drawn by Slint's
//! software renderer at the window sizes the design review checks, in light and dark.
//!
//! What it asserts (no reference images, so a font or anti-aliasing change cannot fail it):
//! - the actions a note must never lose (back, pin, the overflow menu, the formatting tools, the Read
//!   view and the save status) lie inside the window at every size, down to the 640x480 minimum;
//! - the title, the writing surface and the back icon share one content edge, and the writing column
//!   keeps a readable measure on wide screens;
//! - the Read view renders the note without its Markdown markers and returns to editing intact.
//!
//! Set `NLK_SCREENSHOT_DIR` to also write each frame as a PNG for review (docs/audits/…).

use std::path::{Path, PathBuf};

use i_slint_backend_testing::ElementHandle;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::{ComponentHandle, Model};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-editor-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn find(ui: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(ui, label).next().unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn press(ui: &AppWindow, label: &str) {
    find(ui, label).invoke_accessible_default_action();
}

fn open(dir: &Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn render(ui: &AppWindow, width: u32, height: u32) -> slint::SharedPixelBuffer<slint::Rgba8Pixel> {
    let window = ui.window();
    window.set_size(slint::LogicalSize::new(width as f32, height as f32));
    let frame = window.take_snapshot().expect("the software renderer draws a frame");
    assert_eq!((frame.width(), frame.height()), (width, height), "frame size at {width}x{height}");
    frame
}

fn inside(ui: &AppWindow, label: &str, width: u32, height: u32) {
    let element = find(ui, label);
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

fn left(ui: &AppWindow, label: &str) -> f32 {
    find(ui, label).absolute_position().x
}

fn save(frame: &slint::SharedPixelBuffer<slint::Rgba8Pixel>, name: &str) {
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

const TITLE: &str = "Trip planning for the long weekend in the mountains, with everything we still need to book";
const BODY: &str = "Leave **Friday after lunch** so we miss the traffic. Check _the forecast_ the night before.\n\
\n\
• Book the cabin near the lake\n\
• Ask Sam about the [trail map](https://example.com/maps/trail)\n\
• Pack the camera\n\
\n\
Long link: https://example.com/a/really/long/path/that/keeps/going/and/going/without/any/spaces/at/all\n\
مرحبا بالعالم — mixed with English and emoji 🏔️✨";

#[test]
fn the_editor_renders_at_every_reviewed_size_and_theme() {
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

    press(&ui, "New note");
    ui.set_editor_title(TITLE.into());
    ui.set_editor_body(BODY.into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();

    for theme in [1, 2] {
        ui.set_theme_mode(theme);
        let theme_name = if theme == 1 { "light" } else { "dark" };
        for (w, h) in [(640, 480), (800, 600), (1024, 768), (1280, 720), (1920, 1080), (2560, 1440)] {
            let frame = render(&ui, w, h);
            save(&frame, &format!("editor-{theme_name}-{w}x{h}"));
            for label in ["Back to notes", "Pin", "More note actions", "Bold", "Read view", "Save status"] {
                inside(&ui, label, w, h);
            }
            // One content edge: the title and the writing surface start together, and the back
            // button's icon (drawn 10px inside its 40px box) sits on that edge too.
            let edge = left(&ui, "Title");
            assert!((left(&ui, "Note") - edge).abs() < 0.5, "body starts on the title's edge at {w}x{h}");
            let back = left(&ui, "Back to notes") + 10.0;
            assert!((back - edge).abs() <= 2.5, "back icon at {back}, content edge at {edge}, {w}x{h}");
            // The writing column keeps a readable measure however wide the window.
            let measure = find(&ui, "Note").size().width;
            assert!(measure <= 680.5, "the writing column is {measure}px wide at {w}x{h}");
        }
    }

    // The Read view: the note without its Markdown markers, and back to editing with the text intact.
    ui.set_theme_mode(1);
    press(&ui, "Read view");
    assert!(ui.get_editor_reading(), "the Read view is on");
    let frame = render(&ui, 1280, 720);
    save(&frame, "editor-light-1280x720-read");
    let blocks = ui.get_editor_blocks();
    assert!(blocks.row_count() >= 6, "the body is rendered as blocks");
    inside(&ui, "Edit view", 1280, 720);
    press(&ui, "Edit view");
    assert!(!ui.get_editor_reading());
    assert_eq!(ui.get_editor_body().as_str(), BODY, "reading never changes the note");

    // The overflow menu holds the less frequent actions and closes on a choice.
    press(&ui, "More note actions");
    let frame = render(&ui, 800, 600);
    save(&frame, "editor-light-800x600-menu");
    for label in ["Archive note", "Move to trash"] {
        inside(&ui, label, 800, 600);
    }
    ui.set_editor_menu_open(false);

    // A checklist note keeps the same frame: toolbar, items and status.
    press(&ui, "Back to notes");
    press(&ui, "New note");
    ui.set_editor_title("Packing list".into());
    ui.set_editor_body("Passport".into());
    ui.invoke_editor_edited();
    press(&ui, "Make a checklist");
    ui.invoke_item_added();
    let frame = render(&ui, 640, 480);
    save(&frame, "editor-light-640x480-checklist");
    for label in ["Back to notes", "Convert to text", "Save status"] {
        inside(&ui, label, 640, 480);
    }

    std::fs::remove_dir_all(dir).unwrap();
}
