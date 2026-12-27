"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import { inboxBuild, inboxPreviewDocument } from "@/lib/inbox-build"
import { INLINE_PREVIEW_SANDBOX } from "@/lib/html-preview-pure"
import { overview, subject, threadHref } from "@/lib/inbox-overview"
import { ArrowUpRight, ChevronDown, CircleCheck, CircleDashed, CircleAlert, Search } from "lucide-react"
import { filterInbox, searchInbox } from "@/lib/inbox-query"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import {
  decisionInboxKey,
  deepLinkNeedsAllFilter,
  pinDeepLinkedItem,
  readDeepLinkId,
} from "@/lib/dock-deep-links"
import { RecentArtifacts } from "./RecentArtifacts"
import { DecisionCard } from "./DecisionCard"
import type { InboxCardItem, InboxCounts, InboxResponse } from "./types"

type InboxFilter = "all" | "needs-you" | "running" | "done"

const FILTERS: Array<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "needs-you", label: "Needs you" },
  { id: "running", label: "Ongoing" },
  { id: "done", label: "History" },
]

const POLL_MS = 15_000

function normalizeInboxFilter(raw: string | null): InboxFilter {
  if (raw === "needs-you" || raw === "running" || raw === "done") return raw
  return "all"
}

function relative(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return "—"
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (s < 60) return "just now"
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

function AlertCard({ item, onChanged }: { item: InboxCardItem; onChanged: () => Promise<void> | void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const id = String(item.raw?.id ?? "")
  const severity = String(item.raw?.severity ?? "info")

  async function setStatus(status: "acknowledged" | "resolved" | "snoozed") {
    if (busy) return
    setBusy(status)
    setError(null)
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        setError(data.error ?? "Could not update the alert.")
        return
      }
      await onChanged()
    } catch {
      setError("Could not reach the server.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <li
      className="flex flex-col gap-2.5 rounded-[10px] border p-4"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: severity === "critical" ? "rgba(240, 185, 185, 0.28)" : "var(--dock-line)",
      }}
    >
      <header className="flex items-center justify-between gap-2">
        <span
          className="font-mono text-[11px] uppercase tracking-[0.045em]"
          style={{ color: severity === "critical" ? "#f0b9b9" : "var(--dock-ink-2)" }}
        >
          Alert · {severity}
        </span>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {relative(item.updatedAt)}
        </span>
      </header>
      <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
        {item.title}
      </p>
      {item.summary ? (
        <p className="text-[13px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
          {item.summary}
        </p>
      ) : null}
      {error ? (
        <p className="text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => void setStatus("resolved")}
          disabled={busy !== null}
          className="dock-action disabled:opacity-50"
        >
          Resolve
        </button>
        <button
          type="button"
          onClick={() => void setStatus("acknowledged")}
          disabled={busy !== null}
          className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
          style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
        >
          Acknowledge
        </button>
        <button
          type="button"
          onClick={() => void setStatus("snoozed")}
          disabled={busy !== null}
          className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
          style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
        >
          Snooze
        </button>
      </div>
    </li>
  )
}

function BriefCard({ item, onChanged }: { item: InboxCardItem; onChanged: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = String(item.raw?.id ?? "")
  const actionable = item.status === "proposed"

  async function act(path: "approve" | "cancel") {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/briefs/${encodeURIComponent(id)}/${path}`, { method: "POST" })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        setError(data.error ?? "Could not update the brief.")
        return
      }
      await onChanged()
    } catch {
      setError("Could not reach the server.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <li
      className="flex flex-col gap-2.5 rounded-[10px] border p-4"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      <header className="flex items-center justify-between gap-2">
        <span
          className="font-mono text-[11px] uppercase tracking-[0.045em]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Brief · {item.status}
        </span>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {relative(item.updatedAt)}
        </span>
      </header>
      <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
        {item.title}
      </p>
      {item.summary ? (
        <p className="whitespace-pre-wrap text-[13px] leading-[1.55]" style={{ color: "var(--dock-ink-2)" }}>
          {item.summary}
        </p>
      ) : null}
      {typeof item.raw?.budgetCents === "number" ? (
        <p className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          Cap ${((item.raw.budgetCents as number) / 100).toFixed(2)} · {item.kind}
        </p>
      ) : null}
      {error ? (
        <p className="text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {item.status==="failed" && item.title.startsWith("Revise ") && <a className="dock-action" href={"/home?revision="+encodeURIComponent(id)}>Review retry options</a>}
        {actionable && (
          <>
            <button
              type="button"
              onClick={() => void act("approve")}
              disabled={busy}
              className="dock-action disabled:opacity-50"
            >
              Approve brief
            </button>
            <button
              type="button"
              onClick={() => void act("cancel")}
              disabled={busy}
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink-2)" }}
            >
              Dismiss
            </button>
          </>
        )}
        <Link
          href="/work"
          className="inline-flex min-h-[34px] items-center px-2 text-[12.5px] font-medium underline-offset-4 hover:underline [@media(pointer:coarse)]:min-h-[44px]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Inspect in Work -&gt;
        </Link>
      </div>
    </li>
  )
}

function BuildDetails({ build, items }: {
  build: NonNullable<ReturnType<typeof inboxBuild>>
  items: InboxCardItem[]
}) {
  const [previous, setPrevious] = useState(false)
  const parent = build.parentRunId && items.find(row => row.type === "run" && row.runId === build.parentRunId)
  const prior = parent ? inboxBuild(parent)?.html : null
  const comparing = previous && !!prior
  const html = comparing ? prior : build.html
  return (
    <div className="space-y-3 pb-5 text-sm leading-relaxed sm:pl-7">
      {build.request && (
        <div>
          <p className="text-xs font-medium text-[var(--dock-ink-2)]">Your request</p>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{build.request}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {prior && build.html ? (
          <div role="group" aria-label="Preview version" className="flex rounded-lg border border-[var(--dock-line)] p-1">
            {["Current", "Previous"].map((label, index) => (
              <button
                type="button"
                key={label}
                aria-pressed={comparing === (index === 1)}
                onClick={() => setPrevious(index === 1)}
                className="min-h-9 rounded-md px-3 text-xs text-[var(--dock-ink-2)] aria-pressed:bg-[var(--dock-selection)] aria-pressed:text-[var(--dock-ink)]"
              >
                {label}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-xs text-[var(--dock-ink-2)]">{html ? "Interactive preview" : "Preview unavailable"}</span>
        )}
        <Link href={build.href ?? "/work"} prefetch={false} className="dock-action inline-flex items-center gap-1">
          {build.href ? "Open in Tinker" : "Open Work"} <ArrowUpRight aria-hidden size={14} />
        </Link>
      </div>
      {html && (
        <iframe
          title={`${build.title} · ${comparing ? "Previous" : "Current"} preview`}
          sandbox={INLINE_PREVIEW_SANDBOX}
          referrerPolicy="no-referrer"
          srcDoc={inboxPreviewDocument(html)}
          className="block h-[min(65dvh,580px)] min-h-80 w-full rounded-xl border border-[var(--dock-line)] bg-white"
        />
      )}
    </div>
  )
}

function ActivityRow({ item, items, children }: { item: InboxCardItem; items?: InboxCardItem[]; children?: React.ReactNode }) {
  const build = inboxBuild(item)
  const [open, setOpen] = useState(false)
  const payload = item.raw?.payload as { prompt?: unknown } | undefined
  const failed = item.status === "failed"
  const Icon = failed || item.needsHuman ? CircleAlert : item.group === "running" ? CircleDashed : CircleCheck
  const thread = threadHref(item)
  const title = build ? build.title : children
    ? subject(null, item.title)
    : item.needsHuman && item.type === "run"
      ? item.title
      : subject(payload?.prompt, item.summary || item.title)
  const agent =
    item.type === "message" ? item.title : item.kind === "run" ? "Task" : item.kind.replaceAll("_", " ")
  const status = item.status === "succeeded" ? "Completed" : item.status.replaceAll("_", " ")
  return (
    <li className="border-b border-[var(--dock-line)] last:border-0">
      <button
        type="button"
        data-inbox-row
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex w-full items-center gap-3 rounded-md py-3.5 text-left hover:bg-[var(--dock-panel)]"
      >
        <Icon
          aria-hidden
          size={16}
          className={`shrink-0 ${failed ? "text-[#f0b9b9]" : "text-[var(--dock-ink-2)]"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">{title}</span>
          <span className="mt-1 block truncate text-xs text-[var(--dock-ink-2)]">
            {build ? `${build.parentRunId ? "Revision" : "Build"} ${build.html ? "ready to try" : "completed"} · ${agent}` : `${agent} · ${status}`}
          </span>
        </span>
        <time dateTime={item.updatedAt} className="shrink-0 text-xs tabular-nums text-[var(--dock-ink-2)]">
          {relative(item.updatedAt)}
        </time>
        <ChevronDown aria-hidden size={15} className={open ? "rotate-180" : ""} />
      </button>
      {open &&
        (build ? (
          <BuildDetails build={build} items={items ?? []} />
        ) : children ? (
          <ul className="pb-4">{children}</ul>
        ) : (
          <div className="space-y-3 pb-5 pl-7 text-sm leading-relaxed">
            {item.summary && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.summary}</p>}
            <Link
              className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4"
              href={thread ?? (item.type === "run" ? "/work" : "/assistant")}
            >
              {thread ? "Continue conversation" : item.type === "run" ? "Open Work" : "Talk to Chief"}
              <ArrowUpRight size={14} />
            </Link>
          </div>
        ))}
    </li>
  )
}

function UnavailableDecision() {
  return <p role="status">This decision is unavailable in the current inbox. Check the link or return to Inbox.</p>
}

// Keep in sync with isDecided in lib/decisions (which imports Node crypto).
const settledStatuses = new Set([
  "approved", "edited_accepted", "answered", "changes_requested", "reassigned", "escalated", "expired",
])

function validHistory(item: InboxCardItem | undefined, id: string, scope: string): item is InboxCardItem {
  const optionalText = (v: unknown) => v == null || typeof v === "string"
  return item?.type === "decision" && item.key === decisionInboxKey(id) && item.raw?.id === id &&
    typeof item.raw.workspaceId === "string" && typeof item.raw.ownerId === "string" &&
    item.raw.workspaceId + ":" + item.raw.ownerId === scope &&
    settledStatuses.has(item.status) && item.status === item.raw.status &&
    ["approval", "review", "question", "blocker"].includes(item.kind) &&
    typeof item.title === "string" && typeof item.summary === "string" && typeof item.updatedAt === "string" &&
    optionalText(item.artifactHash) && optionalText(item.artifactRef) && optionalText(item.raw.reason) &&
    Array.isArray(item.raw.verdicts) && item.raw.verdicts.every(v =>
      v?.decisionId === id && typeof v.id === "string" && typeof v.artifactHash === "string" &&
      typeof v.verdict === "string" && typeof v.status === "string" && typeof v.createdAt === "string" &&
      optionalText(v.actorId) && optionalText(v.reason) && optionalText(v.note))
}

// Only mounted for a successful aggregate miss. Keyed by scope and ID so no
// previous card survives navigation, sign-out or a new list match.
function DecisionHistory({ id, scope, snapshot }: { id: string; scope: string; snapshot: InboxResponse }) {
  const [result, setResult] = useState<{ item: InboxCardItem; snapshot: InboxResponse } | "missing" | "error" | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const generation = useRef(0)
  useEffect(() => {
    const ticket = ++generation.current
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && ticket === generation.current
    void (async () => {
      try {
        const response = await fetch("/api/inbox?historicalDecision=" + id, {
          cache: "no-store", signal: controller.signal, headers: { "X-Dock-Inbox-Scope": scope },
        })
        if (!current()) return
        if ([401, 403, 404].includes(response.status)) return setResult("missing")
        if (!response.ok) throw Error()
        const { item, historyScope } = await response.json() as { item?: InboxCardItem; historyScope?: string }
        if (!current()) return
        if (scope !== historyScope || !validHistory(item, id, scope)) return setResult("missing")
        setResult({ item, snapshot })
      } catch {
        if (current()) setResult("error")
      }
    })()
    return () => controller.abort()
  }, [id, scope, snapshot])

  const focusedOnce = useRef(false)
  const visible = typeof result === "object" && result !== null
  useEffect(() => {
    if (!visible || focusedOnce.current) return
    focusedOnce.current = true
    if (document.activeElement === document.body)
      list.current?.querySelector<HTMLElement>("[data-decision-id]")?.focus()
  }, [visible])

  if (!result) return <p role="status">Loading decision history…</p>
  if (result === "missing") return <UnavailableDecision />
  if (result === "error") return <p role="alert">Could not load decision history. Refresh to try again.</p>
  return (
    <>
      <ul ref={list} className="[overflow-wrap:anywhere]">
        <DecisionCard item={result.item} highlighted readOnly onChanged={() => {}} />
      </ul>
      {result.snapshot !== snapshot && (
        <p role="status" className="text-sm text-[var(--dock-ink-2)]">Showing the last confirmed decision. Refreshing history…</p>
      )}
    </>
  )
}

function InboxInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const urlFilter = normalizeInboxFilter(searchParams.get("filter"))
  const targets = searchParams.getAll("d")
  const linked = targets.length > 0
  const deepLinkId = targets.length === 1 && targets[0] === targets[0].trim() ? readDeepLinkId(targets[0]) : null
  const deepLinkKey = decisionInboxKey(deepLinkId)

  const [filter, setFilter] = useState<InboxFilter>(urlFilter)
  const [search, setSearch] = useState("")
  const query = search.trim()
  const [data, setData] = useState<InboxResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setFilter(urlFilter)
  }, [urlFilter])

  const selectFilter = useCallback(
    (next: InboxFilter) => {
      setFilter(next)
      const params = new URLSearchParams(searchParams.toString())
      if (next === "all") params.delete("filter")
      else params.set("filter", next)
      const qs = params.toString()
      router.replace(`/inbox${qs ? `?${qs}` : ""}`, { scroll: false })
    },
    [router, searchParams],
  )

  const pending = useRef(0)
  const load = useCallback(async () => {
    const generation = ++pending.current
    try {
      const res = await fetch("/api/inbox?filter=all&q=", {
        cache: "no-store",
      })
      const json = (await res.json()) as InboxResponse & { error?: string }
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      if (pending.current !== generation) return
      setData(json)
      setError(null)
    } catch (e) {
      if (pending.current === generation)
        setError(e instanceof Error ? e.message : "Could not load the inbox.")
    } finally {
      if (pending.current === generation) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const counts: InboxCounts = data?.counts ?? { all: 0, "needs-you": 0, running: 0, done: 0 }
  const matches = filterInbox(searchInbox(data?.items ?? [], query), filter) as InboxCardItem[]
  const items = pinDeepLinkedItem(matches, deepLinkKey)

  // Deep link (?d=<decisionId>): widen a narrowed filter once when the target is not in view,
  // then scroll it into view once. Without ?d= nothing here runs.
  const focused = deepLinkKey && data?.items.find(item => item.key.toLowerCase() === deepLinkKey)
  const widenedRef = useRef(false)
  const scrolledRef = useRef<string | null>(null)
  useEffect(() => {
    if (!deepLinkId || !data || widenedRef.current) return
    if (deepLinkNeedsAllFilter(filterInbox(data.items, filter), deepLinkKey, filter)) {
      widenedRef.current = true
      selectFilter("all")
    }
  }, [data, deepLinkId, deepLinkKey, filter, selectFilter])
  useEffect(() => {
    // History handles its own initial focus. A poll must not move focus out of its audit trail.
    if (!focused || !deepLinkId || scrolledRef.current === deepLinkId) return
    const el = document.querySelector(`[data-decision-id="${deepLinkId}"]`)
    if (el) {
      scrolledRef.current = deepLinkId
      if (el instanceof HTMLElement) el.focus({ preventScroll: true })
      if (el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" })
    }
  }, [focused, deepLinkId])

  const home = filter === "all" && !query && !linked
  const { attention, active, recent } = overview(items)
  const complete =
    !error && data?.sources.decisions && data.sources.runs && data.sources.briefs && data.sources.messages
  const rows = (entries: InboxCardItem[]) => (
    <ul>
      {entries.map((item) => {
        const highlighted = deepLinkKey !== null && item.key.toLowerCase() === deepLinkKey
        const card =
          item.type === "decision" ? (
            <DecisionCard key={item.key} item={item} onChanged={load} highlighted={highlighted} />
          ) : item.type === "alert" ? (
            <AlertCard key={item.key} item={item} onChanged={load} />
          ) : item.type === "brief" ? (
            <BriefCard key={item.key} item={item} onChanged={load} />
          ) : null
        if (card)
          return item.group === "needs-you" || highlighted ? (
            card
          ) : (
            <ActivityRow item={item} key={item.key}>
              {card}
            </ActivityRow>
          )
        return <ActivityRow key={item.key} item={item} items={data?.items} />
      })}
    </ul>
  )
  const section = (label: string, entries: InboxCardItem[], key: InboxFilter) =>
    entries.length ? (
      <section>
        <div className="flex items-center justify-between">
          <h2 className="py-2 text-[15px] font-semibold">{label}</h2>
          {counts[key] > entries.length && (
            <button
              type="button"
              className="min-h-11 text-xs text-[var(--dock-ink-2)] hover:underline"
              onClick={() => selectFilter(key)}
            >
              View all {counts[key]} →
            </button>
          )}
        </div>
        {rows(entries)}
      </section>
    ) : null
  return (
    <div
      className="mx-auto flex w-full max-w-[820px] flex-col gap-4 px-0 pb-24 pt-3 sm:gap-6 sm:px-5 text-[var(--dock-ink)] lg:px-8"
      data-testid="inbox"
      onKeyDown={(event) => {
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof HTMLElement)
        )
          return
        const row = event.target.closest("[data-inbox-row]")
        if (!row) return
        const keys = ["j", "k", "ArrowUp", "ArrowDown"]
        if (!keys.includes(event.key)) return
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-inbox-row]"),
        )
        const index = buttons.findIndex((b) => b === row)
        event.preventDefault()
        buttons[index + (event.key === "j" || event.key === "ArrowDown" ? 1 : -1)]?.focus()
      }}
    >
      {linked ? (
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="dock-entry-title">Decision</h1>
          <Link className="inline-flex min-h-11 items-center gap-2 text-sm underline" href="/inbox">
            All inbox items
          </Link>
        </header>
      ) : <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="dock-entry-title">Inbox</h1>
        <Link
          href="/assistant?prefill=Summarize%20my%20latest%20workspace%20updates%20and%20highlight%20decisions%20that%20need%20me."
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--dock-ink)] px-4 text-sm font-medium text-[var(--dock-panel)]"
        >
          Brief me <ArrowUpRight aria-hidden size={15} />
        </Link>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dock-line)]">
        <div role="group" aria-label="Filter inbox" className="flex max-w-full gap-4 overflow-x-auto">
          {FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => selectFilter(id)}
              className="min-h-11 shrink-0 border-b-2 border-transparent text-[13px] text-[var(--dock-ink-2)] aria-pressed:border-current aria-pressed:text-[var(--dock-ink)]"
            >
              {id === "all" && !query ? "Overview" : label}
              {id === "needs-you" && counts[id] > 0 ? ` · ${counts[id]}` : ""}
            </button>
          ))}
        </div>
        <label className="flex min-h-11 items-center gap-2 text-[var(--dock-ink-2)]">
          <Search size={14} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search inbox"
            aria-label="Search inbox"
            className="w-36 bg-transparent text-sm"
          />
        </label>
      </div>

      </>}
      {error ? (
        <p
          className="rounded-[10px] border px-4 py-3 text-[13px]"
          style={{
            color: "#f0b9b9",
            backgroundColor: "var(--dock-panel)",
            borderColor: "rgba(240, 185, 185, 0.28)",
          }}
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {data?.signedIn && !complete && !error && (
        <p role="status">Some updates may be missing. Check Work for outstanding requests.</p>
      )}
      {data?.signedIn === false ? (
        <div
          className="rounded-[10px] border px-6 py-9 text-[13.5px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
            color: "var(--dock-ink-2)",
          }}
        >
          Sign in to inspect your decision queue.
        </div>
      ) : loading ? (
        <div
          className="flex items-center gap-2.5 rounded-[10px] border px-5 py-7 text-[13.5px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
            color: "var(--dock-ink-2)",
          }}
          role="status"
        >
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 animate-spin rounded-full border border-current border-t-transparent motion-reduce:animate-none"
          />
          Loading inbox…
        </div>
      ) : linked ? (
        error ? null : focused ? rows([focused]) : deepLinkId && data?.signedIn && data.historyScope ? (
          <DecisionHistory key={data.historyScope + ":" + deepLinkId}
            id={deepLinkId} scope={data.historyScope} snapshot={data} />
        ) : <UnavailableDecision />
      ) : home ? (
        <>
          {complete && attention.length === 0 && (
            <p className="flex items-center gap-2 text-sm text-[var(--dock-ink-2)]">
              <CircleCheck size={16} aria-hidden />
              No decisions waiting on you.
            </p>
          )}
          {section("Needs you", attention, "needs-you")}
          <RecentArtifacts />
          {section("Latest updates", recent, "done")}
          {active.length > 0 && (
            <details className="border-t border-[var(--dock-line)]">
              <summary className="cursor-pointer py-4 text-sm font-medium text-[var(--dock-ink-2)]">
                Ongoing work · {counts.running}
              </summary>
              {rows(active)}
              {counts.running > active.length && (
                <button
                  type="button"
                  className="min-h-11 text-sm hover:underline"
                  onClick={() => selectFilter("running")}
                >
                  View all {counts.running} →
                </button>
              )}
            </details>
          )}
        </>
      ) : items.length ? (
        rows(items)
      ) : (
        <p className="text-sm text-[var(--dock-ink-2)]">
          {query ? "No matching updates." : "No updates here right now."}
        </p>
      )}
    </div>
  )
}

export function InboxClient() {
  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-[820px] px-5 pb-24 pt-8 text-[13.5px] lg:px-8"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Loading inbox…
        </div>
      }
    >
      <InboxInner />
    </Suspense>
  )
}
