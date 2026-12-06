"use client"

import { useCallback, useEffect, useState } from "react"

interface GithubConnectionView {
  connected: boolean
  source: "workspace" | "instance_env" | "none"
  githubLogin: string | null
  defaultRepo: string | null
  tokenPrefix: string | null
  scopes: string[]
  createdAt: string | null
}

export default function GitHubConnectCard() {
  const [status, setStatus] = useState<GithubConnectionView | null>(null)
  const [tokenInput, setTokenInput] = useState("")
  const [repoInput, setRepoInput] = useState("")
  const [editingRepo, setEditingRepo] = useState(false)
  const [showConnectForm, setShowConnectForm] = useState(false)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/connect/github", { cache: "no-store" })
      if (!res.ok) throw new Error("load")
      const data = (await res.json()) as GithubConnectionView
      setStatus(data)
      setRepoInput(data.defaultRepo ?? "")
      setError(null)
    } catch {
      setError("Could not load the GitHub connection.")
    }
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get("github") === "connected") {
      setNotice("GitHub account connected for this workspace.")
    } else if (params.get("github") === "error") {
      const reason = params.get("reason")
      setError(reason ? `Could not connect GitHub (${reason}).` : "Could not connect GitHub.")
    }
    void load()
  }, [load])

  async function saveConnection(e: React.FormEvent) {
    e.preventDefault()
    if (!tokenInput.trim()) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/connect/github", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: tokenInput.trim(),
          defaultRepo: repoInput.trim() || null,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as GithubConnectionView & { error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not verify GitHub token")
      setStatus(data)
      setTokenInput("")
      setShowConnectForm(false)
      setNotice(`GitHub connected as @${data.githubLogin ?? "account"}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect GitHub")
    } finally {
      setBusy(false)
    }
  }

  async function saveDefaultRepo() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/connect/github", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultRepo: repoInput.trim() || null }),
      })
      const data = (await res.json().catch(() => ({}))) as GithubConnectionView & { error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not update repository")
      setStatus(data)
      setEditingRepo(false)
      setNotice(data.defaultRepo ? `Default repository set to ${data.defaultRepo}.` : "Cleared default repository.")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update repository")
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/connect/github", { method: "DELETE" })
      const data = (await res.json().catch(() => ({}))) as { view?: GithubConnectionView; error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not disconnect GitHub")
      if (data.view) {
        setStatus(data.view)
        setRepoInput(data.view.defaultRepo ?? "")
      } else {
        await load()
      }
      setConfirmingDisconnect(false)
      setNotice("Workspace GitHub token revoked and erased.")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect GitHub")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
          GitHub repository access
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
          Isolates code reads and approval-gated draft PRs to this workspace&apos;s own encrypted GitHub token (Contents + Pull requests).
        </p>
      </div>

      <div
        className="space-y-3 rounded-[10px] border p-4"
        style={{
          backgroundColor: "var(--dock-panel, #0e0e10)",
          borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
        }}
      >
        {!status && !error && (
          <p className="text-sm" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
            Loading…
          </p>
        )}

        {status && status.source !== "workspace" && !showConnectForm && (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-sm" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                {status.source === "instance_env"
                  ? "Using instance environment GITHUB_TOKEN (owner fallback)."
                  : "Not connected."}
              </p>
              <p className="text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Connect with GitHub OAuth in one click, or paste a fine-grained repository token.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/connect/github/start?returnTo=/settings"
                className="inline-flex min-h-[36px] items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              >
                Connect with GitHub
              </a>
              <button
                type="button"
                onClick={() => setShowConnectForm(true)}
                disabled={busy}
                className="inline-flex min-h-[36px] items-center rounded-[8px] px-3 py-1.5 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
              >
                Use token instead
              </button>
            </div>
          </div>
        )}

        {showConnectForm && (
          <form onSubmit={saveConnection} className="space-y-3">
            <div>
              <label
                htmlFor="gh-token-input"
                className="block font-mono text-[11px] uppercase tracking-[0.04em]"
                style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
              >
                Fine-grained or classic token
              </label>
              <input
                id="gh-token-input"
                type="password"
                autoComplete="off"
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="github_pat_..."
                className="mt-1.5 w-full rounded-[8px] border px-3 py-2 font-mono text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--dock-canvas, #0a0a0b)",
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              />
            </div>

            <div>
              <label
                htmlFor="gh-repo-input"
                className="block font-mono text-[11px] uppercase tracking-[0.04em]"
                style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
              >
                Default repository (optional)
              </label>
              <input
                id="gh-repo-input"
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="owner/repo"
                className="mt-1.5 w-full rounded-[8px] border px-3 py-2 font-mono text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--dock-canvas, #0a0a0b)",
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={busy || !tokenInput.trim()}
                className="inline-flex min-h-[36px] items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-opacity disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  backgroundColor: "var(--dock-ink, #f4f4f6)",
                  borderColor: "transparent",
                  color: "var(--dock-canvas, #0a0a0b)",
                }}
              >
                {busy ? "Verifying with GitHub…" : "Verify & save"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowConnectForm(false)
                  setTokenInput("")
                  setError(null)
                }}
                disabled={busy}
                className="inline-flex min-h-[36px] items-center rounded-[8px] px-3 py-1.5 text-[13px] [@media(pointer:coarse)]:min-h-[44px]"
                style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {status?.source === "workspace" && !showConnectForm && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-sm">
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Account</dt>
              <dd className="font-mono text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                @{status.githubLogin}
              </dd>
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Sealed key</dt>
              <dd className="font-mono text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                {status.tokenPrefix}
              </dd>
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Default repo</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {!editingRepo ? (
                  <>
                    <span className="font-mono text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                      {status.defaultRepo ?? "None set"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingRepo(true)}
                      className="font-mono text-[11px] underline"
                      style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                    >
                      Edit
                    </button>
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="owner/repo"
                      className="rounded-[6px] border px-2.5 py-1 font-mono text-xs outline-none"
                      style={{
                        backgroundColor: "var(--dock-canvas, #0a0a0b)",
                        borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                        color: "var(--dock-ink, #f4f4f6)",
                      }}
                    />
                    <button
                      type="button"
                      onClick={saveDefaultRepo}
                      disabled={busy}
                      className="rounded-[6px] border px-2.5 py-1 text-xs"
                      style={{
                        borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                        color: "var(--dock-ink, #f4f4f6)",
                      }}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRepo(false)
                        setRepoInput(status.defaultRepo ?? "")
                      }}
                      className="px-2 py-1 text-xs"
                      style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </dd>
            </dl>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowConnectForm(true)}
                disabled={busy}
                className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              >
                Rotate token
              </button>

              {!confirmingDisconnect ? (
                <button
                  type="button"
                  onClick={() => setConfirmingDisconnect(true)}
                  disabled={busy}
                  className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                  style={{
                    borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                    color: "var(--dock-ink-2, #9b9ba4)",
                  }}
                >
                  Disconnect
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                    Erase workspace token?
                  </span>
                  <button
                    type="button"
                    onClick={disconnect}
                    disabled={busy}
                    className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                    style={{
                      borderColor: "rgba(232,131,107,0.45)",
                      color: "#e8836b",
                    }}
                  >
                    Confirm disconnect
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingDisconnect(false)}
                    className="px-2 py-1 text-xs"
                    style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {notice && (
          <p className="text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
            {notice}
          </p>
        )}
        {error && (
          <p className="text-xs" style={{ color: "#e8836b" }}>
            {error}
          </p>
        )}
      </div>
    </section>
  )
}
