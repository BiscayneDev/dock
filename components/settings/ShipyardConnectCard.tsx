"use client"

import ConnectionRow from "./ConnectionRow"
import { useCallback, useEffect, useState } from "react"

// Settings: connect this workspace to Shipyard Inference. Connect opens the Shipyard consent screen;
// the key is sealed on the server and never shown here. Disconnect revokes it at the gateway.

interface ConnectionStatus {
  connected: boolean
  keyId?: string
  scopes?: string[]
  budgetUsd?: number
  createdAt?: string
}

export default function ShipyardConnectCard() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/connect/shipyard", { cache: "no-store" })
      if (!res.ok) throw new Error("load")
      setStatus((await res.json()) as ConnectionStatus)
      setError(null)
    } catch {
      setError("Could not load the Shipyard connection")
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function connect() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/connect/shipyard/start", { method: "POST" })
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
      if (!res.ok || !data.url) throw new Error(data.error ?? "Could not start")
      window.location.assign(data.url)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the connection")
      setBusy(false)
    }
  }

  async function disconnect() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/connect/shipyard", { method: "DELETE" })
      if (!res.ok) throw new Error("disconnect")
      setConfirming(false)
      setNotice("Shipyard disconnected. The key is revoked.")
      await load()
    } catch {
      setError("Could not disconnect Shipyard")
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectionRow app="shipyard" connected={status?.connected}
      error={error} notice={notice} reload={load} reset={() => {
        setConfirming(false)
        setNotice(null)
        if (status) setError(null)
      }}>
      {status && !status.connected && (
        <button type="button" onClick={connect} disabled={busy} className="dock-continue">
          {busy ? "Opening Shipyard…" : "Continue with Shipyard"}
        </button>
      )}
      {status?.connected && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-zinc-500">Status</dt>
              <dd className="text-emerald-400">Connected</dd>
              <dt className="text-zinc-500">Scopes</dt>
              <dd className="text-zinc-200">{(status.scopes ?? []).join(", ") || "none"}</dd>
              <dt className="text-zinc-500">Budget</dt>
              <dd className="text-zinc-200">${(status.budgetUsd ?? 0).toFixed(2)} per connection</dd>
              <dt className="text-zinc-500">Key ID</dt>
              <dd className="font-mono text-xs text-zinc-300">{status.keyId}</dd>
            </dl>
            {!confirming ? (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={busy}
                className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-900 disabled:opacity-50"
              >
                Disconnect
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-sm text-zinc-400">Revoke this key?</span>
                <button type="button" onClick={disconnect} disabled={busy} className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:opacity-50">
                  Revoke
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="rounded-md px-3 py-1.5 text-sm text-zinc-400 hover:text-zinc-200">
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
    </ConnectionRow>
  )
}
