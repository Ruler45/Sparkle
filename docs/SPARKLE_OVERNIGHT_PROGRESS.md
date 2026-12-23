# Sparkle overnight progress

Branch `new_changes`. Actual generation and payment spend $0.

| Requirement | Status | Evidence / remaining work |
|---|---|---|
| Script timing and dialogue | Partial, parser tested | Moonseed bold range and newline voiceover, existing GLITCH API and revision test pass. Strict title allocation and cross-stage validation pending. |
| Independent draft and link UX | Partial | Session storage scoped by Firebase UID and project, project defaults, inline URL validation. Browser and server revision/conflict recovery pending. |
| Production settings, durable job and ledger correctness | Partial | Existing fixture suite exercised. Production resolution, exact quote binding and callback/restart matrix still need verification. |
| Admin credit gifts | Partial, API fixture tested | Existing admin middleware, positive limit 100,000, confirmed request, transaction and immutable ledger reference, separate gift total, wallet UI. Memory billing fixture issued 5,000 credits to sahin.alam@kukufm.com. PostgreSQL integration and browser walkthrough pending. |
| Autonomous production run and typed tools | Not started in this change | Existing stage services need integration, scoped approvals, durable worker, cap, resume, final quote receipt. |
| Broader UI and P2 capabilities | Not started except independent link and billing UI | See product requirements and audit. |
| Competitor research | Not started | Baseline acceptance pending. |

## Verification

- `git status --short --branch` confirmed new_changes and three pre-existing untracked audit documents.
- `node --test --test-name-pattern=SPK-101 backend/test/p1-production.test.js` passed 1/1.
- `node --test "--test-name-pattern=SPK-101|Moonseed" backend/test/p1-production.test.js` passed 2/2.
- `node --test backend/test/*.test.js` with offline network guard passed 73/82, failed 9. Failures in asset extraction (2), access (4), ArgoLink extractor (2), and legacy migration (1). Initial guard invocation failed before tests due to Windows path quoting, corrected on retry.
- `node --test backend/test/billing.test.js` passed 17/17 including admin-only gift grant and concurrent double submission.

## Files

Backend script-revisions.js, billing/routes.js, billing/store.js, billing/wallet-service.js, postgres/migrations/019_wallet_gifts.sql. Backend tests p1-production.test.js, billing.test.js, billing-helpers.js. Frontend ProjectCreationTools.jsx, BillingAdmin.jsx, BillingPage.jsx.

## Resumption

Verify PostgreSQL migration registration and exercise a fresh isolated database. Build frontend with environment file loading disabled. Verify browser draft recovery, resolve production defaults, then implement the run graph before claiming baseline readiness. Keep existing manual routes and accepted takes.

## Third checkpoint (Antigravity takeover)

- Resolved all 9 previously failing baseline tests (82/82 passing):
  - `backend/test/access.test.js`: updated to async 202 extraction job polling via `/api/projects/:id/jobs/:jobId`, verified `duplicatesMerged` count, `images`/`imageGenerationComplete` list fields, and billing-enabled `independentOnly` access rules (still blocks production/complete creation and admin routes).
  - `backend/test/asset-extraction.test.js`: aligned with current `gpt-6.1-terra` default model and prompt envelope.
  - `backend/test/migration.test.js`: built an isolated genuine v2 SQLite schema using `projectSectionSchema` instead of rewinding a v34 database.
- Verified and committed the uncommitted `claimWorkflowJob` race-condition fix across `app.js`, `video-workspace.js`, `workflow-jobs-store.js`, and `postgres/workflow-jobs-store.js`.
- Hardened admin gifted credits feature across backend and frontend:
  - Exposed `lifetimeGiftCredits` on `GET /api/admin/billing/wallets` and normalized numeric response fields on `POST /api/admin/billing/wallets/:userId/gifts`.
  - Exposed `totalCreditsGifted` separately in `GET /api/admin/billing/overview` and included `lifetimeGiftCredits` in audit before/after snapshots.
  - Marked gift transactions with `category: 'gift'` and `status: 'Gifted'` in public transaction history.
  - Added service-layer validation rejecting non-positive or >100,000 gifts (`INVALID_GIFT`).
  - Updated `BillingAdmin.jsx` with a Gifted column, overview gift metric, and "Give credits to user" selector populated from `/api/admin/users` (works even before a user opens Billing).
- P0 correctness improvements:
  - Added canonical `parseScript(source, expectedOutput)` in `backend/src/script-revisions.js` with structured diagnostics, `UNALLOCATED_TITLE_CARD` hard error detection, target runtime checks, and `sourceHash`.
  - Updated `backend/src/production-snapshot.js` to enforce `hasHardViolations` / `gradeCap` (blocking Grade A when hard violations exist) and skip text-only/overlay assets from missing-image blockers.
  - Added `dedupeAdjacentReferenceTags()` in `backend/src/video-generation.js` (preserving surrounding whitespace) and client-side dedup in `ProjectCreationTools.jsx`.
  - Added upfront credit usage disclosure in `RefinePromptModal`, `aria-invalid` inline error handling on media links, and `~` prefix on rounded `cr/s` estimates in `frontend/src/billing.jsx` while keeping exact server quotes authoritative.
- Verification: `node --test backend/test/*.test.js` passed 82/82; Vite build (`envDir: false`, `build.write: false`) passed (`VITE_BUILD_OK`). Actual generation/payment spend: **$0**.

## Next phase

Implement **P1 Durable Autonomous Production Run** backend & frontend:
- Schema + migrations (SQLite + PostgreSQL `020_production_runs.sql`): `production_runs`, `run_tasks`, `run_decisions`, `run_events`.
- Typed server-side tool registry wrapping existing services (including missing canonical asset extraction/upsert/link, base prompt/image gen, director draft/audit/lock, derivatives, storyboard table/audit/group, prompt compile, preflight/quote, and hard-blocked `submit_render` in Prepare mode).
- Deterministic DAG scheduler, approval policy engine, server-side prep cap enforcement, pause/resume/cancel, restart reconciliation, monotonic event log, and zero-spend deterministic mock provider E2E suite (E01–E20).
- Autonomous run UI panel integrated into `VideoProduction.jsx` while preserving all manual controls and accepted takes.
