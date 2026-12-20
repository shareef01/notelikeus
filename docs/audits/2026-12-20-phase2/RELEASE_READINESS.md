# Phase 2 release readiness

This is an audit/qualification document, not a release approval. No merge, tag, push, release,
deploy or hosted migration was performed.

## Verdict by platform

| Platform | Verdict | Why | Required before release |
|---|---|---|---|
| **Web PWA** | **Ready with stated browser limits** | D-03, P3 and both deleted-account reload paths fixed; static gates green (1727 unit, 184 audit UI, lint 0 errors, typecheck). QA: chromium 259 pass/3 skip and mobile-chrome 226 pass/36 skip, with the only failures (renderer crashes under host memory pressure) passing on isolated rerun; D-08 Firefox tolerance fixed (`216edfe6`) and 10/10 Firefox P3 recheck; surfaces 12/12 all four; SW 11/11; multi-tab 5/5; auth/account flows 23/23 on `df6d8233`; perf comparable to baseline. | Publish after release-note/tag. Firefox accessibility labels-manager spec persistently crashes the Firefox renderer under axe (`frame.evaluate: Page crashed`; 20/22 a11y pass, other 3 projects pass) — reported as a browser-environment limitation, not a WCAG finding. WebKit/mobile-Safari and Edge unavailable on this host; no claim for them. |
| **Android** | **Conditional: new build + runtime re-qualification required; JVM gates green** | AND-G1 no longer uploads guest notes at sign-in; AND-S1/AND-S2 fixed; review fixes F1–F5 in `247cf420`; detekt 0, guest 27/27, manager 4/4, backup exporter 9/9, dialog UI 4/4, editor 159/159, targeted desktop vault/isolator/dialog/editor pass. 2.10.1 does **not** contain these fixes. | Emulator pass was **partial and pre-fix** (guest note/picture/no-upload verified; adoption prompt, Import/Keep/Not now, reminders, AND-S1/S2 device flows **not run** — see [ANDROID_GUEST_ADOPTION.md](ANDROID_GUEST_ADOPTION.md)). Run the full checklist on the rebuilt post-fix APK; sign release with new version; release-note the changed sign-in flow; no claim from JVM alone. |
| **Backend / attachments** | **Code-ready; deploy pending owner precondition** | DB-02 closed in branch; clean-reset **47 files / 614 pgTAP** (incl. legacy authenticated test), Worker 210, DB-03 races/controls, abuse checks and E2E pass on isolated stack; Rust live test updated and compiles. | Confirm `SUPABASE_SERVICE_ROLE_KEY` in production Worker; Worker-first rollout (allow `20261220010000`), then migration, smoke, rollback plan ready. Not for direct migration-first deploy. |
| **Windows (Rust)** | **Unchanged / no new runtime claim** | No Rust source changed in Phase 2; Windows runtime not available on this host. | Build/tag under existing Rust process if a release is wanted; D-12 remains open; Windows smoke on a Windows host. |
| **Legacy Kotlin desktop (Compose MSI)** | **Not releasable; freeze recommended** | Unsupported since 2.9.0; cannot open post-2.10 libraries; still built by three required CI jobs. | Owner decision on ARCH-01 (freeze vs maintain); branch-protection coordination if freezing. Do not attach a 2.10+ MSI. |

## Release blockers and gates

### Must pass before claiming Android AND-G1 closed on device

- [x] Pre-fix baseline emulator check: guest note/picture save locally and upload nothing while
      guest (partial pass; see runtime report).
- [ ] Emulator/device checklist on the **post-fix rebuilt APK** passes for the adoption consent flow
      and reminders (or every failure is listed and triaged).
- [ ] Confirm guest notes/pictures upload nothing before choice; Import copies pictures/fields; Keep
      separate/Not now never upload; sign-out restores guest; A/B isolation; prompt default Not now.
- [ ] Reminder/alarm checks: future reminders arm; deleted/archived/postponed old alarms do not fire;
      no duplicates after sync/boot; no guest alarm rings while parked under an account.

### Must pass before deploying DB-02

- [ ] Production Worker has `SUPABASE_SERVICE_ROLE_KEY`; deploy guard passes.
- [ ] New Worker deployed first with exact pending migration acknowledgement; smoke upload on old DB
      uses legacy fallback.
- [ ] Apply migrations; verify direct authenticated finalize is refused (`42501`) and trusted upload
      records real size/MIME; retry/delete smoke.
- [ ] Rollback order documented and rehearsed: reversal migration restores old grants/drops new
      RPC before Worker rollback.

### Must pass before web release

- [x] QA final matrix on `15f7bf55`: chromium/mobile-chrome isolated crash rechecks green; Firefox
      D-08 tolerance fixed and P3 recheck 10/10; surfaces 12/12 all four; SW 11/11; multi-tab 5/5;
      perf baseline vs final recorded.
- [x] Deleted-device reload repro re-run on `df6d8233`: auth-flows **23/23**.
- [x] Report WebKit/mobile-Safari/Edge/mobile-edge as unavailable with exact errors.
- [ ] Optional: get one clean Firefox run of the labels-manager axe spec on a non-memory-starved
      host or accept the browser-renderer limitation documented above.

## Owner decisions required

1. **ARCH-01 (legacy Kotlin desktop):** approve freeze or maintenance. Freeze plan is in
   [ARCH_01_FREEZE_MEMO.md](ARCH_01_FREEZE_MEMO.md). Any branch-protection change is live GitHub
   work not performed here.
2. **DB-02 rollout:** confirm service-role key and approve Worker-first deploy + migration timing.
3. **Android release:** approve new Android build/release with the changed sign-in flow and
   release note; decide whether to add `environment: production` approval to the Android `release`
   job (runbook currently says tag-triggered; provenance attestation was added and is untested
   live).
4. **D-06 / V-06:** keep current shell/canvas and dark note palette (recommended) or fund a
   cross-platform design change with Windows evidence.
5. **AND-R2 / AND-R3:** decide reminder delivery-state/catch-up semantics (past timestamp retained;
   missed-while-stopped not replayed).
6. **Windows D-12 and legacy 2.9.0 migration:** schedule a Windows host pass if a Rust release is
   planned.
7. **Local owner DB:** whether to migrate `supabase_db_notelikeus` to include DB-01/DB-02 via the
   repair plan, with backup and explicit consent. Not touched in Phase 2.

## Known non-blocking / deferred items

- ARCH-04 (god classes/layering), ARCH-09 (duplicated managers), ARCH-11 (repo bloat).
- ARCH-05 Material3/adaptive version move to the CMP 1.13.0 pair (requires network + checksum
  regeneration).
- ARCH-03 SBOM asset and dependency-submission vs release-asset decision.
- D-07 remaining dense controls; D-12 (Windows); V-02; F5; D-06/V-06 owner call.
- Android weak-evidence legacy archive manual recovery; no success snackbar after Import/Keep;
  position collisions on Import; SyncWorker retry bound.
- `legacy_library_quarantine` rows are left on disk (never deleted) and are handled by the
  classifier; diagnostics exposes quarantined-legacy count.

## Recommended release order

1. Resolve the final review findings and QA results in this directory.
2. Web: tag/release if QA matrix is clean (includes the deleted-account fix and D-03/P3).
3. Backend: Worker-first deploy with service key, then migrations, then smoke; update runbook.
4. Android: build/verify new APK/AAB (new version), run emulator/device checklist, release with
   guest-adoption release note; CI tag guard now enforces tag↔versionName.
5. Owner decides ARCH-01/D-06/V-06/AND-R2-3 and local DB migration; schedule Windows pass before
   any Rust/legacy Windows release.
