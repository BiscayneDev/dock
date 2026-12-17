"use client"

import { Suspense, useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import DevicesSection from "@/components/settings/DevicesSection"
import InvitesSection from "@/components/settings/InvitesSection"
import MembersSection from "@/components/settings/MembersSection"
import ConnectDinghyCard from "@/components/settings/ConnectDinghyCard"
import ShipyardConnectCard from "@/components/settings/ShipyardConnectCard"
import GoogleConnectCard from "@/components/settings/GoogleConnectCard"
import GitHubConnectCard from "@/components/settings/GitHubConnectCard"
import PayBoxConnectCard from "@/components/settings/PayBoxConnectCard"
import CommerceConnectCard from "@/components/settings/CommerceConnectCard"
import ListenersPanel from "@/components/settings/ListenersPanel"
import AgentAccessCard from "@/components/settings/AgentAccessCard"

type SettingsTab = "connections" | "billing" | "automation" | "workspace"

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "connections", label: "Connections" },
  { id: "billing", label: "Billing & usage" },
  { id: "automation", label: "Automation" },
  { id: "workspace", label: "Workspace & devices" },
]

function normalizeSettingsTab(raw: string | null): SettingsTab {
  if (raw === "billing" || raw === "costs" || raw === "treasury") return "billing"
  if (raw === "automation" || raw === "schedules") return "automation"
  if (raw === "workspace" || raw === "devices" || raw === "invites") return "workspace"
  return "connections"
}

function safeUsd(centsOrUsd: unknown, fromCents = false): string {
  const n = typeof centsOrUsd === "number" && Number.isFinite(centsOrUsd) ? centsOrUsd : 0
  const dollars = fromCents ? n / 100 : n
  return `$${Math.max(0, dollars).toFixed(2)}`
}

interface AgentItem {
  id: string
  name: string
  isChief?: boolean
  budget?: number
}

interface SwarmBriefSpendItem {
  id: string
  goal: string
  state: string
  spentCents?: number
  budgetCents?: number
}

interface WorkspaceEconomicsView {
  totalTokens: number | null
  cacheReadShare: number | null
  coordinationShare: number | null
  failoverCount: number
  infraRetries: number
  agentFailures: number
  budgetStops: number
}

interface ScheduleItem {
  id: string
  name?: string
  title?: string
  cron?: string
  schedule?: string
  agentKey?: string
  agent?: string
  enabled?: boolean
  lastRunAt?: string | null
  nextRunAt?: string | null
}

interface PnlWindowView {
  earnedUsdc: number
  agentSpendUsd: number
  netUsd: number
  roiMultiple: number | null
  paymentCount: number
  moonpayCommerceUsdc: number
  x402Usdc: number
  solanaUsdc: number
  baseUsdc: number
}

interface VenturePnlApiResponse {
  pnl: {
    sevenDay: PnlWindowView
    allTime: PnlWindowView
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
  recentInflows: Array<{
    id: string
    source: "moonpay_commerce" | "x402"
    network: "solana" | "base"
    amountUsdc: number
    memo: string | null
    occurredAt: string
  }>
}

function signedUsd(raw: unknown): string {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 0
  const prefix = n > 0 ? "+" : n < 0 ? "-" : ""
  return `${prefix}$${Math.abs(n).toFixed(2)}`
}

function BillingAndUsageTab() {
  const [loading, setLoading] = useState(true)
  const [wallet, setWallet] = useState<string | null>(null)
  const [agents, setAgents] = useState<AgentItem[]>([])
  const [briefs, setBriefs] = useState<SwarmBriefSpendItem[]>([])
  const [economics, setEconomics] = useState<WorkspaceEconomicsView | null>(null)
  const [shipyardSpendUsd, setShipyardSpendUsd] = useState<number | null>(null)
  const [venturePnl, setVenturePnl] = useState<VenturePnlApiResponse | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.allSettled([
      fetch("/api/settings/status", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/agents", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
      fetch("/api/swarm", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/costs/shipyard", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/pnl", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    ]).then(([statusRes, agentsRes, swarmRes, syCostRes, pnlRes]) => {
      if (cancelled) return
      if (statusRes.status === "fulfilled" && statusRes.value) {
        if (Array.isArray(statusRes.value)) {
          const pb = statusRes.value.find(
            (x) => x && typeof x === "object" && (x as { id?: string }).id === "paybox",
          ) as { walletAddress?: unknown } | undefined
          if (typeof pb?.walletAddress === "string" && pb.walletAddress.trim()) {
            setWallet(pb.walletAddress.trim())
          }
        } else if (typeof statusRes.value === "object") {
          const w = (statusRes.value as { payboxWallet?: unknown }).payboxWallet
          if (typeof w === "string" && w.trim()) setWallet(w.trim())
        }
      }
      if (agentsRes.status === "fulfilled" && Array.isArray(agentsRes.value)) {
        setAgents(agentsRes.value as AgentItem[])
      }
      if (swarmRes.status === "fulfilled" && swarmRes.value && typeof swarmRes.value === "object") {
        const swarmObj = swarmRes.value as { briefs?: unknown; workspaceEconomics?: unknown }
        if (Array.isArray(swarmObj.briefs)) setBriefs(swarmObj.briefs as SwarmBriefSpendItem[])
        if (swarmObj.workspaceEconomics && typeof swarmObj.workspaceEconomics === "object") {
          setEconomics(swarmObj.workspaceEconomics as WorkspaceEconomicsView)
        }
      }
      if (syCostRes.status === "fulfilled" && syCostRes.value && typeof syCostRes.value === "object") {
        const raw =
          (syCostRes.value as { totalUsd?: unknown; spentUsd?: unknown }).totalUsd ??
          (syCostRes.value as { spentUsd?: unknown }).spentUsd
        if (typeof raw === "number" && Number.isFinite(raw)) {
          setShipyardSpendUsd(raw)
        }
      }
      if (pnlRes.status === "fulfilled" && pnlRes.value && typeof pnlRes.value === "object" && "pnl" in (pnlRes.value as Record<string, unknown>)) {
        setVenturePnl(pnlRes.value as VenturePnlApiResponse)
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const specialists = agents.filter((a) => !a.isChief)
  const monthlyCrewCap = specialists.reduce(
    (sum, a) => sum + (typeof a.budget === "number" && Number.isFinite(a.budget) ? a.budget : 0),
    0,
  )
  const totalSwarmSpentCents = briefs.reduce(
    (sum, b) => sum + (typeof b.spentCents === "number" && Number.isFinite(b.spentCents) ? b.spentCents : 0),
    0,
  )
  const completedSwarms = briefs.filter((b) => b.state === "succeeded").length

  return (
    <div className="space-y-6">
      {/* Closed-Loop Venture P&L: Earned USDC vs. Agent Spend */}
      <section
        className="rounded-[10px] border p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line-2)",
        }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
              Venture P&amp;L — Earned USDC vs. Agent Spend
            </h2>
            <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
              Settled MoonPay Commerce paylinks and x402 seller endpoints minus metered Shipyard Inference spend.
            </p>
          </div>
          {venturePnl && (
            <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
              All-time net: {signedUsd(venturePnl.pnl.allTime.netUsd)}
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              7d Earned (USDC)
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : safeUsd(venturePnl?.pnl.sevenDay.earnedUsdc ?? 0)}
            </div>
            <div className="mt-1 text-[11.5px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
              {loading
                ? "Loading…"
                : `${venturePnl?.pnl.sevenDay.paymentCount ?? 0} settled payment${
                    (venturePnl?.pnl.sevenDay.paymentCount ?? 0) === 1 ? "" : "s"
                  }`}
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              7d Agent Spend
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : safeUsd(venturePnl?.pnl.sevenDay.agentSpendUsd ?? 0)}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              Metered swarm &amp; worker runs
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              7d Net Margin
            </div>
            <div
              className="mt-1.5 font-mono text-[20px] font-medium tabular-nums"
              style={{
                color:
                  (venturePnl?.pnl.sevenDay.netUsd ?? 0) >= 0 ? "var(--dock-ink)" : "#f0b9b9",
              }}
            >
              {loading ? "—" : signedUsd(venturePnl?.pnl.sevenDay.netUsd ?? 0)}
            </div>
            <div className="mt-1 text-[11.5px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
              {venturePnl?.pnl.sevenDay.roiMultiple !== null &&
              venturePnl?.pnl.sevenDay.roiMultiple !== undefined
                ? `${venturePnl.pnl.sevenDay.roiMultiple.toFixed(2)}x return on spend`
                : "Solana + Base USDC"}
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Seller x402 APIs
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : venturePnl?.endpoints.length ?? 0}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              Hosted paid endpoints
            </div>
          </div>
        </div>

        {venturePnl && venturePnl.endpoints.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-[8px] border" style={{ borderColor: "var(--dock-line)" }}>
            <table className="w-full min-w-[540px] text-left text-[12.5px]">
              <thead style={{ backgroundColor: "var(--dock-canvas)", color: "#6b6b73" }}>
                <tr>
                  <th className="px-3.5 py-2 font-mono text-[10.5px] font-normal uppercase">Endpoint</th>
                  <th className="px-3.5 py-2 font-mono text-[10.5px] font-normal uppercase">Price</th>
                  <th className="px-3.5 py-2 font-mono text-[10.5px] font-normal uppercase">Calls</th>
                  <th className="px-3.5 py-2 font-mono text-[10.5px] font-normal uppercase">Earned</th>
                  <th className="px-3.5 py-2 font-mono text-[10.5px] font-normal uppercase">Buoy</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--dock-line)" }}>
                {venturePnl.endpoints.map((ep) => (
                  <tr key={ep.id}>
                    <td className="px-3.5 py-2.5">
                      <div className="font-medium" style={{ color: "var(--dock-ink)" }}>
                        {ep.title}
                      </div>
                      <div className="font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                        {ep.publicUrl}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums" style={{ color: "var(--dock-ink)" }}>
                      ${ep.priceUsdc} USDC
                    </td>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
                      {ep.callCount}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums" style={{ color: "var(--dock-ink)" }}>
                      {safeUsd(ep.earnedUsdc)}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                      {ep.buoyListed ? "Listed" : "Private"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Spend overview */}
      <section
        className="rounded-[10px] border p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
              Metered inference &amp; swarm spend
            </h2>
            <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
              Every agent call meters through Shipyard Inference against explicit per-brief caps.
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[11px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Workspace swarms
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : safeUsd(totalSwarmSpentCents, true)}
            </div>
            <div className="mt-1 text-[12px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
              {loading ? "Loading…" : `${completedSwarms} completed brief${completedSwarms === 1 ? "" : "s"}`}
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[11px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Gateway ledger
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : shipyardSpendUsd !== null ? safeUsd(shipyardSpendUsd, false) : safeUsd(totalSwarmSpentCents, true)}
            </div>
            <div className="mt-1 text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
              Shipyard Inference (`model: auto`)
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[11px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Monthly crew ceiling
            </div>
            <div className="mt-1.5 font-mono text-[20px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading ? "—" : `$${monthlyCrewCap}/mo`}
            </div>
            <div className="mt-1 text-[12px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
              Across {specialists.length} specialist{specialists.length === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      </section>

      {/* Run economics & liveness (Phase 4 / WS6) */}
      <section
        className="rounded-[10px] border p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        <div>
          <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
            Run economics &amp; fleet reliability
          </h2>
          <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            Measured token breakdown, Jev coordination overhead, cache-read share, and infra-vs-agent failure classification.
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Measured tokens
            </div>
            <div className="mt-1.5 font-mono text-[18px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading
                ? "—"
                : economics?.totalTokens !== null && economics?.totalTokens !== undefined
                  ? economics.totalTokens.toLocaleString()
                  : "0"}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              Recent swarm calls
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Cache-read share
            </div>
            <div className="mt-1.5 font-mono text-[18px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading
                ? "—"
                : economics?.cacheReadShare !== null && economics?.cacheReadShare !== undefined
                  ? `${Math.round(economics.cacheReadShare * 100)}%`
                  : "—"}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              {economics?.cacheReadShare !== null && economics?.cacheReadShare !== undefined
                ? "Cached prompt reads"
                : "Reported on cache hits"}
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Coordination tax
            </div>
            <div className="mt-1.5 font-mono text-[18px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading
                ? "—"
                : economics?.coordinationShare !== null && economics?.coordinationShare !== undefined
                  ? `${Math.round(economics.coordinationShare * 100)}%`
                  : "—"}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              Jev routing + Chief synthesis
            </div>
          </div>

          <div
            className="rounded-[8px] border p-3.5"
            style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
          >
            <div className="font-mono text-[10.5px] uppercase tracking-[0.04em]" style={{ color: "#6b6b73" }}>
              Retry &amp; cap hygiene
            </div>
            <div className="mt-1.5 font-mono text-[18px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
              {loading
                ? "—"
                : `${(economics?.infraRetries ?? 0) + (economics?.failoverCount ?? 0)} / ${economics?.agentFailures ?? 0}`}
            </div>
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--dock-ink-2)" }}>
              Infra heals / agent halts
            </div>
          </div>
        </div>
      </section>

      {/* Per-agent caps handoff (single canonical home on /agents) */}
      <section
        className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
            Agent monthly caps
          </h2>
          <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            Edit individual monthly spend ceilings, roles, and personas directly on your Agents roster.
          </p>
        </div>
        <Link
          href="/agents"
          className="inline-flex min-h-[36px] shrink-0 items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          Manage on Agents -&gt;
        </Link>
      </section>

      {/* Wallet & USDC rail status */}
      <section
        className="rounded-[10px] border p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
          Wallet &amp; USDC payment rail
        </h2>
        <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
          Use PayBox for agent second opinions and MoonPay Commerce for customer payment links.
        </p>
        <div
          className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-3.5 py-3 font-mono text-[12px]"
          style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
        >
          <span className="inline-flex items-center gap-2" style={{ color: "var(--dock-ink)" }}>
            <span
              aria-hidden="true"
              className="h-[6px] w-[6px] rounded-full"
              style={{ backgroundColor: wallet ? "var(--dock-ready)" : "#6b6b73" }}
            />
            {wallet ? wallet : "No wallet linked yet"}
          </span>
          <span style={{ color: "#6b6b73" }}>Solana USDC · Base USDC</span>
        </div>
      </section>
    </div>
  )
}

function AutomationTab() {
  const [schedules, setSchedules] = useState<ScheduleItem[] | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch("/api/schedules", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return
        const list = Array.isArray(data)
          ? data
          : Array.isArray((data as { schedules?: unknown } | null)?.schedules)
            ? ((data as { schedules: ScheduleItem[] }).schedules)
            : []
        setSchedules(list as ScheduleItem[])
      })
      .catch(() => {
        if (!cancelled) setSchedules([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="space-y-8">
      <ListenersPanel />

      <section className="space-y-3">
        <div>
          <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
            Scheduled runs
          </h2>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            Recurring briefs and automated checks assigned to your crew.
          </p>
        </div>

        <div
          className="overflow-hidden rounded-[10px] border"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          {schedules === null ? (
            <div className="p-5 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
              Loading schedules…
            </div>
          ) : schedules.length === 0 ? (
            <div className="p-5 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
              No recurring schedules configured yet. Ask your Chief of Staff in{" "}
              <Link href="/assistant" className="underline underline-offset-4" style={{ color: "var(--dock-ink)" }}>
                Chief
              </Link>{" "}
              to schedule a recurring brief.
            </div>
          ) : (
            <ul className="divide-y" style={{ borderColor: "var(--dock-line)" }}>
              {schedules.map((job) => {
                const label = job.name || job.title || "Scheduled run"
                const expr = job.schedule || job.cron || " recurring"
                const enabled = job.enabled !== false
                return (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                    style={{ borderColor: "var(--dock-line)" }}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
                        {label}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                        {expr}
                        {job.agentKey || job.agent ? ` · ${job.agentKey ?? job.agent}` : ""}
                      </p>
                    </div>
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px]"
                      style={{
                        borderColor: "var(--dock-line-2)",
                        color: enabled ? "var(--dock-ink)" : "#6b6b73",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-[5px] w-[5px] rounded-full"
                        style={{ backgroundColor: enabled ? "var(--dock-ready)" : "#6b6b73" }}
                      />
                      {enabled ? "Active" : "Paused"}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}

function SettingsInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const activeTab = normalizeSettingsTab(searchParams.get("tab"))

  const setTab = useCallback(
    (next: SettingsTab) => {
      const params = new URLSearchParams(searchParams.toString())
      if (next === "connections") {
        params.delete("tab")
      } else {
        params.set("tab", next)
      }
      const qs = params.toString()
      router.replace(`/settings${qs ? `?${qs}` : ""}`, { scroll: false })
    },
    [router, searchParams],
  )

  return (
    <div className="mx-auto max-w-[780px] space-y-6 px-5 pb-24 pt-2 lg:px-8">
      <div>
        <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
          Settings
        </h1>
        <p className="mt-1.5 text-[14px]" style={{ color: "var(--dock-ink-2)" }}>
          Manage your apps, automation and workspace access.
        </p>
      </div>

      {/* 4-Tab Bar */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap gap-1 rounded-[8px] border p-1"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line)",
        }}
      >
        {SETTINGS_TABS.map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(tab.id)}
              className="inline-flex min-h-[34px] items-center rounded-[6px] px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                backgroundColor: active ? "var(--dock-selection)" : "transparent",
                color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
                fontWeight: active ? 500 : 400,
              }}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {activeTab === "connections" && (
        <div className="space-y-8 pt-1">
          <section aria-label="Workspace apps">
            <h2 className="mb-3 text-sm font-medium">Workspace apps</h2>
            <div className="divide-y divide-[var(--dock-line)] overflow-hidden rounded-2xl border border-[var(--dock-line)] bg-[var(--dock-panel)]">
              <GoogleConnectCard />
              <GitHubConnectCard />
              <ConnectDinghyCard />
              <ShipyardConnectCard />
            </div>
          </section>
          <section aria-label="Payments">
            <h2 className="mb-3 text-sm font-medium">Payments</h2>
            <div className="divide-y divide-[var(--dock-line)] overflow-hidden rounded-2xl border border-[var(--dock-line)] bg-[var(--dock-panel)]">
              <PayBoxConnectCard />
              <CommerceConnectCard />
            </div>
          </section>
          <AgentAccessCard />
        </div>
      )}

      {activeTab === "billing" && (
        <div className="pt-1">
          <BillingAndUsageTab />
        </div>
      )}

      {activeTab === "automation" && (
        <div className="pt-1">
          <AutomationTab />
        </div>
      )}

      {activeTab === "workspace" && (
        <div className="space-y-8 pt-1">
          <MembersSection />
          <InvitesSection />
          <DevicesSection />
          <section
            className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border p-5"
            style={{
              backgroundColor: "var(--dock-panel)",
              borderColor: "var(--dock-line)",
            }}
          >
            <div>
              <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
                Ventures
              </h2>
              <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
                Configure an additional venture brief without affecting existing workspace runs.
              </p>
            </div>
            <Link
              href="/onboarding?mode=venture"
              className="inline-flex min-h-[36px] items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                borderColor: "var(--dock-line-2)",
                color: "var(--dock-ink)",
              }}
            >
              New venture brief -&gt;
            </Link>
          </section>
        </div>
      )}
    </div>
  )
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-[780px] px-5 pb-24 pt-8 text-[13.5px] lg:px-8"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Loading settings…
        </div>
      }
    >
      <SettingsInner />
    </Suspense>
  )
}
