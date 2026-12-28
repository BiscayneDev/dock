import type { DraftScope } from "@/lib/device-draft"
import { readResearch } from "@/lib/chief-sources"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { savedArtifact } from "@/lib/saved-artifact"
import type { UIMessage } from "ai"
import { CHIEF_RUNTIME_KEY } from "@/lib/chief-key"

export interface ConversationSummary {
  id: string
  title: string
  agent: string
  updatedAt: string
  latestPreview: string
  /** Null = "No project". */
  projectId?: string | null
  projectName?: string | null
  /** False for older file-based chats: they stay under "No project" and cannot be moved. */
  editable?: boolean
}

export interface ConversationDetail extends ConversationSummary {
  draftScope?: DraftScope
  messages: Array<{
    id: string
    role: "user" | "assistant" | "agent"
    text: string
    agent: string
    timestamp: number
    runId?: string
    meta?: Record<string, unknown>
  }>
}

/** A project the user can attach a conversation to (from /api/workspace). */
export interface ProjectOption {
  goal?: string
  id: string
  name: string
}

export interface AgentDef {
  id: string
  name: string
  emoji: string
  accent: string
  description: string
}

// Fallback roster; the live list comes from /api/agents (zero emoji per DESIGN.md).
export const AGENTS: AgentDef[] = [
  { id: CHIEF_RUNTIME_KEY, name: "Chief of Staff", emoji: "", accent: "var(--dock-ink)", description: "Chief of Staff" },
  { id: "scout", name: "Researcher", emoji: "", accent: "var(--dock-ink-2)", description: "Market Intel" },
  { id: "builder", name: "Builder", emoji: "", accent: "var(--dock-ink-2)", description: "Full-Stack Dev" },
  { id: "baron", name: "Operations", emoji: "", accent: "var(--dock-ink-2)", description: "Unit Economics" },
  { id: "deal-flow", name: "Growth", emoji: "", accent: "var(--dock-ink-2)", description: "Distribution" },
]

export function relativeTime(value: string | number): string {
  const date = new Date(value)
  const diff = Date.now() - date.getTime()
  const mins = Math.floor(diff / 60000)
  const hrs = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (hrs < 24) return `${hrs}h ago`
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString()
}

export type TeamSource = { id: string; agent: string; synthesis: boolean }

export function toInitialMessages(detail: ConversationDetail | null): UIMessage[] {
  if (!detail) return []
  // Resolve pointers only against earlier results already visible in this
  // conversation. Never follow a message ID into another transcript.
  const team = new Map<string, TeamSource>()
  return detail.messages.map((message) => {
    const refs = message.role === "assistant" && message.meta?.kind !== "result" && message.meta?.kind !== "swarm_synthesis" && message.meta?.projectId === detail.projectId && message.meta?.teamMessages
    const sources = Array.isArray(refs) ? refs.slice(-400).flatMap(id => team.get(id) ?? []) : []
    if (message.role !== "user" && (message.meta?.kind === "result" || message.meta?.kind === "swarm_synthesis")) {
      team.set(message.id, { id: message.id, agent: message.agent, synthesis: message.meta.kind === "swarm_synthesis" })
    }
    return {
      id: message.id,
      role: message.role === "agent" ? "assistant" : message.role,
      parts: [{ type: "text", text: message.text }],
      metadata: {
        agent: message.agent,
        sources,
        historyShortened: message.role === "assistant" && message.meta?.historyShortened === true,
        turnOwner: message.role === "user" ? message.meta?.turnOwner : undefined,
        projectId: message.meta?.projectId,
        research: message.role === "assistant" ? readResearch(message.meta?.research,message.id,message.text) : undefined,
        saved: detail.editable ? savedArtifact(message, detail.projectId) : undefined,
        experiment: message.meta?.experiment,
        runId: message.runId ?? (typeof message.meta?.runId === "string" ? readDeepLinkId(message.meta.runId) : undefined),
        briefId: message.meta?.kind === "result" && typeof message.meta.briefId === "string"
          ? readDeepLinkId(message.meta.briefId) : undefined,
        status: message.meta?.kind === "result" ? message.meta.status : undefined,
        ...(Array.isArray(message.meta?.briefIds) ? { briefIds: message.meta.briefIds as string[] } : {}),
        ...(Array.isArray(message.meta?.toolsUsed) ? { toolsUsed: message.meta.toolsUsed as string[] } : {}),
        ...(typeof message.meta?.kind === "string" ? { kind: message.meta.kind as string } : {}),
      },
    }
  }) as UIMessage[]
}

export function getText(message: UIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n")
}

export function greetingFor(name?: string): string {
  const hour = new Date().getHours()
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"
  return name ? `Good ${part}, ${name}` : `Good ${part}`
}
