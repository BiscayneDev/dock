"use client"

import { useEffect, useMemo, useState } from "react"
import {
  formatCritiqueProvenanceBadge,
  readStoredCrossModelCritique,
  type CrossModelCritique,
} from "@/lib/critic-gate"
import type { InboxCardItem } from "./types"

// One decision card: artifact + rationale + options inline, one verdict per click, audit trail visible.
// All writes go through PATCH /api/decisions/:id, which enforces expiry, artifact-hash binding,
// reviewer != producer and the reason requirement for changes_requested.

const KIND_LABEL: Record<string, string> = {
  approval: "Approval",
  review: "Review",
  question: "Question",
  blocker: "Blocker",
}

const STATUS_STYLE: Record<string, { color: string; label: string }> = {
  pending: { color: "var(--dock-ink)", label: "Waiting for you" },
  approved: { color: "var(--dock-ready)", label: "Approved" },
  edited_accepted: { color: "var(--dock-ready)", label: "Edited & accepted" },
  changes_requested: { color: "var(--dock-ink-2)", label: "Changes requested" },
  reassigned: { color: "var(--dock-ink-2)", label: "Reassigned" },
  escalated: { color: "#f0b9b9", label: "Escalated" },
  answered: { color: "var(--dock-ready)", label: "Answered" },
  snoozed: { color: "#6b6b73", label: "Snoozed" },
  expired: { color: "#6b6b73", label: "Expired" },
}

const SNOOZE_CHOICES = [
  { label: "1 hour", ms: 60 * 60 * 1000 },
  { label: "24 hours", ms: 24 * 60 * 60 * 1000 },
  { label: "7 days", ms: 7 * 24 * 60 * 60 * 1000 },
]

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

function extractGithubUrlFromVerdicts(
  verdicts: Array<{ note?: string | null }>,
): string | null {
  for (let i = verdicts.length - 1; i >= 0; i -= 1) {
    const note = verdicts[i]?.note
    if (typeof note !== "string") continue
    const match = /https:\/\/github\.com\/[^\s)]+/.exec(note)
    if (match?.[0]) return match[0]
  }
  return null
}

export function DecisionCard({
  item,
  onChanged,
  critique: critiqueProp,
}: {
  item: InboxCardItem
  onChanged: () => Promise<void> | void
  critique?: CrossModelCritique | null
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [executedUrl, setExecutedUrl] = useState<string | null>(null)
  const [mode, setMode] = useState<"" | "changes" | "answer" | "reassign" | "escalate" | "snooze">("")
  const [text, setText] = useState("")
  const [snoozeMs, setSnoozeMs] = useState(SNOOZE_CHOICES[1].ms)
  const [loadedCritique, setLoadedCritique] = useState<CrossModelCritique | null>(null)

  const id = String(item.raw?.id ?? item.key.split(":")[1] ?? "")
  const runId =
    item.runId ??
    (typeof item.raw?.requestedByRun === "string" ? item.raw.requestedByRun : null) ??
    (typeof item.raw?.requested_by_run === "string" ? item.raw.requested_by_run : null)

  const inlineCritique = useMemo(() => {
    if (critiqueProp) return critiqueProp
    const fromRaw = readStoredCrossModelCritique(item.raw?.critique)
    if (fromRaw) return fromRaw
    const rawPayload =
      item.raw?.payload && typeof item.raw.payload === "object"
        ? (item.raw.payload as Record<string, unknown>)
        : null
    if (rawPayload) {
      const fromPayload = readStoredCrossModelCritique(rawPayload.critique)
      if (fromPayload) return fromPayload
    }
    if (Array.isArray(item.raw?.events)) {
      for (let i = item.raw.events.length - 1; i >= 0; i -= 1) {
        const ev = item.raw.events[i] as { kind?: unknown; data?: unknown } | null
        if (ev?.kind === "cross_model_critique") {
          const fromEvent = readStoredCrossModelCritique(ev.data)
          if (fromEvent) return fromEvent
        }
      }
    }
    return null
  }, [critiqueProp, item.raw])

  useEffect(() => {
    if (inlineCritique || !runId) return
    let cancelled = false
    void fetch(`/api/runs/${encodeURIComponent(runId)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { run?: { payload?: Record<string, unknown> }; events?: Array<{ kind?: string; data?: unknown }> } | null) => {
        if (cancelled || !body) return
        const fromRunPayload = readStoredCrossModelCritique(body.run?.payload?.critique)
        if (fromRunPayload) {
          setLoadedCritique(fromRunPayload)
          return
        }
        if (Array.isArray(body.events)) {
          for (let i = body.events.length - 1; i >= 0; i -= 1) {
            const ev = body.events[i]
            if (ev?.kind === "cross_model_critique") {
              const fromEv = readStoredCrossModelCritique(ev.data)
              if (fromEv) {
                setLoadedCritique(fromEv)
                return
              }
            }
          }
        }
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [inlineCritique, runId])

  const effectiveCritique = inlineCritique ?? loadedCritique
  const status = item.status
  const actionable = status === "pending"
  const verdicts = (item.raw?.verdicts ?? []) as Array<{
    id: string
    verdict: string
    status: string
    artifactHash: string
    actorId?: string | null
    reason?: string | null
    note?: string | null
    createdAt: string
  }>
  const options = Array.isArray(item.raw?.options) ? item.raw.options : []
  const isGithubAction =
    typeof item.artifactRef === "string" &&
    (item.artifactRef.startsWith("github:issue:") || item.artifactRef.startsWith("github:pr:"))
  const githubArtifactUrl = executedUrl ?? extractGithubUrlFromVerdicts(verdicts)

  async function send(verdict: string, extra: Record<string, unknown> = {}) {
    if (busy) return
    setBusy(verdict)
    setError(null)
    try {
      const res = await fetch(`/api/decisions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verdict,
          ...(item.artifactHash ? { artifactHash: item.artifactHash } : {}),
          ...extra,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        executed?: { url?: string }
      }
      if (!res.ok) {
        setError(data.error ?? "Could not record the verdict.")
        return
      }
      if (data.executed?.url) {
        setExecutedUrl(data.executed.url)
      }
      setMode("")
      setText("")
      await onChanged()
    } catch {
      setError("Could not reach the server. Try again.")
    } finally {
      setBusy(null)
    }
  }

  function openMode(next: typeof mode) {
    setError(null)
    setMode((current) => (current === next ? "" : next))
    setText("")
  }

  const chip = STATUS_STYLE[status] ?? { color: "var(--dock-ink-2)", label: status }

  return (
    <li
      className="flex flex-col gap-3 rounded-[10px] border p-4 sm:p-5"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
      data-testid="decision-card"
      data-decision-id={id}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.04em]"
            style={{
              color: "var(--dock-ink)",
              borderColor: "var(--dock-line-2)",
            }}
          >
            {isGithubAction ? "GitHub action" : (KIND_LABEL[item.kind] ?? item.kind)}
          </span>
          <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
            {relative(item.updatedAt)}
          </span>
        </div>
        <span className="font-mono text-[11px]" style={{ color: chip.color }} role="status">
          {chip.label}
        </span>
      </header>

      <div className="flex flex-col gap-1.5">
        <p className="text-[14.5px] font-medium leading-snug" style={{ color: "var(--dock-ink)" }}>
          {item.title}
        </p>
        {effectiveCritique ? (
          <p
            className="font-mono text-[11px] tabular-nums"
            style={{ color: "#6b6b73" }}
            data-testid="decision-critique-provenance"
            title={effectiveCritique.summary}
          >
            {formatCritiqueProvenanceBadge(effectiveCritique)}
          </p>
        ) : null}
        {item.summary ? (
          <pre
            className="max-h-[280px] overflow-auto whitespace-pre-wrap rounded-[8px] border p-3 font-mono text-[12px] leading-[1.55]"
            style={{
              backgroundColor: "var(--dock-canvas)",
              borderColor: "var(--dock-line)",
              color: "var(--dock-ink-2)",
            }}
          >
            {item.summary}
          </pre>
        ) : null}
      </div>

      {item.artifactRef || item.artifactHash ? (
        <dl
          className="grid grid-cols-1 gap-x-6 gap-y-1 rounded-[8px] border p-3 font-mono text-[11px] sm:grid-cols-2"
          style={{
            backgroundColor: "var(--dock-canvas)",
            borderColor: "var(--dock-line)",
            color: "#6b6b73",
          }}
        >
          {item.artifactRef ? (
            <>
              <dt>Artifact</dt>
              <dd className="break-all" style={{ color: "var(--dock-ink-2)" }}>
                {item.artifactRef}
              </dd>
            </>
          ) : null}
          {item.artifactHash ? (
            <>
              <dt>SHA-256</dt>
              <dd className="break-all" style={{ color: "var(--dock-ink-2)" }} title={item.artifactHash}>
                {item.artifactHash.slice(0, 16)}…
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {githubArtifactUrl ? (
        <div>
          <a
            href={githubArtifactUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ready)",
            }}
          >
            Open on GitHub -&gt;
          </a>
        </div>
      ) : null}

      {options.length > 0 && (
        <ul className="flex flex-col gap-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
          {options.map((o) => (
            <li key={o.id} className="flex flex-col">
              <span className="font-medium" style={{ color: "var(--dock-ink)" }}>
                {o.label}
              </span>
              {o.description ? (
                <span className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                  {o.description}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {item.raw?.reason ? (
        <p className="text-[12.5px]" style={{ color: "#6b6b73" }}>
          {String(item.raw.reason)}
        </p>
      ) : null}

      {error ? (
        <p className="text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
          {error}
        </p>
      ) : null}

      {actionable && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {item.kind === "question" ? (
              <button
                type="button"
                onClick={() => openMode("answer")}
                disabled={busy !== null}
                className="dock-action disabled:opacity-50"
              >
                Answer
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void send("approve")
                }
                disabled={busy !== null}
                className="dock-action disabled:opacity-50"
              >
                {busy === "approve"
                  ? isGithubAction
                    ? "Executing on GitHub…"
                    : "Approving…"
                  : isGithubAction
                    ? "Approve & execute on GitHub"
                    : "Approve"}
              </button>
            )}
            <button
              type="button"
              onClick={() => openMode("changes")}
              disabled={busy !== null}
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
            >
              Request changes
            </button>
            {item.kind !== "question" && !isGithubAction && (
              <button
                type="button"
                onClick={() => void send("edit_accept", { note: text || undefined })}
                disabled={busy !== null}
                className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
                style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
              >
                Edit &amp; accept
              </button>
            )}
            <button
              type="button"
              onClick={() => openMode("snooze")}
              disabled={busy !== null}
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
            >
              Snooze
            </button>
          </div>

          {mode === "changes" && (
            <div
              className="flex flex-col gap-2 rounded-[8px] border p-3"
              style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
            >
              <label htmlFor={`changes-${id}`} className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                What should change? A reason is required.
              </label>
              <textarea
                id={`changes-${id}`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={3}
                className="w-full rounded-[8px] border p-2 text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--dock-panel)",
                  color: "var(--dock-ink)",
                  borderColor: "var(--dock-line-2)",
                }}
              />
              <button
                type="button"
                onClick={() => void send("request_changes", { reason: text })}
                disabled={busy !== null || text.trim().length === 0}
                className="min-h-[36px] self-start rounded-[8px] border px-3 text-[12.5px] font-medium disabled:opacity-50"
                style={{
                  backgroundColor: "var(--dock-selection)",
                  color: "var(--dock-ink)",
                  borderColor: "var(--dock-line-2)",
                }}
              >
                Send request for changes
              </button>
            </div>
          )}

          {mode === "answer" && (
            <div
              className="flex flex-col gap-2 rounded-[8px] border p-3"
              style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
            >
              <label htmlFor={`answer-${id}`} className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                Your answer (required).
              </label>
              <textarea
                id={`answer-${id}`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={3}
                className="w-full rounded-[8px] border p-2 text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--dock-panel)",
                  color: "var(--dock-ink)",
                  borderColor: "var(--dock-line-2)",
                }}
              />
              <button
                type="button"
                onClick={() => void send("answer", { note: text })}
                disabled={busy !== null || text.trim().length === 0}
                className="dock-action self-start disabled:opacity-50"
              >
                Send answer
              </button>
            </div>
          )}

          {mode === "snooze" && (
            <div
              className="flex flex-wrap items-center gap-2 rounded-[8px] border p-3"
              style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
            >
              <select
                aria-label="Snooze for"
                value={snoozeMs}
                onChange={(e) => setSnoozeMs(Number(e.target.value))}
                className="rounded-[8px] border px-2.5 py-1.5 text-[13px]"
                style={{
                  backgroundColor: "var(--dock-panel)",
                  color: "var(--dock-ink)",
                  borderColor: "var(--dock-line-2)",
                }}
              >
                {SNOOZE_CHOICES.map((c) => (
                  <option key={c.ms} value={c.ms}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  void send("snooze", { snoozeUntil: new Date(Date.now() + snoozeMs).toISOString() })
                }
                disabled={busy !== null}
                className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium disabled:opacity-50"
                style={{
                  backgroundColor: "var(--dock-selection)",
                  color: "var(--dock-ink)",
                  borderColor: "var(--dock-line-2)",
                }}
              >
                Snooze
              </button>
            </div>
          )}
        </div>
      )}

      {verdicts.length > 0 && (
        <details className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
          <summary className="cursor-pointer">Audit trail ({verdicts.length})</summary>
          <ol className="mt-2 flex flex-col gap-1.5">
            {verdicts.map((v) => (
              <li key={v.id} className="flex flex-col gap-0.5">
                <span style={{ color: "var(--dock-ink-2)" }}>
                  {v.verdict} · {v.status} · {relative(v.createdAt)}
                </span>
                <span>
                  artifact {v.artifactHash.slice(0, 12)}… · actor {v.actorId ? v.actorId.slice(0, 8) : "system"}
                </span>
                {v.reason ? <span>reason: {v.reason}</span> : null}
                {v.note ? <span style={{ color: "var(--dock-ink-2)" }}>{v.note}</span> : null}
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  )
}
