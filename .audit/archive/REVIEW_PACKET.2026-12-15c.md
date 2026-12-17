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
