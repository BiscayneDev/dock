import { NextResponse } from "next/server";
import { assistantContext } from "@/lib/assistant-store";
import { adminClient } from "@/lib/tenancy";
import { finishShipyardConnect, type ConnectError } from "@/lib/shipyard-connect-server";
import { appendQueryFlag, sanitizeReturnTo } from "@/lib/oauth-pkce";
import { SHIPYARD_RETURN_COOKIE } from "../start/route";

export const dynamic = "force-dynamic";

function readReturnCookie(request: Request): string {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${SHIPYARD_RETURN_COOKIE}=`)) {
      return sanitizeReturnTo(decodeURIComponent(trimmed.slice(SHIPYARD_RETURN_COOKIE.length + 1)), "/settings");
    }
  }
  return "/settings";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const returnTo = readReturnCookie(request);
  const back = (status: string, reason?: string) => {
    const dest = appendQueryFlag(returnTo, "shipyard", status, reason);
    const res = NextResponse.redirect(`${url.origin}${dest}`, { headers: { "Cache-Control": "no-store" } });
    res.cookies.set(SHIPYARD_RETURN_COOKIE, "", { httpOnly: true, maxAge: 0, path: "/" });
    return res;
  };
  const ctx = await assistantContext();
  if (!ctx) return back("error", "sign_in");
  const result = await finishShipyardConnect(adminClient(), {
    userId: ctx.userId,
    state: url.searchParams.get("state"),
    code: url.searchParams.get("code"),
    error: url.searchParams.get("error"),
    redirectUri: `${url.origin}/api/connect/shipyard/callback`,
  });
  if (!result.ok) {
    const reason: ConnectError | "sign_in" = result.error;
    console.warn(`shipyard connect callback failed: ${reason}`);
    return back("error", reason);
  }
  return back("connected");
}
