# Dock dogfood: first workflow, observations, first move

Date: 2026-12-07. Owner: andrei. Status: discovery, not approved for build.

## Workflow chosen

"Founder who already has a repo and customers hands Dock one real fix and gets
back a reviewable PR plus a short decision."

Concrete instance: a customer-visible mobile layout bug in BiscayneDev/dock
(empty Revenue rail card wraps to 3 lines at 390px). Driven the way an
external founder agent would: owner mints a scoped token, agent calls Dock
over MCP, stages a brief, then waits for approval and results.

Why this one: it is the wedge in the brief (existing repo, existing users,
work that must cross a finish line), it has an objective done-state (PR exists,
tests green), and it is cheap to verify.

## What actually happened (production, $0 spent)

1. Token mint (owner session) and MCP tools/list: worked.
2. dock_stage_brief: worked. Routed to one specialist (builder), $1.00 cap,
   state proposed, $0 spent. Good: it did not fan out a 4-role venture swarm
   for a bug fix.
3. dock_today: returned `activeBriefs: []` while two proposed briefs existed.
   Cause: it selected `project_briefs.spent_cents`, a column that does not
   exist, and dropped the error. An agent trusting this would stop work.
4. dock_get_brief: failed outright on the same column. The agent cannot read
   back the brief it just created. Handoff is broken in both directions.
5. Stopped at the approval gate. Approving would spend up to $1 and the
   approval request could not be delivered to a human in this session, so
   the run was not started.

## What the production data says

Queried the production Dock database directly:

- task_runs: 0 rows, ever. No run has been executed in production.
- project_briefs: 2, both still `proposed`. No brief has ever been approved.
- decisions: 0. The decision inbox has never held a real decision.
- ledger: 2 `brief_proposed` rows, $0 spend.
- Chief chat (16 conversations), founder interventions observed:
  - "Walk me through today's brief." Chief answered as a generic model with
    no workspace context ("I don't have access to any brief... knowledge last
    updated April 2024"). Human gets nothing.
  - "Most popular personal AI assistant products": empty assistant reply; the
    founder re-sent the same prompt; still no answer. Retry, then abandon.
  - T3 conversations: "repository knowledge is not available on this server,
    and I can't confirm whether Dock is connected."

Counts for the tracked metrics so far:

- Repeated completion: 0 of 0 runs (none attempted in production).
- Human interventions observed: 3 (one re-prompt of an empty answer, one
  context-free answer, one dead-end "not connected"), plus 1 from this
  dogfood (agent told "no active briefs" when there were two).
- Actual spend: $0.00 through Dock runs.

## Read

Dock's surfaces are ahead of its engine. The brief's north star (outcome in,
decision inbox and evidence out) has never completed once in production. The
babysitting today is not "too many approvals"; it is that the founder has to
notice silence, re-ask, or supply context Dock already has. Reliability and
handoff come before any new surface.

## First move (smallest change, most babysitting removed)

1. Done, in PR: make the external-agent reads honest (dock_today,
   dock_get_brief) and fail loudly instead of returning a false empty answer.
   Adds a schema-contract test that catches this class of bug.
2. Next, pending one approved $1 run: execute this exact workflow end to end
   once, owner-approved, and record each place a human had to step in. The
   execution path (approve brief -> /api/worker/tick cron -> builder ->
   propose_github_pr -> critic gate -> decision) has zero production evidence.
   I expect breakage there; fix what breaks before anything else.
3. Ground Chief in workspace state: "today's brief" must read briefs,
   decisions and runs, and an empty model reply must surface as an error with
   a retry, never as a blank bubble.

## Cut or defer

- Defer: Revenue Rail payment demo, more MCP tools, inline previews polish,
  Tender, portal, Lyber, mobile app. None matter until one run completes.
- Cut from the first flow: Dinghy remote, Buoy, x402 checkout. Inference stays
  only as the cost meter on the run.
- Cut: 4-role venture swarm as the default for repo work (already routes to
  builder; keep it that way).

## Evidence that would change course

- If the approved run completes cleanly with zero human rescue, the engine is
  fine and the gap is discovery/onboarding: shift to getting a second founder
  workspace live.
- If builder output is consistently not mergeable (critic gate P0s every
  time), the wedge is wrong for code: try "research-to-decision" (one
  evidence-backed decision memo) as the first bounded responsibility instead.
- If founders never approve staged briefs (approval itself is the drop-off),
  the problem is trust and preview, not execution: invest in the decision card.

## Responsibility Dock has earned next

None yet. Earned only after 3 consecutive owner-approved runs of this workflow
complete with a PR, green tests, and no human rescue. Then: "Dock may stage
and run repo fixes under $1 each without per-run approval, PR still requires
merge approval."
