//! Right-to-left note text in the native window (NAT-01).
//!
//! Slint 1.19 exposes no text-direction property, and its `horizontal-alignment: start` maps to
//! parley's `Alignment::Left`, so the window asks `view::text_is_rtl` for each note's direction and
//! aligns that text to the right. Cards and the editor title/body take it from Rust; checklist rows
//! read it from the field's live text, because an edit does not rebuild the rows.
//!
//! Set `NLK_SCREENSHOT_DIR` to also write the rendered frames as PNGs for review.

use std::path::{Path, PathBuf};
use std::rc::Rc;

use i_slint_backend_testing::ElementHandle;
use i_slint_core::accessibility::AccessibleStringProperty;
use i_slint_core::window::WindowInner;
use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use slint::platform::{PointerEventButton, WindowEvent};
use slint::{ComponentHandle, Model, Rgba8Pixel, SharedPixelBuffer};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-rtl-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn open(dir: &Path) -> (AppWindow, Rc<Controller>) {
    let service = NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap();
    let ui = AppWindow::new().unwrap();
    ui.window().set_size(slint::LogicalSize::new(1280.0, 900.0));
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    (ui, controller)
}

fn element(ui: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(ui, label).next().unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn press(ui: &AppWindow, label: &str) {
    element(ui, label).invoke_accessible_default_action();
    settle(ui);
}

/// Draws a frame, so `if` elements are created and their `init` runs, as on screen.
fn settle(ui: &AppWindow) -> SharedPixelBuffer<Rgba8Pixel> {
    ui.window().take_snapshot().expect("the software renderer draws a frame")
}

fn key(ui: &AppWindow, text: impl Into<slint::SharedString> + Clone) {
    ui.window().dispatch_event(WindowEvent::KeyPressed { text: text.clone().into() });
    ui.window().dispatch_event(WindowEvent::KeyReleased { text: text.into() });
    settle(ui);
}

fn type_text(ui: &AppWindow, text: &str) {
    for ch in text.chars() {
        key(ui, ch.to_string());
    }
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

fn focused_label(ui: &AppWindow) -> String {
    let inner = WindowInner::from_pub(ui.window());
    let item = inner.focus_item.borrow().upgrade();
    item.and_then(|item| item.accessible_string_property(AccessibleStringProperty::Label))
        .map(|s| s.to_string())
        .unwrap_or_default()
}

fn all_cards(ui: &AppWindow) -> Vec<nlk_native::NoteCard> {
    ui.get_pinned_columns()
        .iter()
        .chain(ui.get_columns().iter())
        .flat_map(|column| column.cards.iter().collect::<Vec<_>>())
        .collect()
}

fn card_named(ui: &AppWindow, title: &str) -> nlk_native::NoteCard {
    all_cards(ui).into_iter().find(|card| card.title == title).unwrap_or_else(|| panic!("no card titled {title:?}"))
}

fn save(ui: &AppWindow, name: &str) {
    let frame = settle(ui);
    let Some(dir) = std::env::var_os("NLK_SCREENSHOT_DIR") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    let image = image::RgbaImage::from_raw(frame.width(), frame.height(), frame.as_bytes().to_vec()).unwrap();
    image.save(dir.join(format!("{name}.png"))).unwrap();
}

/// The x range of pixels inside `rect` that differ from the row's background, or `None` when the
/// rectangle shows no ink at all. `rect` is `(x, y, width, height)` in window pixels.
fn ink_span(frame: &SharedPixelBuffer<Rgba8Pixel>, rect: (f32, f32, f32, f32)) -> Option<(u32, u32)> {
    let (x, y, width, height) = rect;
    let (x0, y0) = (x.round() as u32, y.round() as u32);
    let (x1, y1) = ((x + width).round() as u32, (y + height).round() as u32);
    let pixels = frame.as_bytes();
    let pixel = |px: u32, py: u32| -> (u8, u8, u8) {
        let index = ((py * frame.width() + px) * 4) as usize;
        (pixels[index], pixels[index + 1], pixels[index + 2])
    };
    // The most common colour in the rectangle is the row background.
    let mut counts: std::collections::HashMap<(u8, u8, u8), usize> = std::collections::HashMap::new();
    for py in (y0 + 1)..y1.saturating_sub(1) {
        for px in (x0 + 1)..x1.saturating_sub(1) {
            *counts.entry(pixel(px, py)).or_default() += 1;
        }
    }
    let background = counts.into_iter().max_by_key(|&(_, count)| count)?.0;
    let differs = |(r, g, b): (u8, u8, u8)| {
        let d = |a: u8, b: u8| (i32::from(a) - i32::from(b)).abs();
        d(r, background.0) + d(g, background.1) + d(b, background.2) > 60
    };
    let mut span: Option<(u32, u32)> = None;
    for py in (y0 + 1)..y1.saturating_sub(1) {
        for px in (x0 + 1)..x1.saturating_sub(1) {
            if differs(pixel(px, py)) {
                span = Some(match span {
                    Some((min, max)) => (min.min(px), max.max(px)),
                    None => (px, px),
                });
            }
        }
    }
    span
}

#[test]
fn rtl_note_text_aligns_from_its_content() {
    slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
        i_slint_backend_testing::TestingBackendOptions {
            mock_time: true,
            threading: false,
            renderer_name: Some("software".into()),
        },
    )))
    .unwrap();

    let dir = temp_dir("cards");
    let (ui, _controller) = open(&dir);

    // Cards: the title and preview each take their direction from their own text.
    press(&ui, "New note");
    ui.set_editor_title("مرحبا بالعالم".into());
    ui.set_editor_body("Hello world".into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    press(&ui, "Back to notes");
    let arabic_title = card_named(&ui, "مرحبا بالعالم");
    assert!(arabic_title.title_rtl, "an Arabic title aligns right");
    assert!(!arabic_title.preview_rtl, "an English preview stays left");

    press(&ui, "New note");
    ui.set_editor_title("English title".into());
    ui.set_editor_body("مرحبا بالعالم".into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    press(&ui, "Back to notes");
    let arabic_body = card_named(&ui, "English title");
    assert!(!arabic_body.title_rtl);
    assert!(arabic_body.preview_rtl, "an Arabic preview aligns right");

    // Digits and emoji are not strong: they stay left (the same rule as Android's NAT-01 test).
    press(&ui, "New note");
    ui.set_editor_title("123".into());
    ui.set_editor_body("😀😀".into());
    ui.invoke_editor_edited();
    ui.invoke_autosave_due();
    press(&ui, "Back to notes");
    let neutral = card_named(&ui, "123");
    assert!(!neutral.title_rtl);
    assert!(!neutral.preview_rtl);

    // Checklist items decide their own direction, in the card and while editing.
    press(&ui, "New note");
    ui.set_editor_title("قائمة".into());
    ui.set_editor_body("مرحبا\nmilk".into());
    ui.invoke_editor_edited();
    press(&ui, "Make a checklist");
    assert!(ui.get_editor_is_checklist());
    press(&ui, "Back to notes");
    let checklist = card_named(&ui, "قائمة");
    assert!(checklist.title_rtl);
    assert_eq!(
        checklist.checklist.iter().map(|line| (line.text.to_string(), line.rtl)).collect::<Vec<_>>(),
        [("مرحبا".to_string(), true), ("milk".to_string(), false)]
    );
    save(&ui, "rtl-cards");

    // Reading view: an Arabic paragraph block aligns to the right edge of the document column.
    press(&ui, "English title");
    assert!(ui.get_editor_reading(), "a text note opens for reading");
    let frame = settle(&ui);
    save(&ui, "rtl-reading");
    // The editor overlay comes after the grid in the element tree, so the last match is the preview.
    let paragraph = ElementHandle::find_by_accessible_label(&ui, "مرحبا بالعالم")
        .last()
        .expect("the reading view's Arabic paragraph");
    let (p, s) = (paragraph.absolute_position(), paragraph.size());
    assert!(s.width > 300.0, "the paragraph spans the document column: {}x{}", s.width, s.height);
    let (min, max) = ink_span(&frame, (p.x, p.y, s.width, s.height)).expect("the Arabic paragraph draws something");
    assert!(
        (min as f32) > p.x + s.width / 2.0,
        "an Arabic reading block aligns right: ink {min}..{max} in ({}, {}, {}x{})",
        p.x,
        p.y,
        s.width,
        s.height
    );
    press(&ui, "Back to notes");

    // The editor's title and body: each field takes the direction of the text typed into it, without
    // waiting for a reload. Start with digits (no strong direction), then add Arabic: it flips.
    press(&ui, "New note");
    click(&ui, "Title");
    assert_eq!(focused_label(&ui), "Title");
    type_text(&ui, "123 ");
    assert!(!ui.get_editor_title_rtl(), "digits carry no strong direction");
    type_text(&ui, "مرحبا");
    assert_eq!(ui.get_editor_title(), "123 مرحبا");
    assert!(ui.get_editor_title_rtl(), "the title flips right once Arabic is typed");

    click(&ui, "Note");
    assert_eq!(focused_label(&ui), "Note");
    type_text(&ui, "123 ");
    assert!(!ui.get_editor_body_rtl());
    type_text(&ui, "مرحبا");
    assert_eq!(ui.get_editor_body(), "123 مرحبا");
    assert!(ui.get_editor_body_rtl(), "the body flips right once Arabic is typed");

    save(&ui, "rtl-editor-title-body");
    press(&ui, "Back to notes");

    // A checklist row is not rebuilt while typing. An empty row reads the direction of its live text:
    // digits stay left, then typing Arabic moves the same row to the right.
    press(&ui, "New note");
    press(&ui, "Make a checklist");
    let row = element(&ui, "Edit empty item");
    let (position, size) = (row.absolute_position(), row.size());
    assert!(
        size.width > 300.0,
        "the row's text field is wide enough for left/right to differ: {}x{}",
        size.width,
        size.height
    );
    let rect = (position.x, position.y, size.width, size.height);

    type_text(&ui, "123 ");
    let frame = settle(&ui);
    save(&ui, "rtl-checklist-digits");
    let (min, max) = ink_span(&frame, rect).expect("typed digits draw something");
    assert!(
        (max as f32) < position.x + size.width / 2.0,
        "digits remain left-aligned before a strong character: ink {min}..{max} in {rect:?}"
    );

    type_text(&ui, "مرحبا");
    let frame = settle(&ui);
    save(&ui, "rtl-checklist-arabic");
    let (min, max) = ink_span(&frame, rect).expect("typed Arabic draws something");
    assert!(
        (min as f32) > position.x + size.width / 2.0,
        "typing Arabic aligns the same row to the right: ink {min}..{max} in {rect:?}"
    );

    // A row rebuilt from the model keeps that alignment: adding a row rebuilds the list, and the
    // Arabic row's field is created already right-aligned.
    press(&ui, "+ List item");
    let frame = settle(&ui);
    save(&ui, "rtl-checklist-rebuilt");
    let rebuilt = element(&ui, "Edit 123 مرحبا");
    let (p, s) = (rebuilt.absolute_position(), rebuilt.size());
    let (min, max) = ink_span(&frame, (p.x, p.y, s.width, s.height)).expect("the rebuilt row draws something");
    assert!(
        (min as f32) > p.x + s.width / 2.0,
        "a rebuilt Arabic row is right-aligned: ink {min}..{max} in ({}, {}, {}x{})",
        p.x,
        p.y,
        s.width,
        s.height
    );
    press(&ui, "Back to notes");

    // Conflict review: each version's title and lines keep their own direction.
    for (title, body) in [("مرحبا", "milk\nمرحبا"), ("مرحبا (conflicted copy)", "milk\nbread")] {
        press(&ui, "New note");
        ui.set_editor_title(title.into());
        ui.set_editor_body(body.into());
        ui.invoke_editor_edited();
        ui.invoke_autosave_due();
        press(&ui, "Back to notes");
    }
    press(&ui, "مرحبا (conflicted copy)");
    assert!(ui.get_editor_conflict());
    press(&ui, "Compare with the current note");
    assert!(ui.get_review_open());
    assert!(ui.get_review_original_title_rtl());
    assert!(ui.get_review_copy_title_rtl());
    let lines = |rows: slint::ModelRc<nlk_native::ReviewRow>| {
        rows.iter().map(|row| (row.text.to_string(), row.rtl)).collect::<Vec<_>>()
    };
    assert_eq!(lines(ui.get_review_original_lines()), [("milk".to_string(), false), ("مرحبا".to_string(), true)]);
    assert_eq!(lines(ui.get_review_copy_lines()), [("milk".to_string(), false), ("bread".to_string(), false)]);
    let frame = settle(&ui);
    save(&ui, "rtl-review");
    let changed = element(&ui, "مرحبا (only in this version)");
    let (p, s) = (changed.absolute_position(), changed.size());
    let (min, max) = ink_span(&frame, (p.x, p.y, s.width, s.height)).expect("the Arabic review line draws something");
    assert!(
        (min as f32) > p.x + s.width / 2.0,
        "an Arabic conflict-review line aligns right: ink {min}..{max} in ({}, {}, {}x{})",
        p.x,
        p.y,
        s.width,
        s.height
    );

    std::fs::remove_dir_all(dir).unwrap();
}
