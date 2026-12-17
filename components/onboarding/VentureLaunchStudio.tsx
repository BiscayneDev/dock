"use client"

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useChat, type UIMessage } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { saveExploreDraft } from "@/lib/explore-draft"
import { CHIEF_RUNTIME_KEY, DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
import { stripBriefBlocks } from "@/lib/briefs"
import { getText } from "@/components/assistant/shared"
import { writeLaunchArrival } from "@/components/onboarding/LaunchCard"
import { MAX_PITCH_CHARS, type VentureArchitectResult } from "@/lib/venture-architect-pure"
import type { HydratedVenturePlaybook } from "@/lib/venture-playbook"

export interface VentureLaunchStudioProps {
  workspaceId: string | null
  chiefName: string | null
}

interface ActiveSession {
  projectId: string
  name: string
  conversationId: string | null
  firstBriefId: string | null
  architect: VentureArchitectResult
  initialMessages: UIMessage[]
}

const EXAMPLE_PITCH =
  "AI Native Law firm: Crypto companies need legal opinions before they launch with payment or banking providers ($10k–$50k, slow). They all use the same 10+ service providers and don't need licenses for first launch — just basic country guidance and a cleared-to-operate opinion, plus intros to specialized counsel later."

export function VentureLaunchStudio({ workspaceId, chiefName }: VentureLaunchStudioProps) {
  const router = useRouter()
  const displayChief = chiefName?.trim() || DEFAULT_CHIEF_NAME
  const [pitch, setPitch] = useState("")
  const [architecting, setArchitecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [session, setSession] = useState<ActiveSession | null>(null)

  function handleExplore(e?: FormEvent) {
    e?.preventDefault()
    if (architecting) return
    const url = saveExploreDraft(workspaceId, pitch)
    if (!url) {
      setError("Couldn’t open a draft in this tab. Your idea is still here. Check browser storage and try again.")
      return
    }
    setError(null)
    router.push(url)
  }

  async function handleStart() {
    const clean = pitch.trim()
    if (clean.length < 12 || architecting) return
    setError(null)
    setArchitecting(true)
    try {
      const res = await fetch("/api/ventures/architect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pitch: clean }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        projectId?: string
        name?: string
        oneLiner?: string
        conversationId?: string | null
        firstBriefId?: string | null
        architect?: VentureArchitectResult
      }
      if (!res.ok || !data.projectId || !data.name || !data.architect) {
        throw new Error(data.error ?? "Could not start your venture. Try again.")
      }
      writeLaunchArrival(workspaceId, data.oneLiner || clean.slice(0, 280), {
        projectId: data.projectId,
        ventureName: data.name,
        conversationId: data.conversationId ?? null,
      })

      const initialMessages: UIMessage[] = [
        {
          id: "founder-pitch",
          role: "user",
          parts: [{ type: "text", text: clean }],
        },
        {
          id: "chief-kickoff",
          role: "assistant",
          parts: [{ type: "text", text: data.architect.chiefOpeningMessage }],
        },
      ]

      setSession({
        projectId: data.projectId,
        name: data.name,
        conversationId: data.conversationId ?? null,
        firstBriefId: data.firstBriefId ?? null,
        architect: data.architect,
        initialMessages,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.")
    } finally {
      setArchitecting(false)
    }
  }

  if (session) {
    return (
      <ActiveStudioView
        session={session}
        displayChief={displayChief}
        onLaunchWorkspace={() =>
          router.replace(`/work?venture=${encodeURIComponent(session.projectId)}`)
        }
      />
    )
  }

  return (
    <main
      className="min-h-screen w-full"
      style={{
        backgroundColor: "var(--dock-canvas, #0a0a0b)",
        color: "var(--dock-ink, #ededef)",
      }}
    >
      <div className="mx-auto flex min-h-screen max-w-[1220px] flex-col px-5 py-7 sm:px-8">
        {/* Top bar */}
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Link
              href="/work"
              className="inline-flex items-center gap-2 text-[14px] font-medium hover:opacity-80"
              style={{ color: "var(--dock-ink, #ededef)" }}
            >
              <span
                className="inline-block h-[13px] w-[13px] rounded-[3px] border-[1.5px]"
                style={{ borderColor: "var(--dock-ink, #ededef)" }}
                aria-hidden
              />
              Dock
            </Link>
            <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
              / New idea
            </span>
          </div>
          <Link
            href="/work"
            className="font-mono text-[11px] hover:underline"
            style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
          >
            Back to Work
          </Link>
        </header>

        {/* Split layout: Pitch entry left, Live Blueprint preview right */}
        <div className="mt-10 grid flex-1 grid-cols-1 gap-8 lg:grid-cols-[1fr_1.05fr] lg:items-start">
          <section className="flex flex-col">
            <p
              className="font-mono text-[11px] uppercase tracking-[0.06em]"
              style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            >
              Start with {displayChief}
            </p>
            <h1
              className="mt-2 text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] sm:text-[32px]"
              style={{ color: "var(--dock-ink, #ededef)" }}
            >
              What are you curious about?
            </h1>
            <p
              className="mt-2.5 text-[14px] leading-relaxed"
              style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            >
              Try a few words, a question, or nothing at all. Explore opens a draft you can
              edit before sending. It won’t create a project or start any work.
            </p>

            <form onSubmit={handleExplore} className="mt-6 flex flex-col gap-3">
              <textarea
                autoFocus
                rows={7}
                maxLength={MAX_PITCH_CHARS}
                value={pitch}
                disabled={architecting}
                onChange={(e) => setPitch(e.target.value)}
                onKeyDown={(e) => {
                  // Keep plain Enter local to the textarea, not the onboarding wizard.
                  if (e.key === "Enter") e.stopPropagation()
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    handleExplore()
                  }
                }}
                placeholder="Could we make a drum machine that plays the rhythm of my typing?"
                aria-label="Describe your idea"
                className="w-full resize-y rounded-[10px] border p-4 text-[14px] leading-relaxed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
                style={{
                  backgroundColor: "var(--dock-panel, #0e0e10)",
                  borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
                  color: "var(--dock-ink, #ededef)",
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={architecting}
                    onClick={() => setPitch(EXAMPLE_PITCH)}
                    className="font-mono text-[11px] underline underline-offset-[3px] hover:text-[var(--dock-ink)]"
                    style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
                  >
                    Try example pitch
                  </button>
                  <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
                    {pitch.length}/{MAX_PITCH_CHARS}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={architecting}
                  className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                >
                  Explore with {displayChief} →
                </button>
                <button
                  type="button"
                  onClick={() => void handleStart()}
                  disabled={architecting || pitch.trim().length < 12}
                  className="rounded-lg border border-white/20 px-4 py-2 text-[14px] hover:bg-white/5 disabled:opacity-50 [@media(pointer:coarse)]:min-h-[44px]"
                >
                  {architecting ? "Building your launch plan…" : "Launch venture"}
                </button>
              </div>

              {error && (
                <p role="alert" className="text-[13px]" style={{ color: "#f0b9b9" }}>
                  {error}
                </p>
              )}
            </form>
          </section>

          {/* Right pane: What Dock builds from your message */}
          <aside
            className="rounded-[10px] border p-6"
            style={{
              backgroundColor: "var(--dock-panel, #0e0e10)",
              borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-mono text-[11px] uppercase tracking-[0.06em]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                Venture blueprint
              </span>
              <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
                {architecting ? "Synthesizing…" : "Optional"}
              </span>
            </div>

            <p
              className="mt-3 text-[13.5px] leading-relaxed"
              style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            >
              Ready to build a business? Write a pitch (at least 12 characters) and choose
              Launch venture to create a project and have {displayChief} draft a plan:
            </p>

            <dl
              className="mt-5 divide-y text-[13.5px]"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              {[
                ["Company name & thesis", "Working name options and crisp 1-line positioning"],
                ["Exact first buyer (ICP)", "Who has the urgent pain and budget today"],
                ["Week-1 paid wedge", "The narrowest deliverable you can ship and charge for first"],
                ["#1 risk to solve first", "Regulatory, legal, or distribution blocker flagged up front"],
                ["4 tailored swarm missions", "Mission #1 staged immediately as a $0 draft ready to run"],
              ].map(([label, desc]) => (
                <div
                  key={label}
                  className="grid grid-cols-1 gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[170px_1fr]"
                  style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
                >
                  <dt className="font-mono text-[11.5px]" style={{ color: "var(--dock-ink-2, #a1a1a8)" }}>
                    {label}
                  </dt>
                  <dd style={{ color: "#6b6b73" }}>{desc}</dd>
                </div>
              ))}
            </dl>
          </aside>
        </div>
      </div>
    </main>
  )
}

function ActiveStudioView({
  session,
  displayChief,
  onLaunchWorkspace,
}: {
  session: ActiveSession
  displayChief: string
  onLaunchWorkspace: () => void
}) {
  const [input, setInput] = useState("")
  const [refining, setRefining] = useState(false)
  const [savingName, setSavingName] = useState(false)
  const [blueprint, setBlueprint] = useState({
    companyName: session.name,
    tagline: session.architect.oneLiner,
    icp: session.architect.icp,
    offer: session.architect.wedgeOffer,
    pricing: session.architect.pricing,
    advantage: session.architect.advantage,
    biggestRisk: session.architect.biggestRisk,
    nameOptions: session.architect.nameOptions,
    missions: session.architect.missions.map((m, i) => ({
      ...m,
      linkedBriefId: i === 0 ? session.firstBriefId : null,
    })),
  })

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat/stream",
        body: {
          ...(session.conversationId ? { conversationId: session.conversationId } : {}),
          agent: CHIEF_RUNTIME_KEY,
        },
      }),
    [session.conversationId],
  )

  const { messages, sendMessage, status, error } = useChat({
    id: `venture-studio-${session.projectId}`,
    messages: session.initialMessages,
    transport,
    onFinish: async () => {
      if (!session.conversationId) return
      setRefining(true)
      try {
        const res = await fetch(
          `/api/ventures/${encodeURIComponent(session.projectId)}/refine`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId: session.conversationId }),
          },
        )
        if (!res.ok) return
        const data = (await res.json()) as {
          updated?: boolean
          playbook?: HydratedVenturePlaybook | null
        }
        if (data.playbook) {
          const s = data.playbook.state
          setBlueprint((prev) => ({
            ...prev,
            companyName: s.companyName || data.playbook!.name || prev.companyName,
            tagline: s.tagline || data.playbook!.goal || prev.tagline,
            icp: s.icp || prev.icp,
            offer: s.offer || prev.offer,
            pricing: s.pricing || prev.pricing,
            advantage: s.advantage || prev.advantage,
            biggestRisk: s.biggestRisk || prev.biggestRisk,
            missions:
              s.customMissions && s.customMissions.length > 0
                ? s.customMissions.map((m) => ({
                    ...m,
                    linkedBriefId:
                      s.customMissionBriefIds?.[m.id] ?? m.linkedBriefId ?? null,
                  }))
                : prev.missions,
          }))
        }
      } catch {
        // Non-fatal
      } finally {
        setRefining(false)
      }
    },
  })

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, status])

  useEffect(() => {
    setTimeout(() => textareaRef.current?.focus(), 60)
  }, [])

  const busy = status === "submitted" || status === "streaming"

  async function handleSend(e?: FormEvent) {
    e?.preventDefault()
    const text = input.trim()
    if (!text || busy) return
    setInput("")
    await sendMessage({ text }).catch(() => null)
  }

  async function pickName(nameOption: string) {
    if (savingName || nameOption === blueprint.companyName) return
    setSavingName(true)
    setBlueprint((prev) => ({ ...prev, companyName: nameOption }))
    await fetch(`/api/ventures/${encodeURIComponent(session.projectId)}/playbook`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyName: nameOption }),
    }).catch(() => null)
    setSavingName(false)
  }

  return (
    <main
      className="min-h-screen w-full"
      style={{
        backgroundColor: "var(--dock-canvas, #0a0a0b)",
        color: "var(--dock-ink, #ededef)",
      }}
    >
      <div className="mx-auto flex min-h-screen max-w-[1280px] flex-col px-5 py-6 sm:px-8">
        {/* Top bar */}
        <header
          className="flex flex-wrap items-center justify-between gap-3 border-b pb-4"
          style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
        >
          <div className="flex items-center gap-2.5">
            <span
              className="inline-block h-[6px] w-[6px] rounded-full"
              style={{ backgroundColor: "var(--dock-ready, oklch(0.82 0.1 200))" }}
              aria-hidden
            />
            <span className="text-[15px] font-semibold" style={{ color: "var(--dock-ink, #ededef)" }}>
              {blueprint.companyName}
            </span>
            <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
              · Venture live · Mission #1 staged ($0 draft)
            </span>
          </div>

          <button
            type="button"
            onClick={onLaunchWorkspace}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
          >
            Launch workspace &amp; run Mission #1 →
          </button>
        </header>

        {/* 1fr / 1.05fr split: Live Co-Founder Chat LEFT, Live Venture Blueprint RIGHT */}
        <div className="mt-6 grid flex-1 grid-cols-1 gap-6 lg:grid-cols-[1fr_1.05fr] lg:items-start">
          {/* LEFT: Live Chief of Staff conversation */}
          <section
            aria-label="Co-founder conversation"
            className="flex flex-col rounded-[10px] border"
            style={{
              backgroundColor: "var(--dock-panel, #0e0e10)",
              borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 border-b px-4 py-3"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <span
                className="font-mono text-[11px] uppercase tracking-[0.06em]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                {displayChief} · Iron out the plan
              </span>
              <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
                Updates blueprint live →
              </span>
            </div>

            <div
              ref={scrollRef}
              className="flex max-h-[520px] min-h-[340px] flex-col gap-3.5 overflow-y-auto px-4 py-4"
            >
              {messages.map((msg) => {
                const isUser = msg.role === "user"
                const rawText = getText(msg)
                const visible = isUser ? rawText : stripBriefBlocks(rawText)
                if (!visible.trim()) return null
                return (
                  <div key={msg.id} className="flex flex-col gap-1">
                    <span
                      className="font-mono text-[10.5px] uppercase tracking-[0.05em]"
                      style={{
                        color: isUser
                          ? "var(--dock-ink-2, #a1a1a8)"
                          : "var(--dock-ready, oklch(0.82 0.1 200))",
                      }}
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

              {busy && (
                <div
                  className="flex items-center gap-2 font-mono text-[11px]"
                  style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
                >
                  <span
                    className="inline-block h-2 w-2 animate-pulse rounded-full"
                    style={{ backgroundColor: "var(--dock-ready, oklch(0.82 0.1 200))" }}
                    aria-hidden
                  />
                  <span>{displayChief} is thinking…</span>
                </div>
              )}

              {error && (
                <p role="alert" className="text-[12.5px]" style={{ color: "#f0b9b9" }}>
                  {error.message || "Could not reach Chief of Staff."}
                </p>
              )}
            </div>

            <form
              onSubmit={(e) => void handleSend(e)}
              className="flex items-end gap-2 border-t px-4 py-3"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <textarea
                ref={textareaRef}
                rows={2}
                value={input}
                disabled={busy}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void handleSend()
                  }
                }}
                placeholder={`Reply to ${displayChief} — lock partners, target providers, pricing, or goals…`}
                aria-label={`Reply to ${displayChief}`}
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
                  color: "var(--dock-ink, #ededef)",
                }}
              >
                Send
              </button>
            </form>
          </section>

          {/* RIGHT: Live Venture Blueprint */}
          <aside
            aria-label="Live venture blueprint"
            className="flex flex-col gap-5 rounded-[10px] border p-5"
            style={{
              backgroundColor: "var(--dock-panel, #0e0e10)",
              borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="font-mono text-[11px] uppercase tracking-[0.06em]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                Live venture blueprint
              </span>
              <span
                className="font-mono text-[11px]"
                style={{
                  color: refining
                    ? "var(--dock-ready, oklch(0.82 0.1 200))"
                    : "#6b6b73",
                }}
              >
                {refining ? "Syncing from chat…" : "Synced with Chief"}
              </span>
            </div>

            {/* Name options */}
            <div>
              <h2 className="text-[20px] font-semibold tracking-[-0.02em]">
                {blueprint.companyName}
              </h2>
              <p className="mt-1 text-[13.5px] leading-relaxed" style={{ color: "var(--dock-ink-2, #a1a1a8)" }}>
                {blueprint.tagline}
              </p>
              {blueprint.nameOptions.length > 1 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10.5px]" style={{ color: "#6b6b73" }}>
                    Names:
                  </span>
                  {blueprint.nameOptions.map((opt) => {
                    const active = opt === blueprint.companyName
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => void pickName(opt)}
                        className="rounded-[6px] border px-2 py-0.5 font-mono text-[11px] transition-colors hover:bg-white/[0.04]"
                        style={{
                          borderColor: active
                            ? "var(--dock-line-2, rgba(255, 255, 255, 0.28))"
                            : "var(--dock-line, rgba(255, 255, 255, 0.08))",
                          backgroundColor: active ? "rgba(255, 255, 255, 0.06)" : "transparent",
                          color: active ? "var(--dock-ink, #ededef)" : "var(--dock-ink-2, #a1a1a8)",
                        }}
                      >
                        {opt}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Structured thesis fields */}
            <dl
              className="divide-y rounded-[8px] border px-3.5 text-[13px]"
              style={{
                backgroundColor: "var(--dock-canvas, #0a0a0b)",
                borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
              }}
            >
              {[
                ["First buyer (ICP)", blueprint.icp, "var(--dock-ink, #ededef)"],
                ["Week-1 paid wedge", blueprint.offer, "var(--dock-ink, #ededef)"],
                ["Pricing model", blueprint.pricing, "var(--dock-ink, #ededef)"],
                ["Unfair angle", blueprint.advantage, "var(--dock-ink-2, #a1a1a8)"],
                ["Key risk to solve", blueprint.biggestRisk, "#e8c488"],
              ].map(([label, val, color]) => (
                <div
                  key={label}
                  className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[132px_1fr]"
                  style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
                >
                  <dt className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
                    {label}
                  </dt>
                  <dd className="[overflow-wrap:anywhere]" style={{ color }}>
                    {val}
                  </dd>
                </div>
              ))}
            </dl>

            {/* Bespoke swarm missions */}
            <div>
              <span
                className="font-mono text-[11px] uppercase tracking-[0.06em]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                First {blueprint.missions.length} agent missions
              </span>
              <ol className="mt-2.5 flex flex-col gap-2">
                {blueprint.missions.map((m, idx) => (
                  <li
                    key={m.id}
                    className="rounded-[8px] border px-3.5 py-2.5"
                    style={{
                      backgroundColor: "var(--dock-canvas, #0a0a0b)",
                      borderColor:
                        idx === 0
                          ? "var(--dock-line-2, rgba(255, 255, 255, 0.16))"
                          : "var(--dock-line, rgba(255, 255, 255, 0.08))",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-medium" style={{ color: "var(--dock-ink, #ededef)" }}>
                        0{idx + 1}. {m.title}
                      </span>
                      <span
                        className="font-mono text-[10.5px]"
                        style={{
                          color:
                            idx === 0 && m.linkedBriefId
                              ? "var(--dock-ready, oklch(0.82 0.1 200))"
                              : "#6b6b73",
                        }}
                      >
                        {idx === 0 && m.linkedBriefId ? "Staged · $0 draft" : m.stageId}
                      </span>
                    </div>
                    {m.description && (
                      <p className="mt-0.5 text-[12px]" style={{ color: "var(--dock-ink-2, #a1a1a8)" }}>
                        {m.description}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </aside>
        </div>
      </div>
    </main>
  )
}
