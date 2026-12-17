import { useEffect, useRef, useState } from "react"
import type { PayboxGrant } from "../../lib/paybox-budget"

type Budget = {
  agents: { key: string; name: string }[]
  grant: PayboxGrant | null
  walletAddress: string | null
  signerReady: boolean
  connectionId: string | null
}

const endpoint = "/api/paybox/budget"
const control = "mt-1 block min-h-10 w-full rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-panel)] px-2 text-sm text-[var(--dock-ink)]"
const action = "min-h-10 rounded-lg border border-[var(--dock-line-2)] px-3 font-medium text-[var(--dock-ink)] hover:bg-[var(--dock-selection)] disabled:opacity-50"

export default function PayBoxBudget({ mainnetWallet, autonomous }: { autonomous?: boolean; mainnetWallet?: string | null }) {
  const [data, setData] = useState<Budget | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [calls, setCalls] = useState("10")
  const agent = useRef<HTMLSelectElement>(null)
  const approval = useRef<HTMLInputElement>(null)
  const signingKey = useRef<HTMLInputElement>(null)

  useEffect(() => { if (editing) agent.current?.focus() }, [editing])

  async function refresh(signal?: AbortSignal) {
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal })
      if (signal?.aborted) return
      if (response.status === 403) {
        setData(null)
        setError("")
        return
      }
      if (!response.ok) throw new Error()
      const next: Budget = await response.json()
      if (!signal?.aborted) {
        setData(next)
        setError("")
      }
    } catch {
      if (signal?.aborted) return
      setData(null)
      setError("Could not verify the current request limit.")
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [])

  async function update(form?: HTMLFormElement) {
    if (busy || !data) return
    const fields = form && new FormData(form)
    const body = fields ? JSON.stringify({
      connectionId: data.connectionId,
      agentKey: fields.get("agentKey"),
      calls: Number(calls),
      days: Number(fields.get("days")),
      signingKey: signingKey.current?.value.trim(),
    }) : undefined
    if (signingKey.current) signingKey.current.value = ""
    setBusy(true)
    setError("")
    try {
      const response = await fetch(endpoint, {
        method: form ? "POST" : "DELETE", headers: { "Content-Type": "application/json" }, body,
      })
      if (!response.ok || (await response.json()).ok !== true) throw new Error()
      setEditing(false)
      await refresh()
    } catch {
      setData(null)
      setError("Could not confirm this change. Refresh the limit before trying again.")
    } finally {
      setBusy(false)
    }
  }

  if (!data && !error) return null
  const grant = data?.grant
  const count = Number(calls)
  const valid = Number.isInteger(count) && count >= 1 && count <= 1000
  const connected = mainnetWallet && mainnetWallet === data?.walletAddress && data.connectionId
  const requests = (units: string) => Number(units) / Number(grant?.perCallAtomic)

  return (
    <div className="space-y-3 border-t border-[var(--dock-line)] pt-4 text-xs text-[var(--dock-ink-2)]">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-[var(--dock-ink)]">Second opinions</h3>
        <button type="button" disabled={busy} onClick={() => { setBusy(true); setData(null); void refresh().finally(() => setBusy(false)) }} className="underline">Refresh limit</button>
      </div>
      {error && <p role="alert" className="text-red-400">{error}</p>}
      {data && <p>An agent can ask Shipyard Inference for feedback on cloud tasks you start in Build mode. Each request costs 0.001 USDC plus network fees.</p>}
      {grant ? (
        <div className="space-y-2" aria-live="polite">
          <p className="break-words text-sm text-[var(--dock-ink)]">
            {grant.active ? "Active" : "Inactive"} · {data.agents.find(a => a.key === grant.agentKey)?.name ?? grant.agentKey}
          </p>
          <p>{requests(grant.spentAtomic)} of {requests(grant.capAtomic)} requests used · {requests(grant.reservedAtomic)} reserved · {requests(grant.heldAtomic)} held for verification</p>
          <p className="break-all">Wallet · {grant.walletAddress}</p>
          <p>Expiry · {new Date(grant.expiresAt).toLocaleString()}</p>
          <p>Revoking stops future requests. Payments already submitted may still settle.</p>
          <button type="button" className={action} disabled={busy} onClick={() => void update()}>
            Revoke approval
          </button>
        </div>
      ) : data && (!connected ? (
        <p>Connect a mainnet wallet to set a request limit.</p>
      ) : !autonomous ? (
        <p>To allow automatic requests, reconnect with an autonomous wallet grant in PayBox.</p>
      ) : !data.agents.length ? (
        <p>Add an agent before approving requests.</p>
      ) : !editing ? (
        <button type="button" className="dock-continue" onClick={() => setEditing(true)}>Set a request limit</button>
      ) : (
        <form key={data.connectionId} autoComplete="off" onSubmit={event => { event.preventDefault(); void update(event.currentTarget) }}>
          <fieldset onChange={e => { if (approval.current && e.nativeEvent.target !== approval.current) approval.current.checked = false }} disabled={busy} className="space-y-3">
            <div className="grid gap-3 grid-cols-2 [&>label:first-child]:col-span-2 [&>label]:min-w-0">
              <label>Agent
                <select ref={agent} required name="agentKey" defaultValue="" className={control}>
                  <option value="" disabled>Choose an agent</option>
                  {data.agents.map(a => <option value={a.key} key={a.key}>{a.name} ({a.key})</option>)}
                </select>
              </label>
              <label>Requests (1–1,000)
                <input required type="number" min={1} max={1000} step={1} value={calls} onChange={e => setCalls(e.target.value)} className={control} />
              </label>
              <label>Duration
                <select name="days" className={control}>
                  <option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
                </select>
              </label>
            </div>
            {!data.signerReady && (
              <label className="block">PayBox signing key · PayBox settings → Signing keys
                <input ref={signingKey} className={control} required type="password" autoComplete="off" pattern="pbxk1[.].+" placeholder="pbxk1.…" />
              </label>
            )}
            <p>The Solana fee is capped at 5,000 lamports per request.</p>
            {valid && <p className="font-medium text-[var(--dock-ink)]">Maximum total · {(count / 1000).toFixed(3)} USDC + {(count * 0.000005).toFixed(6)} SOL</p>}
            <label className="flex items-center gap-2">
              <input ref={approval} required type="checkbox" />
              Allow this agent to pay automatically within these limits.
            </label>
            <button className="dock-continue disabled:opacity-50" disabled={!valid} type="submit">
              Approve automatic payments
            </button>
            <button type="button" className="w-full py-2" onClick={() => setEditing(false)}>Cancel</button>
          </fieldset>
        </form>
      ))}
    </div>
  )
}
