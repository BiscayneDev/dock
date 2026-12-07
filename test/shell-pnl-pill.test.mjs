import { test } from "node:test"
import assert from "node:assert/strict"
import {
  computeShellSpendState,
  formatCompactSignedUsd,
  formatSpendVsCapLabel,
  parseShellPnlApiPayload,
} from "../lib/shell-pnl-pure.ts"

test("computeShellSpendState guards NaN/null inputs and computes net7dUsd + capStatus", () => {
  const empty = computeShellSpendState(null)
  assert.equal(empty.net7dUsd, 0)
  assert.equal(empty.capStatus, "uncapped")
  assert.equal(formatCompactSignedUsd(Number.NaN), "$0.00")
  assert.equal(formatSpendVsCapLabel(empty, "desktop"), "$0.00 · set cap")

  const active = computeShellSpendState({
    sevenDayEarnedUsdc: 50,
    sevenDaySpendUsd: 7.9,
    monthSpentCents: 220,
    monthReservedCents: 160,
    monthCapCents: 2500,
    pendingDecisionsCount: 3,
  })
  assert.equal(active.net7dUsd, 42.1)
  assert.equal(formatCompactSignedUsd(active.net7dUsd), "+$42.10")
  assert.equal(active.capStatus, "ok")
  assert.equal(formatSpendVsCapLabel(active, "desktop"), "$3.80 / $25")
  assert.equal(formatSpendVsCapLabel(active, "mobile"), "$3.80/$25")
  assert.equal(active.pendingDecisionsCount, 3)

  const paused = parseShellPnlApiPayload({
    pnl: { sevenDay: { earnedUsdc: 0, agentSpendUsd: 25 } },
    spendCap: { monthSpentCents: 2000, monthReservedCents: 500, monthCapCents: 2500 },
    pendingDecisionsCount: 1,
  })
  assert.equal(paused.capStatus, "cap_paused")
  assert.equal(formatCompactSignedUsd(paused.net7dUsd), "-$25.00")
  assert.match(formatSpendVsCapLabel(paused, "desktop"), /Cap paused/)
})
