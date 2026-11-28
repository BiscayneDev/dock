# Swarm Harness Wave 2 Implementation Plan

> **For Hermes:** Use `subagent-driven-development` + `parallel-agent-repo-orchestration` across 3 isolated git worktrees cut off the shared contract commit (`lib/swarm-types.ts`).

**Goal:** Upgrade Dock's multi-agent swarm harness with (1) a live Chief of Staff LLM synthesis pass that produces a sharp Executive Verdict plus 3 one-click executable follow-up cards (*Save to Knowledge*, *Stage follow-up swarm*, *Open with Chief*), and (2) real-time Server-Sent Events (`POST /api/swarm/stream` + `GET /api/swarm/stream?briefId=`) streaming specialist tokens, live tool steps, and Chief synthesis directly into `/work` with zero polling lag.

**Architecture:** Zero database schema migrations required. Structured `ChiefSynthesisEnvelope` objects (`lib/swarm-types.ts`) persist in `public.task_run_events` (`kind = "chief_synthesis"`, unbounded JSONB written via service role) while `public.project_briefs.output_summary` (`<= 2000` chars) continues storing clean formatted text for backwards compatibility across `/inbox` and `/projects`. `lib/worker.ts` gains an optional `onStreamEvent` callback using AI SDK v6 `streamText` when streaming is requested, keeping existing `processRun` callers 100% intact.

**Tech Stack:** Next.js 16 (App Router), Node 25.4.0, TypeScript, Vercel AI SDK v6 (`ai@^6`, `streamText`, `generateText`, `stepCountIs`), Supabase RLS + service role, Shipyard Inference (`model: "auto"`).

---

## Standing Rules (Mandatory for All Workstreams)
1. **No Stripe anywhere in Dock** — zero mentions in prompts, examples, tests, or UI. Crypto-first rails only: MoonPay Commerce and x402 (Solana USDC first, Base USDC second).
2. **No literal `"vic"` or `"Vic"`** in new code, prompts, or defaults — resolve Chief via `chiefKey` / `pickChief`.
3. **Model choice belongs to Shipyard Inference (`model: "auto"`)** — never hardcode model IDs.
4. **DESIGN.md visual restraint** — neutral dark surfaces (`#0b0b0c` / `#111113`), Geist sans + mono, hairline borders, one solid light primary action, zero emoji, zero decorative gradients/glass, `tabular-nums` on telemetry/spend.
5. **Pure-module test rule** — pure modules imported by `node --test test/*.test.mjs` must use relative `.ts` imports only (never `@/lib/...` or `next/headers`).

---

## Workstream 1 (`feat/w2-chief-synthesis`) — Chief LLM Synthesis + Actionable Next-Step Loops

**OWNED FILES (ALLOWED):**
- `lib/swarm-synthesis.ts` (CREATE — pure TS, imports only `./swarm-types.ts` and `./briefs.ts`)
- `lib/swarm-synthesis-server.ts` (CREATE — server runtime: Chief LLM call, persistence in `task_run_events` + `project_briefs`, and one-click action execution)
- `test/swarm-synthesis.test.mjs` (CREATE — pure `node --test` unit suite)

**FORBIDDEN FILES:** Everything else (`lib/worker.ts`, `app/api/**`, `components/**`).

### Task 1.1: Pure `lib/swarm-synthesis.ts` + `test/swarm-synthesis.test.mjs`
Export:
- `buildChiefSynthesisPrompt(input: { goal: string; context?: string; runs: Array<{ agentKey: string; agentName: string; status: string; output: string | null; error?: string | null; urls?: string[] }> }): { system: string; prompt: string }`
  - Instructs the Chief of Staff to return strict JSON matching `{ headline, bullets: [{ role, takeaway }], nextActions: [{ kind, label, rationale, payload }] }`.
  - Requires `headline` (`<= 260` chars, decisive YC-brief recommendation, zero fluff), up to 4 `bullets`, and exactly 3 `nextActions` covering `"save_knowledge"`, `"stage_followup_swarm"`, and `"ask_chief"`.
  - Enforces Dock's standing payment guardrail: never recommend Stripe; payment rails are USDC via MoonPay Commerce or x402 (Solana USDC first, Base USDC second).
- `parseChiefSynthesisJson(rawText: string, fallbackInput: FallbackSynthesisInput, meta?: { synthesizedBy?: string | null; nowIso?: string }): ChiefSynthesisEnvelope`
  - Strips optional ` ```json ... ``` ` fences, parses JSON, validates/sanitizes every field, strips any accidental banned payment processor mention, clamps lengths (`headline <= 280`, `label <= 72`, `rationale <= 180`), backfills any missing `nextActions` from `buildFallbackSynthesisEnvelope` so there are always 3 valid executable actions (`save_knowledge`, `stage_followup_swarm`, `ask_chief`) with stable IDs (`act-knowledge`, `act-followup`, `act-chief`).
- `buildFallbackSynthesisEnvelope(input: FallbackSynthesisInput, nowIso?: string): ChiefSynthesisEnvelope`
  - Deterministic zero-LLM builder using `composeSwarmSynthesis` takeaways + goal slugging so Wave 1 briefs and LLM-timeout fallbacks always produce a complete `ChiefSynthesisEnvelope` with 3 working `nextActions`.
- `formatSummaryFromEnvelope(envelope: ChiefSynthesisEnvelope): string`
  - Formats `project_briefs.output_summary` (`<= 2000` chars) cleanly as `${headline}\n` + `[Role] takeaway` segments so `SwarmPanel` and legacy `/inbox` views both read crisp prose.
- `slugifyKnowledgeDocId(goal: string): string` -> `"domain/swarm-<slug>"` (`<= 64` chars, lowercase `[a-z0-9-]`).

### Task 1.2: Server Engine `lib/swarm-synthesis-server.ts`
Export:
- `runAndPersistChiefSynthesis(params: { admin: SupabaseClient; briefId: string; workspaceId: string; ownerId: string; onDelta?: (preview: string) => void }): Promise<ChiefSynthesisEnvelope | null>`
  - Loads the `project_briefs` row + its `task_runs` (`contains("payload", { briefId })`) + `task_run_events` (`webfetch`/`web_search` URLs) + workspace roster (`loadRoster`).
  - Resolves Chief model via `chiefKey(admin, workspaceId)` -> `resolveModel(key, capture)` or `buildModel(SHIPYARD_AUTO_MODEL, capture)` (with `routeKeyForWorkspace` fallback matching `lib/worker.ts`).
  - Calls `generateText` (or `streamText` when `onDelta` is provided, streaming rolling preview chunks via `onDelta`) with `headers: { "x-dock-run": "worker" }`, `maxOutputTokens: 800`, `abortSignal: AbortSignal.timeout(30_000)`.
  - Parses into `ChiefSynthesisEnvelope` via `parseChiefSynthesisJson` (falling back to `buildFallbackSynthesisEnvelope` on any model error — never throws!).
  - Persists `(1)` `task_run_events` row `{ run_id: leadRunId, kind: EVENT_CHIEF_SYNTHESIS, data: envelope }` (idempotent check: if a `chief_synthesis` event already exists for `leadRunId`, return it unless `force` is set) and `(2)` updates `project_briefs.output_summary = formatSummaryFromEnvelope(envelope)`.
- `loadBriefSyntheses(client: SupabaseClient, runIdsByBrief: Map<string, string[]>, fallbackByBrief: Map<string, FallbackSynthesisInput>): Promise<Map<string, ChiefSynthesisEnvelope>>`
  - Batch-queries `task_run_events` where `kind = "chief_synthesis"` for all run IDs, returning the stored `ChiefSynthesisEnvelope` per brief (or deterministic fallback for completed briefs lacking an event).
- `executeSwarmNextAction(params: { supabase: SupabaseClient; admin: SupabaseClient; workspaceId: string; ownerId: string; briefId: string; action: SwarmNextAction }): Promise<{ ok: true; kind: SwarmActionKind; docId?: string; newBriefId?: string; redirectUrl?: string }>`
  - `"save_knowledge"`: builds a canonical OKF `domain` document (`buildDocFields` + `supabaseKnowledgeRepo(admin).putDoc`) containing the brief goal, Executive Verdict, 4 takeaways, specialist deliverables, cited HTTPS sources from `task_run_events`, and `verified: [{ by: "human:owner", at: nowIso, extensions: {} }]` (`trust_tier: "human-reviewed"`). Returns `{ ok: true, kind: "save_knowledge", docId, redirectUrl: "/knowledge" }`.
  - `"stage_followup_swarm"`: composes a new 4-agent Launch Swarm Brief (`composeLaunchSwarmBrief` + `proposeBrief`) in `state: "proposed"` (`$0` spent!) using `action.payload.goal` and workspace venture context. Returns `{ ok: true, kind: "stage_followup_swarm", newBriefId }`.
  - `"ask_chief"`: returns `{ ok: true, kind: "ask_chief", redirectUrl: "/assistant?prefill=" + encodeURIComponent(prompt) }`.

---

## Workstream 2 (`feat/w2-sse-stream`) — Streaming Worker Hook + `/api/swarm/stream` SSE + `/api/swarm` Wiring

**OWNED FILES (ALLOWED):**
- `lib/worker.ts` (MODIFY — add optional `onStreamEvent` callback + `streamText` streaming path when `opts.onStreamEvent` is passed)
- `app/api/swarm/stream/route.ts` (CREATE — `POST` live parallel `streamText` + SSE emitter; `GET ?briefId=` live SSE tailer for reconnects/reloads)
- `app/api/swarm/route.ts` (MODIFY — add `synthesis: ChiefSynthesisEnvelope | null` to `SwarmBriefView` and `action: "execute-next-action"` to `POST /api/swarm`)
- `test/swarm-types.test.mjs` (CREATE — unit tests for `formatSwarmSse` and `consumeSwarmSseBuffer` across chunk splits, multi-frame bursts, heartbeats, malformed JSON)

**FORBIDDEN FILES:** `lib/swarm-synthesis*.ts`, `components/**`, `app/work/**`, `app/agents/**`.

*(Note: Controller wires the 3-line import connecting `app/api/swarm/route.ts` & `app/api/swarm/stream/route.ts` to `lib/swarm-synthesis-server.ts` during integration — or WS2 defines a narrow adapter `lib/swarm-stream-hooks.ts` if needed; wait: even better, we land WS1 first OR include the exact exported signatures of `lib/swarm-synthesis-server.ts` as a thin typed facade so WS2 compiles cleanly on its own AND wires seamlessly on merge!)*

---

## Workstream 3 (`feat/w2-swarm-ui`) — Live SSE `SwarmPanel` + Actionable Next-Step Cards

**OWNED FILES (ALLOWED):**
- `components/work/SwarmPanel.tsx` (MODIFY)

**FORBIDDEN FILES:** Everything else.

### UI & Interaction Spec (`components/work/SwarmPanel.tsx`)
1. **Real-Time SSE Streaming (`Approve & run` + mid-run reconnect):**
   - When the user clicks `Approve & run 4-agent swarm`:
     1. `POST /api/briefs/${brief.id}/approve` (enqueues the 4 specialist runs).
     2. Opens `fetch("/api/swarm/stream", { method: "POST", body: JSON.stringify({ briefId: brief.id }) })` and reads `res.body.getReader()` through `consumeSwarmSseBuffer` (`@/lib/swarm-types`).
     3. Updates live per-run state in real time on every `run_status`, `tool_step`, `text_delta`, `chief_synthesizing`, `synthesis_delta`, and `swarm_complete` frame — zero 2.5s lag!
     4. Renders `text_delta.preview` as a subtle 2-line live streaming excerpt inside each specialist's card while running, plus a calm `"Chief of Staff synthesizing executive brief…"` banner when `chief_synthesizing` / `synthesis_delta` fires!
   - When `SwarmPanel` mounts and finds an already-`running` brief (e.g. page refresh mid-run), connects to `GET /api/swarm/stream?briefId=${brief.id}` via `fetch` stream reader (with automatic fallback to 2.5s `/api/swarm` polling if the stream closes before terminal state).
2. **Upgraded Completed Brief — Executive Verdict + 3 One-Click Next-Action Cards:**
   - Displays `synthesis.headline` as a crisp **Executive Verdict** lead paragraph at the top of the `Executive synthesis` card, followed by the 4 structured `role` + `takeaway` rows.
   - Directly below `Executive synthesis` (above the `Specialist deliverables` accordion), renders **`Recommended next moves`** — a clean 3-card grid (`grid-cols-1 md:grid-cols-3`, neutral `#0b0b0c` cards, hairline `var(--dock-line)` borders, zero emoji):
     - **`save_knowledge` card:** Action button `Save to Knowledge` -> calls `POST /api/swarm` `{ action: "execute-next-action", briefId, nextAction }`, transitions inline to `Saved to Knowledge` with a direct `View in Knowledge ->` link (`/knowledge`).
     - **`stage_followup_swarm` card:** Action button `Stage follow-up swarm` -> stages the new `proposed` 4-agent brief (`$0` spent) and focuses it in `SwarmPanel` ready for 1-click approval!
     - **`ask_chief` card:** Action button `Open with Chief` -> navigates to `/assistant?prefill=...` (which `app/assistant/page.tsx` already reads via `searchParams.get("prefill")`!).
