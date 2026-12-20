# ARCH-01 memo: legacy Kotlin/Compose desktop

**Recommendation: freeze.** Do not attach a 2.10+ MSI and do not claim support. The native Rust
Windows client is the supported Windows app. Do not remove the target or required checks until the
owner approves and branch protection is coordinated.

## Verified state (at `4f4b2e6f`, unchanged by Phase 2)

- `composeApp` has `androidTarget()` + `jvm("desktop")`.
- `jvmMain` (9 files: AES-GCM attachment codec/migrator, backup-bundle codec/transfer) is shared by
  Android (`androidMain dependsOn jvmMain`) and desktop; it must stay for Android.
- `desktopMain` is 52 files (window/tray, DPAPI, JDBC SQLite driver/key manager, desktop sync
  managers, loopback CAPTCHA, notification pickers). `desktopTest` is 105 classes.
- `desktop.yml` runs `Desktop build`, `windows-crypto` and `package`, plus the `required-checks`
  gate; those jobs are in the prior required-check list.
- Last release: 2.9.0. Since 2.10.0 only the Rust zip is released. Room schema v14 added
  `MIGRATION_13_14` → `legacy_library_quarantine`; `DesktopLibraryStartup.kt` refuses startup when
  that marker exists, and 2.9.0 cannot open a v14 database.
- Phase 2 did not add desktop guest adoption: the Kotlin desktop still auto-adopts guest notes
  through `LocalAccountIsolator` and remains unsupported/legacy.

## Freeze plan (owner approval first)

1. **Owner/GitHub:** remove required checks `Desktop build`, `windows-crypto`, `package`;
   retire/disable `desktop.yml`. This is live branch-protection work that was not performed.
   Keep 2.9.0 MSI migration instructions (sync, or Export backup → Import in Rust).
2. **Build/code (separate approved PR):** remove `jvm("desktop")`, `desktopMain` (52 files), desktop
   packaging (`nativeDistributions`, `createDistributable`, MSI hook in
   `verifyReleaseBackendConfig`, desktop-only `verifyComposeLine`), and desktop-only
   deps/catalog entries. Keep `jvmMain`, `commonMain`/`androidMain`, `generateAppVersion` and
   `verifyReleaseBackendConfig` for the Android AAB.
3. **Relocate tests before deletion:** `contract/RpcSignatureContractTest.kt` → `commonTest`;
   backup-bundle tests and `BoundedAttachmentReadTest.kt` → `androidUnitTest` or a JVM test source
   set tied to Android; audit remaining tests and move commonMain/jvmMain behaviour; delete/replace
   only truly desktop-only DPAPI/JDBC/tray/window/packaging tests. Compare Android test counts before
   and after so contract/backup coverage is not lost.
4. **CI/docs:** delete `desktop.yml`; update runbook §1/§3/§8.2, README quick-start/stack,
   PLATFORM_FEATURES comparison, Rust README, DECISIONS and CHANGELOG. `verifyComposeLine` is
   desktop-only — retire or port it to Android.
5. **Consequences:** no new MSI; 2.9.0 MSI users keep their app and must move via sync or backup
   (no automatic migration); Android and shared `jvmMain`/DB schema unchanged; Rust unaffected.
   Source-build users lose `:composeApp:run`; quarantined Kotlin desktop libraries remain
   unrecoverable by the unsupported app. Rollback is non-trivial.

## Maintenance alternative (not recommended)

Would require fixing the library-open regression for pre-2.10 libraries (desktop refuses any
populated pre-2.10 library because of the quarantine marker; 2.9.0 cannot open v14), adding a
desktop recovery/adoption flow and backup path, restoring an MSI/signing/attestation/SBOM/smoke
release process, keeping two Windows apps, and running Kotlin Windows CI. Minimum acceptance
criteria: desktop opens a pre-2.10 library with a regression test, a real release/support path
exists, required checks remain meaningful, and docs claims match.

## Sequencing

Wait for the owner's decision before any removal. Until then keep docs as legacy/unsupported and
publish no 2.10+ MSI. Record the decision in `docs/DECISIONS.md`.
