import { dockRunDeepLink } from "./dock-deep-links.ts"
import { verificationInput } from "./builder-verification.ts"
import { tinkerInput } from "./tinker/contract.ts"
/**
 * MCP protocol surface (JSON-RPC 2.0 over HTTP POST).
 *
 * Pure module with no I/O. The route in app/api/mcp/route.ts
 * supplies the workspace, the scopes and the data access; this file defines what
 * a client may ask for and how a request is validated.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18"
export const MCP_SERVER_NAME = "dock"
export const MCP_SERVER_VERSION = "0.1.0"

export const MCP_INSTRUCTIONS =
  "Dock is the control plane for an agent team. Read the queue first: dock_today, then " +
  "dock_list_decisions and dock_get_brief. Every dock_file_run is budgeted, queued and audited; " +
  "share runUrl with the signed-in owner. Queued is not complete. Keep runId and use dock_get_run. Never automatically retry an uncertain submission."

export function runLink(runId: string, configuredOrigin?: string) {
  return { runUrl: dockRunDeepLink(configuredOrigin, runId) }
}

export type JsonRpcId = string | number | null

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export type ParsedRpc =
  | { ok: true; id: JsonRpcId; method: string; params: Record<string, unknown> }
  | { ok: false; id: JsonRpcId; error: JsonRpcError }

const ERROR = {
  parse: { code: -32700, message: "Parse error" },
  invalidRequest: { code: -32600, message: "Invalid Request" },
  methodNotFound: { code: -32601, message: "Method not found" },
  invalidParams: { code: -32602, message: "Invalid params" },
} as const

export function parseRpcBody(body: unknown): ParsedRpc {
  if (Array.isArray(body)) {
    return { ok: false, id: null, error: { ...ERROR.invalidRequest, data: "Batch requests are not supported" } }
  }
  if (!body || typeof body !== "object") return { ok: false, id: null, error: ERROR.parse }
  const message = body as Record<string, unknown>
  const id = (message.id ?? null) as JsonRpcId
  if (message.jsonrpc !== "2.0") return { ok: false, id, error: ERROR.invalidRequest }
  if (typeof message.method !== "string" || message.method.length === 0) {
    return { ok: false, id, error: ERROR.invalidRequest }
  }
  const params = message.params
  if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
    return { ok: false, id, error: ERROR.invalidParams }
  }
  return { ok: true, id, method: message.method, params: (params as Record<string, unknown>) ?? {} }
}

export function rpcResult(id: JsonRpcId, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result })
}

export function rpcError(id: JsonRpcId, error: JsonRpcError): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error })
}

export function invalidParams(message: string): JsonRpcError {
  return { ...ERROR.invalidParams, data: message }
}

export function methodNotFound(method: string): JsonRpcError {
  return { ...ERROR.methodNotFound, data: method }
}

export function initializeResult() {
  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    instructions: MCP_INSTRUCTIONS,
  }
}

// ── Tools ──────────────────────────────────────────────────────────────────────

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Scope a token must hold to call this tool. */
  scope: "read" | "file_run" | "approve" | "report"
}

const STRING = { type: "string" } as const

export const MCP_TOOLS: ToolDefinition[] = [
  {
    name: "dock_report_pr",
    description: "Report an existing GitHub pull request in Work → Board → In Review. Unverified, shared with this workspace. Never starts a run. Retry only identical input with the same token.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["title", "projectId", "prUrl", "commit"],
      properties: {
        title: { type: "string", minLength: 1, maxLength: 120 },
        projectId: { type: "string", description: "Lowercase Dock project UUID supplied by the owner." },
        prUrl: { type: "string", description: "https://github.com/OWNER/REPO/pull/NUMBER" },
        commit: { type: "string", description: "Full lowercase 40-character Git commit SHA." },
      },
    },
    scope: "report",
  },
  {
    name: "dock_today",
    description:
      "What needs a human right now: pending decisions, briefs waiting for approval or running, and live runs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "read",
  },
  {
    name: "dock_list_decisions",
    description: "List inbox decisions for this workspace, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: "pending (default) | approved | changes_requested | answered | any",
        },
        limit: { type: "number", description: "1-50, default 20" },
      },
      additionalProperties: false,
    },
    scope: "read",
  },
  {
    name: "dock_get_brief",
    description: "Read one swarm brief with its specialist runs, budgets and outputs.",
    inputSchema: {
      type: "object",
      properties: { briefId: { type: "string" } },
      required: ["briefId"],
      additionalProperties: false,
    },
    scope: "read",
  },
  {
    name: "dock_get_run",
    description:
      "Read one task run by id, including status, deliverable output, outputHash, latest matching Builder verification, spend, and the cross-model critique. Verdict is pass, revise, or unavailable. A missing or unavailable critique is unverified.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" } },
      required: ["runId"],
      additionalProperties: false,
    },
    scope: "read",
  },
  {
    name: "dock_submit_verification",
    description: "Attach sanitized before/after checks to a completed Builder run using the outputHash from dock_get_run. Requires a separate workspace owner approve token and an enrolled repository. Never send raw traces, code, or credentials.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", format: "uuid" },
        outputHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
        checks: verificationInput,
      },
      required: ["runId", "outputHash", "checks"],
      additionalProperties: false,
    },
    scope: "approve",
  },
  {
    name: "dock_search_knowledge",
    description: "Search approved workspace knowledge (skills, domain facts, data-access guidance).",
    inputSchema: {
      type: "object",
      properties: {
        query: STRING,
        limit: { type: "number", description: "1-25, default 8" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    scope: "read",
  },
  {
    name: "dock_list_agents",
    description: "List the workspace roster: Chief of Staff plus specialist agents.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "read",
  },
  {
    name: "dock_export_workspace",
    description:
      "Export portable workspace state as structured OKF markdown documents, recent briefs, and ledger entries ('own your swarm state').",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "read",
  },
  {
    name: "dock_tinker_build",
    description: "Queue a standalone HTML experiment with the workspace coding specialist. Use parentRunId for a revision. No publishing or repository tools. Read results with dock_get_run.",
    inputSchema: tinkerInput,
    scope: "file_run",
  },
  {
    name: "dock_file_run",
    description:
      "File a budgeted run for an agent. Queued, audited and approval-gated like any other Dock run. " +
      "If agentKey is omitted, defaults to your own registered agent identity (or workspace Chief of Staff). Requires the file_run scope.",
    inputSchema: {
      type: "object",
      properties: {
        agentKey: {
          type: "string",
          description: "Optional runtime key from dock_list_agents (defaults to your own registered agent key).",
        },
        prompt: { type: "string", description: "What the agent should do. Be specific." },
        mode: { type: "string", description: "plan | build | explore (default plan)" },
        budgetCents: { type: "number", description: "1-5000, default 100" },
        briefId: { type: "string", description: "Optional brief this run belongs to" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    scope: "file_run",
  },
  {
    name: "dock_stage_brief",
    description:
      "Stage a proposed multi-specialist swarm brief at $0.00 spend for human approval in Dock /inbox (or Dinghy iMessage). Requires the file_run scope.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string", description: "Clear outcome-oriented swarm goal (<= 280 chars)." },
        context: { type: "string", description: "Optional background context, constraints, or links." },
        budgetCents: { type: "number", description: "Total swarm budget ceiling in cents (25-5000, default 200)." },
      },
      required: ["goal"],
      additionalProperties: false,
    },
    scope: "file_run",
  },
  {
    name: "dock_ingest_email",
    description:
      "Pull recent Gmail messages into workspace Knowledge as OKF domain documents (deduped). " +
      "Requires the workspace Google connection and the file_run scope.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query (default: in:inbox newer_than:7d)" },
        max: { type: "number", description: "1-10, default 10" },
      },
      additionalProperties: false,
    },
    scope: "file_run",
  },
  {
    name: "dock_sync_knowledge",
    description:
      "Reconcile workspace Knowledge from the company's own record: strategy (profile, rules, goals, " +
      "decided briefs) and code (repo overview + recently merged PRs). Idempotent.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "strategy | code | all (default all)" },
        sinceDays: { type: "number", description: "PR lookback window, 1-30, default 7" },
      },
      additionalProperties: false,
    },
    scope: "file_run",
  },
]

export function toolsFor(scopes: readonly string[]): Array<Omit<ToolDefinition, "scope">> {
  return MCP_TOOLS.filter(tool => scopes.includes(tool.scope))
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
}

export function findTool(name: string): ToolDefinition | null {
  return MCP_TOOLS.find((tool) => tool.name === name) ?? null
}

// ── Param coercion ─────────────────────────────────────────────────────────────

export function clampLimit(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(1, Math.trunc(n)))
}

export function readString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === "string" ? value.trim() : ""
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(value: string): boolean {
  return UUID.test(value)
}

/**
 * Turn free text into a safe PostgREST `ilike` pattern: strip the characters that
 * break the filter grammar (, ( ) . % _) and cap the length.
 */
export function likePattern(query: string, maxChars = 80): string {
  const cleaned = query
    .trim()
    .slice(0, maxChars)
    .replace(/[%_,()*\\"]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned ? `%${cleaned}%` : ""
}

export function toolText(payload: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] }
}

export function toolError(message: string): {
  isError: true
  content: Array<{ type: "text"; text: string }>
} {
  return { isError: true, content: [{ type: "text", text: message }] }
}
