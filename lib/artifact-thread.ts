import { createHash, randomUUID } from "node:crypto"
import { extractHtmlPreviewsFromMarkdown, validateHtmlPreviewPayload } from "./html-preview-pure.ts"

export type Delivery = { id: string; title: string; html: string; version: number; note: string }

export function delivery(
  text: string,
  staged: { title: string; html: string }[],
): (Delivery & { fromTool: boolean }) | null {
  if (!staged.length && !/```html/i.test(text)) return null
  const local = extractHtmlPreviewsFromMarkdown(text).previews.filter((p) => !p.dinghyPageUrl)
  const candidates = local.length ? local : staged
  if (candidates.length !== 1) return null
  const checked = validateHtmlPreviewPayload(candidates[0])
  if (!checked.ok || checked.html.includes("```")) return null
  // The display parser clips oversized blocks. Never edit a clipped document.
  if (local[0]?.clipped) return null
  return {
    fromTool: !local.length,
    id: randomUUID(),
    version: 1,
    title: checked.title,
    html: checked.html,
    note: "",
  }
}

export function revision(parent: Delivery, note: string, html: string): Delivery {
  return { ...parent, version: parent.version + 1, note, html }
}

// The existing messages primary key arbitrates concurrent saves across instances.
export function nextId(parent: Pick<Delivery, "id" | "version">) {
  const hex = createHash("sha256").update(`dock:artifact:${parent.id}:${parent.version}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function parseEdit(input: unknown) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2) return null
  const { version, note } = input as Record<string, unknown>
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof note !== "string" ||
    !note.trim() ||
    note.length > 2000 ||
    note.includes("\0")
  )
    return null
  return { version, note: note.trim() }
}

export function fence(a: Delivery) {
  return '```html title="' + a.title.replace(/["`\r\n]/g, " ") + '"\n' + a.html + "\n```"
}
