# Private ChatGPT / Claude MCP reporting pilot

This is a **dormant, report-only private connection**, not a public directory integration or a way to proxy subscriber inference. It lets a founder keep using their preferred native chat client and report an existing GitHub PR to Dock. It cannot read workspace data, file runs, spend inference credits, approve decisions or mutate GitHub.

The existing token-based MCP endpoint remains unchanged. Claude's current [private custom connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) also supports a personal fixed bearer; use an existing report-only credential only in a trusted personal connector after the existing preview-retirement gate, never as a shared team key.

## Activation gates (none applied by this branch)

1. Verify the exact isolated deployment and database binding, retire/restrict superseded preview ingress, and run the full fixture below.
2. Independently review the SQL and service-only privileges in `db/pilots/mcp-report-oauth-v1.sql`. It is **not** in the normal migration chain and must not be applied to production automatically. Review backup, retention/cleanup and rollback strategy for private grants and used-code/refresh digests before any hosted activation.
3. Only in an explicitly approved, isolated database with the pilot schema installed, set `DOCK_REPORT_OAUTH_ENABLED=1` and `DOCK_REPORT_OAUTH_ORIGIN` to its canonical HTTPS origin. A different request origin is rejected. Do not share these settings with old previews. Without the flag, discovery, token exchange, revocation and MCP resource routes return 404.
4. Test actual ChatGPT and Claude custom connector discovery, consent, token exchange, tool invocation and client refresh/disconnect on that isolated owner. A passing disposable protocol test is not proof of native hosted client compatibility or of production authorization. Enable production only after independent signoff.

## Private pre-registered clients

Both hosts support configuring their own OAuth client instead of DCR/CIMD. No shared API key, copied browser session, Supabase user JWT or client secret is needed. This pilot accepts **only** these fixed public client IDs, their exact callbacks, code + S256 PKCE, and the exact resource indicator. It deliberately has no open client registration service.

| Client | Provided public client ID | Exact callback |
|---|---|---|
| ChatGPT custom MCP plugin | `dock-chatgpt-private` | `https://chatgpt.com/connector_platform_oauth_redirect` |
| Claude custom connector | `dock-claude-private` | `https://claude.ai/api/mcp/auth_callback` |

The ChatGPT stable callback requires RFC 9207 issuer identification; the pilot advertises this and returns the exact issuer on success and OAuth errors. Check the callback shown by the actual app creation UI before testing. Do not broaden the allowlist if it differs. The native host account must permit custom MCP connectors. [ChatGPT OAuth discovery](https://developers.openai.com/plugins/build/auth), [provided public client configuration](https://developers.openai.com/plugins/build/plugins#use-a-registered-oauth-client), [custom plugin setup](https://developers.openai.com/api/docs/guides/custom-mcp-server).

With an approved HTTPS origin:

- MCP URL: `<origin>/api/mcp/reports`
- Protected resource metadata: `<origin>/.well-known/oauth-protected-resource/api/mcp/reports`
- Authorization server metadata: `<origin>/.well-known/oauth-authorization-server`
- Authorization endpoint: `<origin>/connect/mcp-report`
- Token endpoint: `<origin>/api/mcp-oauth/token`
- Revocation endpoint: `<origin>/api/mcp-oauth/revoke`
- Requested scope: `report` (plus `offline_access` when needed), client authentication: `none`.

In the ChatGPT Plugins or Claude Connectors UI, add the remote endpoint with OAuth and choose the provided/own public client ID above. Verify the exact callback and authorize in Dock as the current workspace owner. Consent displays the signed-in email, destination workspace ID, narrow permission and expiry. No consent or credentials are created for non-owners. The browser receives a one-time authorization code only after clicking **Allow PR reports**; never copy the code or credential into a conversation.

After connection, verify the client discovers only `dock_report_pr`. Ask the owner for the existing project's UUID from the Work Board web address and use one existing PR URL + full commit SHA. The existing report storage path records a single unverified Knowledge receipt and projects it to **Work → Board → In Review**, not an execution run. No duplicate write on identical replay from the same connection.

## Security boundary

- Separate OAuth access token format and endpoint. Old MCP token readers reject the new token prefix; the OAuth endpoint rejects legacy/read/run/report bearer credentials.
- Public clients use strict PKCE S256, browser session owner consent with same-origin POST, exact scope/client/redirect/resource, transactional one-time code request. Code or rotated refresh replay with an otherwise valid binding revokes the credential family.
- Access tokens last 15 minutes; refresh tokens rotate with a 30-day absolute family lifetime. A refresh updates the digest on the existing `workspace_agent_tokens` row instead of creating a second report identity. Credential values are hashed; no raw bearer is retained in Dock. A new consent creates a new connection and therefore does not bypass the existing conflict-on-different-reporter rule.
- The existing Settings → Connections → Agent access revoke button and owner checks still apply. OAuth revocation invalidates the same token row. Current canonical ownership is checked on consent, exchange, refresh and every authenticated MCP call. Existing report insertion has the same non-atomic authorization-to-insert window as #69; do not claim instantaneous cancellation of an already-authorized call or irreversible ownership-history enforcement. Reports remain workspace-visible, member-editable, low-volume, unverified evidence.
- This is intentionally not a general OAuth/OIDC provider, public plugin submission, DCR/CIMD endpoint, subscription/inference proxy, new queue, or new permission system. Public app distribution and additional scopes need separate review.

## Disposable fixture

From the repo root with existing agency and builder-adapter dependencies, set `POSTGREST_BIN` to a local PostgREST executable and `CHROME_PATH` to disposable Chromium. Run:

```sh
node --test scripts/builder-adapter/mcp-report-oauth.test.mjs
```

This applies pilot SQL only to the randomly created local PostgreSQL fixture; it exercises actual route handlers, both exact callback bindings, a real Chromium consent click with callback intercepted, concurrent code replay, refresh rotation/replay, expiry, revocation, scope/owner failures, Settings revocation, one report with zero runs/charges/approvals and service-only privilege checks. No hosted account, provider request or production data is used. Without Chromium, the database and protocol tests run but the browser consent click is omitted.
