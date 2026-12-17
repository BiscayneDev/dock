"use client"

import PayBoxBudget from "./PayBoxBudget"
import { useCallback, useEffect, useState } from "react"

interface PayboxStatusResponse {
  configured: boolean
  inApp: boolean
  hasSigningKey: boolean
  credentials: Array<{ id: string; label?: string; address?: string; chain?: string }>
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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get("paybox") === "connected") {
      setNotice("PayBox passkey wallet connected for this workspace.")
    } else if (params.get("paybox") === "error") {
      const reason = params.get("reason")
      setError(reason ? `Could not connect PayBox (${reason}).` : "Could not connect PayBox.")
    }
    void load()
  }, [load])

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
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
          PayBox wallet
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
          Connect with a passkey to manage your wallet. Second opinions need separate approval.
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

        {status && !status.configured && (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-sm" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                Not connected.
              </p>
              <p className="text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Choose a Solana mainnet wallet in PayBox. Automatic calls require an autonomous grant.
              </p>
            </div>
            <a
              href="/api/paybox/connect?returnTo=/settings"
              className="inline-flex min-h-[36px] items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                color: "var(--dock-ink, #f4f4f6)",
              }}
            >
              Connect PayBox
            </a>
          </div>
        )}

        {status?.configured && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-sm">
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Wallet</dt>
              <dd className="break-all font-mono text-xs" style={{ color: "var(--dock-ink, #f4f4f6)" }}>
                {status.walletAddress ?? status.wallet ?? "Passkey grant active"}
              </dd>
              <dt style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>Network</dt>
              <dd className="break-all font-mono text-xs" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                Solana ({status.network})
                {status.balances ? ` · $${status.balances.usdc.toFixed(2)} USDC` : ""}
              </dd>
            </dl>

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

        {(status || error) && !busy && (
          <PayBoxBudget mainnetWallet={status?.configured && status.network === "mainnet" ? status.walletAddress : null} />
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
