import test from "node:test"
import assert from "node:assert/strict"
import {
  extractUpstreamRunIds,
  formatUpstreamContextBlock,
  resolveWorkerHtmlArtifact,
  nextStreamWaveAction,
} from "../lib/worker-upstream-pure.ts"

// ── 1. extractUpstreamRunIds ───────────────────────────────────────────────────

test("extractUpstreamRunIds trims, filters non-strings/empties, dedupes in order, and caps at 8", () => {
  assert.deepEqual(extractUpstreamRunIds(null), [])
  assert.deepEqual(extractUpstreamRunIds(undefined), [])
  assert.deepEqual(extractUpstreamRunIds("not-an-object"), [])
  assert.deepEqual(extractUpstreamRunIds([]), [])
  assert.deepEqual(extractUpstreamRunIds({}), [])
  assert.deepEqual(extractUpstreamRunIds({ dependsOnRunIds: "run-1" }), [])

  const ids = extractUpstreamRunIds({
    dependsOnRunIds: [
      " run-1 ",
      "",
      "   ",
      42,
      null,
      "run-2",
      "run-1",
      "run-3",
      "run-4",
      "run-5",
      "run-6",
      "run-7",
      "run-8",
      "run-9",
      "run-10",
    ],
  })
  assert.deepEqual(ids, ["run-1", "run-2", "run-3", "run-4", "run-5", "run-6", "run-7", "run-8"])
})

// ── 2. formatUpstreamContextBlock ──────────────────────────────────────────────

test("formatUpstreamContextBlock returns null when no runs have non-empty output", () => {
  assert.equal(formatUpstreamContextBlock([]), null)
  assert.equal(
    formatUpstreamContextBlock([
      { agentKey: "scout", stepId: "s1", output: null },
      { agentKey: "baron", stepId: "s2", output: "   \n\t " },
    ]),
    null,
  )
})

test("formatUpstreamContextBlock formats upstream runs in order and caps per-run and total length", () => {
  const block = formatUpstreamContextBlock([
    { agentKey: "scout", stepId: "research", output: "  Competitors charge $29-$99/mo.  " },
    { agentKey: "empty-agent", stepId: "skip", output: "   " },
    { agentKey: "baron", stepId: null, output: "Gross margin target is 80%." },
  ])

  assert.ok(block !== null)
  assert.ok(
    block.startsWith(
      "UPSTREAM SPECIALIST DELIVERABLES (ground every claim in this verified output; never invent unshipped features):",
    ),
  )
  assert.match(block, /### Upstream research \(scout\)\nCompetitors charge \$29-\$99\/mo\./)
  assert.match(block, /### Upstream baron \(baron\)\nGross margin target is 80%\./)
  assert.doesNotMatch(block, /empty-agent/)

  // Per-run cap (6000) and total cap (14000)
  const hugeRuns = [
    { agentKey: "scout", stepId: "s1", output: "1".repeat(8000) },
    { agentKey: "builder", stepId: "s2", output: "2".repeat(8000) },
    { agentKey: "baron", stepId: "s3", output: "3".repeat(8000) },
  ]
  const capped = formatUpstreamContextBlock(hugeRuns)
  assert.ok(capped !== null)
  assert.ok(capped.length <= 14_000, `expected <= 14000 chars, got ${capped.length}`)
  assert.ok(capped.includes(`### Upstream s1 (scout)\n${"1".repeat(6000)}\n\n### Upstream s2`))
})

// ── 3. resolveWorkerHtmlArtifact ───────────────────────────────────────────────

test("resolveWorkerHtmlArtifact resolves tool-only staged previews (last-wins) and appends fenced block", () => {
  const htmlV1 = "<!doctype html><html><body><main><h1>Draft 1</h1><p>Initial layout</p></main></body></html>"
  const htmlV2 = "<!doctype html><html><body><main><h1>Final Launchpad</h1><p>Refined conversion hero</p></main></body></html>"

  const res = resolveWorkerHtmlArtifact("Built the conversion-ready landing page.", [
    { title: "Draft 1", html: htmlV1 },
    { title: "Final Launchpad", html: htmlV2 },
  ])

  assert.ok(res !== null)
  assert.equal(res.fromTool, true)
  assert.equal(res.version, 1)
  assert.equal(res.title, "Final Launchpad")
  assert.equal(res.html, htmlV2)
  assert.match(res.id, /^[0-9a-f-]{36}$/i)
  assert.match(res.fencedText, /^Built the conversion-ready landing page\.\n\n```html title="Final Launchpad"\n/)
  assert.ok(res.fencedText.endsWith("\n```"))
})

test("resolveWorkerHtmlArtifact preserves inline fenced HTML without duplicating fence", () => {
  const inlineHtml =
    "<!doctype html><html><body><section><h1>Pricing Calculator</h1><p>Interactive slider</p></section></body></html>"
  const textWithFence = `Here is your interactive prototype:\n\n\`\`\`html title="Pricing Calculator"\n${inlineHtml}\n\`\`\``

  const res = resolveWorkerHtmlArtifact(textWithFence, [
    { title: "Earlier Staged", html: "<!doctype html><html><body><div>old</div></body></html>" },
  ])

  assert.ok(res !== null)
  assert.equal(res.fromTool, false)
  assert.equal(res.title, "Pricing Calculator")
  assert.equal(res.html, inlineHtml)
  assert.equal(res.fencedText, textWithFence)
})

test("resolveWorkerHtmlArtifact returns null when neither inline HTML nor staged preview exists", () => {
  assert.equal(resolveWorkerHtmlArtifact("Plain markdown analysis with no HTML.", []), null)
})

// ── 4. nextStreamWaveAction ────────────────────────────────────────────────────

test("nextStreamWaveAction progresses wave 1 -> wait -> wave 2 -> done cleanly", () => {
  // Empty rows -> done
  assert.deepEqual(nextStreamWaveAction([]), { kind: "done" })

  // Wave 1: two root runs queued, one downstream run waiting on both
  const wave1Rows = [
    { id: "r1", status: "queued", payload: { stepId: "s1", dependsOnRunIds: [] } },
    { id: "r2", status: "queued", payload: { stepId: "s2", dependsOnRunIds: [] } },
    { id: "r3", status: "queued", payload: { stepId: "s3", dependsOnRunIds: ["r1", "r2"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(wave1Rows), { kind: "claim", runIds: ["r1", "r2"] })

  // Respects maxPerWave cap
  assert.deepEqual(nextStreamWaveAction(wave1Rows, 1), { kind: "claim", runIds: ["r1"] })

  // While r1 succeeded and r2 is still running (owned by another worker), wait
  const midWaveRows = [
    { id: "r1", status: "succeeded", payload: { stepId: "s1" } },
    { id: "r2", status: "running", payload: { stepId: "s2" } },
    { id: "r3", status: "queued", payload: { stepId: "s3", dependsOnRunIds: ["r1", "r2"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(midWaveRows), { kind: "wait" })

  // Wave 2: r1 and r2 succeeded -> r3 is now ready to claim
  const wave2Rows = [
    { id: "r1", status: "succeeded", payload: { stepId: "s1" } },
    { id: "r2", status: "succeeded", payload: { stepId: "s2" } },
    { id: "r3", status: "queued", payload: { stepId: "s3", dependsOnRunIds: ["r1", "r2"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(wave2Rows), { kind: "claim", runIds: ["r3"] })

  // All terminal -> done
  const finishedRows = [
    { id: "r1", status: "succeeded", payload: { stepId: "s1" } },
    { id: "r2", status: "succeeded", payload: { stepId: "s2" } },
    { id: "r3", status: "succeeded", payload: { stepId: "s3", dependsOnRunIds: ["r1", "r2"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(finishedRows), { kind: "done" })
})

test("nextStreamWaveAction returns done immediately (never spins) when upstream failed or cancelled leaving queued downstream blocked", () => {
  const upstreamFailedRows = [
    { id: "r1", status: "failed", payload: { stepId: "s1" } },
    { id: "r2", status: "succeeded", payload: { stepId: "s2" } },
    { id: "r3", status: "queued", payload: { stepId: "s3", dependsOnRunIds: ["r1", "r2"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(upstreamFailedRows), { kind: "done" })

  const upstreamCancelledRows = [
    { id: "r1", status: "cancelled", payload: { stepId: "s1" } },
    { id: "r2", status: "queued", payload: { stepId: "s2", dependsOnRunIds: ["r1"] } },
  ]
  assert.deepEqual(nextStreamWaveAction(upstreamCancelledRows), { kind: "done" })
})
