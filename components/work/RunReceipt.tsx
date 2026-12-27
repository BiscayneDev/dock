"use client"

import { useEffect, useState } from "react"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"
import type { TaskRun } from "@/lib/queue"
import { RUN_STATUSES } from "@/lib/task-runs"
import { Prose } from "../assistant/Prose"

function money(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? `$${(value / 100).toFixed(2)}` : "Unknown"
}

type Detail = Pick<TaskRun, "id" | "agentKey" | "status" | "output" | "budgetCents" | "spentCents"> & { prompt: string }

/** Read only. The URL selects a run, never an approval or a recent substitute. */
export function RunReceipt({ id, scope }: { id: string | null; scope: string | null }) {
  const [run, setRun] = useState<Detail | null | undefined>(undefined)
  useEffect(() => {
    if (!id || !scope) return
    const controller = new AbortController()
    void fetch(`/api/runs/${encodeURIComponent(id)}?view=work`, {
      headers: { "X-Dock-Run-Scope": scope },
      signal: controller.signal, cache: "no-store", redirect: "error",
    }).then(async response => {
      const body = response.status === 200 ? await response.json() : null
      const row = body?.scope === scope ? body.run : null
      if (controller.signal.aborted) return
      setRun(row?.id === id && typeof row.status === "string" && typeof row.agentKey === "string" &&
        typeof row.prompt === "string" && (row.output === null || typeof row.output === "string") ? row : null)
    }).catch(() => { if (!controller.signal.aborted) setRun(null) })
    return () => controller.abort()
  }, [id, scope])

  return (
    <article className="mx-auto max-w-3xl space-y-6 px-8 py-10 text-[var(--dock-ink)] [overflow-wrap:anywhere]">
      <nav className="flex justify-between text-sm text-[var(--dock-ink-2)]">
        <a href="/work" className="hover:underline">← Work</a>
        {id && <a href={`/work?run=${id}`} className="underline">Refresh status</a>}
      </nav>
      <header>
        <h1 className="dock-entry-title">Run details</h1>
        <p role="status" className="mt-2 text-sm text-[var(--dock-ink-2)]">
          {!id || run === null ? "Run unavailable in this workspace." : !run ? "Loading run…" :
            <>{run.agentKey === CHIEF_RUNTIME_KEY ? "Chief" : run.agentKey} · {RUN_STATUSES.includes(run.status) ? run.status.replaceAll("_", " ") : "Unknown"}</>}
        </p>
      </header>
      {run && run.id === id && <>
        <p className="font-mono text-sm text-[var(--dock-ink-2)]">{run.id}</p>
        {run.prompt && <section><h2 className="mb-2 font-semibold">Request</h2><p className="whitespace-pre-wrap">{run.prompt}</p></section>}
        <section className="border-t border-[var(--dock-line)] pt-5 [&_pre]:overflow-auto">
          <h2 className="mb-2 font-semibold">Output</h2>
          {run.output?.trim() ? <Prose text={run.output} /> : <p>No saved output.</p>}
          {run.status === "awaiting_approval" && <a href="/inbox" className="underline">Open Inbox to review</a>}
        </section>
        <footer className="text-sm text-[var(--dock-ink-2)]">Recorded spend {money(run.spentCents)} · Budget {money(run.budgetCents)}</footer>
      </>}
    </article>
  )
}
