import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveActiveWorkspace,
  canInvite,
  canManageMembers,
  isWorkspaceRole,
} from "../lib/workspace-access.ts";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const WS_C = "33333333-3333-4333-8333-333333333333";

test("owned workspace wins over any membership", () => {
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: WS_A,
    memberships: [{ workspaceId: WS_B, role: "admin", createdAt: "2026-12-01T00:00:00.000Z" }],
  });
  assert.deepEqual(resolved, { workspaceId: WS_A, role: "owner" });
});

test("owned workspace wins even with no membership rows", () => {
  assert.deepEqual(resolveActiveWorkspace({ ownedWorkspaceId: WS_A, memberships: [] }), {
    workspaceId: WS_A,
    role: "owner",
  });
  assert.deepEqual(resolveActiveWorkspace({ ownedWorkspaceId: WS_A, memberships: null }), {
    workspaceId: WS_A,
    role: "owner",
  });
});

test("no owned workspace and no memberships resolves to null", () => {
  assert.equal(resolveActiveWorkspace({ ownedWorkspaceId: null, memberships: [] }), null);
  assert.equal(resolveActiveWorkspace({ ownedWorkspaceId: undefined, memberships: null }), null);
  assert.equal(resolveActiveWorkspace({ ownedWorkspaceId: "", memberships: [] }), null);
});

test("a single membership is returned as-is, preserving its role", () => {
  for (const role of ["admin", "member", "owner"]) {
    assert.deepEqual(
      resolveActiveWorkspace({
        ownedWorkspaceId: null,
        memberships: [{ workspaceId: WS_A, role, createdAt: "2026-12-01T00:00:00.000Z" }],
      }),
      { workspaceId: WS_A, role },
    );
  }
});

test("several memberships prefer the most recent createdAt", () => {
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: null,
    memberships: [
      { workspaceId: WS_A, role: "member", createdAt: "2026-11-01T00:00:00.000Z" },
      { workspaceId: WS_B, role: "admin", createdAt: "2026-12-01T00:00:00.000Z" },
      { workspaceId: WS_C, role: "member", createdAt: "2026-10-01T00:00:00.000Z" },
    ],
  });
  assert.deepEqual(resolved, { workspaceId: WS_B, role: "admin" });
});

test("equal createdAt breaks ties by lexicographic workspaceId", () => {
  const same = "2026-12-01T00:00:00.000Z";
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: null,
    memberships: [
      { workspaceId: WS_C, role: "member", createdAt: same },
      { workspaceId: WS_A, role: "admin", createdAt: same },
      { workspaceId: WS_B, role: "member", createdAt: same },
    ],
  });
  assert.deepEqual(resolved, { workspaceId: WS_A, role: "admin" });
});

test("resolution is deterministic regardless of input order", () => {
  const rows = [
    { workspaceId: WS_C, role: "member", createdAt: "2026-12-01T00:00:00.000Z" },
    { workspaceId: WS_B, role: "admin", createdAt: "2026-12-01T00:00:00.000Z" },
    { workspaceId: WS_A, role: "member", createdAt: "2026-11-01T00:00:00.000Z" },
  ];
  const forward = resolveActiveWorkspace({ ownedWorkspaceId: null, memberships: rows });
  const backward = resolveActiveWorkspace({ ownedWorkspaceId: null, memberships: [...rows].reverse() });
  assert.deepEqual(forward, { workspaceId: WS_B, role: "admin" });
  assert.deepEqual(backward, forward);
});

test("invalid timestamps sort last instead of throwing", () => {
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: null,
    memberships: [
      { workspaceId: WS_A, role: "member", createdAt: "not-a-date" },
      { workspaceId: WS_B, role: "admin", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
  });
  assert.deepEqual(resolved, { workspaceId: WS_B, role: "admin" });
});

test("duplicate rows for one workspace keep the newest row", () => {
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: null,
    memberships: [
      { workspaceId: WS_A, role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
      { workspaceId: WS_A, role: "admin", createdAt: "2026-12-01T00:00:00.000Z" },
    ],
  });
  assert.deepEqual(resolved, { workspaceId: WS_A, role: "admin" });
});

test("malformed membership rows are ignored", () => {
  const resolved = resolveActiveWorkspace({
    ownedWorkspaceId: null,
    memberships: [
      { workspaceId: "", role: "admin", createdAt: "2026-12-01T00:00:00.000Z" },
      { workspaceId: WS_A, role: "superuser", createdAt: "2026-12-01T00:00:00.000Z" },
      { workspaceId: WS_B, role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
  });
  assert.deepEqual(resolved, { workspaceId: WS_B, role: "member" });
});

test("canInvite is owner/admin only", () => {
  assert.equal(canInvite("owner"), true);
  assert.equal(canInvite("admin"), true);
  assert.equal(canInvite("member"), false);
  assert.equal(canInvite(null), false);
  assert.equal(canInvite(undefined), false);
});

test("canManageMembers is owner/admin only", () => {
  assert.equal(canManageMembers("owner"), true);
  assert.equal(canManageMembers("admin"), true);
  assert.equal(canManageMembers("member"), false);
  assert.equal(canManageMembers(null), false);
  assert.equal(canManageMembers(undefined), false);
});

test("isWorkspaceRole accepts only the three stored roles", () => {
  assert.equal(isWorkspaceRole("owner"), true);
  assert.equal(isWorkspaceRole("admin"), true);
  assert.equal(isWorkspaceRole("member"), true);
  assert.equal(isWorkspaceRole("OWNER"), false);
  assert.equal(isWorkspaceRole(""), false);
  assert.equal(isWorkspaceRole(null), false);
  assert.equal(isWorkspaceRole(3), false);
});
