// Pure calculation and formatting helpers for Dock's glanceable shell-wide
// Venture P&L, monthly spend-cap meter, and pending Inbox badge.
//
// Zero imports so `'use client'` components and `node --test` both import directly.

export type ShellCapStatus = "uncapped" | "ok" | "near_cap" | "cap_paused"

export interface ShellSpendInput {
  sevenDayEarnedUsdc?: unknown
  sevenDaySpendUsd?: unknown
  monthSpentCents?: unknown
  monthReservedCents?: unknown
  monthCapCents?: unknown
  pendingDecisionsCount?: unknown
}

export interface ShellSpendState {
  sevenDayEarnedUsdc: number
  sevenDaySpendUsd: number
  net7dUsd: number
  monthSpentCents: number
  monthReservedCents: number
  committedMonthCents: number
  committedMonthUsd: number
  monthCapCents: number | null
  capUsd: number | null
  capRatio: number | null
  capStatus: ShellCapStatus
  pendingDecisionsCount: number
}

function finiteNonNegative(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return 0
  return n
}

function finiteNonNegativeInt(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.round(n)
}

function finiteNullableCapCents(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === "boolean" || raw === "") return null
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n)
}

function roundUsd2(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 100) / 100
  return Object.is(rounded, -0) ? 0 : rounded
}

export function computeShellSpendState(input: ShellSpendInput | null | undefined): ShellSpendState {
  const safe = input && typeof input === "object" ? input : {}

  const sevenDayEarnedUsdc = roundUsd2(finiteNonNegative(safe.sevenDayEarnedUsdc))
  const sevenDaySpendUsd = roundUsd2(finiteNonNegative(safe.sevenDaySpendUsd))
  const net7dUsd = roundUsd2(sevenDayEarnedUsdc - sevenDaySpendUsd)

  const monthSpentCents = finiteNonNegativeInt(safe.monthSpentCents)
  const monthReservedCents = finiteNonNegativeInt(safe.monthReservedCents)
  const committedMonthCents = monthSpentCents + monthReservedCents
  const committedMonthUsd = roundUsd2(committedMonthCents / 100)

  const monthCapCents = finiteNullableCapCents(safe.monthCapCents)
  const capUsd = monthCapCents !== null ? roundUsd2(monthCapCents / 100) : null

  let capRatio: number | null = null
  let capStatus: ShellCapStatus = "uncapped"

  if (monthCapCents !== null) {
    if (monthCapCents === 0) {
      capRatio = committedMonthCents > 0 ? 1 : 1
      capStatus = "cap_paused"
    } else {
      capRatio = committedMonthCents / monthCapCents
      if (capRatio >= 1) {
        capStatus = "cap_paused"
      } else if (capRatio >= 0.85) {
        capStatus = "near_cap"
      } else {
        capStatus = "ok"
      }
    }
  }

  const pendingDecisionsCount = finiteNonNegativeInt(safe.pendingDecisionsCount)

  return {
    sevenDayEarnedUsdc,
    sevenDaySpendUsd,
    net7dUsd,
    monthSpentCents,
    monthReservedCents,
    committedMonthCents,
    committedMonthUsd,
    monthCapCents,
    capUsd,
    capRatio,
    capStatus,
    pendingDecisionsCount,
  }
}

function formatUsdMagnitude(absValue: number, compactWhole = false): string {
  const safe = Number.isFinite(absValue) && absValue >= 0 ? absValue : 0
  if (safe >= 100_000) {
    return `$${Math.round(safe / 1_000)}k`
  }
  if (safe >= 10_000) {
    const k = safe / 1_000
    return `$${k.toFixed(1).replace(/\.0$/, "")}k`
  }
  const cents = Math.round(safe * 100)
  if (compactWhole && cents % 100 === 0) {
    return `$${Math.round(cents / 100)}`
  }
  return `$${(cents / 100).toFixed(2)}`
}

/**
 * Formats a signed USD figure (`+$42.10`, `-$3.80`, `$0.00`) with strict `Number.isFinite`
 * protection so `$NaN` or `-$0.00` can never render.
 */
export function formatCompactSignedUsd(raw: unknown): string {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n)) return "$0.00"
  const rounded = roundUsd2(n)
  if (rounded === 0) return "$0.00"
  const sign = rounded > 0 ? "+" : "-"
  return `${sign}${formatUsdMagnitude(Math.abs(rounded), false)}`
}

export function formatUnsignedUsd(raw: unknown, compactWhole = false): string {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return compactWhole ? "$0" : "$0.00"
  return formatUsdMagnitude(roundUsd2(n), compactWhole)
}

/**
 * Formats the monthly spend-vs-cap label for either the desktop rail row or the
 * compact `<768px` mobile top strip.
 *
 * Desktop examples:
 *   - uncapped:   "$3.80 · set cap"
 *   - ok/near:    "$3.80 / $25"
 *   - cap_paused: "Cap paused · $25/$25"
 *
 * Mobile examples (`variant: "mobile"`):
 *   - uncapped:   "$3.80"
 *   - ok/near:    "$3.80/$25"
 *   - cap_paused: "Cap paused"
 */
export function formatSpendVsCapLabel(
  state: Pick<ShellSpendState, "committedMonthUsd" | "capUsd" | "capStatus">,
  variant: "desktop" | "mobile" = "desktop",
): string {
  const spent = formatUnsignedUsd(state.committedMonthUsd, false)

  if (state.capUsd === null || state.capStatus === "uncapped") {
    return variant === "mobile" ? spent : `${spent} · set cap`
  }

  const capLabel = formatUnsignedUsd(state.capUsd, true)

  if (state.capStatus === "cap_paused") {
    const spentCompact = formatUnsignedUsd(state.committedMonthUsd, Number.isInteger(state.committedMonthUsd))
    return variant === "mobile"
      ? `Cap paused · ${spentCompact}/${capLabel}`
      : `Cap paused · ${spentCompact}/${capLabel}`
  }

  return variant === "mobile" ? `${spent}/${capLabel}` : `${spent} / ${capLabel}`
}

/**
 * Parses a raw `/api/pnl` JSON payload safely into `ShellSpendState`, tolerating
 * partial/legacy payloads without throwing or producing `NaN`.
 */
export function parseShellPnlApiPayload(payload: unknown): ShellSpendState {
  if (!payload || typeof payload !== "object") {
    return computeShellSpendState(null)
  }
  const obj = payload as Record<string, unknown>
  const pnl = obj.pnl && typeof obj.pnl === "object" ? (obj.pnl as Record<string, unknown>) : null
  const sevenDay = pnl?.sevenDay && typeof pnl.sevenDay === "object" ? (pnl.sevenDay as Record<string, unknown>) : null
  const spendCap =
    obj.spendCap && typeof obj.spendCap === "object" ? (obj.spendCap as Record<string, unknown>) : null

  return computeShellSpendState({
    sevenDayEarnedUsdc: sevenDay?.earnedUsdc,
    sevenDaySpendUsd: sevenDay?.agentSpendUsd,
    monthSpentCents: spendCap?.monthSpentCents,
    monthReservedCents: spendCap?.monthReservedCents,
    monthCapCents: spendCap?.monthCapCents,
    pendingDecisionsCount: obj.pendingDecisionsCount,
  })
}
