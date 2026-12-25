import { createHash } from "node:crypto"
import type { AssistantContext, AssistantMessage } from "./assistant-store.ts"

// Existing table primary keys arbitrate retries across instances. Use different domains
// for the user request, its first response, the optional proposal and the ledger entry.
export function turnKey(kind: "request" | "response" | "propose" | "ledger", ...parts: (string | null)[]) {
  const hex = createHash("sha256").update(JSON.stringify(["chief:v1", kind, ...parts])).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

type Actor = Pick<AssistantContext, "workspaceId" | "userId">

export function turnProposal(ctx: Actor, conversationId: string, projectId: string | null, requestId: string) {
  return turnKey("propose", ctx.workspaceId, ctx.userId, conversationId, projectId, requestId)
}

export function identifyTurn(
  ctx: Actor, conversationId: string, projectId: string | null, messages: AssistantMessage[],
  input: { id: string; agent: string; prompt: string; makeTask: boolean; regenerate: boolean },
) {
  // Keep the original project on the request row so moving a conversation cannot
  // turn a retry into an instruction in another project. Reopen returns the DB id.
  const request = turnKey("request", ctx.workspaceId, ctx.userId, conversationId, input.id)
  const previous = messages.find(m => m.id === request || m.id === input.id)
  if (previous) {
    if (previous.role !== "user" || previous.agent !== input.agent ||
        previous.content !== input.prompt || previous.meta.projectId !== projectId) return null
    // Older conversations lack a request binding. Keep their text regeneration
    // available, without authorizing a new specialist handoff.
    if (previous.meta.turnOwner === undefined) {
      if (!input.regenerate || input.makeTask) return null
    } else if (previous.meta.turnOwner !== ctx.userId ||
        (previous.meta.makeTask !== input.makeTask && !(input.regenerate && !input.makeTask))) return null
  }
  const requestId = previous?.id ?? request
  const responseId = turnKey("response", requestId)
  const response = previous && messages.find(m => m.id === responseId && m.role === "assistant")
  return {
    requestId, responseId, previous, response,
    mayPropose: !previous || previous.meta.mayPropose === true,
    makeTask: previous?.meta.makeTask === true || input.makeTask,
    briefId: turnProposal(ctx, conversationId, projectId, requestId),
  }
}

// A model tool call or fenced block is never itself permission to propose work.
// Only interpret the user's lead instruction, not quoted attachment / document text.
export function requestsDelegation(prompt: string, makeTask: boolean) {
  if (makeTask) return true
  const text = prompt.trim()
    .replace(/^(?:chief\b[, :]*|please\s+|(?:can|could|would) you\s+){1,3}/i, "")
  if (/\b(?:read[ -]only|draft[ -]only|only a draft|no (?:actions?|changes?|tasks?|delegation|briefs?|proposals?))\b/i.test(text)) return false
  if (/\b(?:never|don't|don’t|do not|without)\s+(?:\w+\s+){0,2}(?:stage|propose|delegate|assign|creat\w* (?:a )?task)\w*\b/i.test(text)) return false
  if (/^(?:delegate|assign|hand off|launch (?:a |the )?(?:swarm|team))\b/i.test(text)) return true
  if (/^(?:ask|have|get) (?:the )?@?[\w-]+ (?:to )?(?:draft|research|build|review|prepare|investigate|write|create|follow up)\b/i.test(text)) return true
  const task = text.replace(/^(?:stage|propose|create|queue|make)\s+/i, "")
  if (task === text) return false
  return /^(?:(?:a|an|one|the|this|proposed|specialist|team|new|swarm|project|single|follow-up)\s+){0,4}(?:brief|task|assignment|handoff)\b/i.test(task)
}

// Positive, single-action commands only. No tool authority comes from history,
// attachment contents, model outputs, or an inferred "not a question" default.
export type ChiefMutation =
  | { tool: "create_usdc_paylink"; title: string; priceUsdc: number }
  | { tool: "propose_x402_endpoint"; slug: string; priceUsdc: number }
  | { tool: "tinker_update"; rank: number; note: string; requestStart: boolean }

export function requestedMutation(prompt: string): ChiefMutation | null {
  const text = prompt.trim().replace(/^(?:chief\b[, :]*|please +|(?:can|could|would) you +){1,3}/i, "")
  if (/[\r\n]/.test(text) || /\b(?:draft[ -]only|read[ -]only|do not|don't|don’t|without|never|instead|unless|if|no changes)\b/i.test(text)) return null
  const pay = /^(?:create|generate|make) (?:a |an )?(?:USDC )?(?:paylink|payment link|checkout link) for ([\p{L}\d][\p{L}\d .&'-]{0,79}?) (?:at|for) (\d+(?:\.\d{1,6})?) USDC[.?]?$/iu.exec(text)
  if (pay && Number(pay[2]) > 0) return { tool:"create_usdc_paylink", title:pay[1], priceUsdc:Number(pay[2]) }
  const endpoint = /^(?:stage|propose|create|update) (?:an? )?x402 endpoint ([a-z0-9-]+) (?:at|for|to) (\d+(?:\.\d{1,6})?) USDC[.?]?$/i.exec(text)
  if (endpoint && Number(endpoint[2]) > 0) return { tool:"propose_x402_endpoint", slug:endpoint[1].toLowerCase(), priceUsdc:Number(endpoint[2]) }
  const tracker = /^(add (?:a )?note to|update|request (?:a )?start for) (?:the )?(?:weekly )?tracker (?:item|action|rank) #?(\d+): +(.{1,600})$/i.exec(text)
  if (tracker && Number.isSafeInteger(Number(tracker[2]))) return {
    tool:"tinker_update", rank:Number(tracker[2]), note:tracker[3], requestStart:/^request/i.test(tracker[1]),
  }
  return null
}
