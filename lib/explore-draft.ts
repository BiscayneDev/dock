type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">
const TTL_MS = 2 * 60_000

// One slot per workspace so abandoned handoffs don't accumulate in this tab.
export function saveExploreDraft(
  workspaceId: string | null,
  idea: string,
  storage?: DraftStorage,
  createdAt = Date.now(),
): string | null {
  if (!workspaceId) return null
  try {
    const handle = crypto.randomUUID()
    const tab = storage ?? window.sessionStorage
    const key = `dock:explore:${workspaceId}`
    const value = JSON.stringify({ handle, idea, createdAt })
    tab.setItem(key, value)
    return tab.getItem(key) === value ? `/assistant?explore=${handle}` : null
  } catch {
    return null
  }
}

export function consumeExploreDraft(workspaceId: string, handle: string, storage?: DraftStorage): string | null {
  if (!workspaceId || !handle) return null
  try {
    const tab = storage ?? window.sessionStorage
    const key = `dock:explore:${workspaceId}`
    const draft = JSON.parse(tab.getItem(key) ?? "null")
    if (draft?.handle !== handle) return null
    tab.removeItem(key)
    const age = Date.now() - draft.createdAt
    if (!Number.isFinite(draft.createdAt) || age < 0 || age >= TTL_MS) return null
    return typeof draft.idea === "string" ? draft.idea : null
  } catch {
    return null
  }
}
