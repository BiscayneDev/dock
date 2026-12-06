"use client"

import { useCallback, useEffect, useState } from "react"

interface GoogleConnectionView {
  connected: boolean
  googleEmail: string | null
  scopes: string[]
  expiresAt: string | null
  createdAt: string | null
}

export default function GoogleConnectCard() {
  const [status, setStatus] = useState<GoogleConnectionView | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/connect/google", { cache: "no-store" })
      if (!res.ok) throw new Error("load")
      setStatus((await res.json()) as GoogleConnectionView)
      setError(null)
    } catch {
      setError("Could not load Google Workspace connection.")
    }
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get("google") === "connected") {
      setNotice("Google Calendar & Gmail connected for this workspace.")
    } else if (params.get("google") === "error") {
      const reason = params.get("reason")
      setError(reason ? `Could not connect Google (${reason}).` : "Could not connect Google.")
    }
    void load()
  }, [load])

  async function disconnect() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/connect/google", { method: "DELETE" })
      const data = (await res.json().catch(() => ({}))) as { view?: GoogleConnectionView; error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not disconnect Google")
      if (data.view) setStatus(data.view)
      else await load()
      setConfirming(false)
      setNotice("Google Workspace disconnected and tokens revoked.")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect Google")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
          Google Calendar &amp; Gmail
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
          Lets Chief inspect upcoming meetings, summarize threads, and prepare briefings scoped strictly to this workspace.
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

        {status && !status.connected && (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-sm" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                Not connected.
              </p>
              <p className="text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Authorize with Google OAuth (Calendar + Gmail scopes, AES-256-GCM sealed per workspace).
              </p>
            </div>
            <a
              href="/api/connect/google/start?returnTo=/settings"
              className="inline-flex min-h-[36px] items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                color: "var(--dock-ink, #f4f4f6)",
              }}
            >
              Connect Google
            </a>
          </div>
        )}

        {status?.connected && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-sm">
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Account</dt>
              <dd className="font-mono text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                {status.googleEmail}
              </dd>
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Access</dt>
              <dd className="font-mono text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Google Calendar · Gmail
              </dd>
            </dl>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <a
                href="/api/connect/google/start?returnTo=/settings"
                className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              >
                Switch account
              </a>

              {!confirming ? (
                <button
                  type="button"
                  onClick={() => setConfirming(true)}
                  disabled={busy}
                  className="inline-flex min-h-[34px] items-center rounded-[8px] px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                  style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                >
                  Disconnect
                </button>
              ) : (
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={disconnect}
                    disabled={busy}
                    className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs font-medium [@media(pointer:coarse)]:min-h-[44px]"
                    style={{
                      borderColor: "rgba(239,68,68,0.45)",
                      color: "#f87171",
                    }}
                  >
                    {busy ? "Disconnecting…" : "Confirm disconnect"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    disabled={busy}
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
          <p className="text-xs" style={{ color: "var(--dock-ready, #34d399)" }}>
            {notice}
          </p>
        )}
        {error && (
          <p className="text-xs" style={{ color: "#f87171" }}>
            {error}
          </p>
        )}
      </div>
    </section>
  )
}
