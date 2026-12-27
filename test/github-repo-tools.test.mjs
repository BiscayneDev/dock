import test from "node:test"
import assert from "node:assert/strict"
import {
  applySurgicalEdits,
  decodeGithubFileContent,
  filterGithubTreeEntries,
  sliceNumberedLines,
} from "../lib/github-repo-tools-pure.ts"
import {
  computeGithubProposalHash,
  formatGithubDecisionSummary,
} from "../lib/github-proposals.ts"
import { summarizeToolCallLabel } from "../lib/worker-tools-pure.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"

test("filterGithubTreeEntries skips vendor/build noise and matches dir + glob patterns", () => {
  const tree = [
    { path: "node_modules/pkg/index.js", type: "blob", size: 500 },
    { path: "package-lock.json", type: "blob", size: 120_000 },
    { path: "lib/worker.ts", type: "blob", size: 4200 },
    { path: "lib/worker-tools.ts", type: "blob", size: 8100 },
    { path: "components/work/SwarmPanel.tsx", type: "blob", size: 15_000 },
    { path: "components", type: "tree" },
  ]

  const all = filterGithubTreeEntries(tree)
  assert.deepEqual(
    all.files.map((f) => f.path),
    ["components/work/SwarmPanel.tsx", "lib/worker-tools.ts", "lib/worker.ts"],
  )

  const tsxOnly = filterGithubTreeEntries(tree, { dir: "components", pattern: "*.tsx" })
  assert.deepEqual(
    tsxOnly.files.map((f) => f.path),
    ["components/work/SwarmPanel.tsx"],
  )
})

test("decodeGithubFileContent decodes UTF-8 base64 payloads and rejects binary NUL files", () => {
  const b64 = Buffer.from("export const RATE = 20;\n", "utf8").toString("base64")
  const ok = decodeGithubFileContent({ contentBase64: `${b64.slice(0, 8)}\n${b64.slice(8)}`, encoding: "base64" })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.text, "export const RATE = 20;\n")

  const binB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]).toString("base64")
  const bad = decodeGithubFileContent({ contentBase64: binB64, encoding: "base64" })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.error, /Binary files/)
})

test("sliceNumberedLines returns 1-indexed source lines and reports pagination accurately", () => {
  const src = ["line a", "line b", "line c", "line d", "line e"].join("\n")
  const slice = sliceNumberedLines(src, { startLine: 2, endLine: 4 })
  assert.equal(slice.totalLines, 5)
  assert.equal(slice.startLine, 2)
  assert.equal(slice.endLine, 4)
  assert.equal(slice.hasMore, true)
  assert.equal(slice.numberedText, "2|line b\n3|line c\n4|line d")
})

test("applySurgicalEdits enforces unique hunks, normalizes CRLF, and produces compact unified diffs", () => {
  const original = [
    "import { x } from './x'",
    "",
    "export function getSeatPrice(plan: string): number {",
    "  if (plan === 'pro') return 15",
    "  return 0",
    "}",
    "",
  ].join("\r\n")

  const missing = applySurgicalEdits(
    original,
    [{ oldString: "return 999", newString: "return 20" }],
    "lib/pricing.ts",
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /oldString was not found/)

  const dupSource = "const a = 1\nconst b = 1\n"
  const ambiguous = applySurgicalEdits(dupSource, [{ oldString: "= 1", newString: "= 2" }], "lib/dup.ts")
  assert.equal(ambiguous.ok, false)
  if (!ambiguous.ok) assert.match(ambiguous.error, /matched 2 locations/)

  const applied = applySurgicalEdits(
    original,
    [
      {
        oldString: "  if (plan === 'pro') return 15",
        newString: "  if (plan === 'pro') return 20",
      },
    ],
    "lib/pricing.ts",
  )
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.ok(applied.content.includes("if (plan === 'pro') return 20"))
  assert.ok(applied.diffPreview.includes("-  if (plan === 'pro') return 15"))
  assert.ok(applied.diffPreview.includes("+  if (plan === 'pro') return 20"))
})

test("Builder workflow: github_list_files -> github_read_file -> multi-file surgical + new-file propose_github_pr stages SHA-256-pinned diff in Inbox", async () => {
  const baseSource = [
    "// Billing meter",
    "export const BASE_SEAT_USD = 15",
    "export const OVERAGE_PACK_USD = 10",
    "",
  ].join("\n")

  const fileReads = []
  const mockFetch = async (input) => {
    const u = String(input).replace("https://api.github.com", "")
    const jsonResp = (status, body) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })

    if (u === "/repos/BiscayneDev/dock") {
      return jsonResp(200, { id: 71, full_name: "BiscayneDev/dock", default_branch: "main" })
    }
    if (u === "/repos/BiscayneDev/dock/git/ref/heads/main") return jsonResp(200, { object: { sha: "a".repeat(40) } })
    if (u === "/repos/BiscayneDev/dock/git/trees/main?recursive=1") {
      return jsonResp(200, {
        truncated: false,
        tree: [
          { path: "lib/billing-meter.ts", type: "blob", size: baseSource.length },
          { path: "node_modules/ai/index.js", type: "blob", size: 9000 },
        ],
      })
    }
    if (u.startsWith("/repos/BiscayneDev/dock/contents/lib/billing-meter.ts")) {
      fileReads.push(u)
      return jsonResp(200, {
        type: "file",
        encoding: "base64",
        size: baseSource.length,
        sha: "sha-billing-1",
        content: Buffer.from(baseSource, "utf8").toString("base64"),
      })
    }
    return jsonResp(404, { message: `unexpected ${u}` })
  }

  let capturedProposal = null
  const tools = buildWorkerTools({
    admin: /** @type {any} */ ({}),
    workspaceId: "ws-1",
    ownerId: "owner-1",
    runId: "run-builder-1",
    agentKey: "builder",
    mode: "build",
    githubEnabled: true,
    githubToken: "gh-test-token",
    fetchImpl: mockFetch,
    stageGithubProposal: async ({ proposal }) => {
      capturedProposal = proposal
      return {
        ok: true,
        decisionId: "dec-pr-1",
        artifactRef: `github:pr:${proposal.repo}#${proposal.branchName}`,
        artifactHash: computeGithubProposalHash(proposal),
        reused: false,
      }
    },
  })

  // Plan/explore also expose read-only repo tools while denying propose_github_pr
  const exploreTools = buildWorkerTools({
    admin: /** @type {any} */ ({}),
    workspaceId: "ws-1",
    ownerId: "owner-1",
    runId: "run-explore-1",
    mode: "explore",
    githubEnabled: true,
    fetchImpl: mockFetch,
  })
  assert.ok("github_list_files" in exploreTools)
  assert.ok("github_read_file" in exploreTools)
  assert.ok(!("propose_github_pr" in exploreTools))

  const listed = await tools.github_list_files.execute({ repo: "BiscayneDev/dock" }, /** @type {any} */ ({}))
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.files.map((f) => f.path), ["lib/billing-meter.ts"])

  const readRes = await tools.github_read_file.execute(
    { repo: "BiscayneDev/dock", path: "lib/billing-meter.ts" },
    /** @type {any} */ ({}),
  )
  assert.equal(readRes.ok, true)
  assert.ok(readRes.content.includes("2|export const BASE_SEAT_USD = 15"))

  const staged = await tools.propose_github_pr.execute(
    {
      repo: "BiscayneDev/dock",
      branchName: "dock/seat-price-20",
      title: "feat(billing): update base seat price to $20 and add migration note",
      body: "Updates BASE_SEAT_USD after inspecting lib/billing-meter.ts and adds migration docs.",
      files: [
        {
          path: "lib/billing-meter.ts",
          edits: [
            {
              oldString: "export const BASE_SEAT_USD = 15",
              newString: "export const BASE_SEAT_USD = 20",
            },
          ],
        },
        {
          path: "docs/pricing-migration.md",
          content: "# Pricing Migration\n\nBase seat updated to $20/mo.\n",
        },
      ],
    },
    /** @type {any} */ ({}),
  )

  assert.equal(staged.staged, true)
  assert.equal(fileReads.at(-1), "/repos/BiscayneDev/dock/contents/lib/billing-meter.ts?ref=" + "a".repeat(40))
  assert.equal(capturedProposal.baseRepoId, 71)
  assert.equal(capturedProposal.baseSha, "a".repeat(40))
  assert.deepEqual(staged.filesStaged, ["docs/pricing-migration.md", "lib/billing-meter.ts"])
  assert.ok(capturedProposal)

  const summary = formatGithubDecisionSummary(capturedProposal)
  assert.ok(summary.includes("-export const BASE_SEAT_USD = 15"), "Inbox summary shows exact removed line")
  assert.ok(summary.includes("+export const BASE_SEAT_USD = 20"), "Inbox summary shows exact added line")
  assert.equal(
    summarizeToolCallLabel("github_read_file", { repo: "BiscayneDev/dock", path: "lib/billing-meter.ts" }),
    "Reading BiscayneDev/dock:lib/billing-meter.ts",
  )
})
