// Email → knowledge document specs: doc id shape, OKF frontmatter, body, skips.
// Run: node --test test/email-knowledge.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildEmailDocSpec } from "../lib/email-knowledge.ts"

const NOW = "2026-12-07T12:00:00.000Z"

test("a real email becomes an active domain doc with a Gmail source", () => {
  const spec = buildEmailDocSpec(
    {
      id: "18c2f0a1b2c3d4e5",
      from: "Maya Chen <maya@acme.co>",
      subject: "Q1 contract — signed",
      date: "Mon, 7 Dec 2026 09:12:00 -0500",
      snippet: "Attaching the countersigned contract; wiring the deposit today.",
    },
    NOW,
  )
  assert.ok(spec)
  assert.equal(spec.docId, "email/gmail-18c2f0a1b2c3d4e5")
  assert.equal(spec.path, "email/gmail-18c2f0a1b2c3d4e5.md")
  assert.equal(spec.frontmatter.type, "domain")
  assert.equal(spec.frontmatter.title, "Q1 contract — signed")
  assert.equal(spec.frontmatter.status, "active")
  assert.deepEqual(spec.frontmatter.tags, ["email", "ingested"])
  assert.deepEqual(spec.frontmatter.verified, [])
  assert.equal(spec.frontmatter.generated.by, "agent:dock-ingest")
  assert.match(spec.frontmatter.stale_after, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(spec.frontmatter.sources.length, 1)
  assert.equal(spec.frontmatter.sources[0].resource, "gmail:18c2f0a1b2c3d4e5")
  assert.equal(spec.frontmatter.sources[0].author, "email:maya@acme.co")
  assert.match(spec.body, /Maya Chen/)
  assert.match(spec.body, /countersigned contract/)
  assert.match(spec.body, /mail\.google\.com/)
})

test("a message with neither subject nor snippet is skipped", () => {
  assert.equal(
    buildEmailDocSpec({ id: "abc", from: "x@y.co", subject: "  ", date: "", snippet: "" }, NOW),
    null,
  )
  assert.equal(buildEmailDocSpec({ id: "", from: "x@y.co", subject: "Hi", date: "", snippet: "" }, NOW), null)
})

test("ids are slugged into a safe doc path and long titles are clipped", () => {
  const spec = buildEmailDocSpec(
    { id: "A/B C#1", from: "a@b.co", subject: "x".repeat(400), date: "", snippet: "body" },
    NOW,
  )
  assert.ok(spec)
  assert.equal(spec.docId, "email/gmail-a-b-c-1")
  assert.ok(spec.frontmatter.title.length <= 160)
})
