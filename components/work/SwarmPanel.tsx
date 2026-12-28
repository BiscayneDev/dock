"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react"
import Link from "next/link"
import { RunFeedback } from "./RunFeedback"
import { WorkbenchQueue } from "./WorkbenchQueue"
import { canAutoStageArrival, workbenchRows } from "@/lib/workbench"
import { InlineHtmlPreview } from "@/components/artifacts/InlineHtmlPreview"
import { extractHtmlPreviewsFromMarkdown } from "@/lib/html-preview-pure"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { useRouter } from "next/navigation"
import {
  consumeSwarmSseBuffer,
  type ChiefSynthesisEnvelope,
  type SwarmActionKind,
  type SwarmNextAction,
  type SwarmStreamEvent,
} from "@/lib/swarm-types"
import { quickDispatchSuggestions, type PlaybookTaskId } from "@/lib/venture-playbook"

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

export interface SwarmEconomicsView {
  meteredCostUsd?: number | null
  measuredCalls: number
  totalTokens: number | null
  cacheReadShare: number | null
  coordinationShare: number | null
  failoverCount: number
  infraRetries: number
  agentFailures: number
  budgetStops: number
}

export type HydratedSwarmBrief = SwarmBriefView & {
  synthesis?: ChiefSynthesisEnvelope | null
  sharePath?: string | null
  economics?: SwarmEconomicsView | null
}

export interface SwarmGetResponse {
  canReviewWork: boolean
  workspaceId: string
  viewerId: string
  chiefName: string | null
  briefs: HydratedSwarmBrief[]
}

interface SwarmProposeResponse {
  ok: boolean
  created: boolean
  brief: HydratedSwarmBrief | null
  error?: string
}

interface SwarmComposeResponse {
  ok: boolean
  created: boolean
  brief: HydratedSwarmBrief
  error?: string
}

interface SwarmWorkResponse {
  ok: boolean
  worked: number
  outcomes: Array<{ runId: string; outcome: string }>
  error?: string
}

interface SwarmExecuteNextActionResponse {
  ok?: boolean
  kind?: SwarmActionKind
  docId?: string
  newBriefId?: string
  redirectUrl?: string
  error?: string
}

export interface SwarmPanelProps {
  autoProposeLaunch?: boolean
  composerInputRef?: RefObject<HTMLInputElement | null>
  activeProjectId?: string | null
  activeVentureName?: string | null
  activeVentureGoal?: string | null
  refreshKey?: number
  reviewBriefId?: string | null
  focusBriefId?: string | null
  onQuickStageTask?: (taskId: PlaybookTaskId) => void
  stagingQuickTaskId?: PlaybookTaskId | null
  boardScope?: string | null
  onScopeChanged?: () => void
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
  const fallback = (deliverableFallback ?? "").replace(/\s+/g, " ").trim()
  if (fallback.length > 0) return fallback

  const deliverableLine = prompt.match(/(?:^|\n)\s*Deliverable:\s*([^\n]+)/i)?.[1]?.trim()
  if (deliverableLine) return deliverableLine

  const stripped = prompt
    .split("\n")[0]
    ?.replace(/^Role:\s*[^—–-]+[\s—–-]+/i, "")
    .replace(/\s+for:\s*["“].*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
  if (stripped && stripped.length > 0) return stripped

  return "Scoped specialist deliverable queued on approval."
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

function nextActionKindTag(kind: SwarmActionKind): string {
  switch (kind) {
    case "save_knowledge":
      return "Knowledge"
    case "stage_followup_swarm":
      return "Follow-up swarm"
    case "ask_chief":
      return "Chief execution"
  }
}

function synthesisBadgeLabel(synthesizedBy: string | null | undefined): string | null {
  if (!synthesizedBy) return null
  if (synthesizedBy === "deterministic") return "Structured summary"
  return "Chief synthesis"
}

function orderRunsByAssignments(
  runs: SwarmRunView[],
  assignments: SwarmBriefView["assignments"],
): SwarmRunView[] {
  return [...runs].sort((a, b) => {
    const idxA = assignments.findIndex((item) => item.agentKey === a.agentKey)
    const idxB = assignments.findIndex((item) => item.agentKey === b.agentKey)
    const rankA = idxA >= 0 ? idxA : 999
    const rankB = idxB >= 0 ? idxB : 999
    if (rankA !== rankB) return rankA - rankB
    return a.createdAt.localeCompare(b.createdAt)
  })
}

function sumRunsSpentCents(runs: SwarmRunView[]): number {
  return runs.reduce(
    (sum, run) => sum + (Number.isFinite(run.spentCents) ? Math.max(0, run.spentCents) : 0),
    0,
  )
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

export function SwarmPanel({
  autoProposeLaunch = false,
  composerInputRef,
  activeProjectId = null,
  activeVentureName = null,
  activeVentureGoal = null,
  refreshKey = 0,
  reviewBriefId = null,
  focusBriefId = null,
  onQuickStageTask,
  stagingQuickTaskId = null,
  boardScope,
  onScopeChanged,
}: SwarmPanelProps) {
  const router = useRouter()
  const internalInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = composerInputRef ?? internalInputRef
  const [allForProject, setAllForProject] = useState<string | null>(null)
  const showAllWorkspace = !!activeProjectId && allForProject === activeProjectId

  const [briefs, setBriefs] = useState<HydratedSwarmBrief[]>([])
  const [canReviewWork, setCanReviewWork] = useState(false)
  const [chiefName, setChiefName] = useState<string | null>(null)
  // Never substitute a recent approval for a missing deep link.
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(null)
  // A route-pinned review outranks a Playbook selection retained by WorkClient.
  const review = reviewBriefId
  const [reviewError, setReviewError] = useState(false)
  const [briefListStale, setBriefListStale] = useState(false)
  const [scopeMismatch, setScopeMismatch] = useState(false)
  const [snapshotReady, setSnapshotReady] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)

  const [goalInput, setGoalInput] = useState("")
  const [composing, setComposing] = useState(false)
  const [composeError, setComposeError] = useState<string | null>(null)

  const [approvingBriefId, setApprovingBriefId] = useState<string | null>(null)
  const [cancellingBriefId, setCancellingBriefId] = useState<string | null>(null)
  const [workingBriefId, setWorkingBriefId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const [streamingPreviews, setStreamingPreviews] = useState<Record<string, string>>({})
  const [chiefSynthesizingByBrief, setChiefSynthesizingByBrief] = useState<Record<string, boolean>>({})
  const [chiefSynthesisPreview, setChiefSynthesisPreview] = useState<Record<string, string>>({})

  const [executingActionsByKey, setExecutingActionsByKey] = useState<Record<string, boolean>>({})
  const [savedKnowledgeByActionKey, setSavedKnowledgeByActionKey] = useState<Record<string, string>>({})
  const [sharingBriefId, setSharingBriefId] = useState<string | null>(null)
  const [copiedShareBriefId, setCopiedShareBriefId] = useState<string | null>(null)

  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({})

  const fetchSeqRef = useRef(0)
  const acceptedSnapshotRef = useRef<{seq:number;briefs:HydratedSwarmBrief[]} | null>(null)
  const proposeAttemptedRef = useRef(false)
  const agentsSeededPromiseRef = useRef<Promise<unknown> | null>(null)
  const postActiveBriefIdsRef = useRef<Set<string>>(new Set())
  const abortControllersRef = useRef<Set<AbortController>>(new Set())
  const fallbackTimersRef = useRef<Set<number>>(new Set())

  // Clean up any active POST stream controllers and fallback timers on unmount.
  useEffect(() => {
    const controllers = abortControllersRef.current
    const timers = fallbackTimersRef.current
    return () => {
      for (const ctrl of controllers) {
        ctrl.abort()
      }
      controllers.clear()
      for (const timer of timers) {
        window.clearInterval(timer)
      }
      timers.clear()
    }
  }, [])

  const fetchSwarm = useCallback(async (): Promise<SwarmGetResponse | null> => {
    const seq = ++fetchSeqRef.current
    acceptedSnapshotRef.current = null
    setSnapshotReady(false)
    try {
      const res = await fetch(review ? "/api/swarm?review=" + review : "/api/swarm", { cache: "no-store" })
      // A tab may outlive an account or workspace change. Do not paint a
      // newly authenticated response into the prior server-keyed Work surface.
      if (res.status === 401 || res.status === 403) {
        if (seq === fetchSeqRef.current) {
          setScopeMismatch(true)
          setBriefs([])
          setSelectedBriefId(null)
          setCanReviewWork(false)
          onScopeChanged?.()
        }
        return null
      }
      if (!res.ok) throw new Error("Work unavailable")
      const data = (await res.json()) as SwarmGetResponse
      if (seq === fetchSeqRef.current) {
        if (boardScope !== undefined && (!boardScope || boardScope !== data.viewerId + ":" + data.workspaceId)) {
          setScopeMismatch(true)
          setBriefs([])
          setSelectedBriefId(null)
          setCanReviewWork(false)
          onScopeChanged?.()
          return null
        }
        setScopeMismatch(false)
        setCanReviewWork(data.canReviewWork === true)
        setChiefName(typeof data.chiefName === "string" ? data.chiefName : null)
        if (!Array.isArray(data.briefs)) throw new Error("Missing recent work")
        const incomingBriefs = data.briefs
        if (review && (incomingBriefs.length !== 1 || incomingBriefs[0].id !== review)) throw new Error("Review unavailable")
        if (boardScope && boardScope === data.viewerId + ":" + data.workspaceId) {
          acceptedSnapshotRef.current = {seq,briefs:incomingBriefs}
          setSnapshotReady(true)
        }
        setReviewError(false)
        setBriefListStale(false)
        setBriefs((prev) => {
          const prevById = new Map(prev.map((item) => [item.id, item]))
          return incomingBriefs.map((item) => {
            const existing = prevById.get(item.id)
            const keepOptimisticRunning =
              postActiveBriefIdsRef.current.has(item.id) &&
              (item.state === "proposed" || item.state === "approved")
            return {
              ...item,
              state: keepOptimisticRunning ? "running" : item.state,
              synthesis:
                item.synthesis !== undefined
                  ? item.synthesis
                  : (existing?.synthesis ?? null),
            }
          })
        })
      }
      return data
    } catch {
      if (seq === fetchSeqRef.current) {
        if (review) setReviewError(true)
        else setBriefListStale(true)
      }
      return null
    }
  }, [review, boardScope, onScopeChanged])

  const applyStreamEvent = useCallback((ev: SwarmStreamEvent) => {
    switch (ev.type) {
      case "swarm_started": {
        setBriefs((prev) =>
          prev.map((brief) => {
            if (brief.id !== ev.briefId) return brief
            return {
              ...brief,
              state:
                brief.state === "proposed" || brief.state === "approved"
                  ? "running"
                  : brief.state,
              budgetCents: ev.budgetCents > 0 ? ev.budgetCents : brief.budgetCents,
            }
          }),
        )
        break
      }

      case "run_status": {
        if (
          ev.status === "succeeded" ||
          ev.status === "failed" ||
          ev.status === "cancelled"
        ) {
          setStreamingPreviews((prev) => {
            if (!(ev.runId in prev)) return prev
            const next = { ...prev }
            delete next[ev.runId]
            return next
          })
        }
        setBriefs((prev) =>
          prev.map((brief) => {
            if (brief.id !== ev.briefId) return brief
            const nowIso = new Date().toISOString()
            const existingIdx = brief.runs.findIndex((r) => r.id === ev.runId)
            let nextRuns: SwarmRunView[]
            if (existingIdx >= 0) {
              nextRuns = brief.runs.map((run, idx) =>
                idx !== existingIdx
                  ? run
                  : {
                      ...run,
                      agentKey: ev.agentKey || run.agentKey,
                      agentName: ev.agentName || run.agentName,
                      status: ev.status,
                      servedModel: ev.servedModel ?? run.servedModel,
                      spentCents: ev.spentCents,
                      error: ev.error,
                      startedAt:
                        run.startedAt ??
                        (ev.status === "running" || ev.status === "leased" ? nowIso : null),
                      finishedAt:
                        ev.status === "succeeded" ||
                        ev.status === "failed" ||
                        ev.status === "cancelled"
                          ? (run.finishedAt ?? nowIso)
                          : run.finishedAt,
                    },
              )
            } else {
              const perRunBudget = Math.max(
                0,
                Math.floor(brief.budgetCents / Math.max(1, brief.assignments.length || 4)),
              )
              const inserted: SwarmRunView = {
                id: ev.runId,
                agentKey: ev.agentKey,
                agentName: ev.agentName,
                status: ev.status,
                budgetCents: perRunBudget,
                spentCents: ev.spentCents,
                output: null,
                error: ev.error,
                servedModel: ev.servedModel,
                latestTool: null,
                toolSteps: [],
                createdAt: nowIso,
                startedAt: ev.status === "running" || ev.status === "leased" ? nowIso : null,
                finishedAt:
                  ev.status === "succeeded" ||
                  ev.status === "failed" ||
                  ev.status === "cancelled"
                    ? nowIso
                    : null,
              }
              nextRuns = orderRunsByAssignments([...brief.runs, inserted], brief.assignments)
            }

            return {
              ...brief,
              state:
                brief.state === "proposed" || brief.state === "approved"
                  ? "running"
                  : brief.state,
              runs: nextRuns,
              spentCents: sumRunsSpentCents(nextRuns),
            }
          }),
        )
        break
      }

      case "tool_step": {
        const nextStep: SwarmToolStep = {
          tool: ev.tool,
          label: ev.label,
          createdAt: ev.createdAt,
        }
        setBriefs((prev) =>
          prev.map((brief) => {
            if (brief.id !== ev.briefId) return brief
            const existingIdx = brief.runs.findIndex((r) => r.id === ev.runId)
            let nextRuns: SwarmRunView[]
            if (existingIdx >= 0) {
              nextRuns = brief.runs.map((run, idx) => {
                if (idx !== existingIdx) return run
                const duplicate = run.toolSteps.some(
                  (s) =>
                    s.tool === nextStep.tool &&
                    s.label === nextStep.label &&
                    s.createdAt === nextStep.createdAt,
                )
                return {
                  ...run,
                  status:
                    run.status === "queued" || run.status === "leased"
                      ? "running"
                      : run.status,
                  latestTool: nextStep,
                  toolSteps: duplicate ? run.toolSteps : [...run.toolSteps, nextStep],
                }
              })
            } else {
              const matchedAssignment = brief.assignments.find(
                (a) => a.agentKey === ev.agentKey,
              )
              const perRunBudget = Math.max(
                0,
                Math.floor(brief.budgetCents / Math.max(1, brief.assignments.length || 4)),
              )
              const inserted: SwarmRunView = {
                id: ev.runId,
                agentKey: ev.agentKey,
                agentName: matchedAssignment?.agentName ?? ev.agentKey,
                status: "running",
                budgetCents: perRunBudget,
                spentCents: 0,
                output: null,
                error: null,
                servedModel: null,
                latestTool: nextStep,
                toolSteps: [nextStep],
                createdAt: ev.createdAt,
                startedAt: ev.createdAt,
                finishedAt: null,
              }
              nextRuns = orderRunsByAssignments([...brief.runs, inserted], brief.assignments)
            }
            return {
              ...brief,
              state:
                brief.state === "proposed" || brief.state === "approved"
                  ? "running"
                  : brief.state,
              runs: nextRuns,
            }
          }),
        )
        break
      }

      case "text_delta": {
        setStreamingPreviews((prev) =>
          prev[ev.runId] === ev.preview ? prev : { ...prev, [ev.runId]: ev.preview },
        )
        setBriefs((prev) =>
          prev.map((brief) => {
            if (brief.id !== ev.briefId) return brief
            const existingIdx = brief.runs.findIndex((r) => r.id === ev.runId)
            if (existingIdx >= 0) {
              const target = brief.runs[existingIdx]
              if (target.status !== "queued" && target.status !== "leased") {
                return brief
              }
              return {
                ...brief,
                runs: brief.runs.map((run, idx) =>
                  idx === existingIdx ? { ...run, status: "running" } : run,
                ),
              }
            }
            const matchedAssignment = brief.assignments.find(
              (a) => a.agentKey === ev.agentKey,
            )
            const nowIso = new Date().toISOString()
            const perRunBudget = Math.max(
              0,
              Math.floor(brief.budgetCents / Math.max(1, brief.assignments.length || 4)),
            )
            const inserted: SwarmRunView = {
              id: ev.runId,
              agentKey: ev.agentKey,
              agentName: matchedAssignment?.agentName ?? ev.agentKey,
              status: "running",
              budgetCents: perRunBudget,
              spentCents: 0,
              output: null,
              error: null,
              servedModel: null,
              latestTool: null,
              toolSteps: [],
              createdAt: nowIso,
              startedAt: nowIso,
              finishedAt: null,
            }
            return {
              ...brief,
              state:
                brief.state === "proposed" || brief.state === "approved"
                  ? "running"
                  : brief.state,
              runs: orderRunsByAssignments([...brief.runs, inserted], brief.assignments),
            }
          }),
        )
        break
      }

      case "chief_synthesizing": {
        setChiefSynthesizingByBrief((prev) => ({ ...prev, [ev.briefId]: true }))
        break
      }

      case "synthesis_delta": {
        setChiefSynthesizingByBrief((prev) => ({ ...prev, [ev.briefId]: true }))
        setChiefSynthesisPreview((prev) => ({ ...prev, [ev.briefId]: ev.preview }))
        break
      }

      case "swarm_complete": {
        setChiefSynthesizingByBrief((prev) => ({ ...prev, [ev.briefId]: false }))
        setChiefSynthesisPreview((prev) => {
          if (!(ev.briefId in prev)) return prev
          const next = { ...prev }
          delete next[ev.briefId]
          return next
        })
        setBriefs((prev) =>
          prev.map((brief) => {
            if (brief.id !== ev.briefId) return brief
            return {
              ...brief,
              state: ev.state,
              spentCents: ev.spentCents,
              synthesis: ev.synthesis,
              finishedAt: brief.finishedAt ?? new Date().toISOString(),
            }
          }),
        )
        break
      }

      case "swarm_error": {
        setChiefSynthesizingByBrief((prev) => ({ ...prev, [ev.briefId]: false }))
        if (ev.error) {
          setActionError(ev.error)
        }
        break
      }
    }
  }, [])

  const readSseStream = useCallback(
    async (res: Response): Promise<{ completed: boolean }> => {
      const contentType = res.headers.get("content-type") ?? ""
      if (!res.ok || !res.body || !contentType.includes("text/event-stream")) {
        return { completed: false }
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let completed = false

      while (true) {
        const { value, done } = await reader.read()
        if (value) {
          buffer += decoder.decode(value, { stream: !done })
          const parsed = consumeSwarmSseBuffer(buffer)
          buffer = parsed.remainder
          for (const ev of parsed.events) {
            if (ev.type === "swarm_complete") {
              completed = true
            }
            applyStreamEvent(ev)
          }
        }
        if (done) {
          const tail = decoder.decode()
          if (tail) buffer += tail
          if (buffer.trim().length > 0) {
            const parsed = consumeSwarmSseBuffer(
              buffer.endsWith("\n\n") ? buffer : `${buffer}\n\n`,
            )
            for (const ev of parsed.events) {
              if (ev.type === "swarm_complete") {
                completed = true
              }
              applyStreamEvent(ev)
            }
          }
          break
        }
      }

      return { completed }
    },
    [applyStreamEvent],
  )

  const tryAutoProposeLaunch = useCallback(async (stillCurrent:()=>boolean) => {
    if (proposeAttemptedRef.current) return
    try {
      if (agentsSeededPromiseRef.current) {
        await agentsSeededPromiseRef.current
      }
      if (!stillCurrent() || proposeAttemptedRef.current || !canAutoStageArrival(acceptedSnapshotRef.current, fetchSeqRef.current, activeProjectId)) return
      proposeAttemptedRef.current = true
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose-launch",
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
        }),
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
  }, [activeProjectId])

  // Ordinary navigation should never stage a proposal. Onboarding opts in below.
  useEffect(() => {
    let cancelled = false

    const bootTimer = window.setTimeout(() => {
      void (async () => {
        if (!agentsSeededPromiseRef.current) {
          agentsSeededPromiseRef.current = fetch("/api/agents", { cache: "no-store" }).catch(() => null)
        }
        await fetchSwarm()
        if (!cancelled) {
          setInitialLoading(false)
        }
      })()
    }, 0)

    return () => {
      cancelled = true
      window.clearTimeout(bootTimer)
    }
  }, [fetchSwarm])

  // Refresh when parent stages a brief from the Venture Playbook.
  useEffect(() => {
    if (refreshKey <= 0) return
    const timer = window.setTimeout(() => void fetchSwarm(), 0)
    return () => window.clearTimeout(timer)
  }, [refreshKey, fetchSwarm])

  // Select a specific brief when parent focuses it from a Playbook card.
  useEffect(() => {
    if (review || !focusBriefId) return
    const timer = window.setTimeout(() => setSelectedBriefId(focusBriefId), 0)
    return () => window.clearTimeout(timer)
  }, [review, focusBriefId])

  const ventureScopedBriefs = activeProjectId
    ? briefs.filter((b) => b.projectId === activeProjectId)
    : briefs
  const ventureNonCancelledCount = ventureScopedBriefs.filter(b=>b.state !== "cancelled").length
  const visibleBriefs = activeProjectId && !showAllWorkspace ? ventureScopedBriefs : briefs
  const otherWorkspaceBriefCount = activeProjectId
    ? Math.max(0, briefs.length - ventureScopedBriefs.length)
    : 0

  // Stage a proposal only if `autoProposeLaunch` turns true after workspace arrival resolves while venture briefs are empty.
  useEffect(() => {
    if (reviewBriefId || !autoProposeLaunch || initialLoading || !snapshotReady || scopeMismatch || briefListStale || ventureNonCancelledCount > 0 || proposeAttemptedRef.current) {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void tryAutoProposeLaunch(()=>!cancelled)
    }, 0)
    return () => {cancelled = true; window.clearTimeout(timer)}
  }, [reviewBriefId, autoProposeLaunch, initialLoading, snapshotReady, scopeMismatch, briefListStale, ventureNonCancelledCount, tryAutoProposeLaunch])

  const activeBrief = review
    ? (reviewError ? null : briefs.find(b => b.id === review))
    : (selectedBriefId && visibleBriefs.find(b => b.id === selectedBriefId)) || workbenchRows(visibleBriefs, "all", "")[0]
  const origin = readDeepLinkId(activeBrief?.conversationId)

  const activeBriefId = activeBrief?.id ?? null
  const activeBriefIsLive =
    activeBrief?.state === "approved" || activeBrief?.state === "running"
  const isPostActiveForBrief =
    activeBriefId !== null &&
    (workingBriefId === activeBriefId || approvingBriefId === activeBriefId)

  // Keep selection stable as background briefs change phase. The visible queue
  // is a selection tool, not another dispatcher.
  useEffect(() => {
    if (review || !activeBriefId || selectedBriefId === activeBriefId) return
    const timer = window.setTimeout(() => setSelectedBriefId(activeBriefId), 0)
    return () => window.clearTimeout(timer)
  }, [review, activeBriefId, selectedBriefId])

  const otherLive = !review && visibleBriefs.some(brief => brief.id !== activeBriefId &&
    (brief.state === "approved" || brief.state === "running"))
  useEffect(() => {
    if (review) return
    let loading = false
    const refresh = async () => {
      if (loading || document.visibilityState === "hidden") return
      loading = true
      try { await fetchSwarm() } finally { loading = false }
    }
    window.addEventListener("focus", refresh)
    const timer = otherLive ? window.setInterval(refresh, 12000) : null
    return () => {
      window.removeEventListener("focus", refresh)
      if (timer !== null) window.clearInterval(timer)
    }
  }, [review, otherLive, fetchSwarm])

  // Mid-run reconnect: attach GET /api/swarm/stream?briefId= when viewing a live brief with no active POST stream in this tab.
  useEffect(() => {
    if (
      !activeBriefId ||
      !activeBriefIsLive ||
      isPostActiveForBrief ||
      postActiveBriefIdsRef.current.has(activeBriefId)
    ) {
      return
    }

    const controller = new AbortController()
    let slowPollTimer: number | null = null

    const startSlowFallbackPoll = () => {
      if (controller.signal.aborted || slowPollTimer !== null) return
      void fetchSwarm()
      slowPollTimer = window.setInterval(() => {
        void fetchSwarm()
      }, 5000)
    }

    void (async () => {
      try {
        const res = await fetch(
          `/api/swarm/stream?briefId=${encodeURIComponent(activeBriefId)}`,
          {
            cache: "no-store",
            signal: controller.signal,
          },
        )
        const { completed } = await readSseStream(res)
        if (controller.signal.aborted) return
        if (completed) {
          await fetchSwarm()
        } else {
          startSlowFallbackPoll()
        }
      } catch {
        if (!controller.signal.aborted) {
          startSlowFallbackPoll()
        }
      }
    })()

    return () => {
      controller.abort()
      if (slowPollTimer !== null) {
        window.clearInterval(slowPollTimer)
      }
    }
  }, [activeBriefId, activeBriefIsLive, isPostActiveForBrief, fetchSwarm, readSseStream])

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
        body: JSON.stringify({
          action: "compose",
          goal,
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
        }),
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

  const handleApproveAndRun = async (brief: HydratedSwarmBrief) => {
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

    // Optimistically flip brief into "running" immediately so the 2x2 grid renders with 0ms delay.
    postActiveBriefIdsRef.current.add(brief.id)
    setWorkingBriefId(brief.id)
    setApprovingBriefId(null)
    setBriefs((prev) =>
      prev.map((item) => (item.id === brief.id ? { ...item, state: "running" } : item)),
    )

    const streamController = new AbortController()
    abortControllersRef.current.add(streamController)

    let completedViaStream = false

    try {
      const streamRes = await fetch("/api/swarm/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ briefId: brief.id }),
        signal: streamController.signal,
      })
      const { completed } = await readSseStream(streamRes)
      completedViaStream = completed
      if (completedViaStream && !streamController.signal.aborted) {
        await fetchSwarm()
      }
    } catch {
      completedViaStream = false
    } finally {
      abortControllersRef.current.delete(streamController)
    }

    if (streamController.signal.aborted) {
      postActiveBriefIdsRef.current.delete(brief.id)
      return
    }

    if (completedViaStream) {
      postActiveBriefIdsRef.current.delete(brief.id)
      setWorkingBriefId((current) => (current === brief.id ? null : current))
      return
    }

    // Graceful fallback: POST /api/swarm work-brief + 2.5s fetchSwarm() polling if SSE was unavailable or dropped early.
    await fetchSwarm()
    const fallbackTimer = window.setInterval(() => {
      void fetchSwarm()
    }, 2500)
    fallbackTimersRef.current.add(fallbackTimer)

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
      window.clearInterval(fallbackTimer)
      fallbackTimersRef.current.delete(fallbackTimer)
      postActiveBriefIdsRef.current.delete(brief.id)
      setChiefSynthesizingByBrief((prev) => ({ ...prev, [brief.id]: false }))
      await fetchSwarm()
      setWorkingBriefId((current) => (current === brief.id ? null : current))
    }
  }

  const handleDismissBrief = async (brief: HydratedSwarmBrief) => {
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
      await fetchSwarm()
    } catch {
      setActionError("Could not reach the server to dismiss the brief.")
    } finally {
      setCancellingBriefId(null)
    }
  }

  const handleShareBrief = async (brief: HydratedSwarmBrief) => {
    if (sharingBriefId === brief.id) return
    setActionError(null)
    setSharingBriefId(brief.id)

    try {
      let sharePath = brief.sharePath ?? null
      if (!sharePath) {
        const res = await fetch("/api/swarm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "share-brief", briefId: brief.id }),
        })
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          sharePath?: string | null
          error?: string
        }
        if (!res.ok || !data.sharePath) {
          setActionError(data.error ?? "Could not create a shareable receipt link.")
          return
        }
        sharePath = data.sharePath
        setBriefs((prev) =>
          prev.map((item) => (item.id === brief.id ? { ...item, sharePath } : item)),
        )
      }

      const fullUrl = `${window.location.origin}${sharePath}`
      try {
        await navigator.clipboard.writeText(fullUrl)
      } catch {
        // Clipboard permission unavailable; link still renders inline.
      }
      setCopiedShareBriefId(brief.id)
      window.setTimeout(() => {
        setCopiedShareBriefId((cur) => (cur === brief.id ? null : cur))
      }, 2600)
    } catch {
      setActionError("Could not reach the server to share the receipt.")
    } finally {
      setSharingBriefId(null)
    }
  }

  const handleExecuteNextAction = async (
    brief: HydratedSwarmBrief,
    action: SwarmNextAction,
  ) => {
    const actionKey = `${brief.id}:${action.id}`
    if (executingActionsByKey[actionKey]) return

    setActionError(null)
    setExecutingActionsByKey((prev) => ({ ...prev, [actionKey]: true }))

    try {
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute-next-action",
          briefId: brief.id,
          nextAction: action,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as SwarmExecuteNextActionResponse
      if (!res.ok || data.ok === false) {
        setActionError(data.error ?? "Could not execute the selected follow-up action.")
        return
      }

      if (action.kind === "ask_chief") {
        const fallbackPrompt = action.payload.prompt ?? brief.goal
        const targetUrl =
          data.redirectUrl ?? `/assistant?prefill=${encodeURIComponent(fallbackPrompt)}`
        router.push(targetUrl)
        return
      }

      if (action.kind === "save_knowledge") {
        setSavedKnowledgeByActionKey((prev) => ({
          ...prev,
          [actionKey]: data.docId ?? "saved",
        }))
        return
      }

      if (action.kind === "stage_followup_swarm") {
        const next = readDeepLinkId(data.newBriefId)
        if (next) router.push("/work?brief=" + next)
        else setActionError("Could not locate the follow-up. Check recent work before retrying.")
      }
    } catch {
      setActionError("Could not reach the server to execute follow-up action.")
    } finally {
      setExecutingActionsByKey((prev) => ({ ...prev, [actionKey]: false }))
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

  if (scopeMismatch) return <p role="status" className="mt-8 text-sm text-[var(--dock-ink-2)]">Workspace changed. Refreshing recent work…</p>

  return (
    <section
      id="swarm-panel"
      aria-label="Agent swarm"
      data-swarm-panel="true"
      className="mt-8 space-y-3"
    >
      {review && (
        <div className="flex items-center gap-3 text-sm text-[var(--dock-ink-2)]">
          <Link className="underline" href="/work">Recent work</Link>
          {activeBrief?.projectName && <span>{activeBrief.projectName}</span>}
          {reviewError && <span role="alert">This brief is unavailable. <button className="underline" onClick={() => void fetchSwarm()}>Retry</button></span>}
        </div>
      )}
      {/* Top inline Swarm Composer bar */}
      {!review && <div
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
            New brief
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
            placeholder={
              activeVentureName
                ? `Describe an objective for ${activeVentureName}…`
                : "Describe the work you want the crew to do…"
            }
            maxLength={280}
            aria-label="Describe an objective for the crew"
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

        {activeProjectId && onQuickStageTask && activeVentureName && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10.5px]" style={{ color: "#6b6b73" }}>
              Quick stage ($0 draft):
            </span>
            {quickDispatchSuggestions({
              name: activeVentureName,
              goal: activeVentureGoal ?? activeVentureName,
            }).map((item) => {
              const busy = stagingQuickTaskId === item.taskId
              return (
                <button
                  key={item.taskId}
                  type="button"
                  disabled={Boolean(stagingQuickTaskId)}
                  onClick={() => onQuickStageTask(item.taskId)}
                  className="inline-flex min-h-[28px] items-center rounded-[6px] border px-2.5 py-0.5 text-[12px] transition-colors hover:bg-[var(--dock-selection)] hover:text-[var(--dock-ink)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                  style={{
                    borderColor: "var(--dock-line)",
                    backgroundColor: "var(--dock-canvas)",
                    color: "var(--dock-ink-2)",
                  }}
                >
                  {busy ? "Staging…" : item.label}
                </button>
              )
            })}
          </div>
        )}

        {activeProjectId && otherWorkspaceBriefCount > 0 && (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: "var(--dock-line)" }}>
            <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
              {showAllWorkspace
                ? `Showing all ${briefs.length} recent workspace briefs`
                : `Scoped to ${activeVentureName || "active venture"} · ${ventureScopedBriefs.length} swarm${ventureScopedBriefs.length === 1 ? "" : "s"}`}
            </span>
            <button
              type="button"
              onClick={() => setAllForProject(showAllWorkspace ? null : activeProjectId)}
              className="font-mono text-[11px] underline underline-offset-[3px] hover:text-[var(--dock-ink)]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              {showAllWorkspace
                ? `Filter to ${activeVentureName || "venture"}`
                : `Show all workspace swarms (${otherWorkspaceBriefCount} other)`}
            </button>
          </div>
        )}

        {composeError && (
          <p
            role="alert"
            className="mt-2.5 text-[13px] [overflow-wrap:anywhere]"
            style={{ color: "#f0b9b9" }}
          >
            {composeError}
          </p>
        )}
      </div>}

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

      {!review && briefListStale && !visibleBriefs.length && <p role="alert" className="text-sm text-[var(--dock-ink-2)]">Couldn’t load recent work. <button type="button" className="underline" onClick={()=>void fetchSwarm()}>Retry</button></p>}

      <div className={!review && visibleBriefs.length ? "grid min-w-0 gap-3 min-[1200px]:grid-cols-[minmax(225px,280px)_minmax(0,1fr)]" : "min-w-0"}>
      {!review && visibleBriefs.length > 0 && <WorkbenchQueue
        briefs={visibleBriefs}
        selectedId={activeBriefId}
        stale={briefListStale}
        onSelect={id=>{ setSelectedBriefId(id); setActionError(null) }}
        onRefresh={()=>void fetchSwarm()}
      />}

      {/* Active Swarm Brief Card */}
      {activeBrief && (
        <article
          aria-label="Active swarm brief"
          className="min-w-0 self-start rounded-[10px] border"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          {origin && <Link href={"/assistant?id=" + origin} className="inline-block px-5 py-3 text-sm text-[var(--dock-ready)] underline">Return to Chief conversation</Link>}
          {activeBrief.state === "cancelled" && <p className="px-5 pb-4">Cancelled · {activeBrief.goal}</p>}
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
                  {formatDollars(activeBrief.spentCents)} recorded / {formatDollars(activeBrief.budgetCents)} cap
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
            type LiveCardRun = {
              key: string
              agentName: string
              agentKey: string
              status: SwarmRunView["status"]
              servedModel: string | null
              latestTool: SwarmToolStep | null
              latestStepLabel: string
            }

            const matchedRunIds = new Set<string>()
            const liveRuns: LiveCardRun[] = []

            if (activeBrief.assignments.length > 0) {
              activeBrief.assignments.forEach((assignment, idx) => {
                const matched = activeBrief.runs.find(
                  (r) => r.agentKey === assignment.agentKey && !matchedRunIds.has(r.id),
                )
                if (matched) {
                  matchedRunIds.add(matched.id)
                  liveRuns.push({
                    key: matched.id,
                    agentName: matched.agentName,
                    agentKey: matched.agentKey,
                    status: matched.status,
                    servedModel: matched.servedModel,
                    latestTool: matched.latestTool,
                    latestStepLabel:
                      matched.latestTool?.label ??
                      (matched.status === "succeeded"
                        ? "Deliverable ready"
                        : matched.status === "failed"
                          ? matched.error || "Run failed"
                          : "Starting run…"),
                  })
                } else {
                  liveRuns.push({
                    key: `${assignment.agentKey}-${idx}`,
                    agentName: assignment.agentName,
                    agentKey: assignment.agentKey,
                    status: "queued",
                    servedModel: null,
                    latestTool: null,
                    latestStepLabel: "Starting run…",
                  })
                }
              })

              for (const extra of activeBrief.runs) {
                if (!matchedRunIds.has(extra.id)) {
                  liveRuns.push({
                    key: extra.id,
                    agentName: extra.agentName,
                    agentKey: extra.agentKey,
                    status: extra.status,
                    servedModel: extra.servedModel,
                    latestTool: extra.latestTool,
                    latestStepLabel:
                      extra.latestTool?.label ??
                      (extra.status === "succeeded"
                        ? "Deliverable ready"
                        : extra.status === "failed"
                          ? extra.error || "Run failed"
                          : "Starting run…"),
                  })
                }
              }
            } else {
              for (const run of activeBrief.runs) {
                liveRuns.push({
                  key: run.id,
                  agentName: run.agentName,
                  agentKey: run.agentKey,
                  status: run.status,
                  servedModel: run.servedModel,
                  latestTool: run.latestTool,
                  latestStepLabel:
                    run.latestTool?.label ??
                    (run.status === "succeeded"
                      ? "Deliverable ready"
                      : run.status === "failed"
                        ? run.error || "Run failed"
                        : "Starting run…"),
                })
              }
            }

            const totalCount = liveRuns.length
            const phase = activeBrief.runs.some(run => run.status === "awaiting_approval")
              ? "Needs approval" : activeBrief.runs.some(run => run.status === "running")
              ? "Running" : activeBrief.runs.some(run => run.status === "queued")
              ? "Queued" : activeBrief.state === "approved" ? "Approved" : "Updating"
            const doneCount = liveRuns.filter((r) => r.status === "succeeded").length
            const isChiefSynthesizing = Boolean(chiefSynthesizingByBrief[activeBrief.id])
            const chiefPreviewText = chiefSynthesisPreview[activeBrief.id]?.trim() ?? ""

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
                      {phase}{totalCount > 0 && <> · {doneCount}/{totalCount} complete</>}
                    </span>
                  </span>
                  <span className="tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
                    {formatDollars(activeBrief.spentCents)} recorded /{" "}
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
                    {liveRuns.map((run) => {
                      const livePreview =
                        run.status === "running"
                          ? (streamingPreviews[run.key]?.trim() ?? "")
                          : ""

                      return (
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
                            title={run.latestTool?.label ?? run.latestStepLabel}
                          >
                            {run.latestTool?.label ?? run.latestStepLabel}
                          </p>

                          {livePreview.length > 0 && (
                            <p
                              className="mt-1.5 line-clamp-2 text-[12.5px] leading-[1.45] [overflow-wrap:anywhere]"
                              style={{ color: "var(--dock-ink-2)" }}
                            >
                              {livePreview}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {isChiefSynthesizing && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="mt-3 rounded-[8px] border px-3.5 py-2.5"
                      style={{
                        backgroundColor: "var(--dock-canvas)",
                        borderColor: "var(--dock-line)",
                      }}
                    >
                      <div
                        className="flex items-center gap-2 font-mono text-[11px]"
                        style={{ color: "var(--dock-ink)" }}
                      >
                        <SpinnerRing />
                        <span>Chief of Staff synthesizing executive brief…</span>
                      </div>
                      {chiefPreviewText.length > 0 && (
                        <p
                          className="mt-1.5 line-clamp-2 text-[12.5px] leading-[1.45] [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          {chiefPreviewText}
                        </p>
                      )}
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
            const synthesis = activeBrief.synthesis ?? null
            const synthBadge = synthesis?.headline
              ? synthesisBadgeLabel(synthesis.synthesizedBy)
              : null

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
                      {isFailed ? "Work stopped" : "Work complete"} · {succeededCount}/{totalRuns} succeeded
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleShareBrief(activeBrief)}
                      disabled={sharingBriefId === activeBrief.id}
                      className="inline-flex min-h-[26px] items-center rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
                      style={{
                        borderColor: "var(--dock-line-2)",
                        color:
                          copiedShareBriefId === activeBrief.id
                            ? "var(--dock-ready)"
                            : "var(--dock-ink)",
                      }}
                    >
                      {sharingBriefId === activeBrief.id
                        ? "Sharing…"
                        : copiedShareBriefId === activeBrief.id
                          ? "Receipt link copied"
                          : activeBrief.sharePath
                            ? "Copy receipt link"
                            : "Share receipt"}
                    </button>
                    {activeBrief.sharePath && (
                      <a
                        href={activeBrief.sharePath}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[26px] items-center font-mono text-[10.5px] underline-offset-4 hover:underline"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        Open -&gt;
                      </a>
                    )}
                    <span
                      className="inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] tabular-nums"
                      style={{
                        borderColor: "var(--dock-line-2)",
                        color: "var(--dock-ink)",
                      }}
                    >
                      {formatDollars(activeBrief.spentCents)} recorded / {formatDollars(activeBrief.budgetCents)} cap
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
                {activeBrief.spentCents > 0 && activeBrief.budgetCents > 0 && (
                  <div
                    aria-label="Swarm spend meter"
                    className="h-[2px] w-full overflow-hidden"
                    style={{ backgroundColor: "var(--dock-line)" }}
                  >
                    <div
                      className="h-full transition-all motion-reduce:transition-none"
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

                  <p className="mt-2 text-sm text-[var(--dock-ink-2)]">
                    {activeBrief.economics?.meteredCostUsd == null ? "Metered cost unavailable" :
                      "Metered samples · $" + activeBrief.economics.meteredCostUsd.toLocaleString("en-US", {maximumFractionDigits: 6})}
                  </p>
                  {activeBrief.economics && activeBrief.economics.totalTokens !== null && (
                    <div
                      className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums"
                      style={{ color: "#6b6b73" }}
                    >
                      <span>{activeBrief.economics.totalTokens.toLocaleString()} tokens</span>
                      {activeBrief.economics.coordinationShare !== null && (
                        <span>
                          · {Math.round(activeBrief.economics.coordinationShare * 100)}% coordination
                        </span>
                      )}
                      {activeBrief.economics.cacheReadShare !== null && (
                        <span>
                          · {Math.round(activeBrief.economics.cacheReadShare * 100)}% cache read
                        </span>
                      )}
                      {activeBrief.economics.failoverCount > 0 && (
                        <span>
                          · {activeBrief.economics.failoverCount} gateway failover
                          {activeBrief.economics.failoverCount === 1 ? "" : "s"}
                        </span>
                      )}
                      {activeBrief.economics.infraRetries > 0 && (
                        <span>
                          · {activeBrief.economics.infraRetries} transient retr
                          {activeBrief.economics.infraRetries === 1 ? "y" : "ies"}
                        </span>
                      )}
                    </div>
                  )}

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
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className="font-mono text-[11px] uppercase tracking-[0.045em]"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        Executive synthesis
                      </span>
                      {synthBadge && (
                        <span
                          className="rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px]"
                          style={{
                            borderColor: "var(--dock-line)",
                            color: "#6b6b73",
                          }}
                        >
                          {synthBadge}
                        </span>
                      )}
                    </div>

                    {synthesis?.headline ? (
                      <>
                        <p
                          className="mt-2.5 text-[15px] font-medium leading-[1.5] [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink)" }}
                        >
                          {synthesis.headline}
                        </p>
                        {synthesis.bullets.length > 0 && (
                          <>
                            <div
                              className="my-3 border-t"
                              style={{ borderColor: "var(--dock-line)" }}
                            />
                            <ul className="space-y-2.5">
                              {synthesis.bullets.map((bullet, idx) => (
                                <li
                                  key={`${bullet.role}-${idx}`}
                                  className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3"
                                >
                                  <span
                                    className="w-28 shrink-0 font-mono text-[10.5px] uppercase tracking-[0.045em]"
                                    style={{ color: "var(--dock-ink-2)" }}
                                  >
                                    {bullet.role}
                                  </span>
                                  <span
                                    className="min-w-0 flex-1 text-[13.5px] leading-[1.55] [overflow-wrap:anywhere]"
                                    style={{ color: "var(--dock-ink)" }}
                                  >
                                    {bullet.takeaway}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </>
                    ) : (
                      (() => {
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
                      })()
                    )}
                  </div>

                  {/* Actionable Next-Step Cards */}
                  {synthesis?.nextActions && synthesis.nextActions.length > 0 && (
                    <div className="mt-4">
                      <div
                        className="font-mono text-[11px] uppercase tracking-[0.045em]"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        Recommended next moves
                      </div>

                      <div className="mt-2.5 grid grid-cols-1 gap-2.5 md:grid-cols-3">
                        {synthesis.nextActions.map((action) => {
                          const actionKey = `${activeBrief.id}:${action.id}`
                          const isExecuting = Boolean(executingActionsByKey[actionKey])
                          const savedDocId = savedKnowledgeByActionKey[actionKey]

                          return (
                            <div
                              key={action.id}
                              className="flex flex-col justify-between rounded-[8px] border p-3.5"
                              style={{
                                backgroundColor: "var(--dock-canvas)",
                                borderColor: "var(--dock-line)",
                              }}
                            >
                              <div>
                                <div
                                  className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                                  style={{ color: "var(--dock-ink-2)" }}
                                >
                                  {nextActionKindTag(action.kind)}
                                </div>
                                <div
                                  className="mt-1.5 text-[13.5px] font-medium leading-[1.35] [overflow-wrap:anywhere]"
                                  style={{ color: "var(--dock-ink)" }}
                                >
                                  {action.label}
                                </div>
                                <p
                                  className="mt-1.5 text-[12.5px] leading-[1.45] [overflow-wrap:anywhere]"
                                  style={{ color: "var(--dock-ink-2)" }}
                                >
                                  {action.rationale}
                                </p>
                              </div>

                              <div className="mt-3">
                                {action.kind === "save_knowledge" && savedDocId ? (
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span
                                      className="inline-flex min-h-[34px] items-center gap-1.5 text-[12.5px] font-medium"
                                      style={{ color: "var(--dock-ink)" }}
                                    >
                                      <CheckIcon />
                                      <span>Saved to Knowledge</span>
                                    </span>
                                    <Link
                                      href="/knowledge"
                                      className="inline-flex min-h-[34px] items-center rounded-[6px] px-1.5 font-mono text-[11px] transition-colors hover:text-[var(--dock-ink)] hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                                      style={{ color: "var(--dock-ink-2)" }}
                                    >
                                      View -&gt;
                                    </Link>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isExecuting}
                                    onClick={() =>
                                      void handleExecuteNextAction(activeBrief, action)
                                    }
                                    className="inline-flex min-h-[34px] items-center justify-center rounded-[7px] border px-3 py-1.5 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
                                    style={{
                                      backgroundColor: "var(--dock-panel)",
                                      borderColor: "var(--dock-line-2)",
                                      color: "var(--dock-ink)",
                                    }}
                                  >
                                    {action.kind === "save_knowledge"
                                      ? isExecuting
                                        ? "Saving…"
                                        : "Save to Knowledge"
                                      : action.kind === "stage_followup_swarm"
                                        ? isExecuting
                                          ? "Staging…"
                                          : "Stage follow-up"
                                        : isExecuting
                                          ? "Opening…"
                                          : "Open with Chief"}
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}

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
                                      Receipt · {receiptText} · {formatDollars(run.spentCents)} recorded
                                    </div>
                                    {run.toolSteps.length > 0 && (
                                      <ol className="mt-2 space-y-1">
                                        {run.toolSteps.map((step, stepIdx) => (
                                          <li
                                            key={`${step.tool}-${step.createdAt}-${stepIdx}`}
                                            className="flex items-baseline gap-2 font-mono text-[11px]"
                                          >
                                            <span
                                              className="shrink-0 tabular-nums"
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
                                            {(step.tool.startsWith("buoy_") || step.tool.includes("github")) && (
                                              <span
                                                className="shrink-0 rounded border px-1 text-[9.5px] uppercase"
                                                style={{
                                                  borderColor: "var(--dock-line-2)",
                                                  color: "var(--dock-ink)",
                                                }}
                                              >
                                                {step.tool.startsWith("buoy_") ? "x402" : "github"}
                                              </span>
                                            )}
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

                                  {run.output?.trim() ? (() => {
                                    const extracted = extractHtmlPreviewsFromMarkdown(run.output)
                                    return (
                                      <div className="space-y-3">
                                        {extracted.cleanedMarkdown.trim() && (
                                          <div
                                            className="whitespace-pre-wrap text-[13.5px] leading-[1.6] [overflow-wrap:anywhere]"
                                            style={{ color: "var(--dock-ink)" }}
                                          >
                                            {extracted.cleanedMarkdown}
                                          </div>
                                        )}
                                        {extracted.previews.map((p) => (
                                          <InlineHtmlPreview
                                            key={p.id}
                                            id={`${run.id}-${p.id}`}
                                            title={p.title}
                                            html={p.html}
                                            externalEmbedUrl={p.dinghyPageUrl ?? null}
                                          />
                                        ))}
                                        {canReviewWork && run.status === "succeeded" && run.id && (
                                          <RunFeedback key={run.id} runId={run.id} output={run.output} />
                                        )}
                                      </div>
                                    )
                                  })() : (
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
      </div>
    </section>
  )
}
