# Chief as a daily workspace

## What changed

A founder can review a saved pipeline inside the same conversation, ask for a revision and return to the same artifact after reload. The last step is a proposal for the owner to review. Opening the conversation, reading, editing a temporary draft and recovering a proposal do not approve work.

The historical first-workflow notes raised handoff questions. This slice uses the current stream, review and storage boundaries to test those questions. It introduces no new task queue, approval type, schema, model router or inference provider.

| Reproduced gap | Change | Evidence |
|---|---|---|
| Conversation hydration dropped the saved handle. A preview could be mistaken for the work product. | Hydrate a validated handle in shared.ts and open the existing ArtifactReview from ChatThread or Station. Only one valid, complete local HTML candidate with persisted metadata qualifies. | saved-artifact unit tests and the browser trip from v1 to v2 and back |
| A read or draft could reach the staging tool. A tool-use guard lasted only one invocation. | Bind an explicit Chief handoff to one owner turn. Check both tool and fenced proposal paths. Require existing project and workspace access. | chief-chat-tools and the intercepted stream with a deliberately misbehaving provider |
| Losing the assistant insert left the proposal disconnected from the answer. | Resolve pending project_briefs by the scoped turn ID on conversation GET. Retry repairs the ledger and assistant receipt using existing primary keys. GET never writes. | Real insert fault, independent HTTP clients and a new database session |
| Moving a populated thread could strand a saved version. | Reject a move away from a bound artifact with 409. Exclude a mismatched project from recent artifacts. Allow restoration to the original project. | Route PATCH, GET and list checks against PostgreSQL |
| At 890–1099 CSS pixels the working draft editor was unavailable. | Reuse the same Station editor in a dialog. At 1100 and above it stays beside the conversation. Label it temporary. | Open and close the editor at 890, 1099, 1100 and 1440. Check the revision dialog at desktop widths. |

## Founder acceptance matrix

| Journey | Observable acceptance | Status and next test |
|---|---|---|
| What needs attention today? | On March 1 UTC, Fir at 14 days qualifies, Oak at 13 does not. Elm also qualifies. A separate project contains Ash, Pine and Yew. No private row appears in the model history. | Synthetic two-project test passed. History failure gives 503. Next exercise authorized live retrieval in a test tenant. |
| Research with evidence | Compare two conflicting dated sources, attribute both and mark an unavailable source unknown. | Existing Beacon checks cover unverified links and interrupted answers. Conflict resolution and clickable source review remain open. |
| Draft and revise a partner reply | No delivery, proposal or background task from draft wording. A founder can edit text without spending a task budget. | Tested negative staging and temporary editing. Markdown edits require download. A persistent unsent correspondence draft remains open. |
| Build and revise a pipeline | Keep descending deal value, stage filter and $520 weighted forecast. Add last contact and stale flags. Reload v2 under the same ID and recover v1. | Browser checked rendered rows and filter. Routes covered both benchmark cases, stale revision, lost response and wrong user. The holdout forecast is $280. |
| Delegate one specialist | Stage just one Growth assignment, break the stream, reload and recover the same proposed row. Zero queue rows before owner approval. | Passed. BriefCard links to /work?brief=ID. A run approval links to /inbox?d=ID and has its own hash and version. Next test an approved disposable worker result and receipt from the same thread. |

The browser journey uses four deliberate requests (read, build, revise, propose), zero corrective prompts, zero app switches and one pending approval. It performs zero approvals. The temporary draft was opened and closed during the read. The revision test checks that a typed follow-up survives the modal, then deliberately reloads before sending it. Unsaved composer text across a page reload is outside this guarantee.

## Reproduce on disposable Linux

Use Node 24, repository dependencies and the locked dependencies in scripts/builder-adapter. Set POSTGREST_BIN to a local PostgREST 16.8 executable and CHROME_PATH to a Chromium executable. Run as an unprivileged user without a deployment environment. The fixture creates isolated PostgreSQL 17 storage, random local credentials, actual assistant and ledger migrations and relevant workspace policies. It uses loopback only. No production database URL is needed.

```bash
node --test test/{saved-artifact,artifact-*,brief*,chief-*,decisions,approval*,beacon*,chat-learning,run-learning,desktop-*,typography,specialist-craft,html-preview,preview-*,revise-artifact,inbox-brief,critic-gate,tinker-preview-check,source-recall,knowledge-source-link}.test.mjs
node --test scripts/builder-adapter/{chief,chief-stream}.test.mjs
# With esbuild on NODE_PATH and CHROME_BIN configured for Chrome
node scripts/check-chief-studio.mjs
node scripts/check-preview-loop.mjs
DESKTOP_ONLY=1 node scripts/check-artifact-review.mjs
```

For the browser test, use an isolated copy of the actual assistant page so authentication middleware cannot redirect the synthetic profile. The normal full production build and type check run separately. Start with a free loopback port 3457. Set CHIEF_PROOF to an existing output directory to save screenshots.

```bash
set -eu
lab=$(mktemp -d)
mkdir "$lab/app"
cp -r components lib public desktop package.json tsconfig.json postcss.config.mjs "$lab/"
cp -r app/{assistant,globals.css,layout.tsx} "$lab/app/"
cp -r node_modules "$lab/"
(
  cd "$lab"
  echo 'export default {typescript:{ignoreBuildErrors:true}}' >next.config.ts
  NEXT_PUBLIC_SUPABASE_URL=https://fixture.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=fictional NEXT_TELEMETRY_DISABLED=1 node_modules/.bin/next build
)
"$lab/node_modules/.bin/next" start "$lab" -H 127.0.0.1 -p 3457 &
server=$!
trap 'kill "$server"' EXIT
DOCK_CHIEF_BROWSER=1 node --test scripts/builder-adapter/chief-browser.test.mjs
```

Puppeteer intercepts API requests and buffers the stream. The stream route, tools, conversation detail, artifact GET/POST and brief store execute in Node against local PostgREST. Workspace navigation, identity, brief response wrapper, integration data and provider outputs are simulated. This measures persistence and rendering, not generation quality, streaming latency, external citations, paid inference cost, signed-in Mac behavior or full Supabase parity.

## Release boundaries

- English delegation cues are conservative. Use Propose task for an explicit handoff. An ordinary regeneration may produce a new answer. Retrying a keyed proposal or replaying a stored turn does not grant approval.
- Existing primary keys protect committed effects. Several SQL writes can be interrupted and repaired. There is no single transaction across model execution and persistence. Simultaneous inference before commit can still occur. No claim of exactly-once billing.
- Project movement checks run before PATCH. A concurrent database writer could race the check. Workspace membership RLS on raw messages stays unchanged. Owner-scoped artifact routes protect version retrieval and revision.
- Revert this code commit to roll back. No migration or data cleanup is required. Existing proposals stay visible in Work. Preserve stored history and pending approvals.

## Release review follow-up

The original negative examples did not cover ordinary polite requests. Both “Can you draft a follow-up for Fir?” and “Could you summarize the tracker?” exposed all three action tools to the simulated provider. That reproduced tool availability. No real wallet, tracker or outbound notification was used.

Chief now starts with no permission for these actions. Only a fresh, keyed owner request matching a single supported command can enable one tool. The server filters the offered tool set and its instructions, validates the action arguments again at execution and permits a single attempt. The English command forms are intentionally narrow. Use exact amounts in USDC, omit paylink memos, and make separate requests for separate actions. Existing worker and direct API authorization paths are unchanged.

| Example command | Scope |
|---|---|
| Create a USDC paylink for Fir at 5 USDC | Exact title and price. The existing wallet-backed link constructor runs once. |
| Propose x402 endpoint fir-feed at 5 USDC | Exact slug and price. The generated content is still a proposal for owner review. Existing notification behavior applies. |
| Add a note to weekly tracker item 2: Fir replied | Exact rank and note. Cannot escalate to requesting a start. Existing owner, shared board, enabled automation and revision checks remain in writeProgress. |
| Request start for tracker item 2: Fir replied | Same record checks. A start proposal still needs Inbox approval. |

The explicit tracker command names a rank, not a globally unique card. Tracker choice still uses the existing model-assisted lookup and server checks. The fixture replaces the tracker write, wallet lookup and endpoint staging boundaries with recording fakes. It exercises direct tool invocations, price or start-flag overrides, duplicate calls, member access, transport retry and regeneration. It does not prove correct model selection among multiple eligible trackers or live delivery.

Replay guarantees apply to keyed Chief turns only. Non-Chief fenced proposals retain their existing fresh IDs. The stream reads the newest 1,000 rows. Unknown Chief regenerations fail with 409, and an older supplied database UUID is checked in the scoped conversation before it can become a fresh turn. The test inserts 1,001 later rows. Earlier non-UUID client IDs remain subject to the original primary-key guard. Side effects outside the proposal ledger have no general exactly-once guarantee.

A read-only conversation GET now recovers the same brief link after a separate decision in Work. The linked BriefCard reads its live state. The test simulates cancellation by changing the disposable row and confirms there is no second approval prompt. Historical artifact handles say “Review latest” because the existing reviewer opens its latest version and allows selecting history.
