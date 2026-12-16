# Release checklist

## 2.10.0 — RELEASED 2026-12-15
Tag `v2.10.0` = `a40425cd`. Web deployed (production approval), APK/AAB (certificate matches), Windows Rust zip +
SBOM + sha256. Pixel 7 updated in place from 2.9.0. No database or Worker change.
Owner checks still open: signed-in new note with image on two devices; photo share; reminder; Windows zip on Windows.

## 2.10.1 — READY TO MERGE (PR #607 head `f0986f7e`, CI green)
Order (from the workflows, not assumed):
- [x] Pushed 7 commits to `maint/2.10.1`; PR #607 CI: 52 pass, 7 skipped (deploy/release jobs), 0 fail.
- [x] Privacy wording approved by owner. [ ] Set the changelog date at publication.
- [ ] Merge #607. This triggers the Pages deploy (`cloudflare-pages.yml`): its `deploy` job first runs `require-migrations-applied.sh` against the hosted DB, so it fails until the migration is applied. Do not approve the production environment yet.
- [ ] Run "Supabase CI" via workflow_dispatch from `main` (`supabase.yml:235`; only dispatch from main can `db push`; confirm project ref; production approval). Applies `20261215000000`.
- [ ] Re-run the failed Pages deploy; approve. Worker unchanged.
- [ ] Tag `v2.10.1`: android.yml (`:412-452`) and desktop-rust.yml (`:333-358`, with `release_tag`) re-check migrations at the tag's commit; the tag publishes without an approval gate.
- Roll forward only; IndexedDB stays 3. Rollback of the migration: `GRANT EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) TO authenticated;`
