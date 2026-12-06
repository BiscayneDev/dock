<div align="center">

# Dock

### The open-source agent harness for entrepreneurs scaling with AI crews.

Stage a 4-specialist swarm at `$0.00`, approve the spend cap, watch live web research stream in real time, and act on your Chief of Staff's synthesized verdict in one click.

[Live App](https://dock-harness.vercel.app) · [Design Guide](DESIGN.md) · [Quickstart](#quickstart) · [Surfaces](#six-surfaces) · [Architecture](#how-a-swarm-runs)

<br>

<img src="https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=nextdotjs" alt="Next.js 16" />
<img src="https://img.shields.io/badge/React-19-111111?style=flat-square" alt="React 19" />
<img src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript strict" />
<img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square" alt="MIT License" />

</div>

<br>

## Why Dock

Founders don't want 24 settings tabs or blank chat boxes — they want an executive harness where rough goals become verified deliverables under hard spend caps:

| Without Dock | With Dock |
|:---|:---|
| Blank chat prompt after onboarding | Auto-staged `$0.00` 4-specialist launch brief ready for 1-click approval |
| Opaque background spinner for 45 seconds | Live SSE stream of every `web_search`, `webfetch`, and specialist draft |
| Four disconnected agent wall-of-text replies | Chief of Staff executive verdict + 3 one-click follow-up actions |
| Surprise API bills and unbounded loops | Per-brief USD caps, step limits, and metered Shipyard Inference receipts |
| Context lost after every run | One-click **Save to Knowledge** writes human-reviewed Beacon OKF docs recalled on future runs |

<br>

## Six Surfaces

Dock consolidates the entire workspace into **six calm surfaces** on both desktop and mobile (`⌘K` opens the Command Palette, `⌘J` jumps straight to Chief):

| Surface | Route | Purpose |
|:---|:---|:---|
| **Inbox** | `/inbox` | Decisions waiting on you: proposed briefs, spend approvals, alerts, and run outcomes |
| **Work** | `/work` | **Swarms** command deck, **Board** kanban, and **Projects** CI health + War Room |
| **Chief** | `/assistant` | Direct executive-brief conversation with your Chief of Staff |
| **Agents** | `/agents` | Crew roster, specialist roles, monthly caps, and knowledge scopes |
| **Knowledge** | `/knowledge` | Beacon OKF library (`Skills`, `Domain`, `Data access`) and curator proposal queue |
| **Settings** | `/settings` | `Connections` · `Billing & usage` · `Automation` · `Workspace & devices` |

Completed swarms can also mint an opt-in, cryptographically verified **Public Swarm Receipt** (`/s/<token>`) to share deliverables, tool trails, and metered costs with partners or investors without requiring sign-in.

All legacy deep links (`/tasks`, `/projects`, `/alerts`, `/activity`, `/memory`, `/skills`, `/costs`, `/schedules`, etc.) respond with `307` redirects to their canonical surface and tab so existing bookmarks never 404.

<br>

## How a Swarm Runs

```
Goal / Venture Brief
        │
        ▼
┌───────────────────────────────────────────────────────────┐
│ 1. Proposed Swarm Brief ($0.00 spent · $0.40–$2.00 cap)   │
│    Researcher · Builder · Growth · Ops                    │
└───────────────────────────┬───────────────────────────────┘
                            │  Owner clicks "Approve & run"
                            ▼
┌───────────────────────────────────────────────────────────┐
│ 2. Parallel Bounded Tool Loop (POST /api/swarm/stream)    │
│    Live SSE: run_status → tool_step (web_search/webfetch) │
│    Metered via Shipyard Inference (model: "auto" / Jev)   │
└───────────────────────────┬───────────────────────────────┘
                            │
                            ▼
┌───────────────────────────────────────────────────────────┐
│ 3. Chief of Staff Synthesis + Executable Next Moves       │
│    • Save to Knowledge (Beacon OKF human-reviewed doc)    │
│    • Stage follow-up swarm ($0 proposed brief)            │
│    • Open with Chief (/assistant?prefill=...)             │
│    • Share receipt (/s/<38-char verified token>)          │
└───────────────────────────────────────────────────────────┘
```

<br>

## Quickstart

Requires **Node 25+** (or Node 20.9+) and a Supabase project (`db/migrations/`).

```bash
git clone https://github.com/BiscayneDev/dock.git
cd dock
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to sign in, complete the 60-second venture onboarding, and launch your first 4-agent swarm on `/work`.

### Verification & Build Gate

```bash
node --test test/*.test.mjs         # Pure-module unit tests
npx tsc -p tsconfig.json --noEmit   # Strict TypeScript check
npm run build                       # Next.js production build
```

<br>

## Connect an agent (MCP)

Dock is the control plane, not the only agent. Mint a workspace-scoped token (`POST /api/agent-tokens`) and point any MCP client at `POST /api/mcp` — Hermes, Claude Code, Codex, Cursor. It can read today's decisions, open a brief, search knowledge, and file budgeted runs through the same queue and approval path as the UI. See [docs/mcp.md](docs/mcp.md).

<br>

## Stack & Ecosystem

Dock is part of the [Open Shipyard](https://openshipyard.xyz) family alongside [Dinghy](https://getdinghy.sh) (iMessage personal agent), [Shipyard Inference](https://shipyard-inference.vercel.app) (zero-markup OpenAI-compatible router with Jev auto-tiering and x402 USDC channels), and [Buoy](https://openshipyard.xyz/buoy) (x402 API proxy & marketplace).

- **Framework:** Next.js 16 (App Router), React 19, TypeScript strict, Tailwind CSS 4
- **AI SDK:** Vercel AI SDK v6 (`streamText` / `generateText` bounded tool loops)
- **Persistence:** Supabase Postgres with RLS + Beacon OKF v0.3 markdown knowledge documents
- **Payments & Credentials:** PayBox, MoonPay Commerce, and x402 USDC (Solana & Base)

<br>

## License

[MIT](LICENSE)
