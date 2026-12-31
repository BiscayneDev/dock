"use client"

import { memo, useMemo, useCallback, useEffect, useRef, useState } from "react"
import { useChat, type UIMessage } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { Copy, Check, RotateCcw, ChevronRight, FilePenLine } from "lucide-react"
import { agentLabel } from "@/lib/tasks"
import { getText, type AgentDef, type ProjectOption, type TeamSource } from "./shared"
import { TraceWaterfall } from "@/components/runs/TraceWaterfall"
import type { ConversationEvent, ConversationRun } from "@/lib/conversations"
import { fieldRevisionTargets, offerTinkerBuild, revisionTargets, tinkerIntent, type ReceiptJump } from "./tinker-intent"
import { Tinker } from "./Tinker"
import { Composer, type IntegrationStatus } from "./Composer"
import { readStoredModel, storeModel, type ModelCatalog, type ModelRef } from "./ModelPicker"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import { BriefCard, LedgerPanel, type BriefComposer } from "./BriefCard"
import type { ResearchReceipt } from "@/lib/chief-sources"
import { Prose } from "./Prose"
import { SourceReceipts } from "./SourceReceipts"
import { useDeviceDraft } from "./useDeviceDraft"
import { readDraft, saveDraft, stationKey, type DraftScope } from "@/lib/device-draft"
import { Station, useStation, type Sheet } from "./Station"
import { ApprovalCards } from "./ApprovalCard"
import { stripBriefBlocks, referencedBrief } from "@/lib/brief-text"
import { ArtifactReview } from "@/components/artifacts/ArtifactReview"
import type { SavedArtifact } from "@/lib/saved-artifact"
import styles from "./Station.module.css"
import { InlineHtmlPreview } from "@/components/artifacts/InlineHtmlPreview"
import { extractHtmlPreviewsFromMarkdown } from "@/lib/html-preview-pure"

export interface Attachment {
  name: string
  size: number
  content: string
}

const MAX_ATTACHMENT_BYTES = 200 * 1024

type RunPayload = { run: ConversationRun; events: ConversationEvent[] }

// Lazy: fetches the run once on first expand and keeps it in component state.
function RunTrace({ conversationId, runId }: { conversationId: string; runId: string }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<RunPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [attempt, retry] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open || data) return
    let cancelled = false
    async function load() {
      await Promise.resolve()
      if (cancelled) return
      setLoading(true)
      setFailed(false)
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(conversationId)}/${encodeURIComponent(runId)}`, {
          cache: "no-store",
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const payload = (await res.json()) as RunPayload
        if (!cancelled) setData(payload)
      } catch {
        if (!cancelled) setFailed(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [open, data, conversationId, runId, attempt])

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-fit items-center gap-1 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
        style={{ color: "var(--ink-3)" }}
      >
        <ChevronRight size={12} className={open ? "rotate-90 transition-transform" : "transition-transform"} /> Trace
      </button>
      {open && loading && (
        <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
          Loading trace…
        </p>
      )}
      {open && failed && (
        <p className="text-[12px]" style={{ color: "#f59e0b" }}>
          Trace unavailable: the run could not be loaded.{" "}
          <button type="button" className="underline" onClick={() => retry(n=>n+1)}>
            Retry
          </button>
        </p>
      )}
      {open && data && <TraceWaterfall run={data.run} events={data.events} />}
    </div>
  )
}

// Composer edits and unrelated stream updates must not reparse completed answers.
const AnswerBody = memo(function AnswerBody({ visible, onRefine, research }: {
  research?: ResearchReceipt
  visible: string
  onRefine?: (draft: string) => void
}) {
  const { cleanedMarkdown: prose, previews } = extractHtmlPreviewsFromMarkdown(visible)
  return (
    <>
      {prose && <Prose text={prose} research={research}/>}
      {previews.map((preview) => (
        <InlineHtmlPreview
          key={preview.id}
          id={preview.id}
          title={preview.title}
          html={preview.html}
          onRefine={onRefine}
          externalEmbedUrl={preview.dinghyPageUrl ?? null}
        />
      ))}
    </>
  )
})

function AnswerMessage({
  research, answerId, saved, sources, historyShortened,
  review,
  edit,
  onRefine,
  text,
  agent,
  isLast,
  onRegenerate,
  conversationId,
  runId,
  briefId,
  resultStatus,
  briefIds, briefComposer,
  toolsUsed,
  kind,
  onSettled,
  onMakeTask,
}: {
  research?: ResearchReceipt
  answerId: string
  sources?: TeamSource[]
  historyShortened?: boolean
  saved?: SavedArtifact
  review?: (version?: number) => void
  edit?:()=>void
  onRefine?: (draft: string) => void
  text: string
  agent: AgentDef
  isLast: boolean
  onRegenerate?: () => void
  conversationId: string
  runId?: string
  briefId?: string
  resultStatus?: string
  briefIds?: string[]
  briefComposer?: BriefComposer
  toolsUsed?: string[]
  kind?: string
  onSettled?: () => void
  onMakeTask?: (text: string) => void
}) {
  const [copyLabel, setCopyLabel] = useState("Copy")
  const visible = stripBriefBlocks(text)
  return (
    <div className="flex flex-col gap-2" id={answerId ? "turn-"+answerId : undefined}
      tabIndex={kind === "result" || kind === "swarm_synthesis" ? -1 : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <p data-speaker>{agent.name}</p>
        {kind === "result" && <span className="text-sm">
          {resultStatus === "failed" ? "Failed" : resultStatus === "cancelled" ? "Cancelled" :
            !resultStatus && !saved && text.length >= 2000 ? "Result excerpt" : "Result"}
        </span>}
        {briefId && <a className="text-sm text-[var(--dock-ready)] underline" href={"/work?brief="+briefId}>Inspect in Work</a>}
        {!!sources?.length && <details className="text-sm text-[var(--ink-3)]">
          <summary data-team-context className="cursor-pointer">Team context ({sources.length})</summary>
          <ul className="mt-1">
            {sources.map(({ id, agent, synthesis }) => (
              <li key={id}>
                <button type="button" className="py-1 underline underline-offset-4" onClick={() => {
                  const source = document.getElementById("turn-"+id)
                  source?.focus({ preventScroll: true })
                  source?.scrollIntoView({ block: "center" })
                }}>{synthesis ? "Team summary" : agentLabel(agent) + " result"}</button>
              </li>
            ))}
          </ul>
        </details>}
        {!!toolsUsed?.length && <details className="text-xs text-[var(--ink-3)]">
          <summary className="cursor-pointer">{toolsUsed.length} {toolsUsed.length===1?"tool":"tools"}</summary>
          {toolsUsed.map((name,i)=><p key={i} className="py-1">{name.replaceAll("_"," ")}</p>)}
        </details>}
      </div>
      {historyShortened && <p className="text-sm text-[var(--ink-3)]">Chief saw excerpts of long messages in this reply’s context.</p>}
      {saved && <div className={styles.saved}>
        <button type="button" onClick={() => review?.()} disabled={!review}>
          <FilePenLine size={18} aria-hidden/>
          <span><strong>{saved.title}</strong><small>Saved artifact · v{saved.version}</small></span>
          Review latest <ChevronRight size={16} aria-hidden/>
        </button>
        <button type="button" onClick={() => review?.(saved.version)} disabled={!review}
          title={`Read the saved version of ${saved.title}`}>Open v{saved.version}</button>
      </div>}
      <AnswerBody visible={visible} onRefine={onRefine} research={research?.answerId===answerId?research:undefined} />
      <SourceReceipts receipt={research} answerId={answerId} />
      {briefIds?.map((id) => (
        <BriefCard key={id} briefId={id} composer={briefComposer} onSettled={onSettled} />
      ))}
      <div className="flex flex-wrap items-center gap-1 pt-1">
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(visible)
              setCopyLabel("Copied")
            } catch { setCopyLabel("Copy failed") }
            setTimeout(() => setCopyLabel("Copy"), 2000)
          }}
          className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
          style={{ color: "var(--ink-3)" }}
        >
          {copyLabel==="Copied" ? <Check size={12} /> : <Copy size={12} />} {copyLabel}
        </button>
        {edit && <button className="px-2 text-xs font-medium text-[var(--dock-ready)]" onClick={edit}>Edit draft</button>}
        {!saved && !edit && visible && <button className="px-2 text-xs text-[var(--ink-3)]" title="Download as Markdown" onClick={()=>{
          const url = URL.createObjectURL(new Blob([visible], {type:"text/markdown"}))
          const link = document.createElement("a")
          link.download = "dock-response.md"
          link.href = url
          link.click()
          setTimeout(()=>URL.revokeObjectURL(url), 1000)
        }}>Save .md</button>}
        {onMakeTask && visible && (
          <button
            type="button"
            onClick={() => onMakeTask(visible)}
            className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
            style={{ color: "var(--ink-3)" }}
          >
            Propose task
          </button>
        )}
        {isLast && onRegenerate && (
          <button
            type="button"
            onClick={onRegenerate}
            className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
            style={{ color: "var(--ink-3)" }}
          >
            <RotateCcw size={12} /> Regenerate
          </button>
        )}
      </div>
      {runId && kind !== "result" && <RunTrace conversationId={conversationId} runId={runId} />}
    </div>
  )
}

const sentInitialPrompts = new Set<string>()

export function ChatThread({
  goal,
  tinkering = false, sketchDraft, onTinker, autoTinker, onSketchConsumed,
  conversationId,
  agent,
  agents,
  onAgentChange,
  initialMessages,
  onRefresh,
  pendingMessage, pendingClientId, draftScope, isChief,
  onPendingSent,
  integrations,
  catalog,
  projects,
  projectId,
  onProjectChange,
  projectEditable,
}: {
  goal?:string
  tinkering?: boolean
  sketchDraft?: string
  autoTinker?: boolean
  onSketchConsumed?: () => void
  onTinker?: () => void
  conversationId: string
  agent: AgentDef
  agents: AgentDef[]
  onAgentChange: (agent: AgentDef) => void
  initialMessages: UIMessage[]
  onRefresh: () => Promise<void>
  pendingMessage?: string | null
  pendingClientId?: string
  draftScope?: DraftScope
  isChief?: boolean
  onPendingSent?: () => void
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  projects?: ProjectOption[]
  projectId?: string | null
  onProjectChange?: (projectId: string | null) => void
  projectEditable?: boolean
}) {
  const scope = draftScope && draftScope.agent === agent.id && draftScope.conversationId === conversationId &&
    draftScope.projectId === (projectId ?? null) && draftScope.mode === "hosted" ? draftScope : undefined
  const local = useDeviceDraft(scope,initialMessages)
  const [canvasInput, setCanvasInput] = useState(initialMessages.length ? "" : sketchDraft ?? "")
  const input = tinkering ? canvasInput : local.text
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const chatInput = useRef(local.text)
  const {edit:changeText,reattach:needsReattach}=local
  const edit = useCallback((text:string, needsFiles=attachments.length>0 || needsReattach)=>{
    chatInput.current=text
    changeText(text,needsFiles)
  }, [changeText, needsReattach, attachments])
  const setInput = tinkering ? setCanvasInput : edit
  const [requested, setRequested] = useState(initialMessages.length ? undefined : sketchDraft || undefined)
  const [canvasTarget,setCanvasTarget] = useState<"new"|string[]|undefined>(requested ? "new" : undefined)
  const [jump,setJump] = useState<{id:string; receipt?:ReceiptJump}>()
  const [confirmedReceipt,setConfirmedReceipt] = useState<ReceiptJump>()
  const log = useRef<HTMLDivElement>(null)
  const scrollThread = useCallback(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight},[])
  const composer = useRef<HTMLDivElement>(null)
  const refine = useCallback((draft: string) => {
    edit([chatInput.current,draft].filter(Boolean).join("\n\n"))
    composer.current?.querySelector("textarea")?.focus()
  }, [edit])
  const [attachError, setAttachError] = useState<string | null>(null)
  // Effective model: null = Auto (no `model` field is sent).
  const [choice, setModelState] = useState<ModelRef>()
  const model = choice === undefined ? readStoredModel(catalog.defaultModel) : choice
  // Background mode: the message is queued as a cloud run instead of streamed here. Off by default.
  const [queueing, setQueueing] = useState(false)
  const [background, setBackground] = useState(false)
  const [runTarget, setRunTarget] = useState<"cloud" | "home">("cloud")
  const [queuedNote, setQueuedNote] = useState<string | null>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  const draft = useRef<{text:string; files:Attachment[]}>({text:"", files:[]})
  const [keyedSend,setKeyedSend] = useState(false)
  const [review, setReview] = useState<{id:string; version?:number}>()
  const [finished, setFinished] = useState(0)
  const { messages, sendMessage, status, error, clearError, setMessages, regenerate, stop } = useChat({
    id: `chat-${conversationId}-${agent.id}`,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: "/api/chat/stream",
      body: { conversationId, agent: agent.id },
    }),
    onFinish: () => {
      // A lost stream acknowledgement can follow a committed proposal. Fetch
      // canonical turns and decision state even when the message count is unchanged.
      setFinished(n => n + 1)
      void onRefresh().catch(() => null)
    },
  })

  useEffect(() => {
    setMessages(initialMessages)
  }, [initialMessages, setMessages])

  function setModel(ref: ModelRef) {
    setModelState(ref)
    storeModel(ref)
  }

  // A message typed on the assistant home is sent once the thread mounts and
  // the catalog has settled, so the default model is known before sending.
  useEffect(() => {
    if (!pendingMessage || !catalog.loaded || (pendingClientId && (!scope || !isChief))) return
    const dedupeKey = `${conversationId}:${pendingClientId ?? pendingMessage}`
    if (sentInitialPrompts.has(dedupeKey)) return
    sentInitialPrompts.add(dedupeKey)
    onPendingSent?.()
    const chosen = readStoredModel(catalog.defaultModel)
    draft.current = {text:pendingMessage, files:[]}
    if (pendingClientId && scope && isChief) {
      if (local.remember(pendingMessage,pendingClientId,false)) sendKeyed(pendingMessage,pendingClientId,chosen)
    } else if (!pendingClientId) {
      sendMessage({ text: pendingMessage }, chosen ? { body: { model: chosen } } : undefined).catch(() => null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMessage, pendingClientId, catalog.loaded, conversationId, scope, isChief])

  const busy = status === "submitted" || status === "streaming"

  useEffect(()=>{
    if (follow.current) scrollThread()
  }, [messages, status, scrollThread])

  useEffect(()=>{
    const content = log.current?.firstElementChild
    if (!content) return
    const observer = new ResizeObserver(()=>{if(follow.current)scrollThread()})
    observer.observe(content)
    return ()=>observer.disconnect()
  }, [scrollThread,tinkering])

  async function attach(files: FileList) {
    setAttachError(null)
    const next: Attachment[] = []
    for (const file of Array.from(files)) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setAttachError(`${file.name} is over 200 KB and was skipped.`)
        continue
      }
      next.push({ name: file.name, size: file.size, content: await file.text() })
    }
    if (next.length) edit(chatInput.current,true)
    setAttachments((prev) => [...prev, ...next])
  }

  async function queueBackground(prompt: string, chosen: ModelRef, target: "cloud" | "home") {
    setQueuedNote(null)
    setQueueing(true)
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          agent: agent.id,
          budget_cents: 100,
          target,
          conversation_id: conversationId,
          ...(chosen ? { model: chosen } : {}),
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      const ok =
        target === "home"
          ? "Queued for your laptop. It runs when dock-node is online; nothing runs in the cloud instead."
          : "Queued for the cloud worker. Follow it in Tasks."
      if (!res.ok) restoreDraft()
      setQueuedNote(res.ok ? ok : (data.error ?? "Could not queue the run"))
    } catch {
      restoreDraft()
      setQueuedNote("Could not queue the run")
    } finally {
      setQueueing(false)
    }
  }

  function restoreDraft() {
    const {text,files} = draft.current
    draft.current={text:"",files:[]}
    if(text && text!==chatInput.current) edit([text,chatInput.current].filter(Boolean).join("\n"),!!files.length || local.reattach)
    setAttachments(current=>[...files,...current])
    clearError()
    composer.current?.querySelector("textarea")?.focus()
  }

  function sendKeyed(text:string,id:string,chosen:ModelRef) {
    setKeyedSend(true)
    clearError()
    setMessages(current=>current.filter(message=>message.id!==id))
    void sendMessage({ id, role:"user", parts:[{type:"text",text}] },
      { body:{ expectedChiefScope:scope, ...(chosen ? {model:chosen} : {}) } }).catch(()=>null)
  }

  const referenceDraft = !tinkering && isChief ? referencedBrief(input) : undefined
  const referenceNotice = referenceDraft === null ? "Complete your request below before sending."
    : referenceDraft && background ? "Switch to chat to send this brief reference." : undefined

  const canHandoff = !tinkering && !!onTinker && autoTinker && scope && !background &&
    !busy && !queueing && !attachments.length && !local.reattach && !local.sending && !referenceNotice
  const visibleTailId = messages.at(-1)?.id
  function revisionDraft(text:string, offerOnly=false) {
    const opened = jump?.receipt === confirmedReceipt ? confirmedReceipt : undefined
    const fields = fieldRevisionTargets(text,initialMessages,visibleTailId,opened,offerOnly)
    return fields.length ? fields : revisionTargets(text,initialMessages,offerOnly)
  }
  const offerRevision = canHandoff ? revisionDraft(input,true) : []
  function handoff(prompt:string, targets?:string[]) {
    if (!tinkering && canvasInput && canvasInput !== prompt && !window.confirm("Replace your unsent Tinker draft?")) return
    if(!tinkering) edit("",false)
    setJump(undefined)
    setCanvasInput(prompt)
    setCanvasTarget(targets ?? "new")
    setRequested(targets ? undefined : prompt)
    onTinker?.()
  }

  function submit(sendToCanvas?: () => void) {
    const text = input.trim()
    if ((!text && attachments.length === 0) || busy || queueing || referenceNotice) return
    if (!tinkering && (local.sending || (local.reattach && !attachments.length))) return
    if (onTinker && (sendToCanvas || (autoTinker && !background && !attachments.length))) {
      if (canHandoff) {
        const targets = revisionDraft(text)
        if (targets.length) return handoff(text,targets)
      }
      const intent = tinkerIntent(text, messages.slice(-20).map(message => ({
        role: message.role,
        text: message.role === "user" ? getText(message) : "",
        experiment: (message.metadata as { experiment?: string } | undefined)?.experiment,
      })))
      // The canvas already handles normal build and revision prompts. Resolve
      // navigation requests here too so they never become a literal build.
      if (canvasTarget && sendToCanvas && intent?.action!=="open") {
        // An old navigation request must not silently submit a fresh build.
        if (intent?.action==="create" && intent.prompt!==text) return
        return sendToCanvas()
      }
      if (intent && (!sendToCanvas || intent.action === "open" || intent.prompt !== text)) {
        if (intent.action === "create") {
          return handoff(intent.prompt)
        } else {
          if (!tinkering) edit("",false)
          if (!canvasTarget) setCanvasInput("")
          if (intent.experiment) setJump({ id: intent.experiment })
        }
        onTinker()
        return
      }
    }
    if (sendToCanvas) return sendToCanvas()
    const body = attachments.map((a) => `\n\n--- Attached: ${a.name} ---\n${a.content}`).join("")
    follow.current = true
    draft.current = {text, files:attachments}
    const keyed = scope && isChief && !background && !/^@/.test(text) ? crypto.randomUUID() : undefined
    if (keyed && !local.remember(text,keyed,!!attachments.length)) return
    edit("",false)
    setAttachments([])
    const full = `${text || "Here are the attached files."}${body}`
    if (background) {
      queueBackground(full, model, runTarget).catch(() => null)
      return
    }
    if (keyed) return sendKeyed(full,keyed,model)
    setKeyedSend(false)
    sendMessage({ text: full }, model ? { body: { model } } : undefined).catch(() => null)
  }

  const lastAssistantIndex = messages.map((m) => m.role).lastIndexOf("assistant")

  // "Make this a task": the chief turns the selected message into a task proposal. The owner still approves it.
  const makeTask = projectId
    ? (text: string) => {
        if (busy) return
        const request = `Make this a task for the team:\n\n${text}`
        // makeTask tells the server to send the whole thread so the chief can decide the task from it.
        draft.current = {text:"", files:[]}
        setKeyedSend(false)
        sendMessage({ text: request }, { body: { makeTask: true, ...(model ? { model } : {}) } }).catch(() => null)
      }
    : undefined

  const desktop = useStation()
  const side = desktop && !tinkering
  const canEdit = useStation(890) && !tinkering
  const pending = !busy && messages.at(-1)?.role === "user" &&
    (!keyedSend || messages.at(-1)?.id===initialMessages.at(-1)?.id) ? messages.at(-1) : undefined
  const last = messages.at(-1)
  const confirmed = last?.role === "assistant" && last.id === initialMessages.at(-1)?.id &&
    !!(last.metadata as {briefIds?:string[]})?.briefIds?.length
  const refreshKey = messages.length + finished
  const [sheet,setSheet] = useState<Sheet|null>(null)
  const openTicket=useRef(0)
  async function openDraft(sourceId:string,source:string) {
    if(sheet?.sourceId===sourceId && sheet.source===source) {
      setSheet({...sheet,reading:false})
      return
    }
    const kept=sheet?.status==="saved" || sheet?.status==="restored"
    if(sheet && !kept && sheet.source!==sheet.text && !window.confirm("Replace your edited draft?"))return
    const ticket=++openTicket.current
    const original={sourceId,source,text:source}
    if(!scope || !initialMessages.some(m=>m.id===sourceId && m.role==="assistant")) {
      setSheet(original)
      return
    }
    const key=await stationKey(scope,sourceId,source).catch(()=>"")
    if(ticket!==openTicket.current)return
    const copy=readDraft(key)
    setSheet({...original,key,text:copy?.text??source,revision:copy?.revision,
      status:copy?"restored":copy===undefined?"failed":undefined})
  }
  function update(next:Sheet|null) {
    openTicket.current++
    if(!next?.key || next.text===sheet?.text)return setSheet(next)
    const result=saveDraft(next.key,next.revision,next.text===next.source?null:{text:next.text})
    if(typeof result==="string")setSheet({...next,status:result})
    else setSheet({...next,revision:result?.revision,status:result?"saved":undefined})
  }
  const sources = useMemo(()=>{
    const result=new Map<string,string>()
    if(canEdit) for (const m of messages) {
      if(m.role==="assistant" && !(busy && m===messages.at(-1))) {
        result.set(m.id,extractHtmlPreviewsFromMarkdown(stripBriefBlocks(getText(m))).cleanedMarkdown.trim())
      }
    }
    return result
  }, [canEdit,messages,busy])
  const answers = new Map<string,{title:string;open:()=>void}>()
  const [selectedJob, selectJob] = useState<string>()
  const briefs = new Set<string>()
  const results = new Map<string,{ runId:string; label:string; open:()=>void }>()
  for (const m of messages) {
    if (m.role !== "assistant" || m === messages.at(-1) && busy) continue
    const meta = m.metadata as {briefIds?:string[];kind?:string;saved?:SavedArtifact;briefId?:string;runId?:string;status?:string}|undefined
    for (const id of meta?.briefIds ?? []) if (readDeepLinkId(id)) briefs.add(id)
    if(!canEdit || meta?.kind==="tinker")continue
    const saved = meta?.saved
    if (saved && side) {
      answers.set(saved.id, { title: saved.title + " · v" + saved.version, open: () => setReview({id:saved.id,version:saved.version}) })
    }
    const source=sources.get(m.id)
    if (meta?.kind === "result" && meta.briefId && meta.runId && (!meta.status || meta.status === "succeeded")) {
      if (saved) results.set(meta.briefId, { runId:meta.runId, label:"Open v"+saved.version,
        open:()=>setReview({id:saved.id,version:saved.version}) })
      else if (source) results.set(meta.briefId, { runId:meta.runId, label:"Edit result", open:()=>void openDraft(m.id,source) })
    }
    if(source && !saved && !meta?.briefIds?.length) answers.set(m.id,{
      title:source.replace(/[*#]/g,"").split("\n")[0],open:()=>void openDraft(m.id,source),
    })
  }
  const jobs = [...briefs].reverse()
  const activeJob = selectedJob && briefs.has(selectedJob) ? selectedJob : jobs[0]
  const uncertain = local.sending
  const briefComposer: BriefComposer | undefined = isChief && scope && !tinkering ? {
    conversationId, projectId:projectId ?? null,
    blocked: busy || queueing || uncertain ? "Finish the current message first."
      : background ? "Switch to chat to draft a follow-up."
      : input || attachments.length || local.reattach ? "Your composer already has a draft. Finish it first."
      : undefined,
    draft: text => {
      if (!chatInput.current) refine(text)
    },
  } : undefined
  return (
    <div data-station-body className="flex min-h-0 flex-1">
    {review && <ArtifactReview id={review.id} pinnedVersion={review.version}
      onClose={() => {setReview(undefined); if (review.version === undefined) void onRefresh().catch(() => null)}}
      onSaved={() => {void onRefresh().catch(() => null)}} />}
    <Tinker canDraftFix={!local.text && !attachments.length && !local.reattach && !uncertain && !queueing && !background && !pendingMessage} identity={scope} canvasTarget={canvasTarget} setCanvasTarget={setCanvasTarget} requested={requested} catalogReady={catalog.loaded}
      onConsume={() => { setRequested(undefined); onSketchConsumed?.() }}
      model={model} open={tinkering} conversationId={conversationId} agent={agent}
      composer={canvas => (
      <div ref={composer} className={tinkering ? "px-2 pt-2 pb-1" : "mx-auto w-full max-w-[740px] px-3 pb-5 pt-2 md:px-6"}>
        {referenceNotice && <div role="status" className="mb-1 text-xs text-[var(--ink-2)]">{referenceNotice}</div>}
        {!tinkering && local.notice && <div role="status" className="mb-1 text-xs text-[var(--ink-2)]">{local.notice}</div>}
        {!tinkering && local.reattach && !attachments.length && <p className="mb-1 text-sm">
          Files weren’t saved. Reattach them or{" "}
          <button type="button" className="underline" onClick={()=>edit(input,false)}>continue without files</button>.
        </p>}
        {!tinkering && uncertain ? !busy && <div role="status" className="mb-2 text-sm">
          {!local.checked ? "Checking delivery…" : <>
            <p className="truncate">Delivery unconfirmed · {uncertain.text || "Attached files"}</p>
            {uncertain.reattach ? <span>Files weren’t saved. Check history first. Sending again creates a new request and may duplicate work. </span>
              : isChief && scope && uncertain.clientId && <button type="button" className="underline mr-3"
                onClick={()=>{
                  if (local.isCurrent(uncertain) && uncertain.clientId) sendKeyed(uncertain.text,uncertain.clientId,model)
                }}>Retry same message</button>}
            {uncertain.reattach && <button type="button" className="underline mr-3" onClick={()=>{
              if(!local.isCurrent(uncertain))return
              if(!window.confirm("Check history first. Restoring starts a new draft. Sending it may duplicate the original request. Continue?"))return
              if(input && input!==uncertain.text && !window.confirm("Replace the current draft with this message?"))return
              edit(uncertain.text,uncertain.reattach || !!attachments.length)
              local.forget(uncertain)
              clearError()
              composer.current?.querySelector("textarea")?.focus()
            }}>Restore as new draft</button>}
            <button type="button" className="underline" onClick={()=>{
              if(!window.confirm("Check history first. Dismissing loses the retry key. Sending again may duplicate the original request."))return
              local.forget(uncertain)
              clearError()
            }}>Dismiss</button>
          </>}
        </div> : pending && !tinkering ? <p role="status" className="text-sm mb-2">
          No saved reply yet.{" "}
          <button type="button" className="underline" onClick={() => {
            setKeyedSend(false)
            clearError()
            void regenerate({ messageId: pending.id, body: model ? {model} : undefined }).catch(() => null)
          }}>Retry this request</button>
        </p> : error && !confirmed && !keyedSend && <p role="alert">Response interrupted. Check the chat before resending.{" "}
          <button className="underline" onClick={restoreDraft}>{draft.current.text || draft.current.files.length ? "Restore draft" : "Dismiss"}</button></p>}
        {away && !tinkering && <button className="block mx-auto text-xs pb-2" onClick={()=>{follow.current=true;scrollThread();setAway(false)}}>Latest ↓</button>}
        {!tinkering && attachError && (
          <p className="mb-2 text-[12px]" style={{ color: "#f59e0b" }}>
            {attachError}
          </p>
        )}
        {canHandoff && (offerRevision.length>0 || offerTinkerBuild(input)) && <button type="button"
          onClick={()=>handoff(input.trim(),offerRevision.length?offerRevision:undefined)}
          className="mb-1 rounded-full px-3 py-1.5 text-sm text-[var(--ink-2)] hover:bg-[var(--surface-3)]">
          {offerRevision.length ? "Revise" : "Build"} in Tinker ↗
        </button>}
        <Composer
          value={input}
          onChange={setInput}
          sendBlocked={!tinkering && (!!referenceNotice || !!uncertain || (local.reattach && !attachments.length))}
          onSubmit={() => submit(canvas?.send)}
          tinker={canvas}
          onStop={canvas ? canvas.stop : busy ? stop : undefined}
          placeholder={canvas?.selection ? "What should change?" : canvas ? "Describe what you want to build…" : `Message ${agent.name}…`}
          agents={agents}
          agent={agent}
          onAgentChange={next=>{if(!busy && !queueing) onAgentChange(next)}}
          busy={busy || queueing || Boolean(canvas?.busy)}
          integrations={integrations}
          attachments={attachments}
          onAttach={(files) => attach(files).catch(() => null)}
          onRemoveAttachment={(i) => {
            const remaining=attachments.filter((_, idx) => idx !== i)
            setAttachments(remaining)
            edit(chatInput.current,remaining.length>0)
          }}
          showQuickActions
          models={catalog.providers}
          model={model}
          onModelChange={setModel}
          projects={projects}
          projectId={projectId}
          onProjectChange={onProjectChange}
          projectEditable={projectEditable && !sheet}
          background={background}
          onBackgroundChange={(value) => {
            setBackground(value)
            setQueuedNote(null)
          }}
          runTarget={runTarget}
          onRunTargetChange={(value) => {
            setRunTarget(value)
            setQueuedNote(null)
          }}
        />
        {!tinkering && queuedNote && (
          <p className="px-3 pt-1 text-[12px]" style={{ color: "var(--ink-3)" }} role="status">
            {queuedNote}
          </p>
        )}
      </div>
      )}
      jump={jump} onFocusedReceipt={setConfirmedReceipt} input={canvasInput} setInput={setCanvasInput} busy={busy} messages={messages} refresh={onRefresh} scroll={scrollThread}>
      <div data-conversation ref={log} onScroll={e=>{
        const el=e.currentTarget
        follow.current = el.scrollHeight-el.clientHeight-el.scrollTop < 64
        setAway(!follow.current)
      }} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-4 py-6 md:px-6">
          {messages.length === 0 && (
            <p className="pt-16 text-center text-[14px]" style={{ color: "var(--ink-3)" }}>
              Start a conversation with {agent.name}.
            </p>
          )}
          {messages.map((message, index) => {
            if (message.role === "user") {
              return (
                <div key={message.id} className="flex justify-end">
                  <div
                    className="max-w-[90%] [overflow-wrap:anywhere] rounded-[18px] px-4 py-2.5 text-[15px] leading-relaxed"
                    style={{ background: "var(--surface-2)", color: "var(--ink)" }}
                  >
                    <p className="whitespace-pre-wrap">{getText(message)}</p>
                  </div>
                </div>
              )
            }
            const meta = message.metadata as {sources?:TeamSource[];historyShortened?:boolean;research?:ResearchReceipt;briefId?:string;status?:string;briefIds?:string[];saved?:SavedArtifact;experiment?:string;kind?:string;agent?:string} | undefined
            if(meta?.kind==="tinker") return <div key={message.id} className="text-sm">
              <p className="whitespace-pre-wrap">{getText(message).replace("Crew access is read-only and can be changed in the card options.", "Manage crew access in artifact options.")}</p>
              {meta.experiment && <button className="mt-2 text-xs" onClick={()=>{
                const id = meta.experiment!
                const receipt = visibleTailId && visibleTailId === initialMessages.at(-1)?.id && message.role === "assistant"
                  ? {id,messageId:message.id,tailId:visibleTailId} : undefined
                setJump({id,receipt})
                onTinker?.()
              }}>Open artifact ↗</button>}
            </div>
            return (
              <AnswerMessage
                key={message.id}
                research={meta?.research} answerId={message.id}
                sources={meta?.sources} historyShortened={meta?.historyShortened}
                saved={meta?.saved}
                review={meta?.saved && !busy ? version => setReview({id:meta.saved!.id,version}) : undefined}
                edit={answers.get(message.id)?.open}
                text={getText(message)}
                agent={agents.find(a=>a.id===meta?.agent) ?? (meta?.kind==="result" && meta.agent ? {...agent,name:agentLabel(meta.agent)} : agent)}
                isLast={index === lastAssistantIndex && !busy && !pending && !meta?.saved && !meta?.briefIds?.length && meta?.kind !== "result"}
                onRegenerate={() => {setKeyedSend(false);draft.current={text:"",files:[]};regenerate(model ? { body: { model } } : undefined).catch(() => null)}}
                conversationId={conversationId}
                runId={(message.metadata as { runId?: string } | undefined)?.runId}
                briefId={meta?.briefId}
                resultStatus={meta?.status}
                briefComposer={briefComposer}
                briefIds={side ? undefined : meta?.briefIds}
                toolsUsed={(message.metadata as { toolsUsed?: string[] } | undefined)?.toolsUsed}
                kind={(message.metadata as { kind?: string } | undefined)?.kind}
                onSettled={() => {
                  onRefresh().catch(() => null)
                }}
                onMakeTask={uncertain || tinkering || busy || queueing || meta?.saved || meta?.briefIds?.length ? undefined : makeTask}
                onRefine={busy || tinkering ? undefined : refine}
              />
            )
          })}
          {!side && conversationId && <ApprovalCards conversationId={conversationId} refreshKey={refreshKey} />}
          {busy && (
            <p role="status" className="text-sm text-[var(--dock-ready)]">
              {status==="submitted" ? `Waiting for ${agent.name}…` : "Receiving response…"}
            </p>
          )}
        </div>
      </div>

      {!side && projectId && (
        <div className="shrink-0 pb-1">
          <LedgerPanel projectId={projectId} refreshKey={refreshKey} />
        </div>
      )}

    </Tinker>
    {(side || (canEdit && sheet && !sheet.reading)) && <Station compact={!side} goal={goal} project={projects?.find(p=>p.id===projectId)}
      sheet={sheet} update={update} busy={busy||queueing}
      answers={[...answers.values()].reverse()} propose={uncertain ? undefined : makeTask}
      activity={side && <>
        <ApprovalCards conversationId={conversationId} refreshKey={refreshKey}/>
        {jobs.length > 0 && <div className="flex flex-col" role="group" aria-label="Work in this chat">
          {jobs.length > 1 && <p className={styles.label}>Work in this chat ({jobs.length})</p>}
          {jobs.map(id => <BriefCard key={id} briefId={id} composer={briefComposer} onSettled={busy ? undefined : onRefresh}
            worklist={jobs.length > 1 ? {
              conversationId, projectId:projectId ?? null, selected:activeJob === id,
              select:()=>selectJob(id), result:results.get(id), paused:busy || queueing,
            } : undefined}/>)}
        </div>}
        {projectId && <LedgerPanel projectId={projectId} refreshKey={refreshKey}/>}
      </>}/>}
    </div>
  )
}
