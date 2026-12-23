import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { fixtures } from "../lib/pinpoint-fixtures.ts"

const base = "a".repeat(40),
  fix = "b".repeat(40)
const driver = "test/pinpoint-demo.mjs"
const source = "src/money.ts"
const script = `// @pinpoint round
// @sources src/money.ts
import assert from "node:assert/strict"
import {round} from "../src/money.ts"
assert.equal(round(1.2),1,"PINPOINT_REGRESSION")`
const proposal = {
  kind: "pr",
  repo: "owner/demo",
  files: [
    { path: driver, content: script },
    { path: source, content: "export const round = Math.round" },
  ],
}
function run(edit = () => {}) {
  const commit = {
    sha: fix,
    parents: [{ sha: base }],
    files: proposal.files.map(({ path, content }) => ({
      filename: path,
      status: path === driver ? "added" : "modified",
      sha: createHash("sha1")
        .update("blob " + Buffer.byteLength(content) + "\0" + content)
        .digest("hex"),
    })),
  }
  edit(commit)
  return fixtures(proposal, base, fix, "fixture", async (url, options) => {
    assert.equal(options.redirect, "error")
    if (url.endsWith("commits/" + fix)) return Response.json(commit)
    assert.ok(url.endsWith("contents/" + source + "?ref=" + base))
    return Response.json({ type: "file", encoding: "base64", content: Buffer.from("old").toString("base64") })
  })
}
test("cloud worker pins the parent, reuses the scenario and stages the approved change", async () => {
  const { before, after } = await run()
  assert.equal(before[driver], after[driver])
  assert.equal(before[source], "old")
  assert.equal(after[source], proposal.files[1].content)
})
test("reject unrelated commits, merge commits, unapproved files and changed test bytes", async () => {
  for (const edit of [
    (c) => (c.sha = base),
    (c) => c.parents.push({ sha: fix }),
    (c) => (c.files[0].sha = base),
    (c) => (c.files[1].filename = "other.ts"),
    (c) => c.files.pop(),
  ]) {
    assert.equal(await run(edit), null)
  }
})
