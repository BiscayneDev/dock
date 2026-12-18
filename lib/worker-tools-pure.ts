/**
 * Pure helpers for worker tools (WS1).
 * ZERO imports so `node --test` can load this file directly via native TypeScript stripping.
 */

export type PublicUrlValidation =
  | { ok: true; url: string }
  | { ok: false; reason: string }

export interface SearchResultItem {
  title: string
  url: string
  snippet: string
}

function parseIpv4Octets(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  return octets.every((n) => n >= 0 && n <= 255) ? octets : null
}

function isDisallowedIpv4(octets: number[]): boolean {
  const [a, b] = octets
  if (a === 0) return true // 0.0.0.0/8 unspecified
  if (a === 10) return true // 10.0.0.0/8 private
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 carrier-grade NAT
  if (a >= 224) return true // multicast / reserved
  return false
}

/**
 * Validates that `rawUrl` is a public `https:` URL with no embedded credentials
 * and no localhost, private, link-local, carrier-NAT, IPv6, or internal/metadata hostname.
 */
export function validatePublicFetchUrl(rawUrl: string): PublicUrlValidation {
  if (typeof rawUrl !== "string") return { ok: false, reason: "invalid_url" }
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return { ok: false, reason: "invalid_url" }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: "invalid_url" }
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "https_only" }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials_not_allowed" }
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "")
  if (!host) {
    return { ok: false, reason: "invalid_host" }
  }

  // Reject IPv6 literals entirely (e.g. [::1], [fe80::1], [::ffff:127.0.0.1]).
  if (host.includes("[") || host.includes("]") || host.includes(":")) {
    return { ok: false, reason: "ipv6_not_allowed" }
  }

  // Reject localhost, mDNS, internal, and cloud metadata hostnames.
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, reason: "private_host" }
  }

  const octets = parseIpv4Octets(host)
  if (octets && isDisallowedIpv4(octets)) {
    return { ok: false, reason: "private_ip" }
  }

  // Reject single-label non-IP hostnames (e.g. https://intranet/ or https://metadata/).
  if (!octets && !host.includes(".")) {
    return { ok: false, reason: "private_host" }
  }

  return { ok: true, url: parsed.toString() }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "...")
    .replace(/&#(\d{1,7});/g, (full, dec: string) => {
      const code = Number(dec)
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (full, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    })
    // Decode &amp; last so &amp;lt; never double-decodes into <
    .replace(/&amp;/gi, "&")
}

function cleanInlineText(fragment: string): string {
  return decodeHtmlEntities(fragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Pure HTML-to-readable-text converter (no jsdom / Readability).
 * Strips scripts/styles/svg/comments, preserves heading & list structure, decodes entities,
 * collapses whitespace, and caps output at `maxChars`.
 */
export function htmlToReadableText(html: string, maxChars = 6000): string {
  if (typeof html !== "string" || html.length === 0) return ""
  const cap = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 6000
  if (cap === 0) return ""

  let text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, "")

  // Headings -> markdown H2 markers so hierarchy survives tag stripping.
  text = text.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, (_match, inner: string) => {
    const heading = cleanInlineText(inner)
    return heading ? `\n## ${heading}\n` : "\n"
  })

  // List items -> bullet lines.
  text = text.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/li>/gi, "\n")

  // Table cells -> space-separated; block boundaries -> newlines.
  text = text.replace(/<\/?(?:td|th)\b[^>]*>/gi, " ")
  text = text.replace(
    /<\/?(?:p|div|br|tr|section|article|header|footer|main|aside|nav|ul|ol|blockquote|pre|table|hr)\b[^>]*>/gi,
    "\n",
  )

  // Strip remaining inline/unknown tags and decode entities.
  text = decodeHtmlEntities(text.replace(/<[^>]+>/g, ""))

  // Normalize whitespace and collapse excessive blank lines.
  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  if (cleaned.length <= cap) return cleaned

  const sliced = cleaned.slice(0, cap)
  const breakAt = Math.max(sliced.lastIndexOf("\n"), sliced.lastIndexOf(" "))
  if (breakAt >= Math.floor(cap * 0.8)) {
    return sliced.slice(0, breakAt).trimEnd()
  }
  return sliced.trimEnd()
}

function extractAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
  const match = re.exec(attrs)
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? null
}

function unwrapDuckDuckGoHref(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref.trim())
  if (!decodedHref) return null

  const normalized = decodedHref.startsWith("//") ? `https:${decodedHref}` : decodedHref
  try {
    const url = new URL(normalized, "https://duckduckgo.com")
    const uddg = url.searchParams.get("uddg")
    if (uddg) return uddg.trim()
    const host = url.hostname.toLowerCase()
    if (host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) {
      return null
    }
    return url.toString()
  } catch {
    const match = /[?&]uddg=([^&]+)/.exec(decodedHref)
    if (!match) return null
    try {
      return decodeURIComponent(match[1]).trim()
    } catch {
      return null
    }
  }
}

/**
 * Parses DuckDuckGo HTML / Lite search results into clean, SSRF-validated `https://` items.
 */
export function parseDuckDuckGoHtml(html: string, limit = 5): SearchResultItem[] {
  if (typeof html !== "string" || html.length === 0) return []
  const cap = Math.max(1, Math.min(8, Number.isFinite(limit) ? Math.floor(limit) : 5))

  interface CandidateAnchor {
    start: number
    end: number
    href: string
    title: string
  }

  const anchors: CandidateAnchor[] = []
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = match[1] ?? ""
    const inner = match[2] ?? ""
    const cls = (extractAttr(attrs, "class") ?? "").toLowerCase()
    const href = extractAttr(attrs, "href")
    if (!href) continue

    // Skip snippet, breadcrumb URL, and ad/badge sub-links so they don't collide with title anchors.
    if (
      cls.includes("result__snippet") ||
      cls.includes("result-snippet") ||
      cls.includes("result__url") ||
      cls.includes("result__check") ||
      cls.includes("badge--ad")
    ) {
      continue
    }

    const isResultLink =
      cls.split(/\s+/).includes("result__a") ||
      cls.split(/\s+/).includes("result-link") ||
      href.includes("uddg=")
    if (!isResultLink) continue

    const title = cleanInlineText(inner)
    if (!title) continue

    anchors.push({
      start: match.index,
      end: match.index + match[0].length,
      href,
      title,
    })
  }

  const results: SearchResultItem[] = []
  const seenUrls = new Set<string>()
  const snippetRe =
    /<(?:a|div|span|td|p)\b[^>]*\bclass\s*=\s*(?:"[^"]*(?:result__snippet|result-snippet)[^"]*"|'[^']*(?:result__snippet|result-snippet)[^']*')[^>]*>([\s\S]*?)<\/(?:a|div|span|td|p)>/i

  for (let i = 0; i < anchors.length && results.length < cap; i++) {
    const current = anchors[i]
    const unwrapped = unwrapDuckDuckGoHref(current.href)
    if (!unwrapped) continue

    const validated = validatePublicFetchUrl(unwrapped)
    if (!validated.ok) continue
    if (seenUrls.has(validated.url)) continue

    const nextStart = i + 1 < anchors.length ? anchors[i + 1].start : html.length
    const windowHtml = html.slice(current.end, nextStart)
    const snippetMatch = snippetRe.exec(windowHtml)
    const snippet = snippetMatch ? cleanInlineText(snippetMatch[1]) : ""

    seenUrls.add(validated.url)
    results.push({
      title: current.title,
      url: validated.url,
      snippet,
    })
  }

  return results
}

function clipLabel(text: string, maxLen = 100): string {
  const singleLine = text.replace(/\s+/g, " ").trim()
  if (singleLine.length <= maxLen) return singleLine
  return `${singleLine.slice(0, maxLen - 1).trimEnd()}…`
}

/**
 * Produces a concise <=100-char human-readable step label for tool_call telemetry events.
 */
export function summarizeToolCallLabel(toolName: string, args: unknown): string {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {}

  switch (toolName) {
    case "web_search": {
      const query = typeof record.query === "string" ? record.query.trim() : ""
      return clipLabel(query ? `Searching web: ${query}` : "Searching web")
    }
    case "webfetch": {
      const rawUrl = typeof record.url === "string" ? record.url.trim() : ""
      if (!rawUrl) return "Reading web page"
      try {
        const parsed = new URL(rawUrl)
        const path = parsed.pathname === "/" ? "" : parsed.pathname
        return clipLabel(`Reading ${parsed.hostname}${path}`)
      } catch {
        return clipLabel(`Reading ${rawUrl}`)
      }
    }
    case "memory": {
      const query = typeof record.query === "string" ? record.query.trim() : ""
      return clipLabel(query ? `Recalling workspace knowledge: ${query}` : "Recalling workspace knowledge")
    }
    case "flag_knowledge": {
      const kind = typeof record.kind === "string" && record.kind.trim() ? record.kind.trim() : "unknown"
      const ref = typeof record.ref === "string" ? record.ref.trim() : ""
      return clipLabel(ref ? `Flagging knowledge (${kind}): ${ref}` : `Flagging knowledge (${kind})`)
    }
    case "write_deliverable": {
      const title = typeof record.title === "string" ? record.title.trim() : ""
      return clipLabel(title ? `Writing deliverable: ${title}` : "Writing deliverable")
    }
    case "propose_github_issue": {
      const repo = typeof record.repo === "string" ? record.repo.trim() : ""
      const title = typeof record.title === "string" ? record.title.trim() : ""
      return clipLabel(
        repo && title
          ? `Staging GitHub issue in ${repo}: ${title}`
          : repo
            ? `Staging GitHub issue in ${repo}`
            : "Staging GitHub issue for Inbox approval",
      )
    }
    case "propose_github_pr": {
      const repo = typeof record.repo === "string" ? record.repo.trim() : ""
      const title = typeof record.title === "string" ? record.title.trim() : ""
      return clipLabel(
        repo && title
          ? `Staging draft PR in ${repo}: ${title}`
          : repo
            ? `Staging draft PR in ${repo}`
            : "Staging draft PR for Inbox approval",
      )
    }
    case "buoy_discover": {
      const slug = typeof record.slug === "string" ? record.slug.trim() : ""
      const query = typeof record.query === "string" ? record.query.trim() : ""
      return clipLabel(
        slug
          ? `Inspecting Buoy x402 API: ${slug}`
          : query
            ? `Searching Buoy x402 catalog: ${query}`
            : "Searching Buoy x402 catalog",
      )
    }
    case "buoy_call": {
      const slug = typeof record.slug === "string" ? record.slug.trim() : "api"
      const method = typeof record.method === "string" ? record.method.trim().toUpperCase() : "GET"
      const path = typeof record.path === "string" ? record.path.trim() : "/"
      return clipLabel(`Calling Buoy x402 (${slug}): ${method} ${path}`)
    }
    case "github_list_files": {
      const repo = typeof record.repo === "string" ? record.repo.trim() : "repo"
      const dir = typeof record.dir === "string" && record.dir.trim() ? `/${record.dir.trim().replace(/^\/+/, "")}` : ""
      const pat = typeof record.pattern === "string" && record.pattern.trim() ? ` (${record.pattern.trim()})` : ""
      return clipLabel(`Listing ${repo}${dir}${pat}`)
    }
    case "github_read_file": {
      const repo = typeof record.repo === "string" ? record.repo.trim() : "repo"
      const path = typeof record.path === "string" ? record.path.trim() : "file"
      return clipLabel(`Reading ${repo}:${path}`)
    }
    case "create_usdc_paylink": {
      const title = typeof record.title === "string" ? record.title.trim() : "checkout"
      const price = typeof record.priceUsdc === "number" ? `$${record.priceUsdc} USDC` : "USDC"
      return clipLabel(`Creating ${price} MoonPay Commerce paylink: ${title}`)
    }
    case "propose_x402_endpoint": {
      const slug = typeof record.slug === "string" ? record.slug.trim() : "endpoint"
      const price = typeof record.priceUsdc === "number" ? ` ($${record.priceUsdc} USDC)` : ""
      return clipLabel(`Staging x402 seller endpoint /${slug}${price}`)
    }
    case "propose_payout_change": {
      return clipLabel("Staging USDC payout address change for owner approval")
    }
    case "render_html_preview": {
      const title = typeof record.title === "string" ? record.title.trim() : ""
      return clipLabel(title ? `Render HTML preview: ${title}` : "Render HTML preview")
    }
    default: {
      const safeName = typeof toolName === "string" && toolName.trim() ? toolName.trim() : "tool"
      return clipLabel(`Running ${safeName}`)
    }
  }
}
