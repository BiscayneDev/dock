"use client"

import { useCallback, useEffect, useState } from "react"

interface CommerceConnectionView {
  connected: boolean
  workspaceSlug: string
  solanaUsdcAddress: string | null
  baseUsdcAddress: string | null
  commerceApiKeyPrefix: string | null
  webhookSecretConfigured: boolean
  commerceCheckoutBaseUrl: string | null
  webhookUrl: string
  sellerBaseUrl: string
  updatedAt: string | null
}

export default function CommerceConnectCard() {
  const [status, setStatus] = useState<CommerceConnectionView | null>(null)
  const [slugInput, setSlugInput] = useState("")
  const [solInput, setSolInput] = useState("")
  const [baseInput, setBaseInput] = useState("")
  const [apiKeyInput, setApiKeyInput] = useState("")
  const [webhookSecretInput, setWebhookSecretInput] = useState("")
  const [editing, setEditing] = useState(false)
  const [confirmingPayoutChange, setConfirmingPayoutChange] = useState(false)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [copiedWebhook, setCopiedWebhook] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/connect/commerce", { cache: "no-store" })
      if (!res.ok) throw new Error("load")
      const data = (await res.json()) as CommerceConnectionView
      setStatus(data)
      setSlugInput(data.workspaceSlug ?? "")
      setSolInput(data.solanaUsdcAddress ?? "")
      setBaseInput(data.baseUsdcAddress ?? "")
      setError(null)
    } catch {
      setError("Could not load USDC Commerce configuration.")
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function save(confirmPayoutChange = false) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/connect/commerce", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceSlug: slugInput.trim() || undefined,
          solanaUsdcAddress: solInput.trim() || null,
          baseUsdcAddress: baseInput.trim() || null,
          ...(apiKeyInput.trim() ? { commerceApiKey: apiKeyInput.trim() } : {}),
          ...(webhookSecretInput.trim()
            ? { commerceWebhookSecret: webhookSecretInput.trim() }
            : {}),
          confirmPayoutChange,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as CommerceConnectionView & {
        error?: string
        requiresConfirmation?: boolean
      }
      if (res.status === 409 && data.requiresConfirmation) {
        setConfirmingPayoutChange(true)
        return
      }
      if (!res.ok) throw new Error(data.error ?? "Could not save USDC revenue configuration.")
      setStatus(data)
      setApiKeyInput("")
      setWebhookSecretInput("")
      setConfirmingPayoutChange(false)
      setEditing(false)
      setNotice("Saved non-custodial USDC revenue configuration.")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save USDC revenue configuration.")
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/connect/commerce", { method: "DELETE" })
      if (!res.ok) throw new Error("disconnect")
      setConfirmingDisconnect(false)
      setEditing(false)
      await load()
      setNotice("Disconnected MoonPay Commerce and cleared receiving addresses.")
    } catch {
      setError("Could not disconnect USDC revenue rail.")
    } finally {
      setBusy(false)
    }
  }

  function copyWebhookUrl() {
    if (!status?.webhookUrl) return
    navigator.clipboard
      .writeText(status.webhookUrl)
      .then(() => {
        setCopiedWebhook(true)
        setTimeout(() => setCopiedWebhook(false), 1800)
      })
      .catch(() => null)
  }

  const fieldStyle = {
    backgroundColor: "var(--dock-canvas)",
    border: "1px solid var(--dock-control-line)",
    color: "var(--dock-ink)",
  } as const

  return (
    <section
      className="rounded-[10px] border p-5"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
              USDC Revenue Rail (MoonPay Commerce &amp; x402)
            </h2>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px]"
              style={{
                borderColor: "var(--dock-line-2)",
                color: status?.connected ? "var(--dock-ink)" : "var(--dock-ink-2)",
              }}
            >
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] rounded-full"
                style={{
                  backgroundColor: status?.connected ? "var(--dock-ready)" : "rgba(255,255,255,0.24)",
                }}
              />
              {status?.connected ? "Active" : "Not connected"}
            </span>
          </div>
          <p className="mt-1 max-w-[60ch] text-[13px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
            Non-custodial Solana USDC (primary) and Base USDC (secondary) receiving wallets plus MoonPay Commerce webhook verification. Agents sell via paylinks and Y/N-approved x402 seller endpoints; funds settle straight to your wallet.
          </p>
        </div>

        {!editing && (
          <button
            type="button"
            onClick={() => {
              setEditing(true)
              setNotice(null)
              setError(null)
            }}
            className="min-h-[34px] rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            {status?.connected ? "Update wallets & keys" : "Connect USDC rail"}
          </button>
        )}
      </div>

      {status && (
        <div
          className="mt-4 space-y-2 rounded-[8px] border p-3.5 text-[12.5px]"
          style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span style={{ color: "var(--dock-ink-2)" }}>Solana USDC wallet</span>
            <span className="font-mono text-[11.5px]" style={{ color: "var(--dock-ink)" }}>
              {status.solanaUsdcAddress ?? "Not set"}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span style={{ color: "var(--dock-ink-2)" }}>Base USDC wallet</span>
            <span className="font-mono text-[11.5px]" style={{ color: "var(--dock-ink)" }}>
              {status.baseUsdcAddress ?? "Not set"}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span style={{ color: "var(--dock-ink-2)" }}>Seller x402 namespace</span>
            <span className="font-mono text-[11.5px]" style={{ color: "var(--dock-ink)" }}>
              {status.sellerBaseUrl}/&lt;endpoint&gt;
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span style={{ color: "var(--dock-ink-2)" }}>MoonPay Commerce webhook</span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
                {status.webhookSecretConfigured ? "HMAC active" : "Secret unset"}
              </span>
              <button
                type="button"
                onClick={copyWebhookUrl}
                className="rounded-[6px] border px-2 py-0.5 font-mono text-[11px] hover:bg-[var(--dock-selection)]"
                style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
              >
                {copiedWebhook ? "Copied" : "Copy URL"}
              </button>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save(false)
          }}
          className="mt-4 space-y-3.5 border-t pt-4"
          style={{ borderColor: "var(--dock-line)" }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                Solana USDC address (primary)
              </label>
              <input
                type="text"
                value={solInput}
                onChange={(e) => setSolInput(e.target.value)}
                placeholder="Base58 Solana wallet address"
                className="min-h-[38px] w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px]"
                style={fieldStyle}
              />
            </div>

            <div>
              <label className="mb-1 block font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                Base USDC address (secondary)
              </label>
              <input
                type="text"
                value={baseInput}
                onChange={(e) => setBaseInput(e.target.value)}
                placeholder="0x... Base wallet address"
                className="min-h-[38px] w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px]"
                style={fieldStyle}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                Seller slug
              </label>
              <input
                type="text"
                value={slugInput}
                onChange={(e) => setSlugInput(e.target.value)}
                placeholder="acme-labs"
                className="min-h-[38px] w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px]"
                style={fieldStyle}
              />
            </div>

            <div>
              <label className="mb-1 block font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                MoonPay Commerce API key (optional)
              </label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={status?.commerceApiKeyPrefix ?? "Paste API key"}
                className="min-h-[38px] w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px]"
                style={fieldStyle}
              />
            </div>

            <div>
              <label className="mb-1 block font-mono text-[11px]" style={{ color: "var(--dock-ink-2)" }}>
                Webhook signing secret (optional)
              </label>
              <input
                type="password"
                value={webhookSecretInput}
                onChange={(e) => setWebhookSecretInput(e.target.value)}
                placeholder={status?.webhookSecretConfigured ? "Configured" : "whsec_..."}
                className="min-h-[38px] w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px]"
                style={fieldStyle}
              />
            </div>
          </div>

          {confirmingPayoutChange && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border p-3 text-[13px]"
              style={{ borderColor: "var(--dock-line-2)", backgroundColor: "var(--dock-canvas)" }}
            >
              <span style={{ color: "var(--dock-ink)" }}>
                Confirm changing your venture&apos;s live USDC receiving wallet?
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void save(true)}
                className="rounded-[6px] border px-3 py-1 font-medium"
                style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
              >
                Confirm payout change
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div>
              {status?.connected && !confirmingDisconnect && (
                <button
                  type="button"
                  onClick={() => setConfirmingDisconnect(true)}
                  className="text-[12.5px] underline underline-offset-4"
                  style={{ color: "var(--dock-ink-2)" }}
                >
                  Disconnect rail
                </button>
              )}
              {confirmingDisconnect && (
                <span className="inline-flex items-center gap-2 text-[12.5px]">
                  <span style={{ color: "var(--dock-ink-2)" }}>Revoke commerce config?</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void disconnect()}
                    className="underline underline-offset-4"
                    style={{ color: "#f0b9b9" }}
                  >
                    Yes, disconnect
                  </button>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditing(false)
                  setConfirmingPayoutChange(false)
                }}
                className="min-h-[34px] rounded-[8px] border px-3 py-1 text-[13px]"
                style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[34px] rounded-[8px] border px-3.5 py-1 text-[13px] font-medium"
                style={{
                  borderColor: "var(--dock-line-2)",
                  backgroundColor: "var(--dock-canvas)",
                  color: "var(--dock-ink)",
                }}
              >
                {busy ? "Saving…" : "Save USDC rail"}
              </button>
            </div>
          </div>
        </form>
      )}

      {error && (
        <p className="mt-3 text-[12.5px]" style={{ color: "#f0b9b9" }}>
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
          {notice}
        </p>
      )}
    </section>
  )
}
