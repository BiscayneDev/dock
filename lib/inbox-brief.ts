import { createHmac, timingSafeEqual } from "node:crypto"
import { CONNECTOR_REPLAY_WINDOW_SECONDS } from "./connector-rules.ts"
import { composeScopedSwarmBrief, type LaunchRosterEntry } from "./launch-swarm.ts"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function readInboxBrief(raw: string, headers: Headers, secret: string, now: number) {
  const timestamp = headers.get("x-dinghy-timestamp") ?? ""
  const signature = headers.get("x-dinghy-signature") ?? ""
  if (!secret || raw.length > 2048 || !/^\d{10}$/.test(timestamp) ||
      Math.abs(now - Number(timestamp)) > CONNECTOR_REPLAY_WINDOW_SECONDS ||
      !/^[a-f0-9]{64}$/.test(signature)) return null
  const expected = createHmac("sha256", secret).update(timestamp + "." + raw).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null
  let e
  try { e = JSON.parse(raw) } catch { return null }
  if (!e || Object.keys(e).sort().join(",") !== "account,kind,link,occurrence,owner,v,watch,workspace" ||
      e.v !== 1 || e.kind !== "synthetic.partner-reply" || e.account !== "fixture-inbox" ||
      typeof e.link !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(e.link) ||
      ![e.owner, e.workspace, e.watch, e.occurrence].every(x => typeof x === "string" && uuid.test(x))) return null
  return e as { owner: string; workspace: string; link: string; occurrence: string; watch: string; account: string; v: 1; kind: string }
}

// Fixed assignment and proposed ceiling. No external text, budget or tool selection.
export function inboxProposal(roster: LaunchRosterEntry[]) {
  const chief = roster.find(a => a.isChief)
  if (!chief) return null
  return composeScopedSwarmBrief({
    goal: "Review a synthetic partnership reply for human follow-up.",
    context: "Synthetic inbox · positive reply",
    assignments: [{ agentKey: "deal-flow", prompt: "Draft internal qualification notes only. No outreach or external action." }],
    roster, chiefKey: chief.key, budgetCents: 1, maxBudgetCents: 1,
  })
}
