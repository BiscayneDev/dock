import { readDeepLinkId } from "./dock-deep-links.ts"
import { extractHtmlPreviewsFromMarkdown, validateHtmlPreviewPayload } from "./html-preview-pure.ts"

export type SavedArtifact = { id: string; title: string; version: number }

// Only the persisted conversation response supplies a handle. A preview hash,
// a streamed fence or a title alone says nothing about whether a save succeeded.
export function savedArtifact(message: {
  role: string; text: string; meta?: Record<string, unknown>
}, projectId: string | null | undefined): SavedArtifact | undefined {
  const meta = message.meta
  if (!meta || message.role !== "assistant" || projectId === undefined || meta.projectId !== projectId) return
  const id = typeof meta.artifactId === "string" && readDeepLinkId(meta.artifactId)
  const version = meta.artifactVersion
  if (!id || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 ||
      typeof meta.artifactTitle !== "string" || !meta.artifactTitle.trim()) return
  const local = extractHtmlPreviewsFromMarkdown(message.text).previews.filter(p => !p.dinghyPageUrl)
  if (local.length !== 1 || local[0].clipped || local[0].html.includes("```")) return
  const checked = validateHtmlPreviewPayload({ html: local[0].html, title: meta.artifactTitle })
  if (checked.ok) return { id, version, title: checked.title }
}
