import { test } from "node:test"
import assert from "node:assert/strict"
import { sourceLink } from "../components/knowledge/source-link.ts"

const sha = "abc12345".repeat(5)
test("source references open the indexed commit and encode each file path segment", () => {
  const root = "https://github.com/Acme/test.app"
  assert.equal(sourceLink("Acme/test.app", sha), root + "/tree/" + sha)
  assert.equal(sourceLink("Acme/test.app", sha, "src/naïve #1?.ts", 42), root + "/blob/" + sha + "/src/na%C3%AFve%20%231%3F.ts#L42")
  assert.equal(sourceLink("Acme/test.app", sha, "lib.ts", 0), root + "/blob/" + sha + "/lib.ts")
})
test("untrusted repository and file metadata cannot redirect the evidence link", () => {
  for (const repo of ["//outside.example", "another", "../other", "a/b/c"]) assert.equal(sourceLink(repo, sha), undefined)
  assert.equal(sourceLink("a/b", "main"), undefined)
  assert.equal(sourceLink("a/b", sha, "../x.ts", 4), undefined)
})
