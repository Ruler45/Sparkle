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

## Second checkpoint

- Fixed first production prompt generation copying 720p from the empty panel. The planner and saved draft now use the same effective settings. In the normal workspace endpoint fixture, the original 720p default and explicit 1080p override remain covered, and a fresh panel retains the changed project default of 480p after a batch prompt and reload.
- Registered migration 019 in backend/src/postgres/migrate.js. Added backend/src/video-workspace.js and backend/test/video-workspace.test.js to the changed files.
- `node --test backend/test/video-workspace.test.js backend/test/postgres-migrate.test.js` passed 11/11. First fixture revision produced 10/11 because it changed the original 720p scenario. Kept that case and added a separate settings change before batch generation.
- Frontend Vite build with `envDir:false` and `build.write:false` succeeded. No deployment. PostgreSQL executables were unavailable on PATH and no standard Windows PostgreSQL installation was found. Migration registration test uses a query spy.
