"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"
import { Github, RefreshCw } from "lucide-react"
import { relativeTime } from "./format"

type Status = {
  connected: boolean
  done: boolean
  indexed: number
  failed: number
  total: number | null
  updatedAt: string | null
  retryAt?: string | null
  error?: string
}

export function GithubSync({ refresh }: { refresh: () => Promise<void> }) {
  const params = useSearchParams()
  const welcome = params.get("welcome") === "1"
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh }, [refresh])

  const check = useCallback(async (action: "read" | "start" | "continue") => {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setError("")
    try {
      const res = await fetch("/api/knowledge/sync/github", {
        cache: "no-store",
        signal: request.signal,
        ...(action !== "read" && { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ start: action === "start" }) }),
      })
      const data = await res.json()
      if (request.signal.aborted) return
      if (data.done && data.error) {
        setStatus(data)
        return
      }
      if (!res.ok || !data.ok) {
        setError(res.status === 401 || res.status === 403 ? "Check your connection in Settings." :
          "Couldn’t reach GitHub. Check progress and try again.")
        return
      }
      setStatus({connected: true, ...data})
      if (action !== "read" && data.done) void refreshRef.current()
    } catch {
      if (!request.signal.aborted) setError("Couldn’t check progress. Try again when you’re online.")
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => void check("read"), 0)
    return () => { clearTimeout(timer); controller.current?.abort() }
  }, [check])

  useEffect(() => {
    if (!status?.connected || status.done || busy || error) return
    const timer = setTimeout(() => void check("continue"), status.retryAt ? Math.min(30000, Math.max(2500, Date.parse(status.retryAt) - Date.now())) : 1500)
    return () => clearTimeout(timer)
  }, [busy, status, check, error])

  const active = status?.done === false
  const count = status ? status.indexed + status.failed : 0
  const back = welcome ? "/knowledge?welcome=1" : "/knowledge"
  const connected = status?.connected
  const note = error || status?.error || (
    !status ? "Checking your GitHub connection…" :
    !connected ? params.get("github") === "error" ? "GitHub didn’t connect. Try again or check Settings." :
    "Connect your projects so Chief can answer questions about what you’ve built." :
    active ? count + (status.total == null ? " repositories processed" : " of " + status.total + " processed") + ". Sync continues if you leave." :
    status.updatedAt ? status.indexed + (status.indexed === 1 ? " repository" : " repositories") + " indexed" +
      (status.failed ? " · " + status.failed + " skipped" : "") + " · " + relativeTime(status.updatedAt) :
    "Bring your existing projects into Chief’s answers."
  )

  return <section aria-label="GitHub sync" className="flex flex-wrap items-center gap-x-4 gap-y-3 border-y border-[var(--dock-line)] py-4">
    <Github size={22} aria-hidden className="hidden sm:block" />
    <div className="min-w-0 flex-[1_1_270px] text-sm">
      <h2 className="font-medium">{welcome ? "Give Chief your project history" : "GitHub"}</h2>
      <p role="status" className="mt-1 text-[13px] text-[var(--dock-ink-2)]">{note}</p>
      {active && status?.total ? <progress aria-label="Repositories processed" className="mt-2 block h-1 w-full max-w-sm accent-teal-300" value={count} max={status.total} /> : null}
      {connected && !active && <p className="mt-1 text-xs text-[var(--dock-ink-2)]">
        Sync saves summaries and selected docs from all accessible repositories, including private ones, for workspace agents.
      </p>}
    </div>
    <div className="flex items-center gap-4 text-[13px]">
      {welcome && <Link href="/work" className="hover:underline">{active || status?.updatedAt ? "Continue to Work" : "Skip for now"}</Link>}
      {(error || status?.error) && <Link className="underline" href="/settings">Settings</Link>}
      {connected === false && !error ?
        <a className="dock-action" href={"/api/connect/github/start?returnTo=" + encodeURIComponent(back)}>Connect GitHub</a> :
        <button type="button" className="dock-action gap-2" disabled={busy || (active && !error)}
          onClick={() => void check(error ? "read" : "start")}>
          <RefreshCw size={14} aria-hidden className={active && !error ? "motion-safe:animate-spin" : ""}/>
          {error ? "Check progress" : active ? "Syncing…" : "Sync GitHub"}
        </button>}
    </div>
  </section>
}
