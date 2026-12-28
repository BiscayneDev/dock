"use client"

import { isAgentTokenFormat, REPORT_TOKEN_PREFIX } from "@/lib/agent-token-rules"
import { MCP_CLIENTS, mcpClientSetup, type McpClient } from "@/lib/mcp-client-setup"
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
  const [label, setLabel] = useState("Codex")
  const [reportOnly, setReportOnly] = useState(false)
  const [allowFileRun, setAllowFileRun] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [minted, setMinted] = useState<MintResponse | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [client, setClient] = useState<McpClient>("Codex")
  const [copied, setCopied] = useState<"token" | "config" | null>(null)
  const [showToken, setShowToken] = useState(false)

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
    setCopied(null)
    setShowToken(false)
    try {
      // Validate the local origin before requesting a one-time credential.
      mcpClientSetup(window.location.origin, reportOnly, client)
      const scopes = reportOnly ? ["report"] : allowFileRun ? ["read", "file_run"] : ["read"]
      const res = await fetch("/api/agent-tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: label.trim() || "agent", scopes }),
      })
      const data = (await res.json().catch(() => ({}))) as MintResponse & { error?: string }
      if (!res.ok || typeof data.token !== "string" || !data.token) throw new Error(data.error ?? "Could not create the token")
      if (!isAgentTokenFormat(data.token) || data.token.startsWith(REPORT_TOKEN_PREFIX) !== reportOnly ||
          !Array.isArray(data.record?.scopes) || data.record.scopes.length !== scopes.length ||
          !scopes.every(scope => data.record.scopes.includes(scope))) {
        if (data.record?.id && Array.isArray(data.record.scopes)) setTokens(current => [data.record, ...current])
        throw new Error("This server did not issue the requested token. Revoke the unexpected token before retrying.")
      }
      // Keep only the one-time token and its record; the response also contains
      // a legacy header/config hint, which this UI does not need.
      setMinted({ token: data.token, record: data.record })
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
      if (minted?.record.id === id) finishSetup()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke the token")
    } finally {
      setBusy(false)
    }
  }

  // Use the current Dock origin, not an endpoint supplied in the token response.
  const reportMinted = minted?.record.scopes.length === 1 && minted.record.scopes[0] === "report"
  const setup = minted ? mcpClientSetup(window.location.origin, reportMinted, client) : null

  async function copy(kind: "token" | "config") {
    if (!minted || !setup) return
    setError(null)
    setCopied(null)
    try {
      await navigator.clipboard.writeText(kind === "token" ? minted.token : setup.config)
      setCopied(kind)
    } catch {
      setError(kind === "token"
        ? "Clipboard is blocked. Show the token and copy it manually."
        : "Clipboard is blocked. Select the configuration and copy it manually.")
    }
  }

  function finishSetup() {
    setMinted(null)
    setShowToken(false)
    setCopied(null)
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
          Agent access
        </h2>
        <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
          Connect Codex, Claude Code, Hermes or another MCP client. Choose what it may do in this workspace.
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
              placeholder="Codex"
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

        {minted && setup && (
          <div className="space-y-4 rounded-[8px] border p-4" style={{ borderColor: "var(--dock-line-2)" }}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
                  Connect your client
                </h3>
                <p className="mt-1 text-[12px]" style={{ color: "var(--dock-ink-3)" }}>
                  Token · {minted.record.scopes.join(" · ")} · shown once
                </p>
              </div>
              <button type="button" onClick={finishSetup}
                className="rounded-[6px] border px-2.5 py-1 text-[12px] hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2">
                Done
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void copy("token")}
                  className="rounded-[6px] border px-2.5 py-1 text-[12px] hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2">
                  Copy token
                </button>
                <button type="button" aria-pressed={showToken} onClick={() => setShowToken(v => !v)}
                  className="rounded-[6px] border px-2.5 py-1 text-[12px] hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2">
                  {showToken ? "Hide token" : "Show token"}
                </button>
              </div>
              {showToken && (
                <code className="block break-all font-mono text-[12px]" style={{ color: "var(--dock-ink)" }}>
                  {minted.token}
                </code>
              )}
              <p className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                Save the token as <code className="font-mono">{setup.secret}</code> in your client&apos;s secret store or process environment. Never paste it into a chat, a shared file or a config. Closing this setup hides the token permanently.
              </p>
              {client === "Codex" && (
                <p className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                  Codex Cloud: in Settings, open Codex Cloud → Personal vault and add it as a network secret restricted to this Dock host in the selected environment. For local Codex, make the variable available to the process that starts Codex.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>Client</span>
                  <select value={client} onChange={event => { setClient(event.target.value as McpClient); setCopied(null) }}
                    className="min-h-[36px] rounded-[8px] border px-2.5 py-1 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{ backgroundColor: "var(--dock-canvas)", borderColor: "var(--dock-line-2)", color: "var(--dock-ink)" }}>
                    {MCP_CLIENTS.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
                <button type="button" onClick={() => void copy("config")}
                  className="rounded-[6px] border px-2.5 py-1 text-[12px] hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2">
                  Copy config
                </button>
              </div>
              <p className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                Add this entry to <code className="font-mono">{setup.destination}</code>, preserving your existing servers. This configuration contains no token.
              </p>
              <pre className="max-w-full overflow-x-auto rounded-[6px] p-3 font-mono text-[11.5px] leading-relaxed"
                style={{ backgroundColor: "var(--dock-canvas)", color: "var(--dock-ink-2)" }}>
                {setup.config}
              </pre>
              <p className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                Restart the client and check its MCP tools before use.
              </p>
            </div>

            {reportMinted && (
              <p className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                Expect only <code className="font-mono">dock_report_pr</code>. After saving your token, open <a href="/work?tab=board" target="_blank" rel="noreferrer" className="underline underline-offset-2">Work → Board</a> in your browser, select the destination project and copy its <code className="font-mono">venture</code> UUID from the web address. Give the client that project ID, not your token. Reports appear in In Review, marked unverified.
              </p>
            )}
            <p role="status" className="text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
              {copied === "token" ? "Token copied. Save it securely, then clear your clipboard." : copied === "config" ? "Configuration copied." : ""}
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
