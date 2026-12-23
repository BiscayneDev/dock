import { test } from "node:test"
import assert from "node:assert/strict"
import {
  stagedReviewInput,
  buildCrossModelCriticPrompt,
  formatCritiqueProvenanceBadge,
  formatCritiqueRevisionPrompt,
  inferCriticModelFamily,
  parseCrossModelCriticJson,
  readStoredCrossModelCritique,
  shouldRunCrossModelCritique,
} from "../lib/critic-gate.ts"

test("inferCriticModelFamily distinguishes Claude, OpenAI, Hermes, DeepSeek, Qwen, Kimi, and Gemini", () => {
  assert.equal(inferCriticModelFamily("anthropic/claude-sonnet-4-6"), "claude")
  assert.equal(inferCriticModelFamily("claude-haiku-4-5"), "claude")
  assert.equal(inferCriticModelFamily("openai-main/gpt-5"), "openai")
  assert.equal(inferCriticModelFamily("o3-mini"), "openai")
  assert.equal(inferCriticModelFamily("nousresearch/hermes-4-405b"), "hermes")
  assert.equal(inferCriticModelFamily("deepseek/deepseek-chat-v3"), "deepseek")
  assert.equal(inferCriticModelFamily("qwen/qwen3-coder"), "qwen")
  assert.equal(inferCriticModelFamily("moonshotai/kimi-k2"), "kimi")
  assert.equal(inferCriticModelFamily("google/gemini-2.5-pro"), "gemini")
})

test("shouldRunCrossModelCritique gates strictly on plan mode or staged PRs with >=25c budget", () => {
  const substantive = "x".repeat(120)
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "plan",
      stagedPrCount: 0,
      budgetCents: 50,
      outputText: substantive,
    }),
    true,
  )
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "build",
      stagedPrCount: 1,
      budgetCents: 50,
      outputText: substantive,
    }),
    true,
  )
  // Ordinary build/Q&A without PR proposals stays at 0ms critic overhead
  assert.equal(
    shouldRunCrossModelCritique({
      mode: "build",
      stagedPrCount: 0,
      budgetCents: 100,
      outputText: substantive,
    }),
    false,
  )
})

test("parseCrossModelCriticJson parses fenced JSON, derives revise vs pass from p0, and fails open on malformed text", () => {
  const revise = parseCrossModelCriticJson(
    '```json\n{"verdict":"revise","p0":["Missing workspace_id filter on query"],"p1":["Add timeout"],"summary":"Tenant isolation defect."}\n```',
    {
      authorModel: "anthropic/claude-sonnet-4-6",
      criticModel: "openai-main/gpt-5",
      costUsd: 0.0018,
    },
  )
  assert.equal(revise.verdict, "revise")
  assert.equal(revise.authorFamily, "claude")
  assert.equal(revise.criticFamily, "openai")
  assert.notEqual(revise.authorFamily, revise.criticFamily)
  assert.equal(revise.p0.length, 1)
  assert.match(
    formatCritiqueProvenanceBadge(revise),
    /Critic: openai-main\/gpt-5 vs anthropic\/claude-sonnet-4-6 · 1 P0 · 1 P1/,
  )

  const revPrompt = formatCritiqueRevisionPrompt("Build tenant query", "SELECT * FROM docs", revise)
  assert.ok(revPrompt.includes("Missing workspace_id filter"))

  // Fail-open on garbage
  const fallback = parseCrossModelCriticJson("not json at all", {
    authorModel: "claude-sonnet-4-6",
    criticModel: "gpt-4.1",
  })
  assert.equal(fallback.verdict, "unavailable")
  assert.deepEqual(fallback.p0, [])

  const stored = readStoredCrossModelCritique(revise)
  assert.ok(stored)
  assert.equal(stored.criticFamily, "openai")

  const built = buildCrossModelCriticPrompt({
    goal: "Add billing",
    deliverable: substantivePlan(),
    mode: "plan",
    authorModel: "claude-sonnet-4-6",
    authorFamily: "claude",
  })
  assert.ok(built.system.includes("MoonPay Commerce"))
})

function substantivePlan() {
  return "1. Add workspace_id RLS policy.\n2. Run node --test and npm run build."
}

// ── Task 6: hard gate on unresolved cross-model P0s ──────────────────────────
import {
  applyReverifiedCritique,
  decideCriticGate,
  evaluateCriticHardGate,
  unavailableCritique,
} from "../lib/critic-gate.ts"

const withP0 = () =>
  parseCrossModelCriticJson('{"p0":["tenant leak in /api/x"],"p1":[],"summary":"leak"}', {
    authorModel: "anthropic/claude-opus-5.5",
    criticModel: "openai/gpt-5.4-mini",
    costUsd: 0.01,
  })
const clean = () =>
  parseCrossModelCriticJson('{"verdict":"pass","p0":[],"p1":["edge"],"summary":"ok"}', {
    authorModel: "anthropic/claude-opus-5.5",
    criticModel: "openai/gpt-5.4-mini",
    costUsd: 0.02,
  })

test("evaluateCriticHardGate blocks real P0s, honours explicit override, ignores missing critiques", () => {
  assert.deepEqual(evaluateCriticHardGate(null), { blocked: false, reason: null, p0: [], unavailable: false, overridden: false })
  const blocked = evaluateCriticHardGate(withP0())
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.reason, "unresolved_critic_p0")
  assert.deepEqual(blocked.p0, ["tenant leak in /api/x"])
  const over = evaluateCriticHardGate(withP0(), { overrideCritique: true })
  assert.equal(over.blocked, false)
  assert.equal(over.overridden, true)
  // A truthy non-boolean is not an override.
  assert.equal(evaluateCriticHardGate(withP0(), { overrideCritique: "yes" }).blocked, true)
  assert.equal(evaluateCriticHardGate(clean()).blocked, false)
})

test("unavailable critiques fail open with a visible badge and never block", () => {
  const u = unavailableCritique({ authorModel: "anthropic/claude-opus-5.5" })
  const g = evaluateCriticHardGate(u)
  assert.equal(g.blocked, false)
  assert.equal(g.unavailable, true)
  assert.equal(formatCritiqueProvenanceBadge(u), "Critique unavailable")
  const unparsable = parseCrossModelCriticJson("not json", { authorModel: null, criticModel: null })
  assert.equal(unparsable.unavailable, true)
  assert.equal(readStoredCrossModelCritique(JSON.parse(JSON.stringify(u))).unavailable, true)
})

test("applyReverifiedCritique stamps the post-revision artifact", () => {
  const merged = applyReverifiedCritique(withP0(), clean())
  assert.deepEqual(merged.p0, [])
  assert.equal(merged.revised, true)
  assert.equal(merged.reverified, true)
  assert.deepEqual(merged.preRevisionP0, ["tenant leak in /api/x"])
  assert.ok(Math.abs(merged.costUsd - 0.03) < 1e-9)
  assert.match(formatCritiqueProvenanceBadge(merged), /revised, re-verified/)
  // Re-verify timed out: the original P0s stand.
  const timedOut = applyReverifiedCritique(withP0(), null)
  assert.deepEqual(timedOut.p0, ["tenant leak in /api/x"])
  assert.equal(timedOut.reverified, false)
  assert.equal(evaluateCriticHardGate(timedOut).blocked, true)
  // Round-trips through storage.
  const stored = readStoredCrossModelCritique(JSON.parse(JSON.stringify(merged)))
  assert.equal(stored.reverified, true)
  assert.deepEqual(stored.preRevisionP0, ["tenant leak in /api/x"])
})

test("decideCriticGate covers every PATCH branch: 409, override note, 503, kill switch, non-approvals", () => {
  const base = { loadError: false, overrideCritique: false, gateEnabled: true }
  const block = decideCriticGate({ ...base, status: "approved", critique: withP0() })
  assert.equal(block.kind, "block")
  assert.equal(block.status, 409)
  assert.equal(block.body.error, "unresolved_critic_p0")
  assert.deepEqual(block.body.p0, ["tenant leak in /api/x"])
  assert.equal(decideCriticGate({ ...base, status: "edited_accepted", critique: withP0() }).kind, "block")

  const over = decideCriticGate({ ...base, overrideCritique: true, status: "approved", critique: withP0() })
  assert.equal(over.kind, "allow")
  assert.match(over.auditNote, /^Approved despite 1 unresolved critic P0: tenant leak/)

  const err = decideCriticGate({ ...base, loadError: true, status: "approved", critique: null })
  assert.equal(err.kind, "error")
  assert.equal(err.status, 503)

  assert.deepEqual(decideCriticGate({ ...base, gateEnabled: false, status: "approved", critique: withP0() }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "changes_requested", critique: withP0() }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "snoozed", loadError: true, critique: null }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "approved", critique: null }), { kind: "allow", auditNote: null })
  assert.deepEqual(decideCriticGate({ ...base, status: "approved", critique: clean() }), { kind: "allow", auditNote: null })
  assert.deepEqual(
    decideCriticGate({ ...base, status: "approved", critique: unavailableCritique({ authorModel: null }) }),
    { kind: "allow", auditNote: "Approved with critique unavailable" },
  )
})

test("only a complete affirmative critic reply can pass", () => {
  const meta = { authorModel: "claude-haiku", criticModel: "gpt-5" }
  const valid = { verdict:"pass", p0:[], p1:[], summary:"Reviewed" }
  assert.equal(parseCrossModelCriticJson(JSON.stringify(valid), meta).verdict, "pass")
  for (const value of [
    {}, { verdict:"pass" }, {...valid, verdict:"revise"}, {...valid, verdict:undefined},
    {...valid,p0:null}, {...valid,p0:[" "]}, {...valid,p0:[{}]}, {...valid,p1:[123]},
    {...valid,summary:""}, {...valid,unavailable:true}, [valid],
  ]) {
    const result = parseCrossModelCriticJson(JSON.stringify(value),meta)
    assert.equal(result.verdict,"unavailable")
    assert.equal(result.unavailable,true)
    assert.equal(evaluateCriticHardGate(result).blocked,false)
  }
  assert.equal(parseCrossModelCriticJson("partial "+JSON.stringify(valid),meta).verdict,"unavailable")
  const conflict = parseCrossModelCriticJson(JSON.stringify({...valid,p0:["tenant leak"]}),meta)
  assert.equal(conflict.verdict,"revise")
  assert.equal(evaluateCriticHardGate(conflict).blocked,true)
})

test("legacy unavailable stamps and unverified revisions never clear earlier blockers", () => {
  for (const legacy of [
    {...clean(),unavailable:true},
    {...clean(),summary:"Critic output could not be parsed as JSON; failed open."},
    {...clean(),revised:true},
    {...clean(),revised:true,reverified:false},
    {...clean(),p0:[null]},
    {...clean(),verdict:"unavailable"},
  ]) {
    const stored = readStoredCrossModelCritique(legacy)
    assert.equal(stored.verdict,"unavailable")
    assert.equal(formatCritiqueProvenanceBadge(stored),"Critique unavailable")
    const merged = applyReverifiedCritique(withP0(),legacy)
    assert.equal(merged.verdict,"revise")
    assert.equal(merged.reverified,false)
    assert.equal(evaluateCriticHardGate(merged).blocked,true)
  }
  const restored = readStoredCrossModelCritique({...clean(),revised:true,reverified:false,preRevisionP0:["tenant leak"]})
  assert.deepEqual(restored.p0,["tenant leak"])
  assert.equal(evaluateCriticHardGate(restored).blocked,true)
  const checked = applyReverifiedCritique(withP0(),clean())
  assert.equal(readStoredCrossModelCritique(checked).verdict,"pass")
  assert.equal(applyReverifiedCritique(clean(),null).verdict,"unavailable")
})

async function loadCritic() {
  const {registerHooks} = await import("node:module")
  const hooks = registerHooks({
    resolve(specifier,ctx,next) {
      if (specifier === "@/lib/critic-gate") return {shortCircuit:true,url:new URL("../lib/critic-gate.ts",import.meta.url).href}
      if (specifier === "@/lib/shipyard-connect-server") return {shortCircuit:true,url:"data:text/javascript,export const inferenceOrigin=()=>'',resolveRuntimeShipyardKey=async()=>({source:'none'})"}
      return next(specifier,ctx)
    },
  })
  let execute
  try {
    execute = (await import("../lib/critic-gate-server.ts")).executeCrossModelCriticPass
  } finally { hooks.deregister() }
  return execute
}

test("gateway retry handles truncation, rejection and missing credentials without false passes", async () => {
  const execute = await loadCritic()
  const content = JSON.stringify({verdict:"pass",p0:[],p1:[],summary:"Reviewed"})
  const params = { authorModel:"claude-haiku",shipyardKey:"fixture",baseUrlOverride:"https://example.test" }
  const reply = finish => Response.json({choices:[{message:{content},finish_reason:finish}]},{headers:{"x-shipyard-cost-usd":"0.02","x-shipyard-model":"gpt-5"}})
  const missing = await execute({...params,shipyardKey:""})
  assert.equal(missing.verdict,"unavailable")
  const truncated = await execute({...params,fetchImpl:async()=>reply("length")})
  assert.equal(truncated.verdict,"unavailable")
  assert.equal(truncated.costUsd,0.04)
  const failed = await execute({...params,fetchImpl:async()=>new Response("private upstream error",{status:429})})
  assert.equal(failed.verdict,"unavailable")
  assert.doesNotMatch(failed.summary,/private upstream/)
  let calls=0
  const recovered = await execute({...params,fetchImpl:async()=>reply(++calls===1?"length":"stop")})
  assert.equal(recovered.verdict,"pass")
  assert.equal(recovered.costUsd,0.04)
})

test("empty answers change routes and only complete, independent reviews can pass", async () => {
  const execute = await loadCritic()
  const params = {authorModel:"gpt-4.1",shipyardKey:"fixture",baseUrlOverride:"https://example.test"}
  const pass = JSON.stringify({verdict:"pass",p0:[],p1:[],summary:"Reviewed"})
  const reply = (model, content, finish_reason) => Response.json({
    choices:[{message:{content},finish_reason}], model,
  }, {headers:{"x-shipyard-cost-usd":"0.01"}})
  const calls=[]
  const review=await execute({...params,fetchImpl:async(_,options)=>{
    calls.push(JSON.parse(options.body))
    return calls.length===1 ? reply("anthropic/claude-sonnet-5",null,"length")
      : reply("google/gemini-3",[ {type:"text",text:pass} ],"stop")
  }})
  assert.equal(review.verdict,"pass")
  assert.equal(review.costUsd,0.02)
  assert.equal(calls[0].model,"anthropic/claude-haiku-4-5-20251001")
  assert.equal(calls[1].model,"google-aistudio/gemini-3.5-flash-lite")
  assert.deepEqual(calls[1].shipyard.exclude_families,["openai","claude"])
  assert.ok(calls[1].max_tokens>calls[0].max_tokens)
  for(const [model,finish] of [["gpt-5","stop"],["auto","stop"],["claude-4",undefined]]){
    const result=await execute({...params,fetchImpl:async()=>reply(model,pass,finish)})
    assert.equal(result.verdict,"unavailable")
  }
  const blocker=await execute({...params,fetchImpl:async()=>reply("gpt-5",JSON.stringify({p0:["broken import"]}),"length")})
  assert.equal(blocker.verdict,"revise")
})

test("review includes staged implementation and runner constraints within the context budget", () => {
  const file = {path:"src/name.ts", content:"export const normalize = s => s.trim()", diffPreview:"+s.trim()"}
  const deliverable = stagedReviewInput("Fix", [file])
  const {system,prompt} = buildCrossModelCriticPrompt({goal:"Fix", deliverable, mode:"build", authorModel:"gpt-4.1", authorFamily:"openai"})
  assert.ok(prompt.includes(file.content))
  assert.match(system, /Node 26 native TypeScript/)
  assert.equal(stagedReviewInput("Fix", [{...file,content:"x".repeat(18000)}]), "PR: Fix\n+s.trim()")
})

test("large revisions include actual replacement logic in review instead of the clipped preview",()=>{
  const file={path:"Home.tsx",content:"a".repeat(15000),diffPreview:"... truncated"}
  const text=stagedReviewInput("Review",[file,{path:"test.mjs",content:"test()"}],new Map([[file.path,"const weeklyLimit = 7"]]))
  assert.match(text,/weeklyLimit = 7/)
  assert.match(text,/test\(\)/)
})
