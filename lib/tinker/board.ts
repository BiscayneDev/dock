import { appStateMeta } from "./contract.ts"
import { trackerMeta } from "./records.ts"

export const maxBoardBytes = 2 * 1024 * 1024
const kinds = new Set(["html","note","table","radio","orbit","beat"])
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function validBoard(value: unknown) {
  if (!value || typeof value !== "object") return false
  const {items,lines} = value as Record<string,unknown>
  if (!Array.isArray(items) || items.length > 300 || !Array.isArray(lines) || lines.length > 5000) return false
  const ids = new Set<string>()
  for (const card of items) {
    if (!card || !kinds.has(card.kind) || !uuid.test(card.id) || ids.has(card.id)) return false
    ids.add(card.id)
    if (![card.left,card.top,card.w,card.angle].every(Number.isFinite) || card.w <= 0) return false
    if (typeof card.name !== "string" || !Number.isInteger(card.version)) return false
    if (card.kind === "html" && typeof card.html !== "string") return false
    if (card.appState !== undefined) {
      if (card.kind !== "html" || typeof card.runId !== "string" || !uuid.test(card.runId) ||
          !card.html.includes(appStateMeta) || card.html.includes(trackerMeta) ||
          typeof card.appState !== "string" || new TextEncoder().encode(card.appState).length > 32768) return false
      try {
        const state = JSON.parse(card.appState)
        if (!state || typeof state !== "object" || Array.isArray(state)) return false
      } catch { return false }
    }
    if (card.kind === "table" && (!Array.isArray(card.spec?.columns) || !Array.isArray(card.spec?.rows))) return false
    if (card.release && !/^https:\/\/app\.agency\/@[\w-]+\/dock-[a-z0-9-]+$/.test(card.release.url)) return false
  }
  return lines.every(path=>typeof path==="string" && /^[MmLlQqZz0-9., e+-]+$/.test(path))
}
