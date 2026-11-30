//! Concurrent-edit rules, ported from Kotlin `ConflictResolution` and `NoteSyncEngine.cloudWinsConflict`
//! and pinned by `contracts/sync/inbound-resolution.json`. Nothing is merged and nothing is discarded:
//! when the cloud moved on and this device holds an unsynced edit with different words, the cloud
//! keeps the note and the local words become a "(conflicted copy)".

use crate::model::Note;
use serde::{Deserialize, Serialize};

pub const COPY_SUFFIX: &str = " (conflicted copy)";
pub const BLANK_COPY_TITLE: &str = "Conflicted copy";
/// `validate_note_payload` rejects longer titles (UTF-16 units); a copy that can never upload is not preserved.
const MAX_TITLE_LENGTH: usize = 2000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboundAction {
    /// Write the cloud version.
    Accept,
    /// Keep the local row; it is newer, or a pending edit on the revision the cloud still holds.
    KeepLocal,
    /// Re-home the local words as a conflicted copy, then write the cloud version.
    Fork,
}

/// Exact against the synced baseline (equality, so a skewed clock cannot fake an edit). Without one,
/// "edited after the last server stamp the row saw".
pub fn is_locally_edited(local: &Note, synced_timestamp: Option<i64>) -> bool {
    match synced_timestamp {
        Some(synced) => local.timestamp != synced,
        None => local.server_updated_at.is_some_and(|stamp| local.timestamp > stamp),
    }
}

/// Same words: title, body, labels and checklist. Pin, colour, order and reminders do not count.
pub fn authored_content_equal(a: &Note, b: &Note) -> bool {
    let labels = |n: &Note| {
        let mut l = n.labels.clone();
        l.sort();
        l
    };
    let checklist = |n: &Note| {
        let mut c: Vec<_> = n.checklist.iter().map(|i| (i.position, i.is_checked, i.text.clone())).collect();
        c.sort_by_key(|(p, _, _)| *p);
        c.into_iter().map(|(_, checked, text)| (checked, text)).collect::<Vec<_>>()
    };
    a.title == b.title && a.content == b.content && labels(a) == labels(b) && checklist(a) == checklist(b)
}

/// A note's flags: everything a user changes that is not its words.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteFlags {
    pub is_pinned: bool,
    pub color: i32,
    pub is_archived: bool,
    pub is_trashed: bool,
    pub reminder_timestamp: Option<i64>,
}

impl NoteFlags {
    pub fn of(note: &Note) -> Self {
        NoteFlags {
            is_pinned: note.is_pinned,
            color: note.color,
            is_archived: note.is_archived,
            is_trashed: note.is_trashed,
            reminder_timestamp: note.reminder_timestamp,
        }
    }

    fn apply_to(self, note: &mut Note) {
        note.is_pinned = self.is_pinned;
        note.color = self.color;
        note.is_archived = self.is_archived;
        note.is_trashed = self.is_trashed;
        note.reminder_timestamp = self.reminder_timestamp;
    }

    /// Each flag from `local` when it changed here since `base`, otherwise from `cloud`.
    pub fn merge(local: Self, base: Self, cloud: Self) -> Self {
        fn pick<T: PartialEq>(local: T, base: T, cloud: T) -> T {
            if local != base { local } else { cloud }
        }
        NoteFlags {
            is_pinned: pick(local.is_pinned, base.is_pinned, cloud.is_pinned),
            color: pick(local.color, base.color, cloud.color),
            is_archived: pick(local.is_archived, base.is_archived, cloud.is_archived),
            is_trashed: pick(local.is_trashed, base.is_trashed, cloud.is_trashed),
            reminder_timestamp: pick(local.reminder_timestamp, base.reminder_timestamp, cloud.reminder_timestamp),
        }
    }
}

/// What this device and the cloud last agreed a note was: the digest of its words and its flags.
/// Recorded whenever the two match (a pull accepted, a push applied), and used only to tell which
/// side changed what when they next disagree (SDI-03).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedBase {
    pub digest: String,
    pub flags: NoteFlags,
}

impl SyncedBase {
    pub fn of(note: &Note) -> Self {
        SyncedBase { digest: authored_content_digest(note), flags: NoteFlags::of(note) }
    }
}

/// How a version this device has not had confirmed meets the cloud's newer one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Merge {
    /// The cloud's version is the answer as it is.
    Accept,
    /// Both sides changed the words differently: the local words become a conflicted copy.
    Fork,
    /// Both sides changed different things: this version holds both, and must be uploaded.
    Merged(Box<Note>),
}

/// Combines `local` (unconfirmed) with `cloud` (the cloud's current version) against `base`, the
/// version both last agreed on. Words: whichever side changed them; both changed them the same way
/// is no conflict; both changed them differently is a [`Merge::Fork`], as before. Flags: each one
/// from the side that changed it, this device's value when both did ([`NoteFlags::merge`]).
/// Without a base nothing can be attributed, and the old rule stands: same words accept the cloud,
/// different words fork.
pub fn merge_with_cloud(local: &Note, cloud: &Note, base: Option<&SyncedBase>) -> Merge {
    let words_equal = authored_content_equal(local, cloud);
    let Some(base) = base else { return if words_equal { Merge::Accept } else { Merge::Fork } };
    let local_words_changed = authored_content_digest(local) != base.digest;
    let cloud_words_changed = authored_content_digest(cloud) != base.digest;
    if !words_equal && local_words_changed && cloud_words_changed {
        return Merge::Fork;
    }
    let flags = NoteFlags::merge(NoteFlags::of(local), base.flags, NoteFlags::of(cloud));
    let mut merged = cloud.clone();
    if local_words_changed && !cloud_words_changed {
        merged.title = local.title.clone();
        merged.content = local.content.clone();
        merged.labels = local.labels.clone();
        merged.checklist = local.checklist.clone();
    }
    flags.apply_to(&mut merged);
    if authored_content_equal(&merged, cloud) && flags == NoteFlags::of(cloud) {
        Merge::Accept
    } else {
        Merge::Merged(Box::new(merged))
    }
}

/// Whether the server stamps (and, on a tie, the client clocks) favour the cloud copy.
pub fn cloud_wins_by_stamp(
    remote_server_updated_at: Option<i64>,
    local_server_updated_at: Option<i64>,
    remote_client_timestamp: Option<i64>,
    local_client_timestamp: i64,
) -> bool {
    match (remote_server_updated_at, local_server_updated_at) {
        (Some(remote), Some(local)) if remote != local => remote > local,
        (Some(_), Some(_)) => remote_client_timestamp.is_some_and(|r| r >= local_client_timestamp),
        // Exactly one side confirmed by the server wins outright: a client clock is spoofable.
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (None, None) => remote_client_timestamp.is_some_and(|r| r > local_client_timestamp),
    }
}

/// The decision for one inbound cloud record.
pub fn decide(local: Option<&Note>, synced_timestamp: Option<i64>, cloud: &Note) -> InboundAction {
    let Some(local) = local else { return InboundAction::Accept };
    let edited = is_locally_edited(local, synced_timestamp);
    if edited && cloud.server_updated_at.is_some() && cloud.server_updated_at == local.server_updated_at {
        return InboundAction::KeepLocal;
    }
    if !cloud_wins_by_stamp(cloud.server_updated_at, local.server_updated_at, Some(cloud.timestamp), local.timestamp) {
        return InboundAction::KeepLocal;
    }
    if edited && !authored_content_equal(local, cloud) { InboundAction::Fork } else { InboundAction::Accept }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn append_framed(key: &mut String, value: &str) {
    key.push_str(&utf16_len(value).to_string());
    key.push(':');
    key.push_str(value);
}

/// Fingerprint of a note's words, identical to Kotlin and web `authoredContentDigest` (cyrb53 over
/// UTF-16 code units, "v2:" + base 36). Recorded with a delete made before the revision was known.
pub fn authored_content_digest(note: &Note) -> String {
    let mut key = String::from("v2|");
    append_framed(&mut key, &note.title);
    append_framed(&mut key, &note.content);
    let mut items: Vec<_> = note.checklist.iter().collect();
    items.sort_by_key(|i| i.position);
    key.push_str(&items.len().to_string());
    key.push(':');
    for item in items {
        key.push(if item.is_checked { '1' } else { '0' });
        append_framed(&mut key, &item.text);
    }
    let mut labels = note.labels.clone();
    labels.sort();
    key.push_str(&labels.len().to_string());
    key.push(':');
    for label in &labels {
        append_framed(&mut key, label);
    }

    let mut h1: i32 = 0xdeadbeef_u32 as i32;
    let mut h2: i32 = 0x41c6ce57;
    for unit in key.encode_utf16() {
        let c = i32::from(unit);
        h1 = (h1 ^ c).wrapping_mul(-1_640_531_535);
        h2 = (h2 ^ c).wrapping_mul(1_597_334_677);
    }
    let ushr = |x: i32, n: u32| ((x as u32) >> n) as i32;
    h1 = (h1 ^ ushr(h1, 16)).wrapping_mul(-2_048_144_789) ^ (h2 ^ ushr(h2, 13)).wrapping_mul(-1_028_477_387);
    h2 = (h2 ^ ushr(h2, 16)).wrapping_mul(-2_048_144_789) ^ (h1 ^ ushr(h1, 13)).wrapping_mul(-1_028_477_387);
    let value: u64 = 4_294_967_296_u64 * (2_097_151_u64 & (h2 as i64 as u64)) + (h1 as u32 as u64);
    format!("v2:{}", to_base36(value))
}

fn to_base36(mut value: u64) -> String {
    if value == 0 {
        return "0".into();
    }
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while value > 0 {
        out.push(digits[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).expect("ascii")
}

pub fn is_conflicted_copy_title(title: &str) -> bool {
    title == BLANK_COPY_TITLE || title.ends_with(COPY_SUFFIX)
}

/// A new, never-synced note carrying `local`'s words under `new_id`.
pub fn conflicted_copy_of(local: &Note, new_id: i64) -> Note {
    let title = if local.title.trim().is_empty() {
        BLANK_COPY_TITLE.to_string()
    } else {
        let keep = MAX_TITLE_LENGTH - utf16_len(COPY_SUFFIX);
        let mut taken = String::new();
        let mut units = 0;
        for ch in local.title.chars() {
            units += ch.len_utf16();
            if units > keep {
                break;
            }
            taken.push(ch);
        }
        taken + COPY_SUFFIX
    };
    Note { id: new_id.to_string(), local_id: new_id, title, server_updated_at: None, ..local.clone() }
}

/// The redacted account tag diagnostics carry (FNV-1a 32 over UTF-16 units), as on every client.
pub fn owner_tag(owner_id: Option<&str>) -> String {
    match owner_id {
        None | Some("") => "none".into(),
        Some("__guest__") => "guest".into(),
        Some(id) => {
            let mut hash: u32 = 0x811c9dc5;
            for unit in id.encode_utf16() {
                hash ^= u32::from(unit);
                hash = hash.wrapping_mul(0x0100_0193);
            }
            format!("acct-{hash:08x}")
        }
    }
}

// --- Reviewing a conflicted copy (the web's `conflictReview.ts`) -------------------------------------

/// The title the copy's original had, or None for an untitled copy (nothing to match on).
pub fn original_title_of(copy_title: &str) -> Option<&str> {
    copy_title.strip_suffix(COPY_SUFFIX)
}

/// The live note the copy was most likely split from: the one note, not trashed and not itself a copy,
/// whose title is the copy's without the suffix. A copy carries no link to its original, so this is a
/// best guess, and None when it is not unambiguous: better no pairing than the wrong one.
pub fn find_original<'a>(copy: &Note, notes: impl IntoIterator<Item = &'a Note>) -> Option<&'a Note> {
    let title = original_title_of(&copy.title).filter(|t| !t.trim().is_empty())?;
    let mut candidates = notes
        .into_iter()
        .filter(|n| n.id != copy.id && !n.is_trashed && !is_conflicted_copy_title(&n.title) && n.title == title);
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

/// One line of a version under review.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReviewLine {
    pub text: String,
    /// Not in the other version.
    pub changed: bool,
}

fn review_lines(note: &Note) -> Vec<String> {
    let mut lines: Vec<String> =
        if note.content.is_empty() { Vec::new() } else { note.content.split('\n').map(str::to_string).collect() };
    let mut items = note.checklist.clone();
    items.sort_by_key(|i| i.position);
    lines.extend(items.iter().map(|i| format!("{} {}", if i.is_checked { '☑' } else { '☐' }, i.text)));
    lines
}

fn mark_against(lines: &[String], other: &[String]) -> Vec<ReviewLine> {
    let mut left: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    for line in other {
        *left.entry(line.as_str()).or_default() += 1;
    }
    lines
        .iter()
        .map(|text| {
            let unmatched = left.get_mut(text.as_str()).filter(|n| **n > 0);
            let changed = match unmatched {
                Some(n) => {
                    *n -= 1;
                    false
                }
                None => true,
            };
            ReviewLine { text: text.clone(), changed }
        })
        .collect()
}

/// Each version's lines (body, then checklist items), marked where the other version has no such line.
/// Deliberately simple: "which lines are only here" is what someone comparing two versions needs.
pub fn compare_versions(a: &Note, b: &Note) -> (Vec<ReviewLine>, Vec<ReviewLine>) {
    let (lines_a, lines_b) = (review_lines(a), review_lines(b));
    (mark_against(&lines_a, &lines_b), mark_against(&lines_b, &lines_a))
}

#[cfg(test)]
mod merge_tests {
    use super::*;

    fn note(content: &str) -> Note {
        Note { id: "1".into(), title: "Groceries".into(), content: content.into(), ..Note::new(1, 0) }
    }

    #[test]
    fn flags_changed_on_different_sides_both_survive() {
        let base_note = note("milk");
        let base = SyncedBase::of(&base_note);
        let local = Note { is_trashed: true, ..base_note.clone() };
        let cloud = Note { reminder_timestamp: Some(9_000), color: 4, ..base_note.clone() };
        let Merge::Merged(merged) = merge_with_cloud(&local, &cloud, Some(&base)) else { panic!("expected a merge") };
        assert!(merged.is_trashed, "trashed here");
        assert_eq!((merged.reminder_timestamp, merged.color), (Some(9_000), 4), "set elsewhere");
    }

    #[test]
    fn words_changed_on_one_side_only_are_kept_without_a_copy() {
        let base_note = note("milk");
        let base = SyncedBase::of(&base_note);
        let local = Note { content: "milk, bread".into(), ..base_note.clone() };
        let cloud = Note { is_archived: true, ..base_note.clone() };
        let Merge::Merged(merged) = merge_with_cloud(&local, &cloud, Some(&base)) else { panic!("expected a merge") };
        assert_eq!((merged.content.as_str(), merged.is_archived), ("milk, bread", true));
        // A cloud that already holds everything is accepted as is.
        assert_eq!(merge_with_cloud(&base_note, &cloud, Some(&base)), Merge::Accept);
    }

    #[test]
    fn different_words_on_both_sides_still_fork() {
        let base_note = note("milk");
        let base = SyncedBase::of(&base_note);
        let local = Note { content: "milk, bread".into(), is_pinned: true, ..base_note.clone() };
        let cloud = Note { content: "milk, eggs".into(), ..base_note };
        assert_eq!(merge_with_cloud(&local, &cloud, Some(&base)), Merge::Fork);
    }

    #[test]
    fn without_a_base_the_old_rule_stands() {
        // Negative control: the flags cannot be attributed, so the cloud's are kept, as before SDI-03.
        let local = Note { is_pinned: true, ..note("milk") };
        let cloud = Note { is_archived: true, ..note("milk") };
        assert_eq!(merge_with_cloud(&local, &cloud, None), Merge::Accept);
        assert_eq!(merge_with_cloud(&note("bread"), &cloud, None), Merge::Fork);
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;
    use crate::model::ChecklistItem;

    fn note(id: &str, title: &str, content: &str) -> Note {
        Note { id: id.into(), title: title.into(), content: content.into(), ..Note::new(1, 0) }
    }

    #[test]
    fn the_original_is_the_one_live_note_with_the_copys_title() {
        let original = note("1", "Groceries", "milk");
        let copy = note("2", "Groceries (conflicted copy)", "milk\neggs");
        let trashed = Note { is_trashed: true, ..note("3", "Groceries", "") };
        assert_eq!(find_original(&copy, [&original, &copy, &trashed]).map(|n| n.id.as_str()), Some("1"));
        let twin = note("4", "Groceries", "");
        assert!(find_original(&copy, [&original, &twin]).is_none(), "two candidates: no guess");
        assert!(find_original(&note("5", "Conflicted copy", ""), [&original]).is_none(), "untitled copy");
        assert_eq!(original_title_of("Trip (conflicted copy)"), Some("Trip"));
    }

    #[test]
    fn lines_only_in_one_version_are_marked() {
        let a = note("1", "T", "milk\neggs\nmilk");
        let mut b = note("2", "T (conflicted copy)", "milk\nbread");
        b.checklist = vec![ChecklistItem { text: "socks".into(), is_checked: true, position: 0 }];
        let (left, right) = compare_versions(&a, &b);
        let marks = |lines: &[ReviewLine]| lines.iter().map(|l| (l.text.clone(), l.changed)).collect::<Vec<_>>();
        assert_eq!(marks(&left), [("milk".into(), false), ("eggs".into(), true), ("milk".into(), true)]);
        assert_eq!(marks(&right), [("milk".into(), false), ("bread".into(), true), ("☑ socks".into(), true)]);
    }
}
