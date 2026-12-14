//! Persistence off the caller's thread: one writer thread per open account store.
//!
//! The store is one sealed file holding the whole account, so only the newest state ever needs to
//! reach the disk. [`StateWriter::submit`] hands the writer a shared snapshot (`Arc<LocalState>`, no
//! copy) and returns a sequence number at once. The writer holds **at most one** waiting snapshot:
//! a newer submit replaces an older one that has not started, so the queue cannot grow and a stale
//! state can never be written after a newer one (one thread, monotonically increasing sequence).
//!
//! Durability is never claimed early: [`StateWriter::status`] reports the highest sequence that is
//! on disk, and [`StateWriter::wait_durable`] blocks until a given one is. A failed write is kept,
//! reported in `status().error`, and retried with backoff until it succeeds or a newer snapshot
//! supersedes it; it is never dropped. Dropping the writer finishes (or makes a last attempt at)
//! the pending write before the thread exits.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::store::{LocalState, Store};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WriterStatus {
    /// The newest sequence handed to [`StateWriter::submit`].
    pub submitted: u64,
    /// The newest sequence known to be on disk. Equal to `submitted` when nothing is waiting.
    pub durable: u64,
    /// The last write's failure, until a write succeeds again.
    pub error: Option<String>,
}

impl WriterStatus {
    pub fn is_idle(&self) -> bool {
        self.durable >= self.submitted
    }
}

#[derive(Default)]
struct Slot {
    next: Option<(u64, Arc<LocalState>)>,
    submitted: u64,
    durable: u64,
    error: Option<String>,
    /// Completed write attempts, successful or not.
    attempts: u64,
    stop: bool,
}

struct Shared {
    slot: Mutex<Slot>,
    changed: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub struct StateWriter {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

const FIRST_RETRY: Duration = Duration::from_millis(250);
const MAX_RETRY: Duration = Duration::from_secs(15);

impl StateWriter {
    /// Starts the writer for `store`. The caller keeps its own handle for reads and image blobs.
    pub fn spawn(store: Store) -> StateWriter {
        let shared = Arc::new(Shared { slot: Mutex::new(Slot::default()), changed: Condvar::new() });
        let worker = shared.clone();
        let thread = std::thread::Builder::new()
            .name("nlk-state-writer".into())
            .spawn(move || run(&worker, &store))
            .expect("spawning the state writer thread");
        StateWriter { shared, thread: Some(thread) }
    }

    /// Queues `state` to be written and returns its sequence number. Never blocks on I/O.
    pub fn submit(&self, state: Arc<LocalState>) -> u64 {
        let mut slot = self.shared.lock();
        slot.submitted += 1;
        let seq = slot.submitted;
        slot.next = Some((seq, state));
        self.shared.changed.notify_all();
        seq
    }

    pub fn status(&self) -> WriterStatus {
        let slot = self.shared.lock();
        WriterStatus { submitted: slot.submitted, durable: slot.durable, error: slot.error.clone() }
    }

    /// Waits until `seq` (or a newer state) is on disk. Fails as soon as a write attempt made during
    /// the wait fails (the writer keeps retrying in the background), or when `timeout` runs out.
    pub fn wait_durable(&self, seq: u64, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        let mut slot = self.shared.lock();
        let attempts_at_start = slot.attempts;
        loop {
            if slot.durable >= seq {
                return Ok(());
            }
            if slot.attempts > attempts_at_start
                && let Some(error) = &slot.error
            {
                return Err(error.clone());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(slot
                    .error
                    .clone()
                    .unwrap_or_else(|| "saving to disk is taking longer than expected".to_string()));
            }
            slot = self.shared.changed.wait_timeout(slot, deadline - now).unwrap_or_else(|p| p.into_inner()).0;
        }
    }

    /// Waits for everything submitted so far.
    pub fn flush(&self, timeout: Duration) -> Result<(), String> {
        let seq = self.shared.lock().submitted;
        self.wait_durable(seq, timeout)
    }
}

impl Drop for StateWriter {
    fn drop(&mut self) {
        self.shared.lock().stop = true;
        self.shared.changed.notify_all();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run(shared: &Shared, store: &Store) {
    let mut retry_after = FIRST_RETRY;
    loop {
        let (seq, state) = {
            let mut slot = shared.lock();
            loop {
                if let Some(next) = slot.next.take() {
                    break next;
                }
                if slot.stop {
                    return;
                }
                slot = shared.changed.wait(slot).unwrap_or_else(|p| p.into_inner());
            }
        };
        let result = store.save(&state);
        let mut slot = shared.lock();
        slot.attempts += 1;
        match result {
            Ok(()) => {
                slot.durable = slot.durable.max(seq);
                slot.error = None;
                retry_after = FIRST_RETRY;
                shared.changed.notify_all();
            }
            Err(error) => {
                slot.error = Some(error.to_string());
                // Put it back unless something newer replaced it meanwhile; the newer one carries
                // every change this one had.
                if slot.next.is_none() {
                    slot.next = Some((seq, state));
                }
                shared.changed.notify_all();
                if slot.stop {
                    // One last attempt on shutdown, then give up and leave the error visible.
                    let (seq, state) = slot.next.take().expect("just put back");
                    drop(slot);
                    let last = store.save(&state);
                    let mut slot = shared.lock();
                    if last.is_ok() {
                        slot.durable = slot.durable.max(seq);
                        slot.error = None;
                    }
                    shared.changed.notify_all();
                    return;
                }
                // Back off, but wake early for a newer submit or shutdown.
                let _ = shared.changed.wait_timeout(slot, retry_after);
                retry_after = (retry_after * 2).min(MAX_RETRY);
            }
        }
    }
}
