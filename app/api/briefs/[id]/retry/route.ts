import { assistantContext, isUuid } from "@/lib/assistant-store"
import { createBriefs, getBrief } from "@/lib/briefs-store"
import { getDecision } from "@/app/api/decisions/store"
import { adminClient } from "@/lib/tenancy"
import { loadRunCritiqueForApproval } from "@/lib/critic-gate-server"
import { findGithubProposalForDecision } from "@/lib/github-proposals-server"
import { key } from "@/lib/tinker/stable-id"
import { revisionBrief, revisionReason } from "@/lib/draft-revision"

// Prepare only. A second click on the existing approval screen authorizes spend.
export async function POST(request: Request, {params}:{params:Promise<{id:string}>}) {
  const ctx = await assistantContext()
  const {id} = await params
  const unavailable = () => Response.json({error:"This revision can’t be retried."},{status:409})
  if(!ctx || ctx.role !== "owner" || !isUuid(id)) return unavailable()
  const b = await getBrief(ctx.supabase,id)
  if(!b || b.workspaceId!==ctx.workspaceId || b.ownerId!==ctx.userId || b.state!=="failed")return unavailable()
  const source = /^Revision of ([a-f0-9-]+)\n/i.exec(b.context)
  if(!source || !isUuid(source[1]) || key("draft-revision/"+ctx.workspaceId+"/"+source[1])!==id)return unavailable()
  const retryId = key("retry/"+id)
  const existing = await getBrief(ctx.supabase,retryId)
  if(existing) return Response.json({id:existing.id})
  const decision = await getDecision(ctx.supabase,source[1])
  if(!decision || decision.workspaceId!==ctx.workspaceId || decision.ownerId!==ctx.userId ||
    decision.status!=="changes_requested" || !decision.requestedByRun)return unavailable()
  const admin=adminClient()
  const [stored,review] = await Promise.all([
    findGithubProposalForDecision(admin,decision),loadRunCritiqueForApproval(admin,decision.requestedByRun)
  ])
  if(stored?.proposal.kind!=="pr" || stored.currentHash!==decision.artifactHash || review.loadError)return unavailable()
  const reason=b.assignments[0]?.prompt.split("\n").find(line=>line.startsWith(revisionReason(""))) || revisionReason("")
  const proposal=revisionBrief(stored.proposal,review.critique,b.context.slice(source[0].length),reason,decision.id)
  proposal.goal=("Retry · "+proposal.goal).slice(0,280)
  await createBriefs(ctx.supabase,{workspaceId:ctx.workspaceId,ownerId:ctx.userId},{
    projectId:b.projectId,conversationId:null,proposals:[proposal],revisionId:retryId,defaultAgentKey:"builder"
  })
  return Response.json({id:retryId})
}
