"use strict"
const $ = (s) => document.querySelector(s),
  appEl = $("#app"),
  modal = $("dialog")
const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
const icon = (name, size = 17) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none">${icons[name]}</svg>`
const btn = (action, label, cls = "", tip = "") =>
  `<button data-act="${action}" class="${cls}" ${tip ? `aria-label="${esc(tip)}" title="${esc(tip)}"` : ""}>${label}</button>`
const nextBtn = (a, t) => btn(a, t + icon("arrow-right"), "primary")
const brand = '<div class="brand"><img src="sail.svg" alt="">Dock</div>'
const sample =
  "Tidepool: A booking tool for independent surf instructors that fills empty lessons when the forecast changes."
const badge = (i) =>
  `<span class="badge b${i}">${icon(["telescope", "hammer", "compass", "chart-no-axes-combined"][i])}</span>`
const native = (action, params = {}) =>
  window.webkit.messageHandlers.dock.postMessage({ action, ...params })
let state = { ventures: [], index: 0, night: false },
  screen = "welcome",
  models = [],
  busy,
  timer,
  ready = false
const venture = () => state.ventures[state.index]
const toast = (t) => {
  clearTimeout(timer)
  $("#toast").textContent = t
  timer = setTimeout(() => ($("#toast").textContent = ""), 4100)
}
function popup(html) {
  modal.innerHTML = btn("close", icon("x"), "x", "Close") + html
  if (!modal.open) modal.showModal()
}
async function save() {
  if (!ready) return
  try {
    await native("save", { data: JSON.stringify(state) })
  } catch (e) {
    popup(
      "<h2>Save failed</h2><p>" +
        esc(e.message) +
        "</p>" +
        btn("retry", "Retry save", "primary"),
    )
  }
}
function scene() {
  document.body.classList.toggle("moon", state.night)
  if ($(".scene"))
    $(".scene").innerHTML =
      btn("scene", icon("chevron-left", 15), "", "Previous scene") +
      `<span>${state.night ? icon("moon", 15) + " Blue hour" : icon("sun", 15) + " Golden hour"}</span>` +
      btn("scene", icon("chevron-right", 15), "", "Next scene")
}
const crew = DockCore
let cloud = [],
  pendingPlan,
  staging = false
const backBtn = (to) => btn(to, icon("arrow-left") + " Back")
const completeModel = () => models.includes(state.model)
const cleanReadme = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_|`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
function addProjects(items) {
  const projects = items.map((item) => {
    const previous = state.ventures.find((p) =>
      item.path
        ? p.path === item.path
        : item.projectId && p.projectId === item.projectId,
    )
    if (previous) {
      if (item.path) previous.pitch = item.readme || ""
      return previous
    }
    const v = {
      name: item.name,
      thesis:
        item.goal ||
        item.description ||
        cleanReadme(item.readme || "").slice(0, 220),
      pitch: item.readme || "",
      path: item.path,
      projectId: item.projectId,
      opening: "Which decision would unblock your work this week?",
      goal: "",
      notes: "",
      messages: [],
      input: "",
      missions: [],
      receipts: [],
      role: 0,
    }
    state.ventures.push(v)
    return v
  })
  if (projects.length) {
    state.index = state.ventures.indexOf(projects[0])
    save()
    show("brief")
    if (projects.length > 1) portfolio(projects)
  }
}
function portfolio(
  selection = state.ventures.filter((item) => !item.portfolio),
) {
  const rows = state.ventures
    .map((item, i) =>
      item.portfolio
        ? ""
        : `<label class="pick"><input type="checkbox" value="${i}" ${selection.includes(item) ? "checked" : ""}>${esc(item.name)}</label>`,
    )
    .join("")
  popup(
    `<div class="kicker">Weekly review</div><h2>Where should I focus?</h2><p>Compare up to six projects. Chief will use each name, short description and current goal in a separate local brief.</p><div class="picks">${rows}</div><div class="actions">${btn("close", "Cancel") + nextBtn("compare", "Prepare review")}</div>`,
  )
}
function option(key, symbol, title, text) {
  return btn(
    key,
    icon(symbol, 21) +
      "<span><strong>" +
      esc(title) +
      "</strong><span>" +
      esc(text) +
      "</span></span>" +
      icon("chevron-right"),
    "option",
  )
}
function show(page) {
  screen = page
  modal.close()
  document.body.classList.toggle("setup", page !== "welcome")
  if (["brief", "chat", "notes"].includes(page)) {
    workspace()
    return
  }
  let html = ""
  if (page === "welcome")
    html = `${brand}<h1>Welcome<br><em>aboard.</em></h1><p>One place to run the projects you already have, with a Chief of Staff and a crew of AI specialists.</p><div class="actions">${nextBtn("guide", "How Dock works")}${venture() ? btn("brief", "Resume projects") : btn("online", "Sign in to Dock")}</div>`
  if (page === "guide")
    html = `<div class="kicker">The company harness</div><h1>You set the <em>course.</em></h1>
 <div class="steps">${crew.companyGuide.map((s, i) => `<div class="row"><span class="badge b${i}">${icon(["folder-open", "users-round", "flag"][i], 20)}</span><div><strong>${esc(s.title)}</strong><p>${esc(s.text)}</p></div></div>`).join("")}</div>
 <div class="actions">${backBtn("welcome")}${nextBtn("new", "Choose a project")}</div>`
  if (page === "new")
    html = `<div class="kicker">Your projects</div><h1>Start with <em>your work.</em></h1><p>Choose one project or bring several together. Each keeps its own notes and decisions.</p>
 <div class="choices">${option("folders", "folder-open", "Choose folders on this Mac", "Read a README preview and package description.")}${option("online", "ship", "Open hosted workspace", "Sign in, select projects and run a hosted weekly review.")}${option("manual", "pencil", "Add a project by name", "For work that doesn’t live in a folder.")}</div>
 <div class="actions">${backBtn(venture() ? "brief" : "guide")}${btn("sample", "Explore an example" + icon("arrow-right", 15))}</div>`
  if (page === "cloud")
    html = `<div class="kicker">Dock workspace</div><h1>Choose a <em>project.</em></h1><p>Keep a local copy of the project name and goal. Your online workspace stays connected.</p><div class="choices connected">${cloud.map((p, i) => option("link:" + i, "ship", p.name, p.goal || "Open in Dock")).join("")}</div><div class="actions">${backBtn("new")}${btn("online", "Open workspace")}</div>`
  appEl.innerHTML = `<section class="intro ${page === "welcome" ? "welcome" : ""}"><div class="enter">${html}</div></section><footer>${btn("power",icon("sparkles",16)+" Power your crew","small")}<span class="privacy">${icon("lock-keyhole", 14)} Local work stays on this Mac</span><div class="scene"></div></footer>`
  scene()
}
function projectBrief(v, cover) {
  const last = v.receipts?.at(-1)
  return `${cover(v.projectId ? "Dock project" : v.portfolio ? "Portfolio" : "Local project", v.name)}
 <section class="sheet">
 <div class="row spread"><p class="summary">${esc(v.thesis || "Add a short description to give Chief context.")}</p>${btn("edit", icon("pencil", 16), "small", "Edit project context")}</div>
 <div class="decision"><label for="goal">What should the crew work on?</label>
 <textarea id="goal" aria-label="Goal" maxlength="280" rows="2" placeholder="What should we ship next, and what could get in the way?">${esc(v.goal)}</textarea>
 <div class="row spread"><div class="row">${btn("suggest:0", "Plan this week", "chip") + btn("suggest:1", "Check risks", "chip")}</div>
 ${busy ? btn("progress", icon("loader") + " View progress", "outline") : btn("power",icon("sparkles",15)+" Auto route","outline")+nextBtn("run", "Review brief")}</div></div>
 <div class="row spread"><span class="muted" id="currentModel">${icon("laptop", 14)} ${esc(completeModel() ? state.model : "Local model setup available in Settings")}</span>${v.projectId ? btn("stage", "Propose in Dock" + icon("external-link", 14), "small") : btn("export", icon("download", 15) + " Export", "small")}</div>
 ${last ? btn("chat", '<img alt="" src="sail.svg"><span><b>Chief’s latest recommendation</b>' + esc(last.summary.replaceAll("**", "")) + "</span>" + icon("arrow-right"), "callout") : btn("chief", '<img alt="" src="sail.svg"><span><b>Ask Chief first</b>' + esc(v.opening) + "</span>" + icon("arrow-right"), "callout")}
 ${v.missions.length ? "<details><summary>Previous missions</summary>" + v.missions.map((m, i) => btn("toggle:" + i, icon(m.done ? "circle-check" : "circle") + esc(m.title))).join("") + "</details>" : ""}
 </section>`
}
function preview(full) {
  const v = venture()
  if (!v.goal?.trim()) {
    $("#goal").focus()
    toast("Describe one decision or choose a suggestion.")
    return
  }
  pendingPlan = crew.planCrew({
    goal: v.goal,
    projects: v.projects,
    context: [v.name, v.thesis, v.notes.slice(-450), cleanReadme(v.pitch)]
      .filter(Boolean)
      .join(" · "),
    full,
  })
  const plan = pendingPlan
  popup(`<div class="kicker">Local brief · $0.00</div><h2>Review your crew</h2><p>${esc(plan.goal)}</p>
 <details><summary>Project context</summary><p>${esc(plan.context)}</p></details>
 ${plan.assignments.map((m, i) => `<div class="preview">${badge(i)}<div><strong>${esc(m.role)}</strong><div class="muted">${esc(m.prompt.split("Task: ").at(-1).split(" — ").at(-1))}</div></div></div>`).join("")}
 <p>Chief will combine the drafts into one recommendation. Runs on ${esc(state.model || "Ollama")} without external tools.</p>
 <div class="actions">${plan.assignments.length < 4 ? btn("full", "Use all four") : full ? btn("run", "Auto-select") : ""}${completeModel() ? nextBtn("confirmRun", "Approve & run") : btn("settings", "Set up local model", "primary")}</div>`)
}
async function execute(v) {
  if (busy || !pendingPlan) return
  const plan = pendingPlan
  pendingPlan = null
  const job = (busy = {
    v,
    role: "Chief",
    controller: new AbortController(),
    model: state.model,
  })
  const refresh = () => {
    if (["chat", "brief"].includes(screen) && venture() === v) workspace()
  }
  v.messages.push({ role: "You", text: plan.goal })
  v.running = true
  save()
  show("chat")
  try {
    const receipt = await crew.runCrew(
      plan,
      (prompt, count = 0) =>
        native("generate", { model: job.model, prompt, count }),
      (e) => {
        job.role = e.role
        if (e.status === "succeeded") {
          v.messages.push({ role: e.role, text: e.text })
          save()
        }
        refresh()
      },
      job.controller.signal,
    )
    v.receipts.push({ ...receipt, model: job.model })
  } catch (e) {
    v.messages.push({
      role: "Dock",
      text: job.stopped
        ? "Stopped. Completed drafts are saved."
        : "Run paused. " + e.message + " Review your brief to try again.",
    })
  } finally {
    v.running = false
    busy = null
    save()
    refresh()
  }
}
function workspace() {
  const v = venture()
  const nav = (page, symbol, title) =>
    btn(page, icon(symbol) + title, screen === page ? "active" : "")
  const side = `<aside>${brand}${nav("brief", "scroll-text", "Project brief")}${nav("chat", "message-circle", "Chief & crew")}${nav("notes", "notebook-pen", "Notes")}
 ${state.ventures.filter((item) => !item.portfolio).length > 1 ? btn("portfolio", icon("compass") + " Weekly review") : ""}<small>Projects</small><div class="ventures">${state.ventures.map((item, i) => btn("switch:" + i, icon("ship") + '<span class="truncate">' + esc(item.name) + "</span>", item === v ? "active" : "")).join("")}</div>
 ${btn("new", icon("plus") + " Add projects <kbd>⌘N</kbd>") + btn("online", icon("external-link") + " Dock workspace") + btn("settings", icon("settings") + " Settings")}</aside>`
  const cover = (caption, title) =>
    `<div class="cover"><div><div class="kicker">${esc(caption)}</div><h2>${esc(title)}</h2></div></div>`
  let content = ""
  if (screen === "brief") content = projectBrief(v, cover)
  if (screen === "notes")
    content =
      cover("Notes", v.name) +
      `<div class="sheet"><div class="row spread"><p>Chief and your crew can use these notes for context.</p>${btn("export", icon("download") + " Export", "small")}</div><textarea id="notes" aria-label="Project notes" maxlength="30000" rows="13" placeholder="Add research, decisions or open questions…">${esc(v.notes)}</textarea></div>`
  if (screen === "chat") {
    content = `<div class="chat">${cover(v.name, "Chief & crew")}<div class="thread">
 <div class="message"><b>Chief of Staff · Starter question</b><p>${esc(v.opening)}</p></div>
 ${v.messages.map((m) => `<div class="message ${m.role === "You" ? "me" : ""}"><b>${esc(m.role)}</b><p>${esc(m.text).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</p></div>`).join("")}
 ${busy?.v === v ? `<div class="message row">${icon("loader")} ${esc(busy.role)} is drafting locally…</div>` : ""}</div>
 <div class="composer"><textarea rows="2" id="question" maxlength="5000" aria-label="Message" placeholder="Ask your crew…">${esc(v.input)}</textarea><div class="row spread">
 <select aria-label="Crew member" id="role">${["Chief of Staff", "Researcher", "Builder", "Growth", "Operations"].map((r, i) => `<option value="${i}" ${v.role === i ? "selected" : ""}>${esc(r)}</option>`).join("")}</select>
 ${btn("settings", icon("laptop", 15) + esc(state.model || "Set up Ollama"), "small truncate")}
 ${busy ? btn("stop", icon("square", 17), "primary", "Stop response") : btn("send", icon("arrow-up", 18), "primary", "Send message")}</div></div></div>`
  }
  appEl.innerHTML = `<div class="shell">${side}<main>${content}</main></div>`
  if (screen === "chat") {
    $(".thread").scrollTop = $(".thread").scrollHeight
    $("#question").focus()
  }
}

async function detect() {
  try {
    models = await native("models")
  } catch {
    models = []
  }
  if (!state.model && models.length) {
    state.model = models[0]
    save()
  }
  if ($("#currentModel"))
    $("#currentModel").innerHTML =
      icon("laptop", 14) +
      " " +
      esc(completeModel() ? state.model : "Choose a model in Settings")
  if (modal.open && $("#models")) modelPicker()
  else if (screen === "chat" && !modal.open) workspace()
}
function modelPicker() {
  $("#models").innerHTML = models.length
    ? `<select id="model" aria-label="Ollama model"><option disabled ${models.includes(state.model) ? "" : "selected"}>Choose an installed model</option>${models.map((m) => `<option ${m === state.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>`
    : `<p>Start Ollama and install a chat model, then refresh. Your projects and notes work without a model.</p>${btn("openOllama", "Open Ollama", "outline") + btn("downloadOllama", "Get Ollama" + icon("external-link", 14))}`
}
function settings() {
  popup(`<h2>Settings</h2><p>Chats run through Ollama on this Mac. Your project, notes and recent messages are included when you send a request.</p>
 ${btn("power",icon("sparkles")+" Power your crew","outline")}<div class="row spread"><strong>Local model</strong>${btn("refresh", icon("refresh-cw", 14) + " Refresh", "small")}</div><div id="models"></div>
 <p>Appearance</p><div class="row">${btn("scene", icon(state.night ? "sun" : "moon") + (state.night ? "Use golden hour" : "Use blue hour"), "outline")}${btn("welcome", "Show welcome")}</div><p>Storage</p>
 ${btn("reveal", icon("folder-open") + " Show workspace in Finder", "outline")}</div>`)
  modelPicker()
}
function markdown(v) {
  return [
    "# " + v.name,
    v.goal,
    "## Project brief",
    v.thesis,
    ...v.missions.map(
      (m) =>
        "- [" +
        (m.done ? "x" : " ") +
        "] " +
        m.title +
        " (" +
        m.role +
        ")\n  " +
        m.detail,
    ),
    "## Notes",
    v.notes,
    "## Chief & crew",
    v.opening,
    ...v.messages.map((m) => "### " + m.role + "\n" + m.text),
  ].join("\n\n")
}
async function send(v) {
  const text = v.input.trim()
  if (busy || !text) return
  if (!models.includes(state.model)) {
    settings()
    detect()
    return
  }
  const role = [
    "Chief of Staff",
    "Researcher",
    "Builder",
    "Growth",
    "Operations",
  ][v.role]
  const prompt = `You are Dock's ${role} helping a founder. Write a concise concrete answer in plain text. You have no external tools. Never claim you performed external actions, contacted people or verified facts. Label assumptions.
Project excerpt: ${v.pitch.slice(0, 900)}
Current brief: ${v.name} — ${v.thesis}
Goal: ${v.goal}
Notes: ${v.notes.slice(-1000)}
Recent conversation: ${JSON.stringify(v.messages.slice(-8)).slice(-2600)}
Founder request: ${text}`
  const job = (busy = { v, role })
  v.messages.push({ role: "You", text })
  v.input = ""
  save()
  workspace()
  try {
    const answer = await native("generate", { model: state.model, prompt })
    if (!job.stopped) v.messages.push({ role, text: answer })
  } catch (e) {
    if (!job.stopped) {
      toast(e.message)
      detect()
    }
  } finally {
    if (v.messages.at(-1)?.role === "You") {
      v.messages.pop()
      v.input = text + (v.input ? "\n" + v.input : "")
    }
    busy = null
    save()
    if (["brief", "chat"].includes(screen)) workspace()
  }
}
async function act(key) {
  const [a, id] = key.split(":"),
    i = Number(id),
    v = venture()
  switch (a) {
    case "power":
      window.openPower({goal:v?.goal||"",project:v?.name||"",projectId:v?.projectId})
      break
    case "scene":
      state.night = !state.night
      scene()
      save()
      if (modal.open) settings()
      break
    case "online":
      await native("workspace", {
        projectId: screen === "new" ? "" : v?.projectId || "",
      })
      break
    case "folders":
      addProjects(await native("selectProjects"))
      break
    case "link":
      addProjects([cloud[i]])
      break
    case "portfolio":
      portfolio()
      break
    case "compare": {
      const chosen = Array.from(
        modal.querySelectorAll("input:checked"),
        (box) => state.ventures[Number(box.value)],
      )
      if (chosen.length < 2 || chosen.length > 6) {
        modal.querySelector("p").textContent =
          "Choose two to six projects for a weekly review."
        break
      }
      const summary = chosen
        .map(
          (item, i) =>
            "P" +
            (i + 1) +
            " " +
            item.name.slice(0, 35) +
            " — " +
            item.thesis.slice(0, 66) +
            " " +
            item.goal.slice(0, 53),
        )
        .join("\n")
      addProjects([
        {
          name:
            "Weekly review · " +
            new Date().toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            }),
          description: summary,
        },
      ])
      venture().portfolio = true
      venture().projects = chosen.map((item) => item.name)
      venture().goal =
        "Rank the projects for this week. Which should I prioritize, what should wait, and what evidence would change that decision?"
      save()
      show("brief")
      break
    }
    case "sample":
      addProjects([{ name: "Tidepool", description: sample.slice(10) }])
      break
    case "stage":
      if (!v.goal.trim()) {
        toast("Add a goal first.")
        $("#goal").focus()
        break
      }
      popup(
        `<h2>Propose in Dock</h2><p>Send this goal to the signed-in Dock project “${esc(v.name)}” for review. The project’s online team and budget apply. No run starts until approved there.</p><p>${esc(v.goal)}</p><div class="actions">${btn("close", "Cancel") + btn("propose", "Create proposal", "primary")}</div>`,
      )
      break
    case "propose":
      if (staging) return
      staging = true
      modal.close()
      toast("Creating proposal…")
      try {
        const brief = await native("stage", {
          projectId: v.projectId,
          goal: v.goal,
        })
        v.messages.push({
          role: "Dock",
          text: "Proposed in workspace: " + v.goal + " · " + brief,
        })
        save()
        toast("Proposal created")
        await native("workspace", { projectId: v.projectId, briefId: brief })
      } finally {
        staging = false
      }
      break
    case "manual":
    case "edit": {
      const editing = a === "edit"
      popup(
        `<h2>${editing ? "Edit local context" : "Add a project"}</h2><label for="name">Project name</label><input id="name" maxlength="160" value="${editing ? esc(v.name) : ""}"><label for="thesis">What’s happening now?</label><textarea id="thesis" rows="4" maxlength="2000" placeholder="A sentence or two is enough.">${editing ? esc(v.thesis) : ""}</textarea><div class="actions">${editing ? btn("delete", "Remove project", "danger") : ""}${nextBtn(editing ? "update" : "create", editing ? "Save changes" : "Open project")}</div>`,
      )
      $("#name").focus()
      break
    }
    case "update":
    case "create": {
      const name = $("#name").value.trim(),
        description = $("#thesis").value.trim()
      if (!name) return $("#name").focus()
      if (a === "create") addProjects([{ name, description }])
      else {
        v.name = name
        v.thesis = description
        save()
        show("brief")
      }
      break
    }
    case "delete":
      popup(
        "<h2>Remove project?</h2><p>Remove local notes and conversations for " +
          esc(v.name) +
          '? Your folders and online project will stay intact.</p><div class="actions">' +
          btn("close", "Cancel", "outline") +
          btn("remove", "Remove local copy", "danger") +
          "</div>",
      )
      break
    case "remove":
      if (busy?.v === v) await act("stop")
      state.ventures.splice(state.index, 1)
      state.index = 0
      save()
      show(venture() ? "brief" : "welcome")
      break
    case "switch":
      state.index = i
      save()
      show("brief")
      break
    case "toggle":
      v.missions[i].done = !v.missions[i].done
      save()
      $('details button[data-act="toggle:' + i + '"] svg').outerHTML = icon(
        v.missions[i].done ? "circle-check" : "circle",
      )
      break
    case "suggest":
      v.goal = i
        ? "Which risk could derail this project and how can we test it this week?"
        : "What should we prioritize this week? Recommend one milestone and a way to measure it."
      $("#goal").value = v.goal
      $("#goal").focus()
      save()
      break
    case "progress":
      if (busy) {
        state.index = state.ventures.indexOf(busy.v)
        show("chat")
        save()
      }
      break
    case "chief":
      v.role = 0
      save()
      show("chat")
      break
    case "run":
    case "full":
      preview(a === "full")
      break
    case "confirmRun":
      await execute(v)
      break
    case "send":
      await send(v)
      break
    case "stop":
      if (busy) {
        busy.stopped = true
        busy.controller?.abort()
        await native("cancel")
      }
      break
    case "refresh":
      $("#models").textContent = "Checking Ollama…"
      await detect()
      break
    case "settings":
      settings()
      detect()
      break
    case "close":
      modal.close()
      break
    case "retry":
      modal.close()
      await save()
      break
    case "export":
      if (await native(a, { data: markdown(v) })) toast("Markdown saved")
      break
    case "openOllama":
    case "downloadOllama":
    case "reveal":
      try {
        await native(a)
      } catch (e) {
        if ($("#models")) $("#models").textContent = e.message
        else toast(e.message)
      }
      break
    case "new":
    case "guide":
    case "welcome":
    case "brief":
    case "chat":
    case "notes":
      show(a)
      break
  }
}
window.addEventListener("dock-return", async () => {
  cloud = await native("projects")
  if (cloud.length) show("cloud")
  else toast("No signed-in projects found. You can still add folders.")
})
document.addEventListener("click", (e) => {
  const button = e.target.closest("button")
  if (button?.dataset.act && !button.disabled)
    act(button.dataset.act).catch((e) => toast(e.message))
})
$("#drag").onmousedown = (e) => {
  if (!e.button) native("drag")
}
document.addEventListener("input", ({ target: t }) => {
  if (t.id === "goal") {
    venture().goal = t.value
    save()
  }
  if (t.id === "question") {
    venture().input = t.value
    save()
  }
  if (t.id === "notes") {
    venture().notes = t.value
    save()
  }
})
document.addEventListener("change", ({ target: t }) => {
  if (t.id === "role") {
    venture().role = Number(t.value)
    save()
  }
  if (t.id === "model") {
    state.model = t.value
    save()
    if (["brief", "chat"].includes(screen)) workspace()
  }
})
document.addEventListener("keydown", (e) => {
  if ($("#power")?.open || modal.open || !ready || e.isComposing) return
  if (e.metaKey && e.key === "n") {
    e.preventDefault()
    act("new")
  }
  if (e.metaKey && e.key === "," && venture()) {
    e.preventDefault()
    act("settings")
  }
  if (e.key === "Escape" && ["guide", "new", "cloud"].includes(screen))
    show(venture() ? "brief" : "welcome")
  if (e.key === "Enter" && !e.shiftKey && e.target.tagName !== "BUTTON") {
    if (screen === "chat" && e.target.id === "question") {
      e.preventDefault()
      act("send")
    }
    if (screen === "brief" && e.metaKey) act("run")
    if (screen === "welcome") act("guide")
    else if (screen === "guide") act("new")
  }
})
async function start() {
  try {
    const raw = await native("load")
    if (raw) {
      const saved = JSON.parse(raw)
      if (!Array.isArray(saved.ventures))
        throw Error("Unknown workspace format")
      state = saved
    }
    for (const v of state.ventures) {
      v.receipts ??= []
      v.goal ??= ""
      if (v.running) {
        v.running = false
        v.messages.push({
          role: "Dock",
          text: "The last run was interrupted. Completed drafts are saved.",
        })
      }
    }
    scene()
    show(venture() ? "brief" : "welcome")
    ready = true
    detect()
  } catch (e) {
    appEl.innerHTML =
      '<section class="intro"><h2>Couldn’t open Dock</h2><p>' +
      esc(e.message) +
      "</p>" +
      btn("reveal", "Show workspace folder", "outline") +
      "</section>"
  }
}
start()
