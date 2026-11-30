import { jsonSchema, tool } from "ai"
import type { AssistantContext } from "@/lib/assistant-store"
import { createBriefs } from "@/lib/briefs-store"
import type { RosterEntry } from "@/lib/briefs"
import { composeLaunchSwarmBrief } from "@/lib/launch-swarm"
import { supabaseKnowledgeRepo } from "@/lib/knowledge-store"
import { adminClient } from "@/lib/tenancy"
import {
  clampChiefSwarmBudgetCents,
  normalizeChiefSwarmGoal,
  rankKnowledgeDocsForQuery,
} from "@/lib/chief-chat-tools-pure"

export interface ChiefExecutiveToolBundle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: Record<string, any>
  stagedBriefIds: string[]
  usedTools: string[]
}

export function buildChiefExecutiveTools(input: {
  ctx: AssistantContext
  projectId: string | null
  conversationId: string
  chiefKey: string
  roster: RosterEntry[]
}): ChiefExecutiveToolBundle {
  const stagedBriefIds: string[] = []
  const usedTools: string[] = []

  const recordTool = (name: string) => {
    if (!usedTools.includes(name)) usedTools.push(name)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: Record<string, any> = {
    recall_knowledge: tool({
      description:
        "Search the workspace's saved Beacon Knowledge documents (prior swarm findings, domain specs, verified policies).",
      inputSchema: jsonSchema<{ query: string }>({
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Keywords or topic to look up in workspace knowledge.",
          },
        },
        required: ["query"],
      }),
      execute: async ({ query }) => {
        recordTool("recall_knowledge")
        try {
          const repo = supabaseKnowledgeRepo(adminClient())
          const docs = await repo.listDocs(input.ctx.workspaceId)
          const active = docs.filter((d) => d.status === "active")
          const matches = rankKnowledgeDocsForQuery(
            active.map((d) => ({
              docId: d.doc_id,
              title: d.title ?? d.doc_id,
              type: d.type,
              trustTier: d.trust_tier,
              tags: d.tags,
              description: d.description,
              body: d.body,
            })),
            query,
            5,
          )
          return {
            ok: true,
            totalActiveDocs: active.length,
            matchCount: matches.length,
            matches,
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : "Failed to query knowledge base",
          }
        }
      },
    }),

    inspect_workspace: tool({
      description:
        "Inspect the workspace's active/recent Swarm Briefs, pending Inbox approvals, and specialist crew roster.",
      inputSchema: jsonSchema<Record<string, never>>({
        type: "object",
        properties: {},
      }),
      execute: async () => {
        recordTool("inspect_workspace")
        try {
          const [{ data: briefRows }, { count: pendingDecisions }] = await Promise.all([
            input.ctx.supabase
              .from("project_briefs")
              .select("id, goal, state, budget_cents, output_summary, updated_at")
              .eq("workspace_id", input.ctx.workspaceId)
              .order("updated_at", { ascending: false })
              .limit(8),
            input.ctx.supabase
              .from("decisions")
              .select("id", { count: "exact", head: true })
              .eq("workspace_id", input.ctx.workspaceId)
              .eq("status", "pending"),
          ])
          const briefs = ((briefRows ?? []) as Array<Record<string, unknown>>).map((b) => ({
            id: String(b.id ?? ""),
            goal: String(b.goal ?? ""),
            state: String(b.state ?? ""),
            budgetCents: Number(b.budget_cents ?? 0),
            outputSummary: String(b.output_summary ?? "").slice(0, 220),
            updatedAt: String(b.updated_at ?? ""),
          }))
          return {
            ok: true,
            pendingInboxApprovals: pendingDecisions ?? 0,
            specialists: input.roster
              .filter((r) => !r.isChief)
              .map((r) => ({ key: r.key, displayName: r.displayName })),
            recentBriefs: briefs,
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : "Failed to inspect workspace",
          }
        }
      },
    }),

    stage_swarm_brief: tool({
      description:
        "Stage a $0.00 proposed 4-specialist Swarm Brief (Researcher, Builder, Growth, Operations) so the owner can approve & stream it live on Work or inline in chat. Never spends money until approved.",
      inputSchema: jsonSchema<{ goal: string; context?: string; budgetCents?: number }>({
        type: "object",
        properties: {
          goal: {
            type: "string",
            description: "Concrete venture or execution objective for the 4-specialist swarm (8-280 chars).",
          },
          context: {
            type: "string",
            description: "Optional background constraints, links, or target customer details.",
          },
          budgetCents: {
            type: "number",
            description: "Optional hard cap in cents across all 4 specialists (default 40 = $0.40).",
          },
        },
        required: ["goal"],
      }),
      execute: async ({ goal, context, budgetCents }) => {
        recordTool("stage_swarm_brief")
        const goalCheck = normalizeChiefSwarmGoal(goal)
        if (!goalCheck.ok) {
          return { ok: false, error: goalCheck.error }
        }
        const cappedBudget = clampChiefSwarmBudgetCents(budgetCents)
        try {
          const proposal = composeLaunchSwarmBrief({
            goal: goalCheck.goal,
            story: typeof context === "string" && context.trim() ? context.trim() : null,
            budgetCents: cappedBudget,
            roster: input.roster.map((r) => ({
              key: r.key,
              displayName: r.displayName,
              isChief: r.isChief,
            })),
          })
          if (!proposal) {
            return { ok: false, error: "Could not compose swarm brief." }
          }
          const created = await createBriefs(
            input.ctx.supabase,
            { workspaceId: input.ctx.workspaceId, ownerId: input.ctx.userId },
            {
              projectId: input.projectId,
              conversationId: input.conversationId,
              proposals: [proposal],
              defaultAgentKey: input.chiefKey,
            },
          )
          const brief = created[0]
          if (!brief) {
            return { ok: false, error: "Could not stage swarm brief." }
          }
          stagedBriefIds.push(brief.id)
          return {
            ok: true,
            briefId: brief.id,
            state: "proposed",
            spentCents: 0,
            budgetCents: brief.budgetCents,
            goal: brief.goal,
            specialists: proposal.assignments.map((a) => a.agentKey),
            note: "Proposed brief staged at $0.00 spent. An interactive approval card is attached below this reply and on /work.",
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : "Failed to stage swarm brief",
          }
        }
      },
    }),
  }

  return { tools, stagedBriefIds, usedTools }
}
