# Sparkle Product Requirements — Autonomous Studio & Platform Polish
**24 December 2026 | Owner: Product | Based on live UI QA, not source-code inspection**

## Product direction
Sparkle should be the operating system for AI filmmaking: creators communicate a story, constraints, and budget, then the production director carries work through to a reviewable, coherent episode. It should retain its expert stage-by-stage workflow, not force the user into it. Quality is not simply the generation model; it is consistency, predictable cost, fewer interruptions, reliability, and control.

### Personas and jobs to be done
- Solo creator: paste a screenplay and leave the production workspace; return to a complete, coherent preparation and an accurate render estimate.
- Director/power user: inspect each artifact, override shot composition or asset version, deliberately accept shorter takes, selectively regenerate without losing prior decisions.
- Independent clip creator: create/compare/reuse clips with reliable drafts and transparent credit costs.
- Producer/team member: scope access, review exact artifact revisions, understand run progress and spending.
- Admin: operate pricing/credits/jobs safely, trace costs and recover failed work without exposing sensitive data.

## North star and outcome metrics
| Metric | Definition | Suggested beta target (not current measured result) |
|---|---|---|
| One-brief readiness | % eligible runs meeting render-ready artifact contract without additional instruction | ≥90% of benchmark fixtures |
| Intervention count | Unnecessary user prompts plus manual prerequisite/gate actions, excluding initial brief and final render approval | Median 0, p90 ≤1 |
| Time to review-ready | Wall-clock from accepted brief to validated artifacts, excluding intentional approval wait | Track p50/p95; improve vs manual baseline |
| Spend adherence | Total run commitments and captures ≤ authorized prep cap; unauthorized renders | 100%; zero unauthorized render jobs |
| Artifact fidelity | Exact dialogue, title, target runtime, aspect, settings, reference dependencies | 100% required invariants; creative issues separately measured |
| Trust | Agent success descriptions backed by persisted artifacts; quote/settlement agreement | 100% of successful operations |
| Recovery | Restart/reload of interrupted run or draft restores durable work without double charge | 100% synthetic cases |
| User quality | Accepted take rate, prompt-to-accepted shot time and cost per accepted second | baseline first; no forced runtime match |

## Prioritized requirements (follow-up, not a replacement for earlier P0/P1/P2 docs)
### P0 — protect correctness, budget and data
**SP-01 Output contract & draft persistence**
- Every project, episode and independent draft must preserve exact effective model, aspect, resolution, duration, audio, prompt and references after reload or navigation. Explicit default inheritance vs override; changing global defaults must not retroactively alter existing draft/take. 
- Acceptance: repeat Last Lantern 480p quote 1,131; after reload remains 480p/1,131 unless catalog changed or user explicitly edits. Independently create Wan 3 5s with @Image 1, refresh, every setting restored. Show stale price as requiring requote, not silently change.  
**SP-02 Spend integrity**
- Display exact upfront price or bounded estimate for every paid generation and AI action. Reserve per idempotent job; reconcile actual once; refund unrecoverable failure, never double charge retry/recovered take. Separate caps for prep and rendering.
- Acceptance: two existing 377-credit independent cases retained; no additional video jobs for test. Budget fixture cap 500, preparation cannot reserve/capture beyond cap. Quoting never renders. Topup never initiated by agent. If provider quote changes, show delta and require approval if over cap. Ledger drilldown links actual project/run/job, reserve, capture, release.
**SP-03 Effective job state**
- Asynchronous progress from backend; updates without refreshing, rejoin after unload. Clearly distinguish draft, proposal, queued, rendering, ready, fail/restored, canceled, needs approval, unknown.
- Acceptance: refresh/offline/reconnect and two tabs; same job shown everywhere, completed result appears within 10s of backend terminal state, not stuck; no duplicates.
**SP-04 Script parsing, validation and references**
- Correct parse of time ranges, screenplay dialogue and title cards; editable preview. Validation of exact line, coverage, overlap/gaps, title and output constraints. Don't replace original user-authored script without explicit revision policy; record source vs accepted creative revisions.
- Acceptance: Moonseed 00:00–00:03 etc, 1 line “It’s me.” 9–10 MOONSEED accepted, grade cannot be A with unresolved hard violations. Link state-specific derivatives to shots and final prompt; text-only assets should not create bogus missing image blockers.
- Planned vs accepted runtime may differ by creator choice. Show deliberate deviations rather than forcing the Overgeared 24s back to 30s.

### P1 — flagship autonomous director (highest product differentiation)
**SP-05 Delegated run (Prepare automatically)** 
- One screen: choose script/brief, format, creative constraints, spend cap, autonomy mode, explicit stop boundary. Agent plans and executes through render-ready while the user is away. It must use real project actions, not only recommend them. Allow manual mode unchanged.
- Autonomy modes: Guide (existing step approvals); Co-direct (approve major creative artifact checkpoints); Autopilot Prepare (minor reversible choices within scope, no video); Autopilot Render (separate explicit budget and consent, only release after opt-in). Separate output settings from autonomy mode.
- Must support canonical asset extraction/link/upsert, base prompt/image generation, derivative analysis/creation/generation, director draft/revision/audit/lock, storyboard table/audit/grouping, final prompt & exact quote. All constrained by permission and budget. Missing capability results in specific blocked status. 
- At each step, check existing actual stored data, reuse ready version when matching. Parallel independent branches, wait for dependent artifacts, validate and retry boundedly. New input after run starts creates a new revision or explicitly pauses/replans. 
- Acceptance: one initial Moonseed prompt, no stage instructions, no manual base-asset creation, no redundant “proceed” questions. Correct minor continuity, 3 linked ready bases or reusable alternatives, emissive prop state ready, locked/audited plan, storyboard coverage + group, full prompt with references and exact quote. Requires zero video generation when in Prepare mode. Stop if cap insufficient and show exact deficit/action. 
**SP-06 Human approval as policy rather than interruptions**
- Approve run scope once, revocable/capped. Ask only when permission, story ambiguity/core change, cap, irreversible edits, or final rendering creates risk. Review one artifact diff at meaningful checkpoint for Co-direct. Preserve manual approval ability.
- Acceptance: explicit user statement authorizing minor changes resolves reversible revisions and plan lock within scope; hard core-story change yields one compact approval card with alternatives/cost. After approval run auto-resumes, without “continue?”.
**SP-07 Durable progress and receipts**
- Replace just “Working in background” with live action log: stage, tasks complete/failed, artifact links, prepared cost, held credits, cap remaining, estimate, pending question. Pause/resume/cancel; tell user why blocked.
- Acceptance: agent cannot claim work absent stored receipt. Display actual token/image charges rather than “spent no credits.” On returning to tab, shows correct current next step.
**SP-08 Real creative quality**
- Separate hard deterministic validation from LLM creative critique; repair loop with bounded iterations and concise issue list. Agent notices causal breaks, shot continuity, audio timing, exact words/text readability, aspect/format and model constraints.
- Acceptance: Moonseed fails before shadow clearance and title duration are addressed; after accepted fixes, exact line and timing pass. GLITCH text overlay requirements and lighting state handled. “Grade A” only if no hard issues; uncertainties explicitly labeled.

### P1 — user-visible polish
**SP-09 Unified workspace and job center:** project cards with thumbnail, status, next action, last update, estimated cost; global job center with filters, receipt, retry/restore/resume; async skeleton rather than 0 counts. One persistent agent panel plus artifact panel with collapsing/keyboard support. 
**SP-10 Independent clip experience:** persist drafts, ability to duplicate with original settings, download/preview full media vs loading preview, clear actual metadata, prompt/ref consistency, visible price chip, compare selected clips, dedicated detail view. Refined prompt preserves references without duplication; invalid media link feedback inline and clears when closed.
**SP-11 Asset experience:** consistent grid/table, project vs global media, identity/state and versions, batch status with result summary, no duplicated derivatives. User can explicitly choose state or use best matching; show reference thumbnails in final prompt, effective model constraints.
**SP-12 Storyboard/take review and finishing:** visual timeline, inline editable shots, exact title/subtitle/graphics and audio tracks (not relying on generated typography), accepted take selector, actual/target durations and intentional overrides; render only selected; stitched source and exported version history. Respect accepted decisions and never regenerate automatically unless approved.
**SP-13 Collaboration:** role visible next to owner/shared, scoped permission enforcement; reviews attached to episode and revision, assignee, comments with timecodes, resubmit/resolve. Continuity Bible links canonical assets, active revision, show/episode override, agent reads. 
**SP-14 Quality Modes:** turn informational three cards into real presets with preview, price/quality tradeoffs and effective setting changes; preserve project aspect, override conscious. Draft text-first vs image-assisted, custom per-group, can restore prior values.
**SP-15 Analytics and billing:** separate accepted production seconds, generated/rejected seconds and prep credits, cost per accepted sec, run-level breakdown and filters; no ambiguity from 0 when preparation consumed credits. Admin filter/drilldown by job status, price version, settlement, provider costs, reconciliation audit; no mutating operations without designated admin.

## P2 — new capabilities after reliability
| Capability | User value | MVP / acceptance |
|---|---|---|
| Model Arena | Choose by actual output, cost and latency | Select 2 models, budget quote, use same 5s prompt/ref, comparable playback, explicit submit, choose winner. No hidden extra generation. |
| Shared global media library | Reuse assets, reduce cost | Search, favorite/tag/import with project authorization, exact source version, copy vs link, dedup; references remained visible across workflow. |
| Agent model routing | Best model under constraints | Show rationale and alternatives, exact capability compatibility, cost ceilings, confirm upgrades; never silently change 480p. |
| Smart selective refresh | Preserve accepted work and reduce rerenders | Dependency graph identifies stale affected shots only, compare diff, create new takes, retain old. |
| Finishing composer | Better titles/dialogue/music | Deterministic overlay/typography, audio tracks, fade/trims, safe preview and export, 480p readability checks. |
| Creative templates & onboarding | Lower time to first value | Example short film, clear script templates, 16:9/9:16 presets and budget estimate; starter template without paid generation. |
| Mobile review / notifications | Get back to work, wait less | Job complete/failure/action needed notifications; read/review/pause on mobile; preference + quiet hours. |
| Workspace search and version history | Find an episode, asset, or take fast | Search by name/tag/shot/episode; permission filtered results; explicit version compare. |

## Proposed release sequence
**Sprint 1:** P0 regression tests, output/draft persistence, cost and job state, parser fixes (ship independently with migration). 
**Sprint 2:** production run data/state, action registry for missing base extraction/linking/images, policy and cap enforcement; pilot Prepare mode end-to-end with synthetic/no-render provider.
**Sprint 3:** derivative→storyboard→prompt actions and validator, durable resume, approval policy, run progress UI. Beta behind project flag, measure single-brief benchmark; no auto-render by default.
**Sprint 4:** visual polish of independent, media and project workspace; review/Bible/modes/analytics real workflows. 
**Later:** model arena, media library, finishing, selective regeneration and mobile. Gate on readiness reliability and unit economics, not feature count.

## Design brief (concrete)
- A project header shows ep, output contract (16:9 • 480p • 10s • HappyWan), prep spend/remaining cap and next action, not just generic tabs.
- Wide screen: left narrow project nav, center run/stage artifact, right resizable agent/run panel; hide advanced settings in drawers; consistent button hierarchy and one primary CTA. Mobile stacks and keeps review/job controls reachable.
- Stage checklist: green complete from actual artifacts, amber waiting/needs input, gray future, red blocked with fix. Loading skeleton, not giant banner or placeholder count of zero.
- Agent message cards: concise outcome, actual artifacts produced (link), cost receipt, validation, next action or pause. No prose self-report as proof.
- Review modal: inline diff, timing grid, issue counts, approve existing plan or fix highlighted item; keep exact revision and current stage clear.
- Generation cards: poster, full-source badge, actual duration/resolution, model, cost, status, menu (reuse / compare / download). Draft panel sticky, quote updates before submit.

## Non-goals
Do not rebuild from scratch, remove expert manual workflow, force every episode to target runtime, change user creative choices, enable production rendering without explicit mode/cap, expand team access, or add more paid test renders. Source implementation must be validated against existing schema and services; this PRD proposes requirements rather than claiming missing backend internals. 
