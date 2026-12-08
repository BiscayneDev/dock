"use client"

import Link from "next/link"
import type { VenturePnlWindow } from "@/lib/commerce-rail"

export interface VenturePnlSummaryPayload {
  pnl: {
    sevenDay: VenturePnlWindow
    allTime: VenturePnlWindow
  }
  endpoints: Array<{
    id: string
    slug: string
    title: string
    priceUsdc: number
    callCount: number
    earnedUsdc: number
    buoyListed: boolean
    status: "active" | "paused"
    publicUrl: string
  }>
  commerce: {
    connected: boolean
    workspaceSlug: string
    solanaUsdcAddress: string | null
    baseUsdcAddress: string | null
  }
}

function fmtUsd(value: number, signed = false): string {
  const safe = Number.isFinite(value) ? value : 0
  if (!signed) return `$${Math.max(0, safe).toFixed(2)}`
  const sign = safe > 0 ? "+" : safe < 0 ? "-" : ""
  return `${sign}$${Math.abs(safe).toFixed(2)}`
}

export function VenturePnlStrip({ data }: { data: VenturePnlSummaryPayload | null }) {
  if (!data) return null

  const w = data.pnl.sevenDay
  const activeEndpoints = data.endpoints.filter((e) => e.status === "active").length
  const netPositive = w.netUsd >= 0
  const hasRevenueActivity =
    data.commerce.connected || activeEndpoints > 0 || w.earnedUsdc > 0 || data.pnl.allTime.earnedUsdc > 0

  if (!hasRevenueActivity) {
    return (
      <div
        data-venture-pnl-strip="true"
        className="mt-5 flex flex-col items-start gap-2 rounded-[10px] border px-4 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]">
          <span className="font-mono text-[11px] uppercase tracking-[0.05em]" style={{ color: "#6b6b73" }}>
            Revenue rail
          </span>
          <span style={{ color: "var(--dock-ink-2)" }}>
            Non-custodial USDC settlement via x402 &amp; PayBox
          </span>
        </div>

        <Link
          href="/settings"
          className="font-mono text-[11.5px] underline underline-offset-[3px] hover:text-[var(--dock-ink)] [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:items-center"
          style={{ color: "var(--dock-ink)" }}
        >
          Connect wallet
        </Link>
      </div>
    )
  }

  return (
    <div
      data-venture-pnl-strip="true"
      className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        <span className="font-mono text-[11px] uppercase tracking-[0.05em]" style={{ color: "#6b6b73" }}>
          7d Venture P&amp;L
        </span>
        <span className="font-mono tabular-nums" style={{ color: "var(--dock-ink)" }}>
          {fmtUsd(w.earnedUsdc)} USDC earned
        </span>
        <span style={{ color: "#6b6b73" }}>·</span>
        <span className="font-mono tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
          {fmtUsd(w.agentSpendUsd)} agent spend
        </span>
        <span style={{ color: "#6b6b73" }}>·</span>
        <span
          className="font-mono font-medium tabular-nums"
          style={{ color: netPositive ? "var(--dock-ink)" : "#f0b9b9" }}
        >
          {fmtUsd(w.netUsd, true)} net
        </span>
        {activeEndpoints > 0 && (
          <>
            <span style={{ color: "#6b6b73" }}>·</span>
            <span className="font-mono text-[11.5px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
              {activeEndpoints} x402 {activeEndpoints === 1 ? "endpoint" : "endpoints"}
            </span>
          </>
        )}
      </div>

      <Link
        href={data.commerce.connected ? "/settings?tab=billing" : "/settings"}
        className="font-mono text-[11.5px] underline underline-offset-[3px] hover:text-[var(--dock-ink)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center"
        style={{ color: "var(--dock-ink-2)" }}
      >
        {data.commerce.connected ? "Ledger" : "Connect USDC wallet"}
      </Link>
    </div>
  )
}
