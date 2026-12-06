import { NextResponse } from "next/server";
import { assistantContext } from "@/lib/assistant-store";
import { adminClient } from "@/lib/tenancy";
import { startShipyardConnect } from "@/lib/shipyard-connect-server";
import { appendQueryFlag, sanitizeReturnTo } from "@/lib/oauth-pkce";

export const dynamic = "force-dynamic";

export const SHIPYARD_RETURN_COOKIE = "dock_shipyard_return";

/**
 * 1-click browser GET start (used from `/assistant` IntegrationPicker) —
 * initiates PKCE and redirects directly to Shipyard Inference OAuth.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), "/settings");
  const ctx = await assistantContext();
  if (!ctx) {
    return NextResponse.redirect(`${url.origin}/login?next=${encodeURIComponent(returnTo)}`);
  }

  const result = await startShipyardConnect(adminClient(), {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    redirectUri: `${url.origin}/api/connect/shipyard/callback`,
  });

  if (!result.ok) {
    return NextResponse.redirect(
      `${url.origin}${appendQueryFlag(returnTo, "shipyard", "error", result.error)}`,
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const res = NextResponse.redirect(result.url, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(SHIPYARD_RETURN_COOKIE, returnTo, {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  return res;
}

// Starts the Shipyard connect for the signed-in owner's workspace (JSON POST from Settings card).
export async function POST(request: Request) {
  const ctx = await assistantContext();
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const origin = new URL(request.url).origin;
  const result = await startShipyardConnect(adminClient(), {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    redirectUri: `${origin}/api/connect/shipyard/callback`,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: "Could not start the Shipyard connection" },
      { status: result.error === "not_configured" ? 503 : 500 },
    );
  }
  return NextResponse.json({ url: result.url }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
