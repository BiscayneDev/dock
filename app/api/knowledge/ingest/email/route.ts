import { NextResponse } from "next/server";
import { adminClient } from "@/lib/tenancy";
import { ingestEmailToKnowledge } from "@/lib/email-ingest-server";
import { requireKnowledgeOwner } from "../../_auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/ingest/email
 * Body: { query?: string, max?: number }
 *
 * Pulls recent Gmail messages through the workspace's Google connection and writes one OKF
 * `domain` document per message (deduped by doc id). Requires a connected Google account.
 */
export async function POST(request: Request) {
  const auth = await requireKnowledgeOwner(request);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { query?: unknown; max?: unknown };
  const query = typeof body.query === "string" ? body.query : undefined;
  const max = typeof body.max === "number" ? body.max : undefined;

  const result = await ingestEmailToKnowledge({
    admin: adminClient(),
    workspaceId: auth.ctx.workspaceId,
    ownerId: auth.ctx.userId,
    query,
    max,
  });

  if (!result.ok) {
    const status = result.reason === "no_google" ? 409 : result.reason === "write_failed" ? 500 : 502;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result);
}
