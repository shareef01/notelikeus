//! Performance measurements for the native window, driven headlessly (Slint's testing backend with the
//! software renderer). Ignored by default: run them in release, one thread, and read the printed table.
//!
//! ```text
//! cargo test -p nlk-native --release --test perf -- --ignored --nocapture --test-threads=1
//! ```
//!
//! The numbers are recorded in `docs/audits/PERFORMANCE.md`. Each step reports wall time on this
//! machine; the store, the controller, the Slint models and a software-rendered frame are all real, but
//! there is no GPU and no window manager, so the frame time is an upper bound on what the
//! FemtoVG/Skia renderer of the app does.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use nlk_native::AppWindow;
use nlk_native::controller::{Controller, Mode};
use notelikeus_app::{GUEST, NotesService, SystemIds};
use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use notelikeus_core::model::{ChecklistItem, CloudChange, CloudNoteRow, Note};
use notelikeus_core::store::{LocalState, Store};
use notelikeus_core::sync::{self, ApplyOutcome, DeleteOutcome, IdSource, PullPage, Transport, TransportError};
use slint::ComponentHandle;

/// Slint's testing platform with the software renderer, so a frame can be drawn. Set once per process.
fn init() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        slint::platform::set_platform(Box::new(i_slint_backend_testing::TestingBackend::new(
            i_slint_backend_testing::TestingBackendOptions {
                mock_time: false,
                threading: false,
                renderer_name: Some("software".into()),
            },
        )))
        .unwrap();
    });
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlk-native-perf-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn ms(d: Duration) -> String {
    format!("{:.1} ms", d.as_secs_f64() * 1000.0)
}

/// The working set of this process, in MiB (Windows only; `None` elsewhere).
fn working_set_mib() -> Option<f64> {
    if !cfg!(windows) {
        return None;
    }
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &format!("(Get-Process -Id {}).WorkingSet64", std::process::id())])
        .output()
        .ok()?;
    let bytes: f64 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    Some(bytes / 1024.0 / 1024.0)
}

fn note(i: usize) -> Note {
    let mut n = Note::new(1_700_000_000_000 + i as i64, 1_700_000_000_000 - i as i64 * 1000);
    n.title = format!("Performance note {i}");
    n.content = format!(
        "Body text for note {i} with #tag and a few more words so the preview wraps onto a second line.\n\
         A second paragraph that the card cuts off."
    );
    n.is_pinned = i < 4;
    if i.is_multiple_of(5) {
        n.checklist = vec![
            ChecklistItem { text: "First task".into(), is_checked: false, position: 0 },
            ChecklistItem { text: "Second task".into(), is_checked: true, position: 1 },
        ];
    }
    n
}

/// Writes `count` notes straight into the guest store (one save), as a library that has grown to it.
fn seed(dir: &Path, count: usize) {
    let store = Store::open(dir, GUEST, &PlaintextKeyProtectorForTests).unwrap();
    let mut state = LocalState { owner_id: GUEST.into(), ..LocalState::default() };
    for i in 0..count {
        let n = note(i);
        state.notes.insert(n.id.clone(), n);
    }
    store.save(&state).unwrap();
}

fn open_service(dir: &Path) -> NotesService {
    NotesService::open(dir, Box::new(PlaintextKeyProtectorForTests), Box::new(SystemIds), None).unwrap()
}

fn window() -> AppWindow {
    let ui = AppWindow::new().unwrap();
    ui.window().set_size(slint::LogicalSize::new(1280.0, 800.0));
    ui
}

/// Draws one frame with the software renderer and returns how long it took. The testing backend's
/// software renderer cannot draw a grid taller than its 16-bit coordinates (about 1,000 cards: it
/// panics), so for larger grids no frame is drawn and `None` is reported; the release window is timed
/// separately (docs/audits/PERFORMANCE.md).
fn frame(ui: &AppWindow) -> Option<Duration> {
    if card_count(ui) > 500 {
        return None;
    }
    let t = Instant::now();
    ui.window().take_snapshot().ok().map(|_| t.elapsed())
}

fn ms_opt(d: Option<Duration>) -> String {
    d.map_or_else(|| "n/a".into(), ms)
}

fn card_count(ui: &AppWindow) -> usize {
    use slint::Model;
    ui.get_pinned_columns().iter().chain(ui.get_columns().iter()).map(|column| column.cards.row_count()).sum()
}

/// Time to a usable notes list: open and decrypt the store, build the grid, draw one frame.
fn cold_start(count: usize) {
    let dir = temp_dir(&format!("start-{count}"));
    seed(&dir, count);
    let file = std::fs::metadata(dir.join("accounts").join(GUEST).join("state.nlkr")).map(|m| m.len()).unwrap_or(0);

    let t = Instant::now();
    let service = open_service(&dir);
    let open = t.elapsed();
    let ui = window();
    let t = Instant::now();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    let attach = t.elapsed();
    let first_frame = frame(&ui);
    let next_frame = frame(&ui);

    // A refresh is what every save, pin or filter change costs on top of its own work.
    let t = Instant::now();
    controller.refresh();
    let refresh = t.elapsed();

    println!(
        "| {count} notes | store {:.1} MiB | open+decrypt {} | grid build {} | first frame {} | next frame {} | refresh {} | cards built {} |",
        file as f64 / 1024.0 / 1024.0,
        ms(open),
        ms(attach),
        ms_opt(first_frame),
        ms_opt(next_frame),
        ms(refresh),
        card_count(&ui)
    );
    drop(controller);
    let _ = std::fs::remove_dir_all(&dir);
}

fn cold_start_to_the_notes_list() {
    init();
    println!("\n## Windows: cold start to the notes list (headless, software renderer, 1280x800)");
    for count in [100, 1_000, 10_000] {
        cold_start(count);
    }
}

fn long_body(lines: usize) -> String {
    (0..lines).map(|i| format!("Line {i:05} of a long note, with some words.")).collect::<Vec<_>>().join("\n")
}

/// Opening a note and typing in a long one, in a library of `count` notes.
fn editor(count: usize, lines: usize) {
    let dir = temp_dir(&format!("editor-{count}"));
    seed(&dir, count);
    let mut service = open_service(&dir);
    let short = service.list()[10].id.clone();
    let body = long_body(lines);
    let long = service.create("A long note", &body).unwrap().id;
    let ui = window();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);

    let t = Instant::now();
    controller.open_note(&short);
    let open_short_controller = t.elapsed();
    let _ = frame(&ui);
    let open_short = t.elapsed();
    ui.invoke_close_editor();

    let t = Instant::now();
    controller.open_note(&long);
    let _ = frame(&ui);
    let open_long = t.elapsed();

    // A keystroke: the window sets the text and calls `edited`, then draws. Autosave fires 400 ms after
    // the last one; measure it separately.
    let mut text = body.clone();
    let keys = 20;
    let mut per_key = Vec::with_capacity(keys);
    for k in 0..keys {
        text.push(char::from(b'a' + (k % 26) as u8));
        let t = Instant::now();
        ui.set_editor_body(text.as_str().into());
        ui.invoke_editor_edited();
        per_key.push(t.elapsed());
    }
    per_key.sort();
    let t = Instant::now();
    ui.invoke_autosave_due();
    let autosave = t.elapsed();

    println!(
        "| {count} notes | open short note {} (controller {}) | open {lines}-line note {} | keystroke median {} / max {} | autosave (save + refresh) {} |",
        ms(open_short),
        ms(open_short_controller),
        ms(open_long),
        ms(per_key[keys / 2]),
        ms(per_key[keys - 1]),
        ms(autosave),
    );
    drop(controller);
    let _ = std::fs::remove_dir_all(&dir);
}

fn opening_and_typing_in_notes() {
    init();
    println!("\n## Windows: editor (headless)");
    for count in [100, 1_000, 10_000] {
        editor(count, 2_000);
    }
}

/// Slint's testing platform belongs to the thread that set it, so every window measurement runs here.
#[test]
#[ignore = "performance measurement; run explicitly in release"]
fn window_measurements() {
    cold_start_to_the_notes_list();
    opening_and_typing_in_notes();
    memory_with_many_picture_notes();
}

/// The cloud for one sync: `rows` notes, served in pages, accepting every push.
struct FakeCloud {
    rows: Vec<CloudNoteRow>,
    pages: usize,
}

impl Transport for FakeCloud {
    fn apply_note_change(
        &mut self,
        args: &notelikeus_core::model::ApplyNoteChangeArgs,
    ) -> Result<ApplyOutcome, TransportError> {
        let revision = self.rows.len() as i64 + 1;
        let _ = args;
        Ok(ApplyOutcome::Applied { revision, server_updated_at: Some(1) })
    }
    fn apply_note_delete(&mut self, _: &str, _: Option<i64>, _: i64) -> Result<DeleteOutcome, TransportError> {
        Ok(DeleteOutcome::Deleted)
    }
    fn pull_changes(&mut self, after: i64, limit: u32) -> Result<PullPage, TransportError> {
        self.pages += 1;
        let start = after as usize;
        let end = (start + limit as usize).min(self.rows.len());
        let changes = self.rows[start..end].iter().cloned().map(CloudChange::Note).collect();
        Ok(PullPage { changes, has_more: end < self.rows.len(), wipe_generation: 0 })
    }
}

fn row(i: usize) -> CloudNoteRow {
    let n = note(i);
    CloudNoteRow {
        note_id: n.id,
        local_id: n.local_id,
        revision: Some(i as i64 + 1),
        title: n.title,
        content: n.content,
        client_timestamp: n.timestamp,
        color: 0,
        is_pinned: n.is_pinned,
        is_archived: false,
        is_trashed: false,
        position: 0,
        reminder_timestamp: None,
        server_updated_at: Some(1),
        labels: Vec::new(),
        checklist: n.checklist,
    }
}

struct Ids(i64);
impl IdSource for Ids {
    fn now_millis(&mut self) -> i64 {
        self.0 += 1;
        self.0
    }
    fn random_below_1000(&mut self) -> u32 {
        7
    }
}

#[test]
#[ignore = "performance measurement; run explicitly in release"]
fn first_and_incremental_sync() {
    println!("\n## Windows: sync engine over an in-memory cloud (no network), plus the store write");
    for count in [1_000, 10_000] {
        let dir = temp_dir(&format!("sync-{count}"));
        let store = Store::open(&dir, GUEST, &PlaintextKeyProtectorForTests).unwrap();
        let mut state = LocalState { owner_id: GUEST.into(), ..LocalState::default() };
        let mut cloud = FakeCloud { rows: (0..count).map(row).collect(), pages: 0 };
        let mut ids = Ids(1_800_000_000_000);

        let t = Instant::now();
        sync::sync(&mut state, &mut cloud, &mut ids).unwrap();
        let first = t.elapsed();
        let t = Instant::now();
        store.save(&state).unwrap();
        let first_save = t.elapsed();
        assert_eq!(state.notes.len(), count);
        let first_pages = cloud.pages;

        // Incremental: one note changed in the cloud, one edited here.
        cloud.pages = 0;
        let mut changed = row(3);
        changed.revision = Some(count as i64 + 1);
        changed.title = "Changed elsewhere".into();
        cloud.rows.push(changed);
        let local = state.notes.keys().nth(5).unwrap().clone();
        sync::edit_note(&mut state, &local, 1_900_000_000_000, |n| n.title = "Edited here".into()).unwrap();
        let t = Instant::now();
        sync::sync(&mut state, &mut cloud, &mut ids).unwrap();
        let incremental = t.elapsed();
        let t = Instant::now();
        store.save(&state).unwrap();
        let incremental_save = t.elapsed();

        println!(
            "| {count} notes | first sync {} ({first_pages} pages of 100) + save {} | incremental {} ({} pages) + save {} |",
            ms(first),
            ms(first_save),
            ms(incremental),
            cloud.pages,
            ms(incremental_save),
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A photo-sized picture (1600x1200 JPEG with a gradient, so it does not compress to nothing).
fn photo() -> Vec<u8> {
    let img = image::RgbImage::from_fn(1600, 1200, |x, y| {
        image::Rgb([(x % 256) as u8, (y % 256) as u8, ((x + y) % 256) as u8])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Jpeg).unwrap();
    out.into_inner()
}

fn memory_with_many_picture_notes() {
    init();
    println!("\n## Windows: memory with picture notes (working set of the test process)");
    let count = 200;
    let dir = temp_dir("pictures");
    seed(&dir, count);
    let bytes = photo();
    {
        let mut service = open_service(&dir);
        let ids: Vec<String> = service.list().into_iter().map(|n| n.id).collect();
        let t = Instant::now();
        for id in &ids {
            service.add_image(id, &bytes).unwrap();
        }
        println!(
            "| adding {count} pictures ({} KiB each), one save per picture | {} |",
            bytes.len() / 1024,
            ms(t.elapsed())
        );
    }
    let before = working_set_mib();
    let service = open_service(&dir);
    let ui = window();
    let t = Instant::now();
    let controller = Controller::attach_with(&ui, service, Mode::Inline);
    let _ = frame(&ui);
    let build = t.elapsed();
    let after = working_set_mib();
    println!(
        "| {count} picture notes | grid build with thumbnails {} | working set before {:.0} MiB, after {:.0} MiB | cards built {} |",
        ms(build),
        before.unwrap_or(f64::NAN),
        after.unwrap_or(f64::NAN),
        card_count(&ui)
    );
    drop(controller);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Seeds a data folder the real app can open (DPAPI-protected key), for timing the release window:
///
/// ```text
/// $env:NLK_PERF_SEED_DIR="$env:TEMP\nlk-perf-10k"; $env:NLK_PERF_SEED_COUNT=10000
/// cargo test -p nlk-native --release --test perf -- --ignored seed_a_data_folder
/// $env:NLK_RUST_DATA_DIR=$env:NLK_PERF_SEED_DIR; target\release\notelikeus.exe
/// ```
#[cfg(windows)]
#[test]
#[ignore = "seeds a folder for a manual measurement"]
fn seed_a_data_folder() {
    let Some(dir) = std::env::var_os("NLK_PERF_SEED_DIR").map(PathBuf::from) else { return };
    let count: usize = std::env::var("NLK_PERF_SEED_COUNT").ok().and_then(|c| c.parse().ok()).unwrap_or(1_000);
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir, GUEST, &notelikeus_core::crypto::DpapiKeyProtector).unwrap();
    let mut state = LocalState { owner_id: GUEST.into(), ..LocalState::default() };
    for i in 0..count {
        let n = note(i);
        state.notes.insert(n.id.clone(), n);
    }
    store.save(&state).unwrap();
    println!("seeded {count} notes into {}", dir.display());
}
