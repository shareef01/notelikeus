# Security review

Follows `PRODUCT_POLISH_AUDIT.md` §7, which listed a security review, and comes after
`SYNC_DATA_INTEGRITY_AUDIT.md`. This pass reviewed the three primary clients: Windows (Rust/Slint:
`notelikeus-core`, `notelikeus-app`, `nlk-native`; also `nlk-tauri`, which shares the service), Android
(Kotlin/Compose: `composeApp`, `androidApp`) and the web PWA (`web`). It also covered the shared backend
in `supabase/` (migrations, RLS, RPCs, auth config) and the attachments Worker (`workers/attachments`).

Method: code review of each area in §3, a live catalog audit of a local Supabase database built from
the migrations (RLS state, policies, grants, `SECURITY DEFINER` functions and their `EXECUTE` grants,
triggers, storage buckets, realtime publication), checks against the real local GoTrue, and the
dependency scanners in §5. Each fix has tests that fail without it, and each shipped as its own PR.

The codebase had already been through several hardening passes (the `AUD-`, `NL-`, `FU-` and `D30`
items cited in the code), and most areas came back clean. Those are listed in §3 with the evidence, so
the next review can start from them.

Severity: **P0** account takeover or cross-user data access · **P1** exploitable leak or bypass needing
little access · **P2** a control that does not hold once an attacker has some foothold (a stolen token,
a local process) · **P3** hardening or defense in depth · **Info** noted, no change needed.

No production data, accounts, databases or deployments were touched. The live checks used a local
Supabase stack, and the user's Pixel 7 was not used.

---

## 1. Findings

| ID | Sev | Platform | File | Root cause | Reproduction | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| SEC-01 | P2 | Windows, Android (and Kotlin desktop) | Rust `notelikeus-app/src/service.rs` (`sign_out`), `notelikeus-core/src/auth.rs`; Kotlin `commonMain/.../data/remote/SupabaseSessionManager.kt` (`signOut`) | **Signing out did not end the session on the server.** Windows cleared the DPAPI session vault and Android deleted the Keystore-sealed session file, but neither called GoTrue. The refresh token stayed valid at Supabase Auth, so a copy of the session taken from the device before the sign-out (malware running as the user, a copied profile, a leaked backup of app data) could keep minting access tokens for the account. Supabase refresh tokens do not expire on a timer unless sessions are time-boxed, so "signed out" did not end anything. The web client already revokes (`auth.signOut()`). | Sign in, copy the refresh token, sign out in the app, then `POST /auth/v1/token?grant_type=refresh_token` with the copy: **200** and a fresh session. | Both clients now call `POST /auth/v1/logout?scope=local` with the session's access token. If GoTrue refuses an expired token (401/403), they refresh once and end the fresh session. The local sign-out happens first and is never delayed or failed by the network, so signing out offline still works. Windows runs the call on a background thread, because the window calls `sign_out` on the UI thread. Kotlin bounds it at 10 s and logs only the exception class. Paths where the server has already ended the session (a refused refresh) forget it locally without a call (`forget_session`). On Windows, a refresh that unexpectedly returns another account's session now ends that session too. | **Rust** (`service.rs`, recording stand-in GoTrue): `signing_out_ends_the_session_on_the_server`, `an_expired_access_token_is_refreshed_and_the_new_session_ended`, `signing_out_offline_still_signs_out_here`, `a_session_the_server_already_ended_is_not_revoked_again`. **Kotlin** (`commonTest/.../SupabaseSignOutRevokeTest.kt`, runs on Android unit and desktop): 5 cases (revoke, expired→refresh→revoke, offline, 500 not retried, no session). **Negative controls:** with the server call removed, 3 Rust tests fail (`left: []`, the server saw no logout) and 3 of 5 Kotlin tests fail. **Real GoTrue (local):** after `logout?scope=local` returned 204, the old refresh token got `400 refresh_token_not_found`; without the logout the same refresh returned 200. | **Fixed**: shareef01/notelikeus#526 (Windows), shareef01/notelikeus#527 (Android) |
| SEC-02 | P3 | Backend | `supabase/migrations/20261130000000_revoke_unused_table_privileges.sql` | **The API roles held table privileges they never use.** Supabase's default privileges grant `anon` and `authenticated` every privilege on each `public` table, including `TRUNCATE`, `REFERENCES` and `TRIGGER`. RLS filters only SELECT/INSERT/UPDATE/DELETE. `TRUNCATE` ignores RLS and fires no row triggers, so `sync_mutation_guard` would not see it either. `anon` also held full DML on every table, harmless only because no policy names it. Not reachable today (PostgREST and pg_graphql issue no TRUNCATE, and neither role can log in), but that was the only barrier, and every new table inherited the grant. | Local DB, as `authenticated`: `truncate public.notes` succeeds and would empty every user's notes. As `anon`: `select count(*) from public.notes` returns 0 rows (RLS) instead of being refused. | `anon` keeps no table privilege in `public`. `authenticated` keeps SELECT/INSERT/UPDATE/DELETE, which the `SECURITY INVOKER` RPCs write through, and loses TRUNCATE/REFERENCES/TRIGGER. `ALTER DEFAULT PRIVILEGES FOR ROLE postgres` applies the same to future tables. No client reads a table directly (every path is an RPC, which already refuses `anon`), and realtime subscribes as `authenticated`. | New `notelikeus_table_privileges.test.sql` (8 assertions, including TRUNCATE as `authenticated` and SELECT as `anon` both raising 42501, and a freshly created table following the rule). **Negative control:** before the migration, 6 of 8 fail ("authenticated cannot truncate notes: caught no exception"). `notelikeus_rls.test.sql` now expects anonymous reads to be refused rather than empty. Full `supabase test db` with the migration: 42 files, 520 tests, PASS. The web e2e suite was run against this database; see §4. | **Fixed**: shareef01/notelikeus#528 |
| SEC-03 | P3 | Windows (`nlk-tauri` only) | `desktop-rust/Cargo.lock` | `cargo audit`: **RUSTSEC-2026-0594** (medium), `cookie` 0.18.2, "Private cookie nonces can repeat in processes that fork". It comes in through `tauri`, `tauri-runtime` and `wry`, so only the Tauri experiment uses it. The shipped Slint app (`nlk-native`) does not, and Tauri IPC uses no private cookies, so practical exposure is nil. | `cargo audit` in `desktop-rust`. | `cargo update -p cookie --precise 0.18.3` (lockfile only). | `cargo audit` afterwards: no vulnerabilities. `cargo check -p nlk-tauri`; `cargo test -p notelikeus-core -p notelikeus-app -p nlk-native`: 158 passed. | **Fixed**: shareef01/notelikeus#529 |
| SEC-04 | P3 | Android | `composeApp/src/androidMain/.../data/attachments/AndroidAttachmentBytesProtector.kt`, `jvmMain/.../data/attachments/AttachmentAtRestMigrator.kt`, `commonMain/.../data/attachments/FileAttachmentStagingStore.kt` | **Corrected premise.** The review first reported that Android pictures sit on disk as plain files. That was wrong: since `c7338801` (2026-09-11) both `files/pending-attachments/<owner>/<id>.bin` and the legacy `files/attachments/` pictures are AES-GCM `NLA1` blobs under the AndroidKeyStore alias `notelikeus_attachment_aes`, and a cold-start migrator seals older plaintext files. Staged pictures are bound to `owner/id` (AAD). Legacy `file:` pictures are bound to their unique file name, because they have no owner of their own (guest adoption keeps their path), and new pictures are no longer written there. What the review did find were three gaps in that design: **(a)** the migrator moved any picture it could not seal (a Keystore error, a failed round trip, a write error) into `attachments-quarantine/` or `pending-attachments-quarantine/`, where nothing reads it, so the note lost the picture; **(b)** a crash between publishing the ciphertext and deleting the `.pre-encrypt` backup left a plaintext copy that no later run removed; **(c)** a Keystore key that could no longer encrypt was never replaced, so every new picture failed from then on, and `FileAttachmentStagingStore.stage` let the exception escape. | (a) A protector whose `seal` throws: `legacy.jpg` disappears from `attachments/`. (b) A sealed `legacy.jpg` beside a plaintext `legacy.jpg.pre-encrypt`: the backup survives every start. (c) A dead newest key: `stage` throws `InvalidKeyException`. | The migrator never quarantines: a picture it cannot seal stays where it is, still readable (plaintext passes through `open`), and the next start retries. The ciphertext is read back from the temp file before the swap. Recovery drops a `.pre-encrypt` backup only once the published file opens to the same bytes, and keeps one that differs. Pictures an earlier version quarantined are moved back (staged ones to the owner whose `.json` metadata is still there) and sealed. Key loss follows `DatabaseKeyManager`, but an attachment key protects existing files, so a key that still works is never deleted: a permanently invalidated key is retired by adding the alias `notelikeus_attachment_aes.g<n>` (at most 8), and `open` tries every key, newest first. A review of #531 found two gaps in that rotation, fixed in shareef01/notelikeus#532. First, two pictures failing on a dead key at once both generated the same next alias, and the second replaced the first's key, so the first picture could never be opened. Rotation now runs under one process-wide lock, and a caller that finds the ring already rotated uses that key. Second, any exception rotated, so passing Keystore errors used up the 8 aliases, after which new pictures were refused for good. A key now rotates only on evidence that it is dead: `KeyPermanentlyInvalidatedException`; or, from API 33, a plain `InvalidKeyException` around an `android.security.KeyStoreException` whose `isTransientFailure()` is false (for example, a key blob the Keystore can no longer read after an OTA or restore); or, when the Keystore gives no verdict (below API 33), three failures across at least a minute with no success in between. KPIE alone is not enough, because these keys need no user authentication and Android raises it only for keys that do. A passing error (a busy Keystore, too many open operations) refuses that one picture and changes no key. At the cap, a key is removed only when two probes both fail with that evidence, and only while another key in the ring still passes a probe, so a fault in the whole Keystore deletes nothing. The probe finishes its operation, so it holds no Keystore slot. A sealed file that no key opens is left byte for byte as it was and reads as missing. If no key can seal, `stage` refuses the picture instead of writing plaintext. | `androidUnitTest/.../AndroidPictureSealingTest.kt` (Robolectric, 14 cases): on-disk bytes are ciphertext with no JPEG marker for staged and `file:` pictures, and open only under their own identity; guest adoption re-seals under the account; key rotation keeps old pictures readable; a lost key preserves the file; an existing install (3 legacy and 2 staged pictures) migrates with every picture still readable through `AndroidAttachmentLocalStorage` and `FileAttachmentStagingStore`, and a rerun changes no byte; plus (a), (b), (c), quarantine restore and the crash cases. **Negative controls:** with no seal (`NoopAttachmentBytesProtector`) the staged file equals the JPEG; with the previous migrator and staging store, 4 of the 14 fail (the picture is quarantined, quarantined pictures stay lost, the plaintext backup survives, `stage` throws). `gradlew.bat :composeApp:testDebugUnitTest :composeApp:desktopTest` pass. `AttachmentRecoveryDeviceTest` on an API 36 emulator (real AndroidKeyStore through the new key ring): 3 of 3 pass. #532 adds 7 Robolectric cases: concurrent rotation (a barrier makes both callers fail before either rotates), a passing error in AndroidKeyStore's real shape (`InvalidKeyException` around a `KeyStoreException`), a cap where only the dead key goes, a working key whose probe hits a passing error and is kept, a key that only one of the two probes finds dead and is kept, and a full ring with no proven-dead key that refuses the picture and deletes nothing. When #532 was written, its first 4 cases all failed against the code before it, and the race case failed because a picture sealed during the race no longer opened. With #532's first version, which rotated and pruned on any `InvalidKeyException` after one probe, 4 fail: the passing-error case, the busy-key case, the one-probe case and the no-proven-dead case; one shows a working key deleted after one passing error. shareef01/notelikeus#533 adds 5 more: a key the Keystore reports permanently broken without KPIE is replaced; with no verdict, a key retires only after a minute of failures; a success clears that history; a full ring where no key works deletes nothing; and the verdict function itself, against real `android.security.KeyStoreException` values. With #533's first version (KPIE only, no working-key guard), the first, second and fourth of those fail. It also adds `AttachmentKeyRingDeviceTest`: separately loaded Keystore keys compare equal, and `removeKey` keeps the others. On an API 36 emulator, it and `AttachmentRecoveryDeviceTest` pass, 5 of 5. | **Fixed**: shareef01/notelikeus#531, shareef01/notelikeus#532, shareef01/notelikeus#533 |
| SEC-05 | P3 | Web | `web/src/lib/supabase/client.ts` (`persistSession`), `web/src/lib/local/*` (IndexedDB) | The Supabase session sits in `localStorage` and the notes and pictures in IndexedDB, unencrypted. Any script running on the origin can read them. This is inherent to a PWA: any key the page could use to encrypt them would be readable by that same script. | — | **Accepted.** The control is keeping script off the origin: a strict CSP (`script-src 'self' https://challenges.cloudflare.com`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `connect-src` pinned to exact hosts at build time) and no HTML sinks for note content (§3). A user's copy is per owner, and an account switch wipes the previous owner's namespace unless it holds unsynced work, which then stays sealed out of the new account's reach (`clearLocalUserDataForAccountSwitch`). | — | **Accepted** |
| SEC-06 | Info | Windows | `desktop-rust/Cargo.lock` | `cargo audit` informational warnings with no patched release: unmaintained `bincode` 2.0.1 (via `typed-index-collections`), `chrono` 0.4.45 (app, native, tauri), `pin-utils`, `ttf-parser`, `zbus_names`, `zvariant`, `zvariant_derive` (native, through the Slint/zbus stack), `proc-macro-error` (tauri, build time); unsound `glib` 0.18 (Linux GTK under Tauri, not built on Windows). | `cargo audit`. | **Left.** None is a vulnerability and none has a fixed version. Revisit when Slint or Tauri move off them. | — | **Accepted** |
| SEC-07 | Info | Web | `web/src/lib/auth/supabaseAuth.ts` (`signOutSupabase`) | Web sign-out calls `auth.signOut()` with supabase-js's default `scope: 'global'`, which ends the account's sessions on **every** device. Windows and Android (SEC-01) end only their own (`scope=local`). | Sign in on web and Android, sign out on web: Android's next refresh fails and it returns to guest mode. | Decided 2026-12-01: sign out only this device, like Windows and Android. `signOutSupabase` passes `{ scope: 'local' }`; the server still revokes this browser's refresh token. | `supabaseAuthSignOut.test.ts` (fails with the default scope) | **Fixed** |
| SEC-08 | Info | Worker | `workers/attachments/src/cors.ts` | CORS allows any `localhost`/`127.0.0.1` origin and any `*.notelikeus.pages.dev` / `*.notelikeus-dev.pages.dev` preview. | — | **No change.** The Worker authenticates by bearer token, not cookies, and sends no `Access-Control-Allow-Credentials`, so an allowed origin gains nothing without the user's token. Preview subdomains are created only by the project's own deployments. | — | **Accepted** |
| SEC-09 | Info | Backend (local only) | `supabase/tests/database/000-setup-test-helpers.sql` | The local database had a `tests` schema whose `SECURITY DEFINER` helpers (`create_supabase_user`, `get_supabase_user`) `anon` could execute. It is left in the persisted local volume by `supabase test db` and is not created by any migration, so it is not in a deployed project. | Catalog audit (§3). | **No change.** Never run `supabase test db` against a hosted project; it would install these helpers there. | — | **Note** |
| SEC-10 | Info | Windows (`nlk-tauri` only, Linux builds) | `desktop-rust/Cargo.lock` | Dependabot alert 26, GHSA-wrw7-89jp-8q8g: `glib` >=0.15 <0.20 is unsound in `VariantStrIter`. `glib` 0.18.5 comes in only through Tauri's Linux GTK stack (`gtk` 0.18 under `muda`, `tao`, `wry`, `webkit2gtk`). CI builds on `windows-latest` only, the shipped Slint app does not use Tauri, and no crate calls `VariantStrIter` or `glib::` directly. | `cargo tree -i glib` in `desktop-rust`. | **No change possible yet:** the fix is `glib` 0.20, which needs Tauri to move to gtk-rs 0.20. The alert stays open rather than dismissed, so it resurfaces when an upgrade exists. Same root as the `glib` line in SEC-06. | — | **Accepted** |

---

## 2. Changed files

| PR | File | Purpose |
|---|---|---|
| shareef01/notelikeus#526 | `desktop-rust/crates/notelikeus-core/src/auth.rs` | `AuthClient::sign_out` (logout with the user's bearer, one refresh when it has expired) |
| | `desktop-rust/crates/notelikeus-app/src/service.rs` | `sign_out` revokes in the background; `forget_session` for sessions the server already ended; `revoking` handle; the four SEC-01 tests |
| shareef01/notelikeus#527 | `composeApp/src/commonMain/.../SupabaseAuthApi.kt` | `postAsUser` seam, `signOut(accessToken)`, optional user bearer on `supabaseAuthPost` |
| | `composeApp/src/{androidMain,desktopMain}/.../SupabaseAuthPost.*.kt` | Send the user bearer when given |
| | `composeApp/src/commonMain/.../SupabaseSessionManager.kt`, `SupabaseSessionStore.kt` | Revoke after the local clear, best effort, 10 s bound; `current()` snapshot |
| | `composeApp/src/commonTest/.../SupabaseSignOutRevokeTest.kt` | SEC-01 tests |
| shareef01/notelikeus#528 | `supabase/migrations/20261130000000_revoke_unused_table_privileges.sql` | SEC-02 grants and default privileges |
| | `supabase/tests/database/notelikeus_table_privileges.test.sql`, `notelikeus_rls.test.sql` | SEC-02 tests; anonymous reads now refused |
| shareef01/notelikeus#529 | `desktop-rust/Cargo.lock` | `cookie` 0.18.3 |
| shareef01/notelikeus#530 | `docs/audits/SECURITY_REVIEW.md` | This report |
| shareef01/notelikeus#531 | `composeApp/src/androidMain/.../AndroidAttachmentBytesProtector.kt` | `AttachmentKeyRing` seam, key rotation that never deletes a key, `open` across every key |
| | `composeApp/src/jvmMain/.../AttachmentAtRestMigrator.kt` | No quarantine, stale backup cleanup, read-back before the swap, quarantine restore |
| | `composeApp/src/commonMain/.../FileAttachmentStagingStore.kt` | Refuse a picture that cannot be sealed |
| | `composeApp/src/androidUnitTest/.../AndroidPictureSealingTest.kt` | SEC-04 tests |
| shareef01/notelikeus#532 | `composeApp/src/androidMain/.../AndroidAttachmentBytesProtector.kt` | Rotation under one lock, only for `KeyPermanentlyInvalidatedException`; at the cap, only keys two probes prove dead are pruned; the probe finishes its operation |
| | `AndroidPictureSealingTest.kt`, `androidInstrumentedTest/.../AttachmentKeyRingDeviceTest.kt` | Rotation race, passing errors in AndroidKeyStore's real shape, cap pruning; real Keystore key equality and probe |

**Deploy notes.** SEC-02 is a migration: after it, an anonymous Data API call such as
`GET /rest/v1/notes` with only the publishable key returns a permission error instead of `[]`. No
shipped client makes that call. SEC-01 needs no server change. The client fixes are independent of each
other and of the migration.

---

## 3. Coverage

What was checked, and what was found, area by area. **F** = finding (§1) · **OK** = checked, holds.

### Auth and sessions

| Item | Windows | Android | Web |
|---|---|---|---|
| Token storage at rest | **OK** DPAPI-wrapped key with fixed secondary entropy, AEAD-sealed vault (`crypto.rs`) | **OK** AES-GCM file under an AndroidKeyStore key; legacy ESP migrated once, then cleared (`AndroidSupabaseSessionPersistence`) | **F** SEC-05 (`localStorage`, inherent) |
| Refresh | **OK** rotation; a refresh returning a different user signs out (`refreshed`) | **OK** single-flight `refreshMutex`; a refresh cannot restore a signed-out or replaced session (`SupabaseSessionRefreshIsolationTest`) | **OK** supabase-js `autoRefreshToken`; PKCE; `detectSessionInUrl: false` to avoid a double code exchange |
| Sign-out | **F** SEC-01 (fixed) | **F** SEC-01 (fixed) | **OK** revokes this device only (SEC-07, fixed); clears stores, recent searches, saved filters, picture caches |
| Guest → account adoption | **OK** SDI-06 tests (move not copy, collision, account switch) | **OK** `AttachmentDeleteGuestAdoptionIdentityTest` | **OK** `adoptGuestNotes.test.ts`, `guestAdoptionCleanup.test.ts` |
| Sign-in method | **OK** emailed code; password sign-in refused by the `refuse_password_sign_in` hook (except local dev); Turnstile before the code email | same | same |
| Captcha hand-back (D30) | **OK** loopback on 127.0.0.1 with a random `state`; the page builds the return URL from fixed hosts only (`captchaReturn.ts`) | **OK** `notelikeus-captcha:` scheme caught in a non-exported `CaptchaActivity` | n/a |
| Account deletion | **OK** recent sign-in required in the Worker and again in the database (AUD-005/006); service role only | same | same |

### Supabase and the Worker

- **RLS (live catalog):** enabled on all 7 `public` tables (`notes`, `note_tombstones`, `sync_meta`,
  `note_attachments`, `account_sync_state`, `account_deletion_requests`, `account_note_usage`). Every
  policy is `TO authenticated` and keyed on `owner_id = auth.uid()`. There are no `anon` policies.
  **OK**.
- **Direct writes:** `sync_mutation_guard` refuses any insert, update or delete not made inside an RPC.
  It sits on every writable table, with the account-deletion and wipe-generation fences on top. The
  guard helpers moved out of the exposed schema (FU-4). **OK**.
- **RPCs:** every function `authenticated` can execute in `public` is `SECURITY INVOKER` with a fixed
  `search_path`, and `anon` can execute none. The service-role-only functions (sweeps, deletion,
  `confirm_attachment_object_deleted`) are executable by neither. Callers cannot pass an owner id.
  Cross-user reads and writes are covered by `notelikeus_rls.test.sql` and the attachment authorization
  suites. **OK**.
- **Table grants:** **F** SEC-02 (fixed).
- **Storage buckets:** none (`storage.buckets` is empty); pictures are in R2 behind the Worker. **OK**.
- **Realtime:** only `notes` and `note_tombstones` are published, and only `postgres_changes` is used,
  which is RLS-filtered for the subscriber. No broadcast or presence channels. **OK**.
- **Service-role key:** only in the Worker (`SUPABASE_SERVICE_ROLE_KEY`, for the cron sweeps, account
  deletion and the delete-confirmation stamp, always with a Worker-verified owner id). Clients ship only
  the publishable key, and `web/scripts/bundleSecrets.mjs` checks the bundle. **OK**.
- **Worker:** the request shape is checked before authentication. The bearer is verified with GoTrue,
  then authorization goes through the caller's own token. The object key is derived from the verified
  user and the path, and the database's key is never trusted over it. MIME allowlist (images only, no
  SVG). Size capped while streaming, not by `Content-Length`. Uploads are preflighted before the body
  is read. GET serves `nosniff`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`.
  Rate limits apply per client and per user. Path ids are limited to `[A-Za-z0-9._-]{1,128}`; `.`/`..`
  are possible ids, but R2 keys are flat strings, and the Rust blob store rejects traversal segments
  (`attachment_blobs_reject_traversal_segments`). CORS: SEC-08. **OK**.

### Data at rest

| Item | Result |
|---|---|
| Android notes DB | **OK** SQLCipher 4.20.0; passphrase AES-GCM-wrapped by an AndroidKeyStore AES-256 key; `allowBackup="false"` and backup rules exclude the DB and the passphrase together |
| Android pictures | **OK** AES-GCM under an AndroidKeyStore key, bound to owner and id (staged) or file name (legacy); migration hardened in SEC-04 |
| Windows store and pictures | **OK** per-account AEAD files, key under DPAPI; pictures sealed per account and id |
| Web IndexedDB | **F** SEC-05 (accepted) |
| Reminders in the service worker cache | **OK** payloads carry only the note id and a generic "Reminder" text, never the title or body (`reminderScheduler.ts`) |
| Logs | **OK** no token, email, title or body in Kotlin `Log.*`, Rust `eprintln!` or Worker `console.*` (grep); the new SEC-01 log lines print only an exception class or the auth error kind |
| App Lock (Android) | **OK** `FLAG_SECURE` while locked; widgets and AppFunctions refuse while locked |

### Input handling

- **Links `[label](url)`:** all three clients allowlist `http:`, `https:` and `mailto:`. A bare host
  becomes `https://`, and any other scheme (`javascript:`, `data:`, `vbscript:`, `file:`, `ms-msdt:`,
  `search-ms:`, …) is dropped. Web: `toSafeHref` for the markdown preview and the TipTap parse path,
  plus TipTap `isAllowedUri`. Android: `SafeHref` before `LinkAnnotation.Url`. Windows:
  `normalize_safe_href` before `ShellExecuteW`, which also refuses whitespace and control characters,
  so a drive path (`C:\…`) or a protocol handler can't be launched. **OK**.
- **TipTap/HTML (web):** no `dangerouslySetInnerHTML`, `innerHTML` or `insertAdjacentHTML` anywhere
  outside tests. Documents are built from parsed JSON, never from HTML. Picture previews are blob URLs
  whose type is set by the browser. **OK**.
- **Android intents:** the only exported components are `MainActivity` (launcher, `SEND text/plain`,
  `SEND image/*`) and the widget receiver. Shared images must be `content://`, so `file://` is refused.
  Shared text is clamped to the cloud limits. Open-note and new-note intents need a per-install random
  token (`InternalNavigationToken`), so other apps can't drive navigation. The reminder and boot
  receivers and `CaptchaActivity` are not exported. AppFunctions need the system's
  `EXECUTE_APP_FUNCTIONS` permission and refuse while App Lock is on. **OK**.
- **Imported bundles (`.nlkbak`):** entry names never become file paths. Bytes are read into memory,
  `media/<attachmentId>` is required, and caps apply to file size, entry count, total uncompressed size
  and manifest size, plus duplicate-name rejection, JSON depth limits and the image MIME allowlist
  (Rust `nlk-native/src/backup.rs`; Kotlin and web have the equivalent suites listed in
  `SYNC_DATA_INTEGRITY_AUDIT.md` §3). **OK**.
- **Attachment upload:** see the Worker bullet above; the editors' 10 MB cap is enforced again
  server-side. **OK**.

### Web hardening

- `_headers`: HSTS with preload, `nosniff`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`,
  `Referrer-Policy: strict-origin-when-cross-origin`, and a Permissions-Policy that denies camera,
  microphone and geolocation. CSP as in SEC-05; `style-src 'unsafe-inline'` is the remaining allowance,
  needed by the editor's inline styles and of low value to an attacker without script. **OK**.
- `connect-src` is rewritten at build time to the exact Supabase host (https and wss) and Worker
  origin. The build fails if a `*.supabase.co` or `*.workers.dev` wildcard or the placeholder host
  survives (`pinAttachmentsCspPlugin`, `verifyPagesArtifacts.mjs`). **OK**.
- Service worker: precaches the build and caches only same-origin `.woff2` fonts. No API or picture
  responses are cached. Control messages are accepted only from same-origin window clients. **OK**.
- Third-party scripts: only Cloudflare Turnstile (`challenges.cloudflare.com`), loaded on demand
  wherever the app emails a code (sign-in, identity confirmation before destructive actions) and on
  `captcha.html`. No analytics or tracking SDKs. **OK**.

---

## 4. Test runs

All on 2026-11-30 against `main` at `84f30548` plus the branch named.

| Suite | Result |
|---|---|
| `cargo test -p notelikeus-core -p notelikeus-app -p nlk-native` (SEC-01 Windows branch) | 158 passed, 0 failed |
| Same on the SEC-03 branch (`cookie` 0.18.3) | 158 passed, 0 failed; `cargo check -p nlk-native -p nlk-tauri -p nlk-cli` OK |
| `cargo fmt --check` | Clean |
| SEC-01 Rust negative control | 3 of 4 new tests fail without the revoke (`left: []`) |
| `gradlew.bat :composeApp:testDebugUnitTest --rerun` (SEC-01 Android branch) | 107 classes, 831 tests, 0 failures |
| `gradlew.bat :composeApp:desktopTest --rerun` (same branch) | 169 classes, 1093 tests, 0 failures |
| `gradlew.bat :androidApp:compileDebugUnitTestKotlin` | OK |
| SEC-01 Kotlin negative control | 3 of 5 new tests fail without the server call |
| `supabase test db` (SEC-02 migration applied) | 42 files, 520 tests, PASS |
| SEC-02 negative control (before the migration) | 6 of 8 new assertions fail |
| Live GoTrue check (local) | Refresh after `logout?scope=local`: 400 `refresh_token_not_found`; without logout: 200 |
| `npx vitest run` (`workers/attachments`) | 8 files, 175 tests passed |
| `npm run test:e2e` (`web`, local Supabase with the SEC-02 migration applied) | 333 passed, 11 skipped, 2 failed (16.3 min). The failures were `note-lifecycle.spec.ts` "a note survives create, reload and edit" (chromium) and `web-density.spec.ts` "readable board spacing in light at 390px" (mobile-chrome), both element-not-visible timeouts in flows that seed notes locally in the page. Re-running both specs alone three times: one other density case timed out in the first run, then 32/32 passed twice. That's timing flake under load, not the grant change. The skips are the per-project skips noted in `SYNC_DATA_INTEGRITY_AUDIT.md` §4 |

Local Supabase ran from an untracked copy of `supabase/` with the 5432x ports shifted to 5532x
(Windows reserves TCP 54070–54369), with `VITE_SUPABASE_URL=http://127.0.0.1:55326` for the web run. The
e2e run rewrites `docs/evidence/web-review/`; those files were restored afterwards.

---

## 5. Dependencies

| Ecosystem | Tool | Result |
|---|---|---|
| Rust (`desktop-rust`, 839 crates) | `cargo audit` 0.23.0 | 1 vulnerability (SEC-03, fixed); 9 informational warnings (SEC-06) |
| Web (`web`) | `npm audit` (all and `--omit=dev`) | 0 vulnerabilities |
| Worker (`workers/attachments`) | `npm audit` | 0 vulnerabilities |
| Root tooling (`package.json`) | `npm audit` | 0 vulnerabilities |
| Android/Kotlin (Gradle) | OSV batch query of the runtime artifacts: `sqlcipher-android` 4.20.0, `security-crypto` 1.1.0, `okio` 3.18.2, `jna` 5.19.1, `sqlite-jdbc` 3.53.4.0, `kotlinx-serialization-json` 1.12.0, `kotlinx-coroutines-core` 1.11.0, `room-runtime` 2.8.5, `work-runtime` 2.12.0, `biometric` 1.1.0, `koin-core` 4.2.2, `datastore-preferences` 1.3.0, `glance-appwidget` 1.1.1, `core-ktx` 1.19.1 | No advisories. Toolchain is current (AGP 9.4.1, Kotlin 2.4.21, Compose Multiplatform 1.12.2). `appfunctions` is an alpha (1.0.0-alpha09); `composeMaterial3` 1.12.0-alpha03 |

The Gradle build has no advisory scanner of its own (the web has `scripts/dependencySecurity.test.mjs`),
but its resolved graph is already scanned. The `dependency-submission` job in `android.yml` uploads it
to GitHub's dependency graph (842 Maven packages), and Dependabot raises alerts for it on main. The
gap was on pull requests: `dependency-review.yml` ran before the PR's Gradle snapshot was uploaded,
logged "No snapshots were found for the head SHA", and so never checked Gradle libraries that a PR
added. It now waits up to 10 minutes for that snapshot (`retry-on-snapshot-warnings`).

---

## 6. Recommended follow-ups

1. ~~**SEC-07:** decide whether web sign-out should end other devices' sessions.~~ Decided: this device only (fixed).
2. ~~Add a Gradle dependency advisory scan to CI (§5).~~ Done: the PR dependency review now waits
   for the Gradle snapshot (§5).
3. Time-boxed sessions or an inactivity timeout in the hosted Supabase Auth settings, so a token
   stolen from a device that never signs out also expires. The Auth config workflow can now set an
   inactivity timeout (`session_inactivity_hours`, shareef01/notelikeus#538). A 90-day (2160 h)
   timeout was applied to production on 2026-12-02 (Actions run 46769165363) and **refused with HTTP
   402**: the project is on Supabase's Free plan, and session limits need Pro. Supabase rejects the
   whole patch, so nothing changed. **Open** until the project moves to Pro; then rerun the workflow
   with `session_inactivity_hours=2160`. No time box is planned, so a device in regular use would
   stay signed in. Until then, a stolen refresh token stays valid until that device signs out (which
   revokes it, SEC-01).
4. Revisit SEC-10 (`glib`) when Tauri moves to gtk-rs 0.20.
