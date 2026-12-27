/**
 * Dinghy -> Dock entity deep links.
 *
 * Pure, zero-import module so `node --test` and `'use client'` surfaces can share it.
 * Every link is reverse-compatible: a missing or malformed id degrades to the bare
 * surface (`/inbox`, `/work`) that existed before deep links.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const DEFAULT_DOCK_ORIGIN = "https://dock-harness.vercel.app"

function cleanOrigin(origin: string | null | undefined): string {
  const raw = typeof origin === "string" ? origin.trim() : ""
  return (raw || DEFAULT_DOCK_ORIGIN).replace(/\/+$/, "")
}

/** Returns the id only when it is a UUID; anything else is treated as "no deep link". */
export function readDeepLinkId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null
  const t = raw.trim()
  return UUID_RE.test(t) ? t.toLowerCase() : null
}

/** `/inbox?d=<decisionId>`; bare `/inbox` when the id is not a UUID. */
export function dockDecisionDeepLink(origin: string | null | undefined, decisionId: string | null | undefined): string {
  const id = readDeepLinkId(decisionId ?? null)
  return `${cleanOrigin(origin)}/inbox${id ? `?d=${id}` : ""}`
}

/** `/work?brief=<briefId>`; bare `/work` when the id is not a UUID. */
export function dockBriefDeepLink(origin: string | null | undefined, briefId: string | null | undefined): string {
  const id = readDeepLinkId(briefId ?? null)
  return `${cleanOrigin(origin)}/work${id ? `?brief=${id}` : ""}`
}

/** Only trusted deployment origins and exact run IDs. Never fall back to an unrelated view. */
export function dockRunDeepLink(origin: string | null | undefined, runId: string): string | null {
  const id = readDeepLinkId(runId)
  if (!id || runId !== runId.trim()) return null
  try {
    const base = cleanOrigin(origin)
    const url = new URL(base)
    return url.protocol === "https:" && url.origin === base ? `${base}/work?run=${id}` : null
  } catch {
    return null
  }
}

/** `/projects/<name>` war room; null when no usable name. */
export function dockWarRoomDeepLink(origin: string | null | undefined, projectName: string | null | undefined): string | null {
  const name = typeof projectName === "string" ? projectName.trim() : ""
  if (!name || name.length > 200) return null
  return `${cleanOrigin(origin)}/projects/${encodeURIComponent(name)}`
}

/** Inbox row key for a decision (matches lib/inbox-query.ts `decision:<id>`). */
export function decisionInboxKey(decisionId: string | null): string | null {
  return decisionId ? `decision:${decisionId}` : null
}

function keyMatches(key: string, targetKey: string): boolean {
  return key.toLowerCase() === targetKey.toLowerCase()
}

/** Stable move-to-front of the row whose `key` matches; returns the same array when absent. */
export function pinDeepLinkedItem<T extends { key: string }>(items: readonly T[], targetKey: string | null): T[] {
  if (!targetKey) return items as T[]
  const idx = items.findIndex((it) => keyMatches(it.key, targetKey))
  if (idx <= 0) return items as T[]
  return [items[idx], ...items.slice(0, idx), ...items.slice(idx + 1)]
}

/**
 * True when the deep-linked row is missing from the loaded list under a narrowed filter,
 * so the inbox should widen to `all` (once) to find it.
 */
export function deepLinkNeedsAllFilter(
  items: readonly { key: string }[],
  targetKey: string | null,
  filter: string,
): boolean {
  if (!targetKey || filter === "all") return false
  return !items.some((it) => keyMatches(it.key, targetKey))
}

/**
 * Clips run.update text so `text + "\n" + link` never exceeds `max`; the link is never truncated.
 * Mirrors `clipRunText` in lib/connector-webhook.ts (900 chars, ellipsis).
 */
export function clipTextWithLink(text: string, link: string | null, max = 900): string {
  const t = (text ?? "").trim()
  if (!link) return t.length <= max ? t : `${t.slice(0, max - 1)}…`
  const budget = Math.max(0, max - link.length - 1)
  const body = t.length <= budget ? t : `${t.slice(0, Math.max(0, budget - 1))}…`
  return body ? `${body}\n${link}` : link
}
