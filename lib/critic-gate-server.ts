import type { SupabaseClient } from "@supabase/supabase-js"
import { inferenceOrigin, resolveRuntimeShipyardKey } from "@/lib/shipyard-connect-server"
import {
  buildCrossModelCriticPrompt,
  inferCriticModelFamily,
  parseCrossModelCriticJson,
  readStoredCrossModelCritique,
  unavailableCritique,
  type CrossModelCritique,
} from "@/lib/critic-gate"

export interface ExecuteCrossModelCriticParams {
  admin: SupabaseClient
  workspaceId: string
  creatorUserId: string
  isInstanceOwner: boolean
  shipyardKey: string
  goal: string
  deliverable: string
  mode: string
  authorModel: string | null
  fetchImpl?: typeof fetch
  baseUrlOverride?: string
}

function parseHeaderCostUsd(res: Response, bodyObj: Record<string, unknown> | null): number | null {
  const rawHeader = res.headers.get("x-shipyard-cost-usd")
  if (rawHeader !== null && rawHeader.trim() !== "") {
    const n = Number(rawHeader)
    if (Number.isFinite(n) && n >= 0) return n
  }
  const xs = bodyObj?.x_shipyard
  if (xs && typeof xs === "object" && !Array.isArray(xs)) {
    const cost = (xs as Record<string, unknown>).costUsd
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) return cost
  }
  return null
}

function parseServedModel(res: Response, bodyObj: Record<string, unknown> | null): string | null {
  const headerModel = res.headers.get("x-shipyard-model")
  if (headerModel && headerModel.trim()) return headerModel.trim()

  const xs = bodyObj?.x_shipyard
  if (xs && typeof xs === "object" && !Array.isArray(xs)) {
    const xsModel = (xs as Record<string, unknown>).model
    if (typeof xsModel === "string" && xsModel.trim()) return xsModel.trim()
  }

  const bodyModel = bodyObj?.model
  if (typeof bodyModel === "string" && bodyModel.trim() && bodyModel.trim() !== "auto") {
    return bodyModel.trim()
  }
  return null
}

function extractChatContent(bodyObj: Record<string, unknown> | null): string {
  if (!bodyObj) return ""
  const choices = bodyObj.choices
  if (!Array.isArray(choices) || choices.length === 0) return ""
  const first = choices[0]
  if (!first || typeof first !== "object") return ""
  const msg = (first as Record<string, unknown>).message
  if (!msg || typeof msg !== "object") return ""
  const content = (msg as Record<string, unknown>).content
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text
        }
        return ""
      })
      .join("")
  }
  return ""
}

/**
 * Executes a single cross-family adversarial P0/P1 critic pass against `shipyard-inference`
 * (`model: "auto"`, `shipyard.exclude_families: [authorFamily]`, `min_tier: "standard"`).
 *
 * Reads real `x-shipyard-model` and `x-shipyard-cost-usd` headers from the gateway response.
 * Never throws — returns `null` on timeout, network failure, or missing credentials so the
 * worker run fails open cleanly.
 */
export async function executeCrossModelCriticPass(
  params: ExecuteCrossModelCriticParams,
): Promise<CrossModelCritique | null> {
  try {
    let apiKey = typeof params.shipyardKey === "string" ? params.shipyardKey.trim() : ""
    if (!apiKey) {
      const resolved = await resolveRuntimeShipyardKey(params.admin, {
        workspaceId: params.workspaceId,
        ownerId: params.creatorUserId,
        isOwnerHint: params.isInstanceOwner,
      }).catch(() => ({ source: "none" as const }))
      if (resolved.source === "connection" || resolved.source === "owner_env") {
        apiKey = resolved.key.trim()
      }
    }
    if (!apiKey) return null

    const baseURL = (
      params.baseUrlOverride?.trim() ||
      process.env.SHIPYARD_INFERENCE_URL?.trim() ||
      `${inferenceOrigin()}/v1`
    ).replace(/\/+$/, "")

    const authorFamily = inferCriticModelFamily(params.authorModel)
    const { system, prompt } = buildCrossModelCriticPrompt({
      goal: params.goal,
      deliverable: params.deliverable,
      mode: params.mode,
      authorModel: params.authorModel,
      authorFamily,
    })

    const fetchFn = params.fetchImpl ?? globalThis.fetch
    const failures: string[] = []
    const callOnce = async (strict: boolean) => {
      const res = await fetchFn(`${baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
          "x-dock-run": "critic-gate",
        },
        body: JSON.stringify({
          model: "auto",
          // 900 truncated real critiques mid-JSON; a truncated object cannot be parsed.
          max_tokens: 2000,
          temperature: 0.1,
          messages: [
            { role: "system", content: system },
            {
              role: "user",
              content: strict
                ? `${prompt}\n\nReturn ONLY one JSON object, no prose and no code fence. Keep every finding under 25 words.`
                : prompt,
            },
          ],
          shipyard: {
            min_tier: "standard",
            exclude_families: authorFamily !== "other" ? [authorFamily] : [],
            providers: ["hopscotch", "openai", "anthropic", "nous", "openrouter"],
            attempt_timeout_ms: 55_000,
          },
        }),
        signal: AbortSignal.timeout(60_000),
      }).catch((e: unknown) => {
        failures.push(e instanceof Error ? `${e.name}: ${e.message}` : "network error")
        return null
      })
      if (!res) return null
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        failures.push(`HTTP ${res.status} ${text.slice(0, 160)}`)
        return null
      }
      const bodyObj = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const rawContent = extractChatContent(bodyObj)
      const parsed = parseCrossModelCriticJson(rawContent, {
        authorModel: params.authorModel,
        criticModel: parseServedModel(res, bodyObj),
        costUsd: parseHeaderCostUsd(res, bodyObj),
      })
      return { parsed, rawContent }
    }

    const first = await callOnce(false)
    if (first && !first.parsed.unavailable) return first.parsed
    // One strict retry: an unreadable review must not silently become a pass.
    const second = await callOnce(true)
    if (second && !second.parsed.unavailable) {
      const priorCost = first?.parsed.costUsd ?? 0
      return { ...second.parsed, costUsd: (second.parsed.costUsd ?? 0) + (priorCost ?? 0) }
    }
    const last = second ?? first
    if (!last) return unavailableCritique({ authorModel: params.authorModel, reason: failures.join(" | ") || "no response" })
    return { ...last.parsed, rawSample: last.rawContent.slice(0, 300) }
  } catch {
    return null
  }
}

/**
 * Stored cross-model critique for the run behind an approval. `payload.critique` wins; otherwise the
 * newest `cross_model_critique` event. No run / no critique -> `critique: null` (nothing to gate);
 * a DB error -> `loadError: true` so callers fail closed instead of silently approving.
 *
 * Shared by `PATCH /api/decisions/[id]` and the connector approval path (Dinghy relay) so the two
 * approval surfaces can never disagree about whether a gate applies.
 */
export async function loadRunCritiqueForApproval(
  admin: SupabaseClient,
  runId: string | null,
): Promise<{ critique: CrossModelCritique | null; loadError: boolean }> {
  if (!runId) return { critique: null, loadError: false }
  try {
    const { data: run, error } = await admin.from("task_runs").select("payload").eq("id", runId).maybeSingle()
    if (error) return { critique: null, loadError: true }
    const payload = ((run as { payload?: Record<string, unknown> } | null)?.payload ?? {}) as Record<string, unknown>
    const fromPayload = readStoredCrossModelCritique(payload.critique)
    if (fromPayload) return { critique: fromPayload, loadError: false }
    if (!run) return { critique: null, loadError: false }
    const { data: ev, error: evError } = await admin
      .from("task_run_events")
      .select("data")
      .eq("run_id", runId)
      .eq("kind", "cross_model_critique")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    if (evError) return { critique: null, loadError: true }
    return { critique: readStoredCrossModelCritique((ev as { data?: unknown } | null)?.data), loadError: false }
  } catch {
    return { critique: null, loadError: true }
  }
}
