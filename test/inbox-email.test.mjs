// Inbox email shaping: noise filtering, display names, dedupe, cap.
// Run: node --test test/inbox-email.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { isNoiseSender, senderDisplayName, toInboxEmails } from "../lib/inbox-email.ts"

test("machine senders are noise, humans are not", () => {
  assert.equal(isNoiseSender("Notifications <notifications@github.com>"), true)
  assert.equal(isNoiseSender("no-reply@vercel.com"), true)
  assert.equal(isNoiseSender("Maya Chen <maya@acme.co>"), false)
})

test("display names parse from name+address and bare addresses", () => {
  assert.equal(senderDisplayName("Maya Chen <maya@acme.co>"), "Maya Chen")
  assert.equal(senderDisplayName("maya@acme.co"), "maya")
  assert.equal(senderDisplayName(""), "")
})

test("toInboxEmails drops noise, dedupes ids, and caps the list", () => {
  const messages = [
    { id: "1", from: "Maya <maya@acme.co>", subject: "Contract", snippet: "signed", date: "2026-12-06" },
    { id: "1", from: "Maya <maya@acme.co>", subject: "dupe", snippet: "", date: "2026-12-06" },
    { id: "2", from: "no-reply@vercel.com", subject: "Deploy", snippet: "", date: "2026-12-06" },
    { id: "3", from: "Sam <sam@acme.co>", subject: "Intro", snippet: "hi", date: "2026-12-05" },
    { id: "4", from: "Ana <ana@acme.co>", subject: "Quote", snippet: "", date: "2026-12-04" },
  ]
  const out = toInboxEmails(messages, 2)
  assert.equal(out.length, 2)
  assert.deepEqual(out.map((e) => e.id), ["1", "3"])
  assert.equal(out[0].fromName, "Maya")
  assert.equal(out[0].signal, true)
})

test("an empty or malformed feed yields no rows", () => {
  assert.deepEqual(toInboxEmails([], 5), [])
  assert.deepEqual(toInboxEmails([{ id: "", from: "x@y.co" }], 5), [])
})
