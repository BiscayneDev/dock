"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { decisionInboxKey, deepLinkNeedsAllFilter, pinDeepLinkedItem, readDeepLinkId } from "@/lib/dock-deep-links"
import { RecentArtifacts } from "./RecentArtifacts"
import { DecisionCard } from "./DecisionCard"
import type { InboxCardItem, InboxCounts, InboxResponse } from "./types"

type InboxFilter = "all" | "needs-you" | "running" | "done"

const FILTERS: Array<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "needs-you", label: "Needs you" },
  { id: "running", label: "Running" },
  { id: "done", label: "Done" },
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

function statusChip(label: string, tone: "ready" | "error" | "muted") {
  const dotColor =
    tone === "ready"
      ? "var(--dock-ready)"
      : tone === "error"
        ? "#f0b9b9"
        : "#6b6b73"
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px]"
      style={{
        color: tone === "error" ? "#f0b9b9" : "var(--dock-ink)",
        borderColor: "var(--dock-line-2)",
      }}
      role="status"
    >
      <span
        aria-hidden="true"
        className="h-[5px] w-[5px] rounded-full"
        style={{ backgroundColor: dotColor }}
      />
      {label}
    </span>
  )
}

function AlertCard({
  item,
  onChanged,
}: {
  item: InboxCardItem
  onChanged: () => Promise<void> | void
}) {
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

function BriefCard({
  item,
  onChanged,
}: {
  item: InboxCardItem
  onChanged: () => Promise<void> | void
}) {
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

function RunCard({ item }: { item: InboxCardItem }) {
  const tone =
    item.status === "failed" || item.status === "cancelled"
      ? "error"
      : item.status === "succeeded"
        ? "ready"
        : "muted"
  return (
    <li
      className="flex flex-col gap-2 rounded-[10px] border p-4"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.045em]" style={{ color: "var(--dock-ink-2)" }}>
          Run
        </span>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {relative(item.updatedAt)}
        </span>
      </header>
      <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
        {item.title}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {statusChip(item.status, tone)}
        <Link
          href="/work"
          className="text-[12.5px] underline-offset-4 hover:underline"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Inspect in Work -&gt;
        </Link>
      </div>
    </li>
  )
}

function MessageCard({ item }: { item: InboxCardItem }) {
  return (
    <li
      className="flex flex-col gap-1.5 rounded-[10px] border p-4"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.045em]" style={{ color: "var(--dock-ink-2)" }}>
          {item.kind}
        </span>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {relative(item.createdAt)}
        </span>
      </header>
      <p className="text-[13.5px] leading-[1.55]" style={{ color: "var(--dock-ink)" }}>
        {item.summary}
      </p>
    </li>
  )
}

function InboxInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const urlFilter = normalizeInboxFilter(searchParams.get("filter"))
  const deepLinkId = readDeepLinkId(searchParams.get("d"))
  const deepLinkKey = decisionInboxKey(deepLinkId)

  const [filter, setFilter] = useState<InboxFilter>(urlFilter)
  const [search, setSearch] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [data, setData] = useState<InboxResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setFilter(urlFilter)
  }, [urlFilter])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(search.trim()), 180)
    return () => clearTimeout(t)
  }, [search])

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

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/inbox?filter=${filter}&q=${encodeURIComponent(debouncedQuery)}`, {
        cache: "no-store",
      })
      const json = (await res.json()) as InboxResponse & { error?: string }
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the inbox.")
    } finally {
      setLoading(false)
    }
  }, [filter, debouncedQuery])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const counts: InboxCounts = data?.counts ?? { all: 0, "needs-you": 0, running: 0, done: 0 }
  const items = pinDeepLinkedItem(data?.items ?? [], deepLinkKey)

  // Deep link (?d=<decisionId>): widen a narrowed filter once when the target is not in view,
  // then scroll it into view once. Without ?d= nothing here runs.
  const widenedRef = useRef(false)
  const scrolledRef = useRef(false)
  useEffect(() => {
    if (!deepLinkId || !data || widenedRef.current) return
    if (deepLinkNeedsAllFilter(data.items, deepLinkKey, filter)) {
      widenedRef.current = true
      selectFilter("all")
    }
  }, [data, deepLinkId, deepLinkKey, filter, selectFilter])
  useEffect(() => {
    if (!deepLinkId || scrolledRef.current) return
    const el = document.querySelector(`[data-decision-id="${deepLinkId}"]`)
    if (el) {
      scrolledRef.current = true
      el.scrollIntoView({ block: "center", behavior: "smooth" })
    }
  }, [data, deepLinkId])

  return (
    <div
      className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-5 pb-24 pt-2 lg:px-8"
      data-testid="inbox"
    >
      <header className="flex flex-col gap-1.5">
        <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
          Inbox
        </h1>
        <p className="text-[14px]" style={{ color: "var(--dock-ink-2)" }}>
          Review the work. Tell Chief what to change.
        </p>
      </header>

      {filter === "all" && !debouncedQuery && !deepLinkId && <RecentArtifacts />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter inbox"
          className="flex flex-wrap gap-1 rounded-[8px] border p-1"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          {FILTERS.map((f) => {
            const active = filter === f.id
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => selectFilter(f.id)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: active ? "var(--dock-selection)" : "transparent",
                  color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
                  fontWeight: active ? 500 : 400,
                }}
              >
                <span>{f.label}</span>
                {!loading && (
                  <span className="font-mono text-[10.5px] tabular-nums" style={{ color: "#6b6b73" }}>
                    {counts[f.id]}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter decisions and runs…"
          aria-label="Search inbox"
          className="min-h-[36px] min-w-[200px] flex-1 rounded-[8px] border px-3 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 sm:max-w-[260px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            color: "var(--dock-ink)",
            borderColor: "var(--dock-line)",
          }}
        />
      </div>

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
      ) : items.length === 0 ? (
        <div
          className="rounded-[10px] border px-6 py-9"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
            Inbox clear
          </p>
          <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            Proposed swarm briefs, money-gate approvals, and completed run outcomes appear here when they need your decision.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => {
            if (item.type === "decision")
              return (
                <DecisionCard
                  key={item.key}
                  item={item}
                  onChanged={load}
                  highlighted={deepLinkKey !== null && item.key.toLowerCase() === deepLinkKey}
                />
              )
            if (item.type === "alert") return <AlertCard key={item.key} item={item} onChanged={load} />
            if (item.type === "brief") return <BriefCard key={item.key} item={item} onChanged={load} />
            if (item.type === "run") return <RunCard key={item.key} item={item} />
            return <MessageCard key={item.key} item={item} />
          })}
        </ul>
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
