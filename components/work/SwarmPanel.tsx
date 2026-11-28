"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react"
import Link from "next/link"

// ── /api/swarm HTTP contract ──────────────────────────────────────────────────

export interface SwarmToolStep {
  tool: string
  label: string
  createdAt: string
}

export interface SwarmRunView {
  id: string
  agentKey: string
  agentName: string
  status: "queued" | "leased" | "running" | "awaiting_approval" | "succeeded" | "failed" | "cancelled"
  budgetCents: number
  spentCents: number
  output: string | null
  error: string | null
  servedModel: string | null
  latestTool: SwarmToolStep | null
  toolSteps: SwarmToolStep[]
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface SwarmBriefView {
  id: string
  projectId: string | null
  projectName: string | null
  conversationId: string | null
  goal: string
  context: string
  deliverables: string[]
  assignments: Array<{ agentKey: string; agentName: string; prompt: string; skills: string[] }>
  budgetCents: number
  spentCents: number
  riskFlags: string[]
  state: "proposed" | "approved" | "running" | "succeeded" | "failed" | "cancelled"
  outputSummary: string
  error: string | null
  createdAt: string
  decidedAt: string | null
  finishedAt: string | null
  runs: SwarmRunView[]
}

export interface SwarmGetResponse {
  workspaceId: string
  chiefName: string | null
  briefs: SwarmBriefView[]
}

interface SwarmProposeResponse {
  ok: boolean
  created: boolean
  brief: SwarmBriefView | null
  error?: string
}

interface SwarmComposeResponse {
  ok: boolean
  created: boolean
  brief: SwarmBriefView
  error?: string
}

interface SwarmWorkResponse {
  ok: boolean
  worked: number
  outcomes: Array<{ runId: string; outcome: string }>
  error?: string
}

export interface SwarmPanelProps {
  autoProposeLaunch?: boolean
  composerInputRef?: RefObject<HTMLInputElement | null>
}

// ── Pure helpers ──────────────────────────────────────────────────────────────

function formatDollars(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, cents) : 0
  return `$${(safe / 100).toFixed(2)}`
}

function getMonogram(agentName: string, agentKey: string): string {
  const source = (agentName || agentKey || "AG").trim()
  const words = source.split(/[\s_-]+/).filter(Boolean)
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase()
  }
  const clean = source.replace(/[^a-zA-Z0-9]/g, "")
  return (clean.slice(0, 2) || "AG").toUpperCase()
}

function cleanAssignmentPreview(prompt: string, deliverableFallback?: string): string {
  const collapsed = prompt.replace(/\s+/g, " ").trim()
  if (collapsed.length > 0) return collapsed
  const fallback = (deliverableFallback ?? "").replace(/\s+/g, " ").trim()
  return fallback || "Scoped specialist deliverable queued on approval."
}

function runStatusLabel(status: SwarmRunView["status"]): string {
  switch (status) {
    case "leased":
    case "running":
      return "Running"
    case "queued":
      return "Queued"
    case "awaiting_approval":
      return "Needs approval"
    case "succeeded":
      return "Done"
    case "failed":
      return "Failed"
    case "cancelled":
      return "Cancelled"
  }
}

function briefPillStateLabel(state: SwarmBriefView["state"]): string {
  switch (state) {
    case "proposed":
      return "proposed"
    case "approved":
    case "running":
      return "running"
    case "succeeded":
      return "done"
    case "failed":
      return "failed"
    case "cancelled":
      return "cancelled"
  }
}

// ── Inline status icons (crisp SVG, zero decorative pictographs) ──────────────

function CheckIcon({ ready = true }: { ready?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke={ready ? "var(--dock-ready)" : "currentColor"}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.75 7.25L5.75 10.25L11.25 4" />
    </svg>
  )
}

function AlertIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke="#f0b9b9"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="7" cy="7" r="5.5" />
      <path d="M7 4.4V7.4" />
      <circle cx="7" cy="9.6" r="0.5" fill="#f0b9b9" stroke="none" />
    </svg>
  )
}

function SpinnerRing() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border motion-reduce:animate-none"
      style={{
        borderColor: "var(--dock-line-2)",
        borderTopColor: "var(--dock-ink)",
      }}
    />
  )
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${
        expanded ? "rotate-180" : ""
      }`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.5 5.25L7 8.75L10.5 5.25" />
    </svg>
  )
}

function RunStatusIndicator({ status }: { status: SwarmRunView["status"] }) {
  if (status === "succeeded") return <CheckIcon />
  if (status === "failed" || status === "cancelled") return <AlertIcon />
  return <SpinnerRing />
}

// ── SwarmPanel component ──────────────────────────────────────────────────────

export function SwarmPanel({ autoProposeLaunch = false, composerInputRef }: SwarmPanelProps) {
  const internalInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = composerInputRef ?? internalInputRef

  const [briefs, setBriefs] = useState<SwarmBriefView[]>([])
  const [chiefName, setChiefName] = useState<string | null>(null)
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(null)
  const [initialLoading, setInitialLoading] = useState(true)

  const [goalInput, setGoalInput] = useState("")
  const [composing, setComposing] = useState(false)
  const [composeError, setComposeError] = useState<string | null>(null)

  const [approvingBriefId, setApprovingBriefId] = useState<string | null>(null)
  const [cancellingBriefId, setCancellingBriefId] = useState<string | null>(null)
  const [workingBriefId, setWorkingBriefId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({})

  const fetchSeqRef = useRef(0)
  const proposeAttemptedRef = useRef(false)
  const agentsSeededPromiseRef = useRef<Promise<unknown> | null>(null)

  const refreshSwarm = useCallback(async (): Promise<SwarmGetResponse | null> => {
    const seq = ++fetchSeqRef.current
    try {
      const res = await fetch("/api/swarm", { cache: "no-store" })
      if (!res.ok) return null
      const data = (await res.json()) as SwarmGetResponse
      if (seq === fetchSeqRef.current) {
        setChiefName(typeof data.chiefName === "string" ? data.chiefName : null)
        setBriefs(Array.isArray(data.briefs) ? data.briefs : [])
      }
      return data
    } catch {
      return null
    }
  }, [])

  const tryAutoProposeLaunch = useCallback(async () => {
    if (proposeAttemptedRef.current) return
    proposeAttemptedRef.current = true
    try {
      if (agentsSeededPromiseRef.current) {
        await agentsSeededPromiseRef.current
      }
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "propose-launch" }),
      })
      if (!res.ok) return
      const payload = (await res.json()) as SwarmProposeResponse
      if (payload.brief) {
        const proposed = payload.brief
        setBriefs((prev) => {
          const filtered = prev.filter((item) => item.id !== proposed.id)
          return [proposed, ...filtered]
        })
        setSelectedBriefId(proposed.id)
      }
    } catch {
      // Non-fatal on mount; manual staging remains available.
    }
  }, [])

  // Initial mount: ensure default specialists once, load /api/swarm, and stage launch brief if 0 briefs exist.
  useEffect(() => {
    let cancelled = false

    const bootTimer = window.setTimeout(() => {
      void (async () => {
        if (!agentsSeededPromiseRef.current) {
          agentsSeededPromiseRef.current = fetch("/api/agents", { cache: "no-store" }).catch(() => null)
        }
        const initial = await refreshSwarm()
        if (cancelled) return

        const loadedBriefs = initial?.briefs ?? []
        if (initial && loadedBriefs.length === 0) {
          await tryAutoProposeLaunch()
        }
        if (!cancelled) {
          setInitialLoading(false)
        }
      })()
    }, 0)

    return () => {
      cancelled = true
      window.clearTimeout(bootTimer)
    }
  }, [refreshSwarm, tryAutoProposeLaunch])

  // Secondary check if `autoProposeLaunch` turns true after workspace arrival resolves while briefs are still empty.
  useEffect(() => {
    if (!autoProposeLaunch || initialLoading || briefs.length > 0 || proposeAttemptedRef.current) {
      return
    }
    const timer = window.setTimeout(() => {
      void tryAutoProposeLaunch()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [autoProposeLaunch, initialLoading, briefs.length, tryAutoProposeLaunch])

  const visibleBriefs = briefs.filter((b) => b.state !== "cancelled")
  const activeBrief =
    (selectedBriefId ? visibleBriefs.find((b) => b.id === selectedBriefId) : undefined) ??
    visibleBriefs[0] ??
    null

  const shouldPoll =
    workingBriefId !== null ||
    activeBrief?.state === "approved" ||
    activeBrief?.state === "running"

  useEffect(() => {
    if (!shouldPoll) return
    const interval = window.setInterval(() => {
      void refreshSwarm()
    }, 2000)
    return () => window.clearInterval(interval)
  }, [shouldPoll, refreshSwarm])

  const handleCompose = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const goal = goalInput.trim()
    if (!goal || composing) return

    setComposing(true)
    setComposeError(null)
    setActionError(null)

    try {
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compose", goal }),
      })
      const data = (await res.json().catch(() => ({}))) as Partial<SwarmComposeResponse>
      if (!res.ok || !data.brief) {
        setComposeError(data.error ?? "Could not stage swarm brief.")
        return
      }
      const created = data.brief
      setGoalInput("")
      setBriefs((prev) => [created, ...prev.filter((b) => b.id !== created.id)])
      setSelectedBriefId(created.id)
    } catch {
      setComposeError("Could not reach the server to stage a swarm brief.")
    } finally {
      setComposing(false)
    }
  }

  const handleApproveAndRun = async (brief: SwarmBriefView) => {
    if (approvingBriefId || workingBriefId || cancellingBriefId) return
    setActionError(null)
    setApprovingBriefId(brief.id)

    try {
      const approveRes = await fetch(`/api/briefs/${encodeURIComponent(brief.id)}/approve`, {
        method: "POST",
      })
      if (!approveRes.ok) {
        const errData = (await approveRes.json().catch(() => ({}))) as { error?: string }
        setActionError(errData.error ?? "Could not approve the swarm brief.")
        setApprovingBriefId(null)
        return
      }
    } catch {
      setActionError("Could not reach the server to approve the swarm brief.")
      setApprovingBriefId(null)
      return
    }

    // Flip immediately to running view, refresh /api/swarm, and trigger parallel execution.
    setBriefs((prev) =>
      prev.map((item) =>
        item.id === brief.id && item.state === "proposed" ? { ...item, state: "approved" } : item,
      ),
    )
    setApprovingBriefId(null)
    setWorkingBriefId(brief.id)

    await refreshSwarm()

    try {
      const workRes = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "work-brief", briefId: brief.id }),
      })
      if (!workRes.ok) {
        const errData = (await workRes.json().catch(() => ({}))) as Partial<SwarmWorkResponse>
        setActionError(errData.error ?? "One or more specialists reported an execution error.")
      }
    } catch {
      setActionError("Connection interrupted while running specialists. Syncing latest status.")
    } finally {
      await refreshSwarm()
      setWorkingBriefId((current) => (current === brief.id ? null : current))
    }
  }

  const handleDismissBrief = async (brief: SwarmBriefView) => {
    if (approvingBriefId || cancellingBriefId || workingBriefId === brief.id) return
    setActionError(null)
    setCancellingBriefId(brief.id)

    try {
      const res = await fetch(`/api/briefs/${encodeURIComponent(brief.id)}/cancel`, {
        method: "POST",
      })
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string }
        setActionError(errData.error ?? "Could not dismiss the brief.")
        return
      }
      setBriefs((prev) =>
        prev.map((item) => (item.id === brief.id ? { ...item, state: "cancelled" } : item)),
      )
      await refreshSwarm()
    } catch {
      setActionError("Could not reach the server to dismiss the brief.")
    } finally {
      setCancellingBriefId(null)
    }
  }

  const focusComposer = () => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" })
  }

  const toggleRunDeliverable = (briefId: string, runId: string) => {
    const key = `${briefId}:${runId}`
    setExpandedRuns((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const chiefDisplayName = chiefName?.trim() || "Chief of Staff"

  return (
    <section
      id="swarm-panel"
      aria-label="Agent swarm"
      data-swarm-panel="true"
      className="mt-8 space-y-3"
    >
      {/* Top inline Swarm Composer bar */}
      <div
        className="rounded-[10px] border p-4"
        style={{
          backgroundColor: "var(--dock-panel)",
          borderColor: "var(--dock-line-2)",
          color: "var(--dock-ink)",
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <span
            className="font-mono text-[11px] tracking-[0.04em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            swarm / dispatch
          </span>
          <Link
            href="/agents"
            className="inline-flex min-h-[28px] items-center rounded-[6px] px-1.5 font-mono text-[11px] transition-colors hover:text-[var(--dock-ink)] hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Manage crew
          </Link>
        </div>

        <form
          onSubmit={handleCompose}
          className="mt-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <input
            ref={inputRef}
            type="text"
            value={goalInput}
            onChange={(event) => {
              setGoalInput(event.target.value)
              if (composeError) setComposeError(null)
            }}
            placeholder="Describe an objective in one sentence to stage a 4-agent swarm brief…"
            maxLength={280}
            aria-label="Describe an objective in one sentence to stage a 4-agent swarm brief"
            className="min-h-[36px] min-w-0 flex-1 rounded-[8px] border px-3 py-1.5 text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              backgroundColor: "var(--dock-canvas)",
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          />
          <button
            type="submit"
            disabled={!goalInput.trim() || composing}
            className="dock-action shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          >
            {composing ? "Staging…" : "Stage brief"}
          </button>
        </form>

        {composeError && (
          <p
            role="alert"
            className="mt-2.5 text-[13px] [overflow-wrap:anywhere]"
            style={{ color: "#f0b9b9" }}
          >
            {composeError}
          </p>
        )}
      </div>

      {/* Initial loading status when checking/staging workspace brief */}
      {initialLoading && visibleBriefs.length === 0 && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-[10px] border px-4 py-3 font-mono text-[11px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
            color: "var(--dock-ink-2)",
          }}
        >
          <SpinnerRing />
          <span>Syncing swarm brief…</span>
        </div>
      )}

      {/* Compact switcher pills when multiple recent briefs exist */}
      {visibleBriefs.length > 1 && (
        <div
          role="tablist"
          aria-label="Recent swarm briefs"
          className="flex flex-wrap items-center gap-1.5"
        >
          {visibleBriefs.slice(0, 6).map((item) => {
            const selected = activeBrief?.id === item.id
            const isRunning = item.state === "approved" || item.state === "running"
            const isSucceeded = item.state === "succeeded"
            const isFailed = item.state === "failed"
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setSelectedBriefId(item.id)
                  setActionError(null)
                }}
                className="inline-flex min-h-[32px] max-w-full items-center gap-2 rounded-[8px] border px-2.5 py-1 text-left text-[12px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: selected ? "var(--dock-panel)" : "var(--dock-canvas)",
                  borderColor: selected ? "var(--dock-line-2)" : "var(--dock-line)",
                  color: selected ? "var(--dock-ink)" : "var(--dock-ink-2)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-[5px] w-[5px] shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      isRunning || isSucceeded
                        ? "var(--dock-ready)"
                        : isFailed
                          ? "#f0b9b9"
                          : "#6b6b73",
                  }}
                />
                <span className="max-w-[200px] truncate">{item.goal}</span>
                <span
                  className="shrink-0 font-mono text-[10.5px]"
                  style={{ color: "#6b6b73" }}
                >
                  {briefPillStateLabel(item.state)}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {/* Active Swarm Brief Card */}
      {activeBrief && (
        <article
          aria-label="Active swarm brief"
          className="rounded-[10px] border"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          {/* 1. PROPOSED STATE */}
          {activeBrief.state === "proposed" && (
            <>
              <header
                className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 font-mono text-[11px] tabular-nums"
                style={{
                  borderColor: "var(--dock-line)",
                  color: "var(--dock-ink-2)",
                }}
              >
                <span>proposed swarm brief</span>
                <span
                  className="inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] tabular-nums"
                  style={{
                    borderColor: "var(--dock-line-2)",
                    color: "var(--dock-ink)",
                  }}
                >
                  {formatDollars(activeBrief.spentCents)} / {formatDollars(activeBrief.budgetCents)} cap
                </span>
              </header>

              <div className="p-5">
                <h2
                  className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] [overflow-wrap:anywhere]"
                  style={{ color: "var(--dock-ink)" }}
                >
                  {activeBrief.goal}
                </h2>

                {activeBrief.assignments.length > 0 && (
                  <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {activeBrief.assignments.map((assignment, index) => (
                      <div
                        key={`${assignment.agentKey}-${index}`}
                        className="rounded-[8px] border p-3"
                        style={{
                          backgroundColor: "var(--dock-canvas)",
                          borderColor: "var(--dock-line)",
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border font-mono text-[10.5px] font-medium"
                            style={{
                              borderColor: "var(--dock-line-2)",
                              color: "var(--dock-ink)",
                            }}
                          >
                            {getMonogram(assignment.agentName, assignment.agentKey)}
                          </span>
                          <span
                            className="min-w-0 truncate text-[13.5px] font-medium"
                            style={{ color: "var(--dock-ink)" }}
                          >
                            {assignment.agentName}
                          </span>
                          <span
                            className="ml-auto shrink-0 font-mono text-[11px]"
                            style={{ color: "#6b6b73" }}
                          >
                            Queued on approval
                          </span>
                        </div>
                        <p
                          className="mt-2 line-clamp-2 text-[13px] leading-[1.45] [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          {cleanAssignmentPreview(
                            assignment.prompt,
                            activeBrief.deliverables[index],
                          )}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {activeBrief.riskFlags.length > 0 && (
                  <div
                    className="mt-3 rounded-[8px] border px-3 py-2 text-[12.5px] [overflow-wrap:anywhere]"
                    style={{
                      borderColor: "var(--dock-line-2)",
                      color: "var(--dock-ink-2)",
                    }}
                  >
                    <strong
                      className="font-medium"
                      style={{ color: "var(--dock-ink)" }}
                    >
                      Risk flags:{" "}
                    </strong>
                    {activeBrief.riskFlags.join(" · ")}
                  </div>
                )}

                {actionError && (
                  <p
                    role="alert"
                    className="mt-3 text-[13px] [overflow-wrap:anywhere]"
                    style={{ color: "#f0b9b9" }}
                  >
                    {actionError}
                  </p>
                )}

                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleApproveAndRun(activeBrief)}
                    disabled={
                      approvingBriefId !== null ||
                      workingBriefId !== null ||
                      cancellingBriefId !== null
                    }
                    className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    {approvingBriefId === activeBrief.id
                      ? "Approving…"
                      : `Approve & run ${activeBrief.assignments.length || 4}-agent swarm`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDismissBrief(activeBrief)}
                    disabled={
                      approvingBriefId !== null ||
                      cancellingBriefId !== null ||
                      workingBriefId === activeBrief.id
                    }
                    className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                    style={{
                      borderColor: "var(--dock-line-2)",
                      color: "var(--dock-ink-2)",
                    }}
                  >
                    {cancellingBriefId === activeBrief.id ? "Dismissing…" : "Dismiss brief"}
                  </button>
                </div>
              </div>
            </>
          )}

          {/* 2. APPROVED / RUNNING STATE */}
          {(activeBrief.state === "approved" || activeBrief.state === "running") && (() => {
            const liveRuns: Array<{
              key: string
              agentName: string
              agentKey: string
              status: SwarmRunView["status"]
              servedModel: string | null
              latestStepLabel: string
            }> =
              activeBrief.runs.length > 0
                ? activeBrief.runs.map((run) => ({
                    key: run.id,
                    agentName: run.agentName,
                    agentKey: run.agentKey,
                    status: run.status,
                    servedModel: run.servedModel,
                    latestStepLabel:
                      run.latestTool?.label ??
                      (run.status === "succeeded"
                        ? "Deliverable ready"
                        : run.status === "failed"
                          ? run.error || "Run failed"
                          : "Starting run…"),
                  }))
                : activeBrief.assignments.map((assignment, idx) => ({
                    key: `${assignment.agentKey}-${idx}`,
                    agentName: assignment.agentName,
                    agentKey: assignment.agentKey,
                    status: "queued" as const,
                    servedModel: null,
                    latestStepLabel: "Starting run…",
                  }))

            const totalCount = liveRuns.length || 4
            const doneCount = liveRuns.filter((r) => r.status === "succeeded").length

            return (
              <>
                <header
                  className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 font-mono text-[11px] tabular-nums"
                  style={{
                    borderColor: "var(--dock-line)",
                    color: "var(--dock-ink)",
                  }}
                >
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="h-[6px] w-[6px] shrink-0 rounded-full"
                      style={{ backgroundColor: "var(--dock-ready)" }}
                    />
                    <span>
                      Swarm running · {doneCount}/{totalCount} specialists
                    </span>
                  </span>
                  <span style={{ color: "var(--dock-ink-2)" }}>
                    {formatDollars(activeBrief.spentCents)} /{" "}
                    {formatDollars(activeBrief.budgetCents)}
                  </span>
                </header>

                <div className="p-5">
                  <h2
                    className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] [overflow-wrap:anywhere]"
                    style={{ color: "var(--dock-ink)" }}
                  >
                    {activeBrief.goal}
                  </h2>

                  <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {liveRuns.map((run) => (
                      <div
                        key={run.key}
                        className="rounded-[8px] border p-3"
                        style={{
                          backgroundColor: "var(--dock-canvas)",
                          borderColor: "var(--dock-line)",
                        }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <RunStatusIndicator status={run.status} />
                          <span
                            className="min-w-0 truncate text-[13.5px] font-medium"
                            style={{ color: "var(--dock-ink)" }}
                          >
                            {run.agentName}
                          </span>
                          <span
                            className="ml-auto shrink-0 font-mono text-[11px]"
                            style={{
                              color:
                                run.status === "failed"
                                  ? "#f0b9b9"
                                  : "var(--dock-ink-2)",
                            }}
                          >
                            {runStatusLabel(run.status)}
                          </span>
                        </div>

                        {run.servedModel && (
                          <div className="mt-1.5">
                            <span
                              className="inline-block max-w-full truncate rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px]"
                              style={{
                                borderColor: "var(--dock-line)",
                                color: "#6b6b73",
                              }}
                            >
                              {run.servedModel}
                            </span>
                          </div>
                        )}

                        <p
                          className="mt-2 truncate font-mono text-[11px] leading-[1.5]"
                          style={{ color: "var(--dock-ink-2)" }}
                          title={run.latestStepLabel}
                        >
                          {run.latestStepLabel}
                        </p>
                      </div>
                    ))}
                  </div>

                  {actionError && (
                    <p
                      role="alert"
                      className="mt-3 text-[13px] [overflow-wrap:anywhere]"
                      style={{ color: "#f0b9b9" }}
                    >
                      {actionError}
                    </p>
                  )}
                </div>
              </>
            )
          })()}

          {/* 3. SUCCEEDED / FAILED STATE */}
          {(activeBrief.state === "succeeded" || activeBrief.state === "failed") && (() => {
            const succeededCount = activeBrief.runs.filter(
              (r) => r.status === "succeeded",
            ).length
            const totalRuns = activeBrief.runs.length
            const isFailed = activeBrief.state === "failed"

            return (
              <>
                <header
                  className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 font-mono text-[11px] tabular-nums"
                  style={{
                    borderColor: "var(--dock-line)",
                    color: "var(--dock-ink)",
                  }}
                >
                  <span className="inline-flex items-center gap-2">
                    {isFailed ? (
                      <AlertIcon />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="h-[6px] w-[6px] shrink-0 rounded-full"
                        style={{ backgroundColor: "var(--dock-ready)" }}
                      />
                    )}
                    <span>
                      Swarm complete · {succeededCount}/{totalRuns} succeeded
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span
                      className="inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] tabular-nums"
                      style={{
                        borderColor: "var(--dock-line-2)",
                        color: "var(--dock-ink)",
                      }}
                    >
                      {formatDollars(activeBrief.spentCents)} / {formatDollars(activeBrief.budgetCents)} cap
                    </span>
                    {isFailed && (
                      <span
                        className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10.5px]"
                        style={{
                          borderColor: "rgba(240, 185, 185, 0.35)",
                          color: "#f0b9b9",
                        }}
                      >
                        Needs attention
                      </span>
                    )}
                  </span>
                </header>
                {activeBrief.budgetCents > 0 && (
                  <div
                    aria-label="Swarm spend meter"
                    className="h-[2px] w-full overflow-hidden"
                    style={{ backgroundColor: "var(--dock-line)" }}
                  >
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${Math.min(100, Math.max(2, Math.round((activeBrief.spentCents / activeBrief.budgetCents) * 100)))}%`,
                        backgroundColor: isFailed ? "#f0b9b9" : "var(--dock-ready)",
                      }}
                    />
                  </div>
                )}

                <div className="p-5">
                  <h2
                    className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] [overflow-wrap:anywhere]"
                    style={{ color: "var(--dock-ink)" }}
                  >
                    {activeBrief.goal}
                  </h2>

                  {activeBrief.error && (
                    <p
                      role="alert"
                      className="mt-3 rounded-[8px] border px-3.5 py-2.5 text-[13px] [overflow-wrap:anywhere]"
                      style={{
                        borderColor: "rgba(240, 185, 185, 0.28)",
                        color: "#f0b9b9",
                      }}
                    >
                      {activeBrief.error}
                    </p>
                  )}

                  {/* Executive Synthesis */}
                  <div
                    className="mt-4 rounded-[8px] border p-4"
                    style={{
                      backgroundColor: "var(--dock-canvas)",
                      borderColor: "var(--dock-line)",
                    }}
                  >
                    <div
                      className="font-mono text-[11px] uppercase tracking-[0.045em]"
                      style={{ color: "var(--dock-ink-2)" }}
                    >
                      Executive synthesis
                    </div>
                    {(() => {
                      const summaryRaw = activeBrief.outputSummary?.trim() ?? ""
                      const taggedMatches = Array.from(
                        summaryRaw.matchAll(/\[([^\]]+)\]\s*([^[]+?)(?=(?:\s*·?\s*\[[^\]]+\])|$)/g),
                      )
                      if (taggedMatches.length > 0) {
                        return (
                          <ul className="mt-3 space-y-2.5">
                            {taggedMatches.map((m, idx) => {
                              const role = m[1].trim()
                              const text = m[2].replace(/^[·•\-–\s]+|[·•\s]+$/g, "").trim()
                              return (
                                <li
                                  key={`${role}-${idx}`}
                                  className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3"
                                >
                                  <span
                                    className="w-28 shrink-0 font-mono text-[10.5px] uppercase tracking-[0.045em]"
                                    style={{ color: "var(--dock-ink-2)" }}
                                  >
                                    {role}
                                  </span>
                                  <span
                                    className="min-w-0 flex-1 text-[13.5px] leading-[1.55] [overflow-wrap:anywhere]"
                                    style={{ color: "var(--dock-ink)" }}
                                  >
                                    {text}
                                  </span>
                                </li>
                              )
                            })}
                          </ul>
                        )
                      }
                      return (
                        <div
                          className="mt-2.5 whitespace-pre-wrap text-[14px] leading-[1.6] [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink)" }}
                        >
                          {summaryRaw || "Specialist runs finished. Inspect individual deliverables below."}
                        </div>
                      )
                    })()}
                  </div>

                  {/* Specialist deliverables accordion */}
                  {activeBrief.runs.length > 0 && (
                    <div className="mt-5">
                      <div
                        className="mb-2 font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        Specialist deliverables ({activeBrief.runs.length})
                      </div>

                      <div
                        className="divide-y overflow-hidden rounded-[8px] border"
                        style={{
                          borderColor: "var(--dock-line)",
                          backgroundColor: "var(--dock-canvas)",
                        }}
                      >
                        {activeBrief.runs.map((run) => {
                          const expandKey = `${activeBrief.id}:${run.id}`
                          const expanded = Boolean(expandedRuns[expandKey])
                          const panelId = `swarm-run-panel-${run.id}`
                          const toolCount = run.toolSteps.length
                          const receiptText = `${toolCount} tool call${
                            toolCount === 1 ? "" : "s"
                          }${run.servedModel ? ` · ${run.servedModel}` : ""}`

                          return (
                            <div
                              key={run.id}
                              style={{ borderColor: "var(--dock-line)" }}
                            >
                              <button
                                type="button"
                                aria-expanded={expanded}
                                aria-controls={panelId}
                                onClick={() =>
                                  toggleRunDeliverable(activeBrief.id, run.id)
                                }
                                className="flex min-h-[42px] w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                                style={{ color: "var(--dock-ink)" }}
                              >
                                <RunStatusIndicator status={run.status} />
                                <span
                                  aria-hidden="true"
                                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border font-mono text-[9.5px]"
                                  style={{
                                    borderColor: "var(--dock-line-2)",
                                    color: "var(--dock-ink-2)",
                                  }}
                                >
                                  {getMonogram(run.agentName, run.agentKey)}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
                                  {run.agentName}
                                </span>
                                <span
                                  className="shrink-0 font-mono text-[11px] tabular-nums"
                                  style={{ color: "var(--dock-ink-2)" }}
                                >
                                  {receiptText}
                                </span>
                                <ChevronIcon expanded={expanded} />
                              </button>

                              {expanded && (
                                <div
                                  id={panelId}
                                  className="border-t px-4 py-3.5"
                                  style={{
                                    borderColor: "var(--dock-line)",
                                    backgroundColor: "var(--dock-panel)",
                                  }}
                                >
                                  {run.error && (
                                    <p
                                      role="alert"
                                      className="mb-3 text-[12.5px] [overflow-wrap:anywhere]"
                                      style={{ color: "#f0b9b9" }}
                                    >
                                      {run.error}
                                    </p>
                                  )}

                                  <div
                                    className="mb-3.5 rounded-[7px] border px-3 py-2.5"
                                    style={{
                                      borderColor: "var(--dock-line)",
                                      backgroundColor: "var(--dock-canvas)",
                                    }}
                                  >
                                    <div
                                      className="font-mono text-[11px] tabular-nums"
                                      style={{ color: "var(--dock-ink-2)" }}
                                    >
                                      Receipt · {receiptText} · {formatDollars(run.spentCents)}
                                    </div>
                                    {run.toolSteps.length > 0 && (
                                      <ol className="mt-2 space-y-1">
                                        {run.toolSteps.map((step, stepIdx) => (
                                          <li
                                            key={`${step.tool}-${step.createdAt}-${stepIdx}`}
                                            className="flex items-baseline gap-2 font-mono text-[11px]"
                                          >
                                            <span
                                              className="shrink-0"
                                              style={{ color: "#6b6b73" }}
                                            >
                                              {String(stepIdx + 1).padStart(2, "0")}
                                            </span>
                                            <span
                                              className="shrink-0"
                                              style={{ color: "var(--dock-ink-2)" }}
                                            >
                                              {step.tool}
                                            </span>
                                            <span
                                              className="min-w-0 flex-1 truncate"
                                              style={{ color: "#6b6b73" }}
                                            >
                                              {step.label}
                                            </span>
                                          </li>
                                        ))}
                                      </ol>
                                    )}
                                  </div>

                                  {run.output?.trim() ? (
                                    <div
                                      className="whitespace-pre-wrap text-[13.5px] leading-[1.6] [overflow-wrap:anywhere]"
                                      style={{ color: "var(--dock-ink)" }}
                                    >
                                      {run.output}
                                    </div>
                                  ) : (
                                    <p
                                      className="text-[13px]"
                                      style={{ color: "#6b6b73" }}
                                    >
                                      No output text recorded for this run.
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {actionError && (
                    <p
                      role="alert"
                      className="mt-3 text-[13px] [overflow-wrap:anywhere]"
                      style={{ color: "#f0b9b9" }}
                    >
                      {actionError}
                    </p>
                  )}

                  {/* Footer actions */}
                  <div
                    className="mt-5 flex flex-wrap items-center gap-2.5 border-t pt-4"
                    style={{ borderColor: "var(--dock-line)" }}
                  >
                    <Link
                      href="/inbox"
                      className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      Open Inbox
                    </Link>
                    <Link
                      href="/assistant"
                      className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                      style={{
                        borderColor: "var(--dock-line-2)",
                        color: "var(--dock-ink)",
                      }}
                    >
                      Discuss with {chiefDisplayName}
                    </Link>
                    <button
                      type="button"
                      onClick={focusComposer}
                      className="inline-flex min-h-[36px] items-center rounded-[8px] px-2.5 py-1.5 text-[13.5px] transition-colors hover:text-[var(--dock-ink)] hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                      style={{ color: "var(--dock-ink-2)" }}
                    >
                      Stage follow-up
                    </button>
                  </div>
                </div>
              </>
            )
          })()}
        </article>
      )}
    </section>
  )
}
