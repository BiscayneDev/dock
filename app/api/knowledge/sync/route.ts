import { NextResponse } from "next/server";
import { adminClient } from "@/lib/tenancy";
import { syncWorkspaceKnowledge, type SyncTarget } from "@/lib/knowledge-sync-server";
import { requireKnowledgeOwner } from "../_auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/knowledge/sync
 * Body: { target?: "strategy" | "code" | "all", sinceDays?: number }
 *
 * Reconciles the workspace knowledge base: strategy from profile/rules/goals/briefs, code from
 * the connected GitHub repo (overview + recently merged PRs). Idempotent — same document ids.
 */
export async function POST(request: Request) {
  const auth = await requireKnowledgeOwner(request);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { target?: unknown; sinceDays?: unknown };
  const raw = typeof body.target === "string" ? body.target : "all";
  const target: SyncTarget = raw === "strategy" || raw === "code" ? raw : "all";
  const sinceDays = typeof body.sinceDays === "number" ? body.sinceDays : undefined;

  const result = await syncWorkspaceKnowledge({
    admin: adminClient(),
    workspaceId: auth.ctx.workspaceId,
    ownerId: auth.ctx.userId,
    target,
    sinceDays,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
