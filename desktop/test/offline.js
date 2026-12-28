// Executed by WKWebView.callAsyncJavaScript in the bundled local page.
const until = Date.now() + 15000
const pause = () => new Promise(resolve => setTimeout(resolve, 80))
while (!document.querySelector(".active .localProject") && Date.now() < until) await pause()
const selected = document.querySelector('[data-act="switch:1"]')
if (!selected.classList.contains("active")) {
  selected.click()
  await pause()
}
const requireText = (selector, text) => {
  if (!document.querySelector(selector)?.innerText.includes(text))
    throw Error("Missing " + text + " in " + selector)
}
requireText(".cover", "Kestrel Paper")
requireText(".recovery", "Interrupted")
requireText(".active .localProject", "Interrupted")
document.querySelector('[data-act="receipt"]').click()
requireText("dialog[open]", "Prior paper sample")
document.querySelector("dialog .x").click()
await pause()
const read = () => window.webkit.messageHandlers.dock.postMessage({action:"load"})
const before = await read()
const state = JSON.parse(before)
const project = state.ventures[1]
if (state.index !== 1 || project.name !== "Kestrel Paper" ||
    project.running !== false || project.lastAttempt !== "Interrupted" ||
    project.messages.length !== 2 || project.receipts.length !== 1)
  throw Error("Wrong project, unexpected restart or duplicated recovery")

const edited = "Compare two recycled paper samples on Friday."
const goal = () => document.querySelector("#goal").value
if (goal() !== project.goal || !["Check stock", edited].includes(goal()))
  throw Error("Saved goal was not restored")
const click = action => document.querySelector('[data-act="' + action + '"]').click()
click("chat")
requireText(".chatHead", "Kestrel Paper")
requireText(".thread", "Compare two recycled paper samples.")
if (document.querySelector(".thread").innerText.includes("box dimensions"))
  throw Error("Another project's answer was shown")

function edit(value) {
  click("useGoal:0")
  requireText("dialog[open]", project.goal)
  const field = document.querySelector("#nextGoal")
  if (field.disabled || field.readOnly || field.value !== "Compare two recycled paper samples.")
    throw Error("Expected an editable copy of Chief’s saved answer")
  field.value = value
  field.dispatchEvent(new Event("input", { bubbles: true }))
}
edit("Discard this draft")
click("close")
if (await read() !== before) throw Error("Navigation or drafting changed saved state")

if (project.goal === "Check stock") {
  edit(edited)
  click("replaceGoal")
} else {
  click("brief")
}
await pause()
requireText(".recovery", "Interrupted")
if (goal() !== edited || JSON.parse(await read()).ventures[1].goal !== edited)
  throw Error("Edited brief did not persist")
const bridge = action => window.webkit.messageHandlers.dock.postMessage({action})
const stored = await read()
if (project.goal === "Check stock") {
  click("power")
  while (!document.querySelector('[data-power="go"]:enabled') && Date.now() < until) await pause()
  requireText("#power .project", "Kestrel Paper")
  requireText("#prediction", "Run locally")
  if (document.querySelector("#powerGoal").value !== edited) throw Error("Wrong routed brief")
  window.dispatchEvent(new Event("dock-local-chief"))
  const choose = mode => {
    const select = document.querySelector("#powerMode")
    select.value = mode
    select.dispatchEvent(new Event("change", {bubbles:true}))
  }
  const mode = document.querySelector("#powerMode")
  if (mode.getBoundingClientRect().right > mode.parentElement.getBoundingClientRect().right + 1)
    throw Error("Route control clipped")
  choose("claude")
  requireText("#prediction", "Open setup")
  choose("codex")
  requireText("#prediction", "read-only")
  if (await bridge("visits") !== 0) throw Error("Unrequested launch")
  await bridge("armFixture")
  document.querySelector('[data-power="go"]').click()
  while (await bridge("visits") === 0 && Date.now() < until) await pause()
  await pause()
  if (await bridge("visits") !== 1) throw Error("Missing or duplicate session")
  document.querySelector('[data-power="close"]').click()
  await pause()
  requireText(".cover", "Kestrel Paper")
  if (goal() !== edited || document.querySelector("#power").open || stored !== await read())
    throw Error("Lost project or brief during session")
  click("chat")
  requireText(".chatHead", "Kestrel Paper")
  if (document.querySelector("#chiefExecution").value !== "local" ||
      document.querySelector("#question").value !== project.input) throw Error("Draft or explicit default lost")
  const execution = document.querySelector("#chiefExecution")
  execution.value = "codex"
  execution.dispatchEvent(new Event("change",{bubbles:true}))
  requireText(".executionDetail","read-only")
  await bridge("armFixture")
  click("send")
  while (await bridge("visits") < 2 && Date.now() < until) await pause()
  while (!document.querySelector(".handoffNotice")?.innerText.includes("No result has been received") && Date.now() < until) await pause()
  requireText(".handoffNotice","No result has been received")
  if (document.querySelector("#question").value !== project.input || stored !== await read())
    throw Error("Chief handoff changed the draft or invented a reply")
  click("brief")
}
return "recovered"
