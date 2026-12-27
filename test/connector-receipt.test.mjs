import test from "node:test"
import assert from "node:assert/strict"
import { projectDirectReceiptV1 } from "../lib/connector-receipt.ts"
import { sendConnectorEvent } from "../lib/connector-webhook.ts"
import { verifyDockSignature } from "./fixtures/dinghy-hmac.mjs"

const pin = {
  workspace_id: "11111111-1111-4111-8111-111111111111",
  connection_id: "22222222-2222-4222-8222-222222222222",
  run_id: "33333333-3333-4333-8333-333333333333",
  owner_id: "44444444-4444-4444-8444-444444444444",
  generation: "55555555-5555-4555-8555-555555555555",
  link_ref: "link_ref_0123456789abcdef",
  client_message_id: "a".repeat(64),
}
const message = "Review the partnership forecast"
const acceptance = {
  receipt_version: 1, run_id: pin.run_id, client_message_id: pin.client_message_id, agent_key: "vic",
  fingerprint: "756b51e74c6cef1ac4b3808ddecf9e10e34e052ee46b7c5fdb33e104e2a55575",
  generation: pin.generation, owner_id: pin.owner_id, connection_id: pin.connection_id,
  workspace_id: pin.workspace_id, link_ref: pin.link_ref,
}
const row = {
  ...acceptance, actor_kind: "connector", acting_as: pin.owner_id, actor_ref: null,
  project_id: null, brief_id: null, status: null, result_saved: false,
}
const project = overrides => projectDirectReceiptV1(pin, message, { ...row, ...overrides })

test("a submission ACK cannot replace the independently bound acceptance", () => {
  assert.equal(projectDirectReceiptV1(pin, message, null), null)
  const ack = { run_id: pin.run_id, agent_name: "Chief" }
  assert.equal(projectDirectReceiptV1(pin, message, ack), null)
  assert.equal(projectDirectReceiptV1(pin, message, { ...ack, receipt_version: 1 }), null)
  assert.deepEqual(projectDirectReceiptV1(pin, "  " + message + "\n", row), { acceptance, event: null })
  for (const prompt of ["", " ", "Different intent", "a".repeat(8001)]) {
    assert.equal(projectDirectReceiptV1(pin, prompt, row), null)
  }
})

test("reject swapped run, generation, tenant, intent and non-direct actors", () => {
  const other = "66666666-6666-4666-8666-666666666666"
  for (const key of ["run_id", "generation", "workspace_id", "connection_id", "owner_id"]) {
    assert.equal(projectDirectReceiptV1({ ...pin, [key]: other }, message, row), null, key)
  }
  for (const [key, value] of Object.entries({
    link_ref: "another_link_ref_1234", client_message_id: "b".repeat(64), receipt_version: 2,
    fingerprint: "0".repeat(64), actor_kind: "user", agent_key: "other",
    acting_as: other, actor_ref: other, project_id: other, brief_id: other,
  })) assert.equal(project({ [key]: value }), null, key)
  for (const bad of [{ run_id: "bad" }, { client_message_id: "legacy" }, { link_ref: "" }]) {
    assert.equal(projectDirectReceiptV1({ ...pin, ...bad }, message, { ...row, ...bad }), null)
  }
})

test("only immutable terminal states project, and saved output is independent of success", () => {
  for (const status of ["pending", "running", "approved", "complete", undefined]) {
    assert.equal(project({ status }), null)
  }
  for (const status of [null, "failed", "cancelled"]) assert.equal(project({ status, result_saved: true }), null)
  for (const result_saved of [1, "true", undefined]) assert.equal(project({ status: "succeeded", result_saved }), null)
  for (const status of ["succeeded", "failed", "cancelled"]) {
    assert.deepEqual(project({ status }).event.data, {
      receipt_version: 1, run_id: pin.run_id, sequence: 1, status, result_saved: false,
    })
  }
})

test("exact lookup and signed delivery have identical bytes and stable identity on replay", async () => {
  const result = { status: "succeeded", result_saved: true, output: "private", secret: "excluded" }
  const { event } = project(result)
  assert.deepEqual(event, {
    event_id: "14bca3e0-1731-4de3-850e-24f6afdb0e1a", type: "run.update",
    link_ref: pin.link_ref, workspace_id: pin.workspace_id,
    data: { receipt_version: 1, run_id: pin.run_id, sequence: 1, status: "succeeded", result_saved: true },
  })
  assert.deepEqual(project(result), { acceptance, event })
  const secret = "fixture only"
  let sent
  const outcome = await sendConnectorEvent({
    secret, url: "https://receiver.invalid/hook", nowSeconds: 100,
    eventId: event.event_id, type: event.type, linkRef: event.link_ref,
    workspaceId: event.workspace_id, data: event.data,
    fetchImpl: async (_, init) => { sent = init; return new Response(null, { status: 204 }) },
  })
  assert.equal(outcome, "sent")
  assert.equal(sent.body, JSON.stringify(event))
  assert.equal(verifyDockSignature({
    secret, rawBody: sent.body, nowSeconds: 100,
    timestamp: sent.headers["x-dinghy-timestamp"], signature: sent.headers["x-dinghy-signature"],
  }).ok, true)
})
