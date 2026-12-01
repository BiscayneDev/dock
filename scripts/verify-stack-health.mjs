#!/usr/bin/env node
/**
 * Cross-stack deep canary check for the Shipyard family:
 *   1. Shipyard Inference (`https://shipyard-inference.vercel.app/healthz?deep=1`)
 *   2. Dinghy iMessage (`https://www.getdinghy.sh/api/health?deep=1`)
 *   3. Dock Harness (`https://dock-harness.vercel.app/api/health?deep=1`)
 *
 * Exits 0 only when every service returns HTTP 200 and `status === "ok"`.
 */

const TARGETS = [
  {
    name: "shipyard-inference",
    url: process.env.SHIPYARD_HEALTH_URL || "https://shipyard-inference.vercel.app/healthz?deep=1",
  },
  {
    name: "dinghy",
    url: process.env.DINGHY_HEALTH_URL || "https://www.getdinghy.sh/api/health?deep=1",
  },
  {
    name: "dock",
    url: process.env.DOCK_HEALTH_URL || "https://dock-harness.vercel.app/api/health?deep=1",
  },
]

let failed = false

for (const target of TARGETS) {
  const started = Date.now()
  try {
    const res = await fetch(target.url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    })
    const ms = Date.now() - started
    const body = await res.json().catch(() => ({}))
    const ok = res.ok && body?.status === "ok"
    console.log(
      JSON.stringify({
        service: target.name,
        ok,
        httpStatus: res.status,
        latencyMs: ms,
        summary: ok ? "all stores & upstream healthy" : body,
      }),
    )
    if (!ok) failed = true
  } catch (err) {
    failed = true
    console.error(
      JSON.stringify({
        service: target.name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }),
    )
  }
}

if (failed) {
  process.exit(1)
}
