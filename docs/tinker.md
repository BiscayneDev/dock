# Tinker execution in Dock

The Tinker canvas and the Dock CLI submit the same build contract. Each submission is one existing Dock task run. A revision is a new run with a parent reference. Deployment is a separate user decision.

| Boundary | Responsibility |
| --- | --- |
| Canvas | Session auth, conversation access, budget confirmation, local placement, sandbox and visual review |
| CLI | Workspace MCP transport, JSON output, no marketplace token forwarding |
| MCP | Authenticate token, check scopes, bind workspace and creator from server records |
| Submission | Reject extra fields, resolve Chief and coding agent from the roster, check parent and budget |
| Task queue | Existing cloud lease, run ID, events, spend and terminal status |
| Worker | Recheck assignment, ask Chief for a brief, pass the brief and prior HTML to Builder, check the document |
| Agency reviewer | Compare the snapshot with the saved run in Dock, package the selected file and require separate private publication approval |

## Rollout

Requires the existing Dock task queue, workspace roster, model configuration and a working worker tick. No database migration is needed. Deploy the updated worker fleet first. Set `DOCK_TINKER_QUEUE=1` on the workers before enabling it on the server. Older workers do not understand the Tinker marker and may handle jobs as ordinary runs. Drain queued jobs before rolling workers back.

Set `DOCK_TINKER_WORKSPACE` to the workspace UUID. The canvas and publisher require the signed-in workspace owner. The queued path asks before submission. Its default budget is 100 cents, configurable through `DOCK_TINKER_BUDGET_CENTS`. Each submission needs at least twice the per-call estimate and at most the lower of the worker cap and 2000 cents. The budget check uses estimates before inference and reported cost when available afterward. It cannot enforce a provider-side hard cap.

## Command line

Use the existing Dock binary or run it from the checkout. Set `DOCK_URL` to the Dock origin and supply a scoped workspace token in `DOCK_MCP_TOKEN` through your existing secret manager. The legacy installation-wide run token and Shipyard marketplace session are separate.

```sh
node bin/shipyard.js tinker build --prompt "Make an hourly quote calculator" --budget 100
node bin/shipyard.js tinker get "$RUN_ID"
node bin/shipyard.js tinker build --parent "$RUN_ID" --prompt "Add a discount field" --budget 100
```

The CLI prints JSON. Use the returned runId to check progress. A lost response is ambiguous. Check recent runs before retrying because a second submission creates another billable run.

## Review and limits

Open Canvas → Recent experiments to retrieve one of the last 25 queued experiments belonging to your current user and workspace. This includes CLI submissions attributed to the same owner. Tinker loads completed HTML in an isolated preview. Its structural checks do not prove correctness. Playtest before sending any snapshot to Agency.

MCP tokens with workspace read access can inspect run outputs through the existing dock_get_run policy. Private Agency visibility does not restrict those Dock reads. Keep confidential data out of prompts. Apply `20261223_tinker_boards.sql` before deploying the canvas. Opening a conversation in Tinker syncs its cards (including imported HTML), positions, notes and drawings to the owner’s private board. The browser keeps a local cache for offline edits. Sync checks run every 20 seconds on a visible tab and on return. Concurrent changes require an explicit choice. Export the local copy before resolving a conflict if you need both versions. Each snapshot is limited to 2 MiB, 300 cards and 5,000 strokes. Zoom, focus, and app inputs stay local. The canvas polls for five minutes. Closing it or stopping the wait leaves the job running.

## Hosted publisher

Provision a private Supabase bucket named `dock-agency-private` with no client policies. Set server-only `DOCK_AGENCY_KEY` to 32 random bytes encoded as base64 and `DOCK_AGENCY_HANDLE` to the personal namespace without @. Run `npm run build` to bundle the isolated Agency runtime. Use /tinker/connect to sign in or reconnect via the Agency CLI return code. Only enter the final return code in Dock. Agency may request email verification on its own site. The authenticated Vercel cron at /api/worker/tick/agency checks the linked account twice daily and rotates expired or day-old tokens. Interactive publishing also refreshes on demand. A provider rejection (invalid_grant) clears the stored token and requires a new approval. Neither a successful refresh nor a scheduled job guarantees a longer grant.

The publisher encrypts credentials and receipts with workspace, owner and object path as authenticated data. A single storage lock serializes refresh and publish. If a function is killed, check Agency for the last publish and ensure no active request remains before removing the stale publisher.lock under the workspace/owner prefix. Preserve the encryption key across redeployments. Each run gets a separate private agent. An existing receipt reopens that release. The publisher never accepts arbitrary HTML from the browser.

## Verification

Run `npm run prebuild` to prepare the isolated scene and official aex packager, then `node --test test/tinker-platform.test.mjs test/agency.test.mjs test/tinker-sync.test.mjs test/mcp.test.mjs test/mcp-schema-contract.test.mjs test/runs-cli.test.mjs`. The integration harness substitutes token lookup, persistence and inference. Before rollout verify the signed-in canvas, a scoped token, the actual queue and worker, revision recovery, accounting and a private release in the deployment environment.
