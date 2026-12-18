import { createHash } from "node:crypto"
import { validateRepoFilePath, validateRepoSlug } from "./github-proposals.ts"
import { validatePublicFetchUrl } from "./worker-tools-pure.ts"

export const DEFAULT_LANDING_TARGET_PATH = "public/landing.html"
export const ALLOWED_LANDING_EXTENSIONS = [".html", ".htm", ".tsx"] as const
export const LANDING_MEMORY_PREFIX = "[landing:v1] "

export interface LandingBinding {
  productRepo: string
  landingRepo: string
  targetPath: string
  liveUrl: string | null
}

const MAX_WAVE_PROMPT_CHARS = 1500

function clipWavePrompt(text: string): string {
  return text.length <= MAX_WAVE_PROMPT_CHARS
    ? text
    : `${text.slice(0, MAX_WAVE_PROMPT_CHARS - 1).trimEnd()}…`
}

function cleanSnippet(value: string | null | undefined, maxLen: number): string | null {
  if (typeof value !== "string") return null
  const normalized = value.trim().replace(/\s+/g, " ")
  return normalized ? normalized.slice(0, maxLen) : null
}

export function validateLandingTargetPath(
  raw: unknown,
): { ok: true; path: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) {
    return { ok: true, path: DEFAULT_LANDING_TARGET_PATH }
  }
  const res = validateRepoFilePath(raw)
  if (!res.ok) return res
  const lower = res.path.toLowerCase()
  const hasAllowedExt = ALLOWED_LANDING_EXTENSIONS.some((ext) => lower.endsWith(ext))
  if (!hasAllowedExt) {
    return { ok: false, error: "targetPath must end with .html, .htm, or .tsx" }
  }
  return { ok: true, path: res.path }
}

export function validateLandingBinding(
  raw: unknown,
): { ok: true; value: LandingBinding } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "landingBinding must be an object" }
  }
  const obj = raw as Record<string, unknown>

  const productCheck = validateRepoSlug(obj.productRepo)
  if (!productCheck.ok) {
    return { ok: false, error: productCheck.error }
  }

  let landingRepo = productCheck.repo
  if (
    obj.landingRepo !== undefined &&
    obj.landingRepo !== null &&
    !(typeof obj.landingRepo === "string" && !obj.landingRepo.trim())
  ) {
    const landingCheck = validateRepoSlug(obj.landingRepo)
    if (!landingCheck.ok) {
      return { ok: false, error: landingCheck.error }
    }
    landingRepo = landingCheck.repo
  }

  const targetCheck = validateLandingTargetPath(obj.targetPath)
  if (!targetCheck.ok) {
    return { ok: false, error: targetCheck.error }
  }

  let liveUrl: string | null = null
  if (
    obj.liveUrl !== undefined &&
    obj.liveUrl !== null &&
    !(typeof obj.liveUrl === "string" && !obj.liveUrl.trim())
  ) {
    if (typeof obj.liveUrl !== "string") {
      return { ok: false, error: "liveUrl must be an https URL" }
    }
    const urlCheck = validatePublicFetchUrl(obj.liveUrl)
    if (!urlCheck.ok) {
      return { ok: false, error: "liveUrl must be a public https URL" }
    }
    liveUrl = urlCheck.url
  }

  return {
    ok: true,
    value: {
      productRepo: productCheck.repo,
      landingRepo,
      targetPath: targetCheck.path,
      liveUrl,
    },
  }
}

export function serializeLandingBindingToMemory(binding: LandingBinding): string {
  return `${LANDING_MEMORY_PREFIX}${JSON.stringify(binding)}`
}

export function parseLandingBindingFromMemory(
  rows: ReadonlyArray<{ content?: unknown }>,
): LandingBinding | null {
  if (!Array.isArray(rows)) return null
  for (const row of rows) {
    const content = row?.content
    if (typeof content !== "string" || !content.startsWith(LANDING_MEMORY_PREFIX)) continue
    const suffix = content.slice(LANDING_MEMORY_PREFIX.length)
    try {
      const parsed: unknown = JSON.parse(suffix)
      const validated = validateLandingBinding(parsed)
      if (validated.ok) return validated.value
    } catch {
      continue
    }
  }
  return null
}

export function resolveLandingDesignerKey(
  roster?: ReadonlyArray<{ key: string; isChief?: boolean }>,
): string {
  const candidates = Array.isArray(roster)
    ? roster.filter((r) => r && !r.isChief && typeof r.key === "string")
    : []
  const priority = ["designer", "frontend", "deal-flow"] as const
  for (const target of priority) {
    const match = candidates.find((r) => r.key.trim().toLowerCase() === target)
    if (!match) continue
    const trimmed = match.key.trim()
    if (/^[a-z0-9_-]{1,64}$/.test(trimmed)) return trimmed
  }
  return "deal-flow"
}

export function buildLandingSyncBranchName(version: number, html: string): string {
  const safeVersion = Number.isSafeInteger(version) && version > 0 ? version : 1
  const hash8 = createHash("sha256").update(html, "utf8").digest("hex").slice(0, 8)
  return `dock/landing-sync-v${safeVersion}-${hash8}`
}

export function artifactPushRunId(artifactId: string, version: number): string {
  const hex = createHash("sha256")
    .update(`dock:artifact-push:${artifactId.trim().toLowerCase()}:${version}`, "utf8")
    .digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function escapeJsStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/<\//g, "<\\/")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

export function buildLandingArtifactPrFiles(input: {
  targetPath: string
  html: string
  title: string
}): Array<{ path: string; content: string }> {
  const checked = validateLandingTargetPath(input.targetPath)
  if (!checked.ok) {
    throw new Error(checked.error)
  }
  const lower = checked.path.toLowerCase()
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return [{ path: checked.path, content: input.html }]
  }

  const tsxContent = [
    `const LANDING_TITLE = ${escapeJsStringLiteral(input.title || "Landing Page")};`,
    `const LANDING_HTML = ${escapeJsStringLiteral(input.html)};`,
    ``,
    `export default function LandingPage() {`,
    `  return (`,
    `    <main style={{ margin: 0, padding: 0, width: "100%", minHeight: "100dvh" }}>`,
    `      <iframe`,
    `        title={LANDING_TITLE}`,
    `        sandbox="allow-scripts"`,
    `        srcDoc={LANDING_HTML}`,
    `        style={{ border: 0, width: "100%", minHeight: "100dvh", display: "block" }}`,
    `      />`,
    `    </main>`,
    `  );`,
    `}`,
    ``,
  ].join("\n")

  return [{ path: checked.path, content: tsxContent }]
}

export function composeLandingAuditWavePrompt(input: {
  goal: string
  binding: LandingBinding | null
  story?: string | null
}): string {
  const goal = cleanSnippet(input.goal, 240) ?? "Sync landing page with shipped product"
  const story = cleanSnippet(input.story, 160)
  const b = input.binding
  const repoSteps = b
    ? [
        `Inspect product repo \`${b.productRepo}\` via github_list_files and github_read_file (README, routes, changelog, pricing).`,
        `Read current landing file \`${b.landingRepo}:${b.targetPath}\` via github_read_file${b.liveUrl ? ` and inspect live page ${b.liveUrl} via webfetch` : ""}.`,
      ].join(" ")
    : `Use github_list_files and github_read_file if a repository is available, or webfetch on any live URL in workspace memory, to verify shipped product facts.`

  return clipWavePrompt(
    [
      `Role: Builder (Wave 1) — Product-to-landing audit for: "${goal}".`,
      story ? `Context: ${story}` : "",
      repoSteps,
      `Do NOT stage a PR in Wave 1. Produce a structured Markdown **Release Capability & Drift Spec**:`,
      `1. Shipped capabilities & exact API/CLI names verified directly in code.`,
      `2. Drift table (Columns: Section | Current Landing Claim | Shipped Code Reality | Required Update).`,
      `3. Verified pricing & USDC checkout facts (MoonPay Commerce paylinks or Solana/Base USDC x402). Zero unshipped claims.`,
    ]
      .filter(Boolean)
      .join("\n"),
  )
}

export function composeLandingDesignWavePrompt(input: {
  goal: string
  binding: LandingBinding | null
  customer?: string | null
  pricing?: string | null
}): string {
  const goal = cleanSnippet(input.goal, 220) ?? "Craft updated landing page"
  const customer = cleanSnippet(input.customer, 120) ?? "technical buyers and founders"
  const pricing =
    cleanSnippet(input.pricing, 120) ??
    "verified pricing & USDC checkout (MoonPay Commerce or Solana/Base x402)"
  const b = input.binding
  const targetLine = b
    ? `Target binding: \`${b.landingRepo}:${b.targetPath}\`${b.liveUrl ? ` (live: ${b.liveUrl})` : ""}.`
    : ""

  return clipWavePrompt(
    [
      `Role: Product Designer (Wave 2) — Craft updated landing page for: "${goal}".`,
      `Audience: ${customer}. Pricing/checkout baseline: ${pricing}. ${targetLine}`.trim(),
      `Read Wave 1's upstream **Release Capability & Drift Spec** and ground every claim strictly in verified code facts (zero unshipped features, zero decorative emoji).`,
      `Build a complete self-contained \`<!doctype html>...</html>\` page (<= 96 KB): anti-slop editorial hierarchy, crisp typography, responsive at 1440px and 390px with 0px horizontal overflow, and one primary CTA.`,
      `Call \`render_html_preview\` with \`title\` and the complete \`html\`, and include the \`\`\`html title="..."\`\`\` fenced block in your final response so the founder can test and revise the live artifact in Dock Inbox before staging a GitHub PR.`,
    ]
      .filter(Boolean)
      .join("\n"),
  )
}
