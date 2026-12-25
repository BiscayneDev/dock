import { readStoredCrossModelCritique } from "./critic-gate.ts"
import type { Evidence } from "./beacon.ts"

export type Assessment = {
  auto: "pass" | "fail" | "unknown"
  reason: string
  check: string
  critic: "none" | "unavailable" | "pass" | "revise"
  feedback: boolean
  proposal?: boolean
  excluded: boolean
}
export type Signals = {
  present?: boolean
  staged?: boolean
  repositoryReferences?: number
  critic?: unknown
  preview?: boolean | null
  action?: string | null
  duplicate?: boolean
  reply?: unknown
  missing?: boolean
  published?: boolean
}

export function citationUrls(text: string): string[] {
  const urls: string[] = []
  const re = /https?:\/\//gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    let i = re.lastIndex
    let depth = 0
    while (i < text.length) {
      const c = text[i]
      if (c === "(") depth++
      else if (c === ")") {
        if (depth === 0) break
        else depth--
      } else if (/[\s<>"'\]]/.test(c)) break
      i++
    }
    const url = text.slice(match.index, i).replace(/[.,;:]+$/, "")
    if (url.length > match[0].length) urls.push(url)
    re.lastIndex = i
  }
  return urls
}

// Only persist enumerated outcomes. Never put returned tool data into a lesson.
type ToolResult = { toolName: string; output: unknown }
export function checkReply(prompt: string, text: string, results: ToolResult[], incomplete: boolean) {
  if (incomplete) return "interrupted"
  const json = /\b(?:only (?:valid |raw )?json|(?:valid |raw )?json only|strict json)\b/i.test(prompt)
  if (json) {
    try {
      JSON.parse(text)
    } catch {
      return "invalid-json"
    }
  }
  const count = prompt.match(/\bexactly (\d{1,2}) (?:bullet points?|bullets)\b/i)
  if (count && Number(count[1]) !== text.split("\n").filter((l) => /^\s*[-*•+]\s+\S/.test(l)).length)
    return "wrong-count"
  const urls = citationUrls(text)
  const references = new Set<string>()
  const names = new Set<string>()
  for (const tr of results.slice(0, 24)) {
    const result = tr.output as Record<string, unknown> | null
    if (!result || result.ok === false || result.error) continue
    for (const field of ["repos", "items", "results", "sources", "matches"]) {
      const items = result[field]
      if (!Array.isArray(items)) continue
      for (const item of items.slice(0, 24)) {
        if (typeof item?.url === "string") references.add(item.url)
        if (
          tr.toolName === "github_activity" &&
          typeof item?.repo === "string" &&
          /^[\w.-]+\/[\w.-]+$/.test(item.repo)
        ) {
          names.add(item.repo.toLowerCase())
          references.add("https://github.com/" + item.repo)
        }
      }
    }
  }
  if (urls.length && references.size)
    return urls.every((url) => references.has(url)) ? "matched-links" : "unverified-links"
  if (names.size) {
    const slugs =
      text
        .toLowerCase()
        .match(/[\w.-]+\/[\w.-]+/g)
        ?.map((x) => x.replace(/\.+$/, "")) ?? []
    if (slugs.length && slugs.every((n) => names.has(n))) return "matched-repos"
  }
  if (json) return "valid-json"
  if (count && Number(count[1]) > 0) return "right-count"
  return "unchecked"
}

export function assess(row: Evidence, signals: Signals, rated: boolean | null): Assessment {
  const events = row.events ?? []
  const parsed = readStoredCrossModelCritique(signals.critic)
  const critic = signals.critic == null ? "none" : (parsed?.verdict ?? "unavailable")
  const excluded = !!signals.duplicate || row.status === "cancelled"
  const outcome = (auto: Assessment["auto"], check: string, reason: string): Assessment => ({
    auto,
    check,
    reason,
    critic,
    excluded,
    proposal: !!signals.missing || !!signals.staged,
    feedback: !excluded && (rated !== null || !!signals.action),
  })
  if (excluded)
    return outcome(
      "unknown",
      "Excluded",
      signals.duplicate
        ? "Duplicate reliability test. Excluded from learning."
        : "Cancelled before evaluation.",
    )
  if (signals.missing) return outcome("fail", "Delivery", "The requested code proposal was missing.")
  if (row.status !== "succeeded") return outcome("fail", "Delivery", "The run did not complete.")
  if (signals.present === false && !signals.staged)
    return outcome("fail", "Delivery", "No saved output was found.")
  if (critic === "revise")
    return outcome("fail", "Build review", "The reviewer reported unresolved blockers.")
  if (signals.action === "request_changes")
    return outcome("fail", "Decision", "The owner requested changes to this exact version.")
  if (signals.action === "edit_accept")
    return outcome("fail", "Decision", "This version needed edits before acceptance.")
  if (row.surface === "Tinker") {
    if (signals.preview === false)
      return outcome("fail", "Preview", "The saved version failed its browser check.")
    if (signals.preview === true)
      return outcome("pass", "Preview", "The saved version opened in the sandbox without a startup error.")
    return outcome("unknown", "Preview", "No browser check for this exact version yet.")
  }
  if (critic === "unavailable")
    return outcome(
      "unknown",
      "Build review",
      "The reviewer was unavailable or its response could not be verified.",
    )
  if (events.some((e) => e.kind === "tool_error" || (e.kind === "beacon" && e.data?.error)))
    return outcome(
      "unknown",
      "Tool execution",
      "A tool reported an error. The final result needs separate verification.",
    )
  if (critic === "pass")
    return outcome(
      "pass",
      "Build review",
      signals.published
        ? "No blocking findings. The approved GitHub action also completed."
        : "The reviewer found no blocking defects.",
    )
  if (signals.published && signals.action === "approve")
    return outcome("pass", "Delivery", "The approved GitHub action completed.")
  if (row.surface === "Chat" && (signals.repositoryReferences ?? 0) >= 2)
    return outcome(
      "pass",
      "Repository index",
      "At least two names in this GitHub reply match indexed repositories. Other claims were not checked.",
    )
  if (row.surface === "Chat")
    switch (signals.reply) {
      case "interrupted":
        return outcome("unknown", "Delivery", "The reply stream ended unexpectedly.")
      case "invalid-json":
        return outcome("fail", "JSON format", "The reply was not valid JSON as requested.")
      case "valid-json":
        return outcome(
          "pass",
          "JSON format",
          "The reply parsed as JSON as requested. Contents were not graded.",
        )
      case "wrong-count":
        return outcome("fail", "Bullet count", "The reply missed the requested bullet count.")
      case "right-count":
        return outcome(
          "pass",
          "Bullet count",
          "The requested bullet count matched. Contents were not graded.",
        )
      case "matched-repos":
        return outcome("pass", "Repository names", "Repository names matched the GitHub lookup.")
      case "matched-links":
        return outcome(
          "unknown",
          "Source links",
          "The cited links appeared in the tool results. Claims were not graded.",
        )
      case "unverified-links":
        return outcome("unknown", "Source links", "Some links could not be matched to returned sources.")
    }
  return outcome("unknown", "Delivery", "No check could verify the result. Completion alone does not count.")
}
