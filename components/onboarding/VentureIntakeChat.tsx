"use client"

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { useChat, type UIMessage } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { CHIEF_RUNTIME_KEY, DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
import { stripBriefBlocks } from "@/lib/brief-text"
import { getText, toInitialMessages, type ConversationDetail } from "@/components/assistant/shared"

export interface VentureIntakeChatProps {
  projectId: string
  ventureName: string
  goal: string
  conversationId: string | null
  chiefName?: string | null
  onContinueToWorkspace: () => void
}

const STARTER_PROMPTS = [
  "Here's our strategic angle and why we'll win against incumbents:",
  "Help me narrow our first buyer and week-1 paid wedge.",
  "Let's map our 30-day goals and the biggest risk we should solve first.",
] as const

function fallbackOpeningMessage(ventureName: string, goal: string, chiefName: string): UIMessage {
  return {
    id: "intake-opening",
    role: "assistant",
    parts: [
      {
        type: "text",
        text: `I'm ${chiefName}, your Chief of Staff for ${ventureName}. Before we deploy a swarm on "${goal}", talk me through the business in your own words — what's your strategic angle, who is the exact first buyer, and what does a real win in the next 30 days look like?`,
      },
    ],
  }
}

export function VentureIntakeChat({
  projectId,
  ventureName,
  goal,
  conversationId: initialConversationId,
  chiefName,
  onContinueToWorkspace,
}: VentureIntakeChatProps) {
  const displayChief = chiefName?.trim() || DEFAULT_CHIEF_NAME
  const [conversationId, setConversationId] = useState<string | null>(initialConversationId)
  const [booting, setBooting] = useState(true)
  const [input, setInput] = useState("")
  const [continuing, setContinuing] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat/stream",
        body: {
          ...(conversationId ? { conversationId } : {}),
          agent: CHIEF_RUNTIME_KEY,
        },
      }),
    [conversationId],
  )

  const { messages, sendMessage, status, setMessages, error } = useChat({
    id: `venture-intake-${projectId}-${conversationId ?? "pending"}`,
    messages: [fallbackOpeningMessage(ventureName, goal, displayChief)],
    transport,
  })

  // Ensure a conversation exists and hydrate the Chief's real opening message.
  useEffect(() => {
    let cancelled = false
    async function hydrate() {
      let activeId = initialConversationId
      if (!activeId) {
        try {
          const res = await fetch(`/api/ventures/${encodeURIComponent(projectId)}/playbook`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "iron_out_idea" }),
          })
          if (res.ok) {
            const data = (await res.json()) as { conversationId?: string }
            if (data.conversationId) activeId = data.conversationId
          }
        } catch {
          // Non-fatal: fallback message stays visible.
        }
      }

      if (cancelled) return
      if (activeId) {
        setConversationId(activeId)
        try {
          const res = await fetch(`/api/conversations/${encodeURIComponent(activeId)}`, {
            cache: "no-store",
          })
          if (res.ok) {
            const detail = (await res.json()) as ConversationDetail
            const loaded = toInitialMessages(detail)
            if (!cancelled && loaded.length > 0) {
              setMessages(loaded)
            }
          }
        } catch {
          // Keep fallback opening message.
        }
      }
      if (!cancelled) {
        setBooting(false)
        setTimeout(() => textareaRef.current?.focus(), 60)
      }
    }
    void hydrate()
    return () => {
      cancelled = true
    }
  }, [initialConversationId, projectId, setMessages])

  // Auto-scroll to latest message as Chief streams.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages, status])

  const busy = status === "submitted" || status === "streaming"
  const userMessageCount = messages.filter((m) => m.role === "user").length

  async function submitText(raw: string) {
    const text = raw.trim()
    if (!text || busy) return
    setInput("")
    await sendMessage({ text }).catch(() => null)
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    void submitText(input)
  }

  async function handleFinish() {
    if (continuing) return
    setContinuing(true)
    if (userMessageCount > 0) {
      // Mark the Stage 1 Idea Workshop done so the Playbook reflects this strategy session.
      await fetch(`/api/ventures/${encodeURIComponent(projectId)}/playbook`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completeTaskId: "idea-workshop" }),
      }).catch(() => null)
    }
    onContinueToWorkspace()
  }

  return (
    <section
      aria-label="Brief your Chief of Staff"
      className="mt-5 flex flex-col rounded-[10px] border"
      style={{
        backgroundColor: "var(--dock-panel, #0e0e10)",
        borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
        color: "var(--dock-ink, #ededef)",
      }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
      >
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-[6px] w-[6px] rounded-full"
            style={{ backgroundColor: "var(--dock-ready, oklch(0.82 0.1 200))" }}
            aria-hidden
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.06em]" style={{ color: "var(--dock-ink-2, #a1a1a8)" }}>
            {displayChief} · Strategy intake
          </span>
        </div>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {userMessageCount === 0
            ? "Talk through angle & goals"
            : `${userMessageCount} note${userMessageCount === 1 ? "" : "s"} saved to venture`}
        </span>
      </div>

      {/* Scrollable thread */}
      <div
        ref={scrollRef}
        className="flex max-h-[340px] min-h-[180px] flex-col gap-3.5 overflow-y-auto px-4 py-4"
      >
        {messages.map((msg) => {
          const isUser = msg.role === "user"
          const rawText = getText(msg)
          const visible = isUser ? rawText : stripBriefBlocks(rawText)
          if (!visible.trim()) return null
          return (
            <div
              key={msg.id}
              className="flex flex-col gap-1"
            >
              <span
                className="font-mono text-[10.5px] uppercase tracking-[0.05em]"
                style={{ color: isUser ? "var(--dock-ink-2, #a1a1a8)" : "var(--dock-ready, oklch(0.82 0.1 200))" }}
              >
                {isUser ? "You" : displayChief}
              </span>
              <div
                className="rounded-[8px] border px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
                style={{
                  backgroundColor: isUser
                    ? "rgba(255, 255, 255, 0.04)"
                    : "var(--dock-canvas, #0a0a0b)",
                  borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
                  color: "var(--dock-ink, #ededef)",
                }}
              >
                {visible}
              </div>
            </div>
          )
        })}

        {(booting || busy) && (
          <div className="flex items-center gap-2 font-mono text-[11px]" style={{ color: "var(--dock-ink-2, #a1a1a8)" }}>
            <span
              className="inline-block h-2 w-2 animate-pulse rounded-full"
              style={{ backgroundColor: "var(--dock-ready, oklch(0.82 0.1 200))" }}
              aria-hidden
            />
            <span>{booting ? "Connecting to Chief of Staff…" : `${displayChief} is responding…`}</span>
          </div>
        )}

        {error && (
          <p role="alert" className="text-[12.5px]" style={{ color: "#f0b9b9" }}>
            {error.message || "Could not reach Chief of Staff. You can continue to your workspace and chat anytime."}
          </p>
        )}
      </div>

      {/* Starter chips before first user message */}
      {userMessageCount === 0 && !busy && (
        <div
          className="flex flex-wrap gap-1.5 border-t px-4 py-2.5"
          style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
        >
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => {
                if (prompt.endsWith(":")) {
                  setInput(`${prompt} `)
                  textareaRef.current?.focus()
                } else {
                  void submitText(prompt)
                }
              }}
              className="rounded-[6px] border px-2.5 py-1 text-left text-[12px] transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
              style={{
                borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
                backgroundColor: "var(--dock-canvas, #0a0a0b)",
                color: "var(--dock-ink-2, #a1a1a8)",
              }}
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleFormSubmit}
        className="flex flex-col gap-2.5 border-t px-4 py-3"
        style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submitText(input)
              }
            }}
            placeholder="Share your strategic angle, target buyer, unfair advantage, or 30-day goals…"
            aria-label="Message Chief of Staff"
            className="min-h-[44px] flex-1 resize-none rounded-[8px] border px-3 py-2 text-[13.5px] leading-snug focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
            style={{
              backgroundColor: "var(--dock-canvas, #0a0a0b)",
              borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
              color: "var(--dock-ink, #ededef)",
            }}
          />
          <button
            type="submit"
            disabled={!input.trim() || busy}
            className="inline-flex h-[36px] shrink-0 items-center justify-center rounded-[8px] border px-3.5 text-[13px] font-medium transition-colors hover:bg-white/[0.06] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
              backgroundColor: userMessageCount === 0 ? "var(--dock-ink, #ededef)" : "transparent",
              color: userMessageCount === 0 ? "var(--dock-canvas, #0a0a0b)" : "var(--dock-ink, #ededef)",
            }}
          >
            Send
          </button>
        </div>

        {/* Footer handoff to /work */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[12px]" style={{ color: "#6b6b73" }}>
            Everything you share here feeds your venture brief and downstream swarms.
          </span>
          <button
            type="button"
            disabled={continuing}
            onClick={() => void handleFinish()}
            className={
              userMessageCount > 0
                ? "dock-action shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                : "inline-flex min-h-[34px] shrink-0 items-center rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
            }
            style={
              userMessageCount > 0
                ? undefined
                : {
                    borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
                    color: "var(--dock-ink-2, #a1a1a8)",
                  }
            }
          >
            {continuing
              ? "Opening workspace…"
              : userMessageCount > 0
                ? "Open workspace & playbook →"
                : "Skip to workspace →"}
          </button>
        </div>
      </form>
    </section>
  )
}
