"use client"

import Link from "next/link"
import { useCallback, useEffect, useState } from "react"
import {
  computeShellSpendState,
  formatCompactSignedUsd,
  formatSpendVsCapLabel,
  formatUnsignedUsd,
  parseShellPnlApiPayload,
  type ShellSpendState,
} from "@/lib/shell-pnl-pure"

const REFRESH_INTERVAL_MS = 45_000

// Shared in-memory cache so DesktopRailPnlMeter, MobileTopStatusStrip, and Sidebar
// share a single background fetch rather than firing duplicate `/api/pnl` requests.
let sharedState: ShellSpendState = computeShellSpendState(null)
let sharedLoaded = false
let inflightPromise: Promise<ShellSpendState> | null = null
const listeners = new Set<(next: ShellSpendState) => void>()

async function fetchShellPnlOnce(): Promise<ShellSpendState> {
  if (inflightPromise) return inflightPromise
  inflightPromise = fetch("/api/pnl", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) throw Error("Spend unavailable")
      const data = (await res.json().catch(() => null)) as unknown
      if (!data || typeof data !== "object" || !("pnl" in data) || !("spendCap" in data)) {
        throw Error("Incomplete spend response")
      }
      const parsed = parseShellPnlApiPayload(data)
      sharedState = parsed
      sharedLoaded = true
      for (const listener of listeners) {
        listener(parsed)
      }
      return parsed
    })
    .catch(() => {
      sharedLoaded = false
      sharedState = computeShellSpendState(null)
      for (const listener of listeners) listener(sharedState)
      return sharedState
    })
    .finally(() => {
      inflightPromise = null
    })
  return inflightPromise
}

export function useShellPnlState(): { state: ShellSpendState; loaded: boolean } {
  const [state, setState] = useState<ShellSpendState>(sharedState)
  const [loaded, setLoaded] = useState<boolean>(sharedLoaded)

  const refresh = useCallback(() => {
    void fetchShellPnlOnce().then((next) => {
      setState(next)
      setLoaded(sharedLoaded)
    })
  }, [])

  useEffect(() => {
    const onUpdate = (next: ShellSpendState) => {
      setState(next)
      setLoaded(sharedLoaded)
    }
    listeners.add(onUpdate)
    refresh()

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refresh()
      }
    }, REFRESH_INTERVAL_MS)

    const onCustomRefresh = () => refresh()
    window.addEventListener("dock:refresh-pnl", onCustomRefresh)
    return () => {
      listeners.delete(onUpdate)
      window.clearInterval(timer)
      window.removeEventListener("dock:refresh-pnl", onCustomRefresh)
    }
  }, [refresh])

  return { state, loaded }
}

export function DesktopRailPnlMeter() {
  const { state, loaded } = useShellPnlState()
  const netLabel = loaded ? formatCompactSignedUsd(state.net7dUsd) : "—"
  const isUncapped = state.capUsd === null || state.capStatus === "uncapped"
  const spendValueLabel = isUncapped
    ? formatUnsignedUsd(state.committedMonthUsd, false)
    : formatSpendVsCapLabel(state, "desktop")
  const isPaused = state.capStatus === "cap_paused"
  const isNegative = state.net7dUsd < 0

  return (
    <Link
      href="/settings"
      data-shell-pnl-meter="desktop"
      className="mb-2 block rounded-[8px] px-2.5 py-1.5 transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
      title={
        isUncapped
          ? "View Venture P&L ledger and set a monthly spend cap in Settings"
          : "View Venture P&L ledger and monthly spend cap in Settings"
      }
    >
      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
        <span style={{ color: "var(--dock-ink-2)" }}>7d P&amp;L</span>
        <span style={{ color: isNegative ? "#f0b9b9" : "var(--dock-ink)" }}>{netLabel}</span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
        <span style={{ color: "var(--dock-ink-2)" }}>Month spend</span>
        <span
          className="truncate"
          style={{ color: isPaused ? "#f0b9b9" : "var(--dock-ink)" }}
        >
          {loaded ? spendValueLabel : "—"}
        </span>
      </div>
    </Link>
  )
}

export function MobileTopStatusStrip() {
  const { state, loaded } = useShellPnlState()
  const netLabel = loaded ? formatCompactSignedUsd(state.net7dUsd) : "—"
  const spendLabel = formatSpendVsCapLabel(state, "mobile")
  const isPaused = state.capStatus === "cap_paused"

  return (
    <div
      data-shell-pnl-meter="mobile"
      className="flex min-h-[40px] w-full items-center justify-between gap-2 border-b px-3.5 md:hidden"
      style={{
        backgroundColor: "#0e0e10",
        borderColor: "var(--dock-line)",
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Link
          href="/work"
          className="dock-wordmark inline-flex min-h-[36px] items-center text-[13px] font-medium"
          style={{ color: "var(--dock-ink)" }}
        >
          <span aria-hidden="true" />
          Dock
        </Link>
        {state.pendingDecisionsCount > 0 && (
          <Link
            href="/inbox"
            className="hidden min-h-[32px] items-center whitespace-nowrap rounded-full min-[370px]:inline-flex border px-2 font-mono text-[10.5px] tabular-nums"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            Inbox · {state.pendingDecisionsCount}
          </Link>
        )}
      </div>

      <Link
        href="/settings"
        className="inline-flex min-h-[36px] flex-wrap items-center justify-end gap-1.5 font-mono text-[10.5px] tabular-nums"
        style={{ color: isPaused ? "#f0b9b9" : "var(--dock-ink-2)" }}
      >
        <span>7d {netLabel}</span>
        <span style={{ color: "#6b6b73" }}>·</span>
        <span>Spend {loaded ? spendLabel : "—"}</span>
      </Link>
    </div>
  )
}
