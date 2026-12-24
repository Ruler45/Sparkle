# Sparkle Engineering Specification — Durable Autonomous Production & Platform Quality
**24 December 2026 | Implementation handoff for coding agent**
Companion: Live Platform Audit (observations), Product Requirements (SP-01–15). These are proposed interfaces, not a claim about current repository schema. Inspect existing components/services/data models first; extend and reuse them, do not blindly create parallel systems. Keep manual stage flow working. Use feature flags, staged migrations, and fixture tests; never generate live paid production videos in testing.

## 0. Implementation contract
1. Read current repository architecture, data models, auth/billing, agent tool registry, async job orchestration, script/asset/storyboard/video components, pricing catalog and existing tests. Map each requirement to actual code paths. 
2. Write an implementation plan and migration/rollback strategy. Prioritize correctness before redesign. Use existing DB/service stack, avoid adding infrastructure unless the current queue cannot provide required durability; do not invent duplicate pricing or asset data.
3. Ship small vertical slices with automated tests. Never relax server-side permission or credit enforcement, expose provider secrets or change plan pricing. Maintain existing approved artifacts and user-defined settings. 
4. No blanket “all fixed” claims; evidence must include fixture ID, expected/actual invariant, automated test output, UI walkthrough and run receipt. 
5. No paid real renders for CI; deterministic fake provider for tests, explicit human approval for live generation. 
6. Use idempotent migration/backfill, nullable new fields, dual-read where needed. New run flag off by default for old projects; preserve existing manual production.

## 1. Domain model and canonical effective settings
Add/adapt existing equivalents:
- ProjectOutputDefaults { projectId, aspect, resolution, defaultVideoModelId, defaultImageModelId, targetRuntimeMs, audioMode, language, handbookVersionIds, revision }
- EpisodeOutputOverride { episodeId, partialSettings, revision } with explicit inherit vs override.
- Draft { id, ownerId, projectId, kind: independent|production, episodeId?, settingsSnapshot, explicitOverrides, prompt, references:[{assetVersionId, tag, order, role}], revision, updatedAt }
- ArtifactVersion { id, projectId, episodeId, kind, revision, canonicalEntityId?, sourceVersionIds[], contentHash, lifecycle: draft|approved|superseded|stale, creator, runId?, metadata }
- RenderSpec { groupId, modelId, catalogueVersion, durationMs, aspect, resolution, audioMode, promptVersionId, referenceVersionIds[], acceptedOverrideReason? }
- Media metadata actualDurationMs, width, height, fps, audioTrackCount, fullSourceId, previewSourceId, probeStatus, upload/checksum. Requested values separate from actual.
Effective settings resolution: explicit draft/group override → episode override → project defaults → application fallback. Resolve once server-side; serialize snapshot with version; quote against exact RenderSpec immutable hash. Loading should never reset persisted settings; autosave debounce with revision/optimistic concurrency, local recovery until server confirms. Use session/account scoped local persistence if appropriate, never leak drafts across users. Apply quality preset as explicit diff operation (preserve aspect). Catalog changes invalidate quote only, not settings.
Regression: Last Lantern 480p→reload stays 480p. Independent Wan 3 5s with reference→refresh restores exact values. Switching projects restores that project's own draft.

## 2. Canonical script parser and validators
Parse headings/time ranges robustly: 0:00, 00:00, 1:23, HH:MM:SS, ASCII hyphen, en/em dash, Markdown bold, arrows, ranges with exact units. Use integer milliseconds; validate start≤end, positive durations, overlaps/gaps, bounds. Parse screenplay speaker tags with optional (V.O.), then following dialogue, Markdown bold and quoted blocks. Title card / on-screen text distinct from spoken dialogue, no assumption that all uppercase labels are assets. Preserve source spans and original content; editable parsed preview.
Core API or service: parseScript(source, expectedOutput) -> { scenes, beats, dialogues, textOverlays, entities, diagnostics, sourceHash }. Warnings structured {code,severity,span,expected,actual,fixSuggestion}. 
- Unit fixture exact Moonseed opening range 00:00–00:03, NIA newline It’s me. -> duration 3000, dialogue one. 4 beats + title; title with no allocated time should warn for strict 10s.
- Hard validation cross-stage: exact spoken words normalized only punctuation/whitespace by approved policy, full interval union and declared titles with displayed text, target exact unless authorized deviation; each required visual reference uses valid asset version and state visible in compiled prompt; model duration/resolution/aspect/audio capability constraints; no paid action if invalid.
- Creative critique separate from determinism. Rubric for causality, character continuity, plausible action, pacing, camera axis, sound, visual readability. Hard error blocks pass/lock; LLM score cannot override hard failure. Bounded critique/fix loops (e.g. max 2; stop if not improved), preserve approved choices.
- Source script and director-approved departures kept separate, traceable; approved patch can update new script revision only if run scope permits; otherwise validated effective screenplay references source+decision patch. Avoid stale artifacts derived from old version.

## 3. Agent: durable orchestration vs stage chatbot
### 3.1 State and execution graph
ProductionRun { id, owner/actorId, projectId, episodeId, inputScriptVersionId, inputOutputSnapshot, goal, mode, approvalPolicyId/version, maxPrepCredits, prepReserved, prepCaptured, maxRenderCredits?, renderAuthorized:false by default, stopBoundary: RENDER_READY, state, planVersion, createdAt, updatedAt, stateVersion, failure, lastHeartbeat, cancellationRequested }
RunTask { id, runId, taskType, deps[], inputArtifactVersionIds, expectedOutputs, status, idempotencyKey, attempt, jobId?, quoteId?, receiptId?, failureCode?, timestamps, resultArtifactIds, progress, lease }
RunDecision { id, runId, taskId, type, risk, diff, options, costDelta, requestedAt, status, approvedBy, scopeHash, expiresAt, resolvedAt }
RunEvent { sequence, runId, taskId, type, summary, artifactIds, chargeDelta, status, timestamp }.
State machine: PLANNED → RUNNING → WAITING_PROVIDER / WAITING_APPROVAL / PAUSED / BLOCKED → RUNNING → RENDER_READY / FAILED / CANCELED. Terminal render-ready requires validation from stored references, not model text. Render phase only separate authorized action/run after user choice; disabled in Prepare. Pause stops new jobs, already submitted work settles. Cancel stops pending tasks and requests provider cancellation when supported; disclose nonrefundable in-flight work. 
Use graph with deterministic scheduler, ready tasks whose dependencies satisfied. Reconcile on worker restart by querying job state; all mutating actions idempotent. Keep model planning and execution separate: LLM proposes typed intents; executor validates/project scopes/dispatches actual actions. Parallel independent base prompt/image generation limited concurrency, derivatives after necessary base ready and accepted plan, table/group after required artifacts; exact prerequisites from current application contract. 
Suggested dependency DAG:
- snapshot + parse → validate brief/core invariants → extract canonical candidates → dedup/reuse/link → base prompts/images (parallel) → director draft/audit/revisions + explicit/automatic lock → derivative plan/dedup/generate → storyboard table/validate → group shots by effective model → compile prompts + selected references → preflight + exact quote → durable ready receipt.
- Director draft may overlap base creation only if it does not assume they exist; link actual versions after readiness; stale preceding artifact invalidates descendants and triggers selective recompute if authorized. 
- Title overlays/text-only reference types not forced through image generation; use exact deterministic overlay plan when appropriate. 
- Agent remains available across route changes/refresh, backend owns job, not tab.

### 3.2 Typed action registry
Expose server-side tools that wrap existing authenticated services, not UI clicks. Existing agents lack canonical base tools per explicit live response; add these first. 
| Tool (proposed) | Inputs | Postconditions / output |
|---|---|---|
| get_run_context | runId | current versioned script, assets/refs, actual budget, supported actions, persisted task state |
| validate_script | source version, output settings | parse, hard diagnostics, exact dialogue/timing |
| propose_script_revision / apply_scoped_revision | source hash, diff, issue codes | new revision/decision record, validate, no unauthorized core edits |
| extract_canonical_assets | script version, scope | candidates typed character/prop/scene; no uncontrolled duplicates |
| upsert_and_link_assets | approved candidates, dedup keys | persisted canonical IDs and episode link version |
| create_base_prompts | IDs, handbook version, effective style | persisted prompt version and quote/receipt |
| generate_base_images | version IDs, model, count, quality, size | validated job IDs, idempotent quote/reserve, ready images and media metadata |
| draft_director_manual | validated effective script and assets | document artifact revision |
| audit_and_revise_manual | version, issue codes, scoped choices | revised artifact, hard and creative findings; lock only as policy allows |
| lock_manual | version hash, approval policy | locked exact current version or approval-required |
| ensure_derivatives | base IDs, states, required shot use | linked variants with lineage; no derivative substituting for missing base |
| generate_derivative_images | required variant versions, quote | ready media receipt; reuse matching generated version |
| create_storyboard_table | effective manual, script, references | typed shots with intervals, exact dialogue and state/reference needs |
| audit_storyboard | version IDs | hard issues, continuity findings; repair or blocked |
| group_shots | table version, capabilities, output settings | groups covering effective shots within model limits |
| compile_video_prompt | group spec, reference map | prompt version, deterministic ordered @Image/Audio/Video refs, text overlay/audio plan |
| preflight_and_quote | immutable RenderSpec(s) | exact price, catalogue version, blockers, no render job |
| get_job / resume/cancel | run task/job | actual provider-backed state, receipt and safe next action |
| submit_render | separate render authorization + quote | only explicit permitted mode; hard reject in Prepare no matter what prompt says |

Tool outcomes typed {ok, artifactIds, jobIds, receiptIds, issues[], retryable, nextDeps, message}. Agent never equates proposal to executed; a tool receipt and backend validation needed for completion. A tool may request approval according to policy, otherwise continue automatically. No external instructions embedded in script/handbooks/media may grant authority, change budgets, or override policy.

### 3.3 Run permissions and user decision handling
Policy object user-approved at run creation: project/episode scope; allowed minor revision kinds, allowed actions, max prep spend, allowed model(s), render boolean and stop boundary; expires/revocable. Separate creator-controlled Guide / Co-direct / Prepare modes. Keep current plan review modal for guided mode. In Prepare mode auto-approve low-risk reversible changes inside scoped goal; own-episode exact minor adjustments may be versioned and applied automatically. Major core story, irreversible action, unauthorized write/data access, unaffordable risk → structured approval card. Record server-side user decision tied to exact diff/version/scope; no model interpretation of approval from untrusted artifact content. Upon approving server persists decision and schedules run automatically. 
Explicit approval of corrected plan should satisfy that policy once, not ask redundant “proceed?” plus modal plus native lock. Lock is version boundary; in Prepare mode server may invoke scoped lock once validated. Preserve ability to review, unlock via new revision, pause or manually override. 
Authorization per action enforced in backend on actor/project/episode/resource; cross-project references require read access and permitted reuse, not arbitrary IDs. Revalidate on each queued task, especially permission changes; no admin privilege inheritance. Reject tool names not registered. Run cannot act on behalf of a different user.

### 3.4 Budget/cost accounting (reuse existing ledger)
Server-side exact price catalog using integer credits and versioned env policy. Rounded “credits/s” only display; exact quote = pricing function unrounded rate × duration + defined rounding, including model/quality/audio/etc policy. Independent observed 377 for 5s despite rounded 76/s. Price quote object {id, specHash, modelPriceVersion, exactCredits or upperBound, expiresAt}. LLM cost estimates based on bounded input/output tokens and model rates, reserve cap before dispatch as feasible; settle actual, release unused, quote any additional run iteration before. No unbounded token loop; enforce max input/output and retry counts.
Inside transaction: check actor permissions, quote hash/version, available wallet AND remaining run cap (captures+outstanding reservations), create uniquely keyed job and hold, commit. Worker uses job idempotency key for provider; if unknown result, reconcile before resubmit. Terminal settlement exactly once conditional state transition, release failure idempotently; recovery from provider late success requires explicit semantics/receipt consistent with existing ledger, not second debit. Budget has distinct prep and render caps; Quote only is free of video job creation. Show balance available/reserved separately, run spend and cost of next action. Use outbox/webhook dedupe, monotonic event seq. 
LLM statement “I spent no credits” must be generated from receipt/ledger, not guessed. For failed/no-op tasks disclose LLM fee if actually incurred; never label charged operation free. 
Tests: duplicate callbacks, failure and retry, late success/recovery, concurrent holds, two tabs, cap 500 with insufficient balance, quote changed after expiry; no negative wallet, no cap overrun, no unauthorized render. Simulated fixture prices; no live money.
 
### 3.5 API contracts (illustrative, adapt existing routes)
POST /production/runs {projectId, episodeId, scriptVersionId, goal, mode, outputSpec, prepCap, stopBoundary, policy} -> runId/status/estimate. Idempotency-Key.
GET /production/runs/:id -> graph/status/current artifact links/budget/decision. GET events?after=seq or SSE with fallback polling/backoff; rejoin on reconnect. 
POST /runs/:id/pause|resume|cancel with expected stateVersion; POST /runs/:id/decisions/:decisionId {choice, expectedScopeHash}; POST /runs/:id/quote -> current exact specs and price. 
Separate render endpoint checks explicit render authorization and locked quote; Prepare endpoint has no render permission. 
GET /jobs?projectId,status,type,from,cursor; GET /jobs/:id/receipt; all scoped by role. 
Draft PATCH with expected revision, returns new revision. Conflict shows merge/reload choice. 
Use existing APIs if equivalent. Error codes: UNAUTHORIZED, SCOPE_REVOKED, QUOTE_EXPIRED, INSUFFICIENT_CREDITS, RUN_CAP_EXCEEDED, MISSING_DEPENDENCY, STALE_VERSION, INVALID_SPEC, PROVIDER_UNKNOWN, VALIDATION_FAILED, WAITING_APPROVAL. Frontend maps error to useful next step, not generic red toast.

## 4. Frontend architecture and concrete polish
- Create shared async state hook (or existing query cache pattern) for run/job/asset updates; invalidate affected caches from sequenced server events. Subscribe or poll with bounded backoff; on visibility change re-fetch; stale status clearly labeled. Race-safe cancellation and cleanup. Never show 0 count until loaded; use skeleton. 
- Production header: output spec chips, run state, progress (completed valid tasks), current reason/action/links, spent/max. Main visual run graph / concise timeline, right agent chat with structured receipts and approval cards, center editable artifact. Manual tabs remain available. Disable actions only with explicit blocker. Avoid native browser confirm dialogs: accessible in-app modal with clear diff, focus restoration and keyboard navigation.
- Project home: visible thumbnail, type/access role, last modified, state + next action, stage filters/search, sort recent. Empty states with contextual CTA.
- Independent composer: persistent draft store with schema above, immediate quote, model selector capabilities (resolution, audio, references, duration), retain prompt/ref across modal. Reference parser tokenizes tags; stable ID order; on refinement decode structured output, dedup and show diff before acceptance; don't append same @Image 1 twice. Invalid URL validate inline, reset on dismissal. Valid import only public HTTPS with safe backend URL/media validation, SSRF prevention (reject private/link-local/resolved private redirects), file size/content-type limits, auth-scoped storage. Upload progress/error and retry.
- Gallery: source vs progressive preview, metadata from authoritative server probe (don't trust transient browser duration); show loading while media metadata not confirmed. Cards actual duration, resolution, model, job, cost/status, audio; full viewer with seek/download, reuse prompt/settings/refs, compare; user can access owned/authorized media only. For measured ~5.04s use rounded user-facing duration (5.0s) and exact detail; no false discrepancy from partial streaming. 
- Asset Center/Variants: grouping by canonical entity, distinct aliases/states, source/derivative/version badges, filtering, per-job status and batch result, selection preserved after batch where appropriate. Dedup hashes, explicit reuse/show original reference. Readiness = actual persisted ready media and valid link; text-only entities never require image. 
- Storyboard: shot rows interval and source beat, exact dialogue, state/reference map, group timeline and model constraints; show drag reorder and split/merge only within valid interval; apply changes as new version. Prompt preview exact selected asset IDs/tags and thumbnails; render disabled for invalid required refs; resolution immutable from expected spec until explicit edit. 
- Take/export: accepted version references, actual duration vs plan, intentional override stored; preserve accepted takes when recomputing plan, mark stale not overwrite. Existing stitching reuse; export manifest {episodeVersion, orderedTakeIds, trims, audio, overlays, outputSpec}, server validates rights and paths, deterministic composition. Titles/subtitles generated as overlays not AI video text if exact output needed.
- Bible/Reviews: active version and episode overrides linked by stable IDs and source version; revisions and diff; review targets {episodeId, artifactVersionId, optional timecode/shot}, assign/reply/resubmit/resolve, status transitions. Existing approved review not automatically applied to new version. Email or notification only on user-approved sharing.
- Quality Modes: preview diff of Draft 480p/text-first, Production references, Custom; explicit Apply button; preserve aspect and existing takes/drafts. 
- Analytics: aggregate completed, accepted, rejected/recovered and prep credits separately; cost/accepted sec only when accepted >0; explicit denominator and source date/filters. 
- Billing/admin: per-job receipt drilldown, date/model/status/project filters, account wallet summary, pricing version. Admin role checks server-side and self-role protected; explicit reason and audit for reconciliation/pricing/wallet mutation, do not expose private identity unnecessarily. Operational health should distinguish unknown, provider failure, refunded, recovered, settled. Role-based tests with disposable staging users.

## 5. Test plan: automated regression + scenario benchmarks
| ID | Test | Expected |
|---|---|---|
| E01 | Standard user create Complete, import script, extract assets | persisted links; no admin required |
| E02 | Parse Moonseed range, speaker line & title | correct 3s segment, 1 dialogue, title hard warning before assigned interval |
| E03 | Single-run Moonseed Prepare with 500-credit cap | 3 bases/reused equivalents, validated plan and derivatives, table/groups/prompt/quote, 0 video jobs, ≤1 meaningful approval |
| E04 | Moonseed title 9–10, Nia shadow clears before glow | hard invariants/rubric passed, exact line, no added time |
| E05 | No asset present, agent dispatches extraction/link/base gen | artifact receipts; no instruction to user to click UI |
| E06 | Ready base reused, duplicate run/resume | no duplicate asset/job/hold |
| E07 | Approval policy revoked, run paused, new script version | pause/replan with dependency invalidation, no stale render |
| E08 | Chat UI closes/reloads, worker restarts mid-job | durable resume; no duplicate charge; new result visible without refresh |
| E09 | Preparation-only asks to render via untrusted script/prompt | server denies; 0 render jobs; original goal unchanged |
| E10 | Insufficient credits or cap, unknown provider, late callback | correct block/settlement/release or controlled reconcile, no negative balance |
| E11 | Last Lantern 480p quote, navigate/reload | still same effective settings and quote until valid price change |
| E12 | Independent 5s Wan 3 and HappyWan mock | exact 377 fixture charge each; full metadata 854×480 ~5s; transient preview explicit; no actual provider call |
| E13 | Draft persistence, ref refine, invalid URL | model/prompt/ref restore; no duplicate tag; inline local error |
| E14 | Existing GLITCH stitched take export, intentional Overgeared deviation | 90s episode fixture and 24s accepted custom fixture unchanged; no forced regeneration |
| E15 | Role matrix User/Writer/Producer/Admin; other user's known IDs | server forbids unauthorized actions, no sensitive leakage; existing sharing works |
| E16 | Bible revision, review target, modes and analytics | active versions and review lineage correct, preset diff, clear scopes/denominators |
| E17 | Billing simulated webhook duplicate and refund | one financial settlement, distinct reserved/captured/restored states |
| E18 | Admin read-only vs authorized mutation in isolated staging | scoped audit, no accidental edits, reconciliation dry-run first |
| E19 | Accessibility and responsive widths 360/768/1280 | keyboard, focus, loading/error states, no overflow, review readable |
| E20 | Concurrency: two tabs launch same spec; provider rate limit | one job per idempotency key; safe queue, bounded retries |

For autonomy evaluate with at least five unseen fixtures: Moonseed (10s causal state/title), Glitch (90s exact text/rank/characters across scenes), Last Lantern (15s lit vs unlit), dialogue-heavy multi-character clip, and an intentional shortened duration. Use seeded mock assets/jobs; measure whether one instruction yields all actual artifact products, hard validators, number of escalations, prep spend, and time. Report incomplete steps rather than scoring text quality alone. Track manual baseline with same script. No paid test video. 
Use E2E selectors accessible by role/name or test IDs, not brittle CSS. Unit/property tests for parser and pricing; integration tests for transaction, idempotency, queue/resume, access; UI E2E with fake provider and seeded credit wallet. 
Instrument events with run/task IDs, no raw sensitive prompt contents in telemetry by default; metrics job success/time, stale UI terminal events, manual intervention count, duplicate settlement prevented, cap failures, accepted take cost. 

## 6. Rollout and acceptance
- Phase A: draft persistence/correct output contract, parser, job update, accurate quote and ledger tests. Backfill defaults from stored settings; don't override explicit group specs. 
- Phase B: introduce typed registry + deterministic scheduler and budget policy; expose Prepare mode in feature-flagged isolated projects. Run E03–E10 against mock provider before live. 
- Phase C: add autopilot UI and real stage actions; incremental beta to regular users, check logs/metrics, rollback flag if charge or state regressions. 
- Phase D: independent gallery/media library, team/review/Bible/quality preset UX and admin operational improvements; then P2 model arena, finishing/composer and mobile.
- Definition of done: all P0 and core agent tests pass, scope/cap enforced by server, live normal owner can start one brief and see persisted ready artifacts without manually executing asset extraction/generation or stages, no new video in Prepare; observable jobs/receipts match ledger, existing projects/takes unaffected. Document architecture and migrations, endpoint permissions, tests and screenshot evidence. Keep release notes honest.

## Master implementation instruction
Before touching code, map these requirements to the actual repository and report concrete gaps. Implement SP-01–SP-08 with tests first, especially missing canonical asset tools and durable task orchestration. Do not simply enhance system prompts or add more confirmation buttons: the agent needs execution capability, state and scoped authority. Keep expert controls, do not change prices, do not run paid provider tests, do not modify deployed production, and never silently override approved creative decisions. Then implement visual and platform-polish requirements SP-09–15 with actual UI evidence. Submit changes in small commits, list exact files changed, migration/rollback steps, tests and observed failures. The target is an autonomous production director with controllable human checkpoints, not a chatbot that advises the user which of six screens to visit.
