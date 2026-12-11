//! The background state writer: ordering, coalescing, durability reporting, failure and shutdown.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use notelikeus_core::crypto::PlaintextKeyProtectorForTests;
use notelikeus_core::model::Note;
use notelikeus_core::store::{LocalState, Store};
use notelikeus_core::writer::StateWriter;

fn root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nlkr-writer-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn state(owner: &str, words: &str) -> Arc<LocalState> {
    let mut note = Note::new(1, 100);
    note.content = words.into();
    let mut state = LocalState { owner_id: owner.into(), ..Default::default() };
    state.notes.insert(note.id.clone(), note);
    Arc::new(state)
}

fn open(root: &std::path::Path) -> Store {
    Store::open(root, "owner", &PlaintextKeyProtectorForTests).unwrap()
}

const WAIT: Duration = Duration::from_secs(10);

#[test]
fn the_last_submitted_state_is_what_ends_up_on_disk() {
    let root = root("order");
    let writer = StateWriter::spawn(open(&root));
    let mut last = 0;
    for i in 0..200 {
        last = writer.submit(state("owner", &format!("edit {i}")));
    }
    writer.wait_durable(last, WAIT).unwrap();
    let status = writer.status();
    assert_eq!(status.durable, 200);
    assert!(status.is_idle());
    assert_eq!(open(&root).load().unwrap().notes["1"].content, "edit 199");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn durability_is_not_reported_before_the_write() {
    let root = root("not-early");
    let writer = StateWriter::spawn(open(&root));
    let seq = writer.submit(state("owner", "x"));
    // Whatever the timing, `durable` never passes `seq` without the file existing.
    let status = writer.status();
    if status.durable >= seq {
        assert!(open(&root).state_path().exists());
    }
    writer.wait_durable(seq, WAIT).unwrap();
    assert!(open(&root).state_path().exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_failing_write_is_reported_kept_and_superseded_by_a_good_one() {
    let root = root("fail");
    let writer = StateWriter::spawn(open(&root));
    let good = writer.submit(state("owner", "good"));
    writer.wait_durable(good, WAIT).unwrap();

    // A state the store refuses (wrong account): the write fails and stays failed.
    let bad = writer.submit(state("someone-else", "bad"));
    let error = writer.wait_durable(bad, Duration::from_millis(600)).unwrap_err();
    assert!(error.contains("another account"), "{error}");
    let status = writer.status();
    assert!(status.error.is_some() && status.durable < bad, "{status:?}");
    assert_eq!(open(&root).load().unwrap().notes["1"].content, "good", "nothing half-written");

    let fixed = writer.submit(state("owner", "fixed"));
    writer.wait_durable(fixed, WAIT).unwrap();
    assert_eq!(writer.status().error, None);
    assert_eq!(open(&root).load().unwrap().notes["1"].content, "fixed");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn dropping_the_writer_finishes_the_pending_write() {
    let root = root("drop");
    {
        let writer = StateWriter::spawn(open(&root));
        for i in 0..50 {
            writer.submit(state("owner", &format!("v{i}")));
        }
    }
    assert_eq!(open(&root).load().unwrap().notes["1"].content, "v49");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn flush_waits_for_everything_submitted() {
    let root = root("flush");
    let writer = StateWriter::spawn(open(&root));
    writer.submit(state("owner", "a"));
    writer.submit(state("owner", "b"));
    writer.flush(WAIT).unwrap();
    assert!(writer.status().is_idle());
    assert_eq!(open(&root).load().unwrap().notes["1"].content, "b");
    let _ = fs::remove_dir_all(root);
}
