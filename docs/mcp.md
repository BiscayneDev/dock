# Connect an agent over MCP

Dock exposes a workspace-scoped MCP endpoint at `POST /api/mcp`. Any MCP client — Hermes, Claude Code, Codex, Cursor — can read the decision queue and file budgeted runs without a browser.

## 1. Connect to your existing workspace

As the workspace owner, open **Settings → Connections → Agent access**. Leave **May file runs** unchecked for the first connection. To report completed external work without read access, explicitly select **Report PRs only** instead. Create a token per client. Copy the token to the client's secret store, then choose Codex, Claude Code or Hermes and copy the configuration separately. The configuration contains only a secret variable name, never the token. A new autonomous signup creates a separate workspace.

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
| `report` | Dedicated report-only credential; existing external PRs, no reads or runs |

## 2. Point a client at it

Open the **Connect your client** panel after creating a token. Use the endpoint supplied by your trusted Dock deployment and keep only its secret variable name in configuration. For a report-only token, the examples below use `DOCK_REPORT_TOKEN`. For other agent credentials, use `DOCK_MCP_TOKEN` and the server name `dock`; remove the report-only tool filters. Never save a plaintext token in checked-in or shared configuration, a chat, or a shell command argument.

**Codex** (~/.codex/config.toml, merge this entry into existing configuration):

```toml
[mcp_servers.dock_reports]
url = "https://dock-harness.vercel.app/api/mcp"
bearer_token_env_var = "DOCK_REPORT_TOKEN"
enabled_tools = ["dock_report_pr"]
default_tools_approval_mode = "prompt"
```

For local Codex, provide the variable to the process that starts Codex using your secret manager. For Codex Cloud, use Settings → Codex Cloud → Personal vault and add a network secret with this name, restricted to the Dock HTTPS host; the chosen environment must request it. Verify live connection and authorization separately before reporting. Source: [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp) and [cloud environment secrets](https://learn.chatgpt.com/docs/environments/cloud-environments).

**Claude Code** (merge the entry into `.mcp.json`):

```json
{
  "mcpServers": {
    "dock_reports": {
      "type": "http",
      "url": "https://dock-harness.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer ${DOCK_REPORT_TOKEN}"
      }
    }
  }
}
```

Supply the named variable to Claude Code through your secret store. [Claude Code environment variable expansion](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json).

**Hermes** (merge the entry into ~/.hermes/config.yaml):

```yaml
mcp_servers:
  dock_reports:
    url: "https://dock-harness.vercel.app/api/mcp"
    headers:
      Authorization: "Bearer ${DOCK_REPORT_TOKEN}"
    tools:
      include: [dock_report_pr]
```

Supply the variable using your secret manager. [Hermes MCP runtime substitution](https://hermesagent.com/docs/user-guide/features/mcp).

Restart the client. For report-only access, confirm that discovery exposes only `dock_report_pr`. A report-only connection is not a read or execution credential. The client can submit one existing PR after the owner supplies the destination project UUID (see below). The hosted ChatGPT custom-plugin connection uses OAuth, which is not supplied by this token setup. See the separate [dormant private reporting OAuth pilot](mcp-report-oauth.md) for isolated-rehearsal requirements.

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

## Report a pull request completed outside Dock

As the workspace owner, select **Settings → Connections → Agent access → Report PRs only**. Give the client a recognizable label. Confirm the token starts with `dock-report-v2_` so older readers reject it. Use this dedicated token at the existing `/api/mcp` endpoint. It exposes only `dock_report_pr`. Existing tokens and autonomous signup do not gain this permission. The owner opens **Work → Board** on the web, selects the destination project, copies its UUID from the `venture` query parameter, and gives only that project UUID to the client (not the token).

Only share evidence appropriate for everyone in the workspace. For example, pass these arguments to `dock_report_pr`, replacing the example project ID.

```json
{
  "projectId": "00000000-0000-4000-8000-000000000001",
  "title": "Require current workspace ownership for agent access",
  "prUrl": "https://github.com/BiscayneDev/dock/pull/65",
  "commit": "dfdcd5a07af1ba004063d199560d57ca5844c85a"
}
```

Open **Work → Board → In Review**. The external report includes the client label, project name at submission and a link to GitHub. Dock makes no GitHub request, execution, approval or charge. It does not attest to authorship, merge, commit contents or test status. The latest 50 reports come from unverified domain documents in the existing workspace Knowledge store. The fixed title, description and commit reference can appear in ordinary Knowledge searches and agent context. The client label, project snapshot, PR URL and submitted title live in frontmatter extensions included in Knowledge exports. These records are member-editable, never trusted audit evidence.

No task row is created. Older Board readers have nothing to drag, quote, complete or activate. The card is a separate read-only projection outside the task drag list. An existing client can still independently file new work with a separate credential. The Board checks the signed-in viewer and workspace on read and refresh. Reload Work if the scope changes.

Each workspace has one card per canonical PR URL, including across projects. On response loss, retry identical input with the same token. Changed evidence, another project or another token conflicts. Never refile as a run. The existing (workspace_id, doc_id) unique constraint prevents concurrent duplicates while the row exists. A direct database deletion permits recreation. Owner, token and project checks run before insertion and cannot atomically fence a concurrent transfer or revocation.

For local regression, run `node --experimental-strip-types --test test/mcp-client-setup.test.mjs test/mcp-ownership.test.mjs`. With the existing agency dependencies and disposable Chromium, set `CHROME_PATH` and run `node --test scripts/builder-adapter/mcp-client-setup-browser.test.mjs` to check Settings at desktop widths with mock credentials and no production requests. After building, with the existing agency and builder-adapter dependencies installed, set `POSTGREST_BIN` to a local PostgREST executable and `CHROME_PATH` to Chromium. Run `node --test scripts/builder-adapter/mcp-report.test.mjs` from the repo root. Without Chromium the test covers the handler and disposable database only.

Use report credentials only with trusted, low-volume clients. There is no per-token quota or immutable audit retention. Restrict or retire superseded previews before rollout, especially the obsolete task-writing preview. Never issue tokens there. That preview rejects the Knowledge-only prefix before digest lookup, even with a shared database. Current builds reject its obsolete report credentials. Revoke any test credentials separately.
