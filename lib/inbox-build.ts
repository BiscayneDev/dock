import { readRef } from "./tinker/contract.ts"
import { MAX_HTML_PREVIEW_BYTES, utf8ByteLength } from "./html-preview-pure.ts"
import type { InboxItem } from "./inbox-query"

export function inboxBuild(item: InboxItem) {
  if (item.type !== "run" || item.status !== "succeeded") return null
  const payload = item.raw?.payload as Record<string, unknown> | undefined
  const ref = readRef(payload ?? {})
  const output = item.summary.trim()
  const start = output.search(/<!doctype\s+html\b|<html\b/i)
  if (!ref && start !== 0 && !/^```html\b/i.test(output) && !(item.kind === "builder" && start >= 0)) return null

  const end = output.toLowerCase().lastIndexOf("</html>")
  const doc = start >= 0 && end > start ? output.slice(start, end + 7) : ""
  const html = doc && utf8ByteLength(doc) <= MAX_HTML_PREVIEW_BYTES ? doc : null
  const header = output.slice(0, 8000)
  const name = /<title\b[^>]*>([^<]+)<\/title>/i.exec(header)?.[1]
    ?? /<h1\b[^>]*>([^<]+)<\/h1>/i.exec(header)?.[1]
  const title = name?.replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim().slice(0, 80)
  const request = typeof payload?.prompt === "string" ? payload.prompt.split(/<!doctype\s+html\b|<html\b|```/i, 1)[0].trim() : ""
  return {
    title: title || (ref?.parentRunId ? "Updated prototype" : "New prototype"),
    request,
    href: ref && item.runId ? `/tinker/open?build=${encodeURIComponent(item.runId)}` : null,
    parentRunId: ref?.parentRunId ?? null,
    html,
  }
}

// Put the policy ahead of all generated content, even markup preceding <head>.
export function inboxPreviewDocument(html: string) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob: data:; font-src data:; base-uri 'none'; form-action 'none'"
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${html}`
}
