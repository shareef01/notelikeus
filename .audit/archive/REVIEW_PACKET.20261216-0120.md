# Review packet: 2.10.1 (consolidated; earlier rounds in archive/)

**FINAL READY TO MERGE.** PR #607, head `b5d94b0b20104b4327f88c3092043bf4548c4a64`, base `a40425cd` (= origin/main, 0 behind). Mergeable, CLEAN. CI 52 pass, 7 skipped, 0 fail (one webkit e2e shard cancelled at its time limit, passed on re-run). No reviews or open threads.
Diff vs origin/main: 40 files, +839/-40. Last push changed only `CHANGELOG.md` (heading date). Files outside source, tests, migration, docs and version files: none. `.audit/` is untracked and not in the PR.

## Commits (oldest first)
`ab504e42` NEW-33 base · `8719d1a2` typing test · `6d223b40` NEW-07 migration · `e63ab853` NLK-05 · `4edbd126` NLK-10 · `895220c4` NEW-09 · `bb395a01` privacy · `86dda7bd` changelog · `fcf426f5` version · `d47f88f0` backend doc · `dc554bc5` privacy correction · `9a9bc56a` migration comment · `76205db8` NEW-33 UX · `b841b2a5` changelog · `f0986f7e` copy-confirmation fix · `b5d94b0b` changelog date.

## Evidence kept
- Migration `supabase/migrations/20261215000000_revoke_clear_note_tombstone.sql`: `REVOKE EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) FROM PUBLIC, anon, authenticated;` plus comments (effect, no released caller, rollback GRANT). One signature, ACL `{postgres, service_role}`; no SQL caller; rollback restores exactly `authenticated`; pgTAP `notelikeus_tombstone_clear_revoked` and the full suite (541) pass.
- NEW-07 pre-migration test: the call deleted the caller's own tombstone while direct DELETE gave 42501; classified P2.
- Privacy wording approved by the owner; sources checked against `notesSealing.ts`, `uiStore.ts`, `client.ts`, `pendingDeletionStash.ts`, `swReminderPayload.ts`, attachment metadata. No cloud-field claim added.
- NEW-33: `OutdatedDatabaseNotice.tsx` ties copy and manual-copy confirmation to the exact text; tests: notice unit tests (stale copy, typing during copy, fallback confirmation), `EditorScreen.outdatedDatabase.test.tsx` (4), existing pendingSaves/idb tests. Ordinary save failures keep Retry.
- Local gates on `f0986f7e`: oxlint no errors, tsc, vitest 1714, build (placeholder URL on the command line only), pgTAP 541; Android debug build and Rust locked check after the bump.
- Build guard (`supabaseConnectSrc.ts`) untouched; no env files committed.

## Release sequence and owner actions
See RELEASE_CHECKLIST.md (merge → Supabase dispatch from main → verify migration → Pages approval → tag → desktop-rust with release_tag). Every publishing step is owner-only.

## Limitations
Not verified in production: image note on two devices, Pixel photo share and reminder, Windows ZIP run, iOS, live cloud wipe, restore rehearsal. NEW-33 not reproduced live. NEW-09 web only.

## FINAL READY TO MERGE

## Post-2.10.1 (local, unpushed) branch maint/post-2.10.1
- c68e8f1b ci: retry transient apt, hung installs and Supabase API 5xx in CI gates (4 files; scripts/ops/retry-on-connect.sh + test, web.yml, desktop-rust.yml)
- 990435f0 Offer Reload, not Retry, when a newer build holds the notes database (MainScreen, notesStore, 2 hooks, tests, e2e)
Group as two PRs: CI resilience; outdated-tab Reload. Suggested release: 2.10.2 (patch: one P3 UX fix, no schema or feature change).

## UX audit commits (local, branch ux/audit, unpushed)
- 5cad82a9 Give each note text block its own direction (Arabic RTL) + e2e/rtl-text.spec.ts
- 15c4d679 Let a long checklist item wrap + e2e/checklist-long-item.spec.ts, test selectors input->textarea
Group: two small PRs or one "note text rendering" PR; both web-only.

## PR 610 (single web-only UX PR) head de6838fa: CI green. Includes history-route fix f5316403 (UX-04). Suggested release 2.10.2.

## Visual audit (branch ux/visual-audit, 1 local commit f07ea45a, unpushed)
See VISUAL_AUDIT.md. V-01 fixed; V-02..V-12 await approval.
