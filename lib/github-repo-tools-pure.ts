// Pure helpers for read-only GitHub repository inspection (`github_list_files`,
// `github_read_file`) and surgical multi-file patch application in `propose_github_pr`.
// Zero external imports so `node --test` runs this module directly under Node 25.

export interface RawGithubTreeEntry {
  path?: string
  mode?: string
  type?: string
  size?: number
  sha?: string
}

export interface FilteredRepoFile {
  path: string
  sizeBytes: number
}

export interface SurgicalFileEdit {
  oldString: string
  newString: string
}

const DEFAULT_IGNORED_SEGMENTS = new Set([
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  ".git",
  ".vercel",
  ".turbo",
  "coverage",
  "vendor",
  "__pycache__",
])

const DEFAULT_IGNORED_FILENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "Cargo.lock",
])

function normalizeDirPrefix(raw?: string): string {
  if (typeof raw !== "string") return ""
  const cleaned = raw.trim().replace(/^\.?\/+/, "").replace(/\/+$/, "")
  return cleaned === "." ? "" : cleaned
}

function compilePatternMatcher(pattern?: string): ((filePath: string) => boolean) | null {
  if (typeof pattern !== "string" || !pattern.trim()) return null
  const trimmed = pattern.trim().toLowerCase()
  if (!trimmed.includes("*") && !trimmed.includes("?")) {
    return (filePath) => filePath.toLowerCase().includes(trimmed)
  }
  const escaped = trimmed
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\0")
    .replace(/\*/g, "[^/]*")
    .replace(/\0/g, ".*")
    .replace(/\?/g, "[^/]")
  const re = new RegExp(`(^|/)${escaped}$`, "i")
  return (filePath) => re.test(filePath)
}

export function filterGithubTreeEntries(
  entries: readonly RawGithubTreeEntry[],
  opts: {
    dir?: string
    pattern?: string
    limit?: number
    includeGenerated?: boolean
  } = {},
): {
  totalBlobs: number
  matchedCount: number
  truncated: boolean
  files: FilteredRepoFile[]
} {
  const dirPrefix = normalizeDirPrefix(opts.dir)
  const matcher = compilePatternMatcher(opts.pattern)
  const limit = Math.max(1, Math.min(200, Math.floor(Number.isFinite(opts.limit) ? (opts.limit as number) : 80)))
  const includeGenerated = opts.includeGenerated === true

  let totalBlobs = 0
  const matched: FilteredRepoFile[] = []

  for (const entry of entries) {
    if (!entry || entry.type !== "blob" || typeof entry.path !== "string" || !entry.path) continue
    totalBlobs += 1
    const p = entry.path

    if (dirPrefix && p !== dirPrefix && !p.startsWith(`${dirPrefix}/`)) {
      continue
    }

    if (!includeGenerated) {
      const segments = p.split("/")
      const fileName = segments[segments.length - 1] ?? ""
      // Allow explicit inspection inside an ignored dir only when `dir` specifically names it.
      const explicitlyTargeted =
        dirPrefix.length > 0 && segments.some((seg) => DEFAULT_IGNORED_SEGMENTS.has(seg) && dirPrefix.includes(seg))
      if (!explicitlyTargeted) {
        if (segments.some((seg) => DEFAULT_IGNORED_SEGMENTS.has(seg))) continue
        if (DEFAULT_IGNORED_FILENAMES.has(fileName)) continue
      }
    }

    if (matcher && !matcher(p)) continue

    matched.push({
      path: p,
      sizeBytes: typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size >= 0 ? entry.size : 0,
    })
  }

  matched.sort((a, b) => a.path.localeCompare(b.path))
  return {
    totalBlobs,
    matchedCount: matched.length,
    truncated: matched.length > limit,
    files: matched.slice(0, limit),
  }
}

export function decodeGithubFileContent(input: {
  contentBase64?: unknown
  encoding?: unknown
  size?: unknown
  maxBytes?: number
}): { ok: true; text: string; byteLength: number } | { ok: false; error: string } {
  const maxBytes = input.maxBytes ?? 262_144
  if (typeof input.size === "number" && input.size > maxBytes) {
    return { ok: false, error: `File exceeds ${Math.round(maxBytes / 1024)} KB read limit (${input.size} bytes).` }
  }
  if (input.encoding && input.encoding !== "base64") {
    return { ok: false, error: `Unsupported GitHub content encoding '${String(input.encoding)}'.` }
  }
  if (typeof input.contentBase64 !== "string") {
    return { ok: false, error: "Path is a directory or has no inline file content." }
  }

  const normalizedB64 = input.contentBase64.replace(/\s+/g, "")
  const buf = Buffer.from(normalizedB64, "base64")
  if (buf.byteLength > maxBytes) {
    return { ok: false, error: `Decoded file exceeds ${Math.round(maxBytes / 1024)} KB limit.` }
  }

  // Detect NUL bytes in first 8 KB to reject binary blobs cleanly.
  const sampleLen = Math.min(buf.byteLength, 8192)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) {
      return { ok: false, error: "Binary files cannot be read as UTF-8 text." }
    }
  }

  return {
    ok: true,
    text: buf.toString("utf8"),
    byteLength: buf.byteLength,
  }
}

export function sliceNumberedLines(
  text: string,
  opts: { startLine?: number; endLine?: number; maxLines?: number } = {},
): {
  totalLines: number
  startLine: number
  endLine: number
  hasMore: boolean
  numberedText: string
} {
  const normalized = text.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  const totalLines = lines.length
  const maxLines = Math.max(1, Math.min(400, Math.floor(opts.maxLines ?? 200)))

  const start = Math.max(
    1,
    Math.min(totalLines, Math.floor(Number.isFinite(opts.startLine) ? (opts.startLine as number) : 1)),
  )
  const requestedEnd = Number.isFinite(opts.endLine)
    ? Math.max(start, Math.floor(opts.endLine as number))
    : start + maxLines - 1
  const end = Math.min(totalLines, start + maxLines - 1, requestedEnd)

  const numbered = lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}|${line}`)
    .join("\n")

  return {
    totalLines,
    startLine: start,
    endLine: end,
    hasMore: end < totalLines,
    numberedText: numbered,
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let pos = 0
  while (true) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break
    count += 1
    pos = idx + needle.length
  }
  return count
}

export function buildCompactUnifiedDiff(
  filePath: string,
  beforeText: string,
  afterText: string,
  maxPreviewLines = 24,
): string {
  const a = beforeText.replace(/\r\n/g, "\n").split("\n")
  const b = afterText.replace(/\r\n/g, "\n").split("\n")

  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const ctxStart = Math.max(0, prefix - 2)
  const aEnd = a.length - suffix
  const bEnd = b.length - suffix
  const ctxAfter = Math.min(b.length, bEnd + 2)

  const out: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${ctxStart + 1},${Math.max(0, aEnd - ctxStart)} +${ctxStart + 1},${Math.max(0, bEnd - ctxStart)} @@`,
  ]

  for (let i = ctxStart; i < prefix; i += 1) out.push(` ${a[i]}`)
  for (let i = prefix; i < aEnd; i += 1) out.push(`-${a[i]}`)
  for (let i = prefix; i < bEnd; i += 1) out.push(`+${b[i]}`)
  for (let i = bEnd; i < ctxAfter; i += 1) out.push(` ${b[i]}`)

  if (out.length > maxPreviewLines + 3) {
    return `${out.slice(0, maxPreviewLines + 3).join("\n")}\n ... (${out.length - (maxPreviewLines + 3)} more diff lines)`
  }
  return out.join("\n")
}


const LINE_NUMBER_PREFIX = /^\s*\d+\|/

/** Models copy github_read_file output verbatim, including its "12|" line-number prefixes. */
export function stripLineNumberPrefixes(text: string): string {
  const lines = text.split("\n")
  const numbered = lines.filter((l) => l.trim().length > 0)
  if (numbered.length === 0 || !numbered.every((l) => LINE_NUMBER_PREFIX.test(l))) return text
  return lines.map((l) => l.replace(LINE_NUMBER_PREFIX, "")).join("\n")
}

function leadingWs(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? ""
}

/**
 * Whitespace-tolerant unique match: compares lines with surrounding whitespace trimmed and, when
 * exactly one window matches, re-indents newString by the indentation delta of the first line.
 */
export function tolerantReplace(
  working: string,
  oldStr: string,
  newStr: string,
): { ok: true; content: string } | { ok: false; matches: number } {
  const hay = working.split("\n")
  const needle = oldStr.replace(/^\n+|\n+$/g, "").split("\n")
  const key = needle.map((l) => l.trim())
  if (key.every((k) => k.length === 0)) return { ok: false, matches: 0 }
  const hits: number[] = []
  for (let i = 0; i + needle.length <= hay.length; i += 1) {
    let ok = true
    for (let j = 0; j < needle.length; j += 1) {
      if (hay[i + j].trim() !== key[j]) {
        ok = false
        break
      }
    }
    if (ok) hits.push(i)
  }
  if (hits.length !== 1) return { ok: false, matches: hits.length }
  const at = hits[0]
  const firstNeedle = needle.find((l) => l.trim().length > 0) ?? ""
  const firstHay = hay.slice(at, at + needle.length).find((l) => l.trim().length > 0) ?? ""
  const from = leadingWs(firstNeedle)
  const to = leadingWs(firstHay)
  const replacement = newStr
    .replace(/^\n+|\n+$/g, "")
    .split("\n")
    .map((l) => (l.trim().length === 0 ? l : l.startsWith(from) ? to + l.slice(from.length) : l))
  const out = [...hay.slice(0, at), ...replacement, ...hay.slice(at + needle.length)]
  return { ok: true, content: out.join("\n") }
}

export function applySurgicalEdits(
  originalContent: string,
  edits: readonly SurgicalFileEdit[],
  filePath = "file",
): { ok: true; content: string; diffPreview: string } | { ok: false; error: string } {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 20) {
    return { ok: false, error: `edits for '${filePath}' must contain 1 to 20 replacement hunks` }
  }

  let working = originalContent.replace(/\r\n/g, "\n")
  const baseline = working

  for (let i = 0; i < edits.length; i += 1) {
    const hunk = edits[i]
    if (!hunk || typeof hunk.oldString !== "string" || typeof hunk.newString !== "string") {
      return { ok: false, error: `Edit #${i + 1} in '${filePath}' must provide oldString and newString strings` }
    }
    const oldNorm = stripLineNumberPrefixes(hunk.oldString.replace(/\r\n/g, "\n"))
    const newNorm = stripLineNumberPrefixes(hunk.newString.replace(/\r\n/g, "\n"))
    if (!oldNorm) {
      return { ok: false, error: `Edit #${i + 1} in '${filePath}' cannot have an empty oldString` }
    }
    if (oldNorm === newNorm) {
      return { ok: false, error: `Edit #${i + 1} in '${filePath}' has identical oldString and newString` }
    }

    const matches = countOccurrences(working, oldNorm)
    if (matches === 0) {
      const tolerant = tolerantReplace(working, oldNorm, newNorm)
      if (tolerant.ok) {
        working = tolerant.content
        continue
      }
      if (tolerant.matches > 1) {
        return {
          ok: false,
          error: `Edit #${i + 1} in '${filePath}': oldString matched ${tolerant.matches} locations (ignoring indentation). Include 2–3 surrounding lines so it matches uniquely.`,
        }
      }
      return {
        ok: false,
        error: `Edit #${i + 1} in '${filePath}': oldString was not found. Call github_read_file('${filePath}') first to copy exact lines.`,
      }
    }
    if (matches > 1) {
      return {
        ok: false,
        error: `Edit #${i + 1} in '${filePath}': oldString matched ${matches} locations. Include 2–3 surrounding lines so it matches uniquely.`,
      }
    }

    const idx = working.indexOf(oldNorm)
    working = `${working.slice(0, idx)}${newNorm}${working.slice(idx + oldNorm.length)}`
  }

  if (working.length === 0 || working.length > 128_000) {
    return {
      ok: false,
      error: `Resulting content for '${filePath}' must be 1 to 128,000 characters (got ${working.length}).`,
    }
  }

  return {
    ok: true,
    content: working,
    diffPreview: buildCompactUnifiedDiff(filePath, baseline, working),
  }
}
