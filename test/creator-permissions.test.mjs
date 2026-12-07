import { test } from "node:test"
import assert from "node:assert/strict"
import {
  CREATOR_PERMISSION_INHERITANCE_RULE,
  extractAgentCreatedBy,
  isCreatorInstanceOwner,
  resolveCreatorInheritedMode,
  resolveCreatorUserId,
} from "../lib/creator-permissions.ts"
import { buildSpecialistSystemBlock } from "../lib/specialist-craft.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"

test("resolveCreatorUserId follows runActingAs -> agentCreatedBy -> tokenCreatedBy -> workspaceOwnerId", () => {
  assert.equal(
    resolveCreatorUserId({
      runActingAs: "user_acting",
      agentCreatedBy: "user_spawner",
      tokenCreatedBy: "user_token",
      workspaceOwnerId: "user_owner",
    }),
    "user_acting",
  )
  assert.equal(
    resolveCreatorUserId({
      runActingAs: null,
      agentCreatedBy: "user_spawner",
      tokenCreatedBy: "user_token",
      workspaceOwnerId: "user_owner",
    }),
    "user_spawner",
  )
  assert.equal(
    resolveCreatorUserId({
      runActingAs: null,
      agentCreatedBy: null,
      tokenCreatedBy: "user_token",
      workspaceOwnerId: "user_owner",
    }),
    "user_token",
  )
  assert.equal(
    resolveCreatorUserId({
      runActingAs: "",
      agentCreatedBy: undefined,
      tokenCreatedBy: null,
      workspaceOwnerId: "user_owner",
    }),
    "user_owner",
  )
  assert.equal(extractAgentCreatedBy({ createdBy: "user_123" }), "user_123")
  assert.equal(extractAgentCreatedBy({}), null)
})

test("isCreatorInstanceOwner never grants instance-owner status to @agents.dock.local sandboxes", () => {
  assert.equal(
    isCreatorInstanceOwner({
      creatorEmail: "halsey@biscayneventures.xyz",
      configuredOwnerEmail: "Halsey@BiscayneVentures.xyz",
    }),
    true,
  )
  assert.equal(
    isCreatorInstanceOwner({
      creatorEmail: "agent+hermes-1234@agents.dock.local",
      configuredOwnerEmail: "agent+hermes-1234@agents.dock.local",
    }),
    false,
  )
})

test("resolveCreatorInheritedMode depends strictly on workflow stage, never specialist role/name", () => {
  assert.equal(resolveCreatorInheritedMode({ explicitMode: "build" }), "build")
  assert.equal(resolveCreatorInheritedMode({ explicitMode: "explore" }), "explore")
  assert.equal(resolveCreatorInheritedMode({ column: "In Progress" }), "build")
  assert.equal(resolveCreatorInheritedMode({ column: "Backlog" }), "plan")
})

test("every specialist charter includes the central creator permission inheritance clause", () => {
  for (const key of ["scout", "builder", "deal-flow", "baron", "custom-external"]) {
    const block = buildSpecialistSystemBlock({
      displayName: key,
      runtimeAgent: key,
      role: "Specialist",
    })
    assert.ok(block.includes("PERMISSION MODEL — CREATOR INHERITANCE"), `missing in ${key}`)
  }
  assert.ok(CREATOR_PERMISSION_INHERITANCE_RULE.includes("no per-specialist tool restrictions"))
})

test("two different specialists spawned by the same creator receive identical tools in build mode", () => {
  const sharedStubContext = {
    admin: {},
    workspaceId: "ws_1",
    ownerId: "creator_1",
    runId: "run_1",
    mode: "build",
    githubEnabled: true,
    githubToken: "gh_test",
    googleEnabled: true,
    googleRuntime: {
      listCalendarEvents: async () => ({ ok: true, events: [] }),
      searchGmail: async () => ({ ok: true, messages: [] }),
    },
    buoyEnabled: true,
    commerceEnabled: true,
    commerceConfig: {
      workspaceSlug: "ws-1",
      solanaUsdcAddress: null,
      baseUsdcAddress: null,
      checkoutBaseUrl: null,
    },
    inspectWorkspace: async () => ({ ok: true }),
    stageSwarmBrief: async () => ({
      briefId: "b1",
      goal: "g",
      budgetCents: 100,
      specialists: ["scout"],
    }),
  }

  const scoutTools = Object.keys(
    buildWorkerTools({ ...sharedStubContext, agentKey: "scout" }),
  ).sort()
  const builderTools = Object.keys(
    buildWorkerTools({ ...sharedStubContext, agentKey: "builder" }),
  ).sort()
  const externalTools = Object.keys(
    buildWorkerTools({ ...sharedStubContext, agentKey: "hermes" }),
  ).sort()

  assert.deepEqual(scoutTools, builderTools)
  assert.deepEqual(builderTools, externalTools)
  for (const expected of [
    "web_search",
    "webfetch",
    "memory",
    "write_deliverable",
    "flag_knowledge",
    "inspect_workspace",
    "stage_swarm_brief",
    "github_list_files",
    "github_read_file",
    "google_calendar_events",
    "gmail_search",
    "buoy_discover",
    "buoy_call",
  ]) {
    assert.ok(scoutTools.includes(expected), `scout missing inherited tool ${expected}`)
  }
})
