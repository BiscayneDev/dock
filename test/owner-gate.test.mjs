import assert from "node:assert/strict"
import test from "node:test"
import { isBetaPathAllowed, isInstanceOwnerEmail } from "../lib/owner-gate.ts"

test("isInstanceOwnerEmail matches normalized emails and fails closed when unset", () => {
  assert.equal(isInstanceOwnerEmail("Halsey@Example.com ", " halsey@example.com"), true)
  assert.equal(isInstanceOwnerEmail("beta@example.com", "halsey@example.com"), false)
  assert.equal(isInstanceOwnerEmail("halsey@example.com", ""), false)
  assert.equal(isInstanceOwnerEmail(null, "halsey@example.com"), false)
})

test("isBetaPathAllowed unlocks all 6 workspace surfaces & swarm APIs while keeping admin invite-minting owner-only", () => {
  for (const allowed of [
    "/onboarding",
    "/work",
    "/inbox",
    "/assistant",
    "/agents",
    "/knowledge",
    "/settings",
    "/api/swarm",
    "/api/swarm/stream",
    "/api/briefs/123/approve",
    "/api/inbox",
    "/api/decisions/123",
    "/api/knowledge/docs",
    "/api/agents",
    "/api/conversations",
    "/api/chat/stream",
    "/api/invites/redeem",
  ]) {
    assert.equal(isBetaPathAllowed(allowed), true, `expected allowed: ${allowed}`)
  }

  for (const denied of [
    "/api/invites",
    "/api/invites/123",
    "/api/company/goals",
    "/api/treasury",
    "/api/intel",
  ]) {
    assert.equal(isBetaPathAllowed(denied), false, `expected owner-only: ${denied}`)
  }
})
