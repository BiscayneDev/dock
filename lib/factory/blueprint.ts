import { artifactHash as digest } from "../decisions.ts"
import { isDeepStrictEqual } from "node:util"
import { canDecideRun, canSpend } from "../task-runs.ts"
import { inferCriticModelFamily, readStoredCrossModelCritique } from "../critic-gate.ts"

// Dock internal v1. Fixed topology is the allowlist, including the two revision edges.
const recipe = {
  version: "dock.builder/1",
  budgetCents: 100,
  maxSteps: 11,
  maxRetries: 1,
  assertions: ["pipeline", "forecast", "filter", "sort", "last contact", "14-day boundary"],
  stages: {
    request: { worker: "chief", output: "brief", next: "spec" },
    spec: { worker: "chief", output: "plan", next: "consent" },
    consent: { worker: "owner", output: "approved-spec", next: "build" },
    build: { worker: "builder", capability: "draft", output: "snapshot", next: "review" },
    review: { worker: "critic", capability: "inspect", output: "critique", next: "verify", revise: "build" },
    verify: { worker: "fixture", capability: "assert", output: "checks", next: "approval", revise: "build" },
    approval: { worker: "owner", output: "approved-preview", next: "stage" },
    stage: { worker: "builder", capability: "preview", output: "local-preview", next: "staged" },
  },
} as const

export function definition(input: unknown = recipe) {
  // Only this audited version is accepted. Hash the canonical copy, never caller key order.
  if (!isDeepStrictEqual(input, recipe)) throw Error("Unsupported Builder definition")
  return structuredClone(recipe)
}

type Stage = keyof typeof recipe.stages
type Capability = Extract<(typeof recipe.stages)[Stage], { capability: string }>["capability"]
type Scope = {
  owner: string
  workspace: string
  run: string
  initialCommit: string
  capabilities: readonly Capability[]
  budgetCents: number
}
export function bind(scope: Scope, input: unknown = recipe) {
  const blueprint = definition(input)
  const required = Object.values(blueprint.stages).flatMap(s => "capability" in s ? [s.capability] : [])
  if (![scope.owner, scope.workspace, scope.run].every(x => typeof x === "string" && x.trim()) ||
      typeof scope.initialCommit !== "string" || !/^[a-f0-9]{40}$/.test(scope.initialCommit) ||
      !Number.isSafeInteger(scope.budgetCents) || scope.budgetCents < 1 || scope.budgetCents > blueprint.budgetCents ||
      !isDeepStrictEqual([...scope.capabilities].sort(), required.sort())) throw Error("Invalid scope or grants")
  const { owner, workspace, run, initialCommit, budgetCents } = scope
  const context = { owner, workspace, run, initialCommit, budgetCents, capabilities: Object.freeze(required),
    version: blueprint.version, hash: digest(blueprint) }
  return Object.freeze({ ...context, binding: digest(context) })
}
type Binding = ReturnType<typeof bind>
export type Receipt = {
  binding: string
  id: string
  stage: Stage
  worker: string
  output: string
  // Previous accepted receipt hash binds each decision to the exact evidence chain.
  previous: string
  evidence: string
  cents: number
  actor?: string
  model?: string
  critique?: unknown
  checks?: readonly boolean[]
}

// Projection over trusted receipts only. No scheduling, authority or side effects.
export function replay(scope: Binding, receipts: readonly Receipt[]) {
  if (!isDeepStrictEqual(bind(scope), scope)) throw Error("Changed binding")
  let stage: Stage | "staged" = "request"
  let spent = 0, retries = 0, interventions = 0
  let previous = scope.binding, author = ""
  const seen = new Map<string, string>()
  const history: { stage: Stage; evidence: string; result: string }[] = []
  const result = (status: "blocked" | "unverified" | "waiting" | "staged", reason: string) =>
    ({ status, reason, stage, previous, spent, retries, interventions, history })
  for (const r of receipts) {
    if (r.binding !== scope.binding || typeof r.id !== "string" || !r.id.trim()) throw Error("Foreign receipt")
    const hash = digest(r)
    if (seen.has(r.id)) {
      if (seen.get(r.id) !== hash) throw Error("Conflicting receipt")
      continue
    }
    if (stage === "staged" || r.stage !== stage || previous !== r.previous) throw Error("Stale transition")
    const rule: (typeof recipe.stages)[Stage] = recipe.stages[stage]
    if (r.worker !== rule.worker || r.output !== rule.output || typeof r.evidence !== "string" || !r.evidence.trim()) throw Error("Invalid output")
    if (seen.size >= recipe.maxSteps || !Number.isSafeInteger(r.cents) ||
        !canSpend(spent, r.cents, scope.budgetCents)) return result("blocked", "limit")
    if (rule.worker === "owner") {
      if (typeof r.actor !== "string" || !canDecideRun(scope.owner, r.actor) || r.evidence !== "approve") return result("blocked", "decision")
      interventions++
    }
    let revise = false
    if (stage === "build") author = typeof r.model === "string" ? r.model : ""
    if (stage === "review") {
      const c = readStoredCrossModelCritique(r.critique)
      const family = inferCriticModelFamily(author)
      const reviewer = inferCriticModelFamily(c?.criticModel)
      if (!c || c.verdict === "unavailable" || c.authorModel !== author ||
          family === "other" || reviewer === "other" || family === reviewer)
        return result("unverified", "independent review")
      revise = c.verdict === "revise"
    }
    if (stage === "verify") {
      if (!Array.isArray(r.checks) || r.checks.length !== recipe.assertions.length || Array.from(r.checks).some(x => typeof x !== "boolean"))
        return result("unverified", "missing checks")
      revise = r.checks.includes(false)
    }
    seen.set(r.id, hash)
    previous = hash
    spent += r.cents
    history.push({ stage, evidence: r.evidence, result: revise ? "revise" : "accepted" })
    if (revise && retries >= recipe.maxRetries) return result("blocked", "revision limit")
    if (revise) retries++
    stage = revise && "revise" in rule ? rule.revise : rule.next
    if (spent >= scope.budgetCents && stage !== "staged") return result("blocked", "budget exhausted")
  }
  if (stage === "staged") return result("staged", "local preview only")
  return result(stage === "verify" || stage === "review" ? "unverified" : "waiting", stage)
}
