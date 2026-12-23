"use client"

import { memo, useCallback, useEffect, useRef, useState } from "react"
import { useChat, type UIMessage } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { Copy, Check, RotateCcw, ChevronRight } from "lucide-react"
import { getText, type AgentDef, type ProjectOption } from "./shared"
import { TraceWaterfall } from "@/components/runs/TraceWaterfall"
import type { ConversationEvent, ConversationRun } from "@/lib/conversations"
import { tinkerIntent } from "./tinker-intent"
import { Tinker } from "./Tinker"
import { Composer, type IntegrationStatus } from "./Composer"
import { readStoredModel, storeModel, type ModelCatalog, type ModelRef } from "./ModelPicker"
import { BriefCard, LedgerPanel } from "./BriefCard"
import { ApprovalCards } from "./ApprovalCard"
import { stripBriefBlocks } from "@/lib/briefs"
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
  }, [open, data, conversationId, runId])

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
          <button type="button" className="underline" onClick={() => setData(null)}>
            Retry
          </button>
        </p>
      )}
      {open && data && <TraceWaterfall run={data.run} events={data.events} />}
    </div>
  )
}

// Composer edits and unrelated stream updates must not reparse completed answers.
const AnswerBody = memo(function AnswerBody({ visible, onRefine }: {
  visible: string
  onRefine?: (draft: string) => void
}) {
  const { cleanedMarkdown: prose, previews } = extractHtmlPreviewsFromMarkdown(visible)
  return (
    <>
      {prose && (
        <p className="whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]" style={{ color: "var(--ink)" }}>
          {prose}
        </p>
      )}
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
  onRefine,
  text,
  agent,
  isLast,
  onRegenerate,
  conversationId,
  runId,
  briefIds,
  toolsUsed,
  kind,
  onSettled,
  onMakeTask,
}: {
  onRefine?: (draft: string) => void
  text: string
  agent: AgentDef
  isLast: boolean
  onRegenerate?: () => void
  conversationId: string
  runId?: string
  briefIds?: string[]
  toolsUsed?: string[]
  kind?: string
  onSettled?: () => void
  onMakeTask?: (text: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const visible = stripBriefBlocks(text)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[12px] font-medium" style={{ color: "var(--dock-ink-2)" }}>
          {agent.name}
          {kind === "result" && <span style={{ color: "var(--dock-ink-3)" }}> · result</span>}
        </p>
        {toolsUsed &&
          toolsUsed.map((toolName) => (
            <span
              key={toolName}
              className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                borderColor: "var(--dock-line)",
                backgroundColor: "var(--dock-surface)",
                color: "var(--dock-ink-3)",
              }}
            >
              {toolName === "recall_knowledge"
                ? "recalled knowledge"
                : toolName === "inspect_workspace"
                  ? "inspected workspace"
                  : toolName === "stage_swarm_brief"
                    ? "team proposal"
                    : toolName === "render_html_preview"
                      ? "rendered html preview"
                      : toolName}
            </span>
          ))}
      </div>
      <AnswerBody visible={visible} onRefine={onRefine} />
      {briefIds?.map((id) => (
        <BriefCard key={id} briefId={id} onSettled={onSettled} />
      ))}
      <div className="flex items-center gap-1 pt-1">
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(text).catch(() => null)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
          className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
          style={{ color: "var(--ink-3)" }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
        </button>
        {onMakeTask && visible && (
          <button
            type="button"
            onClick={() => onMakeTask(visible)}
            className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
            style={{ color: "var(--ink-3)" }}
          >
            Make this a task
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
      {runId && <RunTrace conversationId={conversationId} runId={runId} />}
    </div>
  )
}

const sentInitialPrompts = new Set<string>()

export function ChatThread({
  tinkering = false, sketchDraft, onTinker, autoTinker, onSketchConsumed,
  conversationId,
  agent,
  agents,
  onAgentChange,
  initialMessages,
  onRefresh,
  pendingMessage,
  onPendingSent,
  integrations,
  catalog,
  projects,
  projectId,
  onProjectChange,
  projectEditable,
}: {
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
  onPendingSent?: () => void
  integrations: IntegrationStatus[]
  catalog: ModelCatalog
  projects?: ProjectOption[]
  projectId?: string | null
  onProjectChange?: (projectId: string | null) => void
  projectEditable?: boolean
}) {
  const [input, setInput] = useState(initialMessages.length ? "" : sketchDraft ?? "")
  const [requested, setRequested] = useState(initialMessages.length ? undefined : sketchDraft || undefined)
  const [jump,setJump] = useState<{id:string}>()
  const log = useRef<HTMLDivElement>(null)
  const scrollThread = useCallback(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight},[])
  const composer = useRef<HTMLDivElement>(null)
  const refine = useCallback((draft: string) => {
    setInput(current => current ? `${current}\n\n${draft}` : draft)
    composer.current?.querySelector("textarea")?.focus()
  }, [])
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  // Effective model: null = Auto (no `model` field is sent).
  const [model, setModelState] = useState<ModelRef>(null)
  // Background mode: the message is queued as a cloud run instead of streamed here. Off by default.
  const [background, setBackground] = useState(false)
  const [runTarget, setRunTarget] = useState<"cloud" | "home">("cloud")
  const [queuedNote, setQueuedNote] = useState<string | null>(null)
  const { messages, sendMessage, status, setMessages, regenerate, stop } = useChat({
    id: `chat-${conversationId}-${agent.id}`,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: "/api/chat/stream",
      body: { conversationId, agent: agent.id },
    }),
    onFinish: async () => {
      await onRefresh()
    },
  })

  useEffect(() => {
    setMessages(initialMessages)
  }, [initialMessages, setMessages])

  // Restore the model chosen on the home page / earlier in this tab. With no
  // stored choice, the catalog default (Shipyard when configured) applies.
  useEffect(() => {
    setModelState(readStoredModel(catalog.defaultModel))
  }, [catalog.defaultModel])

  function setModel(ref: ModelRef) {
    setModelState(ref)
    storeModel(ref)
  }

  // A message typed on the assistant home is sent once the thread mounts and
  // the catalog has settled, so the default model is known before sending.
  useEffect(() => {
    if (!pendingMessage || !catalog.loaded) return
    const dedupeKey = `${conversationId}:${pendingMessage}`
    if (sentInitialPrompts.has(dedupeKey)) return
    sentInitialPrompts.add(dedupeKey)
    onPendingSent?.()
    const chosen = readStoredModel(catalog.defaultModel)
    sendMessage({ text: pendingMessage }, chosen ? { body: { model: chosen } } : undefined).catch(() => null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMessage, catalog.loaded, conversationId])

  const busy = status === "submitted" || status === "streaming"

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
    setAttachments((prev) => [...prev, ...next])
  }

  async function queueBackground(prompt: string, chosen: ModelRef, target: "cloud" | "home") {
    setQueuedNote(null)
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
      setQueuedNote(res.ok ? ok : (data.error ?? "Could not queue the run"))
    } catch {
      setQueuedNote("Could not queue the run")
    }
  }

  function submit(sendToCanvas?: () => void) {
    const text = input.trim()
    if ((!text && attachments.length === 0) || busy) return
    if (onTinker && (sendToCanvas || (autoTinker && !background && !attachments.length))) {
      const intent = tinkerIntent(text, messages.slice(-20).map(message => ({
        role: message.role,
        text: message.role === "user" ? getText(message) : "",
        experiment: (message.metadata as { experiment?: string } | undefined)?.experiment,
      })))
      // The canvas already handles normal build and revision prompts. Resolve
      // navigation requests here too so they never become a literal build.
      if (intent && (!sendToCanvas || intent.action === "open" || intent.prompt !== text)) {
        if (intent.action === "create") {
          setInput(intent.prompt)
          setRequested(intent.prompt)
        } else {
          setInput("")
          if (intent.experiment) setJump({ id: intent.experiment })
        }
        onTinker()
        return
      }
    }
    if (sendToCanvas) return sendToCanvas()
    const body = attachments.map((a) => `\n\n--- Attached: ${a.name} ---\n${a.content}`).join("")
    setInput("")
    setAttachments([])
    const full = `${text || "Here are the attached files."}${body}`
    if (background) {
      queueBackground(full, model, runTarget).catch(() => null)
      return
    }
    sendMessage({ text: full }, model ? { body: { model } } : undefined).catch(() => null)
  }

  const lastAssistantIndex = messages.map((m) => m.role).lastIndexOf("assistant")

  // "Make this a task": the chief turns the selected message into a task proposal. The owner still approves it.
  const makeTask = projectId
    ? (text: string) => {
        if (busy) return
        const request = `Make this a task for the team:\n\n${text}`
        // makeTask tells the server to send the whole thread so the chief can decide the task from it.
        sendMessage({ text: request }, { body: { makeTask: true, ...(model ? { model } : {}) } }).catch(() => null)
      }
    : undefined

  return (
    <Tinker requested={requested} catalogReady={catalog.loaded}
      onConsume={() => { setRequested(undefined); onSketchConsumed?.() }}
      model={model} open={tinkering} conversationId={conversationId} agent={agent}
      composer={canvas => (
      <div ref={composer} className={tinkering ? "px-2 pt-2 pb-1" : "mx-auto w-full max-w-[740px] px-3 pb-5 pt-2 md:px-6"}>
        {!tinkering && attachError && (
          <p className="mb-2 text-[12px]" style={{ color: "#f59e0b" }}>
            {attachError}
          </p>
        )}
        <Composer
          value={input}
          onChange={setInput}
          onSubmit={() => submit(canvas?.send)}
          tinker={canvas}
          onStop={canvas ? canvas.stop : busy ? stop : undefined}
          placeholder={canvas?.selection ? "What should change?" : canvas ? "Describe what you want to build…" : `Message ${agent.name}…`}
          agents={agents}
          agent={agent}
          onAgentChange={onAgentChange}
          busy={busy || Boolean(canvas?.busy)}
          integrations={integrations}
          attachments={attachments}
          onAttach={(files) => attach(files).catch(() => null)}
          onRemoveAttachment={(i) => setAttachments((prev) => prev.filter((_, idx) => idx !== i))}
          showQuickActions
          models={catalog.providers}
          model={model}
          onModelChange={setModel}
          projects={projects}
          projectId={projectId}
          onProjectChange={onProjectChange}
          projectEditable={projectEditable}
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
      jump={jump} input={input} setInput={setInput} busy={busy} messages={messages} refresh={onRefresh} scroll={scrollThread}>
      <div ref={log} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[680px] flex-col gap-7 px-6 py-8">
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
                    className="max-w-[80%] rounded-[18px] px-4 py-2.5 text-[15px] leading-relaxed"
                    style={{ background: "var(--surface-2)", color: "var(--ink)" }}
                  >
                    <p className="whitespace-pre-wrap">{getText(message)}</p>
                  </div>
                  {makeTask && !tinkering && (
                    <button
                      type="button"
                      onClick={() => makeTask(getText(message))}
                      className="ml-2 self-end rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
                      style={{ color: "var(--ink-3)" }}
                    >
                      Make this a task
                    </button>
                  )}
                </div>
              )
            }
            const meta = message.metadata as {experiment?:string;kind?:string} | undefined
            if(meta?.kind==="tinker") return <div key={message.id} className="text-sm">
              <p className="whitespace-pre-wrap">{getText(message).replace("Crew access is read-only and can be changed in the card options.", "Manage crew access in artifact options.")}</p>
              {meta.experiment && <button className="mt-2 text-xs" onClick={()=>{setJump({id:meta.experiment!});onTinker?.()}}>Open artifact ↗</button>}
            </div>
            return (
              <AnswerMessage
                key={message.id}
                text={getText(message)}
                agent={agent}
                isLast={index === lastAssistantIndex && !busy}
                onRegenerate={() => regenerate(model ? { body: { model } } : undefined).catch(() => null)}
                conversationId={conversationId}
                runId={(message.metadata as { runId?: string } | undefined)?.runId}
                briefIds={(message.metadata as { briefIds?: string[] } | undefined)?.briefIds}
                toolsUsed={(message.metadata as { toolsUsed?: string[] } | undefined)?.toolsUsed}
                kind={(message.metadata as { kind?: string } | undefined)?.kind}
                onSettled={() => {
                  onRefresh().catch(() => null)
                }}
                onMakeTask={tinkering ? undefined : makeTask}
                onRefine={busy || tinkering ? undefined : refine}
              />
            )
          })}
          {conversationId && <ApprovalCards conversationId={conversationId} refreshKey={messages.length} />}
          {busy && (
            <p className="text-[13px]" style={{ color: "var(--ink-3)" }}>
              {agent.name} is working…
            </p>
          )}
        </div>
      </div>

      {projectId && (
        <div className="shrink-0 pb-1">
          <LedgerPanel projectId={projectId} refreshKey={messages.length} />
        </div>
      )}

    </Tinker>
  )
}
