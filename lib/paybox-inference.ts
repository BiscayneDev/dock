import { createHash } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { CALL_UNITS, exactInferenceOffer, inferenceScope, INFERENCE_URL, TREASURY } from "./payment-egress-pure.ts"
import { payboxBudget } from "./paybox-budget.ts"
import { signPayboxCharge } from "./paybox-charge.ts"
import { loadWorkspacePayboxSecrets } from "./paybox-workspace-server.ts"

const hash = (s: string) => createHash("sha256").update(s).digest("hex")
const unavailable = { ok: false, error: "No available allowance for this request. Continue without a second opinion." }
const pending = { ok: false, error: "Payment status uncertain. Do not retry. Check PayBox activity." }
type Run = { admin: SupabaseClient; workspaceId: string; runId: string; ownerId: string; agentKey: string }

// Fixed operation, with no model-controlled URLs, credentials, headers or billing options.
export async function requestSecondOpinion(
  run: Run, question: string,
  host = { fetch, load: loadWorkspacePayboxSecrets, sign: signPayboxCharge, budget: payboxBudget },
) {
  if (typeof question !== "string" || !question.trim() || question.length > 4000) return unavailable
  const { workspaceId, runId, ownerId, agentKey, admin } = run
  const body = JSON.stringify({ model: "auto", max_tokens: 512, messages: [{ role: "user", content: question.trim() }] })
  const op = { workspaceId, runId, requestHash: hash(JSON.stringify([runId, INFERENCE_URL, body])) }
  const budget = host.budget(admin)
  const headers = { "Content-Type": "application/json", "Accept-Payment": "solana/charge" }
  let reserved = false
  let submitted = false
  try {
    const wallet = await host.load(admin, { workspaceId })
    if (!wallet?.signingKey || wallet.ownerId !== ownerId || wallet.network !== "mainnet" ||
        !wallet.walletAddress || !wallet.walletCredentialId) return unavailable
    const input = { ...op, agentKey, ownerId, connectionId: wallet.rowId, scopeHash: inferenceScope,
      network: "mainnet" as const, walletAddress: wallet.walletAddress, amountAtomic: CALL_UNITS }
    const claim = await budget.reserve(input)
    if (!claim.fresh) return { ok:false, error:"Request already handled. Do not retry." }
    reserved = true
    // Never send prompt text during price negotiation.
    const probe = await host.fetch(INFERENCE_URL, {
      method: "POST", headers, body: "{}", redirect: "error", signal: AbortSignal.timeout(8000),
    })
    await probe.body?.cancel()
    const offer = probe.status === 402 && exactInferenceOffer(probe.headers)
    if (!offer) throw Error()
    const { signedTransactionBase64, signature } = await host.sign({
      workspaceId, ownerId, connectionId: wallet.rowId, walletAddress: wallet.walletAddress,
      recipient: TREASURY, amountRaw: CALL_UNITS, network: wallet.network, expiresAt: offer.expiresAt,
    }, { admin })
    const credential = Buffer.from(JSON.stringify({
      challenge: offer.challenge, payload: { type: "transaction", transaction: signedTransactionBase64 },
    })).toString("base64url")
    await budget.recheck(input)
    submitted = true
    if (offer.expiresAt <= Date.now()) return pending
    const response = await host.fetch(INFERENCE_URL, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(75_000),
      headers: { ...headers, "Payment-Authorization": "Payment " + credential },
    })
    const raw = response.headers.get("payment-receipt")
    if (!raw || raw.length > 4096) return pending
    const receipt = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
    if (receipt.challengeId !== offer.challenge.id || receipt.method !== "solana" ||
        receipt.status !== "success" || receipt.reference !== signature) return pending
    await budget.finalize({ ...op, receiptHash: hash(signature) })
    const answer = response.ok ? await response.json().then(r => r?.choices?.[0]?.message?.content).catch(() => null) : null
    return typeof answer === "string" && answer.trim()
      ? { ok:true, answer: answer.slice(0, 8000) }
      : { ok:false, error:"Payment confirmed but no answer was available. Do not retry." }
  } catch {
    if (reserved && !submitted) await budget.hold(op).catch(() => {})
    return submitted ? pending : unavailable
  }
}
