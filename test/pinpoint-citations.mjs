import assert from "node:assert/strict"
import { checkReply } from "../lib/beacon-quality.ts"

function verdict(text, ...urls) {
  const sources = urls.map((url) => ({ url }))
  return checkReply("", text, [{ toolName: "search", output: { sources } }], false)
}

const url = "https://example.org/Go_(language)"
const link = `[Go](${url})`
assert.equal(verdict(link, url.slice(0, -1)), "unverified-links", "PINPOINT_REGRESSION")
assert.equal(verdict(link, url), "matched-links")
assert.equal(verdict(`See ${url}.`, url), "matched-links")
const nested = "https://example.org/a_(b_(c))/d?q=5&lang=en"
assert.equal(verdict(`[A](${nested}) and ${link}.`, nested, url), "matched-links")
assert.equal(verdict(`[A](${nested}) and ${link}.`, nested), "unverified-links")
assert.equal(verdict("See (https://example.org/a).", "https://example.org/a"), "matched-links")
assert.equal(verdict(`https://example.org/a_(b ${url}`, "https://example.org/a_(b", url), "matched-links")
assert.equal(verdict("[https://example.org/a]", "https://example.org/a"), "matched-links")
