"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import type { AgentData } from "@/app/api/agents/route"
import { deriveMonogram } from "@/lib/swarm-roster"
import { archetypeBadgeLabel, resolveSpecialistArchetype } from "@/lib/specialist-craft"
import { SpecialistFeedbackSection } from "@/components/agents/SpecialistFeedbackSection"

function emptySubscribe() {
  return () => {}
}

function formatToday(): string {
  return new Date().toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  })
}

function formatBudget(budget?: number): string | null {
  if (typeof budget !== "number" || !Number.isFinite(budget)) return null
  const formatted = Number.isInteger(budget)
    ? String(budget)
    : budget.toFixed(2)
  return `$${formatted}/mo`
}

function getAgentMonogram(agent: AgentData): string {
  if (agent.isChief) return "CS"
  if (agent.monogram && agent.monogram.trim().length >= 2) {
    return agent.monogram.trim().slice(0, 2).toUpperCase()
  }
  return deriveMonogram({
    kind: agent.isChief ? "chief_of_staff" : "subagent",
    display_name: agent.name,
    runtime_agent: agent.runtimeAgent ?? agent.id,
  })
}

// ── Monogram Badge ───────────────────────────────────────────────────────────

function MonogramBadge({
  code,
  prominent = false,
}: {
  code: string
  prominent?: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-[8px] font-mono text-[11px] font-medium tracking-[0.04em] select-none ${
        prominent ? "h-9 w-9" : "h-8 w-8"
      }`}
      style={{
        backgroundColor: "var(--dock-canvas)",
        border: "1px solid var(--dock-line-2)",
        color: "var(--dock-ink)",
      }}
    >
      {code}
    </span>
  )
}

// ── Agent Form Modal ─────────────────────────────────────────────────────────

interface AgentFormPayload {
  name: string
  role: string
  description: string
  budget: number | null
  tags: string[]
}

interface AgentModalProps {
  agent: AgentData | null // null = create specialist
  onClose: () => void
  onSave: (payload: AgentFormPayload) => Promise<void>
}

function AgentModal({ agent, onClose, onSave }: AgentModalProps) {
  const isCreate = agent === null
  const isChief = Boolean(agent?.isChief)

  const [name, setName] = useState(agent?.name ?? "")
  const [role, setRole] = useState(
    agent?.role ?? (isChief ? "Chief of Staff" : ""),
  )
  const [description, setDescription] = useState(agent?.description ?? "")
  const [budgetInput, setBudgetInput] = useState(
    typeof agent?.budget === "number" ? String(agent.budget) : isCreate ? "25" : "",
  )
  const [tagsInput, setTagsInput] = useState(agent?.tags?.join(", ") ?? "")
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) {
        onClose()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [onClose, saving])

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)

    const trimmedBudget = budgetInput.trim()
    let parsedBudget: number | null = null
    if (trimmedBudget !== "") {
      const num = Number(trimmedBudget)
      if (!Number.isFinite(num) || num < 0 || num > 100_000) {
        setFormError("Monthly cap must be between $0 and $100,000.")
        return
      }
      parsedBudget = Math.round(num * 100) / 100
    }

    const tags = tagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)

    setSaving(true)
    try {
      await onSave({
        name: name.trim(),
        role: role.trim(),
        description: description.trim(),
        budget: parsedBudget,
        tags,
      })
      onClose()
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not save agent changes.",
      )
    } finally {
      setSaving(false)
    }
  }

  const fieldStyle = {
    backgroundColor: "var(--dock-canvas)",
    border: "1px solid var(--dock-control-line)",
    color: "var(--dock-ink)",
  } as const

  const previewMonogram = isChief
    ? "CS"
    : deriveMonogram({
        kind: "subagent",
        display_name: name || "Agent",
        runtime_agent: agent?.runtimeAgent ?? agent?.id ?? "",
      })

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(10, 10, 11, 0.82)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
    >
      <div
        className="w-full max-w-[480px] rounded-[10px]"
        style={{
          backgroundColor: "var(--dock-panel)",
          border: "1px solid var(--dock-line-2)",
          color: "var(--dock-ink)",
        }}
      >
        <div
          className="flex items-center justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--dock-line)" }}
        >
          <div className="flex items-center gap-3">
            <MonogramBadge code={previewMonogram} />
            <div>
              <h2
                id="agent-modal-title"
                className="text-[15px] font-medium"
                style={{ color: "var(--dock-ink)" }}
              >
                {isCreate
                  ? "Add specialist"
                  : isChief
                    ? `Edit Chief of Staff`
                    : `Edit ${agent.name}`}
              </h2>
              <p
                className="font-mono text-[11px]"
                style={{ color: "#6b6b73" }}
              >
                {isCreate
                  ? "Creates a workspace specialist in Supabase"
                  : `@${agent.runtimeAgent ?? agent.id}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-[36px] rounded-[8px] px-2.5 text-[13px] transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
            style={{
              border: "1px solid var(--dock-line-2)",
              color: "var(--dock-ink-2)",
              backgroundColor: "transparent",
            }}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_150px]">
            <div>
              <label
                htmlFor="agent-name-input"
                className="mb-1.5 block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Name
              </label>
              <input
                id="agent-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={24}
                required
                placeholder="e.g. Legal Counsel"
                className="min-h-[40px] w-full rounded-[8px] px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
                style={fieldStyle}
              />
            </div>

            <div>
              <label
                htmlFor="agent-budget-input"
                className="mb-1.5 block font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Monthly cap (USD)
              </label>
              <input
                id="agent-budget-input"
                type="number"
                min={0}
                max={100000}
                step="1"
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                placeholder="25"
                className="min-h-[40px] w-full rounded-[8px] px-3 py-2 font-mono text-[14px] tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
                style={fieldStyle}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="agent-role-input"
              className="mb-1.5 block font-mono text-[11px]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Role
            </label>
            <input
              id="agent-role-input"
              type="text"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              maxLength={120}
              placeholder="e.g. Contracts, terms & regulatory review"
              className="min-h-[40px] w-full rounded-[8px] px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
              style={fieldStyle}
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <label
                htmlFor="agent-persona-input"
                className="font-mono text-[11px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Persona & operating brief
              </label>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "#6b6b73" }}
              >
                {description.length}/4000
              </span>
            </div>
            <textarea
              id="agent-persona-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={4000}
              rows={4}
              placeholder="Describe what this agent owns, what sources or tools it uses, and when it should pause for approval."
              className="w-full resize-y rounded-[8px] px-3 py-2 text-[14px] leading-[1.5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
              style={fieldStyle}
            />
          </div>

          <div>
            <label
              htmlFor="agent-tags-input"
              className="mb-1.5 block font-mono text-[11px]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Scope tags (comma-separated)
            </label>
            <input
              id="agent-tags-input"
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="research, pricing, compliance"
              className="min-h-[40px] w-full rounded-[8px] px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
              style={fieldStyle}
            />
          </div>

          {formError && (
            <p
              role="alert"
              className="rounded-[8px] px-3 py-2 text-[13px]"
              style={{
                border: "1px solid var(--dock-line-2)",
                backgroundColor: "var(--dock-canvas)",
                color: "#f0b9b9",
              }}
            >
              {formError}
            </p>
          )}

          <div
            className="flex flex-wrap items-center justify-end gap-2 pt-2"
            style={{ borderTop: "1px solid var(--dock-line)" }}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="min-h-[36px] rounded-[8px] px-3.5 text-[13.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
              style={{
                border: "1px solid var(--dock-line-2)",
                backgroundColor: "transparent",
                color: "var(--dock-ink-2)",
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
            >
              {saving
                ? "Saving..."
                : isCreate
                  ? "Add specialist"
                  : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── Remove Confirmation Modal ────────────────────────────────────────────────

interface RemoveModalProps {
  agent: AgentData
  onClose: () => void
  onConfirm: () => Promise<void>
}

function RemoveModal({ agent, onClose, onConfirm }: RemoveModalProps) {
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !removing) {
        onClose()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [onClose, removing])

  async function handleConfirm() {
    setRemoving(true)
    setRemoveError(null)
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setRemoveError(
        err instanceof Error ? err.message : "Could not remove specialist.",
      )
    } finally {
      setRemoving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="remove-agent-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(10, 10, 11, 0.82)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !removing) onClose()
      }}
    >
      <div
        className="w-full max-w-[400px] space-y-4 rounded-[10px] p-5"
        style={{
          backgroundColor: "var(--dock-panel)",
          border: "1px solid var(--dock-line-2)",
          color: "var(--dock-ink)",
        }}
      >
        <div className="flex items-center gap-3">
          <MonogramBadge code={getAgentMonogram(agent)} />
          <div>
            <h2
              id="remove-agent-title"
              className="text-[15px] font-medium"
              style={{ color: "var(--dock-ink)" }}
            >
              Remove {agent.name}?
            </h2>
            <p
              className="font-mono text-[11px]"
              style={{ color: "#6b6b73" }}
            >
              @{agent.runtimeAgent ?? agent.id}
            </p>
          </div>
        </div>

        <p
          className="text-[14px] leading-[1.5]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          This removes the specialist from your active swarm roster. Existing
          conversations and run logs remain intact.
        </p>

        {removeError && (
          <p
            role="alert"
            className="rounded-[8px] px-3 py-2 text-[13px]"
            style={{
              border: "1px solid var(--dock-line-2)",
              backgroundColor: "var(--dock-canvas)",
              color: "#f0b9b9",
            }}
          >
            {removeError}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={removing}
            className="min-h-[36px] rounded-[8px] px-3.5 text-[13.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
            style={{
              border: "1px solid var(--dock-line-2)",
              backgroundColor: "transparent",
              color: "var(--dock-ink-2)",
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={removing}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
          >
            {removing ? "Removing..." : "Remove specialist"}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Main Agents Workstation Page ─────────────────────────────────────────────

export default function AgentsPage() {
  const [agents, setAgents] = useState<AgentData[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)

  // Modal state: undefined = closed, null = create specialist, AgentData = edit
  const [editTarget, setEditTarget] = useState<AgentData | null | undefined>(
    undefined,
  )
  const [removeTarget, setRemoveTarget] = useState<AgentData | null>(null)
  const [coachTargetKey, setCoachTargetKey] = useState<string | null>(null)

  const todayLabel = useSyncExternalStore(emptySubscribe, formatToday, () => "")

  const reloadRoster = useCallback(async () => {
    const res = await fetch("/api/agents", { cache: "no-store" })
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(payload.error ?? `Request failed (${res.status})`)
    }
    const data = (await res.json()) as AgentData[]
    setAgents(Array.isArray(data) ? data : [])
    setLoadError(null)
  }, [])

  useEffect(() => {
    let active = true
    fetch("/api/agents", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as {
            error?: string
          }
          throw new Error(payload.error ?? `Request failed (${res.status})`)
        }
        return (await res.json()) as AgentData[]
      })
      .then((data) => {
        if (!active) return
        setAgents(Array.isArray(data) ? data : [])
        setLoadError(null)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!active) return
        setLoadError(
          err instanceof Error ? err.message : "Could not load swarm roster.",
        )
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function handleSaveAgent(payload: AgentFormPayload) {
    if (editTarget === null) {
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: payload.name,
          role: payload.role,
          description: payload.description,
          budget: payload.budget ?? undefined,
          tags: payload.tags,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as AgentData & {
        error?: string
      }
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to create specialist.")
      }
      setAgents((prev) => [...prev, data])
      return
    }

    if (editTarget) {
      const res = await fetch("/api/agents", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dbId: editTarget.dbId,
          id: editTarget.id,
          name: payload.name,
          role: payload.role,
          description: payload.description,
          budget: payload.budget,
          tags: payload.tags,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as AgentData & {
        error?: string
      }
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to update agent.")
      }
      setAgents((prev) =>
        prev.map((item) => {
          if (editTarget.dbId && item.dbId === editTarget.dbId) return data
          if (!editTarget.dbId && item.id === editTarget.id) return data
          return item
        }),
      )
    }
  }

  async function handleRemoveAgent(agent: AgentData) {
    const targetKey = agent.dbId ?? agent.id
    const res = await fetch(
      `/api/agents?id=${encodeURIComponent(targetKey)}`,
      { method: "DELETE" },
    )
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      error?: string
    }
    if (!res.ok) {
      throw new Error(data.error ?? "Failed to remove specialist.")
    }
    setAgents((prev) =>
      prev.filter((item) =>
        agent.dbId ? item.dbId !== agent.dbId : item.id !== agent.id,
      ),
    )
  }

  async function handleRestoreDefaults() {
    setRestoring(true)
    setLoadError(null)
    try {
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "seed-defaults" }),
      })
      const data = (await res.json().catch(() => ({}))) as
        | AgentData[]
        | { error?: string }
      if (!res.ok || !Array.isArray(data)) {
        const message =
          !Array.isArray(data) && data.error
            ? data.error
            : "Could not restore default specialists."
        throw new Error(message)
      }
      setAgents(data)
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Could not restore default specialists.",
      )
    } finally {
      setRestoring(false)
    }
  }

  const chief = agents.find((a) => a.isChief) ?? null
  const specialists = agents.filter((a) => !a.isChief)
  const chiefBudgetLabel = formatBudget(chief?.budget)

  const totalMonthlyCap = agents.reduce(
    (sum, a) =>
      typeof a.budget === "number" && Number.isFinite(a.budget)
        ? sum + a.budget
        : sum,
    0,
  )

  return (
    <div
      className="mx-auto max-w-[920px] px-4 pb-20 pt-2 sm:px-6 lg:px-8"
      style={{ color: "var(--dock-ink)" }}
    >
      {/* Top status bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span
          className="inline-flex items-center gap-2 rounded-full px-3 py-1 font-mono text-[11px] tabular-nums"
          style={{
            backgroundColor: "var(--dock-panel)",
            border: "1px solid var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          <span
            aria-hidden="true"
            className="h-[5px] w-[5px] rounded-full"
            style={{ backgroundColor: "var(--dock-ready)" }}
          />
          {loading
            ? "Loading swarm roster..."
            : `Swarm roster · ${specialists.length} ${
                specialists.length === 1 ? "specialist" : "specialists"
              }`}
        </span>

        {todayLabel && (
          <span
            className="font-mono text-[11px]"
            style={{ color: "#6b6b73" }}
          >
            {todayLabel}
          </span>
        )}
      </div>

      {/* Header + primary actions */}
      <header className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1
            className="dock-entry-title mb-0"
            style={{ color: "var(--dock-ink)" }}
          >
            Agents
          </h1>
          <p
            className="mt-2 max-w-[62ch] text-[14px] leading-[1.5]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Your Chief of Staff decomposes briefs into parallel specialist runs.
            Edit roles, personas, and monthly caps here.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {!loading && specialists.length < 4 && (
            <button
              type="button"
              onClick={handleRestoreDefaults}
              disabled={restoring}
              className="min-h-[36px] rounded-[8px] px-3 text-[13.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
              style={{
                border: "1px solid var(--dock-line-2)",
                backgroundColor: "var(--dock-panel)",
                color: "var(--dock-ink)",
              }}
            >
              {restoring ? "Restoring crew..." : "Restore default crew"}
            </button>
          )}

          <button
            type="button"
            onClick={() => setEditTarget(null)}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
          >
            Add specialist
          </button>
        </div>
      </header>

      {loadError && (
        <div
          role="alert"
          className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3 text-[13.5px]"
          style={{
            backgroundColor: "var(--dock-panel)",
            border: "1px solid var(--dock-line-2)",
            color: "#f0b9b9",
          }}
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              reloadRoster().finally(() => setLoading(false))
            }}
            className="min-h-[32px] rounded-[8px] px-3 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
            style={{
              border: "1px solid var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Lead Card — Chief of Staff */}
      <section aria-labelledby="chief-section-heading" className="mt-8">
        <div className="mb-2.5 flex items-center justify-between">
          <h2
            id="chief-section-heading"
            className="font-mono text-[11px]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Lead orchestrator
          </h2>
          {totalMonthlyCap > 0 && (
            <span
              className="font-mono text-[11px] tabular-nums"
              style={{ color: "#6b6b73" }}
            >
              Combined monthly cap · ${totalMonthlyCap}/mo
            </span>
          )}
        </div>

        {loading ? (
          <div
            aria-busy="true"
            className="rounded-[10px] p-5"
            style={{
              backgroundColor: "var(--dock-panel)",
              border: "1px solid var(--dock-line-2)",
            }}
          >
            <p
              className="font-mono text-[11px]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Loading Chief of Staff configuration...
            </p>
          </div>
        ) : chief ? (
          <article
            className="rounded-[10px]"
            style={{
              backgroundColor: "var(--dock-panel)",
              border: "1px solid var(--dock-line-2)",
            }}
          >
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 items-start gap-3.5">
                <MonogramBadge code="CS" prominent />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3
                      className="text-[18px] font-medium tracking-[-0.015em]"
                      style={{ color: "var(--dock-ink)" }}
                    >
                      {chief.name}
                    </h3>
                    <span
                      className="rounded-[6px] px-2 py-0.5 font-mono text-[11px]"
                      style={{
                        border: "1px solid var(--dock-line-2)",
                        color: "var(--dock-ink-2)",
                      }}
                    >
                      Chief of Staff
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px]"
                      style={{
                        border: "1px solid var(--dock-line)",
                        color: "var(--dock-ink)",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-[5px] w-[5px] rounded-full"
                        style={{ backgroundColor: "var(--dock-ready)" }}
                      />
                      Ready
                    </span>
                    {chiefBudgetLabel && (
                      <span
                        className="font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        {chiefBudgetLabel}
                      </span>
                    )}
                  </div>

                  {chief.role &&
                    chief.role.toLowerCase() !== "chief of staff" && (
                      <p
                        className="mt-1 text-[13px]"
                        style={{ color: "var(--dock-ink-2)" }}
                      >
                        {chief.role}
                      </p>
                    )}

                  <p
                    className="mt-2.5 max-w-[68ch] text-[14px] leading-[1.55]"
                    style={{ color: "var(--dock-ink-2)" }}
                  >
                    {chief.description ||
                      "Coordinates projects, decomposes venture briefs into specialist runs, and pauses before external commitments."}
                  </p>

                  {chief.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {chief.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-[6px] px-2 py-0.5 font-mono text-[11px]"
                          style={{
                            border: "1px solid var(--dock-line)",
                            color: "#6b6b73",
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(chief)}
                  className="min-h-[36px] rounded-[8px] px-3 text-[13.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
                  style={{
                    border: "1px solid var(--dock-line-2)",
                    backgroundColor: "transparent",
                    color: "var(--dock-ink)",
                  }}
                >
                  Edit
                </button>
                <Link
                  href="/assistant"
                  className="min-h-[36px] inline-flex items-center justify-center rounded-[8px] px-3 text-[13.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
                  style={{
                    border: "1px solid var(--dock-line-2)",
                    backgroundColor: "var(--dock-canvas)",
                    color: "var(--dock-ink)",
                  }}
                >
                  Open chat
                </Link>
              </div>
            </div>
          </article>
        ) : (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] p-5"
            style={{
              backgroundColor: "var(--dock-panel)",
              border: "1px solid var(--dock-line-2)",
            }}
          >
            <div>
              <p
                className="text-[14px] font-medium"
                style={{ color: "var(--dock-ink)" }}
              >
                No Chief of Staff configured yet
              </p>
              <p
                className="mt-1 text-[13px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Complete workspace setup to name your Chief of Staff and seed
                your default specialist crew.
              </p>
            </div>
            <Link href="/onboarding" className="dock-action">
              Finish setup
            </Link>
          </div>
        )}
      </section>

      {/* Specialist Crew Grid */}
      <section aria-labelledby="specialists-section-heading" className="mt-8">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2
            id="specialists-section-heading"
            className="font-mono text-[11px] tabular-nums"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Specialist crew · {specialists.length}
          </h2>
          <span
            className="font-mono text-[11px]"
            style={{ color: "#6b6b73" }}
          >
            Route directly in chat with @handle
          </span>
        </div>

        {loading ? (
          <div
            aria-busy="true"
            className="grid grid-cols-1 gap-3 md:grid-cols-2"
          >
            {[0, 1, 2, 3].map((slot) => (
              <div
                key={slot}
                className="rounded-[10px] p-5"
                style={{
                  backgroundColor: "var(--dock-panel)",
                  border: "1px solid var(--dock-line)",
                }}
              >
                <p
                  className="font-mono text-[11px]"
                  style={{ color: "#6b6b73" }}
                >
                  Loading specialist slot {slot + 1}...
                </p>
              </div>
            ))}
          </div>
        ) : specialists.length === 0 ? (
          <div
            className="flex flex-col items-start justify-between gap-4 rounded-[10px] p-5 sm:flex-row sm:items-center"
            style={{
              backgroundColor: "var(--dock-panel)",
              border: "1px solid var(--dock-line-2)",
            }}
          >
            <div>
              <p
                className="text-[14px] font-medium"
                style={{ color: "var(--dock-ink)" }}
              >
                No specialists in this workspace
              </p>
              <p
                className="mt-1 text-[13px]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Restore the 4-specialist default crew or add a custom role for
                your venture.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleRestoreDefaults}
                disabled={restoring}
                className="min-h-[36px] rounded-[8px] px-3 text-[13.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
                style={{
                  border: "1px solid var(--dock-line-2)",
                  backgroundColor: "transparent",
                  color: "var(--dock-ink)",
                }}
              >
                {restoring ? "Restoring crew..." : "Restore default crew"}
              </button>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="dock-action"
              >
                Add specialist
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {specialists.map((agent) => {
              const runtimeHandle = agent.runtimeAgent ?? agent.id
              const budgetLabel = formatBudget(agent.budget)
              const craftLabel = archetypeBadgeLabel(
                resolveSpecialistArchetype({
                  runtimeAgent: runtimeHandle,
                  role: agent.role,
                  tags: agent.tags,
                  isChief: agent.isChief,
                }),
              )

              return (
                <article
                  key={agent.dbId ?? agent.id}
                  className="flex flex-col justify-between rounded-[10px]"
                  style={{
                    backgroundColor: "var(--dock-panel)",
                    border: "1px solid var(--dock-line-2)",
                  }}
                >
                  <div className="p-4 sm:p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <MonogramBadge code={getAgentMonogram(agent)} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3
                              className="truncate text-[15px] font-medium"
                              style={{ color: "var(--dock-ink)" }}
                            >
                              {agent.name}
                            </h3>
                            <span
                              className="rounded-[5px] px-1.5 py-0.5 font-mono text-[11px]"
                              style={{
                                backgroundColor: "var(--dock-canvas)",
                                border: "1px solid var(--dock-line)",
                                color: "var(--dock-ink-2)",
                              }}
                            >
                              @{runtimeHandle}
                            </span>
                          </div>
                          <p
                            className="mt-0.5 text-[13px]"
                            style={{ color: "var(--dock-ink-2)" }}
                          >
                            {agent.role || "Specialist"}
                          </p>
                        </div>
                      </div>

                      <span
                        className="shrink-0 font-mono text-[11px] tabular-nums"
                        style={{
                          color: budgetLabel ? "var(--dock-ink)" : "#6b6b73",
                        }}
                      >
                        {budgetLabel ?? "No cap"}
                      </span>
                    </div>

                    <p
                      className="mt-3 line-clamp-3 text-[13.5px] leading-[1.55]"
                      style={{ color: "var(--dock-ink-2)" }}
                    >
                      {agent.description || "No operating persona specified."}
                    </p>
                    <p
                      className="mt-2.5 font-mono text-[11px]"
                      style={{ color: "#6b6b73" }}
                    >
                      {craftLabel}
                    </p>
                  </div>

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5"
                    style={{ borderTop: "1px solid var(--dock-line)" }}
                  >
                    <div className="flex min-w-0 flex-wrap gap-1.5">
                      {agent.tags.length > 0 ? (
                        agent.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-[5px] px-1.5 py-0.5 font-mono text-[11px]"
                            style={{
                              border: "1px solid var(--dock-line)",
                              color: "#6b6b73",
                            }}
                          >
                            {tag}
                          </span>
                        ))
                      ) : (
                        <span
                          className="font-mono text-[11px]"
                          style={{ color: "#6b6b73" }}
                        >
                          specialist
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCoachTargetKey(runtimeHandle)}
                        className="min-h-[32px] rounded-[6px] px-2.5 text-[12.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
                        style={{
                          border: "1px solid var(--dock-line-2)",
                          backgroundColor: "transparent",
                          color: "var(--dock-ink)",
                        }}
                      >
                        Coach
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditTarget(agent)}
                        className="min-h-[32px] rounded-[6px] px-2.5 text-[12.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
                        style={{
                          border: "1px solid var(--dock-line-2)",
                          backgroundColor: "transparent",
                          color: "var(--dock-ink)",
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemoveTarget(agent)}
                        className="min-h-[32px] rounded-[6px] px-2.5 text-[12.5px] font-medium transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 [@media(pointer:coarse)]:min-h-[44px]"
                        style={{
                          border: "1px solid var(--dock-line)",
                          backgroundColor: "transparent",
                          color: "var(--dock-ink-2)",
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {!loading && agents.length > 0 && (
        <SpecialistFeedbackSection
          agents={agents}
          preselectedAgent={coachTargetKey}
          onClearPreselected={() => setCoachTargetKey(null)}
        />
      )}

      {editTarget !== undefined && (
        <AgentModal
          key={editTarget ? (editTarget.dbId ?? editTarget.id) : "create"}
          agent={editTarget}
          onClose={() => setEditTarget(undefined)}
          onSave={handleSaveAgent}
        />
      )}

      {removeTarget && (
        <RemoveModal
          agent={removeTarget}
          onClose={() => setRemoveTarget(null)}
          onConfirm={() => handleRemoveAgent(removeTarget)}
        />
      )}
    </div>
  )
}
