# Sparkle overnight progress

Branch `new_changes`. Actual generation and payment spend: **$0**. No remote Git, AWS, live DB, Firebase, or real payment operations performed.

## Pass 3 checkpoint (Visual shot/beat board, Finishing Timeline, Reviews polish & Isolated Frontend+Backend Offline Fixture)

### Implemented
- **Editable Visual Shot/Beat Board & Finishing Timeline** (`frontend/src/FinishingTimeline.jsx`, mounted inside existing `frontend/src/VideoWorkspace.jsx`, reusing existing `GET/PUT /api/projects/:projectId/production-agent/scripts/:scriptId/episode-edit`):
  - **Stored Elements & References bar** (LTX Elements-inspired): displays thumbnails, type, and `ready` / `missing` status across project references.
  - **Visual Shot Board** with **Accepted Take Protection** badge (`Protected` vs `Missing ref` vs `Needs take`) and **Select stale only → Refresh selected** batch action (never overwrites accepted takes).
  - **Clip Order & Trim controls** (Move earlier/later, In/Out trim seconds per accepted take).
  - **Interactive Timed Title & Overlay Preview Stage**: playhead range scrubber rendering active `title`/`warning`/`label`/`ui` overlays (including 1-frame overlays) in the project aspect ratio (`16:9` / `9:16`), add/remove overlay form, persisted with optimistic concurrency (`revision` check → friendly `409` reload message on conflict).
- **Episode-scoped Reviews & Resubmit flow** (`frontend/src/ProjectStudioPanels.jsx`):
  - Added episode/script selector tied to `scriptId`, clear episode badge per review row, and **Resubmit** action (`changes_requested` → `pending`).
- **Truly Isolated Offline Frontend + Backend Fixture** (cannot be accidentally deployed or enabled in production):
  - `frontend/src/fixture/fakeAuth.jsx`: hard-throws if `import.meta.env.PROD` or host is not `127.0.0.1`/`localhost`; zero Firebase imports; includes bottom-right **OFFLINE FIXTURE** switcher (`Creator 5k cr` / `Admin` / `Sign out`); calls only same-origin `/api`.
  - `frontend/vite.fixture.config.js`: standalone opt-in config (`envDir: false` — zero `.env`/`.env.local` loading), redirects relative + `/src/auth.jsx` + absolute auth imports to `fakeAuth.jsx`, hard-blocks `firebase/*` imports, binds strictly to `127.0.0.1:5179`, proxies `/api` strictly to `http://127.0.0.1:3011`. Never imported by `vite.config.js`.
  - `backend/scripts/local-fixture-server.js` enhanced with `--seed-demo` (offline SVG thumbnails, ready base assets, locked manual, 4-shot Moonseed table & built storyboard, seeded `MOONSEED` 9–10s title overlay, CORS for `http://127.0.0.1:5179`, outbound non-localhost `fetch` hard-blocked, `sahin.alam@kukufm.com` gifted **5,000 credits** via real audited gift flow).

### Pass 3b fix (EDITH release-blocking finding on LLM pre-flight cap reservation)
- Hardened `backend/src/argolink-client.js` & `backend/src/production-run-engine.js` (`enforceReservation: true`):
  - Before ANY `fetchImpl` network call in a capped run, computes a conservative upper-bound token estimate from exact UTF-8 message bytes (`Math.ceil(bytes / 3) + 64`) + explicit positive integer `maxTokens`, prices it via `billing.pricingEngine.priceCompletedTokenUsage(...)`, and atomically reserves BOTH run budget (`store.reserveRunBudget`) AND wallet credits (`billing.walletService.reserveForGeneration`).
  - Fails closed BEFORE network on missing pricing (`MODEL_PRICING_MISSING`), missing/invalid `maxTokens` (`UNBOUNDED_MAX_TOKENS`), insufficient remaining cap (`RUN_CAP_EXCEEDED`), or wallet restriction/shortfall.
  - On confirmed 4xx rejection (including the early `return lastResponse` path caught by our new regression test!), refunds wallet AND releases run budget.
  - On ambiguous network/5xx error or missing verifiable token usage, marks wallet job `unknown` / `PROVIDER_UNKNOWN` and holds BOTH wallet and run reservations without blind retry.
  - On actual cost exceeding reserved bound, settles capped debit and raises `CAP_OVERSPEND_DETECTED` (never swallowed).
  - Tracks real persisted `generation_jobs.id` receipts and prevents double-counting `settleRunBudget` across multi-call tasks (`create_base_prompts`, `audit_and_revise_manual`, `compile_video_prompt`).
- Added `backend/test/argolink-cap-reservation.test.js` (6 new regression tests).
- Verified: `node --test backend/test/*.test.js` → **92 passed, 0 failed, 0 skipped** (`5155.6ms`).

## Pass 4 fixes (EDITH Chrome E2E findings — all P0s repaired & live-verified)
- **`VideoWorkspace.jsx` blank screen (`ReferenceError: panels is not defined`):** fixed `<FinishingTimeline panels={data.panels} ... />`.
- **`AutonomousRunPanel.jsx` `Maximum update depth exceeded` loop + stale snapshot & wallet badge:** moved `onArtifactsChanged` into a ref, fired once per `(run.id, run.state)` transition via `lastNotifiedStateRef`, called `notifyBillingUpdated()` on terminal/checkpoint transitions so wallet header updates immediately (`5,000` → `4,961`), and stabilized callback in `VideoProduction.jsx` with `useCallback` (also added `WorkspaceErrorBoundary` around `<Outlet />` in `Workspace.jsx` so runtime errors show a recoverable card instead of a blank screen).
- **Preflight falsely showing `Ready` on brand-new template:** `computeStalenessGraph()` in `backend/src/studio-extensions.js` now explicitly flags missing base assets, missing/unlocked Director Manual, missing Storyboard Table, and missing built Storyboard (`readyToRender: false`, `affectedStageCount: 4` on fresh template).
- **Model routing ignoring chosen project model:** `recommendModelPolicy()` in `backend/src/studio-extensions.js` now respects the user's selected `outputContract.videoModelId` (`happywan`, `respectsSelectedModel: true`) when it supports the requested resolution, listing alternatives separately.
- **LLM worst-case UTF-8 byte token bound:** tightened `backend/src/argolink-client.js` from `Math.ceil(bytes / 3) + 64` to worst-case `inputBytes + 128` (1 UTF-8 byte = 1 token for CJK/Indic/emoji/symbols) plus `reasoningBound` for GPT-5/6 reasoning models; added emoji UTF-8 regression test in `backend/test/argolink-cap-reservation.test.js`.
- **Verification evidence:**
  - `node --test backend/test/*.test.js` → **93 passed, 0 failed, 0 skipped** (`6197.4ms`)
  - Production Vite build (`envDir: false`, `build.write: false`) → **`VITE_PROD_BUILD_OK`**
  - Live proxy probe on `http://127.0.0.1:5179` → `CHROME_E2E_FIX_PROBE_OK {"templateReady":false,"templateBlockers":4,"recommendedModel":"happywan","captured":39,"walletAfter":4961,"nextAction":"Review prompts & quote video takes"}`
- **Live fixture ready on same ports:** UI `http://127.0.0.1:5179/app`, API `http://127.0.0.1:3011` (seeded project `f187c4bc-11c3-463b-9d84-625a2754231c`, script `d59e79d5-0a32-45c3-9523-57bf4d5a7e66`; note probe already executed one `RENDER_READY` run on this instance so wallet is `4,961` and next action is `Review prompts & quote video takes`).

## Running offline fixture URLs for EDITH manual browser QA
- **UI:** `http://127.0.0.1:5179/app`
- **API:** `http://127.0.0.1:3011` (`OFFLINE_FIXTURE_READY`, zero `.env`, zero live DB/Firebase)
- **Seeded project:** `c8f9e250-11f5-4512-8fb2-8afc0724a976` (`QA — Moonseed (Offline Fixture)`)
- **Seeded script:** `484bdeb4-9ac8-48a0-b154-84f90a336d5a` (`Moonseed`)
- **Manual test steps:**
  1. Open `http://127.0.0.1:5179/app` (starts signed in as `sahin.alam@kukufm.com` with 5,000 gifted credits — use bottom-right **OFFLINE FIXTURE** switcher to jump to **Admin**).
  2. Test **Starter Templates** & **Workspace Search** on Projects Home.
  3. Open **QA — Moonseed (Offline Fixture)** → check **Preflight & Arena**, **Media Library**, **Job Center**, **Reviews** (create → Request changes → Resubmit), and **Quality Modes** (Apply preset).
  4. Open **Video Production** → **Autonomous Production Run** panel (`Prepare automatically` with cap 500 credits) → verify real receipt IDs, 0 video jobs submitted.
  5. Open **Video Workspace** → scroll to **Finishing Timeline & Shot Board** → scrub playhead to `9.0s–10.0s` to preview `MOONSEED` title overlay, add an overlay, save timeline (rev bumps), and test **Select stale only**.
  6. Switch to **Admin** in fixture bar → **Billing Admin** → **Wallets** → verify `sahin.alam@kukufm.com` shows `Gifted: 5,000`, `Purchased: 0`, and test **Give credits to user**.

## Verification evidence (Pass 3)
- `node backend/scripts/local-fixture-server.js --smoke` → `FIXTURE_SMOKE_OK {"giftCredits":5000,"runState":"RENDER_READY","capturedCredits":156,"renderQuoteCredits":754,"walletAfter":4844,"videoJobsSubmitted":0}`
- `node --test backend/test/*.test.js` → **86 passed, 0 failed, 0 skipped** (`5250.9ms`)
- Production Vite build (`envDir: false`, `build.write: false`) → **`VITE_PROD_BUILD_OK`**
- Live proxy probe through `http://127.0.0.1:5179`: confirmed `/src/auth.jsx` serves `OFFLINE FIXTURE` with zero `firebase/auth`, `/api/billing/wallet` = 5,000 gifted credits, `episode-edit` returns seeded `MOONSEED` overlay, stale revision `999` → `409`, valid save bumps to `rev 2`, and `reviews` transitions `pending` → `changes_requested` → `pending` (`LIVE_FIXTURE_PROXY_PROBE_OK`).

## Remaining honest gaps
- No local PostgreSQL binary or Docker installed on this host; PG migrations `019`/`020` need execution on an isolated staging Postgres instance.
- No automated Playwright/browser click-through executed by this agent; EDITH has the live offline fixture running on `127.0.0.1:5179` / `127.0.0.1:3011` for manual browser verification.
