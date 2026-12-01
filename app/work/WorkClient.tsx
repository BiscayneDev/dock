"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import TasksBoard from "@/app/tasks/TasksBoard"
import {
  LaunchCard,
  clearLaunchArrival,
  consumeLaunchArrival,
  type LaunchArrival,
  type WorkspaceReadinessSummary,
} from "@/components/onboarding/LaunchCard"
import { SwarmPanel } from "@/components/work/SwarmPanel"
import { VenturePnlStrip, type VenturePnlSummaryPayload } from "@/components/work/VenturePnlStrip"

interface Task {
  id: string
  title: string
  column: string
}

interface Repo {
  name: string
  description: string | null
  url: string
  updatedAt: string
  latestRun: { status: string; conclusion: string | null; url: string } | null
  openPRs: { number: number; title: string; url: string }[]
}

type WorkTab = "swarms" | "board" | "projects"

const TABS: Array<{ id: WorkTab; label: string }> = [
  { id: "swarms", label: "Swarms" },
  { id: "board", label: "Board" },
  { id: "projects", label: "Projects" },
]

function normalizeWorkTab(raw: string | null): WorkTab {
  if (raw === "board" || raw === "missions") return "board"
  if (raw === "projects") return "projects"
  return "swarms"
}

function relativeTime(dateStr: string): string {
  const ts = Date.parse(dateStr)
  if (Number.isNaN(ts)) return "recently"
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  const hrs = Math.floor(diff / 3_600_000)
  const days = Math.floor(diff / 86_400_000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (hrs < 24) return `${hrs}h ago`
  if (days < 30) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}

function getFormattedDate(): string {
  return new Date().toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  })
}

function ciState(run: Repo["latestRun"]): { label: string; color: string } {
  if (!run) return { label: "Idle", color: "var(--dock-ink-2)" }
  if (run.status === "in_progress" || run.status === "queued") {
    return { label: "Running", color: "var(--dock-ready)" }
  }
  if (run.conclusion === "success") {
    return { label: "Passing", color: "var(--dock-ready)" }
  }
  return { label: "Failing", color: "#f0b9b9" }
}

function hotRiskRepo(repos: Repo[]): Repo | undefined {
  return (
    repos.find((repo) => repo.latestRun && repo.latestRun.status === "completed" && repo.latestRun.conclusion === "failure") ??
    repos.find((repo) => repo.latestRun && repo.latestRun.status !== "in_progress" && repo.latestRun.conclusion !== "success")
  )
}

function WorkInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const activeTab = normalizeWorkTab(searchParams.get("tab"))

  const [tasks, setTasks] = useState<Task[]>([])
  const [repos, setRepos] = useState<Repo[]>([])
  const [loading, setLoading] = useState(true)
  const [arrival, setArrival] = useState<LaunchArrival | null>(null)
  const [readiness, setReadiness] = useState<WorkspaceReadinessSummary | null>(null)
  const [pnlSummary, setPnlSummary] = useState<VenturePnlSummaryPayload | null>(null)
  const swarmComposerRef = useRef<HTMLInputElement | null>(null)

  const setTab = useCallback(
    (next: WorkTab) => {
      const params = new URLSearchParams(searchParams.toString())
      if (next === "swarms") {
        params.delete("tab")
      } else {
        params.set("tab", next)
      }
      const qs = params.toString()
      router.replace(`/work${qs ? `?${qs}` : ""}`, { scroll: false })
    },
    [router, searchParams],
  )

  const focusSwarmComposer = useCallback(() => {
    if (activeTab !== "swarms") setTab("swarms")
    setTimeout(() => {
      const el = swarmComposerRef.current
      if (!el) return
      el.focus()
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" })
    }, 40)
  }, [activeTab, setTab])

  useEffect(() => {
    let cancelled = false
    fetch("/api/workspace", { cache: "no-store" })
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{
              workspaceId?: string
              building?: string
              mainGoal?: string
            }>)
          : null,
      )
      .then((ws) => {
        if (cancelled || !ws?.workspaceId) return
        const next = consumeLaunchArrival(ws.workspaceId, ws.building || ws.mainGoal || "")
        if (next) setArrival(next)
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [])

  const dismissArrival = useCallback(() => {
    setArrival((current) => {
      if (current) clearLaunchArrival(current.workspaceId)
      return null
    })
  }, [])

  const fetchMeta = useCallback(async () => {
    const [taskRes, projRes, readyRes, pnlRes] = await Promise.allSettled([
      fetch("/api/tasks", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
      fetch("/api/projects", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])),
      fetch("/api/connect/readiness", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/pnl", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    ])
    if (taskRes.status === "fulfilled" && Array.isArray(taskRes.value)) {
      setTasks(taskRes.value as Task[])
    }
    if (projRes.status === "fulfilled" && Array.isArray(projRes.value)) {
      setRepos(projRes.value as Repo[])
    }
    if (
      readyRes.status === "fulfilled" &&
      readyRes.value &&
      typeof readyRes.value === "object" &&
      "readyCount" in (readyRes.value as Record<string, unknown>)
    ) {
      setReadiness(readyRes.value as WorkspaceReadinessSummary)
    }
    if (
      pnlRes.status === "fulfilled" &&
      pnlRes.value &&
      typeof pnlRes.value === "object" &&
      "pnl" in (pnlRes.value as Record<string, unknown>)
    ) {
      setPnlSummary(pnlRes.value as VenturePnlSummaryPayload)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    const boot = setTimeout(() => {
      void fetchMeta()
    }, 0)
    const interval = setInterval(() => {
      void fetchMeta()
    }, 30_000)
    return () => {
      clearTimeout(boot)
      clearInterval(interval)
    }
  }, [fetchMeta])

  const openTaskCount = tasks.filter((t) => t.column !== "done").length
  const riskRepo = hotRiskRepo(repos)

  return (
    <div
      className={`relative mx-auto px-5 pb-24 pt-2 lg:px-8 ${
        activeTab === "board" ? "max-w-[1120px]" : "max-w-[860px]"
      }`}
    >
      {/* Top meta row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-[10.5px] tabular-nums"
          style={{
            borderColor: "var(--dock-line)",
            backgroundColor: "var(--dock-panel)",
            color: "var(--dock-ink-2)",
          }}
        >
          <span
            aria-hidden="true"
            className="h-[5px] w-[5px] rounded-full"
            style={{ backgroundColor: "var(--dock-ready)" }}
          />
          {loading
            ? "Syncing workspace"
            : repos.length > 0
              ? `Workspace · ${repos.length} project${repos.length === 1 ? "" : "s"}`
              : "Workspace · Ready"}
        </span>
        <span
          className="font-mono text-[10.5px] uppercase tracking-[0.08em]"
          style={{ color: "#6b6b73" }}
        >
          {getFormattedDate()}
        </span>
      </div>

      {/* Header + View Switcher */}
      <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
            Work
          </h1>
          <p className="mt-1.5 text-[14px]" style={{ color: "var(--dock-ink-2)" }}>
            Direct multi-agent swarms, manage active board work, and inspect repository health.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Work views"
          className="inline-flex self-start rounded-[8px] border p-1"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id
            const badge =
              tab.id === "board" && openTaskCount > 0
                ? openTaskCount
                : tab.id === "projects" && repos.length > 0
                  ? repos.length
                  : null
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(tab.id)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: active ? "var(--dock-selection)" : "transparent",
                  color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
                  fontWeight: active ? 500 : 400,
                }}
              >
                <span>{tab.label}</span>
                {badge !== null && (
                  <span
                    className="font-mono text-[10.5px] tabular-nums"
                    style={{ color: active ? "var(--dock-ink-2)" : "#6b6b73" }}
                  >
                    {badge}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* One-time post-onboarding arrival card */}
      {arrival && (
        <LaunchCard
          goal={arrival.goal}
          onDismiss={dismissArrival}
          onStageSwarm={focusSwarmComposer}
          readiness={readiness}
        />
      )}

      {/* Golden-path setup bar when Inference is not connected yet (external beta invitees) */}
      {!arrival && readiness && !readiness.inference.ready && activeTab === "swarms" && (
        <div
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line-2)",
          }}
        >
          <span className="text-[13.5px]" style={{ color: "var(--dock-ink)" }}>
            Connect Shipyard Inference ({readiness.readyCount}/{readiness.totalCount} workspace links ready) to run live swarms, stage GitHub PRs, and approve from Dinghy.
          </span>
          <Link
            href="/settings"
            className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            Open Connections
          </Link>
        </div>
      )}

      {activeTab === "swarms" && <VenturePnlStrip data={pnlSummary} />}

      {/* Clickable Risk -> War Room banner (only rendered when a repo needs attention) */}
      {riskRepo && activeTab === "swarms" && (
        <Link
          href={`/projects/${encodeURIComponent(riskRepo.name)}`}
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3 transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "rgba(240, 185, 185, 0.26)",
          }}
        >
          <span className="flex items-center gap-2.5 text-[13.5px]">
            <span
              aria-hidden="true"
              className="h-[6px] w-[6px] shrink-0 rounded-full"
              style={{ backgroundColor: "#f0b9b9" }}
            />
            <span className="font-medium" style={{ color: "var(--dock-ink)" }}>
              Pipeline attention: {riskRepo.name}
            </span>
            <span style={{ color: "var(--dock-ink-2)" }}>
              {riskRepo.latestRun?.conclusion === "failure"
                ? "Latest CI run failed"
                : "Needs inspection"}
            </span>
          </span>
          <span
            className="font-mono text-[11px]"
            style={{ color: "var(--dock-ink)" }}
          >
            Open war room -&gt;
          </span>
        </Link>
      )}

      {/* Tab 1: Swarms */}
      {activeTab === "swarms" && (
        <SwarmPanel
          autoProposeLaunch={Boolean(arrival)}
          composerInputRef={swarmComposerRef}
        />
      )}

      {/* Tab 2: Board */}
      {activeTab === "board" && (
        <div className="mt-6">
          <TasksBoard />
        </div>
      )}

      {/* Tab 3: Projects */}
      {activeTab === "projects" && (
        <section aria-label="Projects and CI health" className="mt-6">
          {loading ? (
            <div
              className="rounded-[10px] border p-6 text-[13.5px]"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
                color: "var(--dock-ink-2)",
              }}
            >
              Loading repositories…
            </div>
          ) : repos.length === 0 ? (
            <div
              className="rounded-[10px] border p-6"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
              }}
            >
              <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
                No connected repositories yet
              </p>
              <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
                Connect GitHub in Settings or launch a venture linked to a repository to inspect CI status, open pull requests, and remediation war rooms here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {repos.map((repo) => {
                const ci = ciState(repo.latestRun)
                return (
                  <Link
                    key={repo.name}
                    href={`/projects/${encodeURIComponent(repo.name)}`}
                    className="flex flex-col justify-between rounded-[10px] border p-4 transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
                    style={{
                      backgroundColor: "var(--dock-panel)",
                      borderColor: "var(--dock-line)",
                    }}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="truncate text-[14px] font-medium"
                          style={{ color: "var(--dock-ink)" }}
                        >
                          {repo.name}
                        </span>
                        <span
                          className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px]"
                          style={{ color: ci.color }}
                        >
                          <span
                            aria-hidden="true"
                            className="h-[5px] w-[5px] rounded-full"
                            style={{ backgroundColor: ci.color }}
                          />
                          {ci.label}
                        </span>
                      </div>
                      <p
                        className="mt-1.5 line-clamp-2 text-[12.5px] leading-[1.45]"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        {repo.description || "No repository description"}
                      </p>
                    </div>

                    <div
                      className="mt-4 flex items-center justify-between border-t pt-2.5 font-mono text-[11px] tabular-nums"
                      style={{
                        borderColor: "var(--dock-line)",
                        color: "#6b6b73",
                      }}
                    >
                      <span>
                        {repo.openPRs.length} open PR{repo.openPRs.length === 1 ? "" : "s"}
                      </span>
                      <span>Updated {relativeTime(repo.updatedAt)}</span>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

export default function WorkClient() {
  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-[860px] px-5 pb-24 pt-8 text-[13.5px] lg:px-8"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Loading workspace…
        </div>
      }
    >
      <WorkInner />
    </Suspense>
  )
}
