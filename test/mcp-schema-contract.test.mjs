// Tripwire: every column the MCP route selects must exist in production.
// A missing column made dock_today report zero briefs and dock_get_brief fail.
// Run: node --test test/mcp-schema-contract.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const COLUMNS = {
  beacon_targets: "workspace_id repo_id repo owner_id checked_at head lease lease_until status",
  workspaces: "id owner_id",
  project_briefs: "id workspace_id owner_id project_id conversation_id run_id agent_key goal context deliverables budget_cents risk_flags state output_summary error created_at updated_at decided_at finished_at assignments",
  task_runs: "id workspace_id owner_id project_id agent_id agent_key target status payload model budget_cents spent_cents lease_owner lease_until attempts max_attempts error output created_at updated_at started_at finished_at acting_as actor_kind actor_ref",
  task_run_events: "id run_id kind data created_at",
  ledger_entries: "id workspace_id owner_id project_id brief_id run_id kind agent_key summary cost_cents created_at",
  knowledge_documents: "id workspace_id owner_id doc_id doc_path type title description resource status trust_tier freshness tags sources stale_after superseded_by content_hash body frontmatter created_at updated_at",
  decisions: "id workspace_id owner_id kind title summary artifact_ref artifact_hash requested_by_run options reason status decided_by decided_at expires_at snoozed_until producer_id created_at updated_at",
}

test("MCP route selects only columns that exist", () => {
  const src = fs.readFileSync(new URL("../app/api/mcp/route.ts", import.meta.url), "utf8")
  const re = /\.from\("([a-z_]+)"\)\s*\.select\(\s*"([^"]+)"/g
  let m, checked = 0
  while ((m = re.exec(src))) {
    const [, table, cols] = m
    const known = COLUMNS[table]
    if (!known) continue
    const set = new Set(known.split(" "))
    for (const col of cols.split(",").map((c) => c.trim()).filter(Boolean)) {
      assert.ok(set.has(col), `${table}.${col} does not exist`)
    }
    checked++
  }
  assert.ok(checked >= 6, `expected to check several selects, checked ${checked}`)
})
