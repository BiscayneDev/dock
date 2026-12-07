"use client"

import { useMemo, useState } from "react"
import { parsePlanGraph, topoOrder, type PlanNode } from "@/lib/plan-graph"
import {
  evaluateCriticHardGate,
  formatCritiqueProvenanceBadge,
  readStoredCrossModelCritique,
} from "@/lib/critic-gate"

// Plan review (P7): a plan-mode run's output ends with a ```plan graph block.
// This card parses it, shows the ordered steps with dependencies, and — when the
// run is linked to a task — promotes the task to In Progress and enqueues one
// build run per node in topological order via the existing /api/runs endpoint.

interface PlanReviewRunEvent {
  kind: string
  data: Record<string, unknown>
}

interface PlanReviewRun {
  id: string
  payload: Record<string, unknown>
  output: string | null
  events?: PlanReviewRunEvent[]
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

export default function PlanReviewCard({ run, taskId }: { run: PlanReviewRun; taskId?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const critique = useMemo(() => {
    const payload = run.payload as Record<string, unknown>
    const fromPayload = readStoredCrossModelCritique(payload.critique)
    if (fromPayload) return fromPayload
    if (Array.isArray(run.events)) {
      for (let i = run.events.length - 1; i >= 0; i -= 1) {
        const ev = run.events[i]
        if (ev?.kind === "cross_model_critique") {
          const fromEvent = readStoredCrossModelCritique(ev.data)
          if (fromEvent) return fromEvent
        }
      }
    }
    return null
  }, [run.events, run.payload])

  // Task 6 (soft gate on this surface): plan promotion goes through /api/tasks + /api/runs, which
  // are not server-gated, so unresolved P0s require an explicit second confirmation here.
  const gate = evaluateCriticHardGate(critique)
  const [confirmOverride, setConfirmOverride] = useState(false)

  const parsed = useMemo(() => {
    const payload = run.payload as Record<string, unknown>
    if (payload.planOutput !== true || typeof run.output !== "string") return null
    try {
      const nodes = parsePlanGraph(run.output)
      return { order: topoOrder(nodes) }
    } catch {
      return null
    }
  }, [run.output, run.payload])

  if (!parsed) return null
  const { order } = parsed

  const totalCents = order.reduce((sum: number, n: PlanNode) => sum + (n.estimateCents ?? 0), 0)

  async function approveAndExecute() {
    if (!taskId) return
    setBusy(true)
    setError(null)
    try {
      // Promote the task to In Progress via the tasks API the board already uses.
      const patch = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ column: "in-progress" }),
      })
      if (!patch.ok) throw new Error(`task update failed (${patch.status})`)
      // Enqueue one run per node in dependency order via the existing runs endpoint.
      for (const node of order) {
        const res = await fetch("/api/runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: node.title,
            agent: node.agentKey ?? "chief",
            ...(node.estimateCents ? { budget_cents: Math.max(1, Math.round(node.estimateCents)) } : {}),
          }),
        })
        if (!res.ok) throw new Error(`run enqueue failed for "${node.title}" (${res.status})`)
      }
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : "approve failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="rounded-[8px] border p-3 text-[13px]"
      style={{
        backgroundColor: "var(--dock-canvas, #0a0a0b)",
        borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
        color: "var(--dock-ink-2, var(--ink-2))",
      }}
    >
      <p className="font-medium" style={{ color: "var(--dock-ink, var(--ink))" }}>
        Proposed plan · {order.length} step{order.length === 1 ? "" : "s"}
        {totalCents > 0 ? ` · est. ${dollars(totalCents)}` : ""}
      </p>
      {critique && (
        <p
          className="mt-1 font-mono text-[11px] tabular-nums"
          style={{ color: "#6b6b73" }}
          data-testid="plan-critique-provenance"
          title={critique.summary}
        >
          {formatCritiqueProvenanceBadge(critique)}
        </p>
      )}
      {gate.p0.length > 0 && (
        <div className="mt-2" data-testid="plan-critique-p0">
          <p className="font-mono text-[11px] uppercase tracking-[0.04em]" style={{ color: "#f0b9b9" }}>
            Unresolved P0 · {gate.p0.length}
          </p>
          <ul className="ml-4 mt-1 list-disc space-y-0.5 text-[12px]">
            {gate.p0.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <ol className="mt-2 ml-4 list-decimal space-y-1">
        {order.map((node) => (
          <li key={node.id}>
            <span style={{ color: "var(--ink)" }}>{node.title}</span>
            {node.agentKey ? <span style={{ color: "var(--ink-3)" }}> · {node.agentKey}</span> : null}
            {node.estimateCents ? <span style={{ color: "var(--ink-3)" }}> · {dollars(node.estimateCents)}</span> : null}
            {node.dependsOn.length > 0 && (
              <span style={{ color: "var(--ink-3)" }}>
                {" "}
                ← after {node.dependsOn.map((d) => order.findIndex((n) => n.id === d) + 1 || d).join(", ")}
              </span>
            )}
          </li>
        ))}
      </ol>
      {error && (
        <p className="mt-2 text-[12px]" style={{ color: "#ef4444" }} role="alert">
          {error}
        </p>
      )}
      {done ? (
        <p className="mt-2 text-[12px]" style={{ color: "#22c55e" }}>
          Approved — task moved to In Progress and child runs enqueued.
        </p>
      ) : gate.p0.length > 0 && !confirmOverride ? (
        <button
          type="button"
          disabled={busy || !taskId}
          onClick={() => setConfirmOverride(true)}
          className="mt-2 rounded-full border px-3 py-1.5 text-[12px] font-medium disabled:opacity-40"
          style={{ borderColor: "var(--dock-line-2, rgba(255,255,255,0.16))", color: "var(--ink)" }}
          data-testid="plan-approve-despite-p0"
        >
          Approve despite P0
        </button>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {gate.p0.length > 0 && (
            <span className="text-[12px]" style={{ color: "var(--ink)" }}>
              Execute with {gate.p0.length} unresolved P0?
            </span>
          )}
          <button
            type="button"
            disabled={busy || !taskId}
            title={
              taskId
                ? "Move the task to In Progress and enqueue one run per step"
                : "This run is not linked to a task, so the promote API path is pending — the graph is read-only here"
            }
            onClick={approveAndExecute}
            className="rounded-full px-3 py-1.5 text-[12px] font-medium disabled:opacity-40"
            style={{ background: "var(--ink)", color: "var(--surface-0, #0b0c10)" }}
          >
            {busy ? "Approving…" : gate.p0.length > 0 ? "Confirm override & execute" : "Approve & execute"}
          </button>
          {gate.p0.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmOverride(false)}
              className="rounded-full border px-3 py-1.5 text-[12px] disabled:opacity-40"
              style={{ borderColor: "var(--dock-line, rgba(255,255,255,0.08))", color: "var(--ink-3)" }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  )
}
