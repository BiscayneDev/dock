import { test } from "node:test"
import assert from "node:assert/strict"
import { MCP_CLIENTS, mcpClientSetup } from "../lib/mcp-client-setup.ts"

const origin = "https://dock-harness.vercel.app"
test("report configuration is copy-ready, prompt-gated and contains no bearer value", () => {
  const codex = mcpClientSetup(origin, true, "Codex")
  assert.equal(codex.secret, "DOCK_REPORT_TOKEN")
  assert.equal(codex.destination, "~/.codex/config.toml")
  assert.equal(codex.config, [
    "[mcp_servers.dock_reports]",
    'url = "https://dock-harness.vercel.app/api/mcp"',
    'bearer_token_env_var = "DOCK_REPORT_TOKEN"',
    'enabled_tools = ["dock_report_pr"]',
    'default_tools_approval_mode = "prompt"',
  ].join("\n"))
  for (const client of MCP_CLIENTS) {
    const { config } = mcpClientSetup(origin, true, client)
    assert.ok(config.includes(origin + "/api/mcp"))
    assert.ok(config.includes("DOCK_REPORT_TOKEN"))
    assert.doesNotMatch(config, /dock-report-v2_|dock_file_run|dock_today/)
  }
})

test("Claude and Hermes examples preserve their documented environment placeholders", () => {
  const claude = mcpClientSetup(origin, true, "Claude Code")
  assert.deepEqual(JSON.parse(claude.config), { mcpServers: { dock_reports: {
    type: "http", url: origin + "/api/mcp", headers: { Authorization: "Bearer ${DOCK_REPORT_TOKEN}" },
  } } })
  const hermes = mcpClientSetup(origin, true, "Hermes")
  assert.match(hermes.config, /Authorization: "Bearer \$\{DOCK_REPORT_TOKEN\}"/)
  assert.match(hermes.config, /include: \[dock_report_pr\]/)
})

test("existing read/run clients retain their separate secret and unfiltered tool discovery", () => {
  for (const client of MCP_CLIENTS) {
    const setup = mcpClientSetup(origin, false, client)
    assert.equal(setup.secret, "DOCK_MCP_TOKEN")
    assert.match(setup.config, /DOCK_MCP_TOKEN/)
    assert.doesNotMatch(setup.config, /dock_reports|dock_report_pr|DOCK_REPORT_TOKEN|DOCK_AGENT_TOKEN/)
  }
})

test("setup accepts only exact HTTPS or loopback origins, never userinfo, a path or a query", () => {
  for (const bad of [
    "https://a.example/path", "https://a.example?secret=1", "https://a.example/#f",
    "https://user:pass@a.example", "http://a.example", "file:///tmp/dock", "https://a.example/",
  ]) assert.throws(() => mcpClientSetup(bad, true, "Codex"))
  for (const local of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
    assert.ok(mcpClientSetup(local, true, "Codex").config.includes(local + "/api/mcp"))
  }
})
