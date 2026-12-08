// Run: node --test test/run-output.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { isEmptyDeliverable, WORKER_MAX_OUTPUT_TOKENS } from "../lib/run-output-pure.ts"

test("empty output with nothing staged is not a deliverable", () => {
  assert.equal(isEmptyDeliverable({ output: "", stagedProposalCount: 0 }), true)
  assert.equal(isEmptyDeliverable({ output: "  \n ", stagedProposalCount: 0 }), true)
  assert.equal(isEmptyDeliverable({ output: null, stagedProposalCount: 0 }), true)
})

test("text or a staged PR counts as delivered", () => {
  assert.equal(isEmptyDeliverable({ output: "## Fix\nDone", stagedProposalCount: 0 }), false)
  assert.equal(isEmptyDeliverable({ output: "", stagedProposalCount: 1 }), false)
})

test("worker output budget leaves room for reasoning models", () => {
  assert.ok(WORKER_MAX_OUTPUT_TOKENS >= 4000)
  const src = fs.readFileSync(new URL("../lib/worker.ts", import.meta.url), "utf8")
  assert.equal(/maxOutputTokens:\s*1[24]00\b/.test(src), false, "hard-coded 1200/1400 output cap is back")
  assert.match(src, /isEmptyDeliverable\(/)
})

test("repo fixes that only describe a change get one forced propose_github_pr pass", () => {
  const src = fs.readFileSync(new URL("../lib/worker.ts", import.meta.url), "utf8")
  const i = src.indexOf("proposal_nudge")
  assert.ok(i > 0, "nudge block missing")
  const block = src.slice(i - 1500, i + 2500)
  assert.match(block, /requiresProposal === true/)
  assert.match(block, /toolChoice: \{ type: "tool", toolName: "propose_github_pr" \}/)
  assert.ok(src.indexOf("proposal_nudge") < src.indexOf("const costCents ="), "nudge spend must be counted")
})
