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
 * with a pinned independent model and a bounded alternate route.
 *
 * Reads real `x-shipyard-model` and `x-shipyard-cost-usd` headers from the gateway response.
 * Failed attempts return an explicit unavailable verdict, never a pass.
 */
export async function executeCrossModelCriticPass(
  params: ExecuteCrossModelCriticParams,
): Promise<CrossModelCritique> {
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
    if (!apiKey) return unavailableCritique({ authorModel: params.authorModel, reason: "missing credentials" })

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
    // Auto routing can fall back to the author when the pool is exhausted.
    // Pin catalog models but still validate what the gateway actually served.
    const candidates = ["gpt-4.1", "anthropic/claude-haiku-4-5-20251001", "google-aistudio/gemini-3.5-flash-lite"]
    const attempted = new Set<string>()
    const callOnce = async (previous?: CrossModelCritique | null) => {
      // A retry should not pay the same unresponsive family twice.
      const excluded = new Set([authorFamily])
      if (previous) excluded.add(previous.criticFamily)
      excluded.delete("other")
      const model = candidates.find(id => !attempted.has(id) && !excluded.has(inferCriticModelFamily(id))) ?? "auto"
      attempted.add(model)
      const res = await fetchFn(`${baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
          "x-dock-run": "critic-gate",
        },
        body: JSON.stringify({
          model,
          max_tokens: previous ? 4096 : 2000,
          temperature: 0.1,
          messages: [
            { role: "system", content: system },
            {
              role: "user",
              content: previous !== undefined
                ? `${prompt}\n\nReturn ONLY one JSON object, no prose and no code fence. Keep every finding under 25 words.`
                : prompt,
            },
          ],
          shipyard: {
            min_tier: "standard",
            exclude_families: [...excluded],
            providers: ["hopscotch", "openai", "anthropic", "nous", "openrouter"],
            attempt_timeout_ms: 55_000,
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      }).catch(() => {
        failures.push("network error or timeout")
        return null
      })
      if (!res) return null
      if (!res.ok) {
        failures.push(`HTTP ${res.status}`)
        return null
      }
      const bodyObj = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const rawContent = extractChatContent(bodyObj)
      const parsed = parseCrossModelCriticJson(rawContent, {
        authorModel: params.authorModel,
        criticModel: parseServedModel(res, bodyObj),
        costUsd: parseHeaderCostUsd(res, bodyObj),
      })
      const finish = Array.isArray(bodyObj?.choices) ? bodyObj.choices[0]?.finish_reason : null
      // Routing hints are not proof of independence. Preserve genuine P0s
      // even on an incomplete response, but never infer a clean review.
      if (parsed.verdict === "revise") return parsed
      const problem =
        finish === "length" ? "Reviewer reached its output limit." :
        !rawContent.trim() ? "Reviewer returned no answer." :
        finish !== "stop" ? "Incomplete response." :
        authorFamily === "other" || parsed.criticFamily === "other" ? "Model identity missing." :
        parsed.criticFamily === authorFamily ? "Reviewer matched the author family." : null
      if (problem) return {
        ...parsed, verdict: "unavailable" as const, unavailable: true,
        summary: "Critique unavailable. " + problem,
      }
      return parsed
    }

    const first = await callOnce()
    if (first && first.verdict !== "unavailable") return first
    // Retry once. Retain known spend even if neither response was usable.
    const second = await callOnce(first)
    const last = second ?? first
    if (!last) return unavailableCritique({ authorModel: params.authorModel, reason: failures.join(" | ") || "no response" })
    const costUsd = first?.costUsd == null && second?.costUsd == null
      ? null : (first?.costUsd ?? 0) + (second?.costUsd ?? 0)
    return { ...last, costUsd }
  } catch {
    return unavailableCritique({ authorModel: params.authorModel, reason: "critic request failed" })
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
    if (fromPayload && fromPayload.verdict !== "unavailable") return { critique: fromPayload, loadError: false }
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
    const fromEvent = readStoredCrossModelCritique((ev as { data?: unknown } | null)?.data)
    // A malformed payload must never hide a blocking event or revive an old pass.
    return { critique: fromEvent?.p0.length ? fromEvent : fromPayload ?? fromEvent, loadError: false }
  } catch {
    return { critique: null, loadError: true }
  }
}
