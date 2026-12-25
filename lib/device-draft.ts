/** Hosted, device-local working copies only. Neither an authorization source nor a sync protocol. */
export type DraftScope = {
  mode: "hosted"
  workspaceId: string
  userId: string
  projectId: string | null
  conversationId: string
  agent: string
}
type Kind = "home" | "composer" | "pending" | "station"
type Value = { text: string; clientId?: string; reattach?: boolean }
export type DeviceDraft = Value & { revision: string }
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">
const PREFIX = "dock:draft:v1:"
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function draftKey(scope: DraftScope, kind: Kind, source?: string) {
  const { mode, workspaceId, userId, projectId, conversationId, agent } = scope
  if (mode !== "hosted" || !workspaceId || !userId || !conversationId || !agent ||
      (projectId !== null && !projectId) || (kind === "station" && !source)) return ""
  return PREFIX + JSON.stringify([mode, workspaceId, userId, projectId, conversationId, agent, kind, source])
}

// Absence and inaccessible storage are different. Never overwrite a malformed or unreadable copy.
export function readDraft(key: string, storage?: Store): DeviceDraft | null | undefined {
  if (!key.startsWith(PREFIX)) return undefined
  try {
    const raw = (storage ?? window.localStorage).getItem(key)
    if (raw === null) return null
    const record = JSON.parse(raw)
    if (record?.key !== key || typeof record.text !== "string" || !uuid.test(record.revision) ||
        (record.clientId !== undefined && !uuid.test(record.clientId))) return undefined
    return { revision:record.revision, text:record.text, clientId:record.clientId, reattach:record.reattach === true }
  } catch { return undefined }
}

export function saveDraft(key: string, expectedRevision: string | undefined, value: Value | null,
  storage?: Store): DeviceDraft | null | "failed" | "conflict" {
  try {
    const target = storage ?? window.localStorage
    const before = readDraft(key, target)
    if (before === undefined) return "failed"
    if (before?.revision !== expectedRevision) return "conflict"
    if (value === null) {
      if (before) target.removeItem(key)
      return target.getItem(key) === null ? null : "conflict"
    }
    if (value.clientId !== undefined && !uuid.test(value.clientId)) return "failed"
    // Explicit allow list. Never serialize a File, its name or its contents.
    const record: DeviceDraft = {
      text: value.text, revision: crypto.randomUUID(), clientId: value.clientId, reattach: !!value.reattach,
    }
    const raw = JSON.stringify({ key, ...record })
    target.setItem(key, raw)
    return target.getItem(key) === raw ? record : "conflict"
  } catch { return "failed" }
}

async function fingerprint(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("")
}

export async function stationKey(scope: DraftScope, messageId: string, markdown: string) {
  return draftKey(scope,"station",JSON.stringify([messageId,await fingerprint(markdown)]))
}

// Mirror lib/chief-turn.ts turnKey("request", …) without importing Node into the browser.
// Only the server's conversation read can acknowledge a send. Local SDK messages never count.
export async function acceptedTurn(scope: DraftScope, clientId: string,
  canonical: Array<{ id:string; role:string; metadata?:unknown }>) {
  if (!uuid.test(clientId) || !draftKey(scope,"pending")) return false
  const hex = await fingerprint(JSON.stringify(["chief:v1","request",scope.workspaceId,scope.userId,scope.conversationId,clientId]))
  const id = `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`
  return canonical.some(message => {
    const meta = message.metadata as Record<string,unknown> | undefined
    return message.id === id && message.role === "user" && meta?.turnOwner === scope.userId &&
      meta.projectId === scope.projectId && meta.agent === scope.agent
  })
}
