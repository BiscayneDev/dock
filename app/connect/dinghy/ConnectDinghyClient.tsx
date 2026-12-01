"use client"

import { useState } from "react"
import Link from "next/link"

interface Props {
  chiefName: string
  userEmail: string | null
  alreadyConnected: boolean
  state: string | null
}

export function ConnectDinghyClient({
  chiefName,
  userEmail,
  alreadyConnected,
  state,
}: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConnect() {
    setBusy(true)
    setError(null)
    try {
      if (alreadyConnected) {
        await fetch("/api/connector/setup", { method: "DELETE" }).catch(() => null)
      }
      const res = await fetch("/api/connector/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state ? { state } : {}),
      })
      const data = (await res.json().catch(() => ({}))) as {
        callbackUrl?: string
        connectUrl?: string
        error?: string
      }
      if (!res.ok) {
        setError(data.error ?? "Could not authorize Dinghy right now. Try again.")
        setBusy(false)
        return
      }
      const dest = data.callbackUrl ?? data.connectUrl
      if (!dest) {
        setError("Missing Dinghy return URL.")
        setBusy(false)
        return
      }
      window.location.assign(dest)
    } catch {
      setError("Network error while connecting to Dinghy. Try again.")
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-md space-y-6">
      <div className="space-y-2">
        <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-zinc-500">
          Dock · Dinghy iMessage Bridge
        </p>
        <h1 className="text-2xl font-medium tracking-tight text-zinc-100">
          Connect your Dock workspace to Dinghy
        </h1>
        <p className="text-sm leading-relaxed text-zinc-400">
          Link your Chief of Staff ({chiefName}) and specialist crew to your iMessage thread.
          {alreadyConnected
            ? " This workspace already has an active Dinghy link; continuing will refresh it cleanly."
            : ""}
        </p>
      </div>

      <div className="border-y border-zinc-800/90 py-4 space-y-2.5 text-xs text-zinc-300">
        <div className="flex items-start justify-between gap-4">
          <span className="text-zinc-500">Chief of Staff</span>
          <span className="font-mono text-zinc-200">@{chiefName}</span>
        </div>
        {userEmail ? (
          <div className="flex items-start justify-between gap-4">
            <span className="text-zinc-500">Dock account</span>
            <span className="font-mono text-zinc-300 truncate max-w-[240px]">{userEmail}</span>
          </div>
        ) : null}
        <div className="pt-1 text-zinc-400 leading-relaxed">
          Approvals for GitHub PRs, hosted x402 USDC endpoints, and wallet payouts arrive in
          iMessage for your explicit yes or no. Dock cannot read your private messages.
        </div>
      </div>

      {error ? (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      ) : null}

      <div className="space-y-3">
        <button
          type="button"
          onClick={handleConnect}
          disabled={busy}
          className="dock-action w-full justify-center py-2.5 text-sm font-medium disabled:opacity-50"
        >
          {busy ? "Connecting to Dinghy..." : alreadyConnected ? "Reconnect to Dinghy" : "Connect to Dinghy"}
        </button>
        <div className="flex items-center justify-between text-xs text-zinc-500">
          <Link href="/work" className="hover:text-zinc-300 transition-colors">
            Cancel and open Dock
          </Link>
          <span>Disconnect anytime with &quot;unlink dock&quot;</span>
        </div>
      </div>
    </div>
  )
}
