import test from "node:test";
import assert from "node:assert/strict";
import { permissionsFor, modeForColumn, evaluateToolPolicy, DEFAULT_TOOL_DENY, EXPLORE_MODE_INSTRUCTION } from "../lib/tool-permissions.ts";

const TOOLS = [
  "read",
  "write",
  "edit",
  "bash",
  "grep",
  "glob",
  "webfetch",
  "web_search",
  "diagnostics",
  "memory",
  "flag_knowledge",
  "write_deliverable",
  "propose_github_issue",
  "propose_github_pr",
  "tinker_update",
  "tinker_records",
  "inspect_workspace",
  "stage_swarm_brief",
  "buoy_discover",
  "buoy_call",
  "github_list_files",
  "github_read_file",
  "google_calendar_events",
  "gmail_search",
  "create_usdc_paylink",
  "propose_x402_endpoint",
  "propose_payout_change",
  "render_html_preview",
];

test("plan mode permissions", () => {
  const perms = Object.fromEntries(permissionsFor("plan").map(p => [p.tool, p]));
  assert.deepEqual([...TOOLS].sort(), Object.keys(perms).sort());
  for (const t of ["read", "grep", "glob", "webfetch", "web_search", "inspect_workspace", "tinker_records", "buoy_discover", "github_list_files", "github_read_file", "google_calendar_events", "gmail_search"]) {
    assert.deepEqual(perms[t], { tool: t, allowed: true, ask: false });
  }
  for (const t of ["write", "edit", "diagnostics", "flag_knowledge", "write_deliverable", "propose_github_issue", "propose_github_pr", "stage_swarm_brief", "buoy_call", "create_usdc_paylink", "propose_x402_endpoint", "propose_payout_change", "render_html_preview"]) {
    assert.deepEqual(perms[t], { tool: t, allowed: false, ask: false });
  }
  assert.deepEqual(perms.bash, { tool: "bash", allowed: false, ask: true });
  assert.deepEqual(perms.memory, { tool: "memory", allowed: true, ask: false });
});

test("build mode permissions", () => {
  const perms = Object.fromEntries(permissionsFor("build").map(p => [p.tool, p]));
  assert.deepEqual([...TOOLS].sort(), Object.keys(perms).sort());
  for (const t of TOOLS) assert.deepEqual(perms[t], { tool: t, allowed: true, ask: false });
});

test("explore mode permissions", () => {
  const perms = Object.fromEntries(permissionsFor("explore").map(p => [p.tool, p]));
  assert.deepEqual([...TOOLS].sort(), Object.keys(perms).sort());
  for (const t of ["read", "grep", "glob", "web_search", "buoy_discover", "github_list_files", "github_read_file", "google_calendar_events", "gmail_search"]) {
    assert.deepEqual(perms[t], { tool: t, allowed: true, ask: false });
  }
  assert.deepEqual(perms.bash, { tool: "bash", allowed: false, ask: true });
  for (const t of ["write", "edit", "webfetch", "diagnostics", "memory", "flag_knowledge", "write_deliverable", "propose_github_issue", "propose_github_pr", "inspect_workspace", "tinker_records", "stage_swarm_brief", "buoy_call", "create_usdc_paylink", "propose_x402_endpoint", "propose_payout_change", "render_html_preview"]) {
    assert.deepEqual(perms[t], { tool: t, allowed: false, ask: false }, t);
  }
});

test("web_search, write_deliverable, and github proposal policy across plan, build, and explore", () => {
  for (const mode of ["plan", "build", "explore"]) {
    assert.equal(evaluateToolPolicy({ mode, tool: "web_search" }), "allow", `web_search in ${mode}`);
  }
  assert.equal(evaluateToolPolicy({ mode: "build", tool: "write_deliverable" }), "allow");
  assert.equal(evaluateToolPolicy({ mode: "plan", tool: "write_deliverable" }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "explore", tool: "write_deliverable" }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "build", tool: "propose_github_issue" }), "allow");
  assert.equal(evaluateToolPolicy({ mode: "plan", tool: "propose_github_issue" }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "build", tool: "propose_github_pr" }), "allow");
  assert.equal(evaluateToolPolicy({ mode: "explore", tool: "propose_github_pr" }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "explore", tool: "webfetch" }), "deny");
});

test("modeForColumn mappings", () => {
  for (const c of ["Backlog", "Planned", "Plan Review"]) assert.equal(modeForColumn(c), "plan", c);
  for (const c of ["In Progress", "Review", "Testing"]) assert.equal(modeForColumn(c), "build", c);
});

test("modeForColumn unknown column defaults to plan", () => {
  assert.equal(modeForColumn("Done"), "plan");
  assert.equal(modeForColumn(""), "plan");
  assert.equal(modeForColumn("Weird Column"), "plan");
});

test("EXPLORE_MODE_INSTRUCTION exists and is non-trivial", () => {
  assert.equal(typeof EXPLORE_MODE_INSTRUCTION, "string");
  assert.ok(EXPLORE_MODE_INSTRUCTION.length > 20, "non-trivial length");
  assert.match(EXPLORE_MODE_INSTRUCTION, /READ-ONLY|research/i);
});

// ── Deny-by-default policy (WS5) ────────────────────────────────────────────────

test("policy ordering: deny beats ask beats allow", () => {
  const base = { mode: "build", tool: "read" };
  assert.equal(evaluateToolPolicy({ ...base, deny: ["read"], ask: ["read"], allow: ["read"] }), "deny");
  assert.equal(evaluateToolPolicy({ ...base, ask: ["read"], allow: ["read"] }), "ask");
  assert.equal(evaluateToolPolicy({ ...base, allow: ["read"] }), "allow");
  assert.equal(evaluateToolPolicy({ mode: "plan", tool: "bash" }), "ask");
  assert.equal(evaluateToolPolicy({ mode: "plan", tool: "bash", allow: ["bash"] }), "allow");
  assert.equal(evaluateToolPolicy({ mode: "plan", tool: "bash", deny: ["bash"], allow: ["bash"] }), "deny");
});

test("unknown tools are denied in every mode, even when explicitly allowed", () => {
  for (const mode of ["plan", "build", "explore"]) {
    assert.equal(evaluateToolPolicy({ mode, tool: "teleport" }), "deny", mode);
    assert.equal(evaluateToolPolicy({ mode, tool: "teleport", allow: ["teleport"], ask: ["teleport"] }), "deny", mode);
    assert.equal(evaluateToolPolicy({ mode, tool: "" }), "deny", mode);
  }
});

test("default denies are a floor: allow cannot lift them, workspace deny extends them", () => {
  for (const mode of ["plan", "build", "explore"]) {
    for (const tool of DEFAULT_TOOL_DENY[mode]) {
      assert.equal(evaluateToolPolicy({ mode, tool, allow: [tool] }), "deny", `${mode}:${tool}`);
    }
  }
  assert.equal(evaluateToolPolicy({ mode: "build", tool: "write", deny: ["write"] }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "build", tool: "write" }), "allow");
});

test("evaluateToolPolicy matches permissionsFor defaults in all three modes", () => {
  for (const mode of ["plan", "build", "explore"]) {
    for (const p of permissionsFor(mode)) {
      const expected = p.allowed ? "allow" : p.ask ? "ask" : "deny";
      assert.equal(evaluateToolPolicy({ mode, tool: p.tool }), expected, `${mode}:${p.tool}`);
    }
  }
});

test("policy fails closed on malformed input", () => {
  assert.equal(evaluateToolPolicy({ mode: "nope", tool: "read" }), "deny");
  assert.equal(evaluateToolPolicy({ mode: "build", tool: 42 }), "deny");
});
