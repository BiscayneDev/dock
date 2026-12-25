"use client"
import { useEffect, useState } from "react"
import { trackerBudget } from "@/lib/tinker/records"
type Check = {
  tool?: {
    weekly?: boolean
    sync?: { at: string; ok: number; total: number }
    records?: { status: string; decision?: string; verdict?: string }[]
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
  scope,
  canvasId,
  toolId,
  synced,
  resync,
}: {
  scope: string
  canvasId: string
  toolId: string
  synced: boolean
  resync: () => void
}) {
  const [view, setView] = useState<Check>({})
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  async function request(action: string, extra: object = {}) {
    const res = await fetch("/tinker/records", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-tinker": "1" },
      body: JSON.stringify({ action, canvasId, toolId, ...extra, scope }),
    })
    if (res.status === 403) {
      resync()
      throw Error("Canvas access changed. Reload Dock.")
    }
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
        if (data.run?.status === "succeeded" && data.tool?.sync) resync()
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
    // The parent remounts this control when the scope, tool or revision changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, canvasId, toolId, synced, refresh])
  const { tool, run } = view
  if (!tool)
    return view.error ? (
      <button onClick={() => setRefresh((n) => n + 1)}>
        {view.error} Retry
      </button>
    ) : null
  const pending = run && ["queued", "leased", "running"].includes(run.status)
  const decision = tool.records?.find((r) => r.verdict === "pending")?.decision
  const canStart = tool.records?.some(
    (r) => r.status === "Open" && r.verdict !== "pending",
  )
  async function connect(action: "enable" | "refresh" | "pause") {
    if (busy || pending || !synced) return
    setBusy(true)
    try {
      await request(action, { revision: tool?.revision })
      resync()
      setRefresh((n) => n + 1)
    } catch (e) {
      setView({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  async function check() {
    if (busy || pending || !synced) return
    setBusy(true)
    try {
      const data = await request(tool?.sync ? "update" : "check", {
        revision: tool?.revision,
        previous: run?.id ?? null,
        budgetCents: trackerBudget,
      })
      setView(data)
      setRefresh((n) => n + 1)
    } catch (e) {
      setView({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-2 my-1 rounded-xl border border-[var(--line)] p-3 text-xs">
      <div className="flex justify-between">
        <strong>
          {tool.sync ? "Crew · Notes enabled" : "Crew · Read only"}
        </strong>
        <span>
          {tool.count} records · v{tool.revision}
        </span>
      </div>
      {tool.weekly && (
        <div className="mt-2 space-y-2">
          {tool.sync ? (
            <>
              <div>
                GitHub · {tool.sync.ok}/{tool.sync.total} synced at{" "}
                {new Date(tool.sync.at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
              <div className="flex gap-4">
                <button
                  className="underline"
                  disabled={busy || pending || !synced}
                  onClick={() => connect("refresh")}
                >
                  Refresh GitHub
                </button>
                <button
                  className="underline"
                  disabled={busy || pending || !synced}
                  onClick={() => connect("pause")}
                >
                  Pause updates
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                Read GitHub activity every 30 minutes. Allow crew notes and send
                proposed starts to Inbox.
              </div>
              <button
                className="rounded-lg bg-[#baf8d7] px-3 py-2 text-[#0b211b]"
                disabled={busy || pending || !synced}
                onClick={() => connect("enable")}
              >
                {busy ? "Connecting…" : "Enable GitHub sync & crew notes"}
              </button>
            </>
          )}
          {decision && (
            <a
              href={"/inbox?d=" + encodeURIComponent(decision)}
              className="block rounded-lg bg-[#f9e7bf] p-2 text-center text-[#453612]"
            >
              Review decision in Inbox →
            </a>
          )}
        </div>
      )}
      {run && (
        <details
          open={!!pending || run.status === "failed"}
          className="my-2 max-h-36 overflow-auto"
        >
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
          disabled={
            busy ||
            pending ||
            !synced ||
            tool.truncated ||
            !tool.count ||
            (!!tool.sync && !canStart)
          }
          className="mt-2 rounded-lg bg-[var(--surface-3)] px-3 py-2 disabled:opacity-50"
          onClick={check}
        >
          {pending || busy
            ? "Checking actions…"
            : tool.truncated
              ? "Too many records for a single check"
              : !synced
                ? "Waiting for sync…"
                : tool.sync
                  ? canStart
                    ? "Run crew update · up to $0.25"
                    : "No open actions awaiting a proposal"
                  : "Run crew check · up to $0.25"}
        </button>
      )}
    </div>
  )
}
