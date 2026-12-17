// Sandboxed inline HTML preview extraction and opaque-origin srcDoc builder (Signal 3).
// Pure TypeScript with zero node:* or external imports so both 'use client' components
// and `node --test` load this module cleanly.

export const MAX_HTML_PREVIEW_BYTES = 96 * 1024

// Deliberately omits `allow-same-origin` so the iframe runs in an opaque `null` origin
// and cannot read Dock cookies, localStorage, sessionStorage, or window.parent.document.
export const INLINE_PREVIEW_SANDBOX = "allow-scripts"

export const INLINE_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: https:; font-src data: https:;"

export interface ExtractedHtmlPreview {
  id: string
  title: string
  html: string
  clipped?: boolean
  dinghyPageUrl?: string | null
}

const FENCED_HTML_BLOCK_RE = /```html([^\r\n`]*)\r?\n([\s\S]*?)```/gi
const DINGHY_PAGE_URL_RE = /https:\/\/(?:www\.)?getdinghy\.sh\/p\/([A-Za-z0-9_-]{6,64})/g

function deterministicPreviewHash(seed: string): string {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export function clipUtf8Bytes(input: string, maxBytes = MAX_HTML_PREVIEW_BYTES): string {
  if (!input) return ""
  const cap = Math.max(0, Math.trunc(maxBytes))
  if (cap === 0) return ""
  if (typeof TextEncoder !== "undefined" && typeof TextDecoder !== "undefined") {
    const encoder = new TextEncoder()
    const bytes = encoder.encode(input)
    if (bytes.length <= cap) return input
    // Walk back from cap to avoid splitting a multi-byte UTF-8 sequence into U+FFFD if avoidable.
    let end = cap
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) {
      end--
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, end))
  }
  return input.slice(0, cap)
}

export function utf8ByteLength(input: string): number {
  if (!input) return 0
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(input).length
  }
  return input.length
}

function parseFenceMetaTitle(infoRest: string): { isExplicitPreview: boolean; title: string | null } {
  const trimmed = infoRest.trim()
  if (!trimmed) {
    return { isExplicitPreview: false, title: null }
  }
  const hasPreviewKeyword = /(?:^|\s)preview(?:\s|$)/i.test(trimmed)
  const quotedTitle =
    /\btitle\s*=\s*"([^"]+)"/i.exec(trimmed)?.[1] ??
    /\btitle\s*=\s*'([^']+)'/i.exec(trimmed)?.[1] ??
    null
  if (quotedTitle && quotedTitle.trim()) {
    return { isExplicitPreview: true, title: quotedTitle.trim().slice(0, 80) }
  }
  const unquotedTitle = /\btitle\s*=\s*([^\s"']+)/i.exec(trimmed)?.[1] ?? null
  if (unquotedTitle && unquotedTitle.trim()) {
    return { isExplicitPreview: true, title: unquotedTitle.trim().slice(0, 80) }
  }
  if (hasPreviewKeyword) {
    const remainder = trimmed.replace(/(?:^|\s)preview(?:\s|$)/i, " ").trim()
    return {
      isExplicitPreview: true,
      title: remainder ? remainder.slice(0, 80) : null,
    }
  }
  return { isExplicitPreview: false, title: null }
}

function inferHtmlDocumentTitle(html: string, fallbackIndex: number): string {
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  if (titleTag) {
    const clean = titleTag.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
    if (clean) return clean.slice(0, 80)
  }
  const h1Tag = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]
  if (h1Tag) {
    const clean = h1Tag.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
    if (clean) return clean.slice(0, 80)
  }
  return fallbackIndex === 0 ? "html preview" : `html preview ${fallbackIndex + 1}`
}

function isStandaloneUiHtmlBlock(body: string): boolean {
  const trimmed = body.trim()
  if (trimmed.length < 120) return false
  const startsAsDoc = /^(?:<!doctype\s+html\b|<html\b)/i.test(trimmed)
  if (!startsAsDoc) return false
  return /<(?:body|main|section|article|div|header|table|form|svg|canvas|button|style)\b/i.test(
    trimmed,
  )
}

export function validateHtmlPreviewPayload(input: {
  title?: unknown
  html?: unknown
}): { ok: true; title: string; html: string; byteLength: number } | { ok: false; error: string } {
  const rawHtml = typeof input.html === "string" ? input.html.trim() : ""
  if (!rawHtml) {
    return { ok: false, error: "HTML preview content must be a non-empty string." }
  }
  const byteLength = utf8ByteLength(rawHtml)
  if (byteLength > MAX_HTML_PREVIEW_BYTES) {
    return {
      ok: false,
      error: `HTML preview exceeds the ${Math.floor(MAX_HTML_PREVIEW_BYTES / 1024)} KB limit (${byteLength} bytes).`,
    }
  }
  const rawTitle = typeof input.title === "string" ? input.title.replace(/\s+/g, " ").trim() : ""
  const title = (rawTitle || inferHtmlDocumentTitle(rawHtml, 0)).slice(0, 80)
  return { ok: true, title, html: rawHtml, byteLength }
}

export function extractHtmlPreviewsFromMarkdown(markdown: string): {
  cleanedMarkdown: string
  previews: ExtractedHtmlPreview[]
} {
  if (typeof markdown !== "string" || markdown.length === 0) {
    return { cleanedMarkdown: "", previews: [] }
  }

  const previews: ExtractedHtmlPreview[] = []
  let blockIndex = 0

  let cleaned = markdown.replace(FENCED_HTML_BLOCK_RE, (fullMatch, infoRest: string, codeBody: string) => {
    const meta = parseFenceMetaTitle(infoRest ?? "")
    const trimmedCode = (codeBody ?? "").trim()
    if (!trimmedCode) return fullMatch

    const qualifies = meta.isExplicitPreview || isStandaloneUiHtmlBlock(trimmedCode)
    if (!qualifies) return fullMatch

    const clipped = clipUtf8Bytes(trimmedCode, MAX_HTML_PREVIEW_BYTES)
    const idx = blockIndex++
    const title = meta.title ?? inferHtmlDocumentTitle(clipped, idx)
    const id = `html-preview-${idx}-${deterministicPreviewHash(`${title}:${clipped}`)}`

    previews.push({
      id,
      title,
      html: clipped,
      ...(clipped !== trimmedCode ? { clipped: true } : {}),
      dinghyPageUrl: null,
    })

    return ""
  })

  // Also strip any still-streaming unclosed ```html preview or ```html title=... fence from live prose
  // so raw HTML doesn't flash in the thread before the closing fence lands.
  const openFenceMatch = /```html(?:[ \t]+(?:preview\b|title\s*=))[^\r\n]*\r?\n[\s\S]*$/i.exec(cleaned)
  if (openFenceMatch && openFenceMatch.index >= 0) {
    cleaned = cleaned.slice(0, openFenceMatch.index)
  }

  // Detect first-party Dinghy generative page URLs: https://(www.)getdinghy.sh/p/<token>
  const seenDinghyUrls = new Set<string>()
  for (const match of markdown.matchAll(DINGHY_PAGE_URL_RE)) {
    const fullUrl = match[0]
    const token = match[1]
    if (!fullUrl || !token) continue
    const canonicalKey = token
    if (seenDinghyUrls.has(canonicalKey)) continue
    seenDinghyUrls.add(canonicalKey)

    previews.push({
      id: `dinghy-page-${token}`,
      title: `dinghy /p/${token.slice(0, 16)}`,
      html: "",
      dinghyPageUrl: fullUrl,
    })
  }

  const cleanedMarkdown = cleaned.replace(/\n{3,}/g, "\n\n").trim()
  return { cleanedMarkdown, previews }
}

function hasExplicitBackgroundStyle(rawHtml: string): boolean {
  return /\bbackground(?:-color)?\s*:/i.test(rawHtml) || /\bbgcolor\s*=/i.test(rawHtml)
}

function stripExistingCspMeta(html: string): string {
  return html.replace(
    /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi,
    "",
  )
}

function buildResizeReporterScript(previewId: string): string {
  const safeIdLiteral = JSON.stringify(String(previewId || "preview")).replace(/<\//g, "<\\/")
  return [
    "<script>(function(){",
    `var PID=${safeIdLiteral};`,
    "var last=0;",
    "function post(){",
    "try{",
    "var de=document.documentElement;",
    "var bo=document.body;",
    "var h=Math.ceil(Math.max(de?de.scrollHeight:0,de?de.offsetHeight:0,bo?bo.scrollHeight:0,bo?bo.offsetHeight:0));",
    "if(h>0&&Math.abs(h-last)>=1){",
    "last=h;",
    "window.parent.postMessage({type:'dock-preview-height',previewId:PID,id:PID,height:h},'*');",
    "}",
    "}catch(_){}",
    "}",
    "if(document.readyState==='complete'||document.readyState==='interactive'){setTimeout(post,0);}else{document.addEventListener('DOMContentLoaded',post,{once:true});}",
    "window.addEventListener('load',post);",
    "window.addEventListener('resize',post);",
    "if(typeof ResizeObserver!=='undefined'){",
    "var ro=new ResizeObserver(post);",
    "if(document.documentElement)ro.observe(document.documentElement);",
    "window.addEventListener('DOMContentLoaded',function(){if(document.body)ro.observe(document.body);post();},{once:true});",
    "if(document.body)ro.observe(document.body);",
    "}",
    "if(document.fonts&&document.fonts.ready){document.fonts.ready.then(post).catch(function(){});}",
    "})();</script>",
  ].join("")
}

export function buildSandboxedPreviewSrcDoc(rawHtml: string, previewId: string): string {
  const clipped = stripExistingCspMeta(clipUtf8Bytes(rawHtml ?? "", MAX_HTML_PREVIEW_BYTES))
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${INLINE_PREVIEW_CSP}">`
  const charsetMeta = /<meta\b[^>]*charset\s*=/i.test(clipped) ? "" : `<meta charset="utf-8">`
  const viewportMeta = /<meta\b[^>]*name\s*=\s*["']?viewport["']?/i.test(clipped)
    ? ""
    : `<meta name="viewport" content="width=device-width, initial-scale=1">`

  const includeSurfaceFallback = !hasExplicitBackgroundStyle(clipped)
  const baseResetCss = includeSurfaceFallback
    ? [
        "<style data-dock-preview-reset>",
        "*,*::before,*::after{box-sizing:border-box;}",
        "html,body{margin:0;padding:0;background:#0e0e10;color:#ededef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;color-scheme:dark;}",
        "body{padding:16px;}",
        "a{color:#ededef;}",
        "</style>",
      ].join("")
    : [
        "<style data-dock-preview-reset>",
        "*,*::before,*::after{box-sizing:border-box;}",
        "</style>",
      ].join("")

  const headInjection = `${charsetMeta}${viewportMeta}${cspMeta}${baseResetCss}`
  const resizeScript = buildResizeReporterScript(previewId)

  if (/<head\b[^>]*>/i.test(clipped)) {
    const withHead = clipped.replace(/<head\b[^>]*>/i, (match) => `${match}${headInjection}`)
    if (/<\/body>/i.test(withHead)) {
      return withHead.replace(/<\/body>/i, `${resizeScript}</body>`)
    }
    if (/<\/html>/i.test(withHead)) {
      return withHead.replace(/<\/html>/i, `${resizeScript}</html>`)
    }
    return `${withHead}${resizeScript}`
  }

  if (/<html\b[^>]*>/i.test(clipped)) {
    const withHead = clipped.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${headInjection}</head>`)
    if (/<\/body>/i.test(withHead)) {
      return withHead.replace(/<\/body>/i, `${resizeScript}</body>`)
    }
    if (/<\/html>/i.test(withHead)) {
      return withHead.replace(/<\/html>/i, `${resizeScript}</html>`)
    }
    return `${withHead}${resizeScript}`
  }

  const withoutDoctype = clipped.replace(/^<!doctype\s+html[^>]*>/i, "").trim()
  return `<!DOCTYPE html><html lang="en"><head>${headInjection}</head><body>${withoutDoctype}${resizeScript}</body></html>`
}
