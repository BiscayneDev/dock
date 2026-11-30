// Pure Run Economics, Failure Taxonomy & Liveness rules (Phase 4 / WS6).
// Zero external or repo imports so `node --test` runs this module directly under Node 25.

export type FailureClass = "infra" | "agent"

export interface FailureClassification {
  failureClass: FailureClass
  code: string
  retryable: boolean
  summary: string
}

const INFRA_PATTERNS: Array<{ re: RegExp; code: string }> = [
  { re: /\b429\b|rate[-_ ]?limit|too many requests/i, code: "rate_limit" },
  { re: /\b529\b|overloaded/i, code: "provider_overloaded" },
  { re: /\b(500|502|503|504)\b|bad gateway|service unavailable|gateway timeout|internal server error/i, code: "upstream_5xx" },
  { re: /\b(408|425)\b|timed?\s*out|timeout|aborterror|etimedout|und_err_connect_timeout/i, code: "timeout" },
  { re: /econnreset|econnrefused|eai_again|enotfound|fetch failed|socket hang up|network error/i, code: "network" },
  { re: /lease[ _-]?lost/i, code: "lease_lost" },
  { re: /all_devices_offline|device_offline/i, code: "device_offline" },
]

const AGENT_PATTERNS: Array<{ re: RegExp; code: string }> = [
  { re: /mid_run_budget_stop|\bbudget\b|spend cap|insufficient_quota/i, code: "budget_exceeded" },
  { re: /no model configured/i, code: "model_unconfigured" },
  { re: /empty prompt/i, code: "empty_prompt" },
  { re: /rejected by owner/i, code: "rejected_by_owner" },
  { re: /no_paired_device/i, code: "no_paired_device" },
  { re: /\b(400|401|402|403|404|422)\b|unauthorized|forbidden|invalid_request|context_length_exceeded|schema/i, code: "invalid_or_denied" },
]

export function classifyRunFailure(
  rawError: string | null | undefined,
  httpStatus?: number | null,
): FailureClassification {
  const message = (rawError ?? "").trim()

  if (typeof httpStatus === "number") {
    if (httpStatus === 429) {
      return { failureClass: "infra", code: "rate_limit", retryable: true, summary: message || "HTTP 429 rate limit" }
    }
    if (httpStatus === 529) {
      return { failureClass: "infra", code: "provider_overloaded", retryable: true, summary: message || "HTTP 529 overloaded" }
    }
    if (httpStatus === 408 || httpStatus === 425 || (httpStatus >= 500 && httpStatus <= 599)) {
      return { failureClass: "infra", code: "upstream_5xx", retryable: true, summary: message || `HTTP ${httpStatus}` }
    }
    if (httpStatus >= 400 && httpStatus < 500) {
      return { failureClass: "agent", code: "invalid_or_denied", retryable: false, summary: message || `HTTP ${httpStatus}` }
    }
  }

  for (const { re, code } of AGENT_PATTERNS) {
    if (re.test(message)) {
      return {
        failureClass: "agent",
        code,
        retryable: false,
        summary: message.slice(0, 240) || code,
      }
    }
  }

  for (const { re, code } of INFRA_PATTERNS) {
    if (re.test(message)) {
      const retryable = code !== "device_offline"
      return {
        failureClass: "infra",
        code,
        retryable,
        summary: message.slice(0, 240) || code,
      }
    }
  }

  return {
    failureClass: "agent",
    code: "agent_execution_error",
    retryable: false,
    summary: message.slice(0, 240) || "Agent execution failed",
  }
}

export function shouldAutoRetryFailure(params: {
  classification: FailureClassification
  attempts: number
  maxAttempts: number
}): boolean {
  const { classification, attempts, maxAttempts } = params
  if (!classification.retryable || classification.failureClass !== "infra") return false
  const safeAttempts = Number.isFinite(attempts) ? Math.max(1, attempts) : 1
  const safeMax = Number.isFinite(maxAttempts) ? Math.max(1, maxAttempts) : 1
  return safeAttempts < safeMax
}

export function retryBackoffMs(attempt: number, baseMs = 2_000, capMs = 30_000): number {
  const exp = Math.max(0, Math.min(8, Math.floor(attempt) - 1))
  return Math.min(capMs, baseMs * Math.pow(2, exp))
}

export interface MidRunBudgetInput {
  spentCentsSoFar: number
  accruedCallCostUsd: number | null
  completedSteps: number
  stepEstimateCents: number
  budgetCents: number
}

export interface MidRunBudgetCheck {
  allowed: boolean
  accruedCents: number
  projectedSpentCents: number
  remainingCents: number
}

export function checkMidRunBudget(input: MidRunBudgetInput): MidRunBudgetCheck {
  const spent = Number.isFinite(input.spentCentsSoFar) ? Math.max(0, input.spentCentsSoFar) : 0
  const cap = Number.isFinite(input.budgetCents) ? Math.max(0, input.budgetCents) : 0
  const stepEst = Number.isFinite(input.stepEstimateCents) ? Math.max(1, input.stepEstimateCents) : 5
  const steps = Number.isFinite(input.completedSteps) ? Math.max(0, input.completedSteps) : 0

  const accruedCents =
    typeof input.accruedCallCostUsd === "number" &&
    Number.isFinite(input.accruedCallCostUsd) &&
    input.accruedCallCostUsd >= 0
      ? Math.ceil(input.accruedCallCostUsd * 100)
      : steps * stepEst

  const projectedSpentCents = spent + accruedCents
  const remainingCents = Math.max(0, cap - projectedSpentCents)
  // After at least 1 step has executed, block the NEXT step if remaining budget cannot cover even 1 cent (or projected >= cap).
  const allowed = steps === 0 ? projectedSpentCents <= cap : projectedSpentCents < cap
  return {
    allowed,
    accruedCents,
    projectedSpentCents,
    remainingCents,
  }
}

export interface DeviceHeartbeatSample {
  paired: boolean
  revokedAt?: string | null
  lastSeenAt: string | null
}

export interface HomeNodeLivenessVerdict {
  expired: boolean
  reason: "device_online" | "within_grace" | "no_paired_device" | "all_devices_offline"
}

export const DEFAULT_DEVICE_OFFLINE_GRACE_MS = 5 * 60_000
export const DEFAULT_UNPAIRED_GRACE_MS = 2 * 60_000

export function evaluateHomeNodeLiveness(params: {
  runCreatedAt: string
  nowMs?: number
  devices: DeviceHeartbeatSample[]
  offlineGraceMs?: number
  unpairedGraceMs?: number
}): HomeNodeLivenessVerdict {
  const nowMs = params.nowMs ?? Date.now()
  const offlineGraceMs = params.offlineGraceMs ?? DEFAULT_DEVICE_OFFLINE_GRACE_MS
  const unpairedGraceMs = params.unpairedGraceMs ?? DEFAULT_UNPAIRED_GRACE_MS

  const createdMs = Date.parse(params.runCreatedAt)
  const ageMs = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0

  const pairedDevices = params.devices.filter((d) => d.paired && !d.revokedAt)
  if (pairedDevices.length === 0) {
    return ageMs >= unpairedGraceMs
      ? { expired: true, reason: "no_paired_device" }
      : { expired: false, reason: "within_grace" }
  }

  const anyOnline = pairedDevices.some((d) => {
    if (!d.lastSeenAt) return false
    const seenMs = Date.parse(d.lastSeenAt)
    return Number.isFinite(seenMs) && nowMs - seenMs <= offlineGraceMs
  })

  if (anyOnline) {
    // Crucial Multica invariant: never expire queued work by wall-clock age while a device is alive.
    return { expired: false, reason: "device_online" }
  }

  return ageMs >= offlineGraceMs
    ? { expired: true, reason: "all_devices_offline" }
    : { expired: false, reason: "within_grace" }
}

export interface MeasuredCallSample {
  role: "execution" | "coordination"
  inputTokens: number | null
  outputTokens: number | null
  cachedInputTokens: number | null
  costUsd: number | null
  failover?: boolean
}

export interface EconomicsSummary {
  measuredCalls: number
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  /** Null unless at least one call explicitly reported cachedInputTokens (metric honesty rule). */
  cachedInputTokens: number | null
  /** Sum of inputTokens for calls that explicitly reported cachedInputTokens. */
  cacheEligibleInputTokens: number
  /** 0..1 ratio of cachedInputTokens / eligibleInputTokens when measured, otherwise null. */
  cacheReadShare: number | null
  executionTokens: number
  coordinationTokens: number
  /** 0..1 ratio of coordinationTokens / (executionTokens + coordinationTokens) when total > 0, else null. */
  coordinationShare: number | null
  failoverCount: number
  meteredCostUsd: number | null
}

export function summarizeEconomics(samples: MeasuredCallSample[]): EconomicsSummary {
  let measuredCalls = 0
  let sumInput = 0
  let hasInput = false
  let sumOutput = 0
  let hasOutput = false

  let sumCached = 0
  let cacheEligibleInput = 0
  let hasMeasuredCache = false

  let executionTokens = 0
  let coordinationTokens = 0
  let failoverCount = 0

  let sumCost = 0
  let hasCost = false

  for (const s of samples) {
    const inTok = typeof s.inputTokens === "number" && Number.isFinite(s.inputTokens) && s.inputTokens >= 0 ? s.inputTokens : null
    const outTok = typeof s.outputTokens === "number" && Number.isFinite(s.outputTokens) && s.outputTokens >= 0 ? s.outputTokens : null
    const cachedTok =
      typeof s.cachedInputTokens === "number" && Number.isFinite(s.cachedInputTokens) && s.cachedInputTokens >= 0
        ? s.cachedInputTokens
        : null

    if (inTok !== null || outTok !== null || s.costUsd !== null) {
      measuredCalls += 1
    }
    if (inTok !== null) {
      sumInput += inTok
      hasInput = true
    }
    if (outTok !== null) {
      sumOutput += outTok
      hasOutput = true
    }
    if (cachedTok !== null && inTok !== null) {
      sumCached += Math.min(cachedTok, inTok)
      cacheEligibleInput += inTok
      hasMeasuredCache = true
    }

    const callTotal = (inTok ?? 0) + (outTok ?? 0)
    if (callTotal > 0) {
      if (s.role === "coordination") coordinationTokens += callTotal
      else executionTokens += callTotal
    }

    if (s.failover === true) failoverCount += 1
    if (typeof s.costUsd === "number" && Number.isFinite(s.costUsd) && s.costUsd >= 0) {
      sumCost += s.costUsd
      hasCost = true
    }
  }

  const inputTokens = hasInput ? sumInput : null
  const outputTokens = hasOutput ? sumOutput : null
  const totalTokens = hasInput || hasOutput ? (inputTokens ?? 0) + (outputTokens ?? 0) : null
  const cachedInputTokens = hasMeasuredCache ? sumCached : null
  const cacheReadShare =
    hasMeasuredCache && cacheEligibleInput > 0
      ? Math.min(1, Math.max(0, sumCached / cacheEligibleInput))
      : null

  const combinedRoleTokens = executionTokens + coordinationTokens
  const coordinationShare =
    combinedRoleTokens > 0 ? Math.min(1, Math.max(0, coordinationTokens / combinedRoleTokens)) : null

  return {
    measuredCalls,
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    cacheEligibleInputTokens: cacheEligibleInput,
    cacheReadShare,
    executionTokens,
    coordinationTokens,
    coordinationShare,
    failoverCount,
    meteredCostUsd: hasCost ? Number(sumCost.toFixed(6)) : null,
  }
}

export interface RunEventLike {
  kind: string
  data?: Record<string, unknown> | null
}

export interface EventEconomicsRollup extends EconomicsSummary {
  infraRetries: number
  agentFailures: number
  budgetStops: number
}

function unwrapEventObj(data: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!data || typeof data !== "object") return {}
  if (data.detail && typeof data.detail === "object" && !Array.isArray(data.detail)) {
    return data.detail as Record<string, unknown>
  }
  return data
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null
}

export function rollupRunEventsEconomics(events: RunEventLike[]): EventEconomicsRollup {
  const samples: MeasuredCallSample[] = []
  let infraRetries = 0
  let agentFailures = 0
  let budgetStops = 0

  for (const ev of events) {
    const d = unwrapEventObj(ev.data)
    if (ev.kind === "model_call") {
      const role: "execution" | "coordination" =
        d.role === "coordination" ? "coordination" : "execution"
      const inputTokens = finiteNum(d.inputTokens)
      const outputTokens = finiteNum(d.outputTokens)
      const cachedInputTokens = finiteNum(d.cachedInputTokens)
      const costUsd =
        finiteNum(d.costUsd) ??
        (d.estimated === false && typeof d.costCents === "number" ? d.costCents / 100 : null)
      const failover =
        d.failover === true ||
        (typeof d.failoverCount === "number" && d.failoverCount > 0)

      samples.push({
        role,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        costUsd,
        failover,
      })

      // Jev routing overhead tokens count toward coordination overhead when reported.
      const routingTokens = finiteNum(d.routingTokens)
      if (routingTokens !== null && routingTokens > 0) {
        samples.push({
          role: "coordination",
          inputTokens: routingTokens,
          outputTokens: 0,
          cachedInputTokens: null,
          costUsd: null,
          failover: false,
        })
      }
    } else if (ev.kind === "retry_inline" || ev.kind === "retry_scheduled") {
      infraRetries += 1
    } else if (ev.kind === "failure_classified" && d.failureClass === "agent") {
      agentFailures += 1
    } else if (ev.kind === "budget_stop") {
      budgetStops += 1
    }
  }

  return {
    ...summarizeEconomics(samples),
    infraRetries,
    agentFailures,
    budgetStops,
  }
}

export function aggregateEconomicsRollups(rollups: EventEconomicsRollup[]): EventEconomicsRollup {
  if (rollups.length === 0) {
    return rollupRunEventsEconomics([])
  }
  let measuredCalls = 0
  let sumInput = 0
  let hasInput = false
  let sumOutput = 0
  let hasOutput = false
  let sumCached = 0
  let cacheEligibleInput = 0
  let hasCache = false
  let executionTokens = 0
  let coordinationTokens = 0
  let failoverCount = 0
  let sumCost = 0
  let hasCost = false
  let infraRetries = 0
  let agentFailures = 0
  let budgetStops = 0

  for (const r of rollups) {
    measuredCalls += r.measuredCalls
    if (r.inputTokens !== null) {
      sumInput += r.inputTokens
      hasInput = true
    }
    if (r.outputTokens !== null) {
      sumOutput += r.outputTokens
      hasOutput = true
    }
    if (r.cachedInputTokens !== null && r.cacheEligibleInputTokens > 0) {
      sumCached += r.cachedInputTokens
      cacheEligibleInput += r.cacheEligibleInputTokens
      hasCache = true
    }
    executionTokens += r.executionTokens
    coordinationTokens += r.coordinationTokens
    failoverCount += r.failoverCount
    if (r.meteredCostUsd !== null) {
      sumCost += r.meteredCostUsd
      hasCost = true
    }
    infraRetries += r.infraRetries
    agentFailures += r.agentFailures
    budgetStops += r.budgetStops
  }

  const inputTokens = hasInput ? sumInput : null
  const outputTokens = hasOutput ? sumOutput : null
  const totalTokens = hasInput || hasOutput ? (inputTokens ?? 0) + (outputTokens ?? 0) : null
  const cachedInputTokens = hasCache ? sumCached : null
  const cacheReadShare =
    hasCache && cacheEligibleInput > 0
      ? Math.min(1, Math.max(0, sumCached / cacheEligibleInput))
      : null
  const combined = executionTokens + coordinationTokens
  const coordinationShare = combined > 0 ? Math.min(1, Math.max(0, coordinationTokens / combined)) : null

  return {
    measuredCalls,
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    cacheEligibleInputTokens: cacheEligibleInput,
    cacheReadShare,
    executionTokens,
    coordinationTokens,
    coordinationShare,
    failoverCount,
    meteredCostUsd: hasCost ? Number(sumCost.toFixed(6)) : null,
    infraRetries,
    agentFailures,
    budgetStops,
  }
}

export function normalizeFailureSignature(agentKey: string, code: string): string {
  const cleanAgent = agentKey.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "agent"
  const cleanCode = code.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "error"
  return `skill/${cleanAgent}-${cleanCode}`
}

export function buildRepeatedFailureFlagPayload(params: {
  agentKey: string
  code: string
  recentErrors: string[]
}): {
  kind: "missing"
  ref: string
  suggestedFix: string
  evidence: { count: number; samples: string[] }
} | null {
  if (params.recentErrors.length < 2) return null
  if (params.code === "budget_exceeded" || params.code === "rejected_by_owner") return null
  const ref = normalizeFailureSignature(params.agentKey, params.code)
  const samples = params.recentErrors.slice(0, 3).map((s) => s.slice(0, 200))
  return {
    kind: "missing",
    ref,
    suggestedFix:
      `Add runbook guidance for '${params.agentKey}' to avoid recurring '${params.code}' failures ` +
      `(${params.recentErrors.length} recent occurrences). Latest error: ${samples[0]}`,
    evidence: {
      count: params.recentErrors.length,
      samples,
    },
  }
}
