"use client"

import { crewUpdate, type CrewProgress } from "@/lib/home-crew"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { useEffect, useRef, useState } from "react"
import { ArrowRight, Check, Loader2, ScrollText, X } from "lucide-react"
import { agentLabel } from "@/lib/tasks"
import styles from "./Station.module.css"

// Task / Swarm Brief cards and the project ledger (central thread v1 + Chief executive tools).
// Proposed briefs stay at $0.00 spent until the owner approves inline or opens Work to stream all 4 specialists live.

export type BriefState = "proposed" | "approved" | "running" | "succeeded" | "failed" | "cancelled"

export interface AssignmentView {
  agentKey: string
  prompt: string
  skills: string[]
  requiresProposal?: boolean
}

export interface BriefView {
  conversationId?: string | null
  projectId?: string | null
  progress?: CrewProgress & { queued?:boolean; awaitingApproval?:boolean; partial?:boolean; meteredCostUsd?:number|null }
  id: string
  runId?: string | null
  agentKey: string
  assignments: AssignmentView[]
  goal: string
  context: string
  deliverables: string[]
  budgetCents: number
  riskFlags: string[]
  state: BriefState
  outputSummary: string
  error: string | null
  updatedAt: string
}

export interface LedgerView {
  id: string
  kind: string
  agentKey: string
  summary: string
  costCents: number | null
  createdAt: string
}

const STATE_LABEL: Record<BriefState, string> = {
  proposed: "Proposed",
  approved: "Approved",
  running: "Running",
  succeeded: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
}

const RISK_LABEL: Record<string, string> = {
  spends_money: "Spends money",
  contacts_people: "Contacts people",
  publishes_externally: "Publishes externally",
  deletes_data: "Deletes data",
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`

// One card per brief continues to own its existing progress poll, including
// when another brief is selected. No second status cache or polling loop.
type ThreadWork = {
  conversationId: string
  projectId: string | null
  selected: boolean
  select: () => void
  result?: { runId: string; label: string; open: () => void }
  paused: boolean
}

export type BriefComposer = {
  conversationId: string
  projectId: string | null
  blocked?: string
  draft: (text: string) => void
}

function followUp(brief: BriefView) {
  const proposal = brief.state === "proposed"
  return [
    proposal ? "Stage one new brief for review. Leave the original proposal pending."
      : "Help me plan a follow-up in chat. Leave the current work unchanged.",
    `Original brief #${brief.id.slice(0,8)} · ${brief.goal}`,
    ...brief.assignments.map(a => agentLabel(a.agentKey) + " assignment · " + a.prompt),
    ...brief.deliverables.map(item => "Deliverable · " + item),
    "Specialist budget cap · " + money(brief.budgetCents),
    "",
    proposal ? "Requested changes — " : "My question — ",
  ].join("\n")
}

export function BriefCard({ briefId, onSettled, home, onChange, worklist, composer }: {
  home?: boolean
  onChange?: () => void
  briefId: string
  onSettled?: () => void
  worklist?: ThreadWork
  composer?: BriefComposer
}) {
  const conversationId = worklist?.conversationId
  const projectId = worklist?.projectId
  const router = useRouter()
  const [brief, setBrief] = useState<BriefView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [confirming, setConfirming] = useState(false)
  const [stale, setStale] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let loading = false
    async function load() {
      if (loading || cancelled) return
      if (timer) clearTimeout(timer)
      loading = true
      try {
        const res = await fetch(`/api/briefs/${briefId}?progress=1`, { cache: "no-store" })
        if (cancelled) return
        if ([401,403,404].includes(res.status)) {
          setBrief(null)
          setError("This brief is unavailable.")
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as BriefView
        if (cancelled) return
        if (data.id !== briefId || (conversationId && (data.conversationId !== conversationId || data.projectId !== projectId))) {
          setBrief(null)
          setError("This brief is unavailable.")
          return
        }
        if (!Object.hasOwn(STATE_LABEL,data.state)) throw Error("Invalid response")
        setConfirming(false)
        setStale(false)
        setError(last => last === "This brief is unavailable." ? null : last)
        setBrief(data)
        if (data.state === "approved" || data.state === "running") timer = setTimeout(load, home ? 2200 : 4000)
        else if (data.state === "proposed") timer = setTimeout(load, 15000)
      } catch {
        if (!cancelled) { setStale(true); timer=setTimeout(load,5000) }
      } finally { loading = false }
    }
    if (!busy) {
      void load()
      window.addEventListener("focus", load)
    }
    return () => {
      cancelled = true
      window.removeEventListener("focus", load)
      if (timer) clearTimeout(timer)
    }
  }, [briefId,reload,home,busy,conversationId,projectId])

  const notified = useRef("")
  const refresh = useRef(onSettled)
  useEffect(() => { refresh.current = onSettled }, [onSettled])
  const settledState = brief?.state
  const swarm = (brief?.assignments.length ?? 0) > 1
  useEffect(() => {
    if (!settledState || !["succeeded","failed","cancelled"].includes(settledState)) return
    const key = briefId + settledState
    if (notified.current !== key) {
      notified.current = key
      refresh.current?.()
    }
    // Single-specialist settlement follows receipt persistence. Multi-run results may lag.
    if (!swarm || settledState === "cancelled") return
    const timer = setTimeout(() => refresh.current?.(), 3000)
    return () => clearTimeout(timer)
  }, [briefId, settledState, swarm])

  async function decide(action: "approve" | "cancel") {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/briefs/${briefId}/${action}`, { method: "POST" })
      const data = (await res.json().catch(() => ({}))) as { error?: string; brief?: BriefView }
      if (!res.ok) {
        setError(data.error ?? "Could not update this brief.")
        return
      }
      if (worklist) return // the scoped poll below reconciles even a lost acknowledgement
      if (data.brief) setBrief(data.brief)
      else {
        const refreshed = await fetch(`/api/briefs/${briefId}?progress=1`, { cache: "no-store" })
        if (refreshed.ok) setBrief((await refreshed.json()) as BriefView)
      }
    } catch {
      setError("Could not confirm the result. Check Work before retrying.")
    } finally {
      if (worklist) setConfirming(true)
      setReload(n=>n+1)
      onChange?.()
      setBusy(false)
    }
  }

  if (!brief || (worklist && (brief.conversationId !== conversationId || brief.projectId !== projectId))) {
    return (
      <div
        className="rounded-[12px] border p-4 text-[13px]"
        style={{ borderColor: "var(--dock-line)", backgroundColor: "var(--dock-surface)", color: "var(--dock-ink-3)" }}
      >
        {error ?? (stale ? "Connection interrupted. Reconnecting…" : "Loading swarm brief…")}
      </div>
    )
  }

  const work = readDeepLinkId(briefId) ? `/work?brief=${briefId}` : "/work"
  const proposed = brief.state === "proposed"
  const live = brief.state === "approved" || brief.state === "running"
  const inThread = composer && brief.conversationId === composer.conversationId && brief.projectId === composer.projectId
  const interrupted = brief.state === "approved" && brief.runId === null && brief.assignments.length <= 1
  const queued = live && brief.progress?.queued
  const waiting = live && brief.progress?.awaitingApproval
  const status = waiting ? "Needs approval" : queued ? "Queued" : STATE_LABEL[brief.state]
  const progressText = brief.state === "failed" && brief.progress?.decision
    ? "Work stopped. A staged change still needs review."
    : waiting ? "Waiting for an owner decision."
    : interrupted ? "Approval recorded. Check the handoff before retrying."
    : queued ? "Waiting for a worker."
    : brief.state === "succeeded" && !brief.progress?.decision ? "Work finished. Inspect the result in Work."
    : crewUpdate(brief.state, brief.progress)
  const isSwarm = brief.assignments.length >= 2
  const run = brief.assignments.length === 1 && readDeepLinkId(brief.runId)
  const result = !stale && brief.state === "succeeded" && run && worklist?.result?.runId === run
    ? worklist.result : undefined
  const retryRevision = home && brief.state==="failed" && brief.context.startsWith("Revision of ") && !brief.goal.startsWith("Retry ·") && !brief.progress?.decision
  async function retry(){
    setBusy(true)
    try{
      const res=await fetch("/api/briefs/"+briefId+"/retry",{method:"POST"})
      if(!res.ok)throw Error()
      const data=await res.json()
      router.push("/home?revision="+encodeURIComponent(data.id))
    }catch{setError("Couldn’t prepare another pass. No work started.");setBusy(false)}
  }

  const detail = (
    <section
      aria-label={`Swarm brief: ${brief.goal}`}
      className="flex flex-col gap-3 rounded-[12px] border p-4"
      style={{ borderColor: "var(--dock-line-2)", backgroundColor: "var(--dock-surface)" }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <span
          className="rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em]"
          style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink-2)" }}
        >
          {isSwarm ? `${brief.assignments.length}-specialist swarm brief` : `Task · ${agentLabel(brief.agentKey)}`}
        </span>
        <span className="flex items-center gap-1.5 font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
          {brief.state === "running" || brief.state === "approved" ? (
            <Loader2 size={12} className="animate-spin" />
          ) : brief.state === "succeeded" ? (
            <Check size={12} />
          ) : brief.state === "failed" || brief.state === "cancelled" ? (
            <X size={12} />
          ) : null}
          {stale && "Last known · "}{status}
        </span>
      </header>

      {stale && <p role="status" className="text-sm">Connection interrupted. Reconnecting…</p>}
      {brief.progress?.partial && <p role="status" className="text-sm">Some activity is unavailable.</p>}
      {(home || brief.progress) && !proposed && brief.state !== "cancelled" && (
        <div className="rounded-xl bg-[var(--dock-canvas)] p-4 text-[var(--dock-ink)]">
          <p role="status" className="text-base font-medium">{retryRevision?"The crew stopped before saving a new draft. You can try again with the same feedback.":progressText}</p>
          {brief.progress?.decision && <Link href={"/inbox?d="+brief.progress.decision} className="dock-action mt-3 inline-flex items-center gap-2 px-3 py-2 text-sm">Review in Inbox <ArrowRight size={15}/></Link>}
          {!!brief.progress?.steps.length && <details className="mt-2 text-xs">
            <summary className="cursor-pointer">Behind the scenes</summary>
            <ol className="mt-2 list-inside list-decimal">{brief.progress.steps.map((step,i)=><li key={i}>{step.replaceAll("_"," ")}</li>)}</ol>
          </details>}
        </div>
      )}
      <p className="text-[15px] font-medium leading-snug tracking-[-0.01em]" style={{ color: "var(--dock-ink)" }}>
        {brief.goal}
      </p>

      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]" style={{ color: "var(--dock-ink-3)" }}>
        {brief.assignments.length > 0 && (
          <span>Crew: {brief.assignments.map((a) => agentLabel(a.agentKey)).join(" · ")}</span>
        )}
        {inThread && <span>· #{brief.id.slice(0,8)}</span>}
        <span>· Cap {money(brief.budgetCents)}</span>
        {!proposed && <span>{brief.progress?.meteredCostUsd == null ? "Cost unavailable" :
          "Metered samples · $" + brief.progress.meteredCostUsd.toLocaleString("en-US", {maximumFractionDigits:6})}</span>}
        {brief.riskFlags.map((flag) => (
          <span
            key={flag}
            className="rounded border px-1.5 py-0.5"
            style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink-2)" }}
          >
            {RISK_LABEL[flag] ?? flag}
          </span>
        ))}
      </div>

      {!home && (proposed || live) && <details className="text-sm leading-relaxed [overflow-wrap:anywhere]" key={briefId}>
        <summary className="cursor-pointer font-medium">Assignments &amp; deliverables</summary>
        {brief.assignments.map((assignment,i) => (
          <div key={i} className="mt-3">
            <h4 className="font-medium">{agentLabel(assignment.agentKey)}</h4>
            <p className="whitespace-pre-wrap">{assignment.prompt}</p>
            {assignment.requiresProposal && <p>Requires a proposal for review.</p>}
            {!!assignment.skills?.length && <p>Skills · {assignment.skills.join(", ")}</p>}
          </div>
        ))}
        {!!brief.deliverables.length && <>
          <h4 className="mt-3 font-medium">Deliverables</h4>
          <ol className="list-decimal pl-5">{brief.deliverables.map((item,i) =>
            <li key={i} className="whitespace-pre-wrap">{item}</li>)}</ol>
        </>}
      </details>}
      {inThread && (proposed || live) && <div className="border-t border-[var(--dock-line)] pt-3 text-sm">
        <button type="button" className="font-medium underline underline-offset-4 disabled:opacity-50"
          disabled={busy || stale || confirming || !!composer.blocked}
          onClick={()=>composer.draft(followUp(brief))}>
          {proposed ? "Request changes" : "Draft follow-up"}
        </button>
        <p className="mt-1 text-[var(--dock-ink-2)]">
          {composer.blocked || (proposed ? "Edit before sending. This proposal stays pending."
            : "Current work continues. Your draft won’t change it.")}
        </p>
      </div>}
      {home && proposed && <p className="text-xs text-[var(--ink-2)]">The cap covers specialist runs. Chief synthesis is metered separately.</p>}
      {brief.state === "succeeded" && brief.outputSummary && (
        <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]" style={{ color: "var(--dock-ink-2)" }}>
          {brief.outputSummary}
        </p>
      )}
      {retryRevision && <button type="button" disabled={busy || stale || confirming} className="dock-action" onClick={retry}>Review retry budget</button>}
      {!retryRevision && brief.state === "failed" && brief.error && (
        <p className="text-[13px]" style={{ color: "var(--dock-danger)" }}>
          {brief.error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {worklist && run && !result && !stale && brief.state === "succeeded" && <>
          <span className="text-sm">No matching result in this chat.</span>
          {onSettled && <button type="button" className="text-sm underline" onClick={onSettled}>Refresh result</button>}
        </>}
        {result && <button type="button" className="dock-action text-sm" disabled={worklist?.paused}
          onClick={result.open}>{result.label}</button>}
        {worklist && run && <Link prefetch={false} className="text-sm underline" href={"/work?run="+run}>Run details</Link>}
        {interrupted && (
          <button type="button" className="dock-action text-sm" disabled={busy || stale || confirming}
            onClick={() => decide("approve")}>{busy ? "Checking…" : "Resume approved handoff"}</button>
        )}
        {proposed ? (
          <>
            {!home && <Link
              href={work}
              className="dock-action inline-flex items-center gap-1.5 text-[13px]"
            >
              Open &amp; stream in Work
              <ArrowRight size={13} />
            </Link>}
            <button
              type="button"
              disabled={busy || stale || confirming}
              onClick={() => decide("approve")}
              className="rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50"
              style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
            >
              {busy ? "Updating…" : home ? "Approve & run · "+money(brief.budgetCents)+" cap" : "Approve in background"}
            </button>
            <button
              type="button"
              disabled={busy || stale || confirming}
              onClick={() => decide("cancel")}
              className="rounded-[8px] px-2.5 py-1.5 text-[12px] hover:bg-[var(--dock-selection)] disabled:opacity-50"
              style={{ color: "var(--dock-ink-3)" }}
            >
              Dismiss
            </button>
          </>
        ) : (
          <Link
            href={work}
            className="inline-flex items-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition-colors hover:bg-[var(--dock-selection)]"
            style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
          >
            Inspect in Work
            <ArrowRight size={12} />
          </Link>
        )}
      </div>

      {brief.assignments.length > 0 && (
        <details
          className="rounded-[8px] border px-3 py-2"
          style={{ borderColor: "var(--dock-line)", backgroundColor: "var(--dock-canvas)" }}
        >
          <summary className="cursor-pointer font-mono text-[11px]" style={{ color: "var(--dock-ink-3)" }}>
            Inspect {brief.assignments.length} specialist assignments
          </summary>
          <div className="mt-2.5 flex flex-col gap-2">
            {brief.assignments.map((a, i) => (
              <div key={i} className="border-t pt-2 first:border-t-0 first:pt-0" style={{ borderColor: "var(--dock-line)" }}>
                <p className="font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                  {agentLabel(a.agentKey)}{a.skills.length > 0 ? ` · ${a.skills.join(", ")}` : ""}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed" style={{ color: "var(--dock-ink-3)" }}>
                  {a.prompt}
                </p>
              </div>
            ))}
          </div>
        </details>
      )}

      {error && (
        <p role="alert" className="text-[12px]" style={{ color: "var(--dock-danger)" }}>
          {error}
        </p>
      )}
    </section>
  )
  if (!worklist) return detail
  const phase = stale ? "Last known · " + status : brief.progress?.decision ? "Review needed"
    : interrupted ? "Check handoff" : brief.progress?.partial ? status + " · Partial" : status
  return <>
    <button type="button" className={styles.job} aria-pressed={worklist.selected}
      onClick={worklist.select} title={brief.goal}>
      <span>{brief.goal}</span>
      <small>{phase}<br />#{brief.id.slice(0,8)}</small>
    </button>
    {worklist.selected && <div className="order-last mt-3">{detail}</div>}
  </>
}

const KIND_LABEL: Record<string, string> = {
  brief_proposed: "Proposed",
  brief_cancelled: "Cancelled",
  run_started: "Delegated",
  run_succeeded: "Done",
  run_failed: "Failed",
}

interface SpendView {
  capCents: number | null
  spentCents: number
  reservedCents: number
}

function SpendControl({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [spend, setSpend] = useState<SpendView | null>(null)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/projects/${projectId}/spend`, { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as SpendView) : null))
      .then((data) => {
        if (!cancelled && data) {
          setSpend(data)
          setDraft(data.capCents === null ? "" : String(data.capCents / 100))
        }
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [projectId, refreshKey])

  async function save(capCents: number | null) {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/spend`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capCents }),
      })
      const data = (await res.json().catch(() => ({}))) as SpendView & { error?: string }
      if (!res.ok) {
        setError(data.error ?? "Could not save the cap.")
        return
      }
      setSpend(data)
    } catch {
      setError("Network error. The cap was not changed.")
    } finally {
      setSaving(false)
    }
  }

  if (!spend) return null
  const used = spend.spentCents + spend.reservedCents
  const over = spend.capCents !== null && used > spend.capCents
  return (
    <div
      className="flex flex-col gap-2 rounded-[12px] border p-3 text-[13px]"
      style={{ borderColor: "var(--dock-line)" }}
    >
      <p style={{ color: over ? "var(--dock-danger)" : "var(--dock-ink-2)" }}>
        This month: {money(spend.spentCents)} spent · {money(spend.reservedCents)} reserved
        {spend.capCents !== null ? ` · cap ${money(spend.capCents)}` : " · no cap"}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
          Monthly cap $
          <input
            inputMode="decimal"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="none"
            aria-label="Monthly spend cap in dollars"
            className="w-24 rounded-md border bg-transparent px-2 py-1 text-[13px]"
            style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink)" }}
          />
        </label>
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            const trimmed = draft.trim()
            if (trimmed === "") return save(null)
            const dollars = Number(trimmed)
            if (!Number.isFinite(dollars) || dollars < 0) {
              setError("Enter a dollar amount, or leave blank for no cap.")
              return
            }
            return save(Math.round(dollars * 100))
          }}
          className="rounded-full px-3 py-1 text-[12px] font-medium hover:bg-white/5 disabled:opacity-50"
          style={{ color: "var(--dock-ink)" }}
        >
          {saving ? "Saving…" : "Save cap"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[12px]" style={{ color: "var(--dock-danger)" }}>
          {error}
        </p>
      )}
    </div>
  )
}

export function LedgerPanel({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [entries, setEntries] = useState<LedgerView[] | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    fetch(`/api/ledger?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as LedgerView[]) : []))
      .then((data) => {
        if (!cancelled) setEntries(data)
      })
      .catch(() => {
        if (!cancelled) setEntries([])
      })
    return () => {
      cancelled = true
    }
  }, [open, projectId, refreshKey])

  return (
    <div className="mx-auto w-full max-w-[680px] px-6">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
        style={{ color: "var(--dock-ink-3)" }}
      >
        <ScrollText size={12} /> Ledger &amp; spend
      </button>
      {open && (
        <div className="mt-2">
          <SpendControl projectId={projectId} refreshKey={refreshKey} />
        </div>
      )}
      {open && (
        <ol className="mt-2 flex flex-col gap-2 border-l pl-4" style={{ borderColor: "var(--dock-line)" }}>
          {entries === null && (
            <li className="text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
              Loading…
            </li>
          )}
          {entries?.length === 0 && (
            <li className="text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
              No tasks yet. Delegated tasks and their outcomes appear here.
            </li>
          )}
          {entries?.map((e) => (
            <li key={e.id} className="text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
              <span className="font-medium" style={{ color: "var(--dock-ink)" }}>
                {KIND_LABEL[e.kind] ?? e.kind}
              </span>{" "}
              · {e.agentKey} · {e.summary}
              {e.costCents !== null && e.costCents > 0 && (
                <span style={{ color: "var(--dock-ink-3)" }}> · {money(e.costCents)}</span>
              )}
              <span className="block text-[11px]" style={{ color: "var(--dock-ink-3)" }}>
                {new Date(e.createdAt).toLocaleString()}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
