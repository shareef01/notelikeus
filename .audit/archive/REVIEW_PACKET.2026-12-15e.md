# Review packet: 2.10.1 release candidate (local, nothing pushed)

Branch `maint/2.10.1`, HEAD `d47f88f0`, base `v2.10.0` = `a40425cd` (= origin/main). Tree clean except untracked `.audit/` (not committed).
**Correction to the earlier packet:** `origin/maint/2.10.1` (`86dda7bd`) already backs open PR [#607](https://github.com/shareef01/notelikeus/pull/607) (mergeable). All its checks pass: web e2e on 7 browser projects, Android/instrumented API 30+36, Rust, database-tests, Worker, CodeQL. `fcf426f5` and `d47f88f0` are local only; HEAD is 2 ahead, 0 behind origin/maint/2.10.1, 10 ahead of origin/main (= base `a40425cd`, 0 behind). No history rewrite needed.

## Commits since v2.10.0 (by finding)
| ID | Commit | Change |
|---|---|---|
| NEW-33 | `ab504e42` | Outdated-tab recovery: `web/src/lib/local/idb.ts` (`registration.update()` on VersionError, reload still gated on editor saves), `useNoteEditor.ts`, `runNoteAction.ts`, `EditorScreen.tsx`, `editorTypes.ts` |
| (test) | `8719d1a2` | `useNoteEditor.inFlightMerge.test.tsx`: typing during a pin-only save keeps both edits |
| NEW-07 | `6d223b40` | Migration `20261215000000` + pgTAP `notelikeus_tombstone_clear_revoked`; two older pgTAP files call the function as superuser |
| NLK-05 | `e63ab853` | "Exports are not encrypted" in web `ProfileSheet.tsx`, Android `ProfileSheet.kt`/`strings.xml`, Rust `app.slint` |
| NLK-10 | `4edbd126` | Snapshot re-read waits 500 ms, 2 s: `pagedSnapshot.ts`, `PagedSnapshotReader.kt`, `notelikeus-core/src/http.rs` (blocks a Rust sync thread up to 2.5 s) |
| NEW-09 | `895220c4` | `useAuth.ts`, `supabaseAuth.ts`: a session end is definite only when not `AuthRetryableFetchError`; only then reminders are cancelled |
| NLK-04 | `bb395a01` | Privacy wording (below), already committed as its own docs commit |
| — | `86dda7bd` | Changelog entries |
| release | `fcf426f5` | Version 2.10.1 / versionCode 25: `androidApp/build.gradle.kts`, `gradle.properties`, `web/package.json` + lock, `desktop-rust/Cargo.toml` + `Cargo.lock` (4 workspace entries; third-party `unicase 2.10.0` untouched). Changelog: empty `[Unreleased]` + `[2.10.1] — not yet released` |
| NEW-07 doc | `d47f88f0` | `docs/BACKEND_ARCHITECTURE.md` no longer lists the function as callable |
SECURITY.md already says `2.10.x` supported; no change needed.

## Privacy wording (needs owner approval; `bb395a01` is separable and revertable)
Web, before: "Other IndexedDB metadata (flags, colors, sync cursors) remains readable at the profile boundary."
After (in `PRIVACY_POLICY.md`, `web/public/privacy.html`, `PrivacyPolicyDialog.tsx`): "Everything else the app keeps in the browser is readable at the profile boundary: labels, reminder times, colours, flags and sync cursors in IndexedDB, and label names, saved filters and recent searches in local storage."
Added under Backups: "**Neither format is encrypted.** Anyone who has an exported file can read the notes in it."
Last-updated date: November/September 2026 → December 2026.
Caveat: I did not independently re-verify the local-storage claim in this pass.

## Migration `supabase/migrations/20261215000000_revoke_clear_note_tombstone.sql` (NEW-07)
```sql
-- NEW-07: `clear_note_tombstone` removed a deletion without the per-owner write lock and without a
-- revision, so no other client learned of it and a stale copy there could bring the note back.
--
-- No current or released client calls it: restoring a deleted note goes through `restore_note`,
-- which takes the lock, deletes the tombstone itself and writes the note under a new revision.
-- Execution is revoked rather than the function dropped, so the rollback is one GRANT.
--
-- Rollback: GRANT EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) FROM PUBLIC, anon, authenticated;
```
- Effect: no schema or data change, no sync-protocol change. API roles lose EXECUTE; function and owner/superuser access remain.
- 2.10.0 compatibility: `git grep` of tag `v2.10.0` finds no caller outside migrations, tests and one doc line. 2.10.0 clients restore via `restore_note`, so they are unaffected.
- Order: apply before tagging (release job refuses otherwise); it is independent of the web deploy. Failure: the statement is atomic; re-run is idempotent. Recovery: the GRANT above.
- Tested on the isolated local Supabase (127.0.0.1:54325, migration already applied there): `supabase test db` 44 files, 541 tests, PASS, including `notelikeus_tombstone_clear_revoked`. Nothing applied to production.

## Validation on this tree (post-bump)
- `git diff --check` clean. Web: oxlint (warnings only, pre-existing style), `tsc -b --noEmit`, vitest 1701 pass + tooling test, production build OK (needs a non-empty `VITE_SUPABASE_URL`; local `.env` is empty, so I used a placeholder).
- Rust: `fmt --check`, `cargo check --locked --workspace`, `cargo test --locked -p notelikeus-core` pass.
- Android: `assembleDebug` + `detekt` pass; APK metadata versionCode 25 / versionName 2.10.1.
- Reused from `86dda7bd` (code unchanged since): Chromium e2e 198 (4 skipped), Worker 198, Kotlin unit/desktop, lint, androidTest compile, clippy.
- Not run: CI, other browsers, emulator/device, Windows run, signed builds, `.nlkbak`/restore rehearsal.

## Limitations
- NEW-33 not reproduced live; the fix covers the gap in the current build only (pre-IDB-3 bundles still need a reload).
- NEW-09 is web only; a device never reopened still fires reminders.
- Open and deferred items: STATE.md.

## Proposed PR and deployment
One PR from `maint/2.10.1` (changes are small, independent). Reviewers may drop `bb395a01` if the wording is not approved; the bump and changelog do not depend on it.
Sequence: review and approve wording → push, PR, CI green → set changelog date → merge → approve web deploy → apply Supabase migration → tag `v2.10.1` → `desktop-rust` with `release_tag`. Roll forward only; IndexedDB stays 3.

## Is 2.10.1 justified and ready?
Justified: a revoked unsafe RPC (P1), a user-visible recovery path (P2), and two accuracy fixes to what the app tells users about unencrypted exports and local data. Ready for independent review, not for release: wording approval, CI, and the migration step are outstanding.

---
# Independent-review addendum (from `d47f88f0`)

## Branches and CI
Local = origin/maint/2.10.1 + 2 commits (bump, docs). PR #607 CI is green for `86dda7bd`; the two new commits change only versions, one changelog heading and one doc line, so CI on them is not yet run.
Diffstat v2.10.0..HEAD: 36 files, +445/-37. Outside source/tests: CHANGELOG.md, PRIVACY_POLICY.md, web/public/privacy.html, docs/BACKEND_ARCHITECTURE.md, and the version files below.

## Privacy wording vs code (full detail: `.audit/privacy-corrections.PROPOSED.md`, not applied)
Exact diff is in the earlier section; the web sentence committed in `bb395a01`: "Everything else the app keeps in the browser is readable at the profile boundary: labels, reminder times, colours, flags and sync cursors in IndexedDB, and label names, saved filters and recent searches in local storage."
- Supported: sealing covers only title, content, checklist and attachment placements (`notesSealing.ts:107-112`); labels, reminder times, colours, flags are unsealed in IndexedDB; recent searches and saved filters persist in localStorage `notelikeus-ui` (`uiStore.ts:144-151`); exports unencrypted.
- Inaccurate or incomplete: (1) "Everything else" omits the supabase-js sign-in session in localStorage (`client.ts:17`), the deleted-note list (`pendingDeletionStash.ts`, ids/times/digests) and the CacheStorage reminder list (`sw.ts:41`; ids and times only, text is fixed "Reminder"). (2) "label names in local storage" is true only through saved filters; note labels live in IndexedDB.
- Proposed minimal replacement is in the proposal file; the committed commit is untouched. Needs your decision.

## NEW-07 migration (verified on local Supabase, nothing remote touched)
Full SQL is in the section above (unchanged).
- Signatures: one function, `clear_note_tombstone(text)`, SECURITY INVOKER, owner postgres; no overloads.
- ACL now `{postgres, service_role}`; PUBLIC, anon, authenticated have no EXECUTE (`has_function_privilege` false for anon/authenticated). `service_role` keeps it (the migration does not touch it; nothing in the hosted sweep uses it).
- Internal use: no other function body references it (`pg_proc.prosrc` search = 0); only two older pgTAP files call it, as superuser. Direct tombstone DELETE was already blocked.
- Released clients: `git grep` at tag v2.10.0 finds no client caller (restore uses `restore_note`).
- pgTAP: `notelikeus_tombstone_clear_revoked` asserts the privilege check, SQLSTATE 42501 on call, and blocked direct delete; whole suite 541 pass.
- Rollback tested in a rolled-back local transaction: the GRANT yields `{postgres, service_role, authenticated}` = the pre-migration ACL, anon still denied.
- Order: apply before tagging; independent of web deploy; idempotent; no data change.

## NEW-33 recovery
Excerpts (full diff: `git diff v2.10.0..HEAD -- web/src/lib/local/idb.ts web/src/hooks/useNoteEditor.ts`):
- `idb.ts`: on `VersionError`, `fetchNewerBuild()` (`registration.update()`, no reload) then reject with `NotesDatabaseOutdatedError('Notelikeus was updated in another tab. Copy any unsaved text, then reload this page.')`.
- `useNoteEditor.ts:~326`: failed save sets `saveFailed: true` and `saveFailureReason` from that error; the draft state is untouched.
- `EditorScreen.tsx:676`: banner shows `saveFailureReason ?? 'Could not save this note. Your changes are still here.'`; `runNoteAction.ts` shows the same message in a toast instead of "Check your connection".
- Existing data: nothing is written or deleted; the open is rejected before any store access.
- Dirty drafts: tests `useNoteEditor.pendingSaves.test.tsx` ("keeps the edit and says why...", "stays pending after a failed save...") show content kept and `hasPendingEditorSaves()` true, so `main.tsx` (`whenEditorSavesSettled().then(reload)`) never reloads over it. `idb.newerDatabase.test.ts` covers the fetch and the no-auto-reload. These passed in the 1701-test run; not repeated.
- **Finding on Retry:** Retry does reopen the database (a rejected open clears `dbPromise`, `idb.ts:93-104`), but a VersionError persists while this tab runs the older code, so Retry cannot succeed. The real recovery is manual: copy the text, reload (the newer worker is already fetched). Nothing reloads a dirty tab for the user, and "Discard changes" drops the draft. Left as is; a "Reload" action that first copies the draft would be a separate change.

## Production build guard
`web/src/lib/hosting/supabaseConnectSrc.ts` (throws "Cannot pin CSP: VITE_SUPABASE_URL is not a pin-able origin") is untouched since v2.10.0. `.env` and `.env.staging` are git-ignored; tracked env files are `.env.example` and the pre-existing `.env.e2e`. The placeholder URL was passed only on the command line; no placeholder or env file is in any commit. `dist/` is ignored.

## Versions
Android 2.10.1 / versionCode 25 (`androidApp/build.gradle.kts:59`, `gradle.properties:43`); web package.json and lock 2.10.1; `desktop-rust/Cargo.toml` and 4 workspace entries in Cargo.lock 2.10.1; `unicase 2.10.0` untouched; SECURITY.md already `2.10.x`; changelog `[Unreleased]` (empty) above `[2.10.1] — not yet released`.

## Proposed PR scope and order
Keep PR #607 as the single PR; push the 2 local commits to it only when you approve. Decision points: privacy wording (keep `bb395a01`, apply the proposed correction as a separate commit, or drop). Sequence: approve wording and push → CI green on new HEAD → set changelog date → merge → approve web deploy → apply Supabase migration `20261215000000` (production) → tag `v2.10.1` → `desktop-rust` with `release_tag`.

## READY FOR INDEPENDENT REVIEW
Open items for the reviewer: privacy corrections, Retry behaviour, CI on the two new commits.

---
# Round 3 (after independent review) — READY TO PUSH
Commits on top of PR #607 (`86dda7bd`), oldest first: `fcf426f5` version bump; `d47f88f0` backend doc; `dc554bc5` privacy correction; `9a9bc56a` migration comment; `76205db8` NEW-33 recovery UX; `b841b2a5` changelog. Diff vs origin/maint/2.10.1: 18 files, +252/-23; vs origin/main: 39 files, +675/-40. HEAD `b841b2a5`; tree clean except untracked `.audit/`. No history rewritten.

## NLK-04 corrected wording (web bullet, identical in PRIVACY_POLICY.md, privacy.html, PrivacyPolicyDialog.tsx; `docs/LOCAL_ENCRYPTION_AT_REST.md:183` already says attachment metadata is readable)
> Note titles, bodies, checklists and the positions of images within a note in IndexedDB, and staged pending attachment blobs, are sealed with AES-GCM under non-extractable WebCrypto keys (profile-at-rest only; not an XSS control). The rest is not sealed and is readable at the profile boundary. In IndexedDB: labels, reminder times, flags, colours, timestamps, attachment identifiers, types and sizes, and sync cursors. In local storage: the sign-in session while signed in, saved filters (their names, search words and any label names they use), recent searches, and a list of deleted notes (ids, deletion times and a fingerprint of each). In CacheStorage: the ids and times of pending reminders, never note text.
Sources: `notesSealing.ts` (`blankSecrets` removes only title, content, checklist, placements), `supabaseAttachmentMetadata.ts`, `uiStore.ts` persist `notelikeus-ui`, `client.ts` persistSession, `pendingDeletionStash.ts`, `swReminderPayload.ts` (fixed text). The export-not-encrypted sentence is unchanged. Cloud-visible fields: no claim added (not re-verified).

## NEW-33 behaviour (`OutdatedDatabaseNotice.tsx`, `outdatedDraft.ts`, `EditorScreen.tsx`, `runNoteAction.ts`)
- Only for `NotesDatabaseOutdatedError` (VersionError). Other save failures keep the old banner, Retry save and Discard.
- Retry is not shown (it cannot succeed); the bottom-bar retry is hidden too.
- Draft present: "Copy draft" (user click only; title, text, checklist as `[ ]`/`[x]` lines). Success: "Draft copied." Clipboard blocked or missing: a read-only, auto-selecting textarea with the text. "Reload page" stays disabled until the copy succeeded or the textarea is shown. Never copies or reloads on its own; no deletion, no schema change, IndexedDB v3 untouched.
- Nothing to lose: Reload is enabled at once. Unstored images added in this tab: warning that they cannot be copied and reloading loses them. Guidance covers offline or failed update: "If the message returns after reloading, close every Notelikeus tab and open it again while online."
- List actions: toast offers Reload only when `hasPendingEditorSaves()` is false.
- Tests: `OutdatedDatabaseNotice.test.tsx` (6, incl. `draftAsText`), updated `idb.newerDatabase.test.ts`; existing `pendingSaves` tests still prove the draft is kept and no auto-reload.
- Not covered: no component test of EditorScreen wiring; images that are only pending cannot be preserved by this notice.

## NEW-07 classification
Pre-migration test (local, rolled-back txn): as `authenticated`, `apply_note_delete` then `delete from note_tombstones` → 42501 "direct table mutation not allowed"; `clear_note_tombstone('1')` → `{"cleared": true}`, tombstone count 1 → 0. So the function was an effective mutation, not just an EXECUTE grant, but only on the caller's own rows, without lock or revision. Severity corrected P1 → P2 (own account; harm is a stale device resurrecting a deleted note; no released caller). Migration comment and changelog corrected; migration statement unchanged. ACL and rollback evidence stands from the previous round.

## Migration gates and order (read from workflows)
- `cloudflare-pages.yml` `deploy` (push to main / after Web CI): runs `require-migrations-applied.sh` before deploying; `environment: production`.
- `android.yml` (tag `v*`, line 412+) and `desktop-rust.yml` (line 333+): same check at the tag's commit.
- `supabase.yml` `deploy`: `workflow_dispatch` and `github.ref == refs/heads/main` only (line 235), so the migration can be applied only after merge. The earlier packet's "approve web deploy → apply migration" was wrong.
- Correct: push → CI → merge → dispatch Supabase CI from main (apply `20261215000000`) → re-run/approve Pages deploy → tag. Merge itself triggers a Pages deploy that will stop at the gate until then.

## Results (this tree)
`git diff --check` clean; oxlint (warnings only), `tsc -b --noEmit`, vitest 216 files / 1707 tests pass, production build OK (placeholder URL on the command line only), pgTAP 44 files / 541 tests PASS. Reused unchanged: Kotlin, Android build, detekt, Rust (no changes there since the last run). Not run: CI on the new commits, e2e.

## Final commit list proposed
As above, six commits, in order; privacy commits `bb395a01` and `dc554bc5` are separable if wording is not approved.

## READY TO PUSH

---
# Round 4 — READY TO MERGE
Final head `f0986f7e` (PR #607, mergeable). Pushed to `maint/2.10.1` without force: `fcf426f5`, `d47f88f0`, `dc554bc5`, `9a9bc56a`, `76205db8`, `b841b2a5`, `f0986f7e`. PR description rewritten (REST API; `gh pr edit` fails on classic Projects).
Privacy wording: owner approved; `bb395a01` and `dc554bc5` kept.
NEW-33 defects found and fixed in `f0986f7e` (`OutdatedDatabaseNotice.tsx`): (1) a copy stayed "confirmed" after further typing; (2) text typed while the clipboard call was pending could authorise reloading; (3) the manual-copy fallback enabled Reload with no confirmation. Now the copy and a "I have copied this text myself" checkbox are each tied to the exact text; typing withdraws both. Ordinary save failures unchanged (Retry save kept).
Tests: `OutdatedDatabaseNotice.test.tsx` (stale copy, in-flight typing, fallback confirmation), new `EditorScreen.outdatedDatabase.test.tsx` (4: no Retry/Copy/Reload/Discard wiring, discard works, stale copy on screen, ordinary failure keeps Retry). Web gates after fix: oxlint no errors, tsc clean, vitest 217 files / 1714 tests, build OK (placeholder URL, command line only).
CI on PR #607 (`f0986f7e`): 52 pass, 7 skipped (deploy, deploy-preview, release, Rust package for a release, Worker verify run), 0 fail. No fixes were needed.
Remaining blockers (all owner actions): merge; dispatch Supabase CI from `main`; approve Pages deploy only after the migration; set changelog date; tag `v2.10.1`; `desktop-rust` with `release_tag`. Unverified in production: items in STATE.md "Open". Release date stays pending.
## READY TO MERGE
