# QA cleanup and teardown report — Phase 4 (qa-p4)

Executed 2026-12-20 20:57–20:59 CET (`/tmp/notelikeus-phase4-qa/logs/cleanup.log`). The host had
rebooted at ~19:25 CET; all resources below are the post-reboot QA resources (pre-reboot p4qa had
not been started; pre-reboot `/tmp` evidence was lost by the reboot, see `QUALIFICATION_REPORT.md`).

## Stopped / removed

| Resource | Action | Post-state |
|---|---|---|
| Emulator `aus_qa_api37` (`emulator-5554`, fresh read-only boot) | `adb -s emulator-5554 emu kill` at 20:45:16 | no qemu/emulator process; QA's emulator gone. A physical device `31071FDH2007WT` appeared on adb after the reboot; it was **not** used, installed to, or inspected (all app/adb commands used `-s emulator-5554`). Physical `520c1f33` was not attached/used. |
| Preview e2e server (`vite preview` 4173, pid 27324) | killed by listener PID | port 4173 free |
| Surfaces dev server (4174), static servers (4280/4286) | never started / already exited | ports free |
| Worker `wrangler dev` 8796 (pid 63544, `wrangler 4.173.1`, local R2) | killed by listener PID | port 8796 free; no workerd |
| Supabase project `notelikeus-p4qa` | `supabase stop --workdir /mnt/dev-data/archive/notelikeus-p4qa/workdir --no-backup --yes` → exit 0 | 0 p4qa containers; `docker volume rm …` exit 1 because the 3 p4qa volumes (`supabase_{db,edge_runtime,storage}_notelikeus-p4qa`) were already removed by stop → **0 p4qa volumes/networks** |
| Ports 4173/4174/4280/4286/8796/62320-62329/58320-58330/8787-8791 | checked 20:59:55 | **0 listeners** |
| Gradle daemons | `./gradlew --stop` + explicit kill of the wiring-test daemon (pid 164705) | no Gradle/Kotlin daemon processes |
| Stale wrangler/workerd processes left from earlier Worker restarts (node pids 25387/63465, workerd 25519/25541/63544/63568) | explicit kill -TERM/-KILL at 20:59:47 | 0 wrangler/workerd processes; worker ports 8796/8787/8788/8790/8791 free |
| `notelikeus-p4bt` (backend-p4), `notelikeus-p4a` (android-p4) | torn down by their owners before QA cleanup | not present |
| `MainViewModelWiringTest` Gradle re-run (QA) | 180 s cap hit while compiling unit tests (no XML) | recorded NOT RUN by QA; log `android/wiring-test.log`; committed test + on-device verification stand |
| Owner DB `supabase_db_notelikeus` (54325) | **never started, stopped, reset or modified** | `Exited (0)`; `StartedAt 2026-12-20T12:47:54Z`, `FinishedAt 2026-12-20T12:48:10Z` unchanged; no 54325 listener; owner volume still present |
| `520c1f33` physical phone | never touched | not attached |
| Hosted/production/CI | never contacted by QA | — |

## Environment left in place (disposable, for lead archive)

- `/tmp/notelikeus-phase4-qa/` — scripts, logs, evidence, test-results, run outputs.
- `/mnt/dev-data/archive/notelikeus-p4qa/` — `candidate-worktree` (`530ef2a5`), `static-worktree`
  (`530ef2a5`), `worker-qa`, `workdir`, `apk/qa-candidate-530ef2a5.apk` (+ pre-fix `apk/`), `browsers`
  (QA symlink dir), `test-results-final-standard/`, `serve-final`.
- `/mnt/dev-data/archive/notelikeus-p4-web/` and `user-caches/ms-playwright/` — Agent 3's user-space
  WebKit/Edge and surviving Playwright browser caches (used by QA; owned by Agent 3/host).
- Pinned preview/static/Worker processes are stopped; p4qa stack removed.

## QA process

- QA wrote only under `/tmp/notelikeus-phase4-qa/`, `/mnt/dev-data/archive/notelikeus-p4qa/` and
  `docs/audits/2026-12-20-phase4/evidence/qa/`. No product file was edited and no commit/push/tag was
  made by QA. Product code, repo config, owner DB and earlier Phase 1–3 evidence were untouched.
- Warning: `docker exec`/`psql` during QA used only `supabase_db_notelikeus-p4qa`; the owner
  container was only `docker inspect`-ed read-only.
