import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound, redirect } from "next/navigation"
import { DockEntry } from "@/components/DockEntry"
import { authorizationRequest, beginConsent, oauthConfig } from "@/lib/mcp-report-oauth"

export const metadata: Metadata = { title: "Connect Agent to Dock", robots: { index: false, follow: false }, referrer: "no-referrer" }
export const dynamic = "force-dynamic"

export default async function ConnectMcpReport({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const c = oauthConfig()
  if (!c || (await headers()).get("host") !== new URL(c.origin).host) notFound()
  const request = authorizationRequest(await searchParams, c)
  if (!request.ok && request.redirect) redirect(request.redirect)
  const consent = request.ok ? await beginConsent(c, request) : null
  return (
    <DockEntry>
      <header className="dock-entry-header"><p className="dock-wordmark"><span aria-hidden />Dock</p></header>
      {!request.ok || !consent ? (
        <>
          <h1 className="dock-entry-title">Connection unavailable</h1>
          <p className="dock-entry-copy">Sign in as the workspace owner and restart the connection from your client.</p>
          <a className="dock-action" href="/settings?tab=connections">Open Connections</a>
        </>
      ) : (
        <>
          <h1 className="dock-entry-title">Connect {request.label}</h1>
          <p className="dock-entry-copy">Allow this client to report existing GitHub pull requests to your Dock workspace. Reports are visible to workspace members and remain unverified.</p>
          <p className="dock-entry-copy">
            {consent.email && <span className="block">Signed in as {consent.email}</span>}
            Workspace <code className="block break-all font-mono text-[12px]">{consent.workspaceId}</code>
          </p>
          <p className="dock-entry-copy">No workspace reads, new runs, inference spending, GitHub writes or approvals. The connection lasts up to 30 days. Revoke access any time in Settings → Connections → Agent access.</p>
          <form method="post" action="/api/mcp-oauth/consent" className="dock-entry-form">
            <input type="hidden" name="request_id" value={consent.requestId} />
            <button className="dock-action" type="submit" name="decision" value="approve">Allow PR reports</button>
            <button className="text-[13px] underline underline-offset-4" type="submit" name="decision" value="deny">Cancel</button>
          </form>
        </>
      )}
    </DockEntry>
  )
}
