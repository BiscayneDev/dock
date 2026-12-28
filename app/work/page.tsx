import BuilderReplay from "@/components/work/BuilderReplay"
import { redirect } from "next/navigation"
import { currentUser, loadWorkspaceId, sessionClient } from "@/lib/tenancy"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { RunReceipt } from "@/components/work/RunReceipt"
import { assistantContext } from "@/lib/assistant-store"
import { workRunScope } from "@/lib/work-run-scope"
import WorkClient from "./WorkClient"

/**
 * /work — the exec-brief surface. The Command Deck content (today's brief, fleet,
 * decisions, portfolio) lives here as the top of Work; the board, runs, intel,
 * calendar and projects are one click down via the rail below.
 */
export default async function WorkPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await sessionClient().catch(() => null)
  const user = session && await currentUser(session).catch(() => null)
  if (!user) redirect("/login")

  const { run } = await searchParams
  if (run !== undefined) {
    const id = typeof run === "string" && run === run.trim() ? readDeepLinkId(run) : null
    const ctx = id ? await assistantContext() : null
    const scope = id && ctx?.userId === user.id ? await workRunScope(ctx, id) : null
    return <RunReceipt key={scope} id={scope ? id : null} scope={scope} />
  }
  // Bind the whole Work subtree to the server's current membership. A scope
  // change discards pending reads and local state before showing the next Board.
  const workspaceId = await loadWorkspaceId(session, user.id).catch(() => null)
  const boardScope = workspaceId ? user.id + ":" + workspaceId : null
  return <WorkClient key={boardScope ?? user.id} boardScope={boardScope} replay={process.env.DOCK_BUILDER_REPLAY === "1" ? <BuilderReplay /> : null} />
}
