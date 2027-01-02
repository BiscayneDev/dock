import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants.js"
import { createClient } from "@supabase/supabase-js"

const typeAssets = ["./desktop/typography.css", "./desktop/GeistVF.woff", "./desktop/GeistMonoVF.woff"]

const nextConfig: NextConfig = {
  // Approval previews: the headless Chromium (@sparticuz/chromium) must load from node_modules unbundled,
  // and its binary files must ship with the worker tick function that captures previews.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  // Runtime user data and local credentials must never enter server bundles.
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./.data/**/*", "./.config/**/*", "./.env*"],
  },
  outputFileTracingIncludes: {
    "/home": typeAssets,
    "/s/tinker": typeAssets,
    "/tinker": ["./app/tinker/canvas.html","./app/tinker/sync.mjs", ...typeAssets],
    "/tinker/agency": ["./lib/tinker/scene.txt", "./lib/tinker/aex.txt"],
    "/api/worker/tick/pinpoint": ["./scripts/pinpoint-regression.mjs"],
    "/api/worker/tick": ["./node_modules/@sparticuz/chromium/bin/**/*"],
  },
};

// Builder settles against a PostgreSQL row version. Check the deployment's
// own Data API before promotion. Never look up a real job, emit a database
// error/URL or pass service credentials to the generated Next config.
async function verifyTinkerStore() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return false
  const target = new URL(url)
  if (target.protocol !== "https:" || target.username || target.password) return false
  // One-time release assertion: only this candidate can prove compatibility
  // with the expected store. Never override an environment's configured URL.
  if (process.env.VERCEL_ENV === "preview" &&
      (process.env.VERCEL_GIT_COMMIT_REF !== "codex/tinker-builder-receipts" ||
       target.href !== "https://hqnhbaxmxlmoudllgyuv.supabase.co/")) return false
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: "error", cache: "no-store" }) },
  })
  // id is the non-null primary key. Even a proxy stripping limit cannot
  // return a customer row. A successful response must be an empty array.
  const { data, error, status } = await client.from("task_runs")
    .select("xmin").is("id", null).eq("xmin", "1").limit(0)
    .abortSignal(AbortSignal.timeout(10_000))
  return !error && status === 200 && Array.isArray(data) && data.length === 0
}

export default async function config(phase: string) {
  if (phase === PHASE_PRODUCTION_BUILD &&
      (process.env.VERCEL === "1" || process.env.VERCEL_ENV)) {
    if (!process.env.VERCEL_ENV) throw Error("Deployment environment unavailable")
    if (!await verifyTinkerStore().catch(() => false)) throw Error("Tinker store verification failed")
  }
  return nextConfig
}
