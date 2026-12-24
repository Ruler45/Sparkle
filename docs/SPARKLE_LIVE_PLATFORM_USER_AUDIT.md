# Sparkle Live Platform E2E Audit — User Perspective
**24 December 2026 (IST) | Production: https://sparkle.sahin.codes/app/**

## Executive verdict
Sparkle has become a functional AI filmmaking workspace, not merely a prompt-to-video generator. The biggest remaining gap is that its production agent is a sophisticated stage assistant rather than a genuinely delegated filmmaker. The strongest features are project-scoped reusable media, transparent prepaid generation reservations, an editable director's manual, and actual video stitching. The weakest are repeated human intervention, loss of draft/output settings on refresh, poor visibility of asynchronous work, and fragmented media/production UX.

**Release recommendation:** suitable for controlled creator beta; not ready to market as autonomous script-to-finished-video. The normal owner can now use previously blocked extraction and production flows. This is a live UI audit, not proof of backend security or every payment edge case.

## Test scope and budget
- Regular user account on live production, separate from admin. Admin surfaces inspected read-only. New isolated QA project, **QA — Moonseed (Agentic)**, project 9ad64590-8683-43c4-a6e6-d7ae8e795320. Existing QA — The Last Lantern, Test, GLITCH HappyWan, shared Overgeared used for cross-checks.
- Only **two independent 5s videos**, 480p, 16:9, audio on. No new production video, no payment/top-up, no changes to admin roles/plans/pricing. Respect creator's intentionally shortened Overgeared runtime.
- Start wallet 1,553 available, 0 held; last observed 571 available after videos, assistant, asset extraction, base images, refinement and agent QA. Delta 982 credits, of which 754 independent videos and 228 other paid preparation/LLM activity. This is an observation of wallet delta, not a project-specific ledger allocation; no further rendering requested.
- Status legend: PASS = observed working; PARTIAL = works with friction or limited coverage; BLOCKED = objective not met; INSPECTED = UI only; NOT RUN = intentionally excluded.

## Coverage matrix
| Surface | Status | Evidence / limits |
|---|---|---|
| Public landing and sign-in | INSPECTED | Hero, sample affordances and model pricing; Firebase-branded Google OAuth domain, no sign-out/re-login test. |
| Project home | PASS | Create, search Moonseed, access filters; Shared with me showed Overgeared, no-match search behaved. |
| Project metadata/settings | PASS/PARTIAL | Complete/Video production types, 16:9 explicit selector, handbook, default models, output settings 480p/10s/English/audio persisted in overview. Prior video workspace defaulted 720p on reload despite 480p. |
| Script Assistant | PARTIAL | Idea generation and draft worked, saved into Script Management. Requested one concept, got three; selected The Shadow. Draft omitted causal shadow-clearance action, title allocation ambiguous. |
| Script Management | PARTIAL | Save/read, extract linked three assets as normal user; structure missed exact spoken line and misparsed 00:00–00:03. |
| Asset Center | PASS | Batch three prompts, three base images; 3/3 ready, 117 credits for images; filter, selection, generation options visible. |
| Asset Variants | PASS/PARTIAL | Prior Last Lantern and GLITCH lit/shot-matched variants generated; downstream reference selection not reliably automatic. Moonseed derivative generation not independently verified after manual lock gate. |
| Production Agent | BLOCKED as autonomous | One delegated goal did not reach render-ready; no tools for base extraction/linking/base generation per agent, manual fallback, repeated approval, draft only even after authorization. Useful revised manual (see transcript below). |
| Director Manual | PASS/PARTIAL | Persisted Draft Rev1; audit Grade A missed timing; Rev2 corrected timing/continuity after explicit targeted instruction and manually confirmed proposal. Separate lock gate. |
| Storyboard table/grouping | PASS/PARTIAL | Prior QA Last Lantern 5 shots, 15s, grouped HappyWan. Lit derivative not automatically attached. Moonseed agent-only grouping not reached. |
| Video workspace/preflight | PARTIAL | Prior Last Lantern render-ready prompt and estimate, but 480p changed to 720p after reload (1,131→2,262). No new production render. |
| Take selection/stitch/export | PASS (existing material) | GLITCH 90.159s, 854×480, stereo, MP4 downloaded, 56.4 MB. Overgeared 24s vs 30s plan intentional creative choice, not a bug. |
| Independent generation | PASS | Two real jobs completed, identical prompt and settings; 377 credits each. Actual media 854×480, ~5.04s / ~5.06s. |
| Independent media/reference picker | PASS/PARTIAL | Gallery filter, prompt detail, existing image reference, @Image 1 inserted, remove attachment, sort/search/type filters visible; upload/valid external import not exercised. |
| Independent prompt refinement | PARTIAL | Refined prompt retained constraints, but duplicate @Image 1; charged 18, no up-front estimate observed; draft/settings/reference lost on reload. |
| Credit history | PASS/PARTIAL | Both reservations and captures reconciled, no duplicate charge; ledger charge receipts and restore history visible; no fresh payment/failure test. |
| Plans, payments, FAQ | INSPECTED | One-time pack, balance, payment/history views, FAQ; no payment. |
| Analytics | PARTIAL | Existing QA showed 0 accepted seconds, no cost/sec and 0 consumed although preparation incurred charges; clarify scope; actual accepted-production metrics not independently recalculated. |
| Continuity Bible | PASS/PARTIAL | Created QA prop entry and modified it, both v1/v2 displayed. Scope selector (show default/episode override) visible. Active version, asset links, diff and influence on agent unclear. |
| Reviews | PASS/PARTIAL | Private QA storyboard review created, moved pending→changes requested. No episode/revision/assignee, threaded response or resubmission apparent. Approval route not run. |
| Quality Modes | INSPECTED | Draft / Production / Custom descriptions, retain 16:9 and 480p; informational cards, no direct actionable apply visible. |
| Project sharing | PASS/PARTIAL | Existing user-shared Overgeared visible; no new external share; permission level not sufficiently obvious. |
| Admin Billing, catalog, jobs, audit | INSPECTED | Overview environment/health/profitability; plans 6, model pricing 23, wallets, payments, jobs 100, audit log. No privileged writes or reconciliation. |
| Admin Team / Handbooks | INSPECTED | Roles User/Writer/Producer/Admin, own admin dropdown disabled; 10 visual and 9 director handbooks, add/edit controls. No role/handbook mutation. |
| Negative security, purchase, account deletion, overload, responsive/mobile | NOT RUN | Needs controlled staging/sandbox and explicit cases. Do not infer security or scalability from UI. |

## Independent Video: actual generation benchmark
Both models were tied at the lowest visible 480p per-second display (76 credits/s rounded, exact 377 for 5s).
Prompt: “5-second original cinematic anime shot: a small weathered brass lantern stands on a rain-soaked stone bridge at night. Slow smooth camera push-in as the lamp ignites amber, rain sparkling in the light. Stable composition, no text, no people. Gentle rain ambience, no music or speech.”

| Model | Requested | Actual full media | Submitted → settled | Charged |
|---|---|---|---|---:|
| Wan 3 | 5s / 480p / 16:9 | 854×480, ~5.04s | 00:10→00:11 (~1min) | 377 |
| HappyWan | 5s / 480p / 16:9 | 854×480, ~5.06s | 00:09→00:14 (~5min) | 377 |

Both playable via asset picker. Gallery initially reported temporary shorter durations (Wan 3 2.93s, HappyWan ~3.27s) before full metadata arrived; final asset picker and subsequent Wan 3 gallery confirmed ~5s. **Not truncated renders**. A user would reasonably think the clip was incomplete because no preview/loading label. First frame evidence suggests Wan 3 lantern already lit while HappyWan starts dark (matching planned ignition); not a definitive full visual/audio or model-quality ranking. More samples needed for quality selection. Price UI should display exact quote, not 76 × 5 = 380 mismatch (rounding).

### Independent usability
- Gallery and reference picker genuinely useful: search/filter/sort, existing project-generated images, preview, asset metadata and numbered references. Refine prompt produces reasonable timed directions.
- **High impact repro:** fill prompt, choose Wan 3/480p/5s, tag reference, reload. Prompt blank, model reset HappyWan, resolution reset 720p, reference lost; gallery results survive. At 720p the price is materially higher. Save drafts, versioned settings, reset only when user explicitly switches.
- Invalid link `not-a-url` correctly rejected “Enter a public HTTPS media link.” But invalid submit enabled and error persisted after closing link dialog; inline validation and local reset.
- The prompt-refinement 18-credit charge was only apparent in ledger; quote before call and show actual after. Dedup existing numbered references when refining.
- Improve gallery: full vs preview indicator, actual duration/resolution/audio, compare A/B, favorite/tag, reuse exact settings, download source, pin reference, job progress/cost/retry, responsive cards. Copy prompt clicked, remote clipboard could not prove success; test native clipboard separately rather than declare failure.

## Agent benchmark: one objective, not manual stage-driving
Goal given to agent: saved script → fully prepared render-ready 10s anime, 16:9/480p/HappyWan/English/audio, exact line “It’s me.” and title MOONSEED, 500-credit prep cap, no video or top-up; delegate minor continuity changes, canonical/derivative assets, plan, storyboard, grouping, final prompt and quote. Only ask unavoidable approvals. 
1. Initial answer asked whether to change script or proceed to Phase 1, despite delegated choice.
2. Nudged to proceed; created and audited Rev1 Draft, Grade A. It preserves line, coherent framing and credible continuity anchors. But title after 00:10 is outside target, and story logic was not corrected. It asked to lock, not continued.
3. Asked it to actually create/link canonical assets and generate base references. It explicitly said: “I don’t have an action that creates or links canonical base assets or generates their base images.” This is a capability blocker, not user error or weak prompting. It truthfully refused to pretend they existed.
4. Manual fallback: Script Management extract 3, Asset Center select all, batch generate 3 prompts, reselect and generate 3 images. Verified all Ready. This defeats autonomous goal. 
5. Resumed agent with strong explicit approval and precise desired continuity fixes. It spent multiple LLM calls and persisted a **proposed revision**, asked another confirmation. New proposal substantively fixed shadow removal before glow, 00:09–00:10 title, reduced derivative needs to one emissive prop variant and one continuity setup, kept all output constraints. It clearly documented divergence from saved script rather than silently rewrite. Good creative reasoning; poor delegated execution.
6. Reviewed and manually confirmed revision, verified Rev2 Draft. Separate Lock plan gate still required. Native lock-dialog interaction could not be confirmed in this run, and no further agent steps or render-ready artifact were verified in Moonseed. Earlier scripted stage-by-stage Last Lantern achieved render-ready manually; **not evidence of autonomous accomplishment**.
7. Credit claim unreliable: agent told us no credits spent on draft, while ledger showed actual Production Agent charges (-5/-28 and subsequent spend), and it said it could not verify remaining cap. Need server-side run accounting, not prose.
8. Chat said “Working in background… you can leave this page”; after ledger showed charges, chat stayed stale until reload, then revision visible. Background job exists, but delivery/polling state and result card not dependable.

### User feeling
I like that Sparkle asks me to review real artifacts, not just displays generic text. But when I say “take care of it,” I still become the production coordinator. It makes the tool feel more like six separate apps with a chat attached than one director who can operate every stage. For a two-minute episode, that cost of interruptions multiplies. I would rather approve my overall brief, budget, and final render once, then review the assembled creative plan when ready, not click through a chain.

## Where to polish first (user-visible)
1. **Home:** resume-last-task plus visual project cover, status timeline, percent-ready based on dependencies, next action and cost. Keep owned/shared filter; add recent/sort and stage filters. Avoid zero counts while loading.
2. **Production:** make agent the prominent main workspace; side artifact inspector, run progress with actual tasks, pause/resume/approval and cost cap; compact next step with reason and link. Keep manual controls for experts.
3. **Script:** rich reader with editable timed beats and dialogue; highlight parser warnings in context and editable correction; compare previous revisions; actual runtime vs planned clearly.
4. **Asset center:** card-first preview, identity/name/type and status, source revision, generation receipt, error/retry; grouping by canonical entity and episode; persistent selection on job completion, reuse ready asset rather than duplicate.
5. **Director and storyboard:** readable narrow-width text and structured panels, revision diff, severity/issue list instead of vague A grade; shot table and group timeline; drag reorder and split/merge with continuity warnings; highlight exact selected reference thumbnails and effective quote.
6. **Video/takes/export:** media review workspace with playback controls, actual/target duration, selected takes, reversible history, timeline and audio levels; explicit export configuration and source/stitched status, load/download full output. No forced rerender if runtime deviation intentionally accepted.
7. **Billing:** cost chips on all AI actions, before/after wallet and held credits, job links, searchable/date-filter ledger; clearer available vs reserved vs consumed; actual generation receipt. Plans are one-off packs so don't suggest recurring subscriptions without consent.
8. **Collaboration, Bible, reviews:** share role labels, view/edit permissions visible; review anchored to version/panel, response/resubmit/resolve; Bible should link canonical references and show current active version and episode override. Quality Mode cards should apply preset with preview of changed values, not just describe.
9. **Admin:** dashboard overview and audit log useful. Add job filters, error taxonomy, run/job receipt detail, explicit intervention reason with audit, margin history and alerts; prevent accidental financially sensitive changes.

## What to add (not all at once)
- Autonomous Production Run with one goal, persistent plan, scoped budget, tool receipts, pause/cancel/resume and final approval.
- Model Arena: compare two low-cost 5s alternatives side by side using same prompt and references; user chooses best, shows latency/cost and capability tags. Preserve selected output as reusable template.
- Global Media Library: searchable/pinnable cross-project authorized asset library with lineage, rights, reference relationships and dedup; project copies remain independent where needed.
- Integrated finishing: exact typography/title card/subtitle overlays, audio mixing/voice profiles, sound beds, safe trimming and export presets. Generated model text is unreliable, especially at 480p.
- Continuity-aware smart regeneration: identify affected shots across episode after asset/script change, selectively rerender only those, don't overwrite accepted takes.
- Creator onboarding / templates, example output and approximate budget, keyboard shortcuts, mobile review + job finished notifications. Advanced model selection policy based on cost and capability, no silent upgrade.
- Team workflows: share review link to specific artifact version (with existing access checks), comments/timecode, resolution/reapproval.

## Retest exit criteria
- Independent draft survives refresh/route switch, displayed quote matches billed integer, gallery full duration stable or labeled preview.
- One goal + preparation cap creates all required assets, validated manual, derived asset(s), coverage, render-ready storyboard/group/prompt/quote; no production video submitted; no more than one intentional approval in autonomous mode.
- User can resume after tab close; actual artifacts and charges agree with agent status.
- Parser returns one spoken line and correct 0–3s ranges on generated Moonseed script; title time fits 10s. 
- Existing accepted GLITCH and Overgeared artifacts unchanged; export works for accepted custom runtime.
- Run staging matrix for user roles, forbidden cross-project actions, duplicate settlement, provider timeouts, failed/refunded jobs and payment webhooks before expanding audience.
