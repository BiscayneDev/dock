# Dock — CLAUDE.md

## What This Is
Dock is an open-source agent harness for entrepreneurs scaling with AI crews (`https://dock-harness.vercel.app`): humans define goals and budgets, a 4-specialist swarm (`Researcher`, `Builder`, `Growth`, `Ops`) executes with real web tools over live SSE, and a workspace Chief of Staff synthesizes the verdict into executable follow-up loops.

## Stack
- **Framework:** Next.js 16 (App Router), React 19, TypeScript strict, Node 25
- **Design System:** `DESIGN.md` — neutral `#0A0A0B` canvas, `#0E0E10` hairline panels, Geist + Geist Mono, zero decorative emoji, at most one solid light `.dock-action` primary CTA per view
- **Data:** Postgres via Supabase with row-level security (`db/migrations/`); Beacon OKF v0.3 knowledge store (`public.knowledge_documents`)
- **Inference & Payments:** Shipyard Inference (`model: "auto"` via Jev auto-tiering), MoonPay Commerce + x402 USDC via PayBox (no Stripe)
- **Deploy:** push to `main` auto-deploys on Vercel (`dock` → `dock-harness.vercel.app`)

## Key Commands
```bash
export PATH="/opt/homebrew/Cellar/node/25.4.0/bin:$PATH"
npm run dev                         # Dev server → localhost:3000
node --test test/*.test.mjs         # Pure-module unit suite
npx tsc -p tsconfig.json --noEmit   # Typecheck
npm run build                       # Production build gate (always run before push)
```

## Six Primary Surfaces (Desktop Rail & Mobile Bottom Nav)

| Surface | Route | Holds |
|---|---|---|
| **Inbox** | `/inbox` | Approvals, proposed briefs, alerts, and completed run verdicts (`?filter=all\|needs-you\|running\|done`) |
| **Work** | `/work` | Live SSE Swarm Command Deck, Kanban Board, and GitHub Projects (`?tab=swarms\|board\|projects`) |
| **Chief** | `/assistant` | Executive-brief conversation with the workspace Chief of Staff (`?prefill=`) |
| **Agents** | `/agents` | Crew roster, roles, monthly caps, and knowledge scopes |
| **Knowledge** | `/knowledge` | Beacon OKF library (`?type=skill\|domain\|data_access`) and curator proposal/flag queue (`?tab=library\|curation`) |
| **Settings** | `/settings` | `Connections` · `Billing & usage` · `Automation` · `Workspace & devices` (`?tab=`) |

Public routes:
- `/` — Product landing (`DigitalWave` framed hero)
- `/login` — Email OTP sign-in
- `/s/[token]` — Read-only shareable Swarm Receipt (explicit owner opt-in + 96-bit secret nonce verified via `timingSafeEqual`)

Bookmark-safe `307` redirects (zero 404s):
`/dashboard`, `/tasks`, `/work/missions`, `/projects`, `/activity`, `/alerts`, `/conversations`, `/messages`, `/memory`, `/skills`, `/agents/skills`, `/docs`, `/intel`, `/calendar`, `/company`, `/treasury`, `/costs`, `/schedules`, `/shipwright`, `/chat`, `/setup` all redirect (`307`) to their canonical surface + tab. `/projects/[name]` remains live as the clickable Project War Room.

Keyboard shortcuts:
- `⌘K` / `Ctrl+K` — Open Command Palette (never bind `⌘P`, which hijacks browser Print)
- `⌘J` / `Ctrl+J` — Jump to Chief (`/assistant`)

## Architecture Rules
- **Chief of Staff identity:** Never hardcode a literal chief name; resolve it from `agents` (`kind = 'chief_of_staff'`) and `lib/chief-key.ts`.
- **Brief & ledger invariants:** Proposed briefs spend `$0.00` until approved; only an approved brief creates `task_runs`; ledger is append-only.
- **Model routing:** Send `model: "auto"` to Shipyard Inference so Jev selects the tier/model per call; never hardcode per-agent model tables in the app.
- **No Stripe:** Crypto-first via MoonPay Commerce and x402 USDC (Solana first, then Base) with PayBox credentials.
- **Pure modules:** Keep pure logic in `lib/` free of repo/DB imports so `node --test test/*.test.mjs` runs directly under Node 25.
