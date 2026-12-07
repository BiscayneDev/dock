# Plan: Agentic-Engineering Field Signals (Van Horn Post) → Dock, Inference & Dinghy

**Date:** 2026-12-06  
**Status:** **PLAN ONLY — awaiting Halsey's approval & policy rulings before any code build**  
**Source Signal:** Matt Van Horn (`x.com/mvanhorn/status/2129343316210950197`, ~802 likes — weighted as single-operator power-user signal, not benchmark truth)  
**Repos Referenced:** `~/dock` (`c041f3a`), `~/projects/shipyard-inference` (`main` @ `7fea696`, held PR #52 @ `45bcdd1`), `~/dinghy` (`origin/main`)

---

## Executive Summary (1-3-1)

- **Problem:** Power users running autonomous coding/ops swarms are converging on five concrete workflow expectations — cross-family plan critique, explicit fallback when safety filters false-positive, live inline HTML previews inside threads, always-visible spend/cap meters, and thumb-native mobile access — and abandoning single-channel chat bots (Instinct iMessage usage down ~2/3) once their full harness works on their phone.
- **Three Options:**
  1. *Ignore as anecdote:* Keep current single-pass synthesis, external artifact links, `/work`-only P&L strip, and desktop-biased layouts. Zero build cost, high risk of feeling behind T3 Code / Macro / OpenCode rigs on daily ergonomics.
  2. *Targeted 4-part harness upgrade + cite Signal #2 on held Lyber PR #52 (**Recommended**):* Ship (A) router-backed cross-family P0/P1 critic gate, (B) sandboxed inline HTML preview in `/assistant` & `SwarmPanel` (after `@remmy` review), (C) shell-wide glanceable spend/cap pill folded into Revenue Rail Phase 1, and (D) responsive PWA mobile-first pass on `390×844` — while citing refusal-handoff demand when Halsey rules on Lyber PR #52.
  3. *Build a native iOS Dock app + auto-failover refusals globally:* High maintenance tax and unsafe silent policy routing. Reject.
- **Recommendation:** Execute **Option 2** in four small, independent PRs once Halsey signs off on the rulings in Section 6.

---

## Signal 1 — Cross-Model Adversarial Critic Gate (Option B, Upgraded)

### Grounded Current State
- In `~/dock/lib/worker.ts` (`MAX_WORKER_STEPS = 8`) and `~/dock/lib/swarm-synthesis-server.ts`, the same default auto-routed model family often drafts a plan/deliverable and synthesizes it (`shipyard/auto` currently favors the cheapest capable model in tier, so `claude-sonnet-4-6` or `gpt-4o-mini` can end up grading its own family's blind spots).
- In `~/projects/shipyard-inference/src/gateway/server.ts` (`clientRoutingHints`, line 262), requests already support `shipyard: { providers, min_tier, max_tier, attempt_timeout_ms, no_fallback }`, and `~/dock/lib/inference/shipyard-capture.ts` already records `calls[].model` and `calls[].provider` from `x-shipyard-model` / `x-shipyard-provider`.
- **Subtle router catch found during audit:** Filtering `shipyard.providers` alone is **not sufficient** to guarantee a different model family, because `hopscotch` (`src/providers/hopscotch.ts`) serves *both* `anthropic/claude-*` and `openai-main/gpt-*` checkpoints. Excluding provider `anthropic` could still pick `anthropic/claude-sonnet-5` via `hopscotch`.

### Proposed Design
1. **Inference Router (`~/projects/shipyard-inference` — ~30 LOC):**
   - Add pure `inferModelFamily(modelId: string): ModelFamily` (`'claude' | 'openai' | 'deepseek' | 'qwen' | 'kimi' | 'llama' | 'hermes' | 'gemini' | 'other'`) in `src/router/capabilities.ts`.
   - Extend `RoutingHints` (`src/router/router.ts`) and `clientRoutingHints` (`src/gateway/server.ts`) with `exclude_families?: string[]` (`excludeFamilies` in `isCapable`).
   - Result: Dock still calls `model: "auto"` (preserving our standing rule that model choice belongs to the gateway, never hardcoded model IDs in Dock), passing `shipyard: { min_tier: "standard", exclude_families: [authorFamily] }`. Jev + the router automatically pick the cheapest capable `standard`/`frontier` model from a **genuinely different model family** (e.g. `openai-main/gpt-5` or `nousresearch/hermes-4-405b` critiquing a `claude-sonnet-4-6` plan, or `claude-sonnet-4-6` critiquing a `gpt-5` plan).
2. **Dock Critic Gate (`~/dock` — zero DDL):**
   - `lib/critic-gate.ts` (CREATE, pure TS, `node --test` compatible):
     - `inferModelFamilyFromServedId(modelId)`
     - `buildCrossModelCriticPrompt({ goal, planOrDeliverable, authorModel, authorFamily })` — demands strict JSON `{ verdict: "pass" | "revise", p0: string[], p1: string[], summary: string }` focused strictly on architectural bugs, tenant/security holes, missing verification, or fabricated citations (zero style nitpicks).
     - `parseCriticVerdict(raw)` — deterministic parser with fail-open fallback if critic times out (`AbortSignal.timeout(20_000)`).
   - `lib/critic-gate-server.ts` (CREATE):
     - Triggered on (a) `mode === "plan"` runs (`PlanReviewCard` input) and (b) `propose_github_pr` / synthesis-lead deliverables when `run.budgetCents >= 50`.
     - Reads `authorModel = capture.calls.at(-1)?.model`, computes `authorFamily`, calls `shipyard/auto` with `exclude_families: [authorFamily]`, asserts `criticFamily !== authorFamily`, and logs `{ authorModel, authorFamily, criticModel, criticFamily, verdict, p0, p1, costUsd }` into `public.task_run_events` (`kind: "cross_model_critique"`).
     - If `verdict === "revise"` and `p0.length > 0` and mid-run budget permits (`checkMidRunBudget`), executes **at most 1** revision pass feeding the P0 list back into the author specialist before parking the plan/PR in `/inbox`.
   - UI badge on `components/tasks/PlanReviewCard.tsx`, `components/inbox/DecisionCard.tsx`, and `components/work/SwarmPanel.tsx`:
     - Calm mono line: `Critiqued by openai-main/gpt-5 (against claude-sonnet-4-6) · 0 P0 · 1 P1`.

### Files Likely to Change
- `~/projects/shipyard-inference`: `src/router/capabilities.ts`, `src/router/router.ts`, `src/gateway/server.ts`, `test/cross-family-routing.test.ts`
- `~/dock`: `lib/critic-gate.ts`, `lib/critic-gate-server.ts`, `lib/worker.ts`, `components/tasks/PlanReviewCard.tsx`, `components/inbox/DecisionCard.tsx`, `test/critic-gate.test.mjs`

---

## Signal 2 — Refusal Handoff = Market Evidence for Held Lyber PR #52

### Grounded Current State
- Van Horn routes mainstream safety-filter false positives (e.g. security audits, binary/red-team prompts, benign copy tripped by overly aggressive guardrails — which also hit a live Hermes session on our Anthropic route) through OpenCode + LunaRoute to an abliterated DeepSeek checkpoint.
- **`BiscayneDev/shipyard-inference` PR #52 (`45bcdd1`)** is already built, tested (`4/4` CI green), and held off `main` with all 6 live `lyber/*` checkpoints (`lyber/deepseek-v4.1-flash-1017-abliterated`, `lyber/kimi-k31-pro-abliterated`, etc.) strictly `pinOnly: true`, `uncensored: true`, and `LYBER_CONTENT_POLICY_FAILOVER_DEFAULT = false`.

### How This Sharpens Our Held Lyber Plan (No Code Change Until Halsey Rules)
- Power users are already stitching together multi-proxy refusal fallbacks by hand. Offering a **governed, receipt-stamped, opt-in** path is a real developer-retention wedge — *provided* it never happens silently.
- When Halsey rules on **PR #52 Gate #3 (Content-Policy Failover)**, present two clean options instead of binary global ON/OFF:
  - **Option 3A (Strictest — Current PR #52):** Keep automatic failover `false` everywhere; caller must retry explicitly with a pinned `model: "lyber/..."` slug after receiving `400 content_policy_blocked`.
  - **Option 3B (Caller-Declared Per-Request Opt-In):** Keep global/default failover `false`, and honor `shipyard: { allow_uncensored_failover: true }` (or per-API-key policy toggle) **only** when an upstream returns `content_policy_blocked`, stamping `x_shipyard.failoverReason = "content_policy_opt_in"` and `x_shipyard.uncensored = true` in the receipt so the substitution is 100% explicit and auditable.

---

## Signal 3 — Inline HTML Preview In-Thread (`/assistant` & `SwarmPanel`)

### Grounded Current State
- `~/dinghy` (`src/lib/files/render.ts` + `src/app/p/[token]/page.tsx`) already generates self-contained interactive HTML surfaces (`renderHtml`, `MultiplayerSurface`), and Hermes desktop itself renders inline HTML widgets.
- In `~/dock`, `components/assistant/ChatThread.tsx` (`AnswerMessage`, line 89) and `components/work/SwarmPanel.tsx` render prose/markdown only — UI mockups, interactive calculators, pricing tables, and landing sketches require copying code or leaving the thread.

### Proposed Design (`@remmy` Design Review Gate Mandatory Before Build)
1. **Security-First Isolation Contract (`lib/html-preview-pure.ts`):**
   - Render previews strictly inside `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={wrappedHtml} />` — **deliberately omitting `allow-same-origin`**.
   - Without `allow-same-origin`, the iframe runs in an opaque `null` origin: it **cannot** read Dock's Supabase auth cookies, `localStorage`, `sessionStorage`, or `window.parent.document`, and a strict inline `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: https:; font-src data: https:;">` blocks arbitrary outbound exfiltration `fetch`/`XHR` calls from inside the preview!
2. **Artifact Capture & Persistence (Zero DDL):**
   - Add `render_html_preview` tool (`{ title, html, heightHint? }`, `<= 96 KB`) to `buildChiefExecutiveTools` (`lib/chief-chat-tools.ts`) and `buildWorkerTools` (`lib/worker-tools.ts`, `build` mode), AND detect fenced ```` ```html preview ```` blocks in `ChatThread.tsx` as zero-tool fallback.
   - Persist `{ id, title, html }` inside `messages.meta.artifacts` (for `/assistant` threads) and `public.task_run_events` (`kind: "html_preview"`, for `SwarmPanel` deliverables).
   - Also support embedding first-party `https://www.getdinghy.sh/p/<token>` URLs inline when Dinghy shares a generative page into a paired Dock thread.
3. **Inline Frame Chrome (`components/artifacts/InlineHtmlPreview.tsx`):**
   - Neutral `#0e0e10` hairline card (`border: 1px solid var(--dock-line)`), compact `36px` header bar: mono title on the left, `Preview | Code | Expand` toggle on the right (`>= 44px` hit targets on coarse pointers, zero emoji, zero glass).
   - Auto-heights cleanly via `ResizeObserver` + `readyState === 'complete'` + `fonts.ready` (per `node25-ai-sdk-nextjs` rule #19), clamped between `180px` and `520px` inline with full-bleed modal sheet on `Expand`.
4. **Pre-Build Design Gate:**
   - Build 2–3 static HTML sketches in `~/dock/sketches/003-inline-preview/` and run a `@remmy` visual critique pass across `390 / 768 / 1440` before writing component code.

### Files Likely to Change
- `~/dock`: `lib/html-preview-pure.ts`, `components/artifacts/InlineHtmlPreview.tsx`, `components/assistant/ChatThread.tsx`, `components/work/SwarmPanel.tsx`, `lib/chief-chat-tools.ts`, `lib/worker-tools.ts`, `lib/tool-permissions.ts`, `test/html-preview.test.mjs`

---

## Signal 4 — Glanceable Spend & Cap Meter (Folded into Revenue Rail Phase 1)

### Grounded Current State
- `components/work/VenturePnlStrip.tsx` (`7d Venture P&L · $X USDC earned · $Y agent spend · +$Z net`) renders **only** inside `/work`.
- `components/Sidebar.tsx` (`lines 116–128`) shows only the truncated PayBox wallet (`abcde…1234`) on desktop, and nothing on mobile (`md:hidden`).
- Hard spend/cap enforcement already exists server-side (`getProjectSpend` in `lib/briefs-store.ts`, `canSpend` & `checkMidRunBudget` in `lib/worker.ts`), so Dock already *is* an overage-blocking proxy — users just can't see their live burn/cap at a glance while chatting with Chief (`/assistant`) or triaging `/inbox`.

### Proposed Update to Revenue Rail Phase 1 Acceptance Criteria
1. **Persistent Glanceable Telemetry (`components/ShellPnlPill.tsx` mounted in `Sidebar.tsx`):**
   - **Desktop Left Rail Footer (above wallet):** two quiet `tabular-nums` mono rows (`11px`, zero progress-bar skeuomorphism, zero color noise unless `>= 90%` of cap):
     - `7d net  +$42.10` (`earnedUsdc - agentSpendUsd` from `GET /api/pnl`, cached 30s + refreshed on `swarm_complete` / chat turn settle)
     - `Spend   $3.80 / $25` (current UTC month `spent + reserved` vs active cap, or `$3.80 · no cap` with 1-click link to `/settings` cap setter)
   - **Mobile Top Status Strip (`<768px`, `32px` hairline bar above content):**
     - `Inbox: 2 · 7d +$42.10 · Spend $3.80/$25` — one tap jumps straight to `/inbox` or `/settings`.
2. **Updated Revenue Rail Phase 1 Acceptance Criterion:**
   - *"Agent spend, monthly cap headroom, and 7-day net USDC P&L are visible at a glance from every primary surface (`/inbox`, `/work`, `/assistant`, `/agents`, `/knowledge`, `/settings`) on both `1440px` desktop and `390px` mobile without navigating to a billing page, and hitting `100%` of cap surfaces an inline `Cap paused` indicator with 1-tap cap adjustment."*

### Files Likely to Change
- `~/dock`: `app/api/pnl/route.ts` (include workspace monthly `spentCents`, `reservedCents`, `capCents` in the existing payload so one lightweight fetch powers both), `components/Sidebar.tsx`, `components/ShellPnlPill.tsx`

---

## Signal 5 — Mobile-First Reachable Dock (Responsive PWA First, Protecting Dinghy + Dock)

### Strategic Read (Dinghy Risk / Dock Opportunity)
- Van Horn's Instinct usage fell 2/3 not because iMessage got worse, but because once a multi-agent harness is thumb-usable on a phone, users want **live streaming progress, diffs, artifacts, and multi-thread switching** rather than SMS-length text bubbles.
- **Our unfair advantage over Instinct:** We own *both* layers — **Dinghy** (zero-install iMessage push notifications, quick `Y/N` approvals, voice/text capture on the go) AND **Dock** (the full swarm/artifact/revenue cockpit). If Dinghy iMessage replies smoothly deep-link into a **fast, installable mobile-web Dock**, iMessage becomes the notification & capture rail *feeding* Dock rather than competing with it.

### Proposed Minimal Mobile-Reachable Dock Plan (Responsive Web + PWA, Zero Native App)
1. **Installable Standalone Web App (`app/manifest.ts` + `app/layout.tsx` viewport/apple meta):**
   - Add `app/manifest.ts` (`display: "standalone"`, `background_color: "#0a0a0b"`, `theme_color: "#0a0a0b"`, `start_url: "/inbox"` — mobile opens to **Decide / Triage first!**) + `appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Dock" }` and crisp monochrome icon set.
   - Result: Pinning `dock-harness.vercel.app` to iOS Home Screen launches fullscreen with zero Safari URL bar chrome, native safe-area insets, and instant session persistence.
2. **`390×844` Thumb-Zone & Keyboard Audit Across the 3 Daily Surfaces (`/inbox`, `/work`, `/assistant`):**
   - **Bottom-Nav Clearance:** Ensure every scrollable surface (`InboxClient`, `WorkClient`, `ChatThread` + `Composer`) reserves `padding-bottom: calc(56px + env(safe-area-inset-bottom))` and uses `100dvh` so the fixed `Sidebar.tsx` mobile bottom bar (`z-40`) never occludes the `/assistant` composer or `/inbox` `Approve` / `Request changes` buttons.
   - **One-Thumb `/inbox` Triage:** Sticky bottom `Approve` / `Request changes` action bar inside expanded mobile decision drawers (`>= 48px` hit targets, `0px` horizontal overflow on code diffs via horizontal scroll inside `<pre>` only).
   - **Compact Mobile Swarm Stream (`SwarmPanel.tsx`):** On `<768px`, collapse the 4 specialist cards into a dense 4-row live status stack (tap any row to expand its streaming preview/deliverable) so the whole swarm + Chief verdict fits above the fold on one `390×844` screen.
3. **Dinghy → Mobile Dock Handoff Link (`~/dinghy` + `~/dock`):**
   - Append a clean 1-tap deep link (`dock-harness.vercel.app/inbox?d=<decisionId>` or `/s/<shareToken>`) on Dinghy `approval.requested` and completed swarm summaries when complex diffs or HTML previews are attached, while keeping simple `Y / N` replies working inline in iMessage.

### Files Likely to Change
- `~/dock`: `app/manifest.ts`, `app/layout.tsx`, `components/Sidebar.tsx`, `components/assistant/ChatThread.tsx`, `components/assistant/Composer.tsx`, `components/inbox/DecisionCard.tsx`, `components/work/SwarmPanel.tsx`
- `~/dinghy` (optional follow-up): `src/lib/dock/service.ts` (include deep link alongside `Y/N` prompt)

---

## Decisions & Rulings Needed from Halsey Before Any Build

| # | Item | Question / Ruling Needed | Recommended Default |
|---|---|---|---|
| **1** | **Cross-Model Critic Gate (Signal 1)** | Approve adding `exclude_families` to `shipyard-inference` + running a 1-pass cross-family P0/P1 critic (`~$0.002/run`) on `plan` runs and `propose_github_pr` proposals? | **Yes** — gated to `plan` mode + PR/high-budget deliverables so simple `/assistant` Q&A adds `0ms` latency. |
| **2** | **Lyber PR #52 & Refusal Handoff (Signal 2)** | On held `shipyard-inference` PR #52: (a) wait for `talk@lyber.ai` written resale OK, (b) approve pin-only `[uncensored]` lane with zero marketing copy, and (c) keep `content_policy_blocked` failover strictly **OFF** vs allow **explicit per-request opt-in** (`shipyard.allow_uncensored_failover: true`)? | **Wait on ToS email**, **Yes to pin-only**, and **Per-request opt-in only** (default `false`, stamped in `x_shipyard` receipt). |
| **3** | **Inline HTML Preview (Signal 3)** | Approve prototyping sandboxed `<InlineHtmlPreview>` (`sandbox="allow-scripts"`, no `allow-same-origin`) in `/assistant` + `SwarmPanel`, routed through `@remmy` visual review before merge? | **Yes** — sketch first, `@remmy` sign-off required before implementation. |
| **4** | **Glanceable Spend + Cap Pill (Signal 4)** | Approve adding the 2-line `7d net` + `Spend / Cap` mono pill to the persistent left rail + mobile top strip as part of Revenue Rail Phase 1? (Also: ship `@bonnet`'s durable Supabase IP-rate-limit fast-follow on `/api/agents/signup`?) | **Yes to both** — keeps P&L + cap headroom glanceable everywhere without adding a new page. |
| **5** | **Mobile-First PWA Pass (Signal 5)** | Should mobile Dock open `/inbox` (Decide-first) or `/work` when launched from an iOS Home Screen icon (`start_url`)? | **`/work`** when `0` pending decisions, auto-routing or badging **`/inbox`** when pending approvals > `0`. |

---

## Proposed Sequencing (Post-Approval, All as PRs)

1. **PR A (Small, Security Fast-Follow — 0.5d):** Durable Supabase-backed IP + global hourly rate limit + `RateLimit-*` headers on unauthenticated `POST /api/agents/signup` (from `@bonnet`'s live audit).
2. **PR B (Signal 4 — 0.5d):** Glanceable `ShellPnlPill` (`7d net` + `Spend / Cap` + cap-paused indicator) across desktop rail + mobile top bar, completing the spend-visibility half of Revenue Rail Phase 1.
3. **PR C (Signal 1 — 1d):** `exclude_families` in `shipyard-inference` + Cross-Model Adversarial Critic Gate (`lib/critic-gate.ts`) in `dock` with unit + live two-family verification (`claude` ↔ `openai`/`nous`).
4. **PR D (Signal 5 — 1d):** Mobile PWA manifest (`app/manifest.ts`) + `390×844` thumb-zone, keyboard-inset, and compact mobile `SwarmPanel` pass (Playwright-verified at `390×844` with `0px` horizontal overflow).
5. **PR E (Signal 3 — 1d, gated on `@remmy`):** Sketches → `@remmy` critique → sandboxed `<InlineHtmlPreview>` in `ChatThread` + `SwarmPanel` + Dinghy `/p/[token]` embed support.
