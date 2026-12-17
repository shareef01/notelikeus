# Review packet: maintenance for 2.10.1 (local, unpushed)

Base `a40425cd`. Combined branch `maint/2.10.1`; each item also on its own branch (STATE.md).
Recommended: one PR from `maint/2.10.1` (7 changes plus changelog, all small and independent).
Gates on `86dda7bd` (local): web lint/tsc/build/tooling, vitest 1701, Chromium e2e 198 (4 skipped), Worker 198, pgTAP 541,
detekt, lint, Kotlin unit/desktop, androidTest compile, Rust fmt/clippy/test: all pass. Not run: other browsers, emulator, CI.

Reviewer attention
- `supabase/migrations/20261215000000`: REVOKE only; rollback is one GRANT. Deploy Supabase before tagging
  (the release job refuses otherwise). Two pgTAP files now call the function as superuser.
- `web/src/lib/local/idb.ts`: calls `registration.update()` on VersionError; reload still gated on editor saves.
- `web/src/hooks/useAuth.ts`, `supabaseAuth.ts`: `ended` is false for AuthRetryableFetchError.
- Snapshot backoff blocks a Rust sync thread for up to 2.5 s.
- `PRIVACY_POLICY.md`, `privacy.html`, dialog: owner's text.
