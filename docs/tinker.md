# Tinker execution in Dock

The Tinker canvas and the Dock CLI submit the same build contract. Each submission is one existing Dock task run. A revision is a new run with a parent reference. Deployment is a separate user decision.

| Boundary | Responsibility |
| --- | --- |
| Canvas | Session auth, conversation access, budget confirmation, local placement, sandbox and visual review |
| CLI | Workspace MCP transport, JSON output, no marketplace token forwarding |
| MCP | Authenticate token, check scopes, bind workspace and creator from server records |
| Submission | Reject extra fields, resolve Chief and coding agent from the roster, check parent and budget |
| Task queue | Existing cloud lease, run ID, events, spend and terminal status |
| Worker | Recheck assignment, select the brief specialist, pass the brief and prior HTML to Builder, check the document |
| Agency reviewer | Compare the snapshot with the saved run in Dock, package the selected file and require separate private publication approval |

## Rollout

Requires the existing Dock task queue, workspace roster, model configuration and a working worker tick. Progress uses the existing private board, not a new table. Apply `20261223_tinker_boards.sql` if not already installed. Deploy the updated worker fleet first. Set `DOCK_TINKER_QUEUE=1` on the workers before enabling it on the server. Older workers do not understand the Tinker marker and may handle jobs as ordinary runs. Update the server and reload old canvas tabs before testing. An old canvas can play new builds without saving their progress. Drain queued jobs before rolling workers back.

Set `DOCK_TINKER_WORKSPACE` to the workspace UUID. The canvas and publisher require the signed-in workspace owner. The queued path asks before submission. Its default budget is 100 cents, configurable through `DOCK_TINKER_BUDGET_CENTS`. Each submission needs at least twice the per-call estimate and at most the lower of the worker cap and 2000 cents. The budget check uses estimates before inference and reported cost when available afterward. It cannot enforce a provider-side hard cap.

## If a build is interrupted

On the signed-in canvas, each budget approval gets one request ID. If the submission response goes missing, Tinker looks up that exact approval instead of submitting again. A changed request, version, budget or canvas scope cannot claim its receipt. A read-only lookup follows the original approval even if the roster or pricing has since changed. A duplicate submission must still match the full assignment. If Dock can't confirm the run, check **Recent builds** before approving another one. Refreshing the tab does not restore a pending approval ID. Approving again creates a new, potentially billable run, even for identical text. CLI, MCP and older clients without a request ID still create a separate run per submission.

All queued Tinker builds use the existing worker. The pattern comes from the [Nanocode pilot](plans/builder-blueprint.md): stable request identity, durable evidence and no blind retries. Dock does not load Nanocode in production.

- Before a model call, the worker reserves one event per run and step (brief, build, optional repair). A new worker can resume before the first reservation. After a reservation without a final result, it stops rather than guessing whether the provider charged. Zero recorded spend is not proof of zero cost.
- The worker writes validated HTML, final cumulative spend and success together. If the reply is lost, it checks the saved run. A completed version is still available even if a later activity event is missing. A response lost **before** that write cannot be reconstructed. This protects Dock's recorded spend and prevents automated redispatch for the same run, not provider-side exactly-once billing.
- Vercel production builds and previews with server credentials verify their own configured service client can select and filter the PostgreSQL row version (`xmin`) through PostgREST. The check returns no rows, never touches a job and fails the build on an unavailable store. It does not prove a real job succeeded. Other hosts must verify this before rollout. No schema migration is required.
- The new worker can take unstarted jobs, but holds interrupted legacy starts rather than risk another charge. Its paid dispatch lease outlasts the previous Vercel tick’s 300-second maximum. During cutover an old tick can still take a fresh job under the old rules. Let those ticks finish before relying on recovery; retire any independently scheduled old workers. Keep events until terminal, never edit active runs, and drain before rollback.

## Share a working version

In Chief, open one synced HTML build in Tinker and select **Share**. Review the page **and the HTML** before creating a link. The source may contain private text, constants or examples. Anyone with the complete link can use and copy it without a Dock account. Never use this for a secret or a live company dashboard. For member-only testing, keep using the separate private Agency release.

The link opens one version for seven days. It does not follow revisions. Visitors start fresh in an isolated preview; their actions are not saved back to Dock. The response includes the saved HTML only, not the board, chat, private rows or app progress. Select **Create & copy link**. Wait for **Link copied** before pasting. If your browser blocks copying, use **Copy link** or copy the selected address before closing. Where supported, **Share…** opens the system share sheet with just the link. Dismissing that sheet does not revoke the link. Reopening Share shows expiry and management actions, not the original link. Replacing the link or stopping sharing blocks new opens of the old URL. It cannot recall content a recipient has already loaded or copied.

Send the entire link, including everything after the #. The viewer removes that part from the address bar, so reopening a preview after a refresh requires the original message. For a temporary connection failure, choose **Try again** without leaving the page. For an unavailable version, ask the sender for a new link. Design guest tools to show a useful result on screen: the isolated preview does not permit in-frame downloads or printing.

Deployment: review and apply **only** `supabase/migrations/20270101_tinker_shares.sql` to the intended database after the Tinker board migration and before releasing this UI. It adds a service-only link registry and guards against changed or removed cards. It does not issue links or make existing work public. Use the same trusted Dock origin for creation and viewing. Do not log complete links or request bodies. Treat the URL fragment as a bearer credential.

For acceptance, use a non-sensitive throwaway build and a signed-out browser. Check a finished result (for example, 8 units at $12.50 should show $100.00) and verify no saved progress appears. Then replace the link, verify the first fails, revoke the second and verify a fresh open fails. On rollback, withdraw existing links before removing the owner controls. Never assume a code rollback deletes the registry.

## Command line

Use the existing Dock binary or run it from the checkout. Set `DOCK_URL` to the Dock origin and supply a scoped workspace token in `DOCK_MCP_TOKEN` through your existing secret manager. The legacy installation-wide run token and Shipyard marketplace session are separate.

```sh
node bin/shipyard.js tinker build --prompt "Make an hourly quote calculator" --budget 100
node bin/shipyard.js tinker get "$RUN_ID"
node bin/shipyard.js tinker build --parent "$RUN_ID" --prompt "Add a discount field" --budget 100
```

The CLI prints JSON. Use the returned runId to check progress. A lost response is ambiguous. Check recent runs before retrying because a second submission creates another billable run.

## Review and limits

Open Canvas → Recent builds to retrieve one of the last 25 queued experiments belonging to your current user and workspace. This includes CLI submissions attributed to the same owner. Tinker loads completed HTML in an isolated preview. Its structural checks do not prove correctness. Playtest before sending any snapshot to Agency.

Chief delegates the brief to Designer (`designer`) on the current workspace roster. If unavailable, Tinker prefers Growth (`deal-flow`, the seeded positioning and design critic) for landing pages and positioning, and Frontend (`frontend`) for other requests. Either can cover for the other. Only a unique, non-Chief runtime key distinct from the coding agent qualifies. A display name alone never qualifies. With no eligible specialist, Chief writes the brief. Standard instant trackers use the built-in renderer without a model call.

The specialist takes the existing brief turn on the same model route, not a third call or a separate run. It receives the request and a revision flag, not source HTML, retrieved context or Beacon hints. Look for a `tinker_build` event with stage `designer` and the selected runtime key in `designer`. Builder still owns the implementation and receives the prior version on revisions. This is design direction before generation, not a post-build visual review.

Builder checks document syntax and persistence structure, with one budget- and time-bounded structural retry. Beacon supplies prior Tinker lessons and reads browser outcomes recorded against the exact saved version. The sandbox checks startup, explicitly quoted required buttons and one optional safe primary click (`data-smoke`), without real user progress. On a failed preview, Dock can offer one separately confirmed, budgeted repair of that exact saved run per attempt; the previous version stays intact. This is not autonomous end-to-end QA. The ordinary specialist skill injection, approved swarm dependency waves and cross-model critic for plans/staged PRs are separate paths; Pinpoint's regression evidence checks PR code, not interactive HTML. Extend the existing queue, review and feedback paths before adding new orchestration.

MCP tokens with workspace read access can inspect run outputs through the existing dock_get_run policy. Private Agency visibility does not restrict those Dock reads. Keep confidential data out of prompts. Opening a conversation in Tinker syncs its cards (including imported HTML), positions, notes and drawings to the owner’s private board. The browser keeps a local cache for offline edits. Sync checks run every 20 seconds on a visible tab and on return. Concurrent changes require an explicit choice. The conflict download excludes private app progress and is not a complete backup. Choosing one board replaces the other, including its progress. Each snapshot is limited to 2 MiB, 300 cards and 5,000 strokes. Zoom and focus stay local. Inputs without a persistence protocol may reset. The canvas polls for five minutes. Closing it or stopping the wait leaves the job running.

## Keep building in the same conversation

For a game, play a round, wait for **Synced**, then reopen the original in Tinker. Ask Chief to change it in the same chat, check the selected version, send and confirm the budget. If several builds could match, select the one you mean. The revision is a separate card, not an edit to the original.

- A generated game or tool can opt in with `<meta name="dock-state" content="1">` and `const state = window.dockState?.load() ?? {}` before first render. Use `window.dockState?.save(state)` on meaningful changes after user interaction. Each save replaces one JSON object (32 KiB UTF-8 maximum), not a patch. Keep history bounded. A false return means the bridge rejected the value; true is not a cloud receipt. The board sync indicator is authoritative for upload.
- The bridge runs only in the live sandbox of an opted-in run on the owner's conversation board, including its focused view. It rejects startup writes. Dock copies the latest saved progress when opening a new, compatible revision on that board, after checking the unique parent against the saved run and its HTML. Subsequent changes are independent. Reopening a run on a different board does not restore private progress.
- The app and its generated revision code can read this data. Never enter secrets. Dock does not add the progress object to model prompts, crew records, HTML, playtest downloads, Agency releases, duplicates, or comparison and smoke previews. Imported or manually edited HTML copies have no bridge. Trackers keep their separate `dock-tracker` protocol and sharing controls. Generated code must retain old field names and handle missing or untrusted values. The structural checks cannot prove schema compatibility or rescue data an older build never saved.

## Hosted publisher

Provision a private Supabase bucket named `dock-agency-private` with no client policies. Set server-only `DOCK_AGENCY_KEY` to 32 random bytes encoded as base64 and `DOCK_AGENCY_HANDLE` to the personal namespace without @. Run `npm run build` to bundle the isolated Agency runtime. Use /tinker/connect to sign in or reconnect via the Agency CLI return code. Only enter the final return code in Dock. Agency may request email verification on its own site. The authenticated Vercel cron at /api/worker/tick/agency checks the linked account twice daily and rotates expired or day-old tokens. Interactive publishing also refreshes on demand. A provider rejection (invalid_grant) clears the stored token and requires a new approval. Neither a successful refresh nor a scheduled job guarantees a longer grant.

The publisher encrypts credentials and receipts with workspace, owner and object path as authenticated data. A single storage lock serializes refresh and publish. If a function is killed, check Agency for the last publish and ensure no active request remains before removing the stale publisher.lock under the workspace/owner prefix. Preserve the encryption key across redeployments. Each run gets a separate private agent. An existing receipt reopens that release. The publisher never accepts arbitrary HTML from the browser.

## Verification

Run `npm run prebuild` to prepare the isolated scene and official aex packager, then `node --test test/tinker-platform.test.mjs test/agency.test.mjs test/tinker-sync.test.mjs test/mcp.test.mjs test/mcp-schema-contract.test.mjs test/runs-cli.test.mjs`. The integration harness substitutes token lookup, persistence and inference. Before rollout verify the signed-in canvas, a scoped token, the actual queue and worker, revision recovery, accounting and a private release in the deployment environment.

For a scored-game regression, run `node --test test/tinker-intent.test.mjs test/tinker-sync.test.mjs test/tinker-preview-check.test.mjs test/tinker-scope.test.mjs`. Set `CHROME_BIN` to a runnable Chromium executable for the sandbox probe. Against the isolated Chief lab on port 3457, run `DOCK_CHIEF_BROWSER=1 CHROME_PATH=/path/to/chromium node --test scripts/builder-adapter/chief-tinker.test.mjs`. The browser test exercises the composer and actual canvas with fixture HTML and simulated requests. It is not a live generation, cloud sync or Mac acceptance result. In an authorized test workspace, confirm a game restores real scores on a second signed-in browser, a leaderboard revision preserves them, and a fresh game starts empty.
