# Connect an agent over MCP

Dock exposes a workspace-scoped MCP endpoint at `POST /api/mcp`. Any MCP client — Hermes, Claude Code, Codex, Cursor — can read the decision queue and file budgeted runs without a browser.

## 1. Zero-human signup or owner-minted token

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
| `approve` | Reserved; not exposed yet |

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
| `dock_stage_brief` | file_run | Stages a `$0.00` proposed 4-specialist swarm brief (`goal`, `context?`, `budgetCents?`) |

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
