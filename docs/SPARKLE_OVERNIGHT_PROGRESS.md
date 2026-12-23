# Sparkle overnight progress

Branch `new_changes`. Actual generation and payment spend: **$0**. No remote Git, AWS, live DB, or real payment operations performed.

## Pass 2 checkpoint (EDITH-directed real billing, signature alignment, integrated UI & offline fixture)

### P0 fixes completed
- **Removed all fabricated `rcpt-*` IDs, hardcoded `chargeDelta` numbers, and offline fake quotes** from `backend/src/production-run-engine.js`.
  - Image generation (`generate_base_images`, `generate_derivative_images`) now pre-quotes every asset through `billing.pricingEngine.quote(..., { persist: true })`, enforces `store.reserveRunBudget(run.id, totalQuotedCredits)` before any provider call, creates real wallet reservations via `billing.walletService.reserveForGeneration(...)` with task/asset/view idempotency keys, settles successes with `settleSuccess` (recording real `generation_jobs.id` receipts), refunds confirmed 4xx rejections with `settleFailure`, and preserves reservations in `unknown` / `PROVIDER_UNKNOWN` on ambiguous 5xx/network errors without blind retry.
  - LLM steps now execute inside `runWithBillingContext({ billing, userId, projectId, label, maxCredits, onUsageRecorded })` (`backend/src/argolink-client.js`), failing closed with `RUN_CAP_EXCEEDED` when remaining cap <= 0 and recording exact persisted `generation_jobs.id` + `consumedCredits`.
  - `preflight_and_quote` uses real persisted `billing.pricingEngine.quote(...)` and fails closed with `BILLING_UNAVAILABLE` / `MODEL_PRICING_MISSING` when billing/pricing is unavailable.
- **Aligned EVERY provider call in `production-run-engine.js` with exact production signatures** (verified via spies):
  - `generateAssetPrompt(asset, { mode: 'regenerate', baseAsset })`
  - `generateAssetImage(asset, view, { baseAsset, visualHandbook, model, size, quality: 'auto', n: 1 })`
  - `derivativeAnalyzer({ script, plan, assets, variants, instructions })` → `{ items, notes }` (using `baseId` / `variantId`)
  - `storyboardPlanner({ script, plan, directorsHandbook, assets, previous, message, decisions, history })` → `shots[]`
  - `videoPromptPlanner({ modelId, model, maxPromptLength, duration, renderSeconds, aspectRatio, generateAudio, storyName, storyExcerpt, shots, referenceImageCount, references })`
- **Hardened safety, hash validation, restart recovery & causality audit**:
  - `recoverInterruptedProductionRuns()` (SQLite + PostgreSQL) now marks potentially charged in-flight tasks (`reserved_credits > 0`, non-empty `job_ids`, or image-gen tasks) as `blocked / PROVIDER_UNKNOWN` instead of blindly resetting them to `ready`; `resumeRun()` blocks blind resume with `409 PROVIDER_UNKNOWN`.
  - `resumeRun()`, `executeRunLoop()`, and `POST .../decisions/:decisionId` revalidate `script.sourceHash === run.inputScriptHash` and fail closed with `409 STALE_VERSION` if the script changed.
  - Fixed `production-run-routes.js` `/resume` to map `err.status` (409/403) cleanly instead of turning `Error` into HTTP 500.
  - `production-snapshot.js` now detects uncorrected Moonseed causality breaks (`CAUSALITY_SHADOW_BEFORE_GLOW`) using `\b(glow\w*|ignit\w*|amber light)\b` and `TITLE_OUTSIDE_RUNTIME`, capping grade at `C`.

### P1 integrated UI (no disconnected dashboards)
- `frontend/src/ProjectStudioPanels.jsx`: added **Preflight & Arena** (zero-credit readiness/staleness map, model routing, side-by-side Model Arena exact quote comparison, deterministic finishing overlay manifest preview with intentional runtime override toggle), **Media Library** (cross-project authorized reusable images), and **Job Center** (status filter, receipt drilldown, cancel queued jobs) right alongside existing Analytics / Continuity Bible / Reviews / Quality Modes tabs.
- `frontend/src/Workspace.jsx`: integrated **Starter Templates** (one-click zero-credit project + timed script creation) and permission-scoped **Workspace Search** (matching scripts & assets with direct links) into Projects Home.
- `frontend/src/AutonomousRunPanel.jsx`: displays real persisted receipt IDs per task and explicit `PROVIDER_UNKNOWN` reconciliation warning.

### Isolated offline local fixture (no `.env`, no live DB, outbound network blocked)
- Added `backend/scripts/local-fixture-server.js`:
  - Hard-blocks non-localhost `fetch()` (`OFFLINE_GUARD`).
  - Seeds isolated admin (`admin@sparkle.local`) and `sahin.alam@kukufm.com` (`fixture-sahin-tok`) with **5,000 gifted credits** issued via the real audited `walletService.adminAdjustCredits(..., { gift: true })` flow.
  - Runnable commands for EDITH:
    - Self-check smoke: `node backend/scripts/local-fixture-server.js --smoke`
    - Start local offline fixture API: `node backend/scripts/local-fixture-server.js` (default `http://127.0.0.1:3011`)
    - Backend tests: `node --test backend/test/*.test.js`
    - Frontend build (no `.env`): `node --input-type=module -e "import { build } from './frontend/node_modules/vite/dist/node/index.js'; await build({ root: 'frontend', envDir: false, logLevel: 'warn', build: { write: false } });"`

## Verification evidence (Pass 2)
- `node backend/scripts/local-fixture-server.js --smoke` → `FIXTURE_SMOKE_OK {"giftCredits":5000,"runState":"RENDER_READY","capturedCredits":156,"renderQuoteCredits":754,"walletAfter":4844,"videoJobsSubmitted":0}`
- `node --test backend/test/*.test.js` → **86 passed, 0 failed, 0 skipped** (`4969.6ms`)
- Frontend Vite build (`envDir: false`, `build.write: false`) → **`VITE_BUILD_OK`**.

## Remaining honest blockers (for EDITH)
- No local PostgreSQL binary or Docker installed on this Windows host; PG migrations `019` and `020` and `postgres/production-run-store.js` still need execution on an isolated staging PostgreSQL server.
- No headless browser runner (Playwright/Puppeteer) executed in this turn against the offline fixture; `AutonomousRunPanel`, `ProjectStudioPanels` new tabs, and `Workspace` templates/search need a live browser walkthrough against a staging/fixture frontend.
- `submit_render` remains intentionally gated in non-render modes.
- Editable visual shot/beat board with drag-trim/reorder and live canvas overlay preview in `VideoWorkspace.jsx` remains a follow-up UI slice beyond the finishing overlay manifest preview shipped here.
