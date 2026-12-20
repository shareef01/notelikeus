# QA cleanup and teardown report — Phase 3 (qa-p3)

Final cleanup executed 2026-12-20 17:52–17:53 CET (`logs/cleanup.log`, copied to `qa/`).

## Stopped / removed

| Resource | Action | Post-state |
|---|---|---|
| Emulator `aus_qa_api37` (`emulator-5554`) | `adb -s emulator-5554 emu kill` (after Android timebox) | no qemu process; `adb devices` empty; AVD `-read-only -no-snapshot` left unchanged; physical phone `520c1f33` was never used and is no longer attached |
| Preview e2e (`vite preview` 4173) | killed by listener PID | port free |
| SW static server (4186) | killed by listener PID | port free |
| Perf static servers (4180 final / 4181 baseline) | exited when perf wrapper ended | ports free |
| Surfaces dev server (4174) | exited when Playwright ended | port free |
| Worker `wrangler dev` 8788 + local workerd | killed by PID file/listener | port 8788 free |
| Supabase CLI project `notelikeus-p3qa` | `supabase stop --workdir /mnt/dev-data/archive/notelikeus-p3qa/workdir --no-backup --yes` → exit 0 | no p3qa containers |
| p3qa volumes (`supabase_db_notelikeus-p3qa`, `supabase_storage_notelikeus-p3qa` etc.) | removed after evidence was copied | no p3qa volumes |
| Gradle daemons | `./gradlew --stop`; emulator stopped | none running |
| `notelikeus-p3bt` (backend-p3) | torn down by backend-p3 before QA cleanup | none |
| `notelikeus-qa2` (Phase 2) | never started by QA | stopped |
| Owner DB `supabase_db_notelikeus` (54325) | **never started, stopped, reset or modified** | `Exited (0) 4 hours ago`; owner volume still present |
| Owner `local.properties`, `.audit/` | never read/modified | unchanged |

## Environment left in place (disposable, for lead archive if wanted)

- `/tmp/notelikeus-phase3-qa/` — scripts, logs, evidence, perf JSON, test-results (not committed except copies).
- `/mnt/dev-data/archive/notelikeus-p3qa/` — candidate worktrees (`web-worktree` at `0ad1445e`, `candidate-worktree` at `ed5d4d96` + QA cleartext overlay), web builds (`web-dist-baseline-bcc491e2`, `web-dist-final-0ad1445e`, `sw-builds/`), APKs, web-recovery fixture, Playwright test-results, backend workdir.
- Pinned previews and Worker processes are stopped; ports 4173/4174/4180/4181/4186/8788/56325/56326 verified free; host memory returned to ~5.8 GiB available.

## QA process

- QA wrote only under `/tmp/notelikeus-phase3-qa/`, `/mnt/dev-data/archive/notelikeus-p3qa/` and
  `docs/audits/2026-12-20-phase3/evidence/qa/` (+ `evidence/perf/`). No product file was edited, no
  commit/push/tag made by QA.
