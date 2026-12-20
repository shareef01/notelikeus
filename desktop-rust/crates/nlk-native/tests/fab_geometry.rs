//! D-12 regression: the floating "New note" button must never cover a note card's right-hand details
//! (the timestamp and pin/reminder row) at any reviewed window size or scroll position.
//!
//! The floating button is an overlay in the bottom-right of the notes view, so the notes grid reserves
//! a FAB-safe right gutter (`ui/app.slint`): cards end 4 px left of the button's left edge, and the
//! button can only ever overlay empty gutter. This test drives the real `AppWindow` in the headless
//! software renderer and measures the FAB and every card in the element tree:
//!
//! - the FAB is the 56x56 button inside the window;
//! - at 640x480, 1024x768, 1280x720 and 1920x1080, in grid, list and compact densities, every card's
//!   right edge clears the FAB's left edge by at least the 4 px gutter;
//! - scrolling the 640x480 library (the minimum window, where D-12 was reproduced) puts a card's top
//!   row through the FAB's vertical band — the original collision condition — and it still clears the
//!   FAB horizontally;
//! - the FAB stays inside the window at every checked position.
//!
//! The timestamp is right-aligned inside the card's 20 px inner padding, so a card whose right edge
//! clears the FAB by 4 px puts its timestamp at least 24 px clear; card content cannot be under the
//! button. This is headless geometry on Linux, not Windows runtime evidence: D-12 still needs a
//! visual pass on a real Windows 11/MSVC host (100/125/150% DPI).
//!
//! Set `NLK_SCREENSHOT_DIR` to write the frames as PNGs for review (docs/audits/…), and
//! `NLK_D12_TRACE=1` to print the measured rectangles of each step.

use std::path::PathBuf;

use i_slint_backend_testing::ElementHandle;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::platform::WindowEvent;
use slint::{ComponentHandle, LogicalPosition};

/// The four-note library used by the Phase 3 D-12 reproduction (`tests/screens.rs`): a pinned note
/// with body text, then three others, with "Groceries" landing in the bottom row at 640x480.
const CARDS: [&str; 4] = ["Weekend groceries", "Reading notes on everyday design", "Packing list", "Groceries"];

/// Reviewed window sizes: the 640x480 minimum plus where the grid has 2, 3 and 4 columns.
const SIZES: [(u32, u32); 4] = [(640, 480), (1024, 768), (1280, 720), (1920, 1080)];

/// Note densities the user can pick, as (name, toolbar label).
const DENSITIES: [(&str, &str); 3] = [("grid", "Grid view"), ("list", "List view"), ("compact", "Compact view")];

#[derive(Clone, Copy, Debug)]
struct Rect {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

impl Rect {
    fn right(self) -> f32 {
        self.x + self.w
    }

    /// The card's title/time row, measured from its top edge.
    fn top_row_bottom(self) -> f32 {
        self.y + 36.0
    }
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-fab-geometry-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &std::path::Path) -> (AppWindow, std::rc::Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn rect_of(ui: &AppWindow, label: &str) -> Option<Rect> {
    ElementHandle::find_by_accessible_label(ui, label).next().map(|e| {
        let p = e.absolute_position();
        let s = e.size();
        Rect { x: p.x, y: p.y, w: s.width, h: s.height }
    })
}

fn press(ui: &AppWindow, label: &str) {
    let element = ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    element.invoke_accessible_default_action();
    // Let an `if` in the .slint create/destroy its elements (and run their init) before measuring.
    ui.window().take_snapshot().expect("the software renderer draws a frame");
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

/// Sets the logical window size, then renders a frame at 1x (same harness as `tests/screens.rs`).
fn render(ui: &AppWindow, width: u32, height: u32) -> slint::SharedPixelBuffer<slint::Rgba8Pixel> {
    let window = ui.window();
    window.set_size(slint::LogicalSize::new(width as f32, height as f32));
    let frame = window.take_snapshot().expect("the software renderer draws a frame");
    assert_eq!((frame.width(), frame.height()), (width, height), "frame size at {width}x{height}");
    frame
}

fn save(frame: &slint::SharedPixelBuffer<slint::Rgba8Pixel>, name: &str) {
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

/// A point inside the notes grid: the notes area begins at x=240 (expanded sidebar), below the
/// 108 px top bar and filter strip.
fn grid_point(width: u32) -> LogicalPosition {
    LogicalPosition::new((width as f32 / 2.0).max(300.0), 300.0)
}

/// Scrolls the notes grid with the mouse wheel, as a user would; positive moves toward the top.
fn wheel(ui: &AppWindow, width: u32, delta_y: f32) {
    ui.window().dispatch_event(WindowEvent::PointerScrolled { position: grid_point(width), delta_x: 0.0, delta_y });
    ui.window().take_snapshot().expect("the software renderer draws a frame");
}

fn scroll_to_top(ui: &AppWindow, width: u32) {
    for _ in 0..12 {
        wheel(ui, width, 240.0);
    }
}

/// Measures the FAB and every card at the current scroll position and asserts the D-12 invariant.
/// Returns whether a card's top row (where the timestamp sits) was in the FAB's vertical band.
fn check_position(ui: &AppWindow, width: u32, height: u32, context: &str) -> bool {
    let fab = rect_of(ui, "New note").unwrap_or_else(|| panic!("D-12: no \"New note\" button at {context}"));
    assert!(
        (fab.w - 56.0).abs() <= 0.5 && (fab.h - 56.0).abs() <= 0.5,
        "D-12: the element labelled \"New note\" at {context} is {}x{}, not the 56x56 FAB",
        fab.w,
        fab.h
    );
    assert!(
        fab.x >= -0.5 && fab.y >= -0.5 && fab.right() <= width as f32 + 0.5 && fab.y + fab.h <= height as f32 + 0.5,
        "D-12: the FAB at ({}, {}) size {}x{} is outside the {width}x{height} window ({context})",
        fab.x,
        fab.y,
        fab.w,
        fab.h
    );

    let mut measured = 0;
    let mut row_in_fab_band = false;
    for title in CARDS {
        let Some(card) = rect_of(ui, title) else { continue };
        // A card that is scrolled out of the viewport is not drawn, but if the element search still
        // returns it its column — and so its right edge — is the same; the check is valid either way.
        measured += 1;
        let gap = fab.x - card.right();
        if std::env::var_os("NLK_D12_TRACE").is_some() {
            eprintln!(
                "D-12 {context}: {title:?} x {:.1}..{:.1} y {:.1}..{:.1} | FAB x {:.1}..{:.1} y {:.1}..{:.1} | gap {gap:.1}",
                card.x,
                card.right(),
                card.y,
                card.y + card.h,
                fab.x,
                fab.right(),
                fab.y,
                fab.y + fab.h
            );
        }
        // The notes grid's right gutter is 88 px; the FAB starts 84 px from the window's right edge,
        // so cards end at least 4 px left of the button. The timestamp row is another 20 px inside
        // the card, so it can never sit under the button.
        assert!(
            gap >= 3.5,
            "D-12: {title:?} at x {:.1}..{:.1} reaches under the FAB at x {:.1}..{:.1} ({context}); \
             the card's timestamp/top-right row would be covered",
            card.x,
            card.right(),
            fab.x,
            fab.right()
        );
        // The original D-12 collision: a card's top row (with its timestamp) at the FAB's height.
        if card.y < fab.y + fab.h && card.top_row_bottom() > fab.y {
            row_in_fab_band = true;
        }
    }
    assert!(measured > 0, "D-12: no note card found at {context}; nothing was measured");
    row_in_fab_band
}

#[test]
fn the_fab_never_covers_a_note_card_at_any_reviewed_size_or_scroll_position() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("d12");
    let (ui, _controller) = open(&dir);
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

    for (density, density_label) in DENSITIES {
        press(&ui, density_label);
        for (w, h) in SIZES {
            scroll_to_top(&ui, w);
            let frame = render(&ui, w, h);
            if w == 640 || w == 1280 {
                save(&frame, &format!("d12-{density}-{w}x{h}"));
            }
            let context = format!("{density} {w}x{h} top");
            check_position(&ui, w, h, &context);
        }

        // Scroll the 640x480 minimum through the library, in small steps so a card's top row lands in
        // the FAB's vertical band. Every step must keep the cards left of the FAB.
        scroll_to_top(&ui, 640);
        let mut band_exercised = false;
        for step in 0..=18 {
            let frame = render(&ui, 640, 480);
            let context = format!("{density} 640x480 scroll step {step}");
            let in_band = check_position(&ui, 640, 480, &context);
            if in_band && !band_exercised {
                band_exercised = true;
                save(&frame, &format!("d12-{density}-640x480-fab-band"));
                if std::env::var_os("NLK_D12_TRACE").is_some() {
                    eprintln!("D-12: {density} card top row in FAB band at scroll step {step}");
                }
            }
            wheel(&ui, 640, -24.0);
        }
        assert!(
            band_exercised,
            "D-12: scrolling {density} at 640x480 never put a card's top row in the FAB's vertical band \
             (y {:.1}..{:.1}); the regression did not exercise the original collision",
            rect_of(&ui, "New note").map(|f| f.y).unwrap_or(f32::NAN),
            rect_of(&ui, "New note").map(|f| f.y + f.h).unwrap_or(f32::NAN)
        );
    }

    // Nothing here writes to the user's data; the temp library is removed afterwards.
    let _ = std::fs::remove_dir_all(dir);
}
