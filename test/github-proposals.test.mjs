import assert from "node:assert/strict"
import test from "node:test"
import {
  computeGithubProposalHash,
  executeApprovedGithubProposal,
  formatGithubArtifactRef,
  formatGithubDecisionSummary,
  formatGithubDecisionTitle,
  isGithubProposalArtifactRef,
  validateGithubIssueProposal,
  validateGithubPrProposal,
} from "../lib/github-proposals.ts"

test("validateGithubIssueProposal accepts valid owner/repo and rejects traversal or empty bodies", () => {
  const valid = validateGithubIssueProposal({
    repo: "https://github.com/BiscayneDev/dock.git",
    title: "Add x402 rate-limit header docs",
    body: "Document X-Shipyard-Free-Calls-Remaining and Solana USDC settlement flow.",
    labels: ["docs", "x402"],
  })
  assert.equal(valid.ok, true)
  if (!valid.ok) return
  assert.equal(valid.value.repo, "BiscayneDev/dock")
  assert.equal(formatGithubArtifactRef(valid.value), "github:issue:BiscayneDev/dock")
  assert.equal(isGithubProposalArtifactRef(formatGithubArtifactRef(valid.value)), true)
  assert.equal(computeGithubProposalHash(valid.value).length, 64)

  const badRepo = validateGithubIssueProposal({
    repo: "../etc/passwd",
    title: "Bad repo",
    body: "Should be rejected cleanly.",
  })
  assert.equal(badRepo.ok, false)
})

test("validateGithubPrProposal enforces non-default branches, safe relative paths, and deterministic SHA-256 hash", () => {
  const mainBranchRejected = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    branchName: "main",
    title: "Direct push to main",
    body: "Must never push straight to main.",
    files: [{ path: "docs/note.md", content: "# Note\n" }],
  })
  assert.equal(mainBranchRejected.ok, false)

  const dotGitRejected = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    branchName: "dock/add-spec",
    title: "Attempt git hook write",
    body: "Must reject .git paths.",
    files: [{ path: ".git/config", content: "bad" }],
  })
  assert.equal(dotGitRejected.ok, false)

  const validA = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    branchName: "dock/x402-quickstart",
    title: "docs: add x402 quickstart guide",
    body: "Adds a concise x402 USDC quickstart for developers.",
    files: [
      { path: "docs/z.md", content: "Z\n" },
      { path: "docs/a.md", content: "A\n" },
    ],
  })
  const validB = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    branchName: "dock/x402-quickstart",
    title: "docs: add x402 quickstart guide",
    body: "Adds a concise x402 USDC quickstart for developers.",
    files: [
      { path: "docs/a.md", content: "A\n" },
      { path: "docs/z.md", content: "Z\n" },
    ],
  })
  assert.equal(validA.ok, true)
  assert.equal(validB.ok, true)
  if (!validA.ok || !validB.ok) return

  // File ordering is canonicalized, so identical file sets produce identical 64-char SHA-256 hashes.
  assert.equal(computeGithubProposalHash(validA.value), computeGithubProposalHash(validB.value))
  assert.equal(formatGithubArtifactRef(validA.value), "github:pr:BiscayneDev/dock#dock/x402-quickstart")
  assert.ok(formatGithubDecisionTitle(validA.value).length <= 260)
  const summary = formatGithubDecisionSummary(validA.value)
  assert.ok(summary.length <= 1900)
  assert.ok(summary.includes("+++ b/docs/a.md"))
})

test("executeApprovedGithubProposal executes Git Data tree/commit/branch/draft-PR sequence with 422 branch collision fallback", async () => {
  const checked = validateGithubPrProposal({
    repo: "BiscayneDev/dock",
    baseBranch: "main", baseRepoId: 71, baseSha: "a".repeat(40),
    branchName: "dock/x402-guide",
    title: "docs: add x402 guide",
    body: "Adds x402 developer quickstart.",
    files: [{ path: "docs/x402.md", content: "# x402\n" }],
  })
  assert.equal(checked.ok, true)
  if (!checked.ok) return

  const calls = []
  let refAttempts = 0
  const mockFetch = async (url, init = {}) => {
    const u = String(url).replace("https://api.github.com", "")
    const method = (init.method ?? "GET").toUpperCase()
    calls.push(`${method} ${u}`)

    const jsonResp = (status, body) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      })

    if (method === "GET" && u === "/repos/BiscayneDev/dock") {
      return jsonResp(200, { id: 71, full_name: "BiscayneDev/dock", default_branch: "main" })
    }
    if (method === "GET" && u === "/repos/BiscayneDev/dock/git/ref/heads/main") {
      return jsonResp(200, { object: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } })
    }
    if (method === "GET" && u === "/repos/BiscayneDev/dock/git/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") {
      return jsonResp(200, { tree: { sha: "base-tree-sha" } })
    }
    if (method === "POST" && u === "/repos/BiscayneDev/dock/git/trees") {
      return jsonResp(201, { sha: "new-tree-sha" })
    }
    if (method === "POST" && u === "/repos/BiscayneDev/dock/git/commits") {
      return jsonResp(201, { sha: "new-commit-sha" })
    }
    if (method === "POST" && u === "/repos/BiscayneDev/dock/git/refs") {
      refAttempts += 1
      // First ref attempt simulates existing branch (422), second succeeds with hash suffix!
      if (refAttempts === 1) {
        return jsonResp(422, { message: "Reference already exists" })
      }
      return jsonResp(201, { ref: "refs/heads/dock/x402-guide-abc123" })
    }
    if (method === "POST" && u === "/repos/BiscayneDev/dock/pulls") {
      const payload = JSON.parse(String(init.body))
      assert.equal(payload.draft, true)
      assert.match(payload.head, /^dock\/x402-guide-[0-9a-f]{6}$/)
      return jsonResp(201, { number: 88, html_url: "https://github.com/BiscayneDev/dock/pull/88" })
    }
    return jsonResp(404, { message: "unexpected route" })
  }

  const out = await executeApprovedGithubProposal(checked.value, {
    token: "test-token",
    fetchImpl: mockFetch,
  })
  assert.equal(out.kind, "pr")
  assert.equal(out.number, 88)
  assert.equal(out.url, "https://github.com/BiscayneDev/dock/pull/88")
  assert.equal(calls.length, 8)
})


test("approved PR must still target the reviewed repository and commit before any write", async () => {
  const pin = { baseBranch: "main", baseSha: "a".repeat(40), baseRepoId: 71 }
  const pr = { kind: "pr", repo: "team/app", branchName: "dock/fix", title: "Fix docs",
    body: "Fix a stale note.", files: [{ path: "notes.md", content: "updated" }] }
  const reviewed = { ...pr, ...pin }
  const writes = []
  for (const [proposal, repoId, sha] of [
    [reviewed, 71, "b".repeat(40)], [reviewed, 72, pin.baseSha], [pr, 71, pin.baseSha],
  ]) {
    await assert.rejects(executeApprovedGithubProposal(proposal, {
      token: "fixture", fetchImpl: async (url, init) => {
        if (init.method === "POST") writes.push(url)
        if (url.endsWith("/team/app")) return Response.json({ id: repoId, full_name: pr.repo, default_branch: "main" })
        if (url.endsWith("/heads/main")) return Response.json({ object: { sha } })
        return Response.json({ tree: { sha: "tree" } })
      },
    }), /restage/i)
    assert.deepEqual(writes, [])
  }
  const hash = computeGithubProposalHash(reviewed)
  for (const change of [{ baseRepoId: 72 }, { baseSha: "b".repeat(40) }, { baseBranch: "other" }])
    assert.notEqual(computeGithubProposalHash({ ...reviewed, ...change }), hash)
  assert.equal(computeGithubProposalHash(validateGithubPrProposal(reviewed).value), hash)
})
