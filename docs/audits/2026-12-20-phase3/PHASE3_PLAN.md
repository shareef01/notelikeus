# Phase 3 plan — release qualification, security hardening and production readiness

Branch: `audit/2026-12-20-phase3`, created from verified Phase 2 final documentation HEAD
`bcc491e233a48e2eb08773f53358685a4443f494` (Phase 2 code HEAD `216edfe6`; starting baseline
`4f4b2e6f`). Worktree at start: clean except pre-existing untracked `.audit/`.

This is a continuation of Phase 1/2. It is not a fresh audit, a rewrite, or release authorization.
No hosted access, push, merge, tag, release, deploy, hosted migration or owner-database access is
permitted. Phase 3 converts implemented fixes into independently qualified release candidates,
closes material residual defects where safe, and produces evidence-backed per-platform go/no-go
recommendations.

## Stage 0 baseline and capabilities (verified 2026-12-20 16:13 CET)

- Repository `/home/shareef01/Development/Projects/Active/Notelikeus`; HEAD
  `bcc491e233a48e2eb08773f53358685a4443f494` on `audit/2026-12-20-phase2`; `git status` only
  untracked `.audit/`; git identity `shareef01 <shareef.q13@gmail.com>`.
- Linux 7.0.0-48-generic x86_64, 16 logical cores, 15 GiB RAM, ~3.7 GB free on `/` (96% used),
  `/tmp` tmpfs ~6.8 GB free; Docker 29.1.3, Supabase CLI 3.0.0, Node 24.22.3, JDK 21.0.13.1,
  Rust 1.100.0, adb 37.0.3, Android emulator 37.3.10.0, AVDs present (`aus_qa_api37` etc.),
  Playwright Chromium/Firefox/WebKit caches present.
- No Windows/MSVC host; no real iOS/Safari device; `sudo -n` unavailable so WebKit host dependency
  installation and Microsoft Edge installation are not expected to be possible (quantified by QA).
- No production credentials read; owner DB `supabase_db_notelikeus` (54325) and the isolated
  QA stack (`notelikeus-qa2`) were stopped at Phase 2 end and are not to be touched.

## Phase 3 finding ledger scope

Reconcile all Phase 1/2 items in [CLOSURE_LEDGER.md](CLOSURE_LEDGER.md), including:

- Phase 2 review residuals F8 (stale departing-account alarm callback), F11 (deleted-account
  cleanup failure swallowed / clearOwner scope), F12 (raw Android failure text).
- QA Phase 2 observations OBS-1 (first-visit SW auto-reload), OBS-2 (Firefox axe labels-manager
  renderer crash), OBS-4 (multi-tab conflict copy, accepted behaviour), OBS-6
  (`notelikeus_account_deletion.test.sql` order-dependence on leftover queue rows).
- Unqualified runtime lanes: full Android consent/adoption/reminder runtime on a post-fix build;
  Rust `live_supabase` against local stack; real Windows host; WebKit/mobile-Safari/Edge.
- Owner decisions: ARCH-01 freeze, DB-02 Worker-first rollout/service key, Android release/signing/
  version, D-06/V-06 palette, AND-R2/R3 reminder semantics, Windows qualification/D-12/legacy
  migration, owner local DB migration, SBOM/approval environment, browser/axe limits.

## Workstreams, owners and acceptance criteria

| WS | Owner | Scope | Acceptance criteria |
|---|---|---|---|
| A Android | `android-p3` + independent QA | F8 durable alarm/notification ownership; F12 localized errors; existing AND-S1/S2/guest/vault regression; QA-configured APK runtime qualification | F8/F12 fixed with red/green tests and detekt 0; post-fix APK built from integrated SHA; full checklist shows no unconsented guest upload, no cross-owner visibility/loss/duplication, crash/recovery and reminder ownership paths pass or are explicitly unverified. |
| B Backend | `backend-p3` | OBS-6 test isolation; DB-01/02/04 trust/ACL; compatibility matrix; Worker-first and reversal rehearsal on disposable stack | Clean and dirty synthetic-queue pgTAP pass; F7 both legacy arities; races + both controls; abuse/Worker/lifecycle/deletion lanes; rehearsal outcomes and rollback risks documented; nothing hosted. |
| C Web | `web-p3` + independent QA | F11 owner/epoch cleanup failure handling; OBS-1 first-visit SW; OBS-2 Firefox axe isolation; D-03/P3/D-07/UX validation; browser matrix | F11 tests (realtime NL003, retry, first hydration, A→B, clear failure) green; SW lanes preserve drafts/11/11; Firefox axe cause/waiver evidence without concealing; final-SHA matrix with exact failures/skips/unavailable; no stale preview. |
| D Rust/Windows | `rust-p3` + QA | Rust `live_supabase` execution; fmt/clippy/check/test; Windows/D-12/migration assessment; ARCH-01 plan validation | Live tests executed against disposable stack with service key, logs preserved; offline vs live distinguished; Windows/D-12 explicitly BLOCKED unless real host; no ARCH-01 execution. |
| E CI/supply chain | `ci-p3` | Release guards/provenance/workflow secret scope/path filters/actions-pinning; ARCH-05/10; SBOM options; benchmark CI hygiene | Local guard/actionlint/deploy tests pass; no secret/permission expansion; ARCH-05 exact proposal or verified safe bump; SBOM options and owner prerequisites documented. |
| F Perf | QA + lead | Back-to-back baseline vs final on quiet host | Baseline/final build SHAs, method, medians/ranges, budget/regression interpretation; D-03 geometry; no noisy improvement claims. |
| G Review | `phase3-reviewer` | Read-only review of final integrated diff, re-challenge F1–F5/F8/F11/F12/DB-02 fallback/ACL | Severity-ranked P3 findings with locations/repro/disposition; explicit release-block verdict; re-review of fixes. |
| H QA | `qa-p3` | Independent rebuild/qualification from committed candidate | Fresh fixtures/artifacts; full runtime/backend/web evidence; failures/limitations reported separately; no product edits. |

## Isolation and resource plan

- Backend-p3: disposable project `notelikeus-p3bt`, unique DB/API/studio ports and volumes; stopped
  and removed at end of its rehearsal; owner DB never touched.
- Independent QA: separate project `notelikeus-p3qa` and unique ports/volumes; never reuses
  backend-p3's mutation state; fresh fixtures.
- Android: one emulator owner at a time (QA owns final runtime pass); QA-configured debug APK only,
  built from the integrated committed SHA with isolated Supabase/Worker URLs; no production config;
  emulator stopped before heavy web perf/matrix work.
- Web: unique preview ports verified by `index.html` SHA; no stale preview reuse; full matrix on
  quiet host where possible, otherwise explicit load caveats.
- Host RAM/disk are tight (15 GiB, ~3.7 GB free `/`): Gradle daemons stopped between stages,
  Playwright workers limited, no new Docker image pulls unless essential. Evidence stays in
  `docs/audits/2026-12-20-phase3/`; bulky build/test-results stay under `/tmp`.

## Commit and evidence policy

- Implementation agents do not commit; lead integrates small local commits on
  `audit/2026-12-20-phase3` with configured `shareef01` identity, no AI/co-author trailers, never
  staging `.audit/`.
- Each finding gets: reproduction, root cause, minimal patch, regression test, exact commands/logs,
  source/artifact SHA, and status (`OPEN`, `REPRODUCED`, `FIXED/CODE VERIFIED`, `RUNTIME QUALIFIED`,
  `LOCAL ROLLOUT REHEARSED`, `DEPLOY PENDING`, `BLOCKED/NOT RUN`, `DEFERRED`, `OWNER DECISION`).
- Independent review and independent QA run on integrated committed SHAs, not on uncommitted
  working trees or per-agent patches. Historical Phase 2 evidence remains historical; Phase 3
  reruns are recorded separately.
