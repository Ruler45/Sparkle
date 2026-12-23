# Sparkle Implementation Status

Last updated: 2026-12-23
Specification: [SPARKLE_IMPLEMENTATION_SPEC.md](../SPARKLE_IMPLEMENTATION_SPEC.md)
Master prompt: [SPARKLE_CODING_AGENT_PROMPT.md](../SPARKLE_CODING_AGENT_PROMPT.md)

## Baseline (before P0 changes)
- HEAD commit: `cba86f4` ("Role blocker lifted") — already includes the earlier fix replacing stale `!workspaceRoles.has(user.role)` checks with `canAccessProjectType` + `canEditProject`.
- Baseline `node --test backend/test/*.test.js` failures (pre-existing drift, unrelated to current changes):
  - `backend/test/access.test.js` (expecting pre-billing `user` 403 and pre-`images` asset shape)
  - `backend/test/asset-extraction.test.js` (hardcoded `gpt-6.2-sol` vs current default `gpt-6.1-terra`)
  - `backend/test/migration.test.js:77` (`no such table: main.project_scripts`)
- All other existing backend test files pass.

## Milestone 1 — P0 (release blockers)

| ID | Requirement | Status | Files | Tests / Evidence |
|---|---|---|---|---|
| SPK-001 | Authorization across all routes, async jobs, owner/collaborator/viewer/unrelated/admin, revocation mid-job, cross-tenant denial | Done (local mocked; staging smoke pending) | `backend/src/project-access.js`, `backend/src/app.js`, `backend/src/store.js`, `backend/src/postgres/asset-store.js`, `backend/src/postgres/planning-store.js`, `backend/src/video-generation.js` | `backend/test/paid-user-workflow.test.js` (3/3), `backend/test/p0-stability.test.js` (SPK-001) |
| SPK-002 | Durable queued jobs, per-item status, refresh recovery, idempotent extraction/submission, safe cancellation & retries | Done (local mocked; staging smoke pending) | `backend/src/workflow-jobs-store.js`, `backend/src/postgres/workflow-jobs-store.js`, `backend/src/postgres/migrations/015_p0_workflow_jobs.sql`, `backend/src/store.js` (m31), `backend/src/app.js`, `frontend/src/AssetExtractionMonitor.jsx` | `backend/test/p0-stability.test.js` (SPK-002: triple-click idempotency, `/jobs?active=1` recovery, repeat extraction 0 duplicates, cancel, restart recovery) |
| SPK-003 | Canonical editable ProjectOutputContract (aspect, runtime, model, resolution, language, audio), legacy migration, server preflight, media conformance check | Done (local mocked; staging smoke pending) | `backend/src/output-contract.js`, `backend/src/postgres/migrations/016_p0_output_contract.sql`, `backend/src/store.js` (m32), `backend/src/postgres/core-store.js`, `backend/src/video-workspace-store.js`, `backend/src/postgres/video-store.js`, `backend/src/video-workspace.js`, `backend/src/video-generation.js`, `frontend/src/Workspace.jsx`, `frontend/src/VideoWorkspace.jsx` | `backend/test/p0-stability.test.js` (SPK-003: GLITCH 16:9/480p/HappyWan/90s, stale revision 409, 9:16 mismatch blocked free, media conformance check) + `vite build` |
| SPK-004 | Quote parameter/aspect/revision binding, quote single-use guard, atomic reserve/capture/release, free preflight failure, batch quote clarity | Done (local mocked; staging smoke pending) | `backend/src/billing/pricing-engine.js`, `backend/src/billing/store.js`, `backend/src/video-workspace.js`, `frontend/src/VideoWorkspace.jsx` | `backend/test/billing.test.js`, `backend/test/p0-stability.test.js` (`QUOTE_PARAMETERS_MISMATCH`, `QUOTE_ALREADY_USED`, free preflight failure) |

## Milestone 2 — P1 (backend, deterministic tests & core UI panels complete)

| ID | Requirement | Status | Files | Tests / Evidence |
|---|---|---|---|---|
| SPK-101 | Script-first onboarding and immutable revisions | Done (backend + beat strip & revisions modal) | `backend/src/script-revisions.js`, `backend/src/postgres/migrations/017_p1_revisions_and_edits.sql`, `backend/src/store.js` (m33), `backend/src/postgres/planning-store.js`, `backend/src/app.js`, `frontend/src/ScriptManagement.jsx` | `backend/test/p1-production.test.js` (SPK-101) + `vite build` |
| SPK-102 | Canonical asset inventory and typed visual strategies | Done (dedup, layout classifier, single-view override) | `backend/src/asset-canonical.js`, `backend/src/asset-image-views.js`, `backend/src/asset-visual-manual.js`, `backend/src/asset-store.js`, `backend/src/postgres/asset-store.js`, `backend/src/app.js` | `backend/test/p1-production.test.js` (SPK-102) |
| SPK-103 | Stage-aware agent, creative plan and continuity | Done (server snapshot, deterministic audits, next-action bar) | `backend/src/production-snapshot.js`, `backend/src/app.js`, `frontend/src/VideoProduction.jsx` | `backend/test/p1-production.test.js` (SPK-103) + `vite build` |
| SPK-104 | Storyboard, grouping, compilation and render | Done (integer-ms validator, group validation & inline notices) | `backend/src/group-compiler.js`, `backend/src/video-workspace.js`, `frontend/src/VideoWorkspace.jsx` | `backend/test/p1-production.test.js` (SPK-104) + `vite build` |
| SPK-105 | Editing, exact text, audio and complete export | Done (backend edit API, FFmpeg overlays, real 90s MP4 fixture test) | `backend/src/episode-editor.js`, `backend/src/postgres/migrations/017_p1_revisions_and_edits.sql`, `backend/src/store.js` (m33), `backend/src/postgres/planning-store.js`, `backend/src/video-workspace.js` | `backend/test/p1-production.test.js` (SPK-105) |

## Milestone 3 — P2 (backend, tests & UI studio panels complete)

| ID | Requirement | Status | Files | Tests / Evidence |
|---|---|---|---|---|
| SPK-201 | Show continuity bible | Done (backend + Continuity Bible UI tab) | `backend/src/p2-features.js`, `backend/src/postgres/migrations/018_p2_bible_reviews.sql`, `backend/src/store.js`, `backend/src/postgres/planning-store.js`, `backend/src/app.js`, `frontend/src/ProjectStudioPanels.jsx`, `frontend/src/Workspace.jsx` | `backend/test/p2-differentiation.test.js` + `vite build` |
| SPK-202 | Collaborative review approvals | Done (backend + Reviews UI tab) | `backend/src/p2-features.js`, `backend/src/postgres/migrations/018_p2_bible_reviews.sql`, `backend/src/store.js`, `backend/src/postgres/planning-store.js`, `backend/src/app.js`, `frontend/src/ProjectStudioPanels.jsx`, `frontend/src/Workspace.jsx` | `backend/test/p2-differentiation.test.js` + `vite build` |
| SPK-203 | Draft / Production / Custom quality modes | Done (API + Quality Modes UI tab) | `backend/src/p2-features.js`, `backend/src/app.js`, `frontend/src/ProjectStudioPanels.jsx`, `frontend/src/Workspace.jsx` | `backend/test/p2-differentiation.test.js` + `vite build` |
| SPK-204 | Production analytics dashboard | Done (API + Analytics UI tab; `N/A` cost/sec when 0 accepted) | `backend/src/p2-features.js`, `backend/src/app.js`, `frontend/src/ProjectStudioPanels.jsx`, `frontend/src/Workspace.jsx` | `backend/test/p2-differentiation.test.js` + `vite build` |
