// MCP protocol + agent token rules: parsing, scoping, input coercion.
// Run: node --test test/mcp.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  clampLimit,
  findTool,
  initializeResult,
  isUuid,
  likePattern,
  parseRpcBody,
  toolsFor,
} from "../lib/mcp-protocol.ts"
import {
  allowedToolNames,
  hasScope,
  isAgentTokenFormat,
  normalizeScopes,
} from "../lib/agent-token-rules.ts"

test("parseRpcBody accepts a valid JSON-RPC 2.0 request", () => {
  const parsed = parseRpcBody({ jsonrpc: "2.0", id: 7, method: "tools/list", params: {} })
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.id, 7)
    assert.equal(parsed.method, "tools/list")
  }
})

test("parseRpcBody rejects batches and bad envelopes", () => {
  const batch = parseRpcBody([{ jsonrpc: "2.0", id: 1, method: "ping" }])
  assert.equal(batch.ok, false)
  if (!batch.ok) assert.equal(batch.error.code, -32600)

  const noVersion = parseRpcBody({ id: 1, method: "ping" })
  assert.equal(noVersion.ok, false)

  const badParams = parseRpcBody({ jsonrpc: "2.0", id: 1, method: "ping", params: [] })
  assert.equal(badParams.ok, false)
  if (!badParams.ok) assert.equal(badParams.error.code, -32602)
})

test("initialize advertises tools and instructions", () => {
  const result = initializeResult()
  assert.equal(result.capabilities.tools.listChanged, false)
  assert.equal(result.serverInfo.name, "dock")
  assert.match(result.instructions, /Dock/)
})

test("read tokens never see dock_file_run or dock_stage_brief; file_run tokens see both", () => {
  const readTools = toolsFor(["read"]).map((t) => t.name)
  assert.equal(readTools.includes("dock_get_run"), true)
  assert.equal(readTools.includes("dock_export_workspace"), true)
  assert.equal(readTools.includes("dock_file_run"), false)
  assert.equal(readTools.includes("dock_stage_brief"), false)

  const writeTools = toolsFor(["read", "file_run"]).map((t) => t.name)
  assert.equal(writeTools.includes("dock_file_run"), true)
  assert.equal(writeTools.includes("dock_stage_brief"), true)

  assert.deepEqual(
    allowedToolNames(["read"]).sort(),
    toolsFor(["read"])
      .map((t) => t.name)
      .sort(),
  )
  assert.deepEqual(
    allowedToolNames(["read", "file_run"]).sort(),
    toolsFor(["read", "file_run"])
      .map((t) => t.name)
      .sort(),
  )
  assert.equal(findTool("dock_file_run")?.scope, "file_run")
  assert.equal(findTool("dock_stage_brief")?.scope, "file_run")
  assert.equal(findTool("dock_get_run")?.scope, "read")
  assert.equal(findTool("dock_export_workspace")?.scope, "read")
})

test("agent token format is strict", () => {
  assert.equal(isAgentTokenFormat("dock_" + "a".repeat(43)), true)
  assert.equal(isAgentTokenFormat("dock_short"), false)
  assert.equal(isAgentTokenFormat("bearer_" + "a".repeat(43)), false)
  assert.equal(isAgentTokenFormat("dock_" + "a".repeat(43) + "!"), false)
})

test("scopes normalize closed, defaulting to read and never widening", () => {
  assert.deepEqual(normalizeScopes(undefined), ["read"])
  assert.deepEqual(normalizeScopes([]), ["read"])
  assert.deepEqual(normalizeScopes(["ADMIN", "file_run", "file_run"]), ["file_run"])
  assert.deepEqual(normalizeScopes("approve"), ["approve"])
  assert.equal(hasScope(["read"], "file_run"), false)
})

test("search patterns strip PostgREST grammar characters", () => {
  assert.equal(likePattern("  pricing, (unit) %  "), "%pricing unit%")
  assert.equal(likePattern("   "), "")
  assert.equal(likePattern("a".repeat(200)).length, 82)
})

test("limits clamp to a safe range", () => {
  assert.equal(clampLimit(undefined, 20, 50), 20)
  assert.equal(clampLimit(0, 20, 50), 1)
  assert.equal(clampLimit(999, 20, 50), 50)
  assert.equal(clampLimit("7", 20, 50), 7)
})

test("brief ids must be uuids", () => {
  assert.equal(isUuid("3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b"), true)
  assert.equal(isUuid("not-a-brief"), false)
})
