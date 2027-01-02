import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { tinkerIntent, isNewArtifact, offerTinkerBuild, fieldRevisionTargets, revisionTargets, revisionCards, designAdvisory, selectedDesignAdvisory } from "../components/assistant/tinker-intent.ts"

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

test("a founder can request a first concept, page or internal tool from the same composer", () => {
  for (const prompt of [
    "spin up an idea for folding lanterns", "Chief, can you spin up an idea for a night market?",
    "Sketch out a product concept for a sand-resistant notebook", "Mock up a landing page design",
    "Spin up a landing page design", "Spin up an internal GTM tracker", "Design an idea for a café",
  ]) {
    assert.deepEqual(tinkerIntent(prompt), {action:"create", prompt}, prompt)
    assert.equal(offerTinkerBuild(prompt), false, prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment)]), [], prompt)
  }
  for (const prompt of ["a landing page design", "an internal GTM tracker"]) {
    assert.equal(tinkerIntent(prompt), null, prompt)
    assert.equal(offerTinkerBuild(prompt), true, prompt)
  }
})

test("brainstorming, incomplete ideas, opt-outs and operational work stay in chat", () => {
  for (const prompt of [
    "Give me an idea for a landing page", "Spin up some ideas for a tracker", "Spin up an idea for ...",
    "Spin up an idea for an email", "Spin up an idea for the production rollout",
    "Should we spin up an idea for a landing page?", "Spin up an idea for shoes, text only",
    "Spin up an idea for a tracker but don’t build it", "Spin up a tracker without using Tinker",
    "Spin up a tracker, don't use Tinker", "Design a website, not in Tinker", "Spin up an idea for shoes and launch it",
    "Spin up an idea for a tracker and send it to Jess", "Spin up an idea for an app in GitHub",
    "Spin up an idea for a boat\n--- Attached: sales.csv ---", "Spin up an idea for " + "a".repeat(1400),
  ]) {
    assert.equal(tinkerIntent(prompt), null, prompt)
    assert.equal(offerTinkerBuild(prompt), false, prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment)]), [], prompt)
  }
})

test("turn that into a page drafts a revision only for a recent, saved Tinker result", () => {
  for (const prompt of ["Turn that into a landing page", "Turn this idea into a website", "Turn that concept into an internal GTM tracker"]) {
    assert.equal(tinkerIntent(prompt), null, prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment)]), [experiment], prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment), saved(another)]), [another, experiment], prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment), user("something else")]), [], prompt)
    assert.deepEqual(revisionTargets(prompt, [saved(experiment), reply]), [], prompt)
    assert.deepEqual(revisionTargets(prompt, []), [], prompt)
  }
  for (const prompt of ["Turn that into a landing page and deploy it", "Turn that into a landing page brief", "Turn this into an email", "Turn this into a landing page, no build"]) {
    assert.deepEqual(revisionTargets(prompt, [saved(experiment)]), [], prompt)
  }
})

const page = {...saved(experiment), id:"page"}
const tracker = {...saved(another), id:"tracker"}
const opened = {id:experiment,messageId:page.id,tailId:tracker.id}
const edit = "Make the CTA more specific"

test("a field edit stages only the deliberately reopened receipt, not the newest one", () => {
  for (const prompt of [edit,"Change this headline to Pack light. Stay late.","Please shorten the call to action.",
    "Could you make the button label clearer?","Update that subheadline to Travel light."]) {
    for (const offer of [true,false]) {
      assert.deepEqual(fieldRevisionTargets(prompt,[page,tracker],tracker.id,opened,offer),[experiment],prompt)
    }
    assert.equal(tinkerIntent(prompt),null,prompt)
  }
})

test("a recent receipt offers a revision shortcut, but ordinary Send still chats without a selection", () => {
  assert.deepEqual(fieldRevisionTargets(edit,[page,tracker],tracker.id),[])
  assert.deepEqual(fieldRevisionTargets(edit,[page,tracker],tracker.id,undefined,true),[another,experiment])
  assert.deepEqual(fieldRevisionTargets(edit,[page],page.id,undefined,true),[experiment])
  assert.deepEqual(fieldRevisionTargets(edit,[page,{id:"chat",role:"assistant"}],"chat",undefined,true),[])
  assert.deepEqual(fieldRevisionTargets(edit,[page],"unsaved",undefined,true),[])
})

test("stale, forged or ambiguous receipts cannot select an artifact", () => {
  for (const history of [[tracker],[page,page,tracker],[{...page,role:"user"},tracker],
    [{...page,metadata:{kind:"other",experiment}},tracker],[{...tracker,id:page.id},tracker],
    [page,tracker,{id:"later",role:"user"}]]) {
    assert.deepEqual(fieldRevisionTargets(edit,history,history.at(-1).id,opened),[])
  }
  assert.deepEqual(fieldRevisionTargets(edit,[page,tracker],"unsaved",opened),[])
  assert.deepEqual(fieldRevisionTargets(edit,[page,tracker],tracker.id,{...opened,id:another}),[])
  assert.deepEqual(fieldRevisionTargets(edit,[{...saved("bad"),id:page.id},tracker],tracker.id,{...opened,id:"bad"}),[])
})

test("receipt edits exclude unrelated chat, attachments, opt-outs and external operations", () => {
  for (const prompt of ["How would you change this headline?", "Change this headline in my email",
    "Make the CTA more specific, chat only", "Make this headline more specific and deploy it",
    "Rewrite this headline for my post", "Change the headline to Hello, no Tinker",
    "Change this headline to Hello\n--- Attached: file", "Make the CTA more specific and send it to me",
    "Change this headline to " + "a".repeat(1400)]) {
    assert.deepEqual(fieldRevisionTargets(prompt,[page,tracker],tracker.id,opened),[],prompt)
    assert.deepEqual(fieldRevisionTargets(prompt,[page,tracker],tracker.id,undefined,true),[],prompt)
  }
})


test("design notes use fixed copy and only known advisory codes", () => {
  for (const value of [undefined, null, {}, "placeholder", ["fake", "a private URL"]]) assert.equal(designAdvisory(value),undefined)
  assert.deepEqual(designAdvisory(["placeholder", "anything else", "placeholder"]), {
    text:"The headline looks like placeholder text.",
    prompt:"Replace placeholder headline copy with specific, truthful product copy. Preserve the design direction, existing interactions, and saved data."
  })
  assert.deepEqual(designAdvisory(["contrast"]), {
    text:"Some text may be hard to read.",
    prompt:"Improve text contrast for readability. Preserve the design direction, existing interactions, and saved data."
  })
  assert.deepEqual(designAdvisory(["clipped", "private heading"]), {
    text:"A heading is cut off in the split preview.",
    prompt:"Fit the full heading in the split preview by allowing wrapping and resizing its container. Preserve the design direction, existing interactions, and saved data."
  })
  const all=designAdvisory(["contrast","clipped","placeholder"])
  assert.match(all.prompt,/Replace placeholder headline copy.*Improve text contrast.*Fit the full heading/)
  const both=designAdvisory(["contrast","placeholder"])
  assert.equal(both.text,"The headline looks like placeholder text and some text may be hard to read.")
  assert.match(both.prompt,/Replace placeholder headline copy.*Improve text contrast/)
})

test("an advisory requires the same owner scope, unique saved run, displayed card and selected run", () => {
  const a={id:"a",runId:experiment}, b={id:"b",runId:another}
  const note={scope:"scope",runId:experiment,codes:["placeholder","unknown"]}
  const selected=(scope="scope",current=a,selectedRun=experiment,items=[a,b]) =>
    selectedDesignAdvisory(note,scope,current,selectedRun,items)
  assert.equal(selected().runId,experiment)
  assert.equal(selected("other"),undefined)
  assert.equal(selected("",a),undefined)
  assert.equal(selected("scope",b,experiment),undefined)
  assert.equal(selected("scope",a,another),undefined)
  assert.equal(selected("scope",a,experiment,[b]),undefined)
  assert.equal(selected("scope",a,experiment,[a,b,{id:"duplicate",runId:experiment}]),undefined)
  assert.equal(selectedDesignAdvisory({...note,runId:"malformed"},"scope",{id:"a",runId:"malformed"},"malformed",[{id:"a",runId:"malformed"}]),undefined)
})

test("example checks are scoped to the selected version, not a reusable claim about the tool", () => {
  const a={id:"a",runId:experiment}, b={id:"b",runId:another}
  function selected(interaction,current=a,items=[a,b],scope="scope"){
    return selectedDesignAdvisory({scope:"scope",runId:experiment,codes:undefined,interaction},
      scope,current,current.runId,items)
  }
  for(const state of ["failed"]){
    assert.equal(selected(state).interaction,state)
    assert.equal(selected(state,b),undefined)
    assert.equal(selected(state,a,[a,b,{...a,id:"duplicate"}]),undefined)
    assert.equal(selected(state,a,[a,b],"other"),undefined)
  }
  for(const state of ["missing","passed","passed: private",undefined,{status:"passed"}])assert.equal(selected(state),undefined)
  assert.match(selected("failed").prompt,/Fix the sample interaction/)
  const both=designAdvisory(["placeholder","private payload"],"failed")
  assert.match(both.text,/verify the example result.*placeholder/)
  assert.match(both.prompt,/sample interaction.*Replace placeholder/)
  assert.doesNotMatch(both.prompt,/private payload/)
  assert.equal(designAdvisory(["placeholder"],"passed").text,"The headline looks like placeholder text.")
  const startup=designAdvisory(["startup"],"failed")
  assert.match(startup.text,/couldn’t pass its preview checks/)
  assert.doesNotMatch(startup.text,/example/)
  assert.match(startup.prompt,/starts without script errors/)
  assert.equal(selectedDesignAdvisory({scope:"scope",runId:experiment,codes:["startup"]},
    "scope",a,experiment,[a,b]).interaction,"failed")
})

test("preview validation is not an owner action or routine success label",()=>{
  const source=readFileSync("components/assistant/Tinker.tsx","utf8")
  assert.doesNotMatch(source,/Check preview|Example matched|matchedExample|check-design|checkable/)
  assert.match(source,/data.event==="design-checked"/)
  assert.match(source,/Draft a fix/)
})
