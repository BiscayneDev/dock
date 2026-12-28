"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { checkLabel, needsInspection } from "@/lib/work-check"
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
import { WeeklyReview } from "@/components/work/WeeklyReview"
import { SwarmPanel } from "@/components/work/SwarmPanel"
import { VenturePnlStrip, type VenturePnlSummaryPayload } from "@/components/work/VenturePnlStrip"
import { VentureSwitcher } from "@/components/work/VentureSwitcher"
import { VenturePlaybook } from "@/components/work/VenturePlaybook"
import { IdeaWorkshopDrawer } from "@/components/work/IdeaWorkshopDrawer"
import type {
  HydratedVenturePlaybook,
  PlaybookTaskId,
  VentureListItem,
} from "@/lib/venture-playbook"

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

function WorkInner({ replay, boardScope }: { replay?: React.ReactNode; boardScope?: string | null }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const reviewBriefId = readDeepLinkId(searchParams.get("brief"))
  const activeTab = normalizeWorkTab(searchParams.get("tab"))

  const refreshScope = useCallback(() => router.refresh(), [router])
  const [tasks, setTasks] = useState<Task[]>([])
  const [repos, setRepos] = useState<Repo[]>([])
  const [unavailable, setUnavailable] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [arrival, setArrival] = useState<LaunchArrival | null>(null)
  const [readiness, setReadiness] = useState<WorkspaceReadinessSummary | null>(null)
  const [pnlSummary, setPnlSummary] = useState<VenturePnlSummaryPayload | null>(null)
  const [ventures, setVentures] = useState<VentureListItem[]>([])
  const [activeVenture, setActiveVenture] = useState<HydratedVenturePlaybook | null>(null)
  const [ventureError, setVentureError] = useState(false)
  const [venturesLoading, setVenturesLoading] = useState(true)
  const [workshopOpen, setWorkshopOpen] = useState(false)
  const [stagingTaskId, setStagingTaskId] = useState<PlaybookTaskId | null>(null)
  const [stagingCustomMissionId, setStagingCustomMissionId] = useState<string | null>(null)
  const [savingPatch, setSavingPatch] = useState(false)
  const [openingChief, setOpeningChief] = useState(false)
  const [playbookError, setPlaybookError] = useState<string | null>(null)
  const [swarmRefreshKey, setSwarmRefreshKey] = useState(0)
  const [focusBriefId, setFocusBriefId] = useState<string | null>(null)
  const swarmComposerRef = useRef<HTMLInputElement | null>(null)
  const swarmSectionRef = useRef<HTMLDivElement | null>(null)
  const ventureParam = searchParams.get("venture")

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

  const scrollToSwarm = useCallback(() => {
    if (activeTab !== "swarms") setTab("swarms")
    setTimeout(() => {
      const el = swarmSectionRef.current ?? swarmComposerRef.current
      if (!el) return
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" })
    }, 60)
  }, [activeTab, setTab])

  const fetchVentures = useCallback((requestedId: string | null, signal?: AbortSignal) => {
    const qs = requestedId && requestedId !== "__all__"
      ? `?venture=${encodeURIComponent(requestedId)}`
      : ""
    return fetch(`/api/ventures${qs}`, { cache: "no-store", signal })
      .then(async response => {
        if (!response.ok) throw Error("Workspace unavailable")
        const data = (await response.json()) as {
          ventures?: VentureListItem[]
          activeVenture?: HydratedVenturePlaybook | null
        }
        if (signal?.aborted) return
        if (!Array.isArray(data.ventures)) throw Error("Missing project list")
        setVentureError(false)
        setVentures(data.ventures)
        setActiveVenture(requestedId === "__all__" ? null : (data.activeVenture ?? null))
      })
      .catch(() => { if (!signal?.aborted) setVentureError(true) })
  }, [])

  const selectVenture = useCallback(
    (projectId: string | null) => {
      const params = new URLSearchParams(searchParams.toString())
      params.delete("brief")
      if (projectId) {
        params.set("venture", projectId)
      } else {
        params.set("venture", "all")
      }
      const qs = params.toString()
      router.replace(`/work${qs ? `?${qs}` : ""}`, { scroll: false })
      setWorkshopOpen(false)
      setPlaybookError(null)
    },
    [router, searchParams],
  )

  const handleSavePlaybookPatch = useCallback(
    async (patch: {
      companyName?: string
      tagline?: string
      icp?: string
      offer?: string
      pricing?: string
      advantage?: string
      domain?: string
      completeTaskId?: PlaybookTaskId
    }) => {
      if (!activeVenture) return
      setSavingPatch(true)
      setPlaybookError(null)
      try {
        const res = await fetch(
          `/api/ventures/${encodeURIComponent(activeVenture.projectId)}/playbook`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          },
        )
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          playbook?: HydratedVenturePlaybook
          error?: string
        }
        if (!res.ok || !data.playbook) {
          setPlaybookError(data.error ?? "Could not save venture update.")
          return
        }
        setActiveVenture(data.playbook)
        if (patch.completeTaskId === "idea-workshop") {
          setWorkshopOpen(false)
        }
        void fetchVentures(ventureParam === "all" ? "__all__" : data.playbook.projectId)
      } catch {
        setPlaybookError("Could not reach the server to save venture update.")
      } finally {
        setSavingPatch(false)
      }
    },
    [activeVenture, fetchVentures, ventureParam],
  )

  const handleStageTaskSwarm = useCallback(
    async (taskId: PlaybookTaskId) => {
      const targetProjectId = activeVenture?.projectId ?? arrival?.projectId ?? null
      if (!targetProjectId || stagingTaskId) return
      setStagingTaskId(taskId)
      setPlaybookError(null)
      try {
        const res = await fetch(
          `/api/ventures/${encodeURIComponent(targetProjectId)}/playbook`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stage_task_swarm", taskId }),
          },
        )
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          brief?: { id?: string }
          playbook?: HydratedVenturePlaybook
          error?: string
        }
        if (!res.ok) {
          setPlaybookError(data.error ?? "Could not stage swarm brief.")
          return
        }
        if (data.playbook) setActiveVenture(data.playbook)
        if (data.brief?.id) setFocusBriefId(data.brief.id)
        setSwarmRefreshKey((k) => k + 1)
        scrollToSwarm()
      } catch {
        setPlaybookError("Could not reach the server to stage swarm brief.")
      } finally {
        setStagingTaskId(null)
      }
    },
    [activeVenture?.projectId, arrival?.projectId, scrollToSwarm, stagingTaskId],
  )

  const handleStageCustomMission = useCallback(
    async (missionId: string) => {
      const targetProjectId = activeVenture?.projectId ?? arrival?.projectId ?? null
      if (!targetProjectId || stagingCustomMissionId) return
      setStagingCustomMissionId(missionId)
      setPlaybookError(null)
      try {
        const res = await fetch(
          `/api/ventures/${encodeURIComponent(targetProjectId)}/playbook`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stage_custom_mission", missionId }),
          },
        )
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          brief?: { id?: string }
          playbook?: HydratedVenturePlaybook
          error?: string
        }
        if (!res.ok) {
          setPlaybookError(data.error ?? "Could not stage custom mission swarm.")
          return
        }
        if (data.playbook) setActiveVenture(data.playbook)
        if (data.brief?.id) setFocusBriefId(data.brief.id)
        setSwarmRefreshKey((k) => k + 1)
        scrollToSwarm()
      } catch {
        setPlaybookError("Could not reach the server to stage swarm brief.")
      } finally {
        setStagingCustomMissionId(null)
      }
    },
    [activeVenture?.projectId, arrival?.projectId, scrollToSwarm, stagingCustomMissionId],
  )

  const handleOpenChiefWorkshop = useCallback(async () => {
    const targetProjectId = activeVenture?.projectId ?? arrival?.projectId ?? null
    if (!targetProjectId) {
      router.push("/assistant")
      return
    }
    setOpeningChief(true)
    setPlaybookError(null)
    try {
      const res = await fetch(
        `/api/ventures/${encodeURIComponent(targetProjectId)}/playbook`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "iron_out_idea" }),
        },
      )
      const data = (await res.json().catch(() => ({}))) as {
        assistantUrl?: string
        error?: string
      }
      if (res.ok && data.assistantUrl) {
        router.push(data.assistantUrl)
        return
      }
      setPlaybookError(data.error ?? "Could not open Chief workshop.")
    } catch {
      setPlaybookError("Could not reach the server to open Chief workshop.")
    } finally {
      setOpeningChief(false)
    }
  }, [activeVenture?.projectId, arrival?.projectId, router])

  const handleFocusBrief = useCallback(
    (briefId: string) => {
      setFocusBriefId(briefId)
      scrollToSwarm()
    },
    [scrollToSwarm],
  )

  useEffect(() => {
    const targetId =
      ventureParam === "all"
        ? "__all__"
        : ventureParam ?? arrival?.projectId ?? null
    const request = new AbortController()
    void fetchVentures(targetId, request.signal).finally(() => {
      if (!request.signal.aborted) setVenturesLoading(false)
    })
    return () => request.abort()
  }, [ventureParam, arrival?.projectId, fetchVentures])

  useEffect(() => {
    let cancelled = false
    fetch("/api/workspace", { cache: "no-store" })
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{
              viewerId?: string
              workspaceId?: string
              building?: string
              mainGoal?: string
            }>)
          : null,
      )
      .then((ws) => {
        if (cancelled || !ws?.workspaceId) return
        if (boardScope && boardScope !== ws.viewerId + ":" + ws.workspaceId) return
        const next = consumeLaunchArrival(ws.workspaceId, ws.building || ws.mainGoal || "")
        if (next) setArrival(next)
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [boardScope])

  const dismissArrival = useCallback(() => {
    setArrival((current) => {
      if (current) clearLaunchArrival(current.workspaceId)
      return null
    })
  }, [])

  const latestRefresh = useRef(0)
  const fetchMeta = useCallback(async () => {
    const refresh = ++latestRefresh.current
    const [taskRes, projRes, readyRes, pnlRes] = await Promise.allSettled([
      fetch("/api/tasks", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/projects", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/connect/readiness", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/pnl", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    ])
    if (refresh !== latestRefresh.current) return
    const missing: string[] = []
    if (taskRes.status !== "fulfilled" || !Array.isArray(taskRes.value)) missing.push("tasks")
    if (projRes.status !== "fulfilled" || !Array.isArray(projRes.value)) missing.push("projects")
    setUnavailable(missing)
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
  const riskRepo = !unavailable.includes("projects") && repos.find(repo => needsInspection(repo.latestRun))

  return (
    <div
      className={`relative mx-auto pb-24 pt-2 sm:px-5 lg:px-8 ${
        activeTab === "projects" || reviewBriefId ? "max-w-[860px]" : "max-w-[1120px]"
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
          {loading ? "Syncing workspace" : unavailable.length
            ? "Couldn’t refresh " + unavailable.join(" and ")
            : "Workspace"}
        </span>
        <span
          className="font-mono text-[10.5px] uppercase tracking-[0.08em]"
          style={{ color: "#6b6b73" }}
        >
          {getFormattedDate()}
        </span>
      </div>

      {unavailable.length > 0 && (
        <div role="status" className="flex items-center justify-between gap-2 text-sm text-[var(--dock-ink-2)]">
          Some data may be missing or out of date.
          <button className="min-h-11 underline" onClick={() => void fetchMeta()}>Retry</button>
        </div>
      )}
      {/* Header + View Switcher */}
      <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
            Work
          </h1>
          <p className="mt-1.5 text-[14px]" style={{ color: "var(--dock-ink-2)" }}>
            {activeTab === "projects" ? "Build a tool, work on a repository or review your week." : "Run a crew, manage tasks and review your projects."}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Work views"
          className="flex w-full shrink-0 self-start rounded-[8px] border p-1 sm:w-auto"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id
            const badge =
              tab.id === "board" && !unavailable.includes("tasks") && openTaskCount > 0
                ? openTaskCount
                : tab.id === "projects" && !ventureError && ventures.length > 0
                  ? ventures.length
                  : null
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onKeyDown={event => {
                  const tabs = event.currentTarget.parentElement?.querySelectorAll("button")
                  if (!tabs) return
                  const index = TABS.indexOf(tab)
                  const keys: Record<string, number> = {
                    ArrowLeft: (index + tabs.length - 1) % tabs.length,
                    ArrowRight: (index + 1) % tabs.length,
                    Home: 0, End: tabs.length - 1,
                  }
                  if (!Object.hasOwn(keys, event.key)) return
                  event.preventDefault()
                  const next = tabs[keys[event.key]]
                  next.focus()
                  next.click()
                }}
                onClick={() => setTab(tab.id)}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded-[6px] px-1 sm:px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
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

      {/* Venture switcher bar on Swarms tab */}
      {activeTab === "swarms" && !reviewBriefId && (
        <div className="mt-6">
          {ventureError ? <p role="alert">Couldn’t refresh the venture list. Reload before assigning work.</p> : <VentureSwitcher
            ventures={ventures}
            activeProjectId={activeVenture?.projectId ?? null}
            onSelect={selectVenture}
            loading={venturesLoading}
          />}
        </div>
      )}

      {/* One-time post-onboarding arrival card */}
      {arrival && !reviewBriefId && (
        <LaunchCard
          goal={arrival.goal}
          onDismiss={dismissArrival}
          onIronOutIdea={() => setWorkshopOpen(true)}
          onStageSwarm={() => void handleStageTaskSwarm("market-teardown")}
          stagingSwarm={stagingTaskId === "market-teardown"}
          conversationId={arrival.conversationId ?? activeVenture?.conversationId ?? null}
          readiness={readiness}
        />
      )}

      {/* Inline Idea Workshop drawer when sharpening a venture */}
      {activeTab === "swarms" && activeVenture && (
        <IdeaWorkshopDrawer
          open={workshopOpen}
          playbook={activeVenture}
          saving={savingPatch}
          openingChief={openingChief}
          onClose={() => setWorkshopOpen(false)}
          onSave={handleSavePlaybookPatch}
          onOpenChiefWorkshop={() => void handleOpenChiefWorkshop()}
        />
      )}

      {/* Playbook error banner */}
      {playbookError && activeTab === "swarms" && (
        <div
          role="alert"
          className="mt-4 rounded-[8px] border px-4 py-2.5 text-[13px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "rgba(240, 185, 185, 0.3)",
            color: "#f0b9b9",
          }}
        >
          {playbookError}
        </div>
      )}

      {/* Golden-path setup bar when Inference is not connected yet (external beta invitees) */}
      {!arrival && !reviewBriefId && readiness && !readiness.inference.ready && activeTab === "swarms" && (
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

      {activeTab === "swarms" && !reviewBriefId && <VenturePnlStrip data={pnlSummary} />}

      {/* Clickable Risk -> War Room banner (only rendered when a repo needs attention) */}
      {riskRepo && !reviewBriefId && activeTab === "swarms" && (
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
        <div ref={swarmSectionRef}>
          <SwarmPanel
            key={reviewBriefId ?? "recent"}
            reviewBriefId={reviewBriefId}
            boardScope={boardScope}
            onScopeChanged={refreshScope}
            autoProposeLaunch={Boolean(arrival) && !venturesLoading && !ventureError && (!arrival?.projectId || arrival.projectId === activeVenture?.projectId)}
            composerInputRef={swarmComposerRef}
            activeProjectId={activeVenture?.projectId ?? null}
            activeVentureName={activeVenture?.name ?? null}
            activeVentureGoal={activeVenture?.goal ?? null}
            refreshKey={swarmRefreshKey}
            focusBriefId={focusBriefId}
            onQuickStageTask={(taskId) => void handleStageTaskSwarm(taskId)}
            stagingQuickTaskId={stagingTaskId}
          />
        </div>
      )}

      {/* 4-Stage Venture Launch Playbook (Idea -> Identity -> Build -> Sell) */}
      {activeTab === "swarms" && !reviewBriefId && activeVenture && (
        <div className="mt-6">
          <VenturePlaybook
            playbook={activeVenture}
            stagingTaskId={stagingTaskId}
            stagingCustomMissionId={stagingCustomMissionId}
            savingPatch={savingPatch}
            onOpenWorkshop={() => setWorkshopOpen(true)}
            onStageTaskSwarm={(taskId) => void handleStageTaskSwarm(taskId)}
            onStageCustomMission={(missionId) => void handleStageCustomMission(missionId)}
            onSavePatch={handleSavePlaybookPatch}
            onFocusBrief={handleFocusBrief}
          />
        </div>
      )}

      {/* Tab 2: Board */}
      {activeTab === "board" && (
        <div className="mt-6">
          <TasksBoard scope={boardScope} onScopeChange={refreshScope} />
        </div>
      )}

      {/* Tab 3: Projects */}
      {activeTab === "projects" && (
        <section aria-label="Projects and CI health" className="mt-6">
          {replay}
          <WeeklyReview key={searchParams.get("review") ?? "new"} id={searchParams.get("review")} />
          <div className="mb-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[16px] font-medium">Your Dock projects</h2>
              <Link href="/work?venture=all" className="text-[13px] underline underline-offset-4">
                Open workspace briefs
              </Link>
            </div>
            {ventureError ? <p role="alert">Couldn’t refresh projects. Reload to try again.</p> : venturesLoading ? (
              <p role="status" className="text-[13px] text-zinc-400">Finding your projects…</p>
            ) : ventures.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {ventures.map(project => (
                  <Link
                    href={`/work?venture=${encodeURIComponent(project.projectId)}`}
                    key={project.projectId}
                    className="min-w-0 rounded-xl border border-white/10 p-4 hover:bg-white/5"
                  >
                    <div className="truncate font-medium">{project.name}</div>
                    <p className="mt-1 line-clamp-2 text-[13px] text-zinc-400">{project.goal}</p>
                    <div className="mt-3 text-[12px] text-zinc-300">Open project and review briefs →</div>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-[14px] text-zinc-400">
                Start with a decision about work already in progress.{" "}
                <Link className="underline underline-offset-4" href="/work?venture=all">Write a first brief</Link>
              </p>
            )}
          </div>
          <h2 className="mb-3 text-[16px] font-medium">Connected repositories</h2>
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
          ) : unavailable.includes("projects") ? (
            <p role="status" className="text-sm">Repository status unavailable.</p>
          ) : repos.length === 0 ? (
            <div
              className="rounded-[10px] border p-6"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
              }}
            >
              <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
                No repositories returned
              </p>
              <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
                Connect GitHub in <Link href="/settings" className="underline">Settings</Link> to see build status and open pull requests here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {repos.map((repo) => {
                const label = checkLabel(repo.latestRun)
                const color = needsInspection(repo.latestRun) ? "#f0b9b9"
                  : label === "Passed" ? "var(--dock-ready)" : "var(--dock-ink-2)"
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
                          style={{ color }}
                        >
                          <span
                            aria-hidden="true"
                            className="h-[5px] w-[5px] rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          {label}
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

export default function WorkClient({ replay, boardScope }: { replay?: React.ReactNode; boardScope?: string | null }) {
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
      <WorkInner boardScope={boardScope} replay={replay} />
    </Suspense>
  )
}
