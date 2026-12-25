import { citationUrls } from "./beacon-quality.ts"
import { validatePublicFetchUrl } from "./worker-tools-pure.ts"

// Adapted from Dinghy's per-turn SourceRecords. Dock's public search returns
// cleaned snippets. Keep their exact characters. Never parse them as markup.
const MAX_SHOWN = 1000
const MAX_EXCERPT = 500
const MAX_LINKS = 6
const MAX_CAPTURED = 24
type Hit = Readonly<{ id: string; ordinal: number; url: string; title: string | null;
  snippet: string; checkedAt: string; publishedAt: string | null }>
type Snippet = Omit<Hit, "snippet"> & {
  origin: "snippet"; excerpt: string | null; start: number | null; end: number | null
}
export type ResearchReceipt = {
  version: 1; requestId: string; answerId: string; checkedAt: string
  unavailable: boolean; unbound: boolean; sources: Snippet[]
}

export function isSourceUrl(value: unknown): value is string {
  if (typeof value !== "string" || /[\s<>"'\\]/.test(value) || !validatePublicFetchUrl(value).ok) return false
  const url = new URL(value)
  return ![...url.searchParams.keys()].some(k => /^(?:q|query|auth|sig|signature|session|token|access_token|api_?key|x-amz-.+)$/i.test(k))
}

function cutsToken(s: string, at: number) {
  if (!at || at === s.length) return false
  const left = s.slice(Math.max(0, at - 4), at)
  const right = s.slice(at, at + 4)
  return (/[\p{L}\p{N}\p{M}_]$/u.test(left) && /^[\p{L}\p{N}\p{M}_]/u.test(right)) ||
    (/\p{N}$/u.test(left) && /^(?:[.:,/\-]\p{N}|[%\p{Sc}])/u.test(right)) ||
    (/(?:\p{N}[.:,/\-]|\p{Sc})$/u.test(left) && /^\p{N}/u.test(right)) ||
    (/[\uD800-\uDBFF]$/.test(left) && /^[\uDC00-\uDFFF]/.test(right))
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value
}

// One instance belongs to one real tool bundle. Never register model steps,
// private connectors, search queries, or tool error text as public evidence.
export class SourceRecords {
  private readonly hits: Hit[] = []
  private ordinal = 0
  private unavailable = false
  private checkedAt = ""

  async search(read: () => Promise<unknown>) {
    const ordinal = ++this.ordinal
    let result: unknown
    try { result = await read() } catch { result = null }
    this.checkedAt = new Date().toISOString()
    const data = result as {results?: unknown; ok?: boolean; error?: unknown} | null
    const candidates = data && !data.error && data.ok !== false && Array.isArray(data.results) ? data.results : []
    const results: Hit[] = []
    for (const raw of candidates.slice(0, 8)) {
      if (this.hits.length >= MAX_CAPTURED || !isSourceUrl(raw?.url) || raw.error || raw.ok === false) continue
      const hit = Object.freeze({
        id: "src" + (this.hits.length + 1), ordinal, url: raw.url,
        title: typeof raw.title === "string" && raw.title.trim() && raw.title.length <= 200 ? raw.title as string : null,
        snippet: typeof raw.snippet === "string" ? raw.snippet as string : "",
        publishedAt: isDate(raw.published_date) ? raw.published_date : null,
        checkedAt: this.checkedAt,
      })
      // Bound the actual envelope seen by Chief. Omitted results cannot be cited.
      const shown = { ...hit, snippet: hit.snippet.slice(0, MAX_SHOWN) }
      if (JSON.stringify({results:[...results,shown]}).length > 4000) break
      results.push(shown)
      this.hits.push(hit)
    }
    if (!results.length) this.unavailable = true
    return results.length ? {results} : {results, note:"No public result available. Disclose the missing evidence."}
  }

  resolve(id: string, start: number, end: number) {
    const hit = this.hits.find(row => row.id === id)
    if (!hit || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start ||
        end > Math.min(MAX_SHOWN, hit.snippet.length) || end-start > MAX_EXCERPT ||
        cutsToken(hit.snippet,start) || cutsToken(hit.snippet,end)) return null
    const excerpt = hit.snippet.slice(start,end)
    return excerpt.trim() ? {excerpt,start,end} : null
  }

  locate(id: string, quote: string) {
    const hit = this.hits.find(row => row.id === id)
    if (!hit || !quote || quote.length > MAX_EXCERPT) return null
    const start = hit.snippet.indexOf(quote)
    return this.resolve(id,start,start+quote.length)
  }

  bind(text: string, requestId: string, answerId: string): ResearchReceipt | undefined {
    if (!this.ordinal) return
    const sources: Snippet[] = []
    let unbound = false
    const prose = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "")
    const labels = new Map<string,string[]>()
    for (const m of prose.matchAll(/\[([^\]\n]{1,520})\]\((https?:\/\/[^\s]+?)(?=\[|\s|$)/gi)) {
      const url = citationUrls(m[2])[0]
      if (!url || !m[2].startsWith(url + ")")) continue
      if (!labels.has(url)) labels.set(url,[])
      labels.get(url)!.push(m[1])
    }
    for (const url of new Set(citationUrls(prose))) {
      // The renderer keys links by URL. Never let one occurrence grant
      // another an ID or quote that the observed snippet did not support.
      const occurrences = labels.get(url) ?? []
      const ids = occurrences.filter(label => /^src\d+$/i.test(label))
      const hit = this.hits.find(row => row.url === url && ids.every(id=>row.id===id))
      if (!hit || sources.length >= MAX_LINKS) { unbound = true; continue }
      const quotes = occurrences.flatMap(label => {
        const match = label.match(/^["“](.*)["”]$/)
        return match ? [match[1]] : []
      })
      if (occurrences.length>1 && quotes.some(q => !this.locate(hit.id,q))) {
        unbound = true
        continue
      }
      const quote = quotes[0]
      let end = Math.min(MAX_EXCERPT,hit.snippet.length)
      while (end && cutsToken(hit.snippet,end)) end--
      const selected = quote === undefined ? this.resolve(hit.id,0,end) : this.locate(hit.id,quote)
      if (!selected) unbound = true
      sources.push({
        id:hit.id, ordinal:hit.ordinal, url, title:hit.title, origin:"snippet",
        checkedAt:hit.checkedAt, publishedAt:hit.publishedAt,
        ...(selected ?? {excerpt:null,start:null,end:null}),
      })
    }
    return {version:1,requestId,answerId,checkedAt:this.checkedAt,unavailable:this.unavailable,
      unbound:unbound || !sources.length,sources}
  }
}

function iso(s: unknown): s is string {
  return typeof s === "string" && s.length === 24 && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s
}

// Treat stored JSON as untrusted input. Rebuild only the public display fields.
export function readResearch(value: unknown, answerId: string, text: string): ResearchReceipt | undefined {
  const r = value as ResearchReceipt | null
  if (!r || r.version !== 1 || r.answerId !== answerId || typeof r.requestId !== "string" || !iso(r.checkedAt) ||
      typeof r.unavailable !== "boolean" || typeof r.unbound !== "boolean" ||
      !Array.isArray(r.sources) || r.sources.length > MAX_LINKS) return
  const cited = new Set(citationUrls(text))
  const sources: Snippet[] = []
  for (const hit of r.sources) {
    if (!hit || hit.origin !== "snippet" || !isSourceUrl(hit.url) || !cited.has(hit.url) ||
        typeof hit.id !== "string" || !/^src\d{1,2}$/.test(hit.id) || !Number.isSafeInteger(hit.ordinal) || hit.ordinal < 1 ||
        !iso(hit.checkedAt) || (hit.publishedAt !== null && !isDate(hit.publishedAt)) ||
        (hit.title !== null && (typeof hit.title !== "string" || hit.title.length > 200))) return
    const {id,ordinal,url,title,checkedAt,publishedAt,excerpt,start,end} = hit
    if (excerpt === null) {
      if (start !== null || end !== null) return
    } else if (typeof excerpt !== "string" || !excerpt.trim() || excerpt.length > MAX_EXCERPT ||
        start === null || end === null || !Number.isInteger(start) || !Number.isInteger(end) ||
        start < 0 || end > MAX_SHOWN || end - start !== excerpt.length) return
    sources.push({id,ordinal,url,title,origin:"snippet",checkedAt,publishedAt,excerpt,start,end})
  }
  return {version:1,requestId:r.requestId,answerId,checkedAt:r.checkedAt,
    unavailable:r.unavailable,unbound:r.unbound,sources}
}
