# Dock Swarm Harness (Wave 1) Implementation Plan

> **For Hermes:** Use `parallel-agent-repo-orchestration` + `subagent-driven-development` with isolated per-stream git worktrees off `origin/main` (`8dd3c2a`).

**Goal:** Make Dock the fastest, cleanest harness for a founder to launch and watch a real tool-using multi-agent swarm — under 60 seconds from onboarding to 4 specialists executing in parallel with live tool telemetry and Chief fan-in synthesis.

**Architecture:** Four strictly file-disjoint workstreams built on existing Supabase tables (`public.agents`, `public.project_briefs`, `public.task_runs`, `public.task_run_events`, `public.ledger_entries` — zero new SQL migrations required):
1. **WS1 (`ws1-worker-tools`)** upgrades `lib/worker.ts` from a single zero-tool `generateText()` call into a bounded AI SDK v6 tool loop (`stopWhen: stepCountIs(6)`) with SSRF-safe `web_search` + `webfetch`, `memory` recall, `flag_knowledge`, and `write_deliverable`, recording each step as a `tool_call` event in `task_run_events`.
2. **WS2 (`ws2-swarm-briefs-fanin`)** adds pure Launch Swarm Brief generation (`lib/launch-swarm.ts`), upgrades `lib/briefs-store.ts` (`SHIPYARD_AUTO_MODEL` default + structured multi-agent fan-in synthesis), and exposes `/api/swarm` (`GET` hydrated briefs + child runs + live tool events; `POST` `propose-launch`, `compose`, and owner-scoped parallel `work-brief` execution so approved swarms start in <200ms without waiting on cron).
3. **WS3 (`ws3-supabase-roster`)** unifies `/api/agents` and `/agents` onto multi-tenant Supabase `public.agents` (`lib/swarm-roster.ts`), idempotently seeding 4 default specialists (`Researcher` / `scout`, `Builder` / `builder`, `Growth` / `deal-flow`, `Operations` / `baron`) alongside the user's Chief of Staff and restyling `/agents` to `DESIGN.md`.
4. **WS4 (`ws4-work-swarm-surface`)** builds `components/work/SwarmPanel.tsx` and wires `/work` (`app/work/WorkClient.tsx` + `LaunchCard.tsx`) so newly onboarded ventures automatically see a tailored `proposed` 4-agent Launch Swarm Brief ($0 spent until clicked), can compose any new 1-sentence swarm brief inline, watch all 4 specialists execute live with tool steps and ¢ meters, and read the synthesized Executive Deliverable.

**Tech Stack:** Next.js 16.4.3, React 19, TypeScript 5 (strict), Vercel AI SDK v6 (`ai@^6.0.116`: `generateText`, `tool`, `jsonSchema`, `stepCountIs`), Supabase (`@supabase/supabase-js`, `@supabase/ssr`), Tailwind CSS v4, Node 25 (`node --test test/*.test.mjs`).

---

## Standing Rules (Apply to Every Workstream)

- **Node 25 PATH required for all commands:** `export PATH="/opt/homebrew/Cellar/node/25.4.0/bin:$PATH"`
- **Pure-module rule:** Pure logic modules in `lib/` (`lib/worker-tools-pure.ts`, `lib/launch-swarm.ts`, `lib/swarm-roster.ts`, `lib/briefs.ts`, `lib/task-runs.ts`, `lib/tool-permissions.ts`) MUST have **zero runtime imports** (type-only or self-contained pure TS) so `node --test test/*.test.mjs` imports them directly under Node 25 native type-stripping.
- **No `jsdom`:** Node 25 rejects `jsdom`'s transitive CJS/ESM require. Strip HTML to clean text/markdown in pure TypeScript.
- **No hardcoded `"Vic"` / `"vic"`:** Never write literal `"Vic"` or `"vic"` in new UI copy, prompts, or defaults; resolve Chief from `agents` (`kind = 'chief_of_staff'`) or `lib/chief-key.ts`.
- **Model routing rule:** Never hardcode vendor model IDs in Dock. Default model ref when Shipyard Inference is configured (`SHIPYARD_INFERENCE_URL` or `SHIPYARD_INFERENCE_API_KEY`) is `SHIPYARD_AUTO_MODEL` (`"shipyard/auto"`).
- **Brief & spend invariants:** Only an approved brief creates a run (`state: "proposed"` spends `$0`); ledger stays append-only; `recordRunOutcome` never throws into the worker; money-moving actions still park in `awaiting_approval`.
- **Design tokens (`DESIGN.md`):** Canvas `#0A0A0B` (`var(--dock-canvas)`), panel `#0E0E10` (`var(--dock-panel)`), ink `#EDEDEF` (`var(--dock-ink)`), secondary ink `#A1A1A8` (`var(--dock-ink-2)`), quiet ink `#6B6B73`, hairline `rgba(255,255,255,0.08)` (`var(--dock-line)`), strong line `rgba(255,255,255,0.14)` (`var(--dock-line-2)`), ready dot `oklch(0.82 0.1 200)` (`var(--dock-ready)`). Geist Sans + Geist Mono. **Zero decorative emoji, zero indigo/violet gradients, zero glow, zero `backdrop-filter`.**
- **Git discipline:** Work ONLY inside your assigned worktree directory. Stage explicit paths only. Commit locally on your branch; **NEVER push, merge, or deploy**.

---

## Shared Contracts Across Workstreams (Verbatim)

### Contract 1 — Specialist Runtime Keys & Roles (WS2, WS3, WS4)
Default specialist definitions (matching existing runtime keys for backward compatibility):
1. `{ runtimeAgent: "scout", displayName: "Researcher", role: "Market & competitor intelligence" }`
2. `{ runtimeAgent: "builder", displayName: "Builder", role: "Product & engineering specs" }`
3. `{ runtimeAgent: "deal-flow", displayName: "Growth", role: "Distribution, positioning & outreach" }`
4. `{ runtimeAgent: "baron", displayName: "Operations", role: "Pricing, unit economics & guardrails" }`

### Contract 2 — `task_run_events` Tool Event Payload (WS1 producer → WS2 consumer)
- `kind: "tool_call"`
  `detail: { tool: string; label: string; step: number }`
  Examples of `label`: `"Searching web: fintech compliance pricing"`, `"Reading https://stripe.com/pricing"`, `"Recalling workspace knowledge"`, `"Writing deliverable: Competitor matrix"`.
- `kind: "deliverable"`
  `detail: { title: string; markdown: string }`

### Contract 3 — `/api/swarm` HTTP Contract (WS2 producer → WS4 consumer)

#### `GET /api/swarm`
Response `200` JSON:
```ts
export interface SwarmToolStep {
  tool: string
  label: string
  createdAt: string
}

export interface SwarmRunView {
  id: string
  agentKey: string
  agentName: string
  status: "queued" | "running" | "awaiting_approval" | "succeeded" | "failed" | "cancelled"
  budgetCents: number
  spentCents: number
  output: string | null
  error: string | null
  servedModel: string | null
  latestTool: SwarmToolStep | null
  toolSteps: SwarmToolStep[]
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface SwarmBriefView {
  id: string
  projectId: string | null
  projectName: string | null
  conversationId: string | null
  goal: string
  context: string
  deliverables: string[]
  assignments: Array<{
    agentKey: string
    agentName: string
    prompt: string
    skills: string[]
  }>
  budgetCents: number
  spentCents: number
  riskFlags: string[]
  state: "proposed" | "approved" | "running" | "succeeded" | "failed" | "cancelled"
  outputSummary: string
  error: string | null
  createdAt: string
  decidedAt: string | null
  finishedAt: string | null
  runs: SwarmRunView[]
}

export interface SwarmGetResponse {
  workspaceId: string
  chiefName: string | null
  briefs: SwarmBriefView[]
}
```

#### `POST /api/swarm`
1. **Stage idempotent Launch Swarm Brief (`$0` spent):**
   - Request: `{ action: "propose-launch", projectId?: string | null }`
   - Behavior: If the workspace (or `projectId` when given) already has any brief in `project_briefs`, returns `{ ok: true, created: false, brief: SwarmBriefView }` for the newest brief. Otherwise reads `workspace_profile` + `workspace_rules` (or `venture_profile` when `projectId` is given) + `workspaces.building`, composes a 4-specialist `proposed` brief via `composeLaunchSwarmBrief(...)` (returns `{ ok: true, created: false, brief: null }` if the workspace has no goal yet — never invents a goal!), inserts into `project_briefs` + `ledger_entries` (`brief_proposed`), and returns `{ ok: true, created: true, brief: SwarmBriefView }`.
2. **Compose a custom Swarm Brief from a 1-sentence goal on `/work` (`$0` swarm spend, `proposed` state):**
   - Request: `{ action: "compose", goal: string, projectId?: string | null, budgetCents?: number }`
   - Behavior: Validates non-empty `goal` (1..280 chars), composes a tailored 4-specialist `proposed` brief via `composeLaunchSwarmBrief({ goal, ...profile })`, inserts into `project_briefs` + `ledger_entries`, returns `201` `{ ok: true, created: true, brief: SwarmBriefView }`.
3. **Execute an already-approved Swarm Brief immediately in parallel:**
   - Request: `{ action: "work-brief", briefId: string }`
   - Behavior: Verifies `briefId` belongs to the signed-in user's workspace (`project_briefs.workspace_id === workspaceId`) and its state is `"approved"` or `"running"`. Queries `task_runs` for that `workspaceId` containing `{ briefId }` with `status === "queued"`. Claims and executes up to 4 of those runs **in parallel** (`Promise.all`) using `claimSpecificRun` / `processRun` with `adminClient()` under a `120_000`ms deadline. Returns `{ ok: true, worked: number, outcomes: Array<{ runId: string; outcome: string }> }`.

---

## File Ownership Matrix (Zero Overlap)

| Workstream | Allowed Files | Forbidden Files |
|---|---|---|
| **WS1 (`ws1-worker-tools`)** | `lib/worker-tools-pure.ts`, `lib/worker-tools.ts`, `lib/tool-permissions.ts`, `lib/task-runs.ts`, `lib/worker.ts`, `test/worker-tools.test.mjs`, `test/tool-permissions.test.mjs` | `lib/briefs*`, `app/api/swarm/**`, `app/api/agents/**`, `app/agents/**`, `app/work/**`, `components/**` |
| **WS2 (`ws2-swarm-briefs-fanin`)** | `lib/launch-swarm.ts`, `lib/briefs.ts`, `lib/briefs-store.ts`, `app/api/swarm/route.ts`, `test/launch-swarm.test.mjs`, `test/briefs.test.mjs` | `lib/worker*`, `lib/task-runs.ts`, `lib/tool-permissions.ts`, `app/api/agents/**`, `app/agents/**`, `app/work/**`, `components/**` |
| **WS3 (`ws3-supabase-roster`)** | `lib/swarm-roster.ts`, `app/api/agents/route.ts`, `app/agents/page.tsx`, `test/swarm-roster.test.mjs` | `lib/worker*`, `lib/briefs*`, `app/api/swarm/**`, `app/work/**`, `components/**` |
| **WS4 (`ws4-work-swarm-surface`)** | `components/work/SwarmPanel.tsx`, `app/work/WorkClient.tsx`, `components/onboarding/LaunchCard.tsx` | `lib/**`, `app/api/**`, `app/agents/**`, `test/**` |

---

## Workstream Tasks & Verification Gates

### WS1: Cloud Worker Tool Loop (`ws1-worker-tools`)
1. **Task 1.1 (`lib/worker-tools-pure.ts` + `test/worker-tools.test.mjs`):**
   - Pure URL validator `validatePublicFetchUrl(rawUrl)`: allows only `https:` (and `http:` only if explicitly non-private? Better: `https:` only in prod; reject `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `.local`, `.internal`, credentials in URL).
   - Pure HTML-to-readable-text converter `htmlToReadableText(html, maxChars = 6000)`: strips `<script>`, `<style>`, `<noscript>`, `<svg>`, converts headings/list items/paragraphs/links into clean readable markdown-ish text, collapses whitespace, truncates cleanly.
   - Pure DuckDuckGo HTML result parser `parseSearchResultsHtml(html, limit = 5)` → `Array<{ title: string; url: string; snippet: string }>`.
   - Pure `summarizeToolCallLabel(toolName, args)` → short human-readable string (max 100 chars) for `task_run_events` (`"Searching web: ..."`, `"Reading https://..."`, `"Recalling workspace knowledge"`, `"Writing deliverable: ..."`).
2. **Task 1.2 (`lib/tool-permissions.ts` + `lib/task-runs.ts`):**
   - Add `web_search` (`[true, false]` in `plan`, `build`, `explore` — read-only discovery; also enable `webfetch` `[true, false]` in `explore`? Wait: check existing `test/tool-permissions.test.mjs` first! Keep existing assertions for `webfetch` in `explore` untouched so zero existing tests break; make `web_search` `[true, false]` in `plan` and `build`, and check `explore` against `test/tool-permissions.test.mjs`!) and `write_deliverable` (`[true, false]` in `build`, `[false, false]` in `plan` and `explore`, added to `DEFAULT_TOOL_DENY.plan` and `DEFAULT_TOOL_DENY.explore`).
   - Add `toolCall: "tool_call"` and `deliverable: "deliverable"` to `EVENT` in `lib/task-runs.ts`.
3. **Task 1.3 (`lib/worker-tools.ts` + `lib/worker.ts`):**
   - Build AI SDK v6 tools using `tool({ description, inputSchema: jsonSchema(...), execute })` from `"ai"`:
     - `web_search({ query, limit? })`
     - `webfetch({ url })` (uses `fetch` with `redirect: "manual"` or re-validating redirect target via `validatePublicFetchUrl` so a 302 to `169.254.169.254` is refused! 8s timeout, 512KB response cap)
     - `memory({ query })` (queries `supabaseKnowledgeRepo(admin).listItems(workspaceId)` and filters/ranks matching approved/machine-confirmed knowledge items)
     - `flag_knowledge({ kind, ref, suggestedFix })` (calls `callFlagKnowledgeTool`)
     - `write_deliverable({ title, markdown })` (records `EVENT.deliverable` on `task_run_events` and returns `{ saved: true, title }`)
   - Filter exposed tools through `evaluateToolPolicy({ mode, tool: name }) === "allow"` so denied tools are never even passed to the model AND double-checked inside `execute`.
   - In `lib/worker.ts`: pass `tools` and `stopWhen: stepCountIs(6)` to `generateText(...)`, emit `EVENT.toolCall` events in `onStepFinish` (with heartbeat renewal), and if `result.text` is empty after tool steps but a `write_deliverable` call ran, use the deliverable markdown as fallback `output` so a run never finishes with empty output!

### WS2: Launch Swarm Brief + Fan-In Synthesis + `/api/swarm` (`ws2-swarm-briefs-fanin`)
1. **Task 2.1 (`lib/launch-swarm.ts` + `test/launch-swarm.test.mjs`):**
   - Pure `composeLaunchSwarmBrief(input)` taking `{ goal, source?, stage?, customer?, pricing?, payment?, acquisition?, rules?: string[], roster?: Array<{ key: string; displayName: string; isChief?: boolean }>, budgetCents?: number }`.
   - Returns `BriefProposal | null` (`null` if `!goal.trim()` — never invents a goal!).
   - Builds 4 concrete, high-signal assignments mapped to the workspace's specialist keys (falling back to `"scout"`, `"builder"`, `"deal-flow"`, `"baron"`):
     1. Market & Competitor Map (instructs using `web_search` + `webfetch` to identify real competitors, live URLs, and pricing gaps for `customer`).
     2. Product & Technical Architecture Brief (concrete MVP scope, billing rail matching `pricing`/`payment`, first PR plan).
     3. First-Customers Distribution Plan (concrete channel playbook tailored to `acquisition` & `stage`, ready-to-review outreach angles).
     4. Unit Economics & Risk Guardrails (cost structure, spend caps, compliance/operational checklist honoring `rules`).
   - Default `budgetCents`: `40` (`$0.40`), `deliverables`: 4 crisp items, `riskFlags`: computed via `detectRiskFlags` (note: strip generic words like "pricing" from triggering false `spends_money` unless actual spend words appear, or let `detectRiskFlags` run honestly).
2. **Task 2.2 (`lib/briefs.ts` + `lib/briefs-store.ts` + `test/briefs.test.mjs`):**
   - Add pure `composeSwarmSynthesis(goal: string, results: Array<{ agentKey: string; agentName?: string; status: string; output: string | null; error?: string | null }>): string` in `lib/briefs.ts` — formats a clean, executive-ready multi-agent synthesis markdown document (`## Executive synthesis`, per-specialist sections, failed-agent callouts if any, capped cleanly at 2000 chars for `output_summary` and full markdown up to 8000 chars for the central conversation message!).
   - In `lib/briefs-store.ts`:
     - Update model resolution in `approveBrief` to `resolveModelRef(agentKey) ?? (process.env.SHIPYARD_INFERENCE_URL || process.env.SHIPYARD_INFERENCE_API_KEY ? SHIPYARD_AUTO_MODEL : null)`.
     - Upgrade `recordRunOutcome` to use `composeSwarmSynthesis` when settling multi-assignment briefs, posting a `meta: { kind: "swarm_synthesis", briefId }` summary message into the conversation when `rows.length > 1`.
3. **Task 2.3 (`app/api/swarm/route.ts`):**
   - Implement `GET /api/swarm` and `POST /api/swarm` (`propose-launch`, `compose`, `work-brief`) matching Contract 3 verbatim.
   - For `work-brief`: verify ownership of `briefId` under RLS first, then claim each queued run for that `briefId` atomically (`update task_runs set status='claimed', claimed_by=workerId, lease_expires_at=... where id=run.id and status='queued' select *`) and run `Promise.all(claimed.map(r => processRun(admin, r, { workerId, maxRuns: 1, deadlineMs: Date.now() + 120_000 })))` so all 4 specialists execute concurrently in real time!

### WS3: Supabase Multi-Tenant Swarm Roster (`ws3-supabase-roster`)
1. **Task 3.1 (`lib/swarm-roster.ts` + `test/swarm-roster.test.mjs`):**
   - Pure `DEFAULT_SWARM_SPECIALISTS` (the 4 specialists in Contract 1, with calm accent hexes, crisp role descriptions, personas, default `budget: 25`, `tags`, zero emoji).
   - Pure `missingSpecialistsToSeed(existingRows)` (handles case-insensitive `display_name` collisions by appending `" agent"` or skipping if already present, only seeds when workspace has a `chief_of_staff` and `0` `subagent` rows unless explicitly requested).
   - Pure `toAgentView(row)` & `validateSubagentPayload(body)`.
2. **Task 3.2 (`app/api/agents/route.ts`):**
   - Back `GET`, `POST`, `PATCH`, `DELETE` with Supabase `public.agents` scoped to the signed-in user's workspace (`sessionClient` + `currentUser` + `ensureWorkspace`), auto-seeding the 4 default specialists once a Chief exists and zero subagents exist. Keep `AgentData` response compatibility (`id`, `name`, `emoji`, `role`, `accent`, `description`, `tags`, `isChief`, `budget`, `runtimeAgent`) so `app/assistant/page.tsx` continues working without changes.
3. **Task 3.3 (`app/agents/page.tsx`):**
   - Clean `DESIGN.md` workstation surface: Chief of Staff lead card (explaining brief → parallel delegation → synthesis), Specialist Crew grid with monogram badges (no emoji), runtime key, role, monthly budget cap editor, "Add specialist" modal/drawer, and "Reset default crew" / delete on custom subagents.

### WS4: Live Swarm Surface on `/work` (`ws4-work-swarm-surface`)
1. **Task 4.1 (`components/work/SwarmPanel.tsx`):**
   - Client component speaking Contract 3 (`/api/swarm` + `/api/briefs/${id}/approve` + `/api/briefs/${id}/cancel`).
   - Inline 1-sentence **"New swarm brief"** bar (`POST /api/swarm` `{ action: "compose", goal }`) so the founder can spin up a fresh 4-agent crew anytime from `/work`.
   - **Proposed Brief view:** Goal headline, `$0.XX` budget cap chip, 4 specialist assignment cards (`Researcher`, `Builder`, `Growth`, `Operations`), risk-flag pills if present, primary **`Approve & run swarm`** button (`dock-action`) + `Cancel` ghost button. Clicking Approve calls `/api/briefs/${id}/approve`, immediately fires `POST /api/swarm` `{ action: "work-brief", briefId: id }`, and polls `GET /api/swarm` every 2s while any run is `queued`/`running`.
   - **Live Running Swarm view:** 2×2 specialist grid with pulsing/ready indicator dot, agent name, status label, live `latestTool.label` (`Searching web…`, `Reading https://…`), and live ¢ spent / cap meter.
   - **Completed Swarm Deliverable view:** Renders synthesized executive summary + expandable per-specialist full outputs + exact cost receipt (`$X.XX across N specialists`) + links to `/inbox` and `/assistant`.
2. **Task 4.2 (`app/work/WorkClient.tsx` + `components/onboarding/LaunchCard.tsx`):**
   - Mount `<SwarmPanel autoProposeLaunch={Boolean(arrival)} />` right at the top of `/work` (above the legacy `work brief` card), and trigger `GET /api/agents` once so default specialists are seeded for the workspace!
   - Update `LaunchCard.tsx` primary CTA (`"Review launch swarm"` / `"Add the first work item"`) so when a Launch Swarm Brief is staged right below it (or via `#swarm-panel` scroll/focus), the arrival experience flows straight into 1-click swarm execution with coherent `10px` radius `DESIGN.md` styling!

---

## Global Acceptance Gates (Controller Verifies All Before Landing)

1. Pairwise file overlap across WS1..WS4 branches = `0` (`comm -12`).
2. Secret scan across all diffs = `0` matches.
3. Every pure test file (`node --test test/*.test.mjs`) passes (`0` failures).
4. `npx tsc --noEmit`, `npx eslint` on all modified/new TS/TSX files, and `npx next build` exit `0` on the integrated tree.
5. Browser + API verification against live `next dev` with a signed-in owner session:
   - `/agents` renders Chief + 4 Supabase-backed specialists in `DESIGN.md` tokens (`0` emoji).
   - `/work` displays `SwarmPanel`, stages/composes a 4-specialist brief (`$0` spent while `proposed`), approves & runs all 4 specialists in parallel with real `tool_call` events (`web_search`/`webfetch`/`write_deliverable`), and renders the synthesized deliverable!
