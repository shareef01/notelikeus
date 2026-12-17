# FINAL APPROVAL (2026-12-14): READY FOR OWNER MERGE

Independent engineering review approves PR #604 at `ee1ef3d9`. Not merged, deployed or published.
Re-verified: head unchanged, main not ahead; 45 pass / 0 fail / 9 skipped; MERGEABLE, CLEAN; 0 reviews, comments
and review threads. Protections on main: 12 required checks (not strict), admins enforced, no force push, no
required GitHub review or conversation resolution. `production` env: one reviewer, branch policy.
PR body corrected (desktop quarantine). Commit message `2c7df028` keeps the overbroad line: see RELEASE_CHECKLIST.

**Accepted limitations:** roll-forward only; old tab through a hard reload may lose <1 s of typing; desktop NEW-15;
physical devices, production and live-server wipe untested; restore unrehearsed; android/desktop fixes unreleased.

**Follow-ups:** test-only PR from local branch `test/in-flight-typing-regression` (`659004b0`, unpushed; base is
`ee1ef3d9`, so after a squash merge cherry-pick it onto main). P1: NEW-15, NEW-07. P2: NLK-08, NLK-18, NLK-05,
NEW-09. P3 unchanged.

---

# FINAL RELEASE QUALIFICATION (2026-12-14)

**Recommendation: READY TO MERGE** (PR #604). Not merged, not deployed, production untouched.

- HEAD `ee1ef3d90b76e0707e695a23a90b5ed68df7e5be` (branch `fix/note-data-integrity`): MERGEABLE, CLEAN.
- Commits: `2c7df028` hardening, `ee1ef3d9` stale pin-only save (functional freeze after it).

## CI on HEAD

45 pass, 0 fail, 9 skipped. Required checks (Web build, Web e2e, instrumented 30/36, package, windows-crypto,
Analyze java-kotlin, Android build, Desktop build, database-tests, Worker verify, Account deletion e2e) are satisfied.
First head `2c7df028` failed five Web e2e checks (mobile: new test pinned via a hover-only button); fixed in `ee1ef3d9`
without removing assertions or raising timeouts.

## Test skips

- Skipped checks: the jobs not applicable to a PR (deploy x3, deploy-preview, preflight, release) and the
  `(run)` entries whose required gate reports instead.
- Web unit: 1688 passed. Playwright (skipped/passed across shards): chromium 4/210, firefox 23/191, webkit 24/190,
  edge 17/197, mobile-chrome 17/197, mobile-firefox 26/188, mobile-safari 26/188, mobile-edge 17/197.
  Skips are per-browser/viewport conditions in the specs, none added by this PR. No flaky retries reported.
- Native jobs: BUILD SUCCESSFUL; CI logs print no counts. No `@Ignore` annotations. Local: desktop 1152 (4 skipped),
  Android unit 908, instrumented DB classes 22/22 (API 37).

## Guarantees requested

| Guarantee | Evidence | Result |
|---|---|---|
| Typing during an in-flight metadata save survives, without overwriting the other tab | `.audit/useNoteEditor.inFlightMerge.test.tsx`: passes on HEAD; fails ("newer words" lost) if the `draftRevision` guard in `useNoteEditor.ts` is removed. Not committed (freeze) | Confirmed |
| Android recovery-marker failure is safe | `DatabaseKeyManagerRecoveryTest` (surviving, truncated marker, failed rollback), device test on API 30/36 CI and API 37 local | Confirmed |
| Attachment metadata CAS and delayed listings | `removedImages.test.ts`, `rebaseOnStored.ts` | Confirmed |
| IndexedDB v3 rollback restriction documented | `docs/DEPLOYMENT_RUNBOOK.md` 6.1 and PR body | Confirmed |

## Dispositions

Unchanged from STATE.md: fixed NEW-02..06, 08, 10..14, 18..27, 29, NLK-06/11/13/16; NEW-01 and NLK-18 fixed but
unverified in production/unrehearsed; NEW-28 disproved for the normal update flow; NLK-01/12/14/15 false positive;
NLK-02 false positive; NLK-03/07 accepted tradeoff. Open P3: NLK-04/05/08/09/10, NEW-07/09/15/16/17.

## Operational risks

1. **Roll-forward only.** After the web app ships, no pre-IndexedDB-v3 build may be deployed.
2. A released tab left open through a hard reload cannot save; if the worker is replaced then, typing inside the 1 s
   autosave delay is lost.
3. Not tested: physical Android or iOS device, production configuration, live-server wipe scenario.
4. Merging ships only the web app (behind `production` approval). Android and desktop fixes need a new release.
5. A removal made on another device is learned only when a listing omits an image this device has shown.
6. Backup/restore procedure (runbook 12) is unrehearsed; check `/sw.js` headers after deploy (NEW-01).

## Blockers

None.

---

# Earlier passes (superseded where they differ)

# REVIEW_PACKET (fifth pass, 2026-12-14)

## PR readiness

**Ready to open the PR.** Every local check passes on the final source. Merging is conditional on the three items under "Remaining blockers".

HEAD `a999e15b4c74e91e2e9d5a8712bc8bea825d1fd4` (main). Nothing committed, pushed or deployed. 54 files changed, 1838 insertions(+), 372 deletions(-); 21 untracked.

## Findings

| Item | Verdict | Failing before → after |
|---|---|---|
| P0 surviving "Start over" marker | **Proven, fixed** | 3/17 unit → pass |
| P1 `removedImages` changed during a save | **Proven, fixed** | pin, colour, label: 3 failed → pass |
| P1 listing older than a commit | **Proven, fixed** | 1 failed → pass |
| P1 candidate update reloading a legacy dirty tab | **Disproved** for the normal flow | no code change |
| P2 removal metadata at disposal | No defect | test added |

### P0 Android recovery marker
Before: a marker left after success made the next launch move the *replacement* database onto the preserved one's name; `renameTo` overwrites, so the old notes were destroyed. A marker cut inside the database name was acted on, and a failed rollback dropped the marker and opened the database without its `-wal`.

```kotlin
// composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/local/DatabaseKeyManager.kt:108
    private fun completeStartOver(suffix: Long, databaseName: String) {
        val database = context.getDatabasePath(databaseName)
        // The database moves last, so its quarantined copy says every file has moved.
        if (!PlaintextDatabaseMigrator.quarantineTarget(database, suffix).exists()) {
            if (!PlaintextDatabaseMigrator.quarantineDatabaseFiles(context, databaseName, suffix, rename)) {
                // Files that could not be put back stay claimed by the marker, so the next launch
                // finishes the move instead of opening the database without them.
                if (!PlaintextDatabaseMigrator.hasQuarantinedFiles(context, databaseName, suffix)) {
                    retireStartOverMarker()
                }
                throw DatabaseLockedException(DatabaseKeyProblem.TEMPORARY)
            }
        } else if (database.exists()) {
            // A replacement exists, so this start over finished. Nothing here is its to touch.
            retireStartOverMarker()
            return
        }
        if (!File(context.filesDir, "$PASSPHRASE_FILE.unrecoverable-$suffix").exists()) {
            preserveUnreadablePassphraseFile(suffix)
        }
        if (!passphraseFile().exists()) persistNewPassphrase()
        // The app is about to open empty; the user is owed an explanation.
        DatabaseRecoveryNotice.record(context, suffix)
        retireStartOverMarker()
    }

    /** An emptied marker reads as cut short, so it is inert where it cannot be removed. */
    private fun retireStartOverMarker() {
        val marker = startOverMarker()
        if (!marker.delete()) runCatching { marker.writeText("") }
    }

    private fun startOverMarker(): File = File(context.filesDir, START_OVER_MARKER)
```
Also: the marker needs a final `end` line to be acted on; quarantine never renames onto an existing file; rollback uses the same rename seam.

Tests, `DatabaseKeyManagerRecoveryTest`: "a marker that outlives a finished start over never touches the replacement"; "a surviving marker does not replace the replacement's passphrase"; "a marker cut off inside the database name is not acted on"; added with the fix: "a move that cannot be undone is finished at the next launch…", "an earlier preserved file is never renamed over". Device: `DatabaseKeyManagerDeviceTest.aMarkerThatOutlivesStartOverLeavesTheReplacementAndTheOldNotesAlone`.

### P1 Removal record versus compare-and-write
The row is unchanged when `recordRemovedImages` runs, so the old check passed: the image was written back **and its record erased**. `notesLocalRepository.ts:756`, inside the final `readwrite` transaction:
```ts
if (removedImageIds(meta, id).join() !== removedImageIds(read.meta, id).join()) unchanged = false;
```
Test: `removedImages.test.ts` "is filtered when the removal is recorded during a stale … save" (forced between sealing and commit).

### P1 Late listings
`list_user_attachments` returns only committed images. A commit landing while the answer travelled cleared the marker, so the image was recorded as removed. Pending commits are now read before the request as well as after (`attachmentSyncService.ts:78,109`).

Also tested, passing without a change: reversed responses; re-add while a listing is in flight; account switch. Disproved: truncation (the RPC returns one `jsonb` value, not rows subject to `max_rows`); id reuse (random UUIDs on web and Kotlin, and records are keyed by note).

### P1 Legacy dirty tab during the autosave delay
Not reachable in the normal flow. The released build's `autoUpdate` client never posts `SKIP_WAITING`; `sw.ts` skips waiting only on that message; only a new-build page sends it, and none is served while a controlled released tab keeps the worker waiting. Checked with an edit inside the delay: the tab was not reloaded and saved it. **Exceptional limitation:** after a hard reload past the old worker, if it is then replaced, typing still inside the 1 s delay in a released tab is lost. A draft that had already failed to save is kept and the browser asks before leaving.

## Release preparation

- Harness: `web/scripts/mixedVersionCheck.mjs`, `npm run check:mixed-version`. Builds the released ref (`a999e15b`) with `git archive`. 13 checks pass; with the database version put back to 2, 7 fail. Not in CI; uses current `node_modules` for the old build.
- Runbook: `docs/DEPLOYMENT_RUNBOOK.md` §6.1 and §11. No rollback to a pre-version-3 web build; a fix-forward must keep the version **and** compare-and-write, deletion markers and `removedImages`. §6 no longer says to hard-reload after a deploy.
- Removal records go with `clearOwner`. A permanently deleted note keeps its few ids until then, like its deletion marker.

## Untracked files

**Must be in the PR** (builds or tests import them; `git commit -a` would miss them):
- `androidApp/src/main/kotlin/com/aus/notelikeus/DatabaseLockedScreen.kt`
- `composeApp/src/androidInstrumentedTest/kotlin/com/aus/notelikeus/data/local/DatabaseCorruptionTest.kt`
- `composeApp/src/androidInstrumentedTest/kotlin/com/aus/notelikeus/data/local/DatabaseKeyManagerDeviceTest.kt`
- `composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/local/DatabaseLock.kt`
- `composeApp/src/androidMain/kotlin/com/aus/notelikeus/data/local/LegacyPassphraseStore.kt`
- `web/e2e/two-tabs.spec.ts`
- `web/scripts/mixedVersionCheck.mjs`
- `web/src/lib/local/crossTabNotes.test.ts`
- `web/src/lib/local/crossTabNotes.ts`
- `web/src/lib/local/idb.blockedOpen.test.ts`
- `web/src/lib/local/idb.interruptedUpgrade.test.ts`
- `web/src/lib/local/idb.releasedClient.test.ts`
- `web/src/lib/local/syncWriteSafety.test.ts`
- `web/src/lib/notes/concurrentWrites.test.ts`
- `web/src/lib/notes/rebaseOnStored.ts`
- `web/src/lib/notes/removedImages.test.ts`
- `web/src/lib/supabase/pullPublishesPage.test.ts`
- `web/src/screens/main/staleDeleteNotice.test.ts`
- `web/src/test/atomicWritesOver.ts`

**Leave out:** `.audit/REVIEW_PACKET.md`, `.audit/STATE.md` (review records; nothing reads them). Add paths explicitly, not `git add -A`. No secret patterns in the untracked files.

## Verification (local, final source)
| Check | Result |
|---|---|
| Gradle `detekt desktopTest testDebugUnitTest assembleDebug lintDebug assembleDebugAndroidTest` | pass; desktop 1152 (4 skipped), Android unit 908 |
| `unreferenced-kotlin.mjs` | pass |
| Instrumented database classes (4), emulator API 37 | 22/22 |
| `vitest run` | 1686/1686, 210 files |
| `tsc -b`, `oxlint`, `test:tooling`, `npm run build` (placeholder URL) | pass |
| Playwright Chromium, full | 198 pass, 4 skipped |
| `check:mixed-version` | 13/13 |

`check:mixed-version` was repeated after all other checks, on the final source. The API 31 run is from the third pass, before the marker change.

**Not run:** CI (`web.yml`: WebKit, Firefox, Edge, mobile; `android.yml`: API 30 and 36), physical device, Windows DPAPI. **Production:** nothing touched or checked (live wipe, rate limiter, backup tier, restore rehearsal).

## Remaining blockers

1. PR CI must be green, including WebKit, Firefox and API 30.
2. Commit as shareef01 only, with the files listed above (`CLAUDE.md`).
3. Approve the roll-forward-only rule before merge: merging ships the web app once approved in `production`.

Other limits, unchanged: an image removed on another device is known once a listing omits a shown image; identical conflict copies are reused; open items NEW-09, NEW-15 to NEW-17 and P3 in `STATE.md`. NLK-01/03/07 classifications unchanged. Earlier excerpts: git history of these files and `STATE.md`.

END_REVIEW_PACKET
