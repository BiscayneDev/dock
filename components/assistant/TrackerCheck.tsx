"use client"
import { useEffect, useState } from "react"
import { trackerBudget } from "@/lib/tinker/records"
type Check = {
  tool?: {
    name: string
    count: number
    revision: number
    truncated: boolean
    updated: string
  }
  run?: {
    id: string
    status: string
    output?: string
    error?: string
    spent_cents: number
    created_at: string
  }
  error?: string
}
export function TrackerCheck({
  canvasId,
  toolId,
  synced,
}: {
  canvasId: string
  toolId: string
  synced: boolean
}) {
  const [view, setView] = useState<Check>({})
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  async function request(action: string, extra: object = {}) {
    const res = await fetch("/tinker/records", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-tinker": "1" },
      body: JSON.stringify({ action, canvasId, toolId, ...extra }),
    })
    const data = await res.json()
    if (!res.ok) throw Error(data.error || "Crew check unavailable.")
    return data as Check
  }
  useEffect(() => {
    if (!synced) return
    let gone = false,
      timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const data = await request("read")
        if (gone) return
        setView(data)
        if (
          data.run &&
          ["queued", "leased", "running"].includes(data.run.status)
        )
          timer = setTimeout(load, 3500)
      } catch (e) {
        if (!gone) setView({ error: (e as Error).message })
      }
    }
    void load()
    return () => {
      gone = true
      clearTimeout(timer)
    }
    // request only depends on the two scoped IDs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId, toolId, synced, refresh])
  const { tool, run } = view
  if (!tool)
    return view.error ? (
      <button onClick={() => setRefresh((n) => n + 1)}>
        {view.error} Retry
      </button>
    ) : null
  const pending = run && ["queued", "leased", "running"].includes(run.status)
  async function check() {
    if (busy || pending || !synced) return
    setBusy(true)
    try {
      const data = await request("check", {
        revision: tool?.revision,
        previous: run?.id ?? null,
        budgetCents: trackerBudget,
      })
      setView(data)
      setRefresh((n) => n + 1)
    } catch (e) {
      setView({ ...view, error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-2 my-1 rounded-xl border border-[var(--line)] p-3 text-xs">
      <div className="flex justify-between">
        <strong>Crew · Read only</strong>
        <span>
          {tool.count} records · v{tool.revision}
        </span>
      </div>
      {run && (
        <details open className="my-2 max-h-36 overflow-auto">
          <summary>
            Researcher · {run.status}{" "}
            {run.spent_cents != null
              ? "· $" + (run.spent_cents / 100).toFixed(2)
              : ""}
          </summary>
          {run.created_at && tool.updated > run.created_at && (
            <span>Records changed since this check.</span>
          )}
          <div className="whitespace-pre-wrap py-1 leading-5">
            {run.error || run.output}
          </div>
        </details>
      )}
      {view.error ? (
        <button onClick={() => setRefresh((n) => n + 1)}>
          {view.error} Refresh
        </button>
      ) : (
        <button
          type="button"
          disabled={busy || pending || !synced || tool.truncated || !tool.count}
          className="mt-2 rounded-lg bg-[var(--surface-3)] px-3 py-2 disabled:opacity-50"
          onClick={check}
        >
          {pending || busy
            ? "Checking actions…"
            : tool.truncated
              ? "Too many records for a single check"
              : !synced
                ? "Waiting for sync…"
                : "Run crew check · up to $0.25"}
        </button>
      )}
    </div>
  )
}
