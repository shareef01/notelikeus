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
    /// Sequence and message of the last failed write, until a write succeeds.
    error: Option<(u64, String)>,
    /// Completed write attempts, successful or not.
    attempts: u64,
    stop: bool,
}

impl Slot {
    fn durability_result(&self, seq: u64, attempts_at_start: u64, timed_out: bool) -> Option<Result<(), String>> {
        if self.durable >= seq {
            return Some(Ok(()));
        }
        if let Some((failed_seq, error)) = &self.error
            && *failed_seq >= seq
            && (self.attempts > attempts_at_start || timed_out)
        {
            return Some(Err(error.clone()));
        }
        timed_out.then(|| Err("saving to disk is taking longer than expected".to_string()))
    }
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
            .spawn(move || run(&worker, |state| store.save(state), FIRST_RETRY))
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
        WriterStatus {
            submitted: slot.submitted,
            durable: slot.durable,
            error: slot.error.as_ref().map(|(_, error)| error.clone()),
        }
    }

    /// Waits until `seq` (or a newer state) is on disk. Fails as soon as a write of `seq` or newer
    /// made during the wait fails (the writer keeps retrying), or when `timeout` runs out.
    pub fn wait_durable(&self, seq: u64, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        let mut slot = self.shared.lock();
        let attempts_at_start = slot.attempts;
        loop {
            let now = Instant::now();
            if let Some(result) = slot.durability_result(seq, attempts_at_start, now >= deadline) {
                return result;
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

fn run(shared: &Shared, mut save: impl FnMut(&LocalState) -> Result<(), crate::Error>, first_retry: Duration) {
    let mut retry_after = first_retry;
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
        let result = save(&state);
        let mut slot = shared.lock();
        slot.attempts += 1;
        match result {
            Ok(()) => {
                slot.durable = slot.durable.max(seq);
                slot.error = None;
                retry_after = first_retry;
                shared.changed.notify_all();
            }
            Err(error) => {
                slot.error = Some((seq, error.to_string()));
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
                    let last = save(&state);
                    let mut slot = shared.lock();
                    if last.is_ok() {
                        slot.durable = slot.durable.max(seq);
                        slot.error = None;
                    }
                    shared.changed.notify_all();
                    return;
                }
                // Back off only for the failed snapshot. A newer submit may already be queued
                // (and have already notified us) if it arrived while the save was in flight.
                let (slot, _) = shared
                    .changed
                    .wait_timeout_while(slot, retry_after, |slot| !slot.stop && slot.submitted == seq)
                    .unwrap_or_else(|p| p.into_inner());
                retry_after = if slot.submitted > seq { first_retry } else { (retry_after * 2).min(MAX_RETRY) };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_in_flight_failure_does_not_fail_the_newer_wait() {
        let mut slot = Slot { submitted: 3, durable: 1, attempts: 1, ..Slot::default() };
        let attempts_at_start = slot.attempts;
        // Sequence 2 started before the wait for sequence 3, but failed during it.
        slot.attempts += 1;
        slot.error = Some((2, "sequence 2 failed".into()));
        assert_eq!(slot.durability_result(3, attempts_at_start, false), None);
        assert_eq!(
            slot.durability_result(3, attempts_at_start, true),
            Some(Err("saving to disk is taking longer than expected".into()))
        );

        assert_eq!(slot.durability_result(2, attempts_at_start, false), Some(Err("sequence 2 failed".into())));
        assert_eq!(slot.durability_result(2, slot.attempts, true), Some(Err("sequence 2 failed".into())));
        assert_eq!(slot.durability_result(1, attempts_at_start, false), Some(Ok(())));
        slot.submitted = 4;
        slot.attempts += 1;
        slot.error = Some((4, "sequence 4 failed".into()));
        assert_eq!(slot.durability_result(3, attempts_at_start, false), Some(Err("sequence 4 failed".into())));
    }

    #[test]
    fn a_new_snapshot_queued_during_a_failed_write_does_not_back_off() {
        use std::sync::mpsc::channel;

        const WATCHDOG: Duration = Duration::from_secs(5);
        let shared = Arc::new(Shared { slot: Mutex::new(Slot::default()), changed: Condvar::new() });
        let worker = shared.clone();
        let (started, writing) = channel();
        let (finish_old, fail_old) = channel();
        let (finish_new, save_new) = channel();
        let writer = StateWriter {
            shared,
            thread: Some(std::thread::spawn(move || {
                run(
                    &worker,
                    |state| {
                        let _ = started.send(state.owner_id.clone());
                        if state.owner_id == "old" {
                            let _ = fail_old.recv();
                            Err(crate::Error::InvalidInput("old snapshot".into()))
                        } else {
                            let _ = save_new.recv();
                            Ok(())
                        }
                    },
                    MAX_RETRY,
                );
            })),
        };
        // On unwind, drop the senders before StateWriter::drop joins the worker.
        let (finish_old, finish_new) = (finish_old, finish_new);

        let old = writer.submit(Arc::new(LocalState { owner_id: "old".into(), ..LocalState::default() }));
        assert_eq!(writing.recv_timeout(WATCHDOG).unwrap(), "old");
        let new = writer.submit(Arc::new(LocalState { owner_id: "new".into(), ..LocalState::default() }));
        finish_old.send(()).unwrap();

        assert_eq!(writing.recv_timeout(WATCHDOG).expect("new snapshot waited for old backoff"), "new");
        assert!(writer.status().error.unwrap().contains("old snapshot"));
        assert!(writer.status().durable < old);
        finish_new.send(()).unwrap();
        writer.wait_durable(new, WATCHDOG).unwrap();
        assert_eq!(writer.status(), WriterStatus { submitted: new, durable: new, error: None });
    }
}
