# Release checklist

## 2.10.0: RELEASED 2026-12-15 (tag `v2.10.0` = `a40425cd`)
Owner checks still open: image note on two devices; photo share; reminder; Windows zip on Windows.

## 2.10.1: MERGED (`5491bb28`), READY FOR PRODUCTION MIGRATION
Steps. **[OWNER]** = your action or approval.
1. [x] PR #607 merged 2026-12-15T16:15:59Z; tree identical to approved head `b5d94b0b`.
   Post-merge CI was still queued when checked. Pages `deploy` will stop at its migration check; do not approve `production` for it yet.
2. **[OWNER]** Apply the migration from `main`. Production preflight (read-only, CLI target "notelikeus ... production"): only `20261215000000` pending. Wait for Web CI and Supabase CI on `5491bb28` if you want a settled queue (the dispatch uses a separate concurrency group and is not cancelled by them).
   - Link: https://github.com/shareef01/notelikeus/actions/workflows/supabase.yml (Run workflow, branch `main`, `target=production`, `confirm_project_ref=ddxmubeaeeomureolvbu`)
   - Command: `gh workflow run supabase.yml --ref main -f target=production -f confirm_project_ref=ddxmubeaeeomureolvbu`
   - The input must equal the `SUPABASE_PROJECT_REF` secret, which I cannot read; `ddxmubeaeeomureolvbu` is the ref the CLI is linked to. Then approve the `production` environment on the run.
   - Not done: I did not query production privileges (the CLI demands a hosted-SQL consent flag, which I did not pass). Current state is expected from applied migrations: `authenticated` can execute `clear_note_tombstone`.
3. Verify after: `supabase migration list --linked` shows `20261215000000` in both columns; `supabase db query --linked "select has_function_privilege('authenticated','public.clear_note_tombstone(text)','EXECUTE')"` returns false (needs the CLI's consent prompt). Rollback: `GRANT EXECUTE ON FUNCTION public.clear_note_tombstone(TEXT) TO authenticated;`
4. **[OWNER]** Re-run the Pages deploy and approve `production`; check the site and `/privacy.html`.
5. **[OWNER]** Tag `v2.10.1` on `5491bb28` and push (no approval gate afterwards); Android release builds, signs and publishes.
6. **[OWNER]** After the release exists: dispatch `desktop-rust` on `main` with `release_tag=v2.10.1` (ZIP, `.sha256`, `.cdx.json`).
- Roll forward only; IndexedDB stays 3.

## Status 2026-12-15 after production migration
- [x] Merge PR #607 (5491bb28)
- [x] Supabase dispatch + production approval (run 49588416661) - success
- [x] 20261215000000 in hosted history, none pending
- [x] clear_note_tombstone EXECUTE: anon/authenticated revoked; postgres/service_role retained
- [ ] Re-run failed job of Web CI run 49586919429 (edge 2/2, Playwright install) -> new workflow_run starts Pages deploy and waits for production approval (owner)
- [ ] Approve Pages deploy (owner)
- [ ] Tag v2.10.1 (owner); dispatch desktop-rust with release_tag=v2.10.1 (owner)

## Final status 2026-12-15
- [x] Web CI re-run green; [x] Pages deploy approved and succeeded (49606851601)
- [x] Tag v2.10.1 pushed; [x] Android release (49609855226)
- [x] desktop-rust release (49615281762, after re-run of failed job); duplicate dispatch 49615313350 cancelled
- [ ] Optional: smoke-test live site, verify .sha256 of the desktop ZIP

## 2.10.1 follow-ups (2026-12-15)
- [x] PR 608, 609 merged (main f18a86c9). Pages deploy 49639943536 approved by owner: success.
- [x] Live (read-only) check: SW active, guest note persists, offline reload serves it, privacy 200, bundle has 2.10.1 and the 609 reload guard, newer-DB shows Reload and no Retry. 608 is CI-only (present in main source).
- [x] PR 610 UX fixes: merged 526ddafa, deployed 2026-12-15T22:37Z. [closed 2026-12-17]
- [x] PR 611 visual refinements: merged 35d616d0 (2026-12-16T23:28Z), Pages deploy 49935367376 success. Production smoke 2026-12-17: see STATE.md.
