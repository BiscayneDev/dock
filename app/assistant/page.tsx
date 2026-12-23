"use client"

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { consumeExploreDraft } from "@/lib/explore-draft"
import { useRouter, useSearchParams } from "next/navigation"
import { Plus, RotateCcw } from "lucide-react"
import { CHIEF_RUNTIME_KEY, DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
import { ChatThread } from "@/components/assistant/ChatThread"
import { tinkerIntent } from "@/components/assistant/tinker-intent"
import { TinkerToggle, useTinkerEnabled } from "@/components/assistant/Tinker"
import { Composer, type IntegrationStatus } from "@/components/assistant/Composer"
import {
  readStoredModel,
  storeModel,
  useModelCatalog,
  type ModelCatalog,
  type ModelRef,
} from "@/components/assistant/ModelPicker"
import {
  AGENTS,
  greetingFor,
  relativeTime,
  toInitialMessages,
  type AgentDef,
  type ConversationDetail,
  type ConversationSummary,
  type ProjectOption,
} from "@/components/assistant/shared"

interface AgentRecord {
  id: string
  name: string
  emoji: string
  role: string
  accent: string
  description: string
  tags?: string[]
}

const SUGGESTIONS = [
  "What needs me today?",
  "Delegate a new task",
  "Summarize what the agents did",
  "How much have we spent this week?",
]

const dim = { color: "var(--ink-3)" }
const ink = { color: "var(--ink)" }

interface WorkspaceAgents {
  workspaceId: string
  chief: { id: string; displayName: string; role: string; runtimeAgent: string } | null
}

function resolveConversationAgentLabel(agentKey: string, agents: ReadonlyArray<AgentDef>): string {
  const exact = agents.find((a) => a.id === agentKey)
  if (exact) return exact.name
  // Legacy conversations recorded under the internal default Chief runtime key resolve to the workspace Chief's display name.
  if (!agentKey || agentKey === CHIEF_RUNTIME_KEY || agentKey === "chief") {
    return agents[0]?.name ?? DEFAULT_CHIEF_NAME
  }
  return agentKey
}

function agentMonogram(name: string, isChief = false): string {
  const lower = name.trim().toLowerCase()
  if (lower.includes("chief")) return "CS"
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !["of", "the", "and"].includes(w.toLowerCase()))
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase()
  }
  if (words.length === 1 && words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase()
  }
  return isChief ? "CS" : (words[0]?.[0]?.toUpperCase() ?? "AG")
}

// The user's Chief of Staff comes first. It runs on its runtime key (runtimeAgent),
// so chat, model routing (AGENT_MODEL_VIC) and conversations keep using the existing path.
// File-based roster agents stay below it; a file agent with the same runtime key is hidden.
function useAgents() {
  const router = useRouter()
  const [fileRoster, setFileRoster] = useState<AgentRecord[]>([])
  const [workspace, setWorkspace] = useState<WorkspaceAgents | null>(null)
  const chief = workspace?.chief
  useEffect(() => {
    let cancelled = false
    fetch("/api/agents", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: AgentRecord[]) => {
        if (!cancelled && Array.isArray(data)) setFileRoster(data)
      })
      .catch(() => null)
    fetch("/api/workspace", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<WorkspaceAgents>) : null))
      .then((ws) => {
        if (cancelled || !ws) return
        if (!ws.chief) {
          router.replace("/onboarding")
          return
        }
        setWorkspace(ws)
      })
      .catch(() => null)
    return () => {
      cancelled = true
    }
  }, [router])
  const roster = useMemo<AgentRecord[]>(() => {
    const sanitizedRoster = fileRoster.map((a) => ({ ...a, emoji: "" }))
    if (!chief) return sanitizedRoster
    const head: AgentRecord = {
      id: chief.runtimeAgent,
      name: chief.displayName,
      emoji: "",
      role: chief.role,
      accent: "var(--dock-ink)",
      description: "Your Chief of Staff. Talk to them directly; they coordinate the rest of the team.",
      tags: [],
    }
    return [head, ...sanitizedRoster.filter((a) => a.id !== chief.runtimeAgent)]
  }, [chief, fileRoster])
  const agents = useMemo<AgentDef[]>(
    () =>
      roster.length
        ? roster.map((a) => ({ id: a.id, name: a.name, emoji: "", accent: a.accent, description: a.role }))
        : AGENTS.map((a) => ({ ...a, emoji: "" })),
    [roster],
  )
  return { agents, roster, workspaceId: workspace?.workspaceId }
}

function useIntegrations(): IntegrationStatus[] {
  const [items, setItems] = useState<IntegrationStatus[]>([])
  useEffect(() => {
    fetch("/api/settings/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: IntegrationStatus[]) => setItems(Array.isArray(d) ? d : []))
      .catch(() => null)
  }, [])
  return items
}

// The user's projects (ventures) for the project picker and "@" tagging.
function useProjects(): ProjectOption[] {
  const [items, setItems] = useState<ProjectOption[]>([])
  useEffect(() => {
    fetch("/api/workspace", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ projects?: ProjectOption[] }>) : null))
      .then((ws) => setItems(ws?.projects?.map((p) => ({ id: p.id, name: p.name })) ?? []))
      .catch(() => null)
  }, [])
  return items
}

/** Sidebar groups: each project in project order, then "No project" last. Empty groups are not shown. */
function groupByProject(
  list: ConversationSummary[],
  projects: ProjectOption[],
  filter: string,
): Array<{ key: string; label: string; items: ConversationSummary[] }> {
  const visible = list.filter((c) => {
    if (filter === "all") return true
    if (filter === "none") return !c.projectId
    return c.projectId === filter
  })
  const groups = new Map<string, { key: string; label: string; items: ConversationSummary[] }>()
  for (const c of visible) {
    const key = c.projectId ?? "none"
    if (!groups.has(key)) {
      groups.set(key, { key, label: c.projectId ? (c.projectName ?? "Project") : "No project", items: [] })
    }
    groups.get(key)!.items.push(c)
  }
  const order = projects.map((p) => p.id)
  const keys = [...groups.keys()]
    .filter((k) => k !== "none")
    .sort((a, b) => (order.indexOf(a) === -1 ? 1e9 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 1e9 : order.indexOf(b)))
  if (groups.has("none")) keys.push("none")
  return keys.map((k) => groups.get(k)!)
}

// The chief of staff is the default agent. The live roster lists the chief first, so no name or id is assumed.
function defaultAgent(agents: AgentDef[]): AgentDef {
  const base = agents[0] ?? AGENTS[0]
  return base.emoji ? { ...base, emoji: "" } : base
}

type FirstMessage = { conversationId: string; text: string; tinker?: string }

function HomeView({
  agents,
  integrations,
  catalog,
  prefill,
  explore,
  workspaceId,
  onFirstMessage,
  projects,
}: {
  agents: AgentDef[]
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  prefill: string | null
  explore: string | null
  workspaceId?: string
  onFirstMessage: (message: FirstMessage) => void
  projects: ProjectOption[]
}) {
  const router = useRouter()
  const [userName, setUserName] = useState("")
  const [recent, setRecent] = useState<ConversationSummary[]>([])
  const [agentId, setAgentId] = useState<string | null>(null)
  const [text, setText] = useState("")
  const tinkerEnabled = useTinkerEnabled()
  const createArtifact = useSearchParams().get("create")==="artifact"
  const [sketch, setSketch] = useState(createArtifact)
  const [sending, setSending] = useState(false)
  // The project for the chat being started. Null = "No project". Sent with the first message.
  const [projectId, setProjectId] = useState<string | null>(null)
  // Stored in sessionStorage ("dock:model") so the thread picks it up on navigation.
  const [model, setModelState] = useState<ModelRef>(null)

  useEffect(() => {
    setModelState(readStoredModel(catalog.defaultModel))
  }, [catalog.defaultModel])

  const canvasDraft = useSearchParams().get("canvas") === "1"
  const consumed = useRef<string | null>(null)
  useEffect(() => {
    if (explore !== null) {
      // Wait for the authenticated workspace and its Chief, not the fallback roster.
      if (!workspaceId || consumed.current === explore || (canvasDraft && !tinkerEnabled)) return
      consumed.current = explore
      const idea = consumeExploreDraft(workspaceId, explore)
      if (idea !== null) {
        setAgentId(null)
        setProjectId(null)
        setSketch(canvasDraft)
        setText(idea)
      }
      router.replace("/assistant")
    } else if (prefill) {
      setText(prefill)
      router.replace("/assistant")
    }
  }, [explore, workspaceId, prefill, router, canvasDraft, tinkerEnabled])

  function setModel(ref: ModelRef) {
    setModelState(ref)
    storeModel(ref)
  }

  useEffect(() => {
    fetch("/api/setup/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { userName?: string }) => d.userName && setUserName(d.userName))
      .catch(() => null)
    fetch("/api/conversations", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: ConversationSummary[]) => setRecent(Array.isArray(d) ? d.slice(0, 4) : []))
      .catch(() => null)
  }, [])

  const selected = agents.find((a) => a.id === agentId) ?? defaultAgent(agents)

  const start = useCallback(
    async (message: string) => {
      const trimmed = message.trim()
      if ((!sketch && !trimmed) || sending) return
      const intent = tinkerEnabled && selected.id === defaultAgent(agents).id ? tinkerIntent(trimmed) : null
      const canvas = sketch || !!intent
      setSending(true)
      try {
        const res = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: trimmed.slice(0, 60) || "Tinker", agent: selected.id, projectId }),
        })
        if (!res.ok) throw new Error("create failed")
        const conversation = (await res.json()) as { id: string }
        // Only an explicit Send hands text to the thread. Keep it out of browser history.
        onFirstMessage({ conversationId: conversation.id, text: intent?.action === "open" ? "" : trimmed, tinker: canvas ? selected.id : undefined })
        router.push(`/assistant?id=${encodeURIComponent(conversation.id)}`)
      } catch {
        setSending(false)
      }
    },
    [sketch, router, selected.id, sending, projectId, onFirstMessage, agents, tinkerEnabled],
  )

  return (
    <div className="flex min-h-[calc(100dvh-4rem)] flex-col items-center justify-center px-4 py-10 md:px-8">
      <div className="flex w-full max-w-[672px] flex-col items-center">
        <h1 className="text-center text-[29px] md:text-[35px] font-semibold tracking-[-0.035em]" style={ink}>
          {greetingFor(userName)}!
        </h1>
        <p className="mt-1 text-center text-[16px] tracking-[-0.01em]" style={{color:"var(--ink-2)"}}>
          {sketch ? "What would you like to build?" : "What’s next on your list?"}
        </p>

        <div className="mt-7 w-full">
          {tinkerEnabled && <div className="mb-4"><TinkerToggle open={sketch} change={setSketch}/></div>}
          <Composer
            value={text}
            onChange={setText}
            onSubmit={() => start(text)}
            tinker={sketch ? {home:true} : undefined}
            placeholder={sketch?"Describe an experiment…":"Ask anything…"}
            agents={agents}
            agent={selected}
            onAgentChange={(a) => setAgentId(a.id)}
            busy={sending}
            integrations={integrations}
            attachments={[]}
            onAttach={() => null}
            onRemoveAttachment={() => null}
            models={catalog.providers}
            model={model}
            onModelChange={setModel}
            projects={projects}
            projectId={projectId}
            onProjectChange={setProjectId}
          />
        </div>

        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {(sketch ? ["Make a project cost calculator", "Draw a kaleidoscope"] : SUGGESTIONS).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => sketch ? setText(s) : start(s)}
              className="rounded-full px-4 py-2 text-[13px] hover:bg-white/5"
              style={{ background: "var(--surface-1)", border: "1px solid var(--line)", color: "var(--ink-2)" }}
            >
              {s}
            </button>
          ))}
        </div>

        {recent.length > 0 && (
          <div className="mt-9 w-full">
            <p className="text-[12px] font-medium uppercase tracking-wide" style={dim}>
              Recent
            </p>
            <div className="mt-2 divide-y divide-[var(--line)]">
              {recent.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => router.push(`/assistant?id=${encodeURIComponent(c.id)}`)}
                  className="flex w-full items-center justify-between gap-4 py-3 text-left transition-colors hover:bg-[var(--surface-2)]"
                >
                  <span className="min-w-0 flex-1 truncate text-[14px]" style={{ color: "var(--ink-2)" }}>
                    {c.title}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-[12px]" style={dim}>
                    {c.projectName ? (
                      <>
                        <span className="max-w-[140px] truncate">{c.projectName}</span>
                        <span>·</span>
                      </>
                    ) : null}
                    <span>{resolveConversationAgentLabel(c.agent, agents)}</span>
                    <span>·</span>
                    <span>{relativeTime(c.updatedAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function ThreadView({
  agents,
  roster,
  integrations,
  catalog,
  conversationId,
  sketch, firstMessage,
  clearFirstMessage,
  projects,
}: {
  agents: AgentDef[]
  roster: AgentRecord[]
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  conversationId: string
  sketch?: FirstMessage
  firstMessage: string | null
  clearFirstMessage: () => void
  projects: ProjectOption[]
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const tinkerEnabled = useTinkerEnabled()
  const [tinker, setTinker] = useState(!!sketch || searchParams.has("build"))
  const [seed, setSeed] = useState(sketch)
  const pendingQuery = searchParams.get("q")
  const [pending, setPending] = useState<string | null>(pendingQuery)
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [agentId, setAgentId] = useState<string | null>(sketch?.tinker ?? null)
  // Sidebar filter: "all", "none" (No project) or a project id.
  const [filter, setFilter] = useState<string>("all")
  const [notice, setNotice] = useState<string | null>(null)
  const agent = agents.find((a) => a.id === agentId) ?? defaultAgent(agents)
  const chosen = useRef(seed?.tinker)
  const setAgent = useCallback((a: AgentDef) => {chosen.current = a.id; setAgentId(a.id)}, [])
  useEffect(()=>{if(detail && sketch)clearFirstMessage()},[detail,sketch,clearFirstMessage])
  const groups = useMemo(() => groupByProject(conversations, projects, filter), [conversations, projects, filter])
  const currentProjectId = detail?.projectId ?? null
  const projectEditable = detail ? detail.editable !== false : true

  const fetchConversations = useCallback(async () => {
    const res = await fetch("/api/conversations", { cache: "no-store" })
    const data = (await res.json()) as ConversationSummary[]
    setConversations(Array.isArray(data) ? data : [])
  }, [])

  const fetchDetail = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/conversations/${id}`, { cache: "no-store" })
      if (!res.ok) return
      const data = (await res.json()) as ConversationDetail
      setDetail(data)
      const match = agents.find((a) => a.id === (chosen.current || data.agent))
      if (match) setAgentId(match.id)
    },
    [agents],
  )

  // Attaches this chat to a project (or moves it; null = No project). Server checks the project is the user's.
  const changeProject = useCallback(
    async (next: string | null) => {
      setNotice(null)
      const res = await fetch(`/api/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: next }),
      })
      const data = (await res.json().catch(() => ({}))) as ConversationDetail & { error?: string }
      if (!res.ok) {
        setNotice(data.error ?? "Could not change the project.")
        return
      }
      setDetail(data)
      await fetchConversations()
    },
    [conversationId, fetchConversations],
  )

  useEffect(() => {
    fetchConversations().catch(() => null)
  }, [fetchConversations])

  useEffect(() => {
    fetchDetail(conversationId).catch(() => null)
  }, [conversationId, fetchDetail])

  useEffect(() => {
    if (pendingQuery) {
      const next = new URLSearchParams(searchParams.toString())
      next.delete("q")
      router.replace(`/assistant?${next.toString()}`)
    }
  }, [pendingQuery, router, searchParams])

  const initialMessages = useMemo(() => toInitialMessages(detail), [detail])

  return (
    <div data-tinkering={tinker || undefined} className="flex min-h-0 flex-1">
      <aside className={tinker ? "hidden" : "hidden w-56 shrink-0 flex-col p-3 lg:flex"} style={{ borderRight: "1px solid var(--line)" }}>
        <button
          type="button"
          onClick={() => router.push("/assistant")}
          className="mb-3 flex items-center gap-2 rounded-[10px] px-3 py-2 text-[13px] hover:bg-white/5"
          style={{ border: "1px solid var(--line)", color: "var(--ink-2)" }}
        >
          <Plus size={14} /> New chat
        </button>
        <select
          aria-label="Filter chats by project"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="mb-3 w-full rounded-[10px] px-3 py-2 text-[13px] outline-none"
          style={{ background: "var(--surface-0)", border: "1px solid var(--line)", color: "var(--ink-2)" }}
        >
          <option value="all">All chats</option>
          <option value="none">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {groups.map((group) => (
            <div key={group.key}>
              <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wide" style={dim}>
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => router.push(`/assistant?id=${encodeURIComponent(c.id)}`)}
                    className="w-full rounded-[10px] px-3 py-2 text-left hover:bg-white/5"
                    style={{ background: c.id === conversationId ? "var(--surface-2)" : "transparent" }}
                  >
                    <p className="truncate text-[13px]" style={{ color: "var(--ink-2)" }}>
                      {c.title}
                    </p>
                    <p className="text-[11px]" style={dim}>
                      {resolveConversationAgentLabel(c.agent, agents)} · {relativeTime(c.updatedAt)}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {conversations.length > 0 && groups.length === 0 && (
            <p className="px-3 text-[12px]" style={dim}>
              No chats in this project yet.
            </p>
          )}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div data-thread-header className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4 py-3">
          <h1 className="truncate text-[14px] font-medium" title={detail?.title} style={ink}>
            {detail?.title ?? "New chat"}
          </h1>
          {tinkerEnabled ? <TinkerToggle open={tinker} change={setTinker} /> : <span/>}
          <div className="flex items-center justify-end gap-1">
            <button type="button" aria-label="Refresh conversation" title="Refresh conversation"
              onClick={() => fetchDetail(conversationId).catch(() => null)}
              className="hidden size-8 place-items-center rounded-full hover:bg-[var(--surface-3)] md:grid" style={dim}>
              <RotateCcw size={14}/>
            </button>
            <button type="button" aria-label="Start new conversation" title="New conversation"
              onClick={()=>router.push("/assistant")}
              className="grid size-8 place-items-center rounded-full hover:bg-[var(--surface-3)]" style={ink}>
              <Plus size={17}/>
            </button>
          </div>
        </div>
        {notice && (
          <p className="px-6 pb-2 text-[12px]" style={{ color: "#f59e0b" }}>
            {notice}
          </p>
        )}
        <ChatThread tinkering={tinker} sketchDraft={seed?.text} onTinker={()=>setTinker(true)}
          autoTinker={tinkerEnabled && agent.id === defaultAgent(agents).id}
          onSketchConsumed={() => setSeed(undefined)}
          key={`${conversationId}-${agent.id}`}
          conversationId={conversationId}
          agent={agent}
          agents={agents}
          onAgentChange={setAgent}
          initialMessages={initialMessages}
          pendingMessage={firstMessage ?? pending}
          onPendingSent={() => {
            clearFirstMessage()
            setPending(null)
          }}
          integrations={integrations}
          catalog={catalog}
          onRefresh={async () => {
            await fetchConversations()
            await fetchDetail(conversationId)
          }}
          projects={projects}
          projectId={currentProjectId}
          onProjectChange={(id) => changeProject(id).catch(() => null)}
          projectEditable={projectEditable && Boolean(detail)}
        />
      </section>

      <aside className={tinker ? "hidden" : "hidden w-[280px] shrink-0 flex-col p-5 2xl:flex"} style={{ borderLeft: "1px solid var(--line)" }}>
        <p className="text-[12px] font-medium uppercase tracking-wide" style={dim}>
          Team
        </p>
        <div className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto">
          {roster.map((a, index) => (
            <button
              key={a.id}
              type="button"
              onClick={() => {
                const match = agents.find((x) => x.id === a.id)
                if (match) setAgent(match)
              }}
              className="w-full rounded-[10px] p-3 text-left transition-colors hover:bg-[var(--dock-selection)]"
              style={{ border: "1px solid var(--dock-line)" }}
            >
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border font-mono text-[10px] font-medium"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    borderColor: "var(--dock-line-2)",
                    color: "var(--dock-ink)",
                  }}
                >
                  {agentMonogram(a.name, index === 0)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium" style={{ color: "var(--dock-ink)" }}>
                    {a.name}
                  </p>
                  <p className="truncate text-[12px]" style={dim}>
                    {a.role}
                  </p>
                </div>
              </div>
              {a.tags && a.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {a.tags.slice(0, 3).map((t) => (
                    <span key={t} className="rounded-full px-2 py-0.5 text-[11px]" style={{ background: "var(--surface-2)", color: "var(--ink-2)" }}>
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </button>
          ))}
        </div>
      </aside>
    </div>
  )
}

function AssistantInner() {
  const searchParams = useSearchParams()
  const explore = searchParams.get("explore")
  const id = explore === null ? searchParams.get("id") : null
  const [firstMessage, setFirstMessage] = useState<FirstMessage | null>(null)
  const prefill = searchParams.get("prefill")
  const { agents, roster, workspaceId } = useAgents()
  const integrations = useIntegrations()
  const catalog = useModelCatalog()
  const projects = useProjects()
  return (
    <div className="p-2">
      <div
        className={`flex flex-col overflow-hidden rounded-[18px] ${id ? "h-[calc(100dvh-6.75rem-env(safe-area-inset-bottom))] md:h-[calc(100dvh-4rem)]" : "min-h-[calc(100vh-1rem)]"}`}
        style={{ background: "var(--surface-1)", border: "1px solid var(--line)" }}
      >
        {searchParams.has("missingBuild") && <p role="status" className="p-4 text-sm" style={dim}>The original canvas is unavailable. You can still preview this update in your <a className="underline" href="/inbox">Inbox</a>.</p>}
        {id ? (
          <ThreadView
            key={id}
            agents={agents}
            roster={roster}
            integrations={integrations}
            catalog={catalog}
            conversationId={id}
            sketch={firstMessage?.conversationId === id && firstMessage.tinker ? firstMessage : undefined}
            firstMessage={firstMessage?.conversationId === id && !firstMessage.tinker ? firstMessage.text : null}
            clearFirstMessage={() => setFirstMessage(null)}
            projects={projects}
          />
        ) : (
          <HomeView
            agents={agents}
            integrations={integrations}
            catalog={catalog}
            prefill={prefill}
            explore={explore}
            workspaceId={workspaceId}
            onFirstMessage={setFirstMessage}
            projects={projects}
          />
        )}
      </div>
    </div>
  )
}

export default function AssistantPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center" style={dim}>Loading…</div>}>
      <AssistantInner />
    </Suspense>
  )
}
