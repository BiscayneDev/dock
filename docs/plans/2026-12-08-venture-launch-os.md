# Dock Venture Launch OS — 100x Post-Onboarding Experience Plan

**Date:** 2026-12-08
**Goal:** Transform Dock from a blank-prompt swarm dispatcher into the guided Venture Launch OS founders use to go from raw idea → validated positioning → company identity → shipped MVP → first paying customers.

## Why Today's Post-Onboarding Flow Breaks

1. **Dead-end primary CTA:** After completing `/onboarding?mode=venture`, `LaunchCard` renders `"Stage first swarm brief"` which only calls `swarmComposerRef.current.focus()` on an empty text input (`Describe an objective to stage a 4-agent swarm...`).
2. **Silent auto-propose skip:** `SwarmPanel` gated `autoProposeLaunch` on `briefs.length === 0`. Any founder creating a new venture inside an existing workspace saw old unrelated swarms and zero proposed brief for their new venture.
3. **Lost venture context:** `writeLaunchArrival(workspaceId, draft.goal)` dropped `projectId`, `name`, and the Chief of Staff `conversationId` that `POST /api/onboarding { action: "venture" }` just created.
4. **No guided launch journey:** Unlike Cofounder.co's stage-driven launch board (Idea → Identity → Build → First Customers, with explicit User / Agent / Approval ownership), Dock dumped founders onto an unstructured workspace with no help ironing out the idea first.

## Target Architecture (Cofounder-Inspired, Dock DESIGN.md-Native)

Strictly honors `DESIGN.md` (quiet dark workstation `#0A0A0B` / `#0E0E10`, Geist Sans/Mono, hairline borders, teal readiness indicator paired with text, one solid light `.dock-action` primary CTA per decision, zero emoji, zero gradients/glass, zero Stripe — USDC via MoonPay Commerce & x402).

### 1. Pure Playbook Contract (`lib/venture-playbook.ts`)
Zero-import, node-testable module defining the **4-Stage Launch Playbook**:
- **Stage 1 · Idea & Positioning (`idea`)**
  - `idea-workshop` (`user`): Iron out the idea with Chief — sharpens ICP, hair-on-fire problem, paid week-1 wedge, and unfair advantage.
  - `market-teardown` (`agent`): Competitor & market teardown — 1-click stages a tailored Researcher + Ops swarm brief ($0 draft until approved).
  - `offer-and-pricing` (`user`): Lock initial offer & pricing — inline quick-editor that updates venture brief + playbook state.
- **Stage 2 · Identity & Brand (`identity`)**
  - `company-name` (`user`): Pick a company name & tagline — inline editor (syncs `public.projects.name`) + "Ask Chief for 5 names".
  - `brand-and-domain` (`agent`): Domain, handle & brand spec — 1-click stages a tailored Growth + Builder brand/domain swarm.
  - `company-kit` (`approval`): Connect GitHub repo & Dinghy iMessage — live readiness check linking to `/settings`.
- **Stage 3 · Build MVP (`build`)**
  - `mvp-spec` (`agent`): Draft MVP architecture & user loop — 1-click stages Builder + Ops swarm brief.
  - `landing-page` (`agent`): Build landing page & waitlist/checkout — 1-click stages Builder swarm (`render_html_preview` / draft PR).
  - `revenue-rail` (`approval`): Configure USDC revenue rail (x402 / MoonPay Commerce) — live status linking to `/settings` revenue rail.
- **Stage 4 · First Customers (`sell`)**
  - `icp-outreach-list` (`agent`): Build first-25 ICP outreach list & scripts — 1-click stages Growth + Researcher swarm brief.
  - `launch-channels` (`agent`): Draft launch posts & distribution plan — 1-click stages Growth swarm brief.
  - `first-revenue` (`approval`): Approve first outreach & publish — routes to `/inbox` pending decisions.

Plus **Company Identity & Readiness Strip**: Company Name, ICP / Positioning, Domain, Repo, USDC Revenue Rail, Dinghy Messaging.

### 2. Zero-Migration Persistence & APIs (`Workstream A`)
- `lib/venture-playbook-server.ts` — persists structured playbook state in `public.memory_items` (`scope: 'project'`, `type: 'fact'`, `project_id`, prefix `[playbook:v1]`), syncs `public.projects.name` on company-name updates, hydrates live status from `project_briefs`, `venture_profile`, `conversations`, and workspace readiness.
- `GET /api/ventures` — lists workspace ventures with playbook summaries + active venture selection.
- `GET / PATCH / POST /api/ventures/[id]/playbook`:
  - `PATCH`: saves inline user-task answers (`companyName`, `tagline`, `icp`, `offer`, `pricing`, `domain`, `thesisNotes`, `completedTaskIds`).
  - `POST { action: "stage_task_swarm", taskId }`: stages a real `proposed` swarm brief scoped to `project_id = id` ($0 spent until owner approves).
  - `POST { action: "iron_out_idea" }`: ensures a Chief conversation exists for the venture and returns `{ conversationId, assistantUrl }` prefilled with the tailored Idea Workshop prompt.

### 3. Guided Playbook & Idea Workshop UI (`Workstream B`)
- `components/work/VentureSwitcher.tsx` — hairline active-venture header strip with venture switcher (`?venture=<id>`), stage progress badge, and `+ New venture` link.
- `components/work/VenturePlaybook.tsx` — 4-stage horizontal stepper + hairline task list with `User task`, `Agent task`, and `Needs approval` badges, inline editors for user tasks, 1-click `Stage swarm` for agent tasks, and Company Identity strip.
- `components/work/IdeaWorkshopDrawer.tsx` — focused interactive Idea Ironing panel with 3 crisp sharpening questions (ICP, week-1 paid wedge, 10x advantage) + live save to playbook + primary CTA `"Brainstorm live with Chief"` (`/assistant?conversation=<id>&prefill=...`).

### 4. Onboarding Handoff & Upgraded LaunchCard (`Workstream C`)
- `components/onboarding/LaunchCard.tsx` — preserves `{ workspaceId, projectId, ventureName, goal, conversationId }` in `sessionStorage`; replaces dead-end `"Stage first swarm brief"` focus-scroll with `"Iron out idea"` (primary `.dock-action`), `"Stage market teardown"` (real API call), and `"Open Chief thread"`.
- `app/onboarding/page.tsx` — passes `projectId`, `name`, `conversationId` to `writeLaunchArrival` and routes to `/work?venture=<projectId>`.

### 5. Venture-Scoped `/work` & `SwarmPanel` (`Workstream D`)
- `app/work/WorkClient.tsx` — integrates `VentureSwitcher`, `VenturePlaybook`, `IdeaWorkshopDrawer`, and upgraded `LaunchCard`; supports `?venture=<id>` URL state.
- `components/work/SwarmPanel.tsx` — accepts `activeProjectId`, `activeVentureGoal`, and `refreshKey`; filters swarms to the active venture by default (with quiet toggle to view all workspace swarms), fixes `autoProposeLaunch` to check venture-scoped briefs, and adds venture-aware quick-stage chips so the dispatch box is never a blank wall.

## Verification Gates
- `node --test test/venture-playbook.test.mjs` and full `node --test test/*.test.mjs`
- `npx tsc -p tsconfig.json --noEmit`
- `npm run build` with Node 25
- Push to `origin/main` + SHA-verified Vercel production deploy
