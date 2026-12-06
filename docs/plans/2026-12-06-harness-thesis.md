# Dock: the harness thesis

Status: doctrine for review. Written 2026-12-06 against `origin/main` (`c1c39b9`).
Inputs: Andrei repo audit (same day), Bonnet Macro teardown (same day), `macro.com` + `macro-inc/macro`, existing plans in `docs/plans/`.

---

## 1. The one-line verdict

**Dock is currently a dashboard over an agent loop. To be the best harness on the planet it has to become the loop itself — the control plane any agent plugs into, with governance nobody else has.**

Macro is a *workspace where agents live in the graph of work*: mail, chat, docs, tasks, calls, CRM, all `@`-linked, one memory. We should not build that. A one-person company cannot maintain a mail client, a CRM, and a call recorder, and a five-person team already has them.

Dock wins on the inverse claim: **your work and your agents are already scattered — Dock is the one place they get pointed at a goal, budgeted, approved, and proven.** That is a harness, not a workspace. Everything below serves that sentence.

---

## 2. What Macro gets right (and what we take)

| # | Macro pattern | Why it matters for a solo founder | Dock surface it maps to | Verdict |
|---|---|---|---|---|
| 1 | **Two-way MCP.** Workspace is an MCP server (`mcp-server.macro.com/mcp`); their daemon `macrod` lets Claude Code / Codex / Cursor / Hermes run *inside* the workspace. | The founder already has agents they trust. Forcing them into a new chat box loses them. Let their agent read the queue and file work back. | New `app/api/mcp/route.ts` + workspace-scoped token. Nothing exists today (`git grep -i mcp origin/main` returns docs only). | **Build first** |
| 2 | **Entity graph + `@`-mention context pinning.** Any doc/task/thread/conversation is an addressable object; mentioning it hands the agent that exact item, not a title. | Kills "re-explain the company every session." Turns a brief into a set of resolved references, which is also what makes runs auditable. | `lib/briefs*`, `lib/task-runs.ts`, `components/work/SwarmPanel.tsx`; add stable refs + an `@` picker in every prompt box. | Build (Wave 2) |
| 3 | **One "today" list + agent summary of it.** Home is a single list beside an agent's read of the day. | The current `/work` is an 885-line client with board, rails, intel, calendar, goals. It violates our own DESIGN.md ("Decide", not "dashboard"). | `app/work/WorkClient.tsx` → Today (≤3 decisions, 1 live swarm, spend) + tabs for the rest. | Build now (S) |
| 4 | **Signal / Noise inbox.** Triage, not chronology: threads tagged and split by whether a human must act. | Review bandwidth is the bottleneck once swarms run. A decision queue without triage becomes another inbox to ignore. | `components/inbox/DecisionCard.tsx`, `lib/inbox-query.ts`; add a triage lane for PRs, mail, webhooks. | Adopt, narrowed |
| 5 | **Bring-your-own agent as a first-class worker**, model choice carried per conversation. | The harness must be model-agnostic to survive model cycles; Shipyard Inference already makes routing a config, not a rewrite. | `lib/runtimes/`, `lib/agents*`; add an external-agent adapter (Hermes first, then Claude Code/Codex). | Build (Wave 1) |
| 6 | **Portable memory in plain markdown** + open source as a *trust feature*. | Our knowledge layer is already OKF markdown (`lib/knowledge-store.ts`, `lib/knowledge-schema.ts`) — we are closer than Macro. We just never sold it. | `dock export` → git repo of knowledge, briefs, ledger. README section "own your swarm state". | Build (S) |
| 7 | **Event-triggered routines** on any entity change, not just schedules. | "When a decision resolves, launch the next swarm" is the compounding loop. We shipped verified webhooks (`lib/listeners.ts`) — extend to internal events. | `lib/listener-rules.ts` + internal event bus. | Build (Wave 3) |
| 8 | **Agent-native onboarding.** Macro literally publishes an agent signup URL and hands out an SDK token. | Distribution: agents will be the ones installing software. `dock init --agent` should be the first line of our README. | `cli/`, `bin/shipyard.js`, invites (`lib/invites.ts`). | Build (S) |

---

## 3. What we refuse to copy

1. **The suite.** Mail, chat, calls, CRM, databases. ~14 product areas, 11.5k commits, 36 contributors. A solo founder cannot maintain it, and it contradicts the five-surface IA we just paid for. Integrate via connectors; keep the data where it lives.
2. **AGPL.** Macro uses copyleft as a moat against hyperscalers. We are MIT and should stay MIT: distribution and embedding are worth more to us than license leverage.
3. **Agent-as-chat-participant without governance.** Macro's agents post in channels. Ours must post a *brief, a budget, and a receipt*. The moment Dock agents are just another chat participant, the product has no reason to exist.
4. **Monthly usage pools as the cost story.** Per-swarm / per-agent budget with an approval gate is the honest unit. Do not replace it with a plan-level pool.

---

## 4. The five hard truths (from Andrei's audit, 2026-12-06)

1. **Every working tree is stale.** `design/onboarding-refine` is 39 commits behind `origin/main`; local `main` is 56 behind. Any agent that starts here sees a product that no longer exists (Bonnet could not find `/api/swarm` at all). All new work branches from `origin/main`.
2. **"Swarm" is a fan-out of four hardcoded prompts.** `lib/launch-swarm.ts` assigns the same scout/builder/deal-flow/baron prompts to every goal, including a bugfix. `lib/worker.ts` caps workers at 4 steps / 1.2k output tokens. No DAG, no dependencies, no shared blackboard, no re-planning.
3. **"Small teams" is not true yet.** `db/migrations/0001_tenancy.sql` puts `owner_id uuid not null unique` on workspaces with owner-only RLS. Invites create *isolated solo* workspaces. Two co-founders cannot share an inbox, a brief, or a budget.
4. **Execution dies with the browser tab.** Runs execute inside the SSE request (240s cap) or a 3-runs/minute cron. Closing `/work` mid-swarm stalls synthesis.
5. **Prod is split-brain.** Tasks, schedules and skills still read local JSON or shell out to `openclaw`/`gog` CLIs; Inbox and Calendar silently return `[]` on Vercel. The Google OAuth work in `c1c39b9` is only half-wired.

None of these are cosmetic. Truths 2–4 are the difference between "an agent dashboard" and "a harness."

---

## 5. What "best harness on the planet" must mean (measurable)

| Contract | Target | Today |
|---|---|---|
| **Time to first swarm** — one sentence → 4 specialists producing a cited deliverable | < 60s | close on good paths; blocked by onboarding/queue friction |
| **Any agent** — Hermes / Claude Code / Codex attaches, reads the queue, submits work, receives approvals without a browser | required | impossible (no MCP, no scoped token) |
| **Real team** — 2–5 seats, one workspace, roles, shared inbox, per-member budgets | required | impossible (schema) |
| **Durable** — close the tab; swarm completes; you are notified | required | no |
| **Accountable** — every run has owner, budget, cited sources, artifact hash, public receipt | partial (`/s/[token]`, hash-bound inbox) | promising |
| **Compounding** — knowledge + skills measurably improve the next swarm (approval rate, cost/deliverable) | unmeasured | unmeasured |

The moat is the last line. Anyone can run four prompts in parallel; almost nobody can show that run #20 is cheaper and better than run #1 because the workspace learned.

---

## 6. Sequence

**Wave 0 — Truth (this week, S).** Fast-forward the canonical checkout to `origin/main`; retire stale workstream branches; delete or finish half-wired surfaces (Gmail/Calendar/Skills/Tasks). No new feature ships on top of a split-brain base.

**Wave 1 — Plug in (2 weeks).** Workspace-scoped agent tokens (`0020_agent_tokens.sql`), `app/api/mcp/route.ts` with read-first tools (`list_decisions`, `get_brief`, `search_knowledge`, `submit_run`), `dock init --agent`, and a Hermes adapter in `lib/runtimes/`. Demo: Halsey asks Hermes "what needs me today?" from a terminal and approves a brief without opening Dock.

**Wave 2 — Real teams (2–3 weeks).** `0021_workspace_members.sql` (owner/admin/member + RLS), invites join an existing workspace, shared inbox with assignment, per-member and per-swarm budgets.

**Wave 3 — Durable DAG swarms (3 weeks).** Chief-planned 1→N specialist DAG with dependencies and a shared blackboard; durable queue execution decoupled from HTTP; 10–12 worker steps with a 4k output budget; re-plan on failure.

**Wave 4 — Proof (ongoing).** Cost per accepted deliverable, approval latency, citation coverage, repeat-swarm rate; `dock export` for portability. Sell the receipts, not the panels.

---

## 7. First build (recommended)

**Wave 1, MCP + scoped tokens.** Additive, no schema risk beyond one table, and it makes every other agent (Hermes, Andrei, Bonnet) able to work *inside* Dock instead of guessing from git. It is also the single clearest thing Macro has that we do not.

Definition of done: an external MCP client authenticates with a workspace token, lists today's decisions, reads one brief with its runs, searches knowledge, and files a new run — no browser, every call audited in `ledger_entries`.

**Current blocker to starting:** the canonical checkout is stale and dirty. Wave 0 comes first, or the work happens in `~/dock-harness` (clean worktree off `origin/main`).
