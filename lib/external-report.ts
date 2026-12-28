// Public Board data is member-editable. Parse it again at display time and
// never treat the URL, author label or commit as independently verified.
export const REPORT_PREFIX = "external-pr-v1:"
export function isReportId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(REPORT_PREFIX)
}

export interface ExternalReport {
  title: string
  projectId: string
  prUrl: string
  commit: string
}

export function parseReport(value: unknown): ExternalReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4) return null
  const { title, projectId, prUrl, commit } = value as Record<string, unknown>
  if (typeof title !== "string" || !title || title !== title.trim() || title.length > 120 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)) return null
  if (typeof projectId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projectId)) return null
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) return null
  if (typeof prUrl !== "string") return null
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([a-zA-Z0-9_.-]{1,100})\/pull\/([1-9][0-9]{0,14})$/.exec(prUrl)
  if (!match || match[2] === "." || match[2] === "..") return null
  return { title, projectId, prUrl: prUrl.toLowerCase(), commit }
}
