# Release checklist

## 2.10.0 — RELEASED 2026-12-15
Tag `v2.10.0` = `a40425cd`. Web deployed (production approval), APK/AAB (certificate matches), Windows Rust zip +
SBOM + sha256. Pixel 7 updated in place from 2.9.0. No database or Worker change.
Owner checks still open: signed-in new note with image on two devices; photo share; reminder; Windows zip on Windows.

## 2.10.1 — not started
- [ ] Review and push `maint/2.10.1`; PR; CI green.
- [ ] Set version (versionCode 25) and changelog date; approve privacy wording.
- [ ] Merge; approve web deploy.
- [ ] Deploy Supabase (migration `20261215000000`) before tagging. Worker unchanged.
- [ ] Tag `v2.10.1` (publishes with no approval gate); run `desktop-rust` with `release_tag`.
- Roll forward only; IndexedDB stays 3.
