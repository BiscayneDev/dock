import assert from "node:assert/strict"
import { test } from "node:test"
import { tinkerIntent, isNewArtifact, offerTinkerBuild, revisionTargets, revisionCards } from "../components/assistant/tinker-intent.ts"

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

const saved = id => ({ role:"assistant", metadata:{kind:"tinker", experiment:id} })
const another = "9176acb0-47d7-4267-bc18-0c017f9de156"

test("Chief offers open-ended ideas in Tinker without turning Send into implicit permission", () => {
  for (const prompt of ["Build a kaleidoscope", "Create a little shuffle button", "Make me a little something unusual", "Chief, spin up an origami machine"]) {
    assert.equal(offerTinkerBuild(prompt),true,prompt)
    assert.equal(tinkerIntent(prompt),null,prompt)
  }
  for (const prompt of ["Build a dashboard", "Write an article", "Make a launch plan", "Create a GitHub repo",
    "Code a duck\n--- Attached: file ---", "Build a new branch", "Make it brighter", "Make a " + "x".repeat(1401)]) {
    assert.equal(offerTinkerBuild(prompt),false,prompt)
  }
})

test("direct edits reference only saved assistant Tinker responses, not prompt text, unsaved answers or tools", () => {
  const prompt = "Add a leaderboard to that game"
  for (const text of [prompt,"Could you add the leaderboard to that game?", "Improve the calculator", "Give it a leaderboard", "Add a score to it"]) {
    assert.deepEqual(revisionTargets(text, [saved(experiment)]),[experiment],text)
    assert.equal(tinkerIntent(text),null)
  }
  const invalid = [{...saved(experiment), role:"user"}, {...saved(experiment), role:"system"},
    {role:"assistant", metadata:{kind:"result",experiment}}, saved("-".repeat(36)), saved("not a run"), user(prompt)]
  assert.deepEqual(revisionTargets(prompt,invalid),[])
  const history = [saved(experiment), ...Array(60).fill(user("other notes"))]
  assert.deepEqual(revisionTargets(prompt,history),[experiment])
  assert.deepEqual(revisionTargets("Make it brighter",history),[])
  for (const text of ["Build a game", "Make a game for the website", "Explain how to change this game", "Add an entry to my calendar",
    "Add this game to my calendar", "Add a leaderboard to that game in GitHub","Add a leaderboard to that game\n--- Attached: files ---",
    "Change that app in production","Give me a list of changes to the game","Make the game " + "x".repeat(1401)]) {
    assert.deepEqual(revisionTargets(text,[saved(experiment)]),[],text)
  }
})

test("ambiguous versions require a choice; missing and duplicate cards cannot silently become the parent", () => {
  const targets=revisionTargets("Add a leaderboard to that game",[saved(experiment),saved(another),saved(another)])
  assert.deepEqual(targets,[another,experiment])
  const original={runId:experiment,id:"a"}, next={runId:another,id:"b"}
  const unrelated={runId:"other",id:"z"}
  assert.deepEqual(revisionCards(targets,[unrelated,original,next]),[next,original])
  assert.deepEqual(revisionCards([experiment],[unrelated,next]),[])
  assert.deepEqual(revisionCards([experiment],[original,{...original,id:"copy"}]),[])
})

test("clear revisions never silently create new artifacts; terse edits offer a reversible choice",()=>{
  for (const text of ["Make the game harder","Give the game a leaderboard","Change this tool","Make the game faster"]) {
    assert.equal(isNewArtifact(text),false,text)
    assert.deepEqual(revisionTargets(text,[saved(experiment)]),[experiment],text)
  }
  assert.equal(isNewArtifact("Make a game for the website"),true)
  const brief="Add a leaderboard"
  assert.deepEqual(revisionTargets(brief,[saved(experiment)]),[])
  assert.deepEqual(revisionTargets(brief,[saved(experiment)],true),[experiment])
  assert.deepEqual(revisionTargets(brief,[saved(experiment),user("other")],true),[])
  assert.deepEqual(revisionTargets("Add a task",[saved(experiment)],true),[])
})
