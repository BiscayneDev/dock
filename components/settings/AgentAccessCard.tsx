"use client"

import { REPORT_TOKEN_PREFIX } from "@/lib/agent-token-rules"
import { useEffect, useState } from "react"

// Settings: agent access over MCP. Mint a workspace-scoped token, copy the client
// config, revoke it later. The plaintext token is shown once and never stored.

interface TokenRecord {
  id: string
  label: string
  scopes: string[]
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

interface MintResponse {
  token: string
  record: TokenRecord
  mcp: { url: string; header: string; hint: string }
}

function shortDate(value: string | null): string {
  if (!value) return "Never"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Unknown"
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

export default function AgentAccessCard() {
  const [tokens, setTokens] = useState<TokenRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [label, setLabel] = useState("hermes")
  const [reportOnly, setReportOnly] = useState(false)
  const [allowFileRun, setAllowFileRun] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [minted, setMinted] = useState<MintResponse | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const res = await fetch("/api/agent-tokens", { cache: "no-store", signal: controller.signal })
        const data = (await res.json().catch(() => ({}))) as { tokens?: TokenRecord[]; error?: string }
        if (!res.ok) throw new Error(data.error ?? "Could not load tokens")
        if (controller.signal.aborted) return
        setTokens((data.tokens ?? []).filter((token) => !token.revoked_at))
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load tokens")
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  async function mint() {
    setBusy(true)
    setMinted(null)
    setError(null)
    setCopied(false)
    try {
      const scopes = reportOnly ? ["report"] : allowFileRun ? ["read", "file_run"] : ["read"]
      const res = await fetch("/api/agent-tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: label.trim() || "agent", scopes }),
      })
      const data = (await res.json().catch(() => ({}))) as MintResponse & { error?: string }
      if (!res.ok || !data.token) throw new Error(data.error ?? "Could not create the token")
      if (reportOnly && (!data.token.startsWith(REPORT_TOKEN_PREFIX) ||
          data.record?.scopes?.length !== 1 || data.record.scopes[0] !== "report")) {
        if (data.record?.id && Array.isArray(data.record.scopes)) setTokens(current => [data.record, ...current])
        throw new Error("This server did not issue a report-only token. Revoke the unexpected token before retrying.")
      }
      setMinted(data)
      setTokens((current) => [data.record, ...current])
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the token")
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/agent-tokens?id=${encodeURIComponent(id)}`, { method: "DELETE" })
      if (!res.ok) throw new Error("Could not revoke the token")
      setTokens((current) => current.filter((token) => token.id !== id))
      setRevoking(null)
      if (minted?.record.id === id) setMinted(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke the token")
    } finally {
      setBusy(false)
    }
  }

  async function copyToken() {
    if (!minted) return
    try {
      await navigator.clipboard.writeText(minted.token)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError("Clipboard is blocked in this browser. Select the token and copy it manually.")
    }
  }

  const configSnippet = minted
    ? `mcp_servers:\n  dock:\n    transport: http\n    url: ${minted.mcp.url}\n    headers:\n      Authorization: "Bearer ${minted.token}"`
    : ""

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
          Agent access
        </h2>
        <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
          Let Hermes, Claude Code, Codex or Cursor read this workspace and file budgeted runs over MCP.
        </p>
      </div>

      <div
        className="space-y-4 rounded-[10px] border p-5"
        style={{ backgroundColor: "var(--dock-panel)", borderColor: "var(--dock-line)" }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[180px] flex-1 flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-wider" style={{ color: "var(--dock-ink-3)" }}>
              Label
            </span>
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value.slice(0, 80))}
              placeholder="hermes"
              className="h-9 rounded-[8px] border bg-transparent px-3 text-[13px] outline-none focus-visible:border-white/40"
              style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
            />
          </label>

          <label className="flex h-9 items-center gap-2 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            <input
              type="checkbox"
              disabled={busy || reportOnly}
              checked={allowFileRun}
              onChange={(event) => setAllowFileRun(event.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-transparent"
            />
            May file runs
          </label>
          <label className="flex items-center gap-2 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            <input type="checkbox" disabled={busy} checked={reportOnly} className="h-4 w-4"
              onChange={(event) => { setReportOnly(event.target.checked); setAllowFileRun(false) }} />
            Report PRs only (no workspace reads or runs)
          </label>

          <button
            type="button"
            onClick={mint}
            disabled={busy}
            className="inline-flex min-h-[36px] items-center rounded-[8px] px-3.5 text-[13px] font-medium transition-opacity disabled:opacity-50"
            style={{ backgroundColor: "var(--dock-ink)", color: "var(--dock-canvas)" }}
          >
            {busy ? "Creating…" : "Create token"}
          </button>
        </div>

        <p className="text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
          {reportOnly
            ? "This client can add unverified GitHub PRs to Work → Board. Everyone in the workspace can see the report and client label."
            : "Tokens start read-only. Enabling “May file runs” also allows budgeted work, proposed briefs, email ingestion and knowledge sync through connected accounts."}
        </p>

        {minted && (
          <div className="space-y-3 rounded-[8px] border p-4" style={{ borderColor: "var(--dock-line-2)" }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] uppercase tracking-wider" style={{ color: "var(--dock-ink-3)" }}>
                Token · {minted.record.scopes.join(" · ")} · shown once
              </span>
              <button
                type="button"
                onClick={copyToken}
                className="rounded-[6px] border px-2.5 py-1 text-[12px] transition-colors hover:bg-[var(--dock-selection)]"
                style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}
              >
                {copied ? "Copied" : "Copy token"}
              </button>
            </div>
            <code className="block break-all font-mono text-[12px]" style={{ color: "var(--dock-ink)" }}>
              {minted.token}
            </code>
            <pre
              className="overflow-x-auto rounded-[6px] p-3 font-mono text-[11.5px] leading-relaxed"
              style={{ backgroundColor: "var(--dock-canvas)", color: "var(--dock-ink-2)" }}
            >
              {configSnippet}
            </pre>
            <p className="text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
              Paste into <span className="font-mono">~/.hermes/config.yaml</span>, or use{" "}
              <span className="font-mono">claude mcp add --transport http dock {minted.mcp.url} --header &quot;Authorization: Bearer …&quot;</span>.
            </p>
          </div>
        )}

        {error && <p className="text-[13px] text-red-400">{error}</p>}

        <div className="space-y-2">
          {loading && <p className="text-[13px]" style={{ color: "var(--dock-ink-3)" }}>Loading…</p>}
          {!loading && tokens.length === 0 && (
            <p className="text-[13px]" style={{ color: "var(--dock-ink-3)" }}>No agent tokens yet.</p>
          )}
          {tokens.map((token) => (
            <div
              key={token.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t pt-2 first:border-t-0 first:pt-0"
              style={{ borderColor: "var(--dock-line)" }}
            >
              <div className="min-w-0">
                <p className="truncate text-[13px]" style={{ color: "var(--dock-ink)" }}>
                  {token.label || "agent"}{" "}
                  <span className="font-mono text-[11px]" style={{ color: "var(--dock-ink-3)" }}>
                    {token.scopes.join(" · ")}
                  </span>
                </p>
                <p className="text-[11px]" style={{ color: "var(--dock-ink-3)" }}>
                  Created {shortDate(token.created_at)} · last used {shortDate(token.last_used_at)}
                </p>
              </div>
              {revoking === token.id ? (
                <div className="flex items-center gap-2">
                  <span className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>Revoke?</span>
                  <button
                    type="button"
                    onClick={() => revoke(token.id)}
                    disabled={busy}
                    className="rounded-[6px] bg-red-600 px-2.5 py-1 text-[12px] text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    Revoke
                  </button>
                  <button
                    type="button"
                    onClick={() => setRevoking(null)}
                    className="px-2 py-1 text-[12px]"
                    style={{ color: "var(--dock-ink-2)" }}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setRevoking(token.id)}
                  className="rounded-[6px] border px-2.5 py-1 text-[12px] transition-colors hover:bg-[var(--dock-selection)]"
                  style={{ borderColor: "var(--dock-line-2)", color: "var(--dock-ink-2)" }}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
