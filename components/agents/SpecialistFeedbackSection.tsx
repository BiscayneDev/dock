"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { AgentData } from "@/app/api/agents/route"
import { MAX_CRAFT_RULE_CHARS, type CraftLessonEntry } from "@/lib/specialist-craft"

interface SpecialistFeedbackSectionProps {
  agents: AgentData[]
  preselectedAgent?: string | null
  onClearPreselected?: () => void
}

export function SpecialistFeedbackSection({
  agents,
  preselectedAgent,
  onClearPreselected,
}: SpecialistFeedbackSectionProps) {
  const [lessons, setLessons] = useState<CraftLessonEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [targetKey, setTargetKey] = useState<string>("team")
  const [ruleInput, setRuleInput] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const loadLessons = useCallback(async () => {
    try {
      const res = await fetch("/api/agents/feedback", { cache: "no-store" })
      if (!res.ok) return
      const payload = (await res.json()) as { lessons?: CraftLessonEntry[] }
      if (Array.isArray(payload.lessons)) {
        setLessons(payload.lessons)
      }
    } catch {
      // Keep quiet on initial load failure
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadLessons()
  }, [loadLessons])

  useEffect(() => {
    if (!preselectedAgent) return
    setTargetKey(preselectedAgent)
    const el = inputRef.current
    if (el) {
      el.focus()
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" })
    }
    onClearPreselected?.()
  }, [preselectedAgent, onClearPreselected])

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = ruleInput.trim()
    if (trimmed.length < 6) {
      setError("Enter a concise rule (at least 6 characters).")
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch("/api/agents/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentKey: targetKey, rule: trimmed }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        lesson?: CraftLessonEntry
        error?: string
      }
      if (!res.ok || !payload.lesson) {
        throw new Error(payload.error ?? "Could not save craft rule.")
      }
      const added = payload.lesson
      setLessons((prev) => [added, ...prev.filter((item) => item.id !== added.id)])
      setRuleInput("")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save craft rule.")
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDelete(id: string) {
    try {
      const res = await fetch(`/api/agents/feedback?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      })
      if (!res.ok) return
      setLessons((prev) => prev.filter((item) => item.id !== id))
    } catch {
      // Ignore transient delete failures
    }
  }

  function labelForAgentKey(key: string): string {
    if (key === "team") return "All specialists"
    const match = agents.find((a) => (a.runtimeAgent ?? a.id) === key)
    return match ? `${match.name} (@${key})` : `@${key}`
  }

  return (
    <section
      aria-labelledby="craft-feedback-heading"
      className="mt-10 rounded-[10px]"
      style={{
        backgroundColor: "var(--dock-panel)",
        border: "1px solid var(--dock-line-2)",
      }}
    >
      <div
        className="flex flex-col gap-1 px-5 py-4 sm:flex-row sm:items-baseline sm:justify-between"
        style={{ borderBottom: "1px solid var(--dock-line)" }}
      >
        <div>
          <h2
            id="craft-feedback-heading"
            className="text-[15px] font-medium"
            style={{ color: "var(--dock-ink)" }}
          >
            Craft standards &amp; feedback loop
          </h2>
          <p className="mt-1 text-[13px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
            Standing corrections and Inbox review notes compound automatically into future swarm runs.
          </p>
        </div>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
          {loading ? "Syncing..." : `${lessons.length} active ${lessons.length === 1 ? "rule" : "rules"}`}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="p-5">
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <label className="sr-only" htmlFor="craft-target-select">
            Target specialist
          </label>
          <select
            id="craft-target-select"
            value={targetKey}
            onChange={(e) => setTargetKey(e.target.value)}
            className="min-h-[40px] shrink-0 rounded-[8px] px-3 py-2 font-mono text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              backgroundColor: "var(--dock-canvas)",
              border: "1px solid var(--dock-control-line)",
              color: "var(--dock-ink)",
            }}
          >
            <option value="team">All specialists</option>
            {agents.map((agent) => {
              const handle = agent.runtimeAgent ?? agent.id
              return (
                <option key={agent.dbId ?? handle} value={handle}>
                  {agent.name} (@{handle})
                </option>
              )
            })}
          </select>

          <label className="sr-only" htmlFor="craft-rule-input">
            Standing craft rule
          </label>
          <input
            ref={inputRef}
            id="craft-rule-input"
            type="text"
            maxLength={MAX_CRAFT_RULE_CHARS}
            value={ruleInput}
            onChange={(e) => setRuleInput(e.target.value)}
            placeholder="e.g. Builder writes pure modules in lib/ with zero runtime imports so node --test runs directly."
            className="min-h-[40px] min-w-0 flex-1 rounded-[8px] px-3 py-2 text-[13.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              backgroundColor: "var(--dock-canvas)",
              border: "1px solid var(--dock-control-line)",
              color: "var(--dock-ink)",
            }}
          />

          <button
            type="submit"
            disabled={submitting || ruleInput.trim().length < 6}
            className="min-h-[40px] shrink-0 rounded-[8px] px-3.5 text-[13px] font-medium transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              border: "1px solid var(--dock-line-2)",
              backgroundColor: "var(--dock-canvas)",
              color: "var(--dock-ink)",
            }}
          >
            {submitting ? "Saving..." : "Add rule"}
          </button>
        </div>

        {error && (
          <p className="mt-2.5 text-[12.5px]" style={{ color: "#f0b9b9" }}>
            {error}
          </p>
        )}
      </form>

      {lessons.length > 0 && (
        <ul
          className="divide-y px-5 pb-4"
          style={{ borderColor: "var(--dock-line)" }}
        >
          {lessons.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-3 py-3 first:pt-1"
              style={{ borderColor: "var(--dock-line)" }}
            >
              <div className="min-w-0 flex-1">
                <span
                  className="inline-block rounded-[5px] px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    border: "1px solid var(--dock-line)",
                    color: "var(--dock-ink-2)",
                  }}
                >
                  {labelForAgentKey(item.agentKey)}
                </span>
                <p
                  className="mt-1.5 text-[13.5px] leading-[1.5]"
                  style={{ color: "var(--dock-ink)" }}
                >
                  {item.rule}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleDelete(item.id)}
                className="min-h-[32px] shrink-0 rounded-[6px] px-2.5 text-[12px] transition-colors hover:text-[var(--dock-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  border: "1px solid var(--dock-line)",
                  color: "var(--dock-ink-2)",
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
