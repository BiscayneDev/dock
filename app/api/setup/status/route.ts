import { NextResponse } from "next/server"
import { readFile, access } from "fs/promises"
import { join } from "path"
import { homedir } from "os"
import { assistantContext } from "@/lib/assistant-store"

const SETUP_PATH = join(process.cwd(), "data", "setup.json")
const ENV_LOCAL_PATH = join(process.cwd(), ".env.local")

interface SetupData {
  completed: boolean
  demoMode?: boolean
  runtimeType?: string
  userName?: string
  assistantName?: string
  gatewayUrl?: string
  deliveryTarget?: string
  deliveryChannel?: string
  workspace?: string
  completedAt?: string
  companyName?: string
  companyTagline?: string
  companyMission?: string
}

interface HealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message: string
}

export async function GET(request: Request) {
  const ctx = await assistantContext()

  // Non-owner workspaces read strictly their own Supabase workspace & chief metadata, never owner data/setup.json.
  if (ctx && !ctx.isOwner) {
    const [{ data: ws }, { data: chief }] = await Promise.all([
      ctx.supabase.from("workspaces").select("building").eq("id", ctx.workspaceId).maybeSingle(),
      ctx.supabase
        .from("agents")
        .select("display_name")
        .eq("workspace_id", ctx.workspaceId)
        .eq("kind", "chief_of_staff")
        .limit(1)
        .maybeSingle(),
    ])
    const companyName = typeof ws?.building === "string" && ws.building.trim() ? ws.building.trim() : undefined
    const assistantName =
      typeof chief?.display_name === "string" && chief.display_name.trim()
        ? chief.display_name.trim()
        : undefined
    const emailHandle = ctx.email ? ctx.email.split("@")[0] : undefined
    return NextResponse.json({
      completed: true,
      demoMode: false,
      runtimeType: "shipyard",
      userName: emailHandle,
      assistantName,
      companyName,
    })
  }

  const url = new URL(request.url)
  const includeHealth = url.searchParams.get("health") === "true"

  try {
    const raw = await readFile(SETUP_PATH, "utf-8")
    const data = JSON.parse(raw) as SetupData

    const result: Record<string, unknown> = {
      completed: data.completed ?? false,
      demoMode: data.demoMode ?? false,
      runtimeType: data.runtimeType ?? "openclaw",
      userName: data.userName,
      assistantName: data.assistantName,
      companyName: data.companyName,
      companyTagline: data.companyTagline,
      companyMission: data.companyMission,
    }

    if (includeHealth && data.completed) {
      const checks: HealthCheck[] = []

      try {
        await access(ENV_LOCAL_PATH)
        const envContent = await readFile(ENV_LOCAL_PATH, "utf-8")
        const hasToken = envContent.includes("OPENCLAW_GATEWAY_TOKEN=")
        if (hasToken) {
          checks.push({ name: "Environment file", status: "pass", message: ".env.local found with gateway token" })
        } else {
          checks.push({ name: "Environment file", status: "warn", message: ".env.local exists but missing OPENCLAW_GATEWAY_TOKEN" })
        }
      } catch {
        checks.push({ name: "Environment file", status: data.demoMode ? "warn" : "fail", message: ".env.local not found — secrets not configured" })
      }

      if (!data.demoMode && data.gatewayUrl) {
        try {
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)
          const res = await fetch(`${data.gatewayUrl}/api/health`, {
            signal: controller.signal,
          })
          clearTimeout(timeout)
          if (res.ok) {
            checks.push({ name: "OpenClaw gateway", status: "pass", message: "Gateway is reachable" })
          } else {
            checks.push({ name: "OpenClaw gateway", status: "fail", message: `Gateway returned ${res.status}` })
          }
        } catch {
          checks.push({ name: "OpenClaw gateway", status: "fail", message: "Cannot reach gateway — is OpenClaw running?" })
        }
      } else if (data.demoMode) {
        checks.push({ name: "OpenClaw gateway", status: "warn", message: "Skipped — running in demo mode" })
      }

      const workspacePath = data.workspace
        ? data.workspace.replace("~", homedir())
        : join(homedir(), "clawd")
      try {
        await access(workspacePath)
        checks.push({ name: "Agent workspace", status: "pass", message: `${data.workspace || "~/clawd"} found` })
      } catch {
        checks.push({ name: "Agent workspace", status: "warn", message: `${data.workspace || "~/clawd"} not found — agents will create it on first run` })
      }

      const healthy = checks.every((c) => c.status !== "fail")
      result.healthy = healthy
      result.checks = checks
    }

    return NextResponse.json(result)
  } catch {
    return NextResponse.json({ completed: false, demoMode: false })
  }
}
