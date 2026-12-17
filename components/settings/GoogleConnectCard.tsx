"use client"

import ConnectionRow, { ContinueLink } from "./ConnectionRow"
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

  useEffect(() => { void load() }, [load])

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
    <ConnectionRow app="google" connected={status?.connected} account={status?.googleEmail}
      error={error} notice={notice} reload={load} reset={() => {
        setConfirming(false)
        setNotice(null)
        if (status) setError(null)
      }}>
      {status && !status.connected && (
        <ContinueLink href="/api/connect/google/start?returnTo=/settings">Continue with Google</ContinueLink>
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
    </ConnectionRow>
  )
}
