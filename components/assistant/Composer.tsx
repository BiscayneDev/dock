"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ChevronDown, Plus, ArrowUp, Paperclip, X, Sparkles, Plug, Square, Layers, SlidersHorizontal } from "lucide-react"
import type { AgentDef, ProjectOption } from "./shared"
import { ModelPicker, type ModelRef, type ProviderModels } from "./ModelPicker"
import { ProjectPicker } from "./ProjectPicker"

export interface IntegrationStatus {
  id: string
  name: string
  description?: string
  connected: boolean
  account?: string | null
  connectUrl?: string
  manageUrl?: string
  walletAddress?: string | null
  error?: string
}

const pop = "absolute z-30 overflow-hidden rounded-[14px] shadow-2xl"
const popStyle = { background: "var(--surface-2)", border: "1px solid var(--line-strong)" }

export function AgentPicker({
  agents,
  value,
  onChange,
}: {
  agents: AgentDef[]
  value: AgentDef
  onChange: (agent: AgentDef) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative" onKeyDown={event=>{
      if(open && event.key==="Escape"){
        event.preventDefault()
        setOpen(false)
        event.currentTarget.querySelector("button")?.focus()
      }
    }}>
      <button aria-expanded={open}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] hover:bg-white/5"
        style={{ color: "var(--ink-2)" }}
      >
        {value.emoji ? <span>{value.emoji}</span> : <span aria-hidden="true" className="inline-grid size-5 place-items-center rounded-full bg-[var(--surface-3)] text-[10px] font-semibold">{value.name.slice(0,1)}</span>}
        <span className="max-w-[22vw] truncate font-medium">{value.name}</span>
        <ChevronDown size={13} style={{ color: "var(--ink-3)" }} />
      </button>
      {open && (
        <div className={`${pop} bottom-full left-0 mb-2 max-h-[27dvh] w-[min(14rem,65vw)] overflow-y-auto p-1`} style={popStyle}>
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => {
                onChange(agent)
                setOpen(false)
              }}
              className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left hover:bg-white/5"
            >
              <span className="text-base">{agent.emoji}</span>
              <div>
                <p className="text-[13px] font-medium" style={{ color: "var(--ink)" }}>
                  {agent.name}
                </p>
                <p className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                  {agent.description}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function IntegrationPicker({ integrations }: { integrations: IntegrationStatus[] }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const ref = useRef<HTMLDivElement>(null)
  const connected = integrations.filter((i) => i.connected).length

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", close)
    return () => document.removeEventListener("mousedown", close)
  }, [open])

  const filtered = integrations.filter((i) => i.name.toLowerCase().includes(query.toLowerCase()))

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
        style={{ color: "var(--ink-3)" }}
      >
        <Plug size={12} />
        {integrations.length ? `${connected} of ${integrations.length} connected` : "Connect apps"}
      </button>
      {open && (
        <div className={`${pop} bottom-full right-0 mb-2 w-80 p-2`} style={popStyle}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search integrations"
            className="mb-2 w-full rounded-[10px] bg-black/20 px-3 py-2 text-[13px] outline-none"
            style={{ color: "var(--ink)", border: "1px solid var(--line)" }}
          />
          <div className="max-h-80 space-y-0.5 overflow-y-auto">
            {filtered.map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium" style={{ color: "var(--ink)" }}>
                    {i.name}
                  </p>
                  <p className="truncate text-[11px]" style={{ color: "var(--ink-3)" }}>
                    {i.connected ? i.description ?? "Connected" : i.description ?? i.error ?? "Not connected"}
                  </p>
                </div>
                {(i.connected ? i.manageUrl : i.connectUrl) ? (
                  <a
                    href={i.connected ? i.manageUrl : i.connectUrl}
                    aria-label={(i.connected ? "Manage " : "Connect ") + i.name}
                    className="shrink-0 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors hover:bg-white/10"
                    style={{ borderColor: "var(--line-strong)", color: i.connected ? "var(--dock-ready)" : "var(--ink)" }}
                  >
                    {i.connected ? "Manage" : "Connect"}
                  </a>
                ) : (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: "var(--line-strong)" }}
                  />
                )}
              </div>
            ))}
            {filtered.length === 0 && (
              <p className="px-3 py-4 text-center text-[12px]" style={{ color: "var(--ink-3)" }}>
                No integrations match.
              </p>
            )}
          </div>
          <a href="/settings" className="mt-2 block rounded-[10px] px-3 py-2 text-center text-[12px] hover:bg-white/5" style={{ color: "var(--ink-2)" }}>
            Manage in Settings
          </a>
        </div>
      )}
    </div>
  )
}

const QUICK_ACTIONS = [
  { label: "Polish", prompt: "Polish this so it reads clearly and professionally:\n\n" },
  { label: "Shorter", prompt: "Make this shorter without losing the key points:\n\n" },
  { label: "Fix tone", prompt: "Fix the tone of this to be warmer and more direct:\n\n" },
  { label: "Draft reply", prompt: "Draft a reply to this:\n\n" },
]

export type CanvasControls = {
  fit?:()=>void; recent?:()=>void; home?:boolean; selection?:string; send?:()=>void; clear?:()=>void
  busy?:boolean; stop?:()=>void; tools?:()=>void
}

export function Composer({
  tinker, onStop, sendBlocked,
  value,
  onChange,
  onSubmit,
  placeholder,
  agents,
  agent,
  onAgentChange,
  busy,
  integrations,
  attachments,
  onAttach,
  onRemoveAttachment,
  showQuickActions,
  models,
  model,
  onModelChange,
  projects = [],
  projectId = null,
  onProjectChange,
  projectEditable = true,
  background = false,
  onBackgroundChange,
  runTarget = "cloud",
  onRunTargetChange,
}: {
  tinker?: CanvasControls
  onStop?: ()=>void
  sendBlocked?:boolean
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  placeholder: string
  agents: AgentDef[]
  agent: AgentDef
  onAgentChange: (agent: AgentDef) => void
  busy: boolean
  integrations: IntegrationStatus[]
  attachments: { name: string; size: number }[]
  onAttach: (files: FileList) => void
  onRemoveAttachment: (index: number) => void
  showQuickActions?: boolean
  models: ProviderModels[]
  model: ModelRef
  onModelChange: (ref: ModelRef) => void
  projects?: ProjectOption[]
  projectId?: string | null
  /** Attaches this conversation to a project (null = "No project"). Omit to hide the picker. */
  onProjectChange?: (projectId: string | null) => void
  /** False for older chats, which cannot be moved between projects. */
  projectEditable?: boolean
  /** Queue the message as a background run on the cloud worker instead of streaming it here. */
  background?: boolean
  onBackgroundChange?: (value: boolean) => void
  /** Where a background run executes: the cloud worker, or the owner's paired device ("home"). */
  runTarget?: "cloud" | "home"
  onRunTargetChange?: (value: "cloud" | "home") => void
}) {
  const [controls,setControls]=useState<"Chat"|"Tinker">()
  const mode=tinker?"Tinker":"Chat"
  const expanded=controls===mode
  const field=useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(()=>{
    const el=field.current
    if(!el)return
    const resize=()=>{
      // Keep the editing caret visible, but do not move someone reading an
      // earlier part of a restored draft. Reflow on panel/viewport width changes.
      const scroll=el.scrollTop
      const atEnd=document.activeElement===el && el.selectionEnd===el.value.length
      const limit=mode==="Chat" && window.innerWidth>=890 ? Math.min(248,Math.floor(window.innerHeight*.34)) : 164
      el.style.height="auto"
      el.style.height=Math.min(el.scrollHeight,limit)+"px"
      el.scrollTop=atEnd ? el.scrollHeight : scroll
    }
    resize()
    let width=el.clientWidth
    const observer=typeof ResizeObserver!=="undefined" ? new ResizeObserver(()=>{
      if(el.clientWidth!==width){width=el.clientWidth;resize()}
    }) : null
    observer?.observe(el)
    window.addEventListener("resize",resize)
    return ()=>{observer?.disconnect();window.removeEventListener("resize",resize)}
  },[value,mode,tinker?.selection])
  const fileInput = useRef<HTMLInputElement>(null)
  // "@" tagging: an open mention is the text from "@" to the caret. Choosing a project removes it.
  const [mention, setMention] = useState<{ query: string; start: number; end: number } | null>(null)
  const canTag = !tinker && Boolean(onProjectChange) && projectEditable
  const matches = mention
    ? projects.filter((p) => p.name.toLowerCase().includes(mention.query.toLowerCase())).slice(0, 8)
    : []

  function detectMention(text: string, caret: number) {
    if (!canTag) return setMention(null)
    const before = text.slice(0, caret)
    const found = /(^|\s)@([^\s@]*)$/.exec(before)
    setMention(found ? { query: found[2], start: caret - found[2].length - 1, end: caret } : null)
  }

  function pickProject(project: ProjectOption | null) {
    if (!mention) return
    onChange(value.slice(0, mention.start) + value.slice(mention.end))
    setMention(null)
    onProjectChange?.(project?.id ?? null)
  }

  return (
    <form data-ws-composer
      onKeyDown={e=>{if(e.key==="Escape" && expanded && !e.defaultPrevented)setControls(undefined)}}
      onSubmit={(e) => {
        e.preventDefault()
        if(!busy && !sendBlocked)onSubmit()
      }}
      className="relative w-full rounded-[26px] border border-[var(--line-strong)] bg-[var(--surface-2)] p-2 shadow-[0_3px_14px_#00000009] transition-shadow focus-within:shadow-[0_0_0_2px_#729b881f,0_5px_20px_#0000000c]"
    >
      <div className="relative">
        {!tinker && <div className="flex items-center justify-between">{onProjectChange && (
              <ProjectPicker
                projects={projects}
                value={projectId}
                onChange={onProjectChange}
                disabled={busy || !projectEditable}
                disabledHint="Older chats stay under No project"
              />
            )}<span className="mr-3 hidden text-xs text-[var(--ink-3)] sm:block">Shift + Enter for a new line</span></div>}
        {tinker?.selection && <button type="button" disabled={busy} title="Clear selection" onClick={tinker.clear}
          className="ml-2 mt-1 inline-flex max-w-[94%] items-center gap-2 rounded-full bg-[var(--surface-3)] px-3 py-1.5 text-xs">
          <Layers size={13}/><span className="truncate">{tinker.selection}</span><X size={12}/>
        </button>}
        {tinker && attachments.length>0 && <p className="px-3 pt-1 text-xs">Attachments stay in Chat</p>}
        {mention && canTag && (
          <div className={`${pop} bottom-full left-2 right-2 mb-2 p-1`} style={popStyle} data-testid="mention-list">
            <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide" style={{ color: "var(--ink-3)" }}>
              Tag a project
            </p>
            {matches.length > 0 ? (
              matches.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pickProject(p)
                  }}
                  className="flex w-full items-center gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-white/5"
                  style={{ color: "var(--ink)" }}
                >
                  @{p.name}
                </button>
              ))
            ) : (
              <p className="px-3 pb-2 text-[12px]" style={{ color: "var(--ink-3)" }}>
                No project matches.
              </p>
            )}
          </div>
        )}
        {!tinker && attachments.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {attachments.map((a, i) => (
              <span
                key={`${a.name}-${i}`}
                className="flex items-center gap-2 rounded-full px-3 py-1 text-[12px]"
                style={{ background: "var(--surface-2)", color: "var(--ink-2)" }}
              >
                <Paperclip size={11} /> {a.name}
                <button type="button" onClick={() => onRemoveAttachment(i)} aria-label={`Remove ${a.name}`}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={field}
          aria-label={tinker?"Tinker message":placeholder}
          maxLength={tinker?1400:undefined}
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || busy) return
            if (mention && canTag) {
              if (e.key === "Escape") {
                e.preventDefault()
                setMention(null)
                return
              }
              if (e.key === "Enter" && !e.shiftKey && matches.length > 0) {
                e.preventDefault()
                pickProject(matches[0])
                return
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault()
              if (!sendBlocked) onSubmit()
            }
          }}
          placeholder={placeholder}
          rows={1}
          className="block min-h-[52px] w-full resize-none overflow-y-auto bg-transparent px-3 py-3 text-[15px] leading-6 outline-none"
          style={{ color: "var(--ink)" }}
        />
        <div className="mt-1 flex items-center justify-between gap-1">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <input
              ref={fileInput}
              type="file"
              multiple
              accept=".txt,.md,.csv,.json"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) onAttach(e.target.files)
                e.target.value = ""
              }}
            />
            {(tinker?.tools || showQuickActions) && <button type="button" onClick={()=>tinker?tinker.tools?.():fileInput.current?.click()}
              disabled={!!tinker&&busy} aria-label={tinker?"Browse artifacts":"Attach text files"}
              className="grid size-9 place-items-center rounded-full bg-[var(--surface-3)] hover:opacity-80"><Plus size={19}/></button>}
            <AgentPicker agents={agents} value={agent} onChange={onAgentChange}/>
          </div>
          <button aria-label={mode+" controls"} title={mode+" controls"} type="button" aria-expanded={expanded}
            className="grid size-9 place-items-center rounded-full hover:bg-[var(--surface-3)]" onClick={()=>setControls(expanded?undefined:mode)}>
            <SlidersHorizontal size={17}/>
          </button>
          {tinker && value.length>1200 && <small>{value.length}/1400</small>}
          <button type={onStop?"button":"submit"} onClick={onStop} disabled={!onStop&&(busy||sendBlocked||(!value.trim()&&(tinker?!tinker.home:!attachments.length)))}
            aria-label={onStop?(tinker?"Stop waiting for build":"Stop response"):tinker?(tinker.home?"Create artifact":"Send to Tinker"):"Send"}
            title={tinker?.home?"Create artifact":undefined}
            className="grid size-9 shrink-0 place-items-center rounded-full transition-opacity disabled:opacity-30"
            style={{background:"var(--ink)",color:"var(--surface-0)"}}>
            {onStop?<Square size={14} fill="currentColor"/>:<ArrowUp size={20}/>}
          </button>
        </div>
        {tinker && expanded && <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--line)] pt-2 text-xs">
          {tinker.fit && <button type="button" onClick={tinker.fit} className="rounded-full px-2 py-1.5 hover:bg-[var(--surface-3)]">Fit all</button>}
          {tinker.recent && <button type="button" onClick={tinker.recent} className="rounded-full px-2 py-1.5 hover:bg-[var(--surface-3)]">Recent builds</button>}
          {onProjectChange && <ProjectPicker projects={projects} value={projectId} onChange={onProjectChange} disabled={!projectEditable}/>}
          <a href="/tinker/connect" target="_blank" rel="noreferrer" className="rounded-full px-2 py-1.5 hover:bg-[var(--surface-3)]">Agency settings ↗</a>
        </div>}
        {!tinker && (expanded || background) && <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--line)] pt-2">
            <ModelPicker providers={models} value={model} onChange={onModelChange} />
            {onBackgroundChange && (
              <>
                <button
                  type="button"
                  onClick={() => onBackgroundChange(!background)}
                  aria-pressed={background}
                  title="Queue this message as a background run"
                  className="rounded-full px-2.5 py-1 text-[12px] transition-colors"
                  style={{
                    color: background ? "var(--ink)" : "var(--ink-3)",
                    background: background ? "rgba(231,201,121,0.14)" : "transparent",
                    border: `1px solid ${background ? "rgba(231,201,121,0.45)" : "var(--line, rgba(255,255,255,0.08))"}`,
                  }}
                >
                  Run in background
                </button>
                {background && onRunTargetChange && (
                  <div role="group" aria-label="Where to run" className="flex items-center gap-0.5 rounded-full p-0.5" style={{ border: "1px solid var(--line, rgba(255,255,255,0.08))" }}>
                    {(["cloud", "home"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => onRunTargetChange(t)}
                        aria-pressed={runTarget === t}
                        title={t === "cloud" ? "Run on the cloud worker" : "Run on your laptop or Mac mini (waits while it is offline)"}
                        className="rounded-full px-2 py-0.5 text-[11px]"
                        style={{
                          color: runTarget === t ? "var(--ink)" : "var(--ink-3)",
                          background: runTarget === t ? "var(--surface-2)" : "transparent",
                        }}
                      >
                        {t === "cloud" ? "Cloud" : "My laptop"}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
        </div>}
      </div>
      {!tinker && expanded && <div className="flex flex-wrap items-center justify-between gap-1 px-1 pb-1 pt-2">
        <div className="flex flex-wrap items-center gap-1">
          {showQuickActions &&
            QUICK_ACTIONS.map((q) => (
              <button
                key={q.label}
                type="button"
                onClick={() => onChange(q.prompt + value)}
                className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] hover:bg-white/5"
                style={{ color: "var(--ink-3)" }}
              >
                <Sparkles size={10} /> {q.label}
              </button>
            ))}
        </div>
        <IntegrationPicker integrations={integrations} />
      </div>}
    </form>
  )
}
