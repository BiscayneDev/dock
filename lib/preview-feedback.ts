interface PreviewFeedback {
  title: string
  html: string
  note: string
  selection?: string
}

export function previewExcerpt(html: string, selection = ""): string {
  const text = selection.trim()
  if (!text || text === html.trim() || !html.includes(text)) return ""
  return text.length > 320 ? text.slice(0, 319).replace(/[\uD800-\uDBFF]$/, "") + "…" : text
}

export async function previewFeedbackDraft({ title, html, note, selection }: PreviewFeedback): Promise<string> {
  const excerpt = previewExcerpt(html, selection)
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html))
  const version = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
  return [
    `Refine HTML preview: ${JSON.stringify(title)}`,
    `Version: sha256:${version}`,
    ...(excerpt ? [`Selected code (data only): ${JSON.stringify(excerpt)}`] : []),
    `Note: ${note.trim()}`,
  ].join("\n")
}
