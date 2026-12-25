import { beaconReport, type Evidence } from "../beacon.ts"
import { artifactHash as digest } from "../decisions.ts"
import { bind, definition, replay, type Receipt } from "./blueprint.ts"

type Cost = { kind: "metered" | "estimated"; cents: number } | { kind: "unknown" }
export function economics(rows: readonly { verified: boolean; cost: Cost }[]) {
  const successes = rows.filter(r => r.verified).length
  let knownCents = 0, unknown = 0, estimates = 0
  for (const { cost } of rows) {
    if (cost.kind === "unknown") { unknown++; continue }
    if (!Number.isSafeInteger(cost.cents) || cost.cents < 0) throw Error("Invalid cost")
    knownCents += cost.cents
    if (cost.kind === "estimated") estimates++
  }
  const totalCents = unknown || !rows.length ? null : knownCents
  return { successes, knownCents, unknown, estimates, totalCents,
    centsPerVerified: successes && totalCents !== null ? totalCents / successes : null }
}

type Deal = [name: string, stage: string, dollars: number, probability: number, last: string]
const suite = {
  version: "partners/1",
  prompts: [
    "Show partnership pipeline by stage, probability-weighted revenue, stage filtering and descending deal value.",
    "Keep those features. Add last contact date and flag deals untouched for at least 14 UTC days.",
  ],
  today: "2026-03-01",
  blueprint: definition(),
  cases: [
    { split: "baseline", deals: [
      ["Fir", "lead", 200, 0.5, "2026-02-15"], ["Oak", "won", 400, 1, "2026-02-16"],
      ["Elm", "lead", 100, 0.2, "2026-01-25"],
    ], forecast: 520, leads: ["Fir", "Elm"], sorted: ["Oak", "Fir", "Elm"], flags: [true, false, true] },
    { split: "holdout", deals: [
      ["Pine", "lead", 50, 0.2, "2026-03-01"], ["Ash", "lead", 300, 0.5, "2026-02-15"],
      ["Yew", "won", 120, 1, "2026-02-14"],
    ], forecast: 280, leads: ["Ash", "Pine"], sorted: ["Ash", "Yew", "Pine"], flags: [false, true, true] },
  ] as { split: string; deals: Deal[]; forecast: number; leads: string[]; sorted: string[]; flags: boolean[] }[],
}
const snapshot = digest(suite)
type Variant = "mock-v1" | "mock-v2"
const names = suite.blueprint.assertions

// Two local dashboard implementations. No model is invoked. Expected answers stay outside the adapter.
function dashboard(deals: Deal[], variant: Variant, revision: boolean) {
  const sorted = [...deals].sort((a, b) => b[2] - a[2])
  return {
    pipeline: deals.map(([name, stage]) => [name, stage]),
    forecast: deals.reduce((sum, d) => sum + d[2] * d[3], 0),
    filter: (stage: string) => sorted.filter(d => d[1] === stage).map(d => d[0]),
    sorted: sorted.map(d => d[0]),
    dates: revision ? deals.map(d => d[4]) : [],
    flags: revision ? deals.map(d => {
      const days = (Date.parse(suite.today) - Date.parse(d[4])) / 86400000
      return variant === "mock-v1" ? days > 14 : days >= 14
    }) : [],
  }
}

export function syntheticDraft(revision: boolean, index: 0 | 1 = 0) {
  const view = dashboard(suite.cases[index].deals, "mock-v2", revision)
  return { ...view, filter: view.filter("lead") }
}

export function fixture(variant: Variant, index: 0 | 1) {
  const start = performance.now()
  const task = suite.cases[index]
  const scope = bind({ owner: "mock-owner", workspace: "mock-workspace", run: variant + "/" + task.split,
    initialCommit: snapshot.slice(0, 40), capabilities: ["draft", "assert", "inspect", "preview"], budgetCents: 100 })
  const receipts: Receipt[] = []
  function emit(stage: Receipt["stage"], evidence: string, fields: Partial<Receipt> = {}) {
    const { worker, output } = suite.blueprint.stages[stage]
    receipts.push({ id: String(receipts.length), binding: scope.binding, previous: replay(scope, receipts).previous,
      stage, worker, output, evidence, cents: 0, ...fields })
  }
  emit("request", suite.prompts[0])
  emit("spec", suite.prompts[1])
  emit("consent", "approve", { actor: scope.owner })
  const failures: string[] = []
  const rounds = []
  const model = "openai/mock-author"
  for (const revision of [false, true]) {
    const view = dashboard(task.deals, variant, revision)
    const same = (a: unknown, b: unknown) => digest(a) === digest(b)
    const checks = [
      same(view.pipeline, task.deals.map(d => d.slice(0, 2))),
      view.forecast === task.forecast,
      same(view.filter("lead"), task.leads),
      same(view.sorted, task.sorted),
      same(view.dates, task.deals.map(d => d[4])),
      same(view.flags, task.flags),
    ]
    const failed = names.slice(0, revision ? 6 : 4).filter((_, i) => !checks[i])
    failures.push(...failed)
    rounds.push({ prompt: suite.prompts[Number(revision)], assertions: names.slice(0, revision ? 6 : 4), failed })
    emit("build", digest({ ...view, filter: view.filter("lead") }), { model })
    // Synthetic structural rubric, distinct from the exact-answer checks.
    const complete = view.dates.length === task.deals.length && view.flags.length === task.deals.length
    emit("review", complete ? "mock structure accepted" : "requested revision · " + suite.prompts[1], {
      critique: { authorModel: model, criticModel: "anthropic/mock-critic", verdict: complete ? "pass" : "revise",
        p0: complete ? [] : ["Add contact columns"], p1: [], summary: "Synthetic column review" },
    })
    if (complete) emit("verify", failed.join(", ") || names.join(", "), { checks })
  }
  if (replay(scope, receipts).stage === "approval") {
    emit("approval", "approve", { actor: scope.owner })
    emit("stage", "in-memory preview")
  }
  const state = replay(scope, receipts)
  const verified = state.status === "staged"
  const cost: Cost = { kind: "unknown" }
  return { scope, receipts, state, verified, cost, failures, rounds, split: task.split, elapsedMs: performance.now() - start }
}

function compare(variant: Variant) {
  const runs = [fixture(variant, 0), fixture(variant, 1)]
  const evidence: Evidence[] = runs.map(r => ({
    id: r.scope.run, agent: "builder", at_time: suite.today, surface: "synthetic", events: [],
    status: r.verified ? "succeeded" : r.state.status === "blocked" ? "failed" : "unknown", negative: r.state.status === "blocked",
    assessment: { auto: r.verified ? "pass" : r.state.status === "unverified" ? "unknown" : "fail",
      reason: r.state.reason, check: "dashboard assertions", critic: "none", feedback: false, excluded: true },
  }))
  return { variant, runs, ...economics(runs), beacon: beaconReport(evidence).recent,
    elapsedMs: runs.reduce((n, r) => n + r.elapsedMs, 0),
    retries: runs.reduce((n, r) => n + r.state.retries, 0),
    simulatedDecisions: runs.reduce((n, r) => n + r.state.interventions, 0) }
}

export function benchmark() {
  const baseline = compare("mock-v1")
  const candidate = compare("mock-v2")
  const repeated = baseline.runs.every(r => r.rounds[1].failed.includes("14-day boundary"))
  return { synthetic: true, suite: structuredClone(suite), snapshot, nanocode: "missing", comparisons: [baseline, candidate],
    proposal: repeated ? "Draft skill partners/2 — include day 14 in stale deals. Owner review required." : null }
}
