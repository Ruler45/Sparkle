# Sparkle overnight progress

Branch `new_changes`. Actual generation and payment spend: **$0**. No remote Git, AWS, live DB, or real payment operations performed.

| Requirement | Status | Evidence / remaining work |
|---|---|---|
| Baseline regression failures (9) | **Done & verified** | Resolved in `access.test.js`, `asset-extraction.test.js`, `migration.test.js`. Full suite now **86/86 passing**. |
| Script timing, dialogue & title parser (SP-04) | **Done & verified** | `parseScript()` in `backend/src/script-revisions.js` returns structured diagnostics, `UNALLOCATED_TITLE_CARD` hard errors, `sourceHash`, and beat-allocated title support. `production-snapshot.js` enforces `hasHardViolations` / `gradeCap: 'C'` and skips text-only assets from missing-image blockers. |
| Independent draft, link & refine UX (SP-01, SP-10) | **Done & verified (build + unit)** | Scoped `sessionStorage` draft persistence, inline `aria-invalid` URL validation, adjacent `@Image/@Video/@Audio` tag dedup (backend + frontend, preserving unrelated whitespace), upfront credit usage note in `RefinePromptModal`, `~` prefix on rounded `cr/s` rates. Live browser walkthrough pending. |
| Production settings, durable jobs & ledger correctness (SP-01–SP-03) | **Done & verified (mocked)** | Atomic `claimWorkflowJob` guard prevents queued-job cancel race in both SQLite and PostgreSQL. Production workspace defaults/overrides tested (11/11). Live Postgres execution pending (no local Postgres binary installed). |
| Admin gifted credits (security, idempotency, UI) | **Done & verified (fixture + API)** | Admin-only `POST /api/admin/billing/wallets/:userId/gifts`, 1–100,000 positive integer validation at route + service + store layers, explicit confirmation, atomic idempotency with 409 conflict guard, immutable ledger (`reference_type='admin_gift'`, `category='gift'`, `status='Gifted'`), `lifetimeGiftCredits` exposed on wallets/overview/audit/UI, user selector from `/api/admin/users`. PG migration 019 registered & verified via query spy. |
| Autonomous production run & typed tools (SP-05–SP-08) | **Done & verified (mocked E2E)** | SQLite migration 35 + PG migration `020_production_runs.sql`, `production-run-store.js`, `postgres/production-run-store.js`, `production-run-engine.js`, `production-run-routes.js`, `AutonomousRunPanel.jsx` integrated into `VideoProduction.jsx`. Verified Moonseed single-brief `RENDER_READY` with real extraction/upsert/linking, base prompts/images, director draft/audit/lock, derivatives, storyboard table/audit/build/group, compiled prompts, exact quote receipt, **0 video jobs submitted**, asset reuse, missing-capability `BLOCKED`, prep-cap `RUN_CAP_EXCEEDED`, Co-direct `WAITING_APPROVAL` + `scopeHash` + auto-resume, policy revocation, restart recovery, and prompt-injection `submit-render` denial (403). |
| Quality Modes preset apply (SP-14) | **Done & verified (build)** | `ProjectStudioPanels.jsx` adds explicit **Apply** buttons wired to `PATCH /api/projects/:id/output-settings` with resolution diff preview and aspect-ratio preservation. |
| P2 differentiators & templates | **Done & verified (API E2E)** | `backend/src/studio-extensions.js`: starter templates, permission-scoped `/api/search`, transparent model routing (`neverAutoUpgradeResolution: true`), Model Arena side-by-side quote comparison (0 jobs), staleness graph preserving accepted takes. |
| Competitor research & gap closure | **Done & verified (API E2E)** | Researched public LTX Studio, Runway Workflows/Storyboard Creator, Higgsfield Supercomputer/Soul ID, and Kling Canvas workflows. Closed 3 gaps: permission-scoped `/api/media-library`, deterministic finishing `/export-manifest` (exact title cards instead of 480p AI text), and zero-credit `/preflight-summary`. |

## Verification

- `node --test backend/test/*.test.js` -> **86 pass, 0 fail, 0 skipped** (`5078ms`).
- Frontend Vite build (`envDir: false`, `build.write: false`) -> **VITE_BUILD_OK**.
- Local checkpoints on `new_changes`: `eb24bbb` (Codex), `68ddf49` (P0 + gift credits + 82/82 tests), final commit to follow.

## Known environment limitations (honest)

- PostgreSQL binaries (`psql`, `postgres`, `pg_ctl`) and Docker are not installed on this Windows host, so PostgreSQL migrations 019 and 020 were verified via SQL review + migration-registration query spy tests, not executed against a live Postgres server.
- No live browser E2E automation or paid provider generation was run (per $0 default / no live services rule).
- Existing manual stage routes and accepted takes were preserved untouched.

## Deliverables

- `docs/SPARKLE_OVERNIGHT_TECHNICAL_REPORT.md`
- `docs/SPARKLE_OVERNIGHT_USER_SUMMARY.md`
