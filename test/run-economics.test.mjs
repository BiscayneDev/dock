import assert from "node:assert/strict"
import test from "node:test"
import {
  buildRepeatedFailureFlagPayload,
  checkMidRunBudget,
  classifyRunFailure,
  evaluateHomeNodeLiveness,
  retryBackoffMs,
  shouldAutoRetryFailure,
  summarizeEconomics,
} from "../lib/run-economics.ts"

test("classifyRunFailure separates transient infra errors from terminal agent errors", () => {
  const rateLimit = classifyRunFailure("AI_APICallError: 429 Too Many Requests", 429)
  assert.equal(rateLimit.failureClass, "infra")
  assert.equal(rateLimit.code, "rate_limit")
  assert.equal(rateLimit.retryable, true)
  assert.equal(
    shouldAutoRetryFailure({ classification: rateLimit, attempts: 1, maxAttempts: 3 }),
    true,
  )
  assert.equal(
    shouldAutoRetryFailure({ classification: rateLimit, attempts: 3, maxAttempts: 3 }),
    false,
  )

  const timeout = classifyRunFailure("The operation was aborted due to timeout")
  assert.equal(timeout.failureClass, "infra")
  assert.equal(timeout.retryable, true)

  const budget = classifyRunFailure("mid_run_budget_stop: projected 12c exceeds 10c cap")
  assert.equal(budget.failureClass, "agent")
  assert.equal(budget.code, "budget_exceeded")
  assert.equal(budget.retryable, false)
  assert.equal(
    shouldAutoRetryFailure({ classification: budget, attempts: 1, maxAttempts: 3 }),
    false,
  )

  const badReq = classifyRunFailure("Invalid tool schema", 400)
  assert.equal(badReq.failureClass, "agent")
  assert.equal(badReq.retryable, false)
})

test("retryBackoffMs scales exponentially with a hard cap", () => {
  assert.equal(retryBackoffMs(1, 1000, 10000), 1000)
  assert.equal(retryBackoffMs(2, 1000, 10000), 2000)
  assert.equal(retryBackoffMs(3, 1000, 10000), 4000)
  assert.equal(retryBackoffMs(6, 1000, 10000), 10000)
})

test("checkMidRunBudget enforces hard mid-run stops once projected spend hits the run cap", () => {
  const okStep = checkMidRunBudget({
    spentCentsSoFar: 0,
    accruedCallCostUsd: 0.04,
    completedSteps: 1,
    stepEstimateCents: 5,
    budgetCents: 10,
  })
  assert.equal(okStep.allowed, true)
  assert.equal(okStep.projectedSpentCents, 4)
  assert.equal(okStep.remainingCents, 6)

  const cappedStep = checkMidRunBudget({
    spentCentsSoFar: 2,
    accruedCallCostUsd: 0.085,
    completedSteps: 2,
    stepEstimateCents: 5,
    budgetCents: 10,
  })
  assert.equal(cappedStep.allowed, false)
  assert.equal(cappedStep.projectedSpentCents, 11)
  assert.equal(cappedStep.remainingCents, 0)
})

test("evaluateHomeNodeLiveness never expires runs while a paired device heartbeats, and expires offline queues", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z")
  const oldCreated = "2026-11-29T10:00:00.000Z" // 2 hours old!

  // Device seen 30s ago -> MUST stay alive despite 2-hour queue age!
  const alive = evaluateHomeNodeLiveness({
    runCreatedAt: oldCreated,
    nowMs: now,
    devices: [{ paired: true, lastSeenAt: "2026-11-29T11:59:30.000Z" }],
  })
  assert.deepEqual(alive, { expired: false, reason: "device_online" })

  // All devices silent for 20 minutes -> expire cleanly!
  const dead = evaluateHomeNodeLiveness({
    runCreatedAt: oldCreated,
    nowMs: now,
    devices: [{ paired: true, lastSeenAt: "2026-11-29T11:40:00.000Z" }],
  })
  assert.deepEqual(dead, { expired: true, reason: "all_devices_offline" })

  // Zero paired devices past 2m grace -> expire cleanly!
  const unpaired = evaluateHomeNodeLiveness({
    runCreatedAt: "2026-11-29T11:55:00.000Z",
    nowMs: now,
    devices: [],
  })
  assert.deepEqual(unpaired, { expired: true, reason: "no_paired_device" })
})

test("summarizeEconomics computes cacheReadShare & coordinationShare honestly without fabricating unmeasured cache metrics", () => {
  // Provider omitted cachedInputTokens -> cacheReadShare MUST be null, never 0!
  const unmeasuredCache = summarizeEconomics([
    {
      role: "execution",
      inputTokens: 1200,
      outputTokens: 400,
      cachedInputTokens: null,
      costUsd: 0.012,
    },
    {
      role: "coordination",
      inputTokens: 300,
      outputTokens: 100,
      cachedInputTokens: null,
      costUsd: 0.003,
      failover: true,
    },
  ])
  assert.equal(unmeasuredCache.totalTokens, 2000)
  assert.equal(unmeasuredCache.cachedInputTokens, null)
  assert.equal(unmeasuredCache.cacheReadShare, null)
  assert.equal(unmeasuredCache.coordinationShare, 0.2) // 400 / 2000
  assert.equal(unmeasuredCache.failoverCount, 1)

  // Provider reported cachedInputTokens -> cacheReadShare accurately reflects 75%!
  const measuredCache = summarizeEconomics([
    {
      role: "execution",
      inputTokens: 2000,
      outputTokens: 500,
      cachedInputTokens: 1500,
      costUsd: 0.008,
    },
  ])
  assert.equal(measuredCache.cachedInputTokens, 1500)
  assert.equal(measuredCache.cacheReadShare, 0.75)
})

test("buildRepeatedFailureFlagPayload triggers only on >=2 non-budget agent failures", () => {
  assert.equal(
    buildRepeatedFailureFlagPayload({
      agentKey: "builder",
      code: "invalid_or_denied",
      recentErrors: ["only once"],
    }),
    null,
  )
  assert.equal(
    buildRepeatedFailureFlagPayload({
      agentKey: "builder",
      code: "budget_exceeded",
      recentErrors: ["cap 1", "cap 2"],
    }),
    null,
  )
  const flag = buildRepeatedFailureFlagPayload({
    agentKey: "builder",
    code: "invalid_or_denied",
    recentErrors: ["400 invalid tool input", "400 missing repo field"],
  })
  assert.ok(flag)
  assert.equal(flag.kind, "missing")
  assert.equal(flag.ref, "skill/builder-invalid-or-denied")
  assert.equal(flag.evidence.count, 2)
})
