# Release checklist

## 2.10.0: RELEASED 2026-12-15 (tag `v2.10.0` = `a40425cd`)
Owner checks still open: image note on two devices; photo share; reminder; Windows zip on Windows.

## 2.10.1: FINAL READY TO MERGE (PR #607 `b5d94b0b`, CI 52 pass / 7 skipped / 0 fail)
Steps, from the workflows. **[OWNER]** = needs your action or approval; I do not do these.
1. **[OWNER]** Merge #607. Push to main triggers `cloudflare-pages.yml`; its `deploy` job runs `require-migrations-applied.sh` and stops until step 2. Do not approve its `production` environment yet.
2. **[OWNER]** Actions → "Supabase CI" → Run workflow on `main` (`supabase.yml:235`: dispatch from main only). Inputs: `target=production`, `confirm_project_ref` = the production project ref. Preflight and pgTAP run first; approve the `production` environment. It runs `supabase db push --linked --yes` and prints the local/remote list.
3. Verify migration (read-only, I can do on request): `supabase migration list --linked` shows `20261215000000` in both columns; as `authenticated`, `select public.clear_note_tombstone('x')` fails with 42501; `restore_note` still works. Rollback: `GRANT EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) TO authenticated;`
4. **[OWNER]** Re-run the failed/stopped Pages deploy and approve `production`. Verify: site loads, `/privacy.html` shows the new wording, sign-in and a note save work. Worker unchanged.
5. **[OWNER]** Tag `v2.10.1` on the merge commit and push the tag. No approval gate afterwards. `android.yml` re-checks migrations, builds and signs APK/AAB (certificate must match `ANDROID_SIGNING_CERT_SHA256`), runs instrumented tests API 30/36, then `release` creates the GitHub Release `v2.10.1` with the artifacts.
6. **[OWNER]** After the release exists: Actions → `desktop-rust` → Run workflow on `main` with `release_tag=v2.10.1` (`desktop-rust.yml:291`, main only; fails if the release is missing). Builds the Windows ZIP, `.sha256` and CycloneDX SBOM (`.cdx.json`), attests provenance, and uploads all three to the release. `replace_existing_asset` stays false unless replacing on purpose.
7. Afterwards: check the release assets (APK, AAB, ZIP, `.sha256`, `.cdx.json`); install the APK over 2.10.0 on the Pixel.
- Roll forward only; IndexedDB stays 3. Release date: 2026-12-15 as set in the changelog.
