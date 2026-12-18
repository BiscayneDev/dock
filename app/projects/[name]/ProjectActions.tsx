"use client"

import { type FormEvent, useState } from "react"
import { useRouter } from "next/navigation"

type Props = {
  projectName: string
  taskTitle: string
  taskDescription: string
  taskPriority?: "high" | "medium" | "low"
  taskAssignee?: string
}

interface LandingSyncGetPayload {
  projectId: string | null
  projectName: string
  binding: {
    productRepo: string
    landingRepo: string
    targetPath: string
    liveUrl: string | null
  } | null
  defaults?: {
    productRepo: string | null
    landingRepo: string | null
    targetPath: string
    liveUrl: string | null
  }
}

export function ProjectActions({
  projectName,
  taskTitle,
  taskDescription,
  taskPriority = "medium",
  taskAssignee = "builder",
}: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")

  const [syncOpen, setSyncOpen] = useState(false)
  const [syncLoaded, setSyncLoaded] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncSubmitting, setSyncSubmitting] = useState(false)
  const [syncError, setSyncError] = useState("")

  const [productRepo, setProductRepo] = useState("")
  const [landingRepo, setLandingRepo] = useState("")
  const [targetPath, setTargetPath] = useState("public/landing.html")
  const [liveUrl, setLiveUrl] = useState("")
  const [releaseSummary, setReleaseSummary] = useState("")

  async function stageRemediationSwarm() {
    if (busy || syncSubmitting) return
    setBusy(true)
    setMessage("")
    try {
      const goal = `${taskTitle} (${projectName}): ${taskDescription}`.replace(/\s+/g, " ").trim().slice(0, 240)
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compose", goal, budgetCents: 40 }),
      })
      if (!res.ok) throw new Error("Could not stage swarm brief")
      router.push("/work")
      router.refresh()
    } catch {
      setMessage("Could not stage remediation swarm")
    } finally {
      setBusy(false)
    }
  }

  async function createBoardTask() {
    if (busy || syncSubmitting) return
    setBusy(true)
    setMessage("")
    try {
      const createRes = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskTitle,
          description: taskDescription,
          column: "backlog",
          priority: taskPriority,
          assignee: taskAssignee,
          tags: [projectName, "risk", "war-room"],
        }),
      })
      if (!createRes.ok) throw new Error("Failed to create task")
      router.push("/work?tab=board")
      router.refresh()
    } catch {
      setMessage("Could not create board task")
    } finally {
      setBusy(false)
    }
  }

  async function loadLandingSyncDefaults() {
    setSyncLoading(true)
    setSyncError("")
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectName)}/landing-sync`, {
        method: "GET",
      })
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(errBody?.error || "Could not load landing sync configuration")
      }
      const data = (await res.json()) as LandingSyncGetPayload
      const defaultProduct = data.defaults?.productRepo ?? data.binding?.productRepo ?? ""
      const defaultLanding =
        data.defaults?.landingRepo ?? data.binding?.landingRepo ?? defaultProduct
      const defaultTarget =
        data.defaults?.targetPath ?? data.binding?.targetPath ?? "public/landing.html"
      const defaultLiveUrl = data.defaults?.liveUrl ?? data.binding?.liveUrl ?? ""

      setProductRepo(defaultProduct)
      setLandingRepo(defaultLanding)
      setTargetPath(defaultTarget)
      setLiveUrl(defaultLiveUrl)
      setSyncLoaded(true)
    } catch (err) {
      setSyncError(
        err instanceof Error ? err.message : "Could not load landing sync configuration",
      )
    } finally {
      setSyncLoading(false)
    }
  }

  function toggleLandingSync() {
    const next = !syncOpen
    setSyncOpen(next)
    setSyncError("")
    if (next && !syncLoaded && !syncLoading) {
      void loadLandingSyncDefaults()
    }
  }

  async function submitLandingSync(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (syncSubmitting || busy) return
    setSyncSubmitting(true)
    setSyncError("")

    const trimmedProduct = productRepo.trim()
    const trimmedLanding = landingRepo.trim() || trimmedProduct
    const trimmedTarget = targetPath.trim() || "public/landing.html"
    const trimmedLiveUrl = liveUrl.trim()
    const trimmedRelease = releaseSummary.trim()

    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectName)}/landing-sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productRepo: trimmedProduct,
          landingRepo: trimmedLanding,
          targetPath: trimmedTarget,
          liveUrl: trimmedLiveUrl || null,
          releaseSummary: trimmedRelease || undefined,
        }),
      })
      const payload = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setSyncError(payload?.error || "Could not stage landing sync swarm")
        return
      }
      router.push("/work")
      router.refresh()
    } catch {
      setSyncError("Could not stage landing sync swarm")
    } finally {
      setSyncSubmitting(false)
    }
  }

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void stageRemediationSwarm()}
          disabled={busy || syncSubmitting}
          className="dock-action disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
        >
          {busy ? "Staging…" : "Stage remediation swarm"}
        </button>
        <button
          type="button"
          onClick={() => void createBoardTask()}
          disabled={busy || syncSubmitting}
          className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          Add to Board
        </button>
        <button
          type="button"
          onClick={toggleLandingSync}
          aria-expanded={syncOpen}
          disabled={busy || syncSubmitting}
          className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
            backgroundColor: syncOpen ? "var(--dock-selection)" : "transparent",
          }}
        >
          Sync landing page
        </button>
        {message ? (
          <p className="text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
            {message}
          </p>
        ) : null}
      </div>

      {syncOpen ? (
        <form
          onSubmit={(e) => void submitLandingSync(e)}
          className="mt-3 w-full rounded-[8px] border p-3.5"
          style={{
            backgroundColor: "var(--dock-panel)",
            borderColor: "var(--dock-line)",
          }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <p
              className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Product-to-landing sync ($0 proposed brief)
            </p>
            {syncLoading ? (
              <span className="font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                Loading saved binding…
              </span>
            ) : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span
                className="block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Product repo
              </span>
              <input
                type="text"
                required
                value={productRepo}
                onChange={(e) => {
                  const nextVal = e.target.value
                  if (!landingRepo || landingRepo === productRepo) {
                    setLandingRepo(nextVal)
                  }
                  setProductRepo(nextVal)
                }}
                placeholder="owner/repo"
                disabled={syncLoading || syncSubmitting}
                className="min-h-[36px] w-full rounded-[8px] border px-2.5 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-canvas)",
                  borderColor: "var(--dock-line-2)",
                  color: "var(--dock-ink)",
                }}
              />
            </label>

            <label className="block space-y-1">
              <span
                className="block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Landing repo
              </span>
              <input
                type="text"
                value={landingRepo}
                onChange={(e) => setLandingRepo(e.target.value)}
                placeholder={productRepo.trim() || "owner/repo"}
                disabled={syncLoading || syncSubmitting}
                className="min-h-[36px] w-full rounded-[8px] border px-2.5 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-canvas)",
                  borderColor: "var(--dock-line-2)",
                  color: "var(--dock-ink)",
                }}
              />
            </label>

            <label className="block space-y-1">
              <span
                className="block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Target file
              </span>
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                placeholder="public/landing.html"
                disabled={syncLoading || syncSubmitting}
                className="min-h-[36px] w-full rounded-[8px] border px-2.5 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-canvas)",
                  borderColor: "var(--dock-line-2)",
                  color: "var(--dock-ink)",
                }}
              />
            </label>

            <label className="block space-y-1">
              <span
                className="block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Live URL (optional)
              </span>
              <input
                type="url"
                value={liveUrl}
                onChange={(e) => setLiveUrl(e.target.value)}
                placeholder="https://..."
                disabled={syncLoading || syncSubmitting}
                className="min-h-[36px] w-full rounded-[8px] border px-2.5 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-canvas)",
                  borderColor: "var(--dock-line-2)",
                  color: "var(--dock-ink)",
                }}
              />
            </label>

            <label className="block space-y-1 sm:col-span-2">
              <span
                className="block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                What shipped? (optional)
              </span>
              <input
                type="text"
                maxLength={180}
                value={releaseSummary}
                onChange={(e) => setReleaseSummary(e.target.value)}
                placeholder="One-line release note for Builder and Designer"
                disabled={syncLoading || syncSubmitting}
                className="min-h-[36px] w-full rounded-[8px] border px-2.5 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-canvas)",
                  borderColor: "var(--dock-line-2)",
                  color: "var(--dock-ink)",
                }}
              />
            </label>
          </div>

          {syncError ? (
            <p className="mt-2.5 text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
              {syncError}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setSyncOpen(false)
                setSyncError("")
              }}
              disabled={syncSubmitting}
              className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                borderColor: "var(--dock-line)",
                color: "var(--dock-ink-2)",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={syncLoading || syncSubmitting}
              className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                borderColor: "var(--dock-line-2)",
                backgroundColor: "var(--dock-selection)",
                color: "var(--dock-ink)",
              }}
            >
              {syncSubmitting ? "Staging sync brief…" : "Stage landing sync"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
