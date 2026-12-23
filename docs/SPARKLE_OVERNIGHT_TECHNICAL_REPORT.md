# Sparkle Overnight Technical Report
**Date:** 2026-12-24 (IST)  
**Branch:** `new_changes` (local only; no pushes or remote Git operations)  
**Actual generation / payment spend:** `$0.00` (mock providers & isolated in-memory SQLite stores only)

---

## 1. Executive Summary

Starting from Codex's checkpoint (`eb24bbb`) and four uncommitted race-condition changes on `new_changes`, this work:
1. Resolved all **9 pre-existing backend test failures** and validated the uncommitted `claimWorkflowJob` cancellation-race fix.
2. Hardened the **admin-only gifted credits** feature across backend API, service/store layers, audit snapshots, and admin/user UI.
3. Completed **P0 correctness** for script parsing (`parseScript` with unallocated title detection), deterministic Grade A capping (`gradeCap`), adjacent reference tag deduplication, inline link validation, and rounded rate labeling.
4. Built and verified the **Durable Autonomous Production Run** backend & UI (`production-run-store.js`, `postgres/production-run-store.js`, `production-run-engine.js`, `production-run-routes.js`, `AutonomousRunPanel.jsx`, migration SQLite v35 / PG `020_production_runs.sql`), reusing existing project stores and enforcing strict server-side budget caps, approvals, policy revocation, restart recovery, and prompt-injection-proof render blocking.
5. Delivered **P1/P2 studio improvements** (actionable Quality Mode presets, starter templates, permission-scoped workspace search, transparent model routing, Model Arena quote comparison, staleness graph).
6. Researched public competitor products (LTX Studio, Runway Workflows/Storyboard Creator, Higgsfield Supercomputer/Soul ID, Kling Canvas) and closed three high-leverage gaps: permission-scoped global media library, deterministic finishing overlay export manifest, and zero-credit unified preflight summary.

**Verification result:** `86/86` backend tests passing (`node --test backend/test/*.test.js`), frontend Vite build green (`VITE_BUILD_OK`, `envDir: false`, `build.write: false`).

---

## 2. Commits & Exact Files Changed

### Commits on `new_changes`
- `eb24bbb` *(pre-existing Codex checkpoint preserved)* — Preserve studio settings, parse screenplay cues and add audited admin credit gifts
- `68ddf49` — Harden P0 parsing/refining/settings, admin credit gifts, and pass 82/82 backend tests
- *Final commit created immediately after this report* — Durable autonomous production run engine & UI, P2 studio extensions, competitor gap closures, and final reports (86/86 tests)

### Key Files Added
- `backend/src/production-run-store.js` (SQLite schema v35 + atomic CAS/budget/event/decision/recovery store)
- `backend/src/postgres/migrations/020_production_runs.sql` (PostgreSQL schema parity)
- `backend/src/postgres/production-run-store.js` (PostgreSQL store parity)
- `backend/src/production-run-engine.js` (Typed tool allowlist, deterministic DAG scheduler, cap enforcement, approval policy, bounded repair loop, prompt-injection-proof render guard)
- `backend/src/production-run-routes.js` (REST endpoints for runs, events, pause/resume/cancel/revoke, decisions, quotes, hard-blocked submit-render, job receipts)
- `backend/src/studio-extensions.js` (Templates, `/api/search`, `/api/media-library`, model routing, Model Arena quote compare, staleness graph, deterministic `/export-manifest`, zero-credit `/preflight-summary`)
- `frontend/src/AutonomousRunPanel.jsx` (Live autonomous run launcher, task graph, budget bar, decision approval cards, monotonic action receipts, RENDER_READY summary)
- `backend/test/autonomous-runs.test.js` (E02–E10 / prompt-injection / parser / dedup E2E tests)
- `backend/test/studio-extensions.test.js` (P2 & competitor differentiator API tests)
- `docs/SPARKLE_OVERNIGHT_TECHNICAL_REPORT.md` & `docs/SPARKLE_OVERNIGHT_USER_SUMMARY.md`

### Key Files Modified
- `backend/src/app.js`, `backend/src/store.js`, `backend/src/postgres/store.js`, `backend/src/postgres/migrate.js`, `backend/src/postgres/workflow-jobs-store.js`, `backend/src/workflow-jobs-store.js`, `backend/src/video-workspace.js`
- `backend/src/billing/routes.js`, `backend/src/billing/store.js`, `backend/src/billing/wallet-service.js`
- `backend/src/script-revisions.js`, `backend/src/production-snapshot.js`, `backend/src/video-generation.js`
- `backend/test/access.test.js`, `backend/test/asset-extraction.test.js`, `backend/test/billing-helpers.js`, `backend/test/billing.test.js`, `backend/test/migration.test.js`
- `frontend/src/BillingAdmin.jsx`, `frontend/src/BillingPage.jsx`, `frontend/src/ProjectCreationTools.jsx`, `frontend/src/ProjectStudioPanels.jsx`, `frontend/src/VideoProduction.jsx`, `frontend/src/billing.jsx`

---

## 3. Database Migrations & Rollback Strategy

### Additive, Idempotent Migrations
1. **PostgreSQL `019_wallet_gifts.sql`** *(pre-registered)*: adds `lifetime_gift_credits BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_gift_credits >= 0)` to `credit_wallets`.
2. **PostgreSQL `020_production_runs.sql`** & **SQLite migration v35**: creates `production_runs`, `run_tasks`, `run_decisions`, and `run_events` with `CREATE TABLE IF NOT EXISTS`, check constraints, foreign keys (`ON DELETE CASCADE` on project/run), unique idempotency index on `(project_id, actor_id, idempotency_key)`, and unique monotonic event sequence index on `(run_id, sequence)`.

### Rollback
- All new tables and routes are additive and preserve every existing manual endpoint and accepted take.
- To roll back application behavior without data loss: revert the branch commits or disable the new routes in `app.js`.
- If schema rollback is ever required in an isolated environment: `DROP TABLE IF EXISTS run_events, run_decisions, run_tasks, production_runs;` (leaves all existing project/script/asset/billing/take tables untouched).

---

## 4. Security, Billing & Reliability Verification

- **Admin Credit Gifts**
  - Protected behind `/api/admin` role middleware (403 for non-admins verified).
  - Enforces `confirmed === true`, positive safe integer `1..100000`, non-empty reason, UUID `requestId` at route layer, plus defense-in-depth `INVALID_GIFT` check in `wallet-service.js` and `billing/store.js`.
  - Atomic idempotency: concurrent double-submit returns identical receipt ID and credits wallet once; same `requestId` with modified amount/target/reason returns `409 IDEMPOTENCY_CONFLICT`.
  - Separate reporting: `lifetimeGiftCredits` tracked and returned independently on `GET /api/admin/billing/wallets`, `GET /api/admin/billing/overview` (`totalCreditsGifted`), `credit_transactions` (`reference_type='admin_gift'`, `category='gift'`, `status='Gifted'`), and `billing_admin_audit` (`before_state` / `after_state`). Does NOT create purchase rows or modify user roles.
  - Admin UI now supports selecting any existing user from `/api/admin/users` (even before they open Billing).
- **Autonomous Production Run Safety**
  - Tool allowlist (`REGISTERED_TOOLS`) rejects unregistered tool names.
  - Every task re-verifies actor permissions (`canAccessProjectType` + `canEditProject`), `!policy.revoked`, and `!cancellationRequested`.
  - Every paid task reserves against `max_prep_credits` atomically (`reserveRunBudget`) before provider dispatch; `RUN_CAP_EXCEEDED` blocks cleanly with exact deficit.
  - `submit_render` is hard-rejected (`403 RENDER_UNAUTHORIZED`, `videoJobsSubmitted: 0`) in `prepare`/`guide`/`codirect` modes even when untrusted script or goal text attempts prompt injection.
  - Restart recovery (`recoverInterruptedProductionRuns`) resets in-flight `running` tasks to `ready` and pauses runs with `INTERRUPTED` for safe idempotent resume.
- **Cross-Tenant RBAC**
  - Verified outsider receives `404` and view-only collaborator receives `403` on run endpoints.
  - `/api/search` and `/api/media-library` strictly filter by `store.listProjects(req.user.id)` and `independentOnly` rules.
- **Baseline Tests Resolved (9/9 -> 0 failures)**
  - `access.test.js`: aligned with async 202 extraction jobs (`/jobs/:jobId`), `duplicatesMerged`, asset list fields, and billing-enabled `independentOnly` access.
  - `asset-extraction.test.js`: aligned with current `gpt-6.1-terra` default model and prompt contract.
  - `migration.test.js`: replaced v34 rewind with a genuine v2 SQLite schema using `projectSectionSchema`.

---

## 5. Test Evidence Summary

| Command | Result |
|---|---|
| `node --test backend/test/*.test.js` | **86 passed, 0 failed, 0 skipped** (~5.1s) |
| `node --input-type=module` Vite build (`root: 'frontend'`, `envDir: false`, `build: { write: false }`) | **`VITE_BUILD_OK`** |

Highlights of newly verified scenarios:
- `SP-04` parser detects unallocated `TITLE: MOONSEED` (`UNALLOCATED_TITLE_CARD`), accepts beat-allocated `00:09–00:10` title, caps audit grade at `C` on hard violations, excludes text-only assets from missing-image blockers, and collapses duplicate `@Image 1` tags while preserving unrelated whitespace.
- `E03/E04/E06/E09` executes full 16-step Moonseed Prepare DAG to `RENDER_READY` in a single API call, persists 3 ready base assets + 1 ready derivative + locked plan + storyboard table + built storyboard + compiled deduped prompts + exact quote receipt, submits `0` video jobs, reuses assets on rerun without duplicates, and blocks render prompt injection (`403`).
- `E05/E07/E08/E10` verifies missing capability (`BLOCKED / MISSING_CAPABILITY`), low cap (`BLOCKED / RUN_CAP_EXCEEDED`, `0` image calls), Co-direct approval checkpoint with `scopeHash` validation (`409` on mismatch, auto-resume on match), immediate policy revocation (`PAUSED / SCOPE_REVOKED`, `403` on resume), restart recovery (`PAUSED / INTERRUPTED`), and strictly monotonic event sequences.
- `studio-extensions.test.js` verifies templates, RBAC-scoped search, RBAC-scoped media library, model routing (`neverAutoUpgradeResolution: true`), Model Arena exact quote comparison (`0` jobs), staleness graph (`preservesAcceptedTakes: true`), deterministic overlay export manifest, and zero-credit preflight summary.

---

## 6. Competitor Research Findings & Implemented Differentiators

Public sources reviewed (no accounts accessed): **LTX Studio** (Lightricks), **Runway** (Workflows & Storyboard Creator), **Higgsfield AI** (Supercomputer / Soul ID), and **Kling AI** (Canvas / multi-shot audio).

| Gap vs competitors | Implemented solution |
|---|---|
| Reusable cross-episode media "Elements" / vaults | Added permission-scoped `GET /api/media-library` deduplicated by URL with project/type metadata. |
| AI-generated title text often garbled at 480p | Added deterministic `POST .../scripts/:scriptId/export-manifest` turning parsed title/overlay cues into exact timed overlay tracks alongside FFmpeg assembly. |
| Black-box credit spend during autonomous runs | Added zero-credit `GET .../scripts/:scriptId/preflight-summary`, strict server-side `max_prep_credits` cap enforcement, and explicit `neverAutoUpgradeResolution: true` model routing. |

---

## 7. Honest Limitations & Staging Next Steps

1. **PostgreSQL live integration not executed locally:** `psql`, `postgres`, `pg_ctl`, and Docker are not installed on this Windows machine. Migrations `019` and `020` and `postgres/production-run-store.js` were reviewed and spy-tested, so run them against an isolated staging PostgreSQL database before deploying.
2. **No live browser E2E or paid provider calls:** Per the `$0` default spend policy and no-live-services constraint, UI components were verified via Vite compilation and backend flows via deterministic mock providers. Run a staging browser walkthrough for `AutonomousRunPanel`, `BillingAdmin` gift flow, `QualityModesPanel` Apply preset, and `ProjectCreationTools` draft reload/refine.
3. **Autonomous `render` dispatch intentionally gated:** `submit_render` remains blocked pending explicit panel quote confirmation in Video Workspace so no autonomous run can spend rendering budget silently.
4. **LLM-based `run_engine` cost estimates:** Offline mock runs use deterministic per-step credit accounting (`chargeDelta`); when wired to live ArgoLink billing in staging, bind actual `billing.store` generation job receipt IDs directly into each task's `captured_credits` and `receipt_ids` for exact token-level parity.
