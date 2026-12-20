# Rust / Windows qualification evidence — Phase 3 (2026-12-20)

Companion evidence for [`../../WINDOWS_RUST_QUALIFICATION.md`](../../WINDOWS_RUST_QUALIFICATION.md).
Branch `audit/2026-12-20-phase3`; starting HEAD `bcc491e233a48e2eb08773f53358685a4443f494`;
desktop-rust committed diff vs `bcc491e2` empty; final HEAD when written `ed5d4d96` plus the two
lead-approved test-only working-tree fixes (`patches/test-only-fixes.diff`).

**No secrets or binaries here.** No Supabase key, JWT, service-role secret, DB URL or env file is
stored. Logs were passed through a key/JWT redactor before capture; stack identity records only
non-secret ports/project ids, SHA-256 key *prefixes*, and schema/ACL facts. The only binary files are
PNG renders from the headless Slint software renderer. No Windows executable, package or binary was
built or run (Linux host only; Windows runtime BLOCKED).

## Tested state

| What | State |
|---|---|
| Offline gates | `desktop-rust` at `bcc491e2` (fmt, clippy), first workspace test run at `bcc491e2`; post-fix fmt + full workspace `--no-fail-fast` at `a40cb509` with only the two test-only edits; desktop-rust committed diff empty through `ed5d4d96` |
| Live core `live_supabase` | `notelikeus-p3bt`, code HEAD `426f4e73` (desktop-rust identical to `bcc491e2`), 47 migrations, local Worker 8787 |
| Live app sync + Worker images | same p3bt stack; red before test fix at `426f4e73`, green after at `a40cb509` + working-tree fix |
| Live native window | p3bt stack, code HEAD `a40cb509` |
| QA stack `notelikeus-p3qa` | identity/key-wiring verified read-only; not written to by these lanes |
| Windows runtime | **NOT RUN / BLOCKED** — Linux host only (`windows-host-absence.txt`) |

## Files

- `environment.txt` — host, kernel, branch/SHA, rustc/cargo, target dir.
- `windows-host-absence.txt` — evidence no Windows host/toolchain/runtime exists here.
- `logs/fmt-offline.log`, `logs/clippy-offline.log` — fmt and workspace clippy `-D warnings` (pre-test-fix tree; exit 0).
- `logs/test-offline.log` — first workspace test run: pre-existing `nlk-native/tests/ui.rs` cleanup flake (`DirectoryNotEmpty` at ui.rs:874), exit 101.
- `logs/test-ui-rerun.log` — isolated `nlk-native --test ui` rerun (PASS 1/1, 13.34 s).
- `logs/test-offline-rerun.log`, `logs/offline-test-counts.txt` — post-fix fmt + full workspace `--no-fail-fast` (PASS: 206 passed / 0 failed / 6 ignored; exit 0).
- `live/stack-identity.txt` — p3bt project identity, ports, migrations, trusted-finalize ACLs, Worker wiring, key-hash match (no keys).
- `live/core-live_supabase.log` — 6/6 core live tests, redacted, exit 0.
- `live/native-window-live.log` — 1/1 native window live test, 1 filtered out, exit 0.
- `live/app-live-sync-and-images.log` — red before test fix (2 passed / 1 failed at service.rs:2239).
- `live/app-live-sync-and-images-green.log` — green after test fix (3 passed / 0 failed).
- `live/p3bt-readback-after-live.txt` — DB readback of synthetic live accounts/notes/attachments before reset.
- `d12/screens/` — headless rendered frames (current source, prebuilt `screens` test harness, `NLK_SCREENSHOT_DIR`); `windows-light-640x480.png` and `windows-dark-640x480.png` show the D-12 FAB/timestamp overlap.
- `d12/screens-render.log` — render run (PASS 1/1).
- `d12/d12-640x480-measurement.txt` — source geometry + pixel measurements of the overlap.
- `patches/test-only-fixes.diff` — approved test-only patches (app live-test expectation + ui.rs cleanup helper).
- `arch01/ARCH01_FACTS.txt` — commands/facts validating the ARCH-01 freeze memo (file counts, sharing, CI checks, backup fixture invariance, CodeQL/doc references).
- `SHA256SUMS` — checksums of all evidence files.

## Reproduce

```bash
cd desktop-rust
cargo fmt --all -- --check
cargo clippy --workspace --all-features --all-targets --locked --offline -- -D warnings
cargo test --workspace --all-features --locked --offline --no-fail-fast
```

Live (against a disposable local stack + Worker; keys sourced from a mode-600 env file, never echoed):

```bash
NLK_REQUIRE_LIVE=1 \
NLK_TEST_SUPABASE_URL=http://127.0.0.1:<api-port> \
NLK_TEST_SUPABASE_KEY=<local anon/publishable key> \
NLK_TEST_SUPABASE_SERVICE_ROLE_KEY=<local service_role key> \
NLK_TEST_MAILPIT_URL=http://127.0.0.1:<mailpit-port> \
cargo test -p notelikeus-core --features http --locked --offline --test live_supabase -- --test-threads=1

NLK_REQUIRE_LIVE=1 NLK_TEST_ATTACHMENTS_URL=http://127.0.0.1:<worker-port> \
  cargo test -p notelikeus-app --all-features --locked --offline --lib signed_in -- --test-threads=1
NLK_REQUIRE_LIVE=1 \
  cargo test -p nlk-native --all-features --locked --offline --test live \
  signing_in_syncing_and_reviewing_a_conflict_through_the_window -- --test-threads=1
```

D-12 render (headless, no Windows claim):

```bash
NLK_SCREENSHOT_DIR="$PWD/docs/audits/2026-12-20-phase3/evidence/rust/d12/screens" \
  cargo test -p nlk-native --all-features --locked --offline --test screens
```
