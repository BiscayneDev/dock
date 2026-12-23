import assert from "node:assert/strict"
import { test } from "node:test"
import { tinkerIntent, isNewArtifact } from "../components/assistant/tinker-intent.ts"

const original = "Make me a Pipeline tracker of different Accelerator programs for Culper to tap into."
const experiment = "95a235ab-f308-4cb0-a89f-715a15378b4b"
const user = text => ({ role: "user", text })
const reply = { role: "assistant", text: "Try it", experiment }

test("direct artifact requests start a fresh build with the original brief", () => {
  for (const prompt of [original, "build me a CRM", "Build me a pipeline", "build a sales pipeline", "make me a pipeline of accelerators", "Chief, could you make us a dashboard for leads?",
    "Create a project cost calculator", "Please build an interactive map of Chicago", "Build a game in Tinker"]) {
    assert.deepEqual(tinkerIntent(prompt), { action: "create", prompt }, prompt)
  }
})

test("discussion, operational requests, and adjustments do not start fresh builds", () => {
  for (const prompt of ["How do I build a CRM?", "Can we build a dashboard?", "Don't build a CRM",
    "Make a plan for our tracker", "Build a CRM roadmap", "Make me a list of dashboard ideas",
    "Create a tracker task", "Build a CRM in my GitHub repo", "Create a CI/CD dashboard",
    "Build a CI pipeline", "Create a data pipeline", "Build my app", "build the existing app", "Build a calculator and deploy to production",
    "make it a tracker", "Add a graph to the dashboard", "create a dashboard in our repository",
    "Make a dashboard\n--- Attached: notes ---", "Build a tracker " + "x".repeat(1401)]) {
    assert.equal(tinkerIntent(prompt), null, prompt)
    assert.equal(isNewArtifact(prompt), false, prompt)
  }
})

test("open it reuses the most recent real build or the user’s original brief", () => {
  const history = [user(original), { role: "assistant", text: "Build a game" }]
  const recovered = { action: "create", prompt: original }
  assert.deepEqual(tinkerIntent("open it in tinker", history), recovered)
  assert.deepEqual(tinkerIntent("open this in Tinker", [...history, user("open it in tinker"), reply]), recovered)
  assert.deepEqual(tinkerIntent("Open it in Tinker!", [user(original), reply]), {action: "open", experiment})
  assert.deepEqual(tinkerIntent("Open Tinker", history), {action: "open"})
  assert.deepEqual(tinkerIntent("Open it in Tinker", [{ role: "assistant", text: original }]), {action: "open"})
})
