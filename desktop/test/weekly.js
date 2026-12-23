const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const go = async (a) => {
  document.querySelector('[data-act="' + a + '"]').click()
  await pause(120)
}
await pause(600)
for (const [name, desc] of [
  ["Dock", "Give founders a crew across their existing projects."],
  ["Shipyard", "Improve inference reliability for agent builders."],
  ["Dinghy", "Connect a local agent to a signed-in workspace."],
]) {
  await go("new")
  await go("manual")
  document.querySelector("#name").value = name
  document.querySelector("#thesis").value = desc
  await go("create")
}
await go("portfolio")
await go("compare")
await pause(700)
const read = async () =>
  JSON.parse(
    await window.webkit.messageHandlers.dock.postMessage({ action: "load" }),
  )
const v = (await read()).ventures
if (
  v.length !== 4 ||
  !v[3].thesis.includes("Dinghy") ||
  !v[3].goal.includes("prioritize")
)
  throw Error("Missing projects")
for (
  let i = 0;
  i < 70 &&
  !JSON.parse(
    await window.webkit.messageHandlers.dock.postMessage({ action: "load" }),
  ).model;
  i++
)
  await pause(500)
await go("run")
if (document.querySelector("[data-act=full]")) await go("full")
await go("confirmRun")
for (let i = 0; i < 600; i++) {
  const project = (await read()).ventures[3]
  if (!project.running && project.receipts.length) {
    const receipt = project.receipts[0]
    if (
      receipt.runs.length !== 4 ||
      !receipt.summary ||
      !receipt.context.includes("Shipyard") ||
      !["Dock", "Shipyard", "Dinghy"].every((name) =>
        receipt.summary.includes(". " + name + " — "),
      )
    )
      throw Error("Incomplete crew")
    await pause(600)
    return JSON.stringify(receipt)
  }
  if (!project.running) throw Error(JSON.stringify(project))
  await pause(500)
}
throw Error("Timeout")
