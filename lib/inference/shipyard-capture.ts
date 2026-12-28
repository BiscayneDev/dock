/**
 * Shipyard per-call capture (telemetry only).
 *
 * The AI SDK's OpenAI client ignores unknown fields, so the gateway's
 * `x_shipyard` stream frame and `x-shipyard-*` response headers never reach
 * the SDK result. This module wraps the fetch passed to the Shipyard provider:
 * - Injects `stream_options: { include_usage: true }` on streamed chat requests
 *   so the gateway emits OpenAI-format `usage` chunks.
 * - Passes response bytes through unchanged while scanning SSE `data:` lines
 *   (and non-stream JSON bodies) for `usage` and `x_shipyard` frames, capturing
 *   costUsd, model, provider, Jev routing tier/tokens, cached input tokens, and
 *   failover status per HTTP call.
 * - Every failure here is swallowed: telemetry must never break a reply.
 *
 * Only numbers and model/provider/tier names are recorded. Prompts, completions
 * and keys never enter this structure.
 */

export interface ShipyardCallRecord {
  startedAt: string
  endedAt: string | null
  httpStatus: number | null
  model: string | null
  provider: string | null
  costUsd: number | null
  billed: boolean | null
  outcome: string | null
  inputTokens: number | null
  outputTokens: number | null
  cachedInputTokens: number | null
  routingTier: string | null
  routingDecidedBy: string | null
  routingTokens: number | null
  failover: boolean
}

export interface ShipyardCapture {
  calls: ShipyardCallRecord[]
  /** Durable callers choose false: a lost response may hide a billable dispatch. */
  allowRouteFallback?: boolean
}

export function createShipyardCapture(options: { allowRouteFallback?: boolean } = {}): ShipyardCapture {
  return { calls: [], allowRouteFallback: options.allowRouteFallback ?? true }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function headerCost(res: Response): number | null {
  const raw = res.headers.get("x-shipyard-cost-usd")
  if (raw === null || raw.trim() === "") return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

export function applyFrame(record: ShipyardCallRecord, frame: unknown): void {
  if (!frame || typeof frame !== "object") return
  const obj = frame as Record<string, unknown>

  // 1. OpenAI / Anthropic usage block (present on non-stream JSON and SSE usage chunk).
  if (obj.usage && typeof obj.usage === "object") {
    const u = obj.usage as Record<string, unknown>
    const promptTok = finiteOrNull(u.prompt_tokens) ?? finiteOrNull(u.input_tokens)
    const compTok = finiteOrNull(u.completion_tokens) ?? finiteOrNull(u.output_tokens)
    if (promptTok !== null) record.inputTokens = promptTok
    if (compTok !== null) record.outputTokens = compTok

    let cachedTok = finiteOrNull(u.cache_read_input_tokens) ?? finiteOrNull(u.cached_tokens)
    if (cachedTok === null && u.prompt_tokens_details && typeof u.prompt_tokens_details === "object") {
      cachedTok = finiteOrNull((u.prompt_tokens_details as Record<string, unknown>).cached_tokens)
    }
    if (cachedTok !== null) {
      record.cachedInputTokens = cachedTok
    }
  }

  // 2. Shipyard gateway trailing telemetry frame (`x_shipyard`).
  const xs = obj.x_shipyard
  if (!xs || typeof xs !== "object") return
  const fields = xs as Record<string, unknown>
  if ("costUsd" in fields) record.costUsd = finiteOrNull(fields.costUsd)
  if (typeof fields.model === "string" && fields.model.trim()) record.model = fields.model.trim()
  if (typeof fields.provider === "string" && fields.provider.trim()) record.provider = fields.provider.trim()
  if (typeof fields.billed === "boolean") record.billed = fields.billed
  if (typeof fields.outcome === "string") record.outcome = fields.outcome
  if (fields.failover === true || (fields.failover && typeof fields.failover === "object")) {
    record.failover = true
  }

  if (fields.routing && typeof fields.routing === "object") {
    const r = fields.routing as Record<string, unknown>
    if (typeof r.tier === "string" && r.tier.trim()) record.routingTier = r.tier.trim()
    if (typeof r.decidedBy === "string" && r.decidedBy.trim()) record.routingDecidedBy = r.decidedBy.trim()
    if (r.usage && typeof r.usage === "object") {
      const ru = r.usage as Record<string, unknown>
      const rIn = finiteOrNull(ru.inputTokens) ?? 0
      const rOut = finiteOrNull(ru.outputTokens) ?? 0
      if (rIn + rOut > 0) record.routingTokens = rIn + rOut
    }
  }
}

/**
 * Pass-through tap. Enqueues every chunk untouched before inspecting it.
 * For SSE streams, scans complete `data:` lines containing `"x_shipyard"` or `"usage"`.
 * For non-SSE JSON responses, parses the buffered JSON once on flush.
 */
function tap(record: ShipyardCallRecord, scanSse: boolean): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder()
  let buffer = ""

  const scanSseLine = (raw: string) => {
    const line = raw.trim()
    if (!line.startsWith("data:") || line === "data: [DONE]") return
    if (!line.includes("x_shipyard") && !line.includes("usage")) return
    try {
      applyFrame(record, JSON.parse(line.slice(5)))
    } catch {
      // Unparseable telemetry frame: ignore.
    }
  }

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk)
      try {
        if (scanSse) {
          buffer += decoder.decode(chunk, { stream: true })
          let newline = buffer.indexOf("\n")
          while (newline !== -1) {
            scanSseLine(buffer.slice(0, newline))
            buffer = buffer.slice(newline + 1)
            newline = buffer.indexOf("\n")
          }
        } else if (buffer.length < 256_000) {
          buffer += decoder.decode(chunk, { stream: true })
        }
      } catch {
        buffer = ""
      }
    },
    flush() {
      record.endedAt = new Date().toISOString()
      try {
        buffer += decoder.decode()
        if (scanSse) {
          if (buffer) scanSseLine(buffer)
        } else if (buffer.trim().startsWith("{")) {
          applyFrame(record, JSON.parse(buffer))
        }
      } catch {
        // ignore
      }
      buffer = ""
    },
  })
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/**
 * A fetch that behaves like the global fetch for every URL, and additionally
 * records a ShipyardCallRecord for each request under `baseUrl`.
 */
export function createCapturingFetch(baseUrl: string, capture: ShipyardCapture, transport: FetchLike = fetch): FetchLike {
  const prefix = baseUrl.replace(/\/+$/, "")
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(prefix)) return transport(input, init)

    const record: ShipyardCallRecord = {
      startedAt: new Date().toISOString(),
      endedAt: null,
      httpStatus: null,
      model: null,
      provider: null,
      costUsd: null,
      billed: null,
      outcome: null,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      routingTier: null,
      routingDecidedBy: null,
      routingTokens: null,
      failover: false,
    }
    capture.calls.push(record)

    let nextInit = init
    let autoBodyObj: Record<string, unknown> | null = null
    if (init && typeof init.body === "string" && (init.method ?? "POST").toUpperCase() === "POST") {
      try {
        const bodyObj = JSON.parse(init.body) as Record<string, unknown>
        if (bodyObj && typeof bodyObj === "object") {
          let mutated = false

          // Request OpenAI-format usage chunks on streamed completions so prompt/completion/cached tokens arrive.
          if (bodyObj.stream === true) {
            const existingStreamOpts =
              bodyObj.stream_options && typeof bodyObj.stream_options === "object"
                ? (bodyObj.stream_options as Record<string, unknown>)
                : {}
            if (existingStreamOpts.include_usage !== true) {
              bodyObj.stream_options = { ...existingStreamOpts, include_usage: true }
              mutated = true
            }
          }

          if (bodyObj.model === "auto" && !("shipyard" in bodyObj)) {
            const rawProviders = (process.env.DOCK_SHIPYARD_PROVIDERS ?? "").trim()
            const reqHeaders = new Headers(init.headers)
            const isWorkerRun = reqHeaders.get("x-dock-run") === "worker"
            const hasTools = Array.isArray(bodyObj.tools) && bodyObj.tools.length > 0
            // Prefer Hopscotch (serves live Claude Haiku 4.5 + Sonnet 5 + GPT-5 + Gemini) and OpenAI
            // so retired bare direct-Anthropic IDs (`claude-sonnet-4-5`) never 404 a live chat or worker run.
            const providers = rawProviders
              ? rawProviders.split(",").map((s) => s.trim()).filter(Boolean)
              : hasTools || isWorkerRun
                ? ["hopscotch", "openai", "nous", "openrouter"]
                : ["hopscotch", "openai", "nous", "openrouter"]
            const rawMaxTier = (process.env.DOCK_MAX_TIER ?? "").trim().toLowerCase()
            const max_tier =
              rawMaxTier === "economy" || rawMaxTier === "standard" || rawMaxTier === "frontier"
                ? rawMaxTier
                : undefined
            bodyObj.shipyard = {
              attempt_timeout_ms: 40_000,
              ...(providers && providers.length > 0 ? { providers } : {}),
              ...(max_tier ? { max_tier } : {}),
            }
            autoBodyObj = bodyObj
            mutated = true
          }

          if (mutated) {
            nextInit = { ...init, body: JSON.stringify(bodyObj) }
          }
        }
      } catch {
        // Non-JSON body: pass through unchanged.
      }
    }

    let res: Response
    try {
      res = await transport(input, nextInit)
    } catch (error) {
      // A rejected transport does not prove the provider received or billed nothing.
      // Preserve unknown cost and record when this local attempt ended.
      record.endedAt = new Date().toISOString()
      throw error
    }
    // A 404 or 5xx is not proof a dispatch was free. Durable caller policy must
    // override this legacy interactive routing fallback even when the model SDK
    // itself uses maxRetries: 0; that setting cannot control this fetch wrapper.
    if (capture.allowRouteFallback !== false && (res.status === 404 || res.status >= 500) && autoBodyObj && init) {
      try {
        const fallbackBody = {
          ...autoBodyObj,
          shipyard: {
            ...(typeof autoBodyObj.shipyard === "object" && autoBodyObj.shipyard ? autoBodyObj.shipyard : {}),
            providers: ["openai", "hopscotch"],
          },
        }
        res = await transport(input, { ...init, body: JSON.stringify(fallbackBody) })
        record.failover = true
      } catch {
        // Keep original response if fallback attempt throws
      }
    }
    try {
      record.httpStatus = res.status
      record.model = res.headers.get("x-shipyard-model")
      record.provider = res.headers.get("x-shipyard-provider")
      record.costUsd = headerCost(res)
    } catch {
      // ignore header read errors
    }

    if (!res.body) {
      record.endedAt = new Date().toISOString()
      return res
    }

    const contentType = res.headers.get("content-type") ?? ""
    const isSse = contentType.includes("text/event-stream")
    const isJson = contentType.includes("application/json")
    if (!isSse && !isJson) {
      record.endedAt = new Date().toISOString()
      return res
    }

    try {
      const body = res.body.pipeThrough(tap(record, isSse))
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
    } catch {
      // If wrapping fails, return the original response untouched.
      record.endedAt = new Date().toISOString()
      return res
    }
  }
}
