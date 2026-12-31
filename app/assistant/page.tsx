"use client"

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { draftKey, readDraft, saveDraft, type DraftScope } from "@/lib/device-draft"
import { consumeExploreDraft } from "@/lib/explore-draft"
import { useRouter, useSearchParams } from "next/navigation"
import styles from "./Chief.module.css"
import { ChromeIcon } from "@/components/WorkspaceChrome"
import { History, X, Compass, PenLine, Hammer, Users, Plus, RotateCcw } from "lucide-react"
import { CHIEF_RUNTIME_KEY, DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
import { Directory, HistorySlot } from "@/components/assistant/Station"
import { ChatThread } from "@/components/assistant/ChatThread"
import { offerTinkerBuild, tinkerIntent } from "@/components/assistant/tinker-intent"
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
  { icon: Compass, label: "Research", prompt: "Compare the alternatives to " },
  { icon: PenLine, label: "Write", prompt: "Help me draft a concise update about " },
  { icon: Hammer, label: "Build", prompt: "Help me scope a working prototype for " },
  { icon: Users, label: "Delegate", prompt: "Propose a task for the team to " },
]

const dim = { color: "var(--ink-3)" }
const ink = { color: "var(--ink)" }

interface WorkspaceAgents {
  projects?: ProjectOption[]
  mainGoal?: string
  workspaceId: string
  viewerId?: string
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

// The user's Chief of Staff comes first. It runs on its runtime key (runtimeAgent),
// so chat, model routing (AGENT_MODEL_VIC) and conversations keep using the existing path.
// File-based roster agents stay below it; a file agent with the same runtime key is hidden.
function useAgents() {
  const router = useRouter()
  const [fileRoster, setFileRoster] = useState<AgentRecord[]>([])
  const [workspace, setWorkspace] = useState<WorkspaceAgents | null>(null)
  const [identityFailed, setIdentityFailed] = useState(false)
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
        if (cancelled) return
        if (typeof ws?.viewerId !== "string" || !ws.viewerId.trim() ||
            typeof ws.workspaceId !== "string" || !ws.workspaceId.trim()) return setIdentityFailed(true)
        if (!ws.chief) {
          router.replace("/onboarding")
          return
        }
        if (typeof ws.chief.runtimeAgent !== "string" || !ws.chief.runtimeAgent.trim() ||
            typeof ws.chief.displayName !== "string" || !ws.chief.displayName.trim()) return setIdentityFailed(true)
        setWorkspace(ws)
      })
      .catch(() => { if (!cancelled) setIdentityFailed(true) })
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
  // Keep the picker and @ tags tied to the same viewer and Chief as the draft.
  const projects = useMemo<ProjectOption[]>(() => {
    if (!Array.isArray(workspace?.projects)) return []
    return workspace.projects.flatMap((p) =>
      typeof p?.id === "string" && p.id.trim() && typeof p.name === "string" && p.name.trim()
        ? [{ id: p.id, name: p.name, goal: typeof p.goal === "string" ? p.goal : undefined }]
        : [],
    )
  }, [workspace])
  return { agents, projects, identityFailed, goal: workspace?.mainGoal, workspaceId: workspace?.workspaceId, viewerId: workspace?.viewerId }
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

type FirstMessage = { conversationId: string; text: string; tinker?: string; clientId?: string }

function matchesScope(scope:DraftScope|undefined,viewerId:string|undefined,workspaceId:string|undefined,
  conversationId:string,projectId:string|null,agent:string):scope is DraftScope {
  return !!scope && scope.mode==="hosted" && !!viewerId && !!workspaceId &&
    scope.userId===viewerId && scope.workspaceId===workspaceId && scope.conversationId===conversationId &&
    scope.agent===agent && scope.projectId===projectId
}

function HomeView({
  agents,
  integrations,
  catalog,
  prefill,
  explore,
  goal,
  workspaceId, viewerId,
  onFirstMessage,
  projects,
}: {
  agents: AgentDef[]
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  prefill: string | null
  explore: string | null
  goal?: string
  workspaceId?: string
  viewerId?: string
  onFirstMessage: (message: FirstMessage) => void
  projects: ProjectOption[]
}) {
  const router = useRouter()
  const [query, search] = useState("")
  const [problem, report] = useState("")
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
  const [choice, setModelState] = useState<ModelRef>()
  const model = choice === undefined ? readStoredModel(catalog.defaultModel) : choice

  const canvasDraft = useSearchParams().get("canvas") === "1"
  const consumed = useRef<string | null>(null)
  useEffect(() => {
    // Consume the external handoff only after the mounted workspace settles.
    const handle = window.setTimeout(() => {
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
    }, 0)
    return () => window.clearTimeout(handle)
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
      .then((d: ConversationSummary[]) => {
        if (!Array.isArray(d)) throw new Error()
        setRecent(d)
      })
      .catch(() => report("History unavailable. Refresh to try again."))
  }, [])

  const selected = agents.find((a) => a.id === agentId) ?? defaultAgent(agents)

  // Incoming Explore/prefill text is ephemeral. It must not overwrite a
  // previously saved Home draft, even when the URL is cleaned up.
  const [incoming] = useState(explore !== null || !!prefill)
  const homeKey = !incoming && !sketch && workspaceId && viewerId
    ? draftKey({workspaceId,userId:viewerId,mode:"hosted",agent:selected.id,projectId,conversationId:"home"},"home") : ""
  const scopeKey = JSON.stringify([viewerId,workspaceId,selected.id,projectId,sketch,homeKey])
  const current = useRef<{key:string;revision?:string}>({key:""})
  const [hydrated,setHydrated] = useState("")
  const ready = !!viewerId && !!workspaceId && hydrated===scopeKey
  const [storage,setStorage] = useState("")
  // Invalidate a late create even on A → B → A or unmount. Mask the old
  // composer in the render that changes scope, before any effect runs.
  const generation = useRef(0)
  useLayoutEffect(()=>{
    const token=++generation.current
    const timer=window.setTimeout(()=>{
      if(token!==generation.current)return
      const saved=homeKey?readDraft(homeKey):null
      const switching=!!current.current.key && current.current.key!==scopeKey
      current.current={key:scopeKey,revision:saved?.revision}
      setStorage(saved===undefined?"Not saved on this device":saved?"Restored from this device":"")
      if(!incoming || switching)setText(saved?.text ?? "")
      setSending(false)
      setHydrated(scopeKey)
    },0)
    return ()=>{generation.current=token+1;window.clearTimeout(timer)}
  },[scopeKey,homeKey,incoming])
  function editHome(value:string){
    if(!ready || current.current.key!==scopeKey)return
    setText(value)
    if (!homeKey) return
    const result=saveDraft(homeKey,current.current.revision,value?{text:value}:null)
    current.current={key:scopeKey,revision:typeof result==="object"?result?.revision:current.current.revision}
    setStorage(result==="failed"?"Not saved on this device":result==="conflict"?"Newer edits in another tab. Copy this text before reloading.":result?"On this device":"")
  }
  const offerBuild = ready && !incoming && !sketch && tinkerEnabled &&
    selected.id === defaultAgent(agents).id && offerTinkerBuild(text)
  const start = useCallback(
    async (message: string, inTinker = false) => {
      if(!ready || current.current.key!==scopeKey)return
      const token=generation.current
      const submitted=current.current.revision
      const trimmed = message.trim()
      if ((!sketch && !trimmed) || sending) return
      const intent = tinkerEnabled && selected.id === defaultAgent(agents).id ? tinkerIntent(trimmed) : null
      const canvas = sketch || !!intent || (inTinker && offerBuild)
      report("")
      setSending(true)
      try {
        const res = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: trimmed.slice(0, 60) || "Tinker", agent: selected.id, projectId,
            ...(viewerId && workspaceId && {expectedViewer:{userId:viewerId,workspaceId}}) }),
        })
        if (!res.ok) throw new Error("create failed")
        const conversation = (await res.json()) as { id: string; draftScope?: DraftScope }
        if(token!==generation.current)return
        let clientId: string | undefined
        if(!canvas && selected.id===defaultAgent(agents).id && !trimmed.startsWith("@") && viewerId && workspaceId){
          const scope=conversation.draftScope
          if(!matchesScope(scope,viewerId,workspaceId,conversation.id,projectId,selected.id)){
            report("The conversation changed. Check the project before sending.")
            setSending(false)
            return
          }
          clientId=crypto.randomUUID()
          const pending=saveDraft(draftKey(scope,"pending"),undefined,{text:trimmed,clientId})
          if(pending==="conflict"){
            report("This conversation has an unresolved send. Open it from history before trying again.")
            setSending(false)
            return
          }
          if(pending && pending!=="failed" && homeKey && submitted){
            // CAS the submitted revision only. Equal text can be a newer edit.
            saveDraft(homeKey,submitted,null)
          }
        }
        // Only an explicit Send hands text to the thread. Keep it out of browser history.
        onFirstMessage({ conversationId: conversation.id, clientId, text: intent?.action === "open" ? "" : trimmed, tinker: canvas ? selected.id : undefined })
        router.push(`/assistant?id=${encodeURIComponent(conversation.id)}`)
      } catch {
        if(token!==generation.current)return
        report("Couldn’t confirm the conversation. Check history before starting another. Your draft is still here.")
        setSending(false)
      }
    },
    [ready,scopeKey,sketch, offerBuild, router, selected.id, sending, projectId, onFirstMessage, agents, tinkerEnabled, homeKey, viewerId, workspaceId],
  )

  return (
    <div className="flex min-h-0 flex-1">
    <div className={styles.start}>
      <div>
        <div className={styles.eyebrow}><Compass size={18}/>{selected.name} <span> / </span> {greetingFor(userName)}</div>
        <h1>{sketch ? "What should we build?" : "What’s on your mind?"}</h1>
        {goal && <details className={styles.focus}><summary>Company goal</summary><p>{goal}</p></details>}
        <div>
          {problem && <p role="alert">{problem}</p>}
          {tinkerEnabled && <div className="mb-4"><TinkerToggle open={sketch} change={setSketch}/></div>}
          {offerBuild && <button type="button" disabled={sending} onClick={()=>start(text,true)}
            className="mb-1 rounded-full px-3 py-1.5 text-sm text-[var(--ink-2)] hover:bg-[var(--surface-3)]">
            Build in Tinker ↗
          </button>}
          {ready ? <Composer key={scopeKey}
            value={text}
            onChange={editHome}
            onSubmit={() => start(text)}
            tinker={sketch ? {home:true} : undefined}
            placeholder={sketch?"Describe an experiment…":"Ask a question, draft an idea or plan work…"}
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
          /> : <p role="status">Loading draft…</p>}
          {ready && storage && <p className="mt-2 text-sm" role="status" style={dim}>{storage}</p>}
        </div>

        <div className={styles.starters}>
          {(sketch ? ["Make a project cost calculator", "Draw a kaleidoscope"].map(prompt => ({label:prompt, prompt, icon:Hammer})) : SUGGESTIONS).map(({label,prompt,icon:Icon}) => (
            <button key={label} type="button" disabled={sending || !ready}
              onClick={e => {
                editHome(text.trim() ? prompt + text : prompt)
                e.currentTarget.closest("div")?.parentElement?.querySelector("textarea")?.focus()
              }}><Icon size={15}/>{label}</button>
          ))}
        </div>
        {recent.length > 0 && (
          <div className={styles.recent}>
            <div className="flex items-center justify-between gap-2">
              <h2>Continue</h2>
              <input type="search" aria-label="Search conversations" placeholder="Search conversations" value={query} onChange={e=>search(e.target.value)}/>
            </div>
            <div className="mt-2 divide-y divide-[var(--line)]">
              {!recent.some(c=>matchesChat(c, query)) && <p role="status">No matching conversations.</p>}
              {recent.filter(c => matchesChat(c, query)).map((c) => (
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
                        <span className="max-w-[112px] truncate">{c.projectName}</span>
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
    <Directory goal={goal} projects={projects} select={id=>{
      setProjectId(id)
      document.querySelector<HTMLTextAreaElement>("main form textarea")?.focus()
    }}/>
    </div>
  )
}

function matchesChat(c: ConversationSummary, query: string) {
  return [c.title,c.projectName].some(value => value?.toLowerCase().includes(query.trim().toLowerCase()))
}

function ThreadView({
  goal,
  agents,
  integrations,
  catalog,
  conversationId,
  sketch, firstMessage, pendingClientId, viewerId, workspaceId,
  clearFirstMessage,
  projects,
}: {
  agents: AgentDef[]
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  conversationId: string
  goal?: string
  sketch?: FirstMessage
  firstMessage: string | null
  pendingClientId?: string
  viewerId?: string
  workspaceId?: string
  clearFirstMessage: () => void
  projects: ProjectOption[]
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const tinkerEnabled = useTinkerEnabled()
  const [tinker, setTinker] = useState(!!sketch || searchParams.has("build") || searchParams.get("draft")==="dinghy")
  const [seed, setSeed] = useState(sketch)
  const pendingQuery = searchParams.get("draft")==="dinghy" ? null : searchParams.get("q")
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
  const history = useRef<HTMLDialogElement>(null)
  const [query, search] = useState("")
  const [failed, setFailed] = useState(false)
  const groups = groupByProject(conversations.filter(c => matchesChat(c, query)), projects, filter)
  const currentProjectId = detail?.projectId ?? null
  const projectEditable = detail ? detail.editable !== false : true

  const [historyError, setHistoryError] = useState(false)
  const fetchConversations = useCallback(async () => {
    const res = await fetch("/api/conversations", { cache: "no-store" })
    if (!res.ok) throw new Error()
    const data = await res.json()
    if (!Array.isArray(data)) throw new Error()
    setHistoryError(false)
    setConversations(data)
  }, [setHistoryError])

  const request = useRef(0)
  const fetchDetail = useCallback(
    async (id: string) => {
      const ticket = ++request.current
      try {
        const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: "no-store" })
        if (!res.ok) throw new Error()
        const data = (await res.json()) as ConversationDetail
        if (data.id !== id || !Array.isArray(data.messages)) throw new Error()
        if (ticket !== request.current) return
        setFailed(false)
        setDetail(data)
        const match = agents.find(a => a.id === (chosen.current || data.agent))
        if (match) setAgentId(match.id)
      } catch {
        if (ticket !== request.current) return
        setFailed(true)
        setDetail(null)
      }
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
      request.current++
      setDetail(data)
      await fetchConversations().catch(()=>setHistoryError(true))
    },
    [conversationId, fetchConversations, setHistoryError],
  )

  useEffect(() => {
    void Promise.resolve().then(fetchConversations).catch(() => setHistoryError(true))
  }, [fetchConversations])

  useEffect(() => {
    void Promise.resolve().then(()=>fetchDetail(conversationId))
  }, [conversationId, fetchDetail])

  useEffect(() => {
    if (pendingQuery) {
      const next = new URLSearchParams(searchParams.toString())
      next.delete("q")
      router.replace(`/assistant?${next.toString()}`)
    }
  }, [pendingQuery, router, searchParams])

  const initialMessages = useMemo(() => toInitialMessages(detail), [detail])

  const draftScope = matchesScope(detail?.draftScope,viewerId,workspaceId,conversationId,currentProjectId,agent.id)
    ? detail.draftScope : undefined
  const library = (
    <>
        {historyError && <p role="alert">History unavailable. <button onClick={()=>fetchConversations().catch(()=>setHistoryError(true))}>Retry</button></p>}
        <input type="search" aria-label="Find a conversation" placeholder="Search conversations" value={query} onChange={e=>search(e.target.value)}/>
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
                    aria-current={c.id === conversationId ? "page" : undefined}
                    onClick={() => { history.current?.close(); router.push(`/assistant?id=${encodeURIComponent(c.id)}`) }}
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
              No matching conversations.
            </p>
          )}
        </div>
    </>
  )
  return (
    <div data-tinkering={tinker || undefined} className="flex min-h-0 flex-1">
      <HistorySlot>
        <div className={styles.historyHeading}>Conversations<button aria-label="Search history" onClick={()=>history.current?.showModal()}><History size={15}/></button></div>
        <div className={styles.historyList}>{library}</div>
      </HistorySlot>
      <aside hidden={tinker} className={styles.library}>
        <h2>Conversations</h2>
        {library}
      </aside>
      <dialog ref={history} className={styles.library} aria-label="Conversations"
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.close()
          }
        }}>
        <div className="flex items-center justify-between"><h2>Conversations</h2>
          <button aria-label="Close history" onClick={()=>history.current?.close()}><X size={18}/></button></div>
        {library}
      </dialog>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div data-thread-header className={styles.bar}>
          <button aria-label="Conversation history" className={tinker ? "" : "lg:hidden"} onClick={()=>history.current?.showModal()}><ChromeIcon name="history"/></button>
          <h1 className="min-w-0 flex-1 truncate" title={detail?.title} style={ink}>
            {detail?.projectName && <span className={styles.crumb}>{detail.projectName}　/　</span>}
            {detail?.title ?? (failed ? "Conversation unavailable" : "Opening…")}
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
        {!tinker && tinkerEnabled && draftScope && detail?.title==="Dinghy draft" && currentProjectId===null && !initialMessages.length &&
          <div className="px-6 py-2 text-sm"><button type="button" className="underline" onClick={()=>{
            setTinker(true)
            router.push("/assistant?id="+encodeURIComponent(conversationId)+"&draft=dinghy")
          }}>Open draft from Dinghy</button></div>}
        {notice && (
          <p className="px-6 pb-2 text-[12px]" style={{ color: "#f59e0b" }}>
            {notice}
          </p>
        )}
        {!detail || !viewerId || !workspaceId ? <div className="m-auto p-5" role="status">{failed ? <>Couldn’t load this chat. Check your workspace. <button className="underline" onClick={()=>fetchDetail(conversationId)}>Retry</button></> : "Loading conversation…"}</div> :
        <ChatThread goal={goal} tinkering={tinker} sketchDraft={seed?.text} onTinker={()=>setTinker(true)}
          autoTinker={tinkerEnabled && agent.id === defaultAgent(agents).id}
          onSketchConsumed={() => setSeed(undefined)}
          key={JSON.stringify([conversationId,viewerId,workspaceId,currentProjectId,agent.id,!!draftScope])}
          draftScope={draftScope}
          pendingClientId={pendingClientId}
          isChief={agent.id===defaultAgent(agents).id}
          conversationId={conversationId}
          agent={agent}
          agents={agents}
          onAgentChange={setAgent}
          initialMessages={initialMessages}
          pendingMessage={pendingClientId && !draftScope ? null : firstMessage ?? pending}
          onPendingSent={() => {
            clearFirstMessage()
            setPending(null)
          }}
          integrations={integrations}
          catalog={catalog}
          onRefresh={async () => {
            await Promise.all([fetchConversations().catch(()=>setHistoryError(true)), fetchDetail(conversationId)])
          }}
          projects={projects}
          projectId={currentProjectId}
          onProjectChange={(id) => changeProject(id).catch(() => setNotice("Couldn’t update this project. Refresh to check."))}
          projectEditable={projectEditable && Boolean(detail)}
        />}
      </section>
    </div>
  )
}

function AssistantInner() {
  const searchParams = useSearchParams()
  const explore = searchParams.get("explore")
  const id = explore === null ? searchParams.get("id") : null
  const [firstMessage, setFirstMessage] = useState<FirstMessage | null>(null)
  const prefill = searchParams.get("prefill")
  const { agents, projects, identityFailed, goal, workspaceId, viewerId } = useAgents()
  const integrations = useIntegrations()
  const catalog = useModelCatalog()
  return (
    <div data-ws-chief className={styles.desk}>
      <div className="flex min-h-0 flex-1 flex-col">
        {searchParams.has("missingBuild") && <p role="status" className="p-4 text-sm" style={dim}>The original canvas is unavailable. You can still preview this update in your <a className="underline" href="/inbox">Inbox</a>.</p>}
        {identityFailed ? <p role="alert" className="m-auto">Workspace unavailable. <button className="underline" onClick={()=>location.reload()}>Reload</button></p> :
        id ? (
          <ThreadView goal={goal} viewerId={viewerId} workspaceId={workspaceId}
            pendingClientId={firstMessage?.conversationId===id?firstMessage.clientId:undefined}
            key={id}
            agents={agents}
            integrations={integrations}
            catalog={catalog}
            conversationId={id}
            sketch={firstMessage?.conversationId === id && firstMessage.tinker ? firstMessage : undefined}
            firstMessage={firstMessage?.conversationId === id && !firstMessage.tinker ? firstMessage.text : null}
            clearFirstMessage={() => setFirstMessage(null)}
            projects={projects}
          />
        ) : !viewerId || !workspaceId ? <p className="m-auto" role="status">Loading workspace…</p> : (
          <HomeView key={JSON.stringify([workspaceId,viewerId])}
            agents={agents}
            integrations={integrations}
            catalog={catalog}
            prefill={prefill}
            explore={explore}
            goal={goal}
            workspaceId={workspaceId} viewerId={viewerId}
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
