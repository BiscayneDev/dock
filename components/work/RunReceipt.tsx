"use client"

import { useEffect, useState } from "react"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import type { TaskRun } from "@/lib/queue"
import { RUN_STATUSES } from "@/lib/task-runs"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { canFollowRun, reasonText, runStatusText } from "@/lib/work-run-receipt"
import { Prose } from "../assistant/Prose"

function money(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? `$${(value / 100).toFixed(2)}` : "Unknown"
}

type Detail = Pick<TaskRun, "id" | "agentKey" | "status" | "output" | "budgetCents" | "spentCents"> & {
  prompt: string; reason?: unknown; conversationId?: string | null; decisionId?: string | null
}
type ReceiptView = {
  binding: string; run: Detail | null; phase: "loading" | "fresh" | "stale" | "unavailable" | "error";
  checkedAt?: number; paused?: boolean
}
const INTERVAL_MS = 4_000
const RETRY_MS = 8_000
const TIMEOUT_MS = 8_000
const MAX_CHECKS = 60

/** Read only. This follows exactly one run, never a substitute or a cancellation command. */
export function RunReceipt({ id, scope }: { id: string | null; scope: string | null }) {
  const binding = JSON.stringify([scope,id])
  const [view, setView] = useState<ReceiptView>({ binding, run: null, phase:"loading" })
  useEffect(() => {
    if (!id || !scope) return
    let closed = false, checks = 0
    let latest: Detail | null = null
    let checkedAt: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let active: AbortController | null = null
    const publish = (phase: ReceiptView["phase"], paused = false) => {
      if (!closed) setView({ binding, run:latest, phase, checkedAt, paused })
    }
    function schedule(delay: number, phase: ReceiptView["phase"]) {
      if (closed || !canFollowRun(latest?.status)) return
      if (checks >= MAX_CHECKS) { publish(phase,true); return }
      timer = setTimeout(load,delay)
    }
    function unavailable() {
      latest = null
      checkedAt = undefined
      publish("unavailable")
    }
    function interrupted() {
      const phase = latest ? "stale" : "error"
      publish(phase)
      schedule(RETRY_MS,phase)
    }
    async function load() {
      if (closed || active || checks >= MAX_CHECKS) return
      checks++
      const controller = new AbortController()
      active = controller
      const timeout = setTimeout(() => controller.abort(),TIMEOUT_MS)
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(id!)}?view=work`, {
          headers: { "X-Dock-Run-Scope": scope! }, signal: controller.signal,
          cache: "no-store", redirect: "manual",
        })
        if (closed) return
        if (controller.signal.aborted) { interrupted(); return }
        // A login redirect can be opaque in browsers; do not keep private snapshots.
        if (response.type === "opaqueredirect" || response.status === 0) { unavailable(); return }
        if (response.status >= 500 || response.status === 429) { interrupted(); return }
        if (response.status !== 200) { unavailable(); return }
        // Malformed, foreign or mismatched responses never preserve private content.
        const body = await response.json().catch(() => null)
        if (closed) return
        if (controller.signal.aborted) { interrupted(); return }
        const row = body?.scope === scope ? body.run : null
        if (row?.id !== id || typeof row.status !== "string" || typeof row.agentKey !== "string" ||
          typeof row.prompt !== "string" || !(row.output === null || typeof row.output === "string")) {
          unavailable()
          return
        }
        latest = row
        checkedAt = Date.now()
        publish("fresh")
        schedule(INTERVAL_MS,"fresh")
      } catch {
        if (!closed) interrupted()
      } finally {
        clearTimeout(timeout)
        if (active === controller) active = null
      }
    }
    void load()
    return () => {
      closed = true
      active?.abort()
      if (timer) clearTimeout(timer)
    }
  }, [id, scope, binding])

  const current = view.binding === binding ? view : null
  const run = current?.run
  const phase = current?.phase
  const stale = phase === "stale"
  const chat = !stale && readDeepLinkId(run?.conversationId)
  const decision = !stale && readDeepLinkId(run?.decisionId)
  return (
    <article className="mx-auto max-w-3xl space-y-6 px-8 py-10 text-[var(--dock-ink)] [overflow-wrap:anywhere]">
      <nav className="flex justify-between text-sm text-[var(--dock-ink-2)]">
        <a href="/work" className="hover:underline">← Work</a>
        {id && <a href={`/work?run=${id}`} className="underline">Refresh status</a>}
      </nav>
      <header>
        <h1 className="dock-entry-title">Run details</h1>
        <p role="status" className="mt-2 text-sm text-[var(--dock-ink-2)]">
          {!id || !scope || phase === "unavailable" ? "Run unavailable in this workspace." :
            phase === "error" ? "Could not load this run. Refresh status to try again." : !run ? "Loading run…" :
            <>{stale && "Last known · "}{run.agentKey === CHIEF_RUNTIME_KEY ? "Chief" : run.agentKey} · {RUN_STATUSES.includes(run.status) ? run.status.replaceAll("_", " ") : "Unknown"}</>}
        </p>
        {run && <div className="mt-3 space-y-1 text-sm text-[var(--dock-ink-2)]">
          <p>{stale ? "Connection interrupted. Showing the last known snapshot." : runStatusText(run.status)}</p>
          {!stale && reasonText(run.reason) && <p>{reasonText(run.reason)}</p>}
          {current?.checkedAt && <p className="text-xs">
            Last checked {new Date(current.checkedAt).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit", second:"2-digit"})}
            {current.paused ? " · Automatic updates paused. Refresh status to continue." : canFollowRun(run.status) ? " · Checking for updates" : ""}
          </p>}
        </div>}
      </header>
      {run && run.id === id && <>
        <p className="font-mono text-sm text-[var(--dock-ink-2)]">{run.id}</p>
        {(chat || decision) && <div className="flex flex-wrap items-center gap-4 text-sm text-[var(--dock-ready)]">
          {decision && <a href={`/inbox?d=${decision}`} className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2">Review pending decision</a>}
          {chat && <a href={`/assistant?id=${chat}`} className="underline">Return to Chief conversation</a>}
        </div>}
        {run.prompt && <section><h2 className="mb-2 font-semibold">Request</h2><p className="whitespace-pre-wrap">{run.prompt}</p></section>}
        <section className="border-t border-[var(--dock-line)] pt-5 [&_pre]:overflow-auto">
          <h2 className="mb-2 font-semibold">Saved output</h2>
          {run.output?.trim() ? <Prose text={run.output} /> : <p>No saved output.</p>}
          {!stale && !decision && run.status === "awaiting_approval" && <a href="/inbox" className="underline">Open Inbox to review</a>}
        </section>
        <footer className="text-sm text-[var(--dock-ink-2)]">Recorded spend {money(run.spentCents)} · Budget {money(run.budgetCents)}</footer>
      </>}
    </article>
  )
}
