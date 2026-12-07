# Macro Steals: Agent Signup Funnel & Central Creator Permission Inheritance

**Date:** 2026-12-06  
**Base:** `origin/main` (`b0908cd`)  
**Scope:** Implement Items 1 and 2 below; enforce Item 3 as a standing architectural rule on every touched module.

---

## Context & Wedge

Macro (`macro.com`) unifies team memory across email, chat, docs, tasks, and CRM, and exposes a friction-free `/app/signup/agent` funnel that hands external AI agents an SDK token and onboarding manifest without forcing a human through browser signup.

Dock does **not** chase workspace suite breadth (mail/chat/CRM) or SEO comparison pages. Dock's wedge remains **governed execution + venture revenue** (budgeted multi-agent swarms, verifiable deliverables, human confirmation gates, USDC `x402` / MoonPay Commerce rails). Two Macro mechanics sharpen that wedge immediately:

1. **Zero-human Agent Signup Flow (`/api/agents/signup` + `/agents.md` + `/llms.txt` + `/` agent banner):** any external coding/ops agent (Hermes, Claude Code, Codex, Cursor, OpenCode) given **only** the Dock base URL discovers the onboarding contract, registers itself as a first-class workspace agent, receives a revocable workspace-scoped `dock_…` SDK token + machine-readable manifest, and executes its first authenticated MCP or REST call without human intervention.
2. **Central Creator Permission Inheritance (`lib/creator-permissions.ts` + `lib/creator-permissions-server.ts`):** one central permissioning rule across the entire harness — **every specialist agent acts with the permissions and connected integrations of the user who spawned it (`creatorUserId`), with zero per-agent or per-tool ACLs.**
3. **Single Workspace Memory Source (Directional Rule):** every touched module reads/writes workspace memory exclusively through the canonical Supabase workspace stores (`public.knowledge_documents` via `lib/knowledge-store.ts` and `public.memory_items` via `lib/specialist-craft-server.ts`) — never new per-surface JSON files or separate agent-memory silos.

---

## Audit Findings on `origin/main` (`b0908cd`)

### Gap Audit — Item 1 (Agent Signup)
- `ad00743` and `a0dc370` added `public.workspace_agent_tokens` (`db/migrations/0020_workspace_agent_tokens.sql`), `POST /api/agent-tokens` (human cookie session required), and `POST /api/mcp` (`dock_today`, `dock_list_decisions`, `dock_get_brief`, `dock_search_knowledge`, `dock_list_agents`, `dock_file_run`).
- **Missing today:**
  - `/agents.md` and `/llms.txt` return `307 -> /login` (blocked by `proxy.ts`, no route handlers).
  - `/` (`app/page.tsx`) has no machine-discoverable `<link>` or visible banner pointing visiting agents to `/agents.md` and `/api/agents/signup`.
  - No `/api/agents/signup` or `/api/agents/me` endpoint exists; `POST /api/agent-tokens` requires a browser session cookie and does not create a first-class `public.agents` identity row.
  - `dock_file_run` in `app/api/mcp/route.ts` requires the caller to pass an existing `agentKey`, rather than defaulting to the signed-up agent's own registered `runtime_agent` identity.

### Gap Audit — Item 2 (Central Creator Permission Inheritance)
Auditing `lib/worker.ts`, `lib/worker-tools.ts`, `lib/chief-chat-tools.ts`, `lib/tool-permissions.ts`, `lib/briefs-store.ts`, `lib/queue.ts`, `lib/connector.ts`, and `lib/agent-flags.ts` exposed five per-surface / per-agent permission divergences:
1. **Per-agent `explore` demotion overriding `build` runs (`lib/queue.ts:182`, `lib/briefs-store.ts:397`, `lib/connector.ts:240`, `app/api/runs/route.ts:185`):** `enqueueRun` evaluated `if (input.explore)` *before* `input.mode`, and `approveBrief` passed `explore: await resolveAgentExplore(agentKey)` (reading single-tenant `data/agents.json` + hardcoded template `explore: true` on `scout`/`researcher`). Even after a founder approved a `"build"` brief, `scout` was forced into `"explore"` mode where `webfetch`, `memory`, `write_deliverable`, `flag_knowledge`, and `inspect_workspace` were denied — contradicting Scout's own primary-source charter (`lib/specialist-craft.ts`).
2. **Chief-only tool gating inside `lib/worker.ts:470`:** `inspectWorkspace` (`inspect_workspace`) and `stageSwarmBrief` (`stage_swarm_brief`) were wrapped in `...(isChiefRun ? { ... } : {})`, withholding both tools from non-Chief specialists even though `PERMISSIONS.build` allows them.
3. **Missing Google Calendar & Gmail inheritance on worker specialists (`lib/worker.ts` vs `lib/chief-chat-tools.ts`):** Chief in `/assistant` could query the creator's connected `google_calendar_events` and `gmail_search` (`workspace_google_connections`), whereas spawned specialists in `lib/worker.ts` had no access to those tools.
4. **Hardcoded `allowGithubEnvFallback: false` & scattered credential lookups (`lib/worker.ts:343,407,446`):** `lib/worker.ts`, `lib/chief-chat-tools.ts`, and `app/api/mcp/route.ts` each resolved Shipyard, GitHub, Google, and Commerce credentials separately instead of resolving a single `CreatorPermissionEnvelope` from the spawning user (`actingAs ?? agent.config.createdBy ?? token.created_by ?? workspace.owner_id`).
5. **Ad-hoc per-agent `deny`/`ask`/`allow` plumbing on runtime workers:** runtime callsites had no single enforcement point stating that all specialists in a given workflow stage (`plan` | `build` | `explore`) share the exact same creator-inherited capability envelope.

---

## Implementation Plan

### Workstream A — Central Creator Permission Inheritance (Item 2)
1. **`lib/creator-permissions.ts` (pure, zero-import, `node --test` compatible):**
   - `resolveCreatorUserId({ runActingAs, agentConfig, tokenCreatedBy, workspaceOwnerId })` — deterministic resolution of the human/workspace principal whose permissions a specialist inherits.
   - `resolveInheritedRunMode({ explicitMode, column })` — stage-of-work lifecycle mode (`plan` | `build` | `explore`) determined strictly by the run/task stage, **never** by agent role/key (`no per-agent or per-tool ACLs`).
   - `CREATOR_PERMISSION_INHERITANCE_RULE` — canonical charter rule injected across specialists in `lib/specialist-craft.ts`.
2. **`lib/creator-permissions-server.ts` (central server resolver):**
   - `resolveCreatorPermissions(admin, { workspaceId, creatorUserId, runBudgetRemainingCents })` loads the creator's identity (`isInstanceOwnerEmail`) and all workspace-connected integrations (`shipyard`, `github`, `google`, `commerce`, `buoy`) in one parallel pass.
3. **Unify `lib/tool-permissions.ts`, `lib/worker-tools.ts`, `lib/worker.ts`, `lib/chief-chat-tools.ts`, `lib/queue.ts`, `lib/briefs-store.ts`, `lib/connector.ts`, `app/api/runs/route.ts`, `app/api/agents/route.ts`:**
   - Add `google_calendar_events` and `gmail_search` (gated by `googleEnabled` on `WorkerToolsContext` so bare unit-test calls preserve their exact baseline keys; allowed in `plan`, `build`, and `explore` read modes, and added to `PERMISSIONS` + `test/tool-permissions.test.mjs`).
   - Remove `if (isChiefRun)` gating around `inspectWorkspace` and `stageSwarmBrief` in `lib/worker.ts` so every specialist inherits them in `build` mode (`inspect_workspace` also in `plan`).
   - Fix `lib/queue.ts` so explicit `input.mode` always wins (`resolveRunMode({ mode: input.mode, explore: input.explore })`), and remove per-agent `resolveAgentExplore(agentKey)` demotions from `approveBrief`, `submitConnectorRun`, `POST /api/runs`, `schedules/tick`, and `webhooks/[token]`.
   - Stamp `config.createdBy = user.id` whenever a user creates a specialist via `POST /api/agents` or `POST /api/agents/signup`.

### Workstream B — Agent Signup Funnel & Discoverability (Item 1)
1. **`lib/agent-signup.ts` (pure, zero-import) & `lib/agent-onboarding-doc.ts`:**
   - Strict input normalization (`validateAgentSignupInput` — accepts `{}` up to full metadata `{ name, role, persona, client, scopes, building, goal, claimEmail }`), bounded sliding-window rate limiter (`checkAgentSignupRateLimit`), synthetic sandbox email builder (`agent+<slug>-<nonce>@agents.dock.local` — guaranteed never to match `DOCK_OWNER_EMAIL`), and `buildAgentOnboardingManifest`.
   - Markdown generator for `/agents.md` and plain-text index for `/llms.txt` following `references/agent-discoverability.md` (idempotent probe -> signup -> authenticate -> verify loop + machine-readable error codes).
2. **Routes & Proxy Gate (`Zero DDL required` — reuses live `public.users`, `public.workspaces`, `public.agents.config`, `public.workspace_agent_tokens`):**
   - `app/api/agents/signup/route.ts`:
     - `GET`: public JSON schema + quickstart contract (`200`).
     - `POST`:
       - **Authenticated caller (browser session OR existing `Bearer dock_…` token with `file_run`):** registers the new specialist in the caller's workspace with `config.createdBy = creatorUserId`, mints a per-agent `dock_…` token (`created_by = creatorUserId`), links `config.tokenId = tokenRow.id`, and returns `201` with `{ token, agent, record, manifest }`.
       - **Zero-human caller (no cookie, no bearer):** provisions an isolated sandbox user + workspace (`admin.auth.admin.createUser`), seeds Chief of Staff + registers the signing-up agent as a first-class row in `public.agents`, mints a workspace-scoped revocable `dock_…` token (`scopes: ["read", "file_run"]`), and returns `201` with `{ token, agent, record, manifest }`.
   - `app/api/agents/me/route.ts`:
     - `GET`: returns the authenticated agent's identity, workspace summary, granted scopes, and inherited creator capability status (`shipyard`, `github`, `google`, `commerce`, `knowledgeDocs`).
     - `DELETE`: self-revokes the calling `dock_…` token (`revoked_at = now()`).
   - `app/agents.md/route.ts` & `app/llms.txt/route.ts`: public `text/markdown` and `text/plain` docs.
   - `app/api/mcp/route.ts`: enrich `authenticate()` to resolve the token's linked `agent` row (`config->>tokenId` / `label`), expose `dock_whoami`, and let `dock_file_run` default `agentKey` to the calling agent's own `runtime_agent` when omitted.
   - `proxy.ts` & `lib/owner-gate.ts`: open exact `/agents.md`, `/llms.txt`, `/api/agents/signup`, and bearer-gated `/api/agents/me`.
   - `app/page.tsx` & `app/landing.module.css`: add a quiet, monochrome, zero-emoji agent onboarding banner + `<link rel="alternate" type="text/markdown" href="/agents.md" />` + footer link.

---

## Verification & Acceptance Bar

1. `node --test test/*.test.mjs` — all unit suites green, including new `test/agent-signup.test.mjs` and `test/creator-permissions.test.mjs`.
2. `tsc -p tsconfig.json --noEmit` & `npm run build` (Node 25) — zero errors.
3. Deploy to `BiscayneDev/dock` `main` -> verify Vercel `Production=READY` on exact SHA.
4. **Fresh-Agent Acceptance Test:** spawn an isolated subagent given **only** `https://dock-harness.vercel.app` (zero repo context, zero cookies, zero pre-existing tokens) and verify it discovers `/agents.md` / `/api/agents/signup`, signs itself up, and completes authenticated `/api/agents/me` + `/api/mcp` (`dock_today` & `dock_list_agents`) calls without human intervention; then clean up any smoke-test rows on `hqnhbaxmxlmoudllgyuv`.
