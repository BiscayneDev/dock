// Canonical shared types and SSE wire helpers for Swarm Harness Wave 2.
// Pure TypeScript with ZERO external imports so node --test can load it directly.

export const EVENT_CHIEF_SYNTHESIS = "chief_synthesis" as const

export type SwarmActionKind = "save_knowledge" | "stage_followup_swarm" | "ask_chief"

export interface SwarmNextActionPayload {
  /** For save_knowledge: canonical OKF doc slug under domain/ (e.g. "domain/swarm-x402-metering") */
  docId?: string
  /** For save_knowledge: human-readable document title */
  title?: string
  /** For save_knowledge: 1-sentence description required by OKF domain schema */
  description?: string
  /** For save_knowledge: tags to attach */
  tags?: string[]
  /** For stage_followup_swarm: crisp 1-sentence objective (<= 240 chars) */
  goal?: string
  /** For stage_followup_swarm: optional budget cap in cents (40..2000) */
  budgetCents?: number
  /** For ask_chief: prefilled execution prompt to open in /assistant */
  prompt?: string
}

export interface SwarmNextAction {
  id: string
  kind: SwarmActionKind
  label: string
  rationale: string
  payload: SwarmNextActionPayload
}

export interface ChiefSynthesisBullet {
  role: string
  takeaway: string
}

export interface ChiefSynthesisEnvelope {
  /** 1-2 sentence executive verdict resolving cross-specialist findings (<= 280 chars) */
  headline: string
  /** Up to 4 cross-checked specialist takeaways */
  bullets: ChiefSynthesisBullet[]
  /** 2-3 concrete one-click follow-up actions */
  nextActions: SwarmNextAction[]
  /** Model that produced the synthesis ("deterministic" when fallback used) */
  synthesizedBy: string | null
  createdAt: string
}

export type SwarmRunStatus =
  | "queued"
  | "leased"
  | "running"
  | "awaiting_approval"
  | "succeeded"
  | "failed"
  | "cancelled"

export type SwarmStreamEvent =
  | {
      type: "swarm_started"
      briefId: string
      runCount: number
      budgetCents: number
    }
  | {
      type: "run_status"
      briefId: string
      runId: string
      agentKey: string
      agentName: string
      status: SwarmRunStatus
      servedModel: string | null
      spentCents: number
      error: string | null
    }
  | {
      type: "tool_step"
      briefId: string
      runId: string
      agentKey: string
      tool: string
      label: string
      step: number
      createdAt: string
    }
  | {
      type: "text_delta"
      briefId: string
      runId: string
      agentKey: string
      /** Latest rolling preview of the specialist's streaming prose (<= 320 chars) */
      preview: string
    }
  | {
      type: "chief_synthesizing"
      briefId: string
    }
  | {
      type: "synthesis_delta"
      briefId: string
      /** Rolling preview of the Chief's streaming synthesis */
      preview: string
    }
  | {
      type: "swarm_complete"
      briefId: string
      state: "succeeded" | "failed"
      spentCents: number
      synthesis: ChiefSynthesisEnvelope | null
    }
  | {
      type: "swarm_error"
      briefId: string
      error: string
    }

/** Formats a typed SwarmStreamEvent as a standard SSE frame (`event: ...\ndata: ...\n\n`). */
export function formatSwarmSse(event: SwarmStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

/**
 * Incrementally parses SSE chunks (`buffer + newChunk`) into complete `SwarmStreamEvent` objects
 * plus the unconsumed `remainder` tail for the next read() iteration.
 */
export function consumeSwarmSseBuffer(buffer: string): {
  events: SwarmStreamEvent[]
  remainder: string
} {
  const events: SwarmStreamEvent[] = []
  const normalized = buffer.replace(/\r\n/g, "\n")
  let idx = normalized.indexOf("\n\n")
  let cursor = 0

  while (idx !== -1) {
    const rawBlock = normalized.slice(cursor, idx)
    cursor = idx + 2
    idx = normalized.indexOf("\n\n", cursor)

    const lines = rawBlock.split("\n")
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith(":")) continue
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length === 0) continue
    try {
      const parsed = JSON.parse(dataLines.join("\n")) as unknown
      if (parsed && typeof parsed === "object" && typeof (parsed as { type?: unknown }).type === "string") {
        events.push(parsed as SwarmStreamEvent)
      }
    } catch {
      // Ignore malformed frame
    }
  }

  return {
    events,
    remainder: normalized.slice(cursor),
  }
}
