import { listConfiguredProviders, type ProviderKey } from "@/lib/inference"
import { assistantContext } from "@/lib/assistant-store"
import { connectionView } from "@/lib/shipyard-connect-server"

export const dynamic = "force-dynamic"

const CURATED_MODELS: Record<ProviderKey, Array<{ id: string; label: string }>> = {
  shipyard: [
    { id: "auto", label: "Auto (Jev Router)" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
  ],
  anthropic: [
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
  ],
  nous: [{ id: "xiaomi/mimo-v2-pro", label: "MiMo v2 Pro" }],
  ollama: [
    { id: "qwen3-coder", label: "Qwen3 Coder" },
    { id: "llama3.2", label: "Llama 3.2" },
  ],
}

export async function GET() {
  const ctx = await assistantContext().catch(() => null)
  const wsShipyardConnected = ctx
    ? await connectionView(ctx.supabase, ctx.workspaceId)
        .then((v) => v.connected)
        .catch(() => false)
    : false

  const entries = listConfiguredProviders()
  const providers = entries.map((entry) => {
    const configured =
      entry.provider === "shipyard" ? Boolean(entry.configured || wsShipyardConnected) : entry.configured
    return {
      provider: entry.provider,
      configured,
      ...(!configured && entry.note ? { note: entry.note } : {}),
      models: CURATED_MODELS[entry.provider] ?? [],
    }
  })

  return Response.json({
    providers,
    defaultLabel: "Auto",
    defaultModel: null,
  })
}
