"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import type {
  HydratedVenturePlaybook,
  PlaybookStageId,
  PlaybookTaskId,
  PlaybookTaskView,
} from "@/lib/venture-playbook"

export interface VenturePlaybookProps {
  playbook: HydratedVenturePlaybook
  stagingTaskId: PlaybookTaskId | null
  stagingCustomMissionId?: string | null
  savingPatch: boolean
  onOpenWorkshop: () => void
  onStageTaskSwarm: (taskId: PlaybookTaskId) => void
  onStageCustomMission?: (missionId: string) => void
  onSavePatch: (patch: {
    companyName?: string
    tagline?: string
    icp?: string
    offer?: string
    pricing?: string
    advantage?: string
    domain?: string
    completeTaskId?: PlaybookTaskId
  }) => Promise<void>
  onFocusBrief?: (briefId: string) => void
}

type InlineEditableTaskId = "offer-and-pricing" | "company-name"

function TaskStatusIndicator({ status }: { status: PlaybookTaskView["status"] }) {
  if (status === "done") {
    return (
      <span
        className="inline-flex items-center gap-1.5 font-mono text-[11px] whitespace-nowrap"
        style={{ color: "var(--dock-ink)" }}
      >
        <span
          aria-hidden="true"
          className="h-[6px] w-[6px] shrink-0 rounded-full"
          style={{ backgroundColor: "var(--dock-ready)" }}
        />
        Done
      </span>
    )
  }

  if (status === "in_progress") {
    return (
      <span
        className="inline-flex items-center gap-1.5 font-mono text-[11px] whitespace-nowrap"
        style={{ color: "var(--dock-ink)" }}
      >
        <span
          aria-hidden="true"
          className="h-[6px] w-[6px] shrink-0 rounded-full border"
          style={{ borderColor: "var(--dock-ink)", backgroundColor: "transparent" }}
        />
        In progress
      </span>
    )
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 font-mono text-[11px] whitespace-nowrap"
      style={{ color: "var(--dock-ink-2)" }}
    >
      <span
        aria-hidden="true"
        className="h-[6px] w-[6px] shrink-0 rounded-full"
        style={{ backgroundColor: "rgba(255,255,255,0.24)" }}
      />
      Ready
    </span>
  )
}

export function VenturePlaybook({
  playbook,
  stagingTaskId,
  stagingCustomMissionId = null,
  savingPatch,
  onOpenWorkshop,
  onStageTaskSwarm,
  onStageCustomMission,
  onSavePatch,
  onFocusBrief,
}: VenturePlaybookProps) {
  const [trackedProjectId, setTrackedProjectId] = useState(playbook.projectId)
  const [selectedStageId, setSelectedStageId] = useState<PlaybookStageId>(
    playbook.currentStageId,
  )
  const [editingTaskId, setEditingTaskId] = useState<InlineEditableTaskId | null>(null)

  const [offerInput, setOfferInput] = useState("")
  const [pricingInput, setPricingInput] = useState("")
  const [companyNameInput, setCompanyNameInput] = useState("")
  const [taglineInput, setTaglineInput] = useState("")
  const [domainInput, setDomainInput] = useState("")
  const [formError, setFormError] = useState<string | null>(null)

  if (trackedProjectId !== playbook.projectId) {
    setTrackedProjectId(playbook.projectId)
    setSelectedStageId(playbook.currentStageId)
    setEditingTaskId(null)
    setFormError(null)
  }

  const selectedStage =
    playbook.stages.find((s) => s.id === selectedStageId) ?? playbook.stages[0]

  const readyIdentityCount = playbook.identity.filter((item) => item.ready).length

  function openInlineEditor(taskId: InlineEditableTaskId) {
    if (editingTaskId === taskId) {
      setEditingTaskId(null)
      setFormError(null)
      return
    }
    setFormError(null)
    if (taskId === "offer-and-pricing") {
      setOfferInput(playbook.state.offer ?? "")
      setPricingInput(playbook.state.pricing ?? playbook.profile.pricing ?? "")
    } else {
      setCompanyNameInput(playbook.state.companyName ?? playbook.name ?? "")
      setTaglineInput(playbook.state.tagline ?? "")
      setDomainInput(playbook.state.domain ?? "")
    }
    setEditingTaskId(taskId)
  }

  async function handleSaveOffer(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    try {
      await onSavePatch({
        offer: offerInput.trim(),
        pricing: pricingInput.trim(),
        completeTaskId: "offer-and-pricing",
      })
      setEditingTaskId(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save offer details.")
    }
  }

  async function handleSaveCompanyName(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    try {
      await onSavePatch({
        companyName: companyNameInput.trim(),
        tagline: taglineInput.trim(),
        domain: domainInput.trim(),
        completeTaskId: "company-name",
      })
      setEditingTaskId(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save company identity.")
    }
  }

  const ghostButtonClass =
    "inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-45 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"

  const primaryButtonClass =
    "dock-action whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"

  return (
    <section
      aria-label="Venture launch playbook"
      className="rounded-[10px] border"
      style={{
        borderColor: "var(--dock-line-2)",
        backgroundColor: "var(--dock-panel)",
        color: "var(--dock-ink)",
      }}
    >
      {/* Header + 4-stage segmented bar */}
      <div
        className="border-b px-4 py-4 sm:px-5"
        style={{ borderColor: "var(--dock-line)" }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <p
              className="font-mono text-[11px] uppercase tracking-[0.05em]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Launch playbook
            </p>
            <h2
              className="mt-1 text-[19px] font-medium leading-[1.25] tracking-[-0.02em] [overflow-wrap:anywhere] sm:text-[20px]"
              style={{ color: "var(--dock-ink)" }}
            >
              {playbook.name}
            </h2>
          </div>

          <span
            className="font-mono text-[11px] tabular-nums whitespace-nowrap"
            style={{ color: "var(--dock-ink-2)" }}
          >
            {playbook.completedCount}/{playbook.totalCount} complete
          </span>
        </div>

        {/* Bespoke AI-architected missions + key strategic risk when created from a pitch */}
        {playbook.state.customMissions && playbook.state.customMissions.length > 0 && (
          <div
            className="mt-4 rounded-[8px] border p-3.5"
            style={{
              backgroundColor: "var(--dock-canvas)",
              borderColor: "var(--dock-line-2)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="font-mono text-[11px] uppercase tracking-[0.06em]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Tailored launch plan · {playbook.state.customMissions.length} missions
              </span>
              {playbook.state.biggestRisk && (
                <span
                  className="font-mono text-[11px] [overflow-wrap:anywhere]"
                  style={{ color: "#e8c488" }}
                >
                  Key risk: {playbook.state.biggestRisk}
                </span>
              )}
            </div>
            <div className="mt-3 divide-y" style={{ borderColor: "var(--dock-line)" }}>
              {playbook.state.customMissions.map((mission, idx) => {
                const linkedId =
                  playbook.state.customMissionBriefIds?.[mission.id] ??
                  mission.linkedBriefId ??
                  null
                const isStaging = stagingCustomMissionId === mission.id
                return (
                  <div
                    key={mission.id}
                    className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    style={{ borderColor: "var(--dock-line)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="font-mono text-[10.5px] uppercase"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          0{idx + 1} · {mission.stageId}
                        </span>
                        <span
                          className="text-[13.5px] font-medium [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink)" }}
                        >
                          {mission.title}
                        </span>
                      </div>
                      {mission.description && (
                        <p
                          className="mt-0.5 text-[12.5px] [overflow-wrap:anywhere]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          {mission.description}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {linkedId && onFocusBrief ? (
                        <button
                          type="button"
                          onClick={() => onFocusBrief(linkedId)}
                          className={
                            idx === 0
                              ? "dock-action shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                              : "inline-flex min-h-[34px] shrink-0 items-center rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          }
                          style={
                            idx === 0
                              ? undefined
                              : {
                                  borderColor: "var(--dock-line-2)",
                                  color: "var(--dock-ink)",
                                }
                          }
                        >
                          Review staged swarm
                        </button>
                      ) : onStageCustomMission ? (
                        <button
                          type="button"
                          disabled={Boolean(stagingCustomMissionId)}
                          onClick={() => onStageCustomMission(mission.id)}
                          className="inline-flex min-h-[34px] shrink-0 items-center rounded-[8px] border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            color: "var(--dock-ink)",
                          }}
                        >
                          {isStaging ? "Staging…" : "Stage swarm ($0)"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Segmented 4-stage horizontal bar */}
        <div
          role="tablist"
          aria-label="Playbook stages"
          className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {playbook.stages.map((stage) => {
            const isSelected = stage.id === selectedStage?.id
            const progressRatio =
              stage.totalCount > 0 ? stage.completedCount / stage.totalCount : 0

            return (
              <button
                key={stage.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => {
                  setSelectedStageId(stage.id)
                  setEditingTaskId(null)
                  setFormError(null)
                }}
                className="flex min-h-[44px] min-w-0 flex-col justify-between rounded-[8px] border px-3 py-2 text-left transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none"
                style={{
                  borderColor: isSelected ? "var(--dock-line-2)" : "var(--dock-line)",
                  backgroundColor: isSelected ? "var(--dock-selection)" : "transparent",
                }}
              >
                <span
                  aria-hidden="true"
                  className="block h-[2px] w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--dock-line-2)" }}
                >
                  <span
                    className="block h-full transition-[width] duration-200 motion-reduce:transition-none"
                    style={{
                      width: `${Math.round(progressRatio * 100)}%`,
                      backgroundColor: "var(--dock-ink)",
                    }}
                  />
                </span>

                <span className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
                  <span
                    className="truncate text-[13px] font-medium"
                    style={{
                      color: isSelected ? "var(--dock-ink)" : "var(--dock-ink-2)",
                    }}
                  >
                    {stage.index}. {stage.shortLabel}
                  </span>
                  <span
                    className="shrink-0 font-mono text-[11px] tabular-nums"
                    style={{ color: "var(--dock-ink-2)" }}
                  >
                    {stage.completedCount}/{stage.totalCount}
                  </span>
                </span>
              </button>
            )
          })}
        </div>

        {selectedStage && (
          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
            <p
              className="text-[13px] [overflow-wrap:anywhere]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              <span className="font-medium" style={{ color: "var(--dock-ink)" }}>
                Stage {selectedStage.index} — {selectedStage.label}:
              </span>{" "}
              {selectedStage.description}
            </p>
          </div>
        )}
      </div>

      {/* Stage tasks */}
      {selectedStage && (
        <div role="tabpanel" aria-label={selectedStage.label}>
          {selectedStage.tasks.map((task, idx) => {
            const isRecommended =
              editingTaskId === null && playbook.recommendedTaskId === task.id
            const isEditing = editingTaskId === task.id
            const isStagingThis = stagingTaskId === task.id
            const canFocusBrief =
              task.owner === "agent" &&
              Boolean(task.linkedBriefId) &&
              task.status === "in_progress" &&
              Boolean(onFocusBrief)

            return (
              <div
                key={task.id}
                className="px-4 py-3.5 sm:px-5"
                style={{
                  borderTop: idx > 0 ? "1px solid var(--dock-line)" : undefined,
                  backgroundColor: isRecommended ? "var(--dock-selection)" : undefined,
                }}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <TaskStatusIndicator status={task.status} />
                      <span
                        className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] whitespace-nowrap"
                        style={{
                          borderColor: "var(--dock-line)",
                          color: "var(--dock-ink-2)",
                        }}
                      >
                        {task.ownerLabel}
                      </span>
                      {playbook.recommendedTaskId === task.id && task.status !== "done" && (
                        <span
                          className="font-mono text-[11px] whitespace-nowrap"
                          style={{ color: "#6b6b73" }}
                        >
                          Recommended next
                        </span>
                      )}
                    </div>

                    <h3
                      className="mt-1.5 text-[14px] font-medium leading-[1.35] [overflow-wrap:anywhere]"
                      style={{ color: "var(--dock-ink)" }}
                    >
                      {task.title}
                    </h3>
                    <p
                      className="mt-0.5 text-[13px] leading-[1.45] [overflow-wrap:anywhere]"
                      style={{ color: "var(--dock-ink-2)" }}
                    >
                      {task.description}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                    {task.id === "idea-workshop" ? (
                      <button
                        type="button"
                        onClick={onOpenWorkshop}
                        className={isRecommended ? primaryButtonClass : ghostButtonClass}
                        style={
                          isRecommended
                            ? undefined
                            : {
                                borderColor: "var(--dock-line-2)",
                                color: "var(--dock-ink)",
                              }
                        }
                      >
                        {task.ctaLabel}
                      </button>
                    ) : task.id === "offer-and-pricing" || task.id === "company-name" ? (
                      <button
                        type="button"
                        onClick={() => openInlineEditor(task.id as InlineEditableTaskId)}
                        className={isRecommended ? primaryButtonClass : ghostButtonClass}
                        style={
                          isRecommended
                            ? undefined
                            : {
                                borderColor: "var(--dock-line-2)",
                                color: "var(--dock-ink)",
                              }
                        }
                      >
                        {isEditing ? "Close" : task.ctaLabel}
                      </button>
                    ) : task.owner === "agent" ? (
                      canFocusBrief && task.linkedBriefId && onFocusBrief ? (
                        <button
                          type="button"
                          onClick={() => onFocusBrief(task.linkedBriefId!)}
                          className={isRecommended ? primaryButtonClass : ghostButtonClass}
                          style={
                            isRecommended
                              ? undefined
                              : {
                                  borderColor: "var(--dock-line-2)",
                                  color: "var(--dock-ink)",
                                }
                          }
                        >
                          {task.ctaLabel}
                        </button>
                      ) : (
                        <>
                          <span
                            className="font-mono text-[11px] tabular-nums whitespace-nowrap"
                            style={{ color: "#6b6b73" }}
                          >
                            $0 draft
                          </span>
                          <button
                            type="button"
                            disabled={stagingTaskId !== null}
                            onClick={() => onStageTaskSwarm(task.id)}
                            className={isRecommended ? primaryButtonClass : ghostButtonClass}
                            style={
                              isRecommended
                                ? undefined
                                : {
                                    borderColor: "var(--dock-line-2)",
                                    color: "var(--dock-ink)",
                                  }
                            }
                          >
                            {isStagingThis ? "Staging…" : task.ctaLabel}
                          </button>
                        </>
                      )
                    ) : (
                      <Link
                        href={task.href ?? "/settings"}
                        className={isRecommended ? primaryButtonClass : ghostButtonClass}
                        style={
                          isRecommended
                            ? undefined
                            : {
                                borderColor: "var(--dock-line-2)",
                                color: "var(--dock-ink)",
                              }
                        }
                      >
                        {task.ctaLabel}
                      </Link>
                    )}
                  </div>
                </div>

                {/* Inline form for offer-and-pricing */}
                {isEditing && task.id === "offer-and-pricing" && (
                  <form
                    onSubmit={handleSaveOffer}
                    className="mt-3 rounded-[8px] border p-3.5"
                    style={{
                      borderColor: "var(--dock-line-2)",
                      backgroundColor: "var(--dock-canvas)",
                    }}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
                      <label className="block min-w-0">
                        <span
                          className="block font-mono text-[11px]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          First paid deliverable
                        </span>
                        <input
                          type="text"
                          value={offerInput}
                          onChange={(e) => setOfferInput(e.target.value)}
                          placeholder="e.g. Done-for-you weekly audit report"
                          className="mt-1.5 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            backgroundColor: "var(--dock-panel)",
                            color: "var(--dock-ink)",
                          }}
                        />
                      </label>

                      <label className="block min-w-0">
                        <span
                          className="block font-mono text-[11px]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          Starter price (USDC)
                        </span>
                        <input
                          type="text"
                          value={pricingInput}
                          onChange={(e) => setPricingInput(e.target.value)}
                          placeholder="e.g. $49 USDC / mo"
                          className="mt-1.5 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            backgroundColor: "var(--dock-panel)",
                            color: "var(--dock-ink)",
                          }}
                        />
                      </label>
                    </div>

                    {formError && (
                      <p className="mt-2 text-[12.5px]" style={{ color: "#f0b9b9" }}>
                        {formError}
                      </p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={savingPatch || offerInput.trim().length === 0}
                        className={primaryButtonClass}
                      >
                        {savingPatch ? "Saving…" : "Save offer"}
                      </button>
                      <button
                        type="button"
                        disabled={savingPatch}
                        onClick={() => {
                          setEditingTaskId(null)
                          setFormError(null)
                        }}
                        className={ghostButtonClass}
                        style={{
                          borderColor: "var(--dock-line-2)",
                          color: "var(--dock-ink-2)",
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {/* Inline form for company-name */}
                {isEditing && task.id === "company-name" && (
                  <form
                    onSubmit={handleSaveCompanyName}
                    className="mt-3 rounded-[8px] border p-3.5"
                    style={{
                      borderColor: "var(--dock-line-2)",
                      backgroundColor: "var(--dock-canvas)",
                    }}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="block min-w-0">
                        <span
                          className="block font-mono text-[11px]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          Company name
                        </span>
                        <input
                          type="text"
                          value={companyNameInput}
                          onChange={(e) => setCompanyNameInput(e.target.value)}
                          placeholder="Operating name"
                          className="mt-1.5 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            backgroundColor: "var(--dock-panel)",
                            color: "var(--dock-ink)",
                          }}
                        />
                      </label>

                      <label className="block min-w-0">
                        <span
                          className="block font-mono text-[11px]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          One-line tagline
                        </span>
                        <input
                          type="text"
                          value={taglineInput}
                          onChange={(e) => setTaglineInput(e.target.value)}
                          placeholder="Short pitch for briefs & page"
                          className="mt-1.5 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            backgroundColor: "var(--dock-panel)",
                            color: "var(--dock-ink)",
                          }}
                        />
                      </label>

                      <label className="block min-w-0">
                        <span
                          className="block font-mono text-[11px]"
                          style={{ color: "var(--dock-ink-2)" }}
                        >
                          Domain (optional)
                        </span>
                        <input
                          type="text"
                          value={domainInput}
                          onChange={(e) => setDomainInput(e.target.value)}
                          placeholder="example.com"
                          className="mt-1.5 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-1.5 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                          style={{
                            borderColor: "var(--dock-line-2)",
                            backgroundColor: "var(--dock-panel)",
                            color: "var(--dock-ink)",
                          }}
                        />
                      </label>
                    </div>

                    {formError && (
                      <p className="mt-2 text-[12.5px]" style={{ color: "#f0b9b9" }}>
                        {formError}
                      </p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={savingPatch || companyNameInput.trim().length === 0}
                        className={primaryButtonClass}
                      >
                        {savingPatch ? "Saving…" : "Save identity"}
                      </button>
                      <button
                        type="button"
                        disabled={savingPatch}
                        onClick={() => {
                          setEditingTaskId(null)
                          setFormError(null)
                        }}
                        className={ghostButtonClass}
                        style={{
                          borderColor: "var(--dock-line-2)",
                          color: "var(--dock-ink-2)",
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Company Identity hairline strip */}
      <div
        className="rounded-b-[10px] border-t px-4 py-3.5 sm:px-5"
        style={{
          borderColor: "var(--dock-line)",
          backgroundColor: "var(--dock-canvas)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className="font-mono text-[11px] uppercase tracking-[0.05em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Company identity
          </span>
          <span
            className="font-mono text-[11px] tabular-nums"
            style={{ color: "var(--dock-ink-2)" }}
          >
            {readyIdentityCount}/{playbook.identity.length} set
          </span>
        </div>

        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {playbook.identity.map((item) => {
            const inner = (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    aria-hidden="true"
                    className="h-[5px] w-[5px] shrink-0 rounded-full"
                    style={{
                      backgroundColor: item.ready
                        ? "var(--dock-ready)"
                        : "rgba(255,255,255,0.24)",
                    }}
                  />
                  <span
                    className="truncate font-mono text-[11px]"
                    style={{ color: "var(--dock-ink-2)" }}
                  >
                    {item.label}
                  </span>
                </div>
                <p
                  className="mt-1 truncate text-[12.5px] [overflow-wrap:anywhere]"
                  style={{
                    color: item.ready ? "var(--dock-ink)" : "var(--dock-ink-2)",
                  }}
                  title={item.value}
                >
                  {item.value}
                </p>
              </>
            )

            if (item.href) {
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  className="block min-h-[44px] min-w-0 rounded-[8px] border px-3 py-2 transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none"
                  style={{ borderColor: "var(--dock-line)" }}
                >
                  {inner}
                </Link>
              )
            }

            return (
              <div
                key={item.id}
                className="min-w-0 rounded-[8px] border px-3 py-2"
                style={{ borderColor: "var(--dock-line)" }}
              >
                {inner}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
