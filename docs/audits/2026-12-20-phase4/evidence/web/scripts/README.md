# Phase 4 web validation harness (evidence copies)

These files are **not** part of the product tree. They are kept here so QA / the lead can rerun the
user-space browser work without redoing the environment setup.

Host prerequisites already in place (user-space, no sudo):

- `/mnt/dev-data/archive/notelikeus-p4-web/browsers/`
  - `webkit-2388/` — copy of `~/.cache/ms-playwright/webkit-2388` with `LD_LIBRARY_PATH` appended in
    `minibrowser-gtk/MiniBrowser` and `minibrowser-wpe/MiniBrowser` to include
    `/mnt/dev-data/archive/notelikeus-p4-web/webkit-libs/usr/lib/x86_64-linux-gnu`
  - symlinks to `~/.cache/ms-playwright/{chromium-1255,chromium_headless_shell-1255,firefox-1572,ffmpeg-1013}`
- `/mnt/dev-data/archive/notelikeus-p4-web/webkit-libs/` — extracted runtime libs (`apt-get download`
  of libevent-2.1-7t64, libavif16, libdav1d7, libgav1-2, libyuv0, libmanette-0.2-0, libhidapi-hidraw0)
- `/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge` — Microsoft
  Edge 155.0.4283.62 (Chromium 155.0.8059.85) extracted from `microsoft-edge-stable_155.0.4283.62-1_amd64.deb`
  (`dpkg-deb -x`); no system install, `ldd` clean, launches via Playwright `launchOptions.executablePath`.

Reusable config/runner:

- `pw-p4-browsers.config.cjs` — full 8-project config (same descriptors as `web/playwright.config.ts`),
  no webServer; env: `P4_BASE_URL` (default `http://127.0.0.1:4197`), `P4_REPO_DIR`, `P4_EDGE_BIN`,
  `P4_OUTPUT_DIR`.
- `pw-p4-edge.config.cjs` — the minimal 2-project (`edge`, `mobile-edge`) config used for the Edge
  accessibility run (absolute testDir `/home/.../web/e2e`; uses `launchOptions.executablePath`).
- `run-p4-browser-matrix.sh` — sets `PLAYWRIGHT_BROWSERS_PATH`, `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`
  and `P4_EDGE_BIN`, then runs `npx playwright test --config …` from `$P4_REPO_DIR/web`.

Examples:

```bash
# WebKit + mobile-Safari + real Edge + mobile-Edge on the repo accessibility spec
P4_BASE_URL=http://127.0.0.1:4197 bash run-p4-browser-matrix.sh accessibility.spec.ts \
  --project=webkit --project=mobile-safari --project=edge --project=mobile-edge

# Or use the repo's own config for WebKit only (its Edge projects use `channel: 'msedge'`, which needs
# a system install and will report missing dependencies):
cd web
PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4-web/browsers \
PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 \
npx playwright test accessibility.spec.ts --project=webkit --project=mobile-safari \
  --config playwright.config.ts   # note: starts its own preview on 4173 unless one is already up
```

Gate-notice runtime (QA3-03) on any engine, against a preview/e2e build (no backend needed; seeds a
synthetic deleted owner through the e2e-build-only `__NOTELIKEUS_LOCAL_NOTES__` hook + real marker):

```bash
cd web
EV=/home/shareef01/Development/Projects/Active/Notelikeus/docs/audits/2026-12-20-phase4/evidence/web
# Chromium / WebKit:
GATE_BROWSER=webkit GATE_URL=http://127.0.0.1:4197 GATE_EVIDENCE="$EV/f11" GATE_LABEL=webkit \
  node --input-type=module -e "$(cat "$EV/f11/gate-notice-runtime.mjs")"
# Real Edge binary:
GATE_EDGE_BIN=/mnt/dev-data/archive/notelikeus-p4-web/edge/edge-root/opt/microsoft/msedge/msedge \
GATE_BROWSER=edge GATE_URL=http://127.0.0.1:4197 GATE_EVIDENCE="$EV/f11" GATE_LABEL=edge \
  node --input-type=module -e "$(cat "$EV/f11/gate-notice-runtime.mjs")"
```

WebKit env for the gate script: add `PLAYWRIGHT_BROWSERS_PATH=/mnt/dev-data/archive/notelikeus-p4-web/browsers
PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`.

Honest scope: Playwright WebKit 27.2 is **not** real Safari/iOS; the extracted Edge binary is **not** a
Playwright `msedge` channel/system install; no real device or screen reader was used.

Other harness copies here:

- `obs1-vite.config.ts` — Vite config used to build the two OBS-1 e2e bundles with `<meta qa3-build a|b>`
  (copy into `web/scripts/` to run; Vite resolves `vite` from `web/node_modules`, so it cannot live
  outside `web/`). Build example:
  `QA_BUILD=a npx vite build --mode e2e --config scripts/obs1-vite.config.ts --outDir /mnt/dev-data/archive/notelikeus-p4-web/sw/dist-a`
- `pw-p4.config.ts`, `pw-p4-audit.config.ts` — earlier TS configs (not used for the final runs; kept for
  reference only; the runnable replacement is `pw-p4-browsers.config.cjs`).
