"use client"

import { useEffect, useMemo, useState } from "react"
import {
  evaluateCriticHardGate,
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
  snoozed: { color: "var(--dock-ink-2)", label: "Snoozed" },
  expired: { color: "var(--dock-ink-2)", label: "Expired" },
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
  highlighted = false,
  readOnly = false,
}: {
  item: InboxCardItem
  onChanged: () => Promise<void> | void
  critique?: CrossModelCritique | null
  /** Deep-linked from Dinghy (/inbox?d=<id>): hairline highlight. */
  highlighted?: boolean
  readOnly?: boolean
}) {
  const [confirmOverride, setConfirmOverride] = useState(false)
  const [serverP0, setServerP0] = useState<string[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [executedUrl, setExecutedUrl] = useState<string | null>(null)
  const [mode, setMode] = useState<"" | "changes" | "answer" | "reassign" | "escalate" | "snooze">("")
  const [text, setText] = useState("")
  const [snoozeMs, setSnoozeMs] = useState(SNOOZE_CHOICES[1].ms)
  const [checking,setChecking]=useState(false)
  const [loadedCritique, setLoadedCritique] = useState<CrossModelCritique | null>(null)

  const id = String(item.raw?.id ?? item.key.split(":")[1] ?? "")
  const runId =
    item.runId ??
    (typeof item.raw?.requestedByRun === "string" ? item.raw.requestedByRun : null) ??
    (typeof item.raw?.requested_by_run === "string" ? item.raw.requested_by_run : null)

  const inlineCritique = useMemo(() => {
    if (readOnly) return null
    if (critiqueProp) return readStoredCrossModelCritique(critiqueProp)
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
  }, [readOnly, critiqueProp, item.raw])

  useEffect(() => {
    if (readOnly || inlineCritique || !runId) return
    let cancelled = false
    let poll: ReturnType<typeof setTimeout> | undefined
    const check = () => void fetch(`/api/runs/${encodeURIComponent(runId)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { run?: { status?:string; payload?: Record<string, unknown> }; events?: Array<{ kind?: string; data?: unknown }> } | null) => {
        if (cancelled || !body) return
        const active = ["running","queued","leased"].includes(body.run?.status??"")
        setChecking(active)
        if(active)poll=setTimeout(check,3000)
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
      .catch(() => {if(!cancelled)setChecking(false)})
    check()
    return () => {
      clearTimeout(poll)
      cancelled = true
    }
  }, [readOnly, inlineCritique, runId])

  const effectiveCritique = inlineCritique ?? loadedCritique
  // Task 6 hard gate: the server is authoritative (409 unresolved_critic_p0); the card mirrors it
  // from the loaded critique, or from the 409 body when the critique had not loaded yet.
  const gate = evaluateCriticHardGate(effectiveCritique)
  const unresolvedP0 = serverP0 ?? gate.p0
  const needsCritiqueOverride = unresolvedP0.length > 0
  const status = item.status
  const actionable = !readOnly && status === "pending"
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
  const options = !readOnly && Array.isArray(item.raw?.options) ? item.raw.options : []
  const isDraft = actionable && item.artifactRef?.startsWith("github:pr:")
  const isGithubAction =
    typeof item.artifactRef === "string" &&
    (item.artifactRef.startsWith("github:issue:") || item.artifactRef.startsWith("github:pr:"))
  const tracker=!readOnly && item.artifactRef?.startsWith("tinker:")?item.artifactRef.split(":"):null
  const githubArtifactUrl = readOnly ? null : executedUrl ?? extractGithubUrlFromVerdicts(verdicts)

  async function send(verdict: string, extra: Record<string, unknown> = {}) {
    if (readOnly || busy) return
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
        message?: string
        p0?: unknown
        revisionId?: string
        executed?: { url?: string }
      }
      if (!res.ok) {
        if (data.error === "unresolved_critic_p0") {
          const p0 = Array.isArray(data.p0) ? data.p0.filter((x): x is string => typeof x === "string") : []
          setServerP0(p0)
          setConfirmOverride(false)
          setError(data.message ?? "Unresolved cross-model P0 findings block this approval.")
          return
        }
        setError(data.error ?? "Could not record the verdict.")
        return
      }
      setConfirmOverride(false)
      if (data.revisionId) {
        window.location.assign("/home?revision="+encodeURIComponent(data.revisionId))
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
        borderColor: highlighted ? "var(--dock-ink-2)" : "var(--dock-line)",
      }}
      tabIndex={highlighted ? -1 : undefined}
      aria-label={highlighted ? item.title : undefined}
      data-testid="decision-card"
      data-decision-id={id}
      data-deep-linked={highlighted ? "true" : undefined}
      aria-current={highlighted ? "true" : undefined}
    >
      {readOnly && <p className="text-sm text-[var(--dock-ink-2)]">Decision history · Read only</p>}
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
          <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
            {relative(item.updatedAt)}
          </span>
        </div>
        <span className="font-mono text-[11px]" style={{ color: chip.color }} role="status">
          {chip.label}
        </span>
      </header>

      <div className="flex flex-col gap-1.5">
        <p className="text-[17px] font-semibold leading-snug [overflow-wrap:anywhere]" style={{ color: "var(--dock-ink)" }}>
          {item.title}
        </p>
        {isDraft && <div className="my-2 rounded-xl bg-[var(--dock-canvas)] p-4 text-sm leading-relaxed">
          <strong>{needsCritiqueOverride ? "I’d send this back to the crew." : checking ? "The crew is still checking this draft." : effectiveCritique?.verdict==="pass" ? "Ready for your review" : "No completed review available"}</strong>
          {needsCritiqueOverride && <p>The reviewer flagged {unresolvedP0.length} serious {unresolvedP0.length===1?"concern":"concerns"}.
            {unresolvedP0.some(p=>/test (file|uses|will fail|attempts)|jest\./i.test(p)) && " The proposed checks may not run, so we can’t rely on them yet."}
            {unresolvedP0.some(p=>/truncated|not visible for verification/i.test(p)) && " The reviewer could only see part of the change."}
            {unresolvedP0.some(p=>/localStorage.*fail/i.test(p)) && " Some devices may not save changes."}
          </p>}
          <p className="mt-2">The crew can review the findings, choose the fix and bring you a new draft. You’ll see the budget before work starts.</p>
          <div className="my-3 flex flex-wrap items-center gap-3">
            <button type="button" className="dock-action disabled:opacity-50" disabled={busy!==null||checking}
              onClick={()=>void send("request_changes",{revise:true,reason:mode==="changes"?text:""})}>
              {busy==="request_changes"?"Preparing revision…":"Send back to crew"}
            </button>
            <button type="button" className="text-xs underline" disabled={busy!==null} onClick={()=>openMode("changes")}>
              {mode==="changes"?"Remove note":"Add a note (optional)"}
            </button>
          </div>
          {mode==="changes" && <textarea aria-label="Optional note for the crew" className="mb-3 w-full rounded-lg border p-2" rows={2}
            disabled={busy!==null} maxLength={500} placeholder="Anything you want the crew to keep in mind?" value={text} onChange={e=>setText(e.target.value)}/>}
          <p>Approval sends the changes to GitHub as a draft. It won’t merge them or change the live app.</p>
        </div>}
        {effectiveCritique ? (
          <p
            className="font-mono text-[11px] tabular-nums"
            style={{ color: "var(--dock-ink-2)" }}
            data-testid="decision-critique-provenance"
            title={effectiveCritique.summary}
          >
            {formatCritiqueProvenanceBadge(effectiveCritique)}
          </p>
        ) : null}
        {needsCritiqueOverride ? (
          <details data-testid="decision-critique-p0" className="text-sm">
            <summary className="cursor-pointer">Read the reviewer’s concerns ({unresolvedP0.length})</summary>
            <p className="font-mono text-[11px] uppercase tracking-[0.04em]" style={{ color: "#f0b9b9" }}>
              Unresolved P0 · {unresolvedP0.length}
            </p>
            <ul className="ml-4 list-disc text-[12.5px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
              {unresolvedP0.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </details>
        ) : null}
        {isDraft && <DraftSource key={item.artifactHash} id={id} hash={item.artifactHash}/> }
        {item.summary ? (
          <pre
            className="max-h-[280px] overflow-auto whitespace-pre-wrap rounded-[8px] border p-3 font-sans text-sm leading-relaxed [overflow-wrap:anywhere]"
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

      {tracker?<a className="text-sm underline" href={"/assistant?id="+encodeURIComponent(tracker[1])+"&build="+encodeURIComponent(tracker[2])}>Open weekly actions ↗</a>:item.artifactRef || item.artifactHash ? (
        <dl
          className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-[8px] border p-3 font-mono text-[12px]"
          style={{
            backgroundColor: "var(--dock-canvas)",
            borderColor: "var(--dock-line)",
            color: "var(--dock-ink-2)",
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
        <p className="text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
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
          <div className="grid grid-cols-2 gap-2 max-sm:[&>button]:min-h-11 max-sm:[&>button]:justify-center max-sm:[&>button]:first:col-span-2 sm:flex sm:flex-wrap">
            {item.kind === "question" ? (
              <button
                type="button"
                onClick={() => openMode("answer")}
                disabled={busy !== null}
                className="dock-action disabled:opacity-50"
              >
                Answer
              </button>
            ) : needsCritiqueOverride ? (
              <button
                type="button"
                onClick={() => setConfirmOverride(true)}
                disabled={busy !== null || confirmOverride || (!!isDraft && checking)}
                className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
                style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
                data-testid="decision-approve-despite-p0"
              >
                Approve despite warnings
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void send("approve")
                }
                disabled={busy !== null || (!!isDraft && checking)}
                className="dock-action disabled:opacity-50"
              >
                {busy === "approve"
                  ? isGithubAction
                    ? "Executing on GitHub…"
                    : "Approving…"
                  : isGithubAction
                    ? isDraft ? "Open draft on GitHub" : "Approve & execute on GitHub"
                    : "Approve"}
              </button>
            )}
            {!isDraft && <button
              type="button"
              onClick={() => openMode("changes")}
              disabled={busy !== null}
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
            >
              Request changes
            </button>}
            {item.kind !== "question" && !isGithubAction && !tracker && (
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
            {!tracker&&<button
              type="button"
              onClick={() => openMode("snooze")}
              disabled={busy !== null}
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
              style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
            >
              Snooze
            </button>}
          </div>

          {confirmOverride && needsCritiqueOverride && (
            <div
              className="flex flex-col gap-2 rounded-[8px] border p-3"
              style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line-2)" }}
              data-testid="decision-override-confirm"
            >
              <p className="text-[12.5px]" style={{ color: "var(--dock-ink)" }}>
                Approve with {unresolvedP0.length} unresolved P0 finding{unresolvedP0.length === 1 ? "" : "s"}? The
                override is recorded in the audit trail.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void send("approve", { overrideCritique: true })}
                  disabled={busy !== null}
                  className="dock-action disabled:opacity-50"
                >
                  {busy === "approve" ? (isGithubAction ? "Executing on GitHub…" : "Approving…") : "Confirm override"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOverride(false)}
                  disabled={busy !== null}
                  className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
                  style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {!isDraft && mode === "changes" && (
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
        <details className="font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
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

function DraftSource({id,hash}:{id:string;hash?:string|null}){
  const [files,setFiles]=useState<{path:string;content:string}[]>()
  const [error,setError]=useState(false)
  async function load(){
    if(files)return
    setError(false)
    try{
      const response=await fetch("/api/decisions/"+encodeURIComponent(id)+"?preview=1",{cache:"no-store"})
      if(!response.ok)throw Error()
      const data=await response.json()
      if(!hash || data.hash!==hash)throw Error()
      setFiles(data.files)
    }catch{setError(true)}
  }
  return <details className="min-w-0 text-sm" onToggle={e=>{if(e.currentTarget.open)void load()}}>
    <summary className="cursor-pointer">Inspect proposed files</summary>
    {error?"Couldn’t verify this draft. Refresh before reviewing.":files?files.map(file=>
      <section key={file.path}>
        <p className="my-2 break-all font-medium">{file.path}</p>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--dock-canvas)] p-3 text-xs">{file.content}</pre>
      </section>):"Checking this version…"}
  </details>
}
