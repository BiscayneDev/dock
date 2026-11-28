import type { SupabaseClient } from "@supabase/supabase-js"
import type {
  ChiefSynthesisEnvelope,
  SwarmActionKind,
  SwarmNextAction,
} from "@/lib/swarm-types"

export interface FallbackSynthesisRunInput {
  agentKey: string
  agentName: string
  status: string
  output: string | null
  error?: string | null
  urls?: string[]
}

export interface FallbackSynthesisInput {
  briefId: string
  goal: string
  context?: string
  runs: FallbackSynthesisRunInput[]
}

export interface RunChiefSynthesisParams {
  admin: SupabaseClient
  briefId: string
  workspaceId: string
  ownerId: string
  force?: boolean
  onDelta?: (preview: string) => void
}

export interface ExecuteSwarmNextActionParams {
  supabase: SupabaseClient
  admin: SupabaseClient
  workspaceId: string
  ownerId: string
  briefId: string
  action: SwarmNextAction
}

export interface ExecuteSwarmNextActionResult {
  ok: true
  kind: SwarmActionKind
  docId?: string
  newBriefId?: string
  redirectUrl?: string
}

export async function runAndPersistChiefSynthesis(
  _params: RunChiefSynthesisParams,
): Promise<ChiefSynthesisEnvelope | null> {
  void _params
  return null
}

export async function loadBriefSyntheses(
  _client: SupabaseClient,
  _runIdsByBrief: Map<string, string[]>,
  _fallbackByBrief: Map<string, FallbackSynthesisInput>,
): Promise<Map<string, ChiefSynthesisEnvelope>> {
  void _client
  void _runIdsByBrief
  void _fallbackByBrief
  return new Map()
}

export async function executeSwarmNextAction(
  params: ExecuteSwarmNextActionParams,
): Promise<ExecuteSwarmNextActionResult> {
  return { ok: true, kind: params.action.kind }
}
