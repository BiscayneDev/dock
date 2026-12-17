"use client"

import PayBoxBudget from "./PayBoxBudget"
import ConnectionRow, { ContinueLink } from "./ConnectionRow"
import { useCallback, useEffect, useState } from "react"

interface PayboxStatusResponse {
  configured: boolean
  inApp: boolean
  hasSigningKey: boolean
  credentials: Array<{ id: string; label?: string; address?: string; chain?: string; approvalMode?: string }>
  wallet: string | null
  walletAddress?: string | null
  network: "mainnet" | "devnet"
  balances: { usdc: number; sol: number } | null
}

export default function PayBoxConnectCard() {
  const [status, setStatus] = useState<PayboxStatusResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/paybox/status", { cache: "no-store" })
      if (res.status === 403) {
        setStatus(null)
        setError("Only the workspace owner can manage PayBox.")
        return
      }
      if (!res.ok) throw new Error("load")
      setStatus((await res.json()) as PayboxStatusResponse)
      setError(null)
    } catch {
      setError("Could not load PayBox wallet status.")
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function disconnect() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/paybox/disconnect", { method: "POST" })
      if (!res.ok) throw new Error("Could not disconnect PayBox")
      setStatus(null)
      setConfirming(false)
      setNotice("PayBox wallet disconnected from this workspace.")
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect PayBox")
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectionRow app="paybox" connected={status?.configured} account={status?.walletAddress ? "Solana · " + status.walletAddress.slice(0, 5) + "…" + status.walletAddress.slice(-4) : "Check wallet access"}
      error={error} notice={notice} reload={load} reset={() => {
        setConfirming(false)
        setNotice(null)
        if (status) setError(null)
      }}>
      {status && !status.configured && (
        <>
          <div className="rounded-xl border border-[var(--dock-line)] bg-[var(--dock-selection)] p-4 text-[13px] leading-5">
            <p className="font-medium">You decide when agents can spend</p>
            <p className="mt-1 text-[var(--dock-ink-2)]">Connecting doesn’t enable payments. To let an agent pay for second opinions, choose autonomous access in PayBox. Then set a limit and expiry in Dock.</p>
          </div>
          <ContinueLink href="/api/paybox/connect?returnTo=/settings">Continue with PayBox</ContinueLink>
        </>
      )}
      {status?.configured && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-sm">
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Wallet</dt>
              <dd className="break-all font-mono text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                {status.walletAddress ?? "Couldn’t verify wallet access. Reconnect to try again."}
              </dd>
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Network</dt>
              <dd className="break-all font-mono text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Solana ({status.network})
                {status.balances ? ` · $${status.balances.usdc.toFixed(2)} USDC` : ""}
              </dd>
            </dl>

            <p className="text-xs text-[var(--dock-ink-2)]">Reconnecting or disconnecting stops future payments. A new connection needs a new approval.</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <a
                href="/api/paybox/connect?returnTo=/settings"
                className="inline-flex min-h-[34px] items-center rounded-[8px] border px-3 py-1 text-xs [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                  color: "var(--dock-ink, #f4f4f6)",
                }}
              >
                Reconnect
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

      {(status?.configured || error) && !busy && (
        <PayBoxBudget mainnetWallet={status?.network === "mainnet" ? status.walletAddress : null}
          autonomous={status?.credentials?.some(c => c.id === status.wallet && c.approvalMode === "autonomous")} />
      )}
    </ConnectionRow>
  )
}
