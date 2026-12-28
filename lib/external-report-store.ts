import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { AuthenticatedAgentToken } from "./agent-token-auth"
import { buildDocFields } from "./knowledge-store.ts"
import { parseReport, type ExternalReport, type ReportCardData } from "./external-report.ts"

const prefix = "domain/external-pr-v1/"
const sha = (value: string) => createHash("sha256").update(value).digest("hex")
const reportId = (evidence: ExternalReport) => prefix + sha(evidence.prUrl)

// Use ordinary unverified Knowledge documents. Legacy task readers cannot
// discover these as tasks. Keep client-controlled prose out of recall fields.
function documentFor(card: ReportCardData, reporter: string) {
  const number = card.evidence.prUrl.split("/").at(-1)
  return buildDocFields({
    docId: reportId(card.evidence),
    frontmatter: {
      type: "domain", title: "External PR #" + number + " · Unverified",
      description: "A workspace client reported a pull request. Review the evidence in Work.",
      resource: null, tags: [], status: "active", timestamp: null,
      stale_after: null, superseded_by: null, generated: null, verified: [], sources: [],
      extensions: { external_pr_v1: { ...card.evidence, client: card.client, project: card.project, reporter } },
    },
    body: "Unverified external report. Reported commit: " + card.evidence.commit,
  })
}

function readCard(row: { doc_id: string; frontmatter: unknown }): ReportCardData | null {
  const raw = (row.frontmatter as { extensions?: { external_pr_v1?: Record<string, unknown> } })?.extensions?.external_pr_v1
  if (!raw || typeof raw.client !== "string" || typeof raw.project !== "string" ||
      raw.client.length > 80 || Array.from(raw.project).length > 80) return null
  const evidence = parseReport({ title: raw.title, projectId: raw.projectId, prUrl: raw.prUrl, commit: raw.commit })
  if (!evidence || row.doc_id !== reportId(evidence)) return null
  return { evidence, client: raw.client, project: raw.project }
}

// Insert only. Uniqueness is provided by 0013 (workspace_id, doc_id).
// A member-editable document is never a signed or permanent receipt.
export async function reportExternalPr(db: SupabaseClient, token: AuthenticatedAgentToken, input: unknown) {
  const evidence = parseReport(input)
  if (!evidence) throw Error("Expected title, projectId, canonical GitHub pull request URL and full commit SHA")
  const { workspaceId, createdBy, id } = token
  if (!createdBy || !id || token.scopes.length !== 1 || token.scopes[0] !== "report") throw Error("Report-only token required")
  const project = await db.from("projects").select("name")
    .eq("workspace_id", workspaceId).eq("id", evidence.projectId).maybeSingle()
  if (project.error || typeof project.data?.name !== "string") throw Error("Project unavailable")
  const client = token.label.slice(0, 80)
  const reporter = sha(JSON.stringify([workspaceId, createdBy, id]))
  const doc = documentFor({ evidence, client, project: Array.from(project.data.name as string).slice(0, 80).join("") }, reporter)
  const row = { ...doc, workspace_id: workspaceId, owner_id: createdBy }
  const { error } = await db.from("knowledge_documents").insert(row)
  if (error) {
    if (error.code !== "23505") throw Error("Report not confirmed. Retry only with identical input.")
    const prior = await db.from("knowledge_documents").select(Object.keys(row).join(","))
      .eq("workspace_id", workspaceId).eq("doc_id", doc.doc_id).maybeSingle()
    const saved = prior.data as unknown as typeof row | null
    const card = saved && readCard(saved)
    // Preserve the project name snapshot across renames. Never replace a collision.
    if (prior.error || !card || !isDeepStrictEqual(saved, {
      ...documentFor({ evidence, client, project: card.project }, reporter), workspace_id: workspaceId, owner_id: createdBy,
    })) throw Error("Report conflict. Check the Board. No document was replaced.")
  }
  return { reportId: doc.doc_id, status: "reported", verification: "unverified", replay: !!error, location: "/work?tab=board" }
}

export async function listExternalReports(session: SupabaseClient, workspaceId: string) {
  const { data, error } = await session.from("knowledge_documents").select("doc_id,frontmatter")
    .eq("workspace_id", workspaceId).eq("type", "domain").eq("status", "active")
    .like("doc_id", prefix + "%").order("created_at", { ascending: false }).limit(50)
  if (error) throw Error("Reports unavailable")
  return (data ?? []).map(readCard).filter(card => card !== null)
}
