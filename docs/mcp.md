# Connect an agent over MCP

Dock exposes a workspace-scoped MCP endpoint at `POST /api/mcp`. Any MCP client — Hermes, Claude Code, Codex, Cursor — can read the decision queue and file budgeted runs without a browser.

## 1. Connect to your existing workspace

As the workspace owner, open **Settings → Connections → Agent access**. Leave **May file runs** unchecked for the first connection. Create a token per client, store it in the client's secret manager, and use the displayed MCP URL. Never paste the token into prompts or tracked config. A new autonomous signup creates a separate workspace.

Start with `dock_today`, then `dock_get_brief` and `dock_get_run` using the returned IDs. Open the exact brief in Dock at `/work?brief=<briefId>` or review a decision at `/inbox?d=<decisionId>`. A read token sees workspace-wide data. Use it only in trusted clients.

Enable **May file runs** only when authorized. It also permits ingestion and sync. `dock_stage_brief` proposes work for human review. `dock_file_run` queues new work immediately. It is unsafe to replay on an uncertain response or to file already-completed external work. Preserve the run ID and poll `dock_get_run`. An optional brief ID must identify a running brief in this workspace with a matching owner and project context. Unattached runs do not inherit the open Chief conversation.

Tokens issued by a former owner or with missing creator attribution require owner review and reissue before MCP use.

### Replacing delegated credentials

Signup with either agent authentication header returns HTTP 403 even alongside a browser session. Sign in as the owner to register an agent in an existing workspace. Signed-out signup without credentials creates an isolated workspace.

Previous tokens are independent. The stored issuer identifies a user, not a parent token. Revoking an older token cannot revoke its descendants. A legacy child recorded under the current owner remains valid until revoked. Review all tokens in Settings, revoke each delegated or unrecognized token individually and issue a least-privilege replacement per trusted client. Rotate all tokens if provenance is uncertain.

At dispatch, updated workers recheck the token, file permission, owner and target agent before starting a token run. They reject a revoked token or a changed principal. Drain older workers before relying on this check. Revocation does not cancel work already in progress. The legacy callback secret does not authorize MCP or agent signup.

### API setup

**Autonomous agent self-signup (no browser or session cookie required):**

```bash
curl -s -X POST https://dock-harness.vercel.app/api/agents/signup \
  -H 'content-type: application/json' \
  -d '{"name":"Hermes","client":"hermes","scopes":["read","file_run"]}'
```

Returns `{ token, agent, record, manifest }` (`201 Created`), registers a first-class agent identity in `public.agents`, and points to `https://dock-harness.vercel.app/agents.md`. Verify or self-revoke anytime via `GET` / `DELETE https://dock-harness.vercel.app/api/agents/me`.

**Signed in as an existing workspace owner:**

```bash
curl -s -X POST https://dock-harness.vercel.app/api/agent-tokens \
  -H 'content-type: application/json' \
  -H 'cookie: <your session cookie>' \
  -d '{"label":"hermes","scopes":["read","file_run"]}'
```

The response contains the plaintext `dock_…` token once. Only its sha256 digest is stored (`workspace_agent_tokens`). Revoke with `DELETE /api/agent-tokens?id=<id>`.

Scopes:

| Scope | Grants |
|---|---|
| `read` (default) | All read tools |
| `file_run` | `dock_file_run` — enqueue a budgeted run |
| `approve` | Independent Builder verification only, no decision authority |

## 2. Point a client at it

Hermes (`~/.hermes/config.yaml`):

```yaml
mcp_servers:
  dock:
    transport: http
    url: https://dock-harness.vercel.app/api/mcp
    headers:
      Authorization: "Bearer dock_…"
```

Claude Code:

```bash
claude mcp add --transport http dock https://dock-harness.vercel.app/api/mcp \
  --header "Authorization: Bearer dock_…"
```

## 3. Tools

| Tool | Scope | What it returns |
|---|---|---|
| `dock_today` | read | Pending decisions, active briefs, live run count |
| `dock_list_decisions` | read | Inbox decisions (`status`, `limit`) |
| `dock_get_brief` | read | One brief plus its specialist runs |
| `dock_get_run` | read | One run plus status, output, spend, and cross-model critique verdict |
| `dock_search_knowledge` | read | Active OKF knowledge documents matching a query |
| `dock_list_agents` | read | Roster with runtime keys |
| `dock_export_workspace` | read | Portable OKF markdown documents, recent briefs, and ledger entries |
| `dock_file_run` | file_run | Enqueues a run (`agentKey`, `prompt`, `mode`, `budgetCents`, `briefId?`) |
| `dock_ingest_email` | file_run | Pulls recent Gmail into Knowledge as OKF docs (`query?`, `max?`) |
| `dock_sync_knowledge` | file_run | Reconciles strategy + code knowledge (`target?`, `sinceDays?`) |
| `dock_stage_brief` | file_run | Stages a `$0.00` proposed swarm brief (`goal`, `context?`, `budgetCents?`) |

Every call is bound to the token's workspace; the client cannot name another workspace. `dock_file_run` goes through the same queue, budget, ledger and approval path as the UI.

## Protocol notes

- JSON-RPC 2.0 over HTTP POST, one message per request. `GET`/`DELETE` return `405`.
- `initialize` returns protocol `2025-06-18`, tools capability, and short instructions.
- Notifications (`notifications/initialized`) return `202`.
- No SSE stream, no session id — the endpoint is stateless by design.
- Tool failures return a normal result with `isError: true` and a message; protocol failures use JSON-RPC error codes.

## Tinker experiments

With the [queued execution path](tinker.md) enabled, use `dock_tinker_build` with `file_run` to submit a standalone experiment. Pass a prompt and an explicit integer budget in cents. Include a completed Tinker run ID as `parentRunId` to revise it. Revisions also require `read`. Use `dock_get_run` with `read` to inspect progress and retrieve the generated HTML as data. The worker cannot publish to Agency.

## Reopen a run in Work

`dock_file_run` creates new Dock work and may spend immediately. Do not use it to report work performed elsewhere. Save the returned `runId` and optional `runUrl` for the owner. Opening the link requires signing in to the correct workspace. Queued means accepted. Use `dock_get_run` with the same ID to check stored status and output. Its link points to the same run. Neither a link nor a successful run establishes that tests passed. If acceptance is unclear, check Work before authorizing a new submission. Never automatically resend.
