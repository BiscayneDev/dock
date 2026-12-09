"use client"

import { useState, type FormEvent } from "react"
import type {
  HydratedVenturePlaybook,
  PlaybookTaskId,
} from "@/lib/venture-playbook"

export interface IdeaWorkshopDrawerProps {
  open: boolean
  playbook: HydratedVenturePlaybook
  saving: boolean
  openingChief: boolean
  onClose: () => void
  onSave: (patch: {
    icp: string
    offer: string
    pricing: string
    advantage: string
    completeTaskId: PlaybookTaskId
  }) => Promise<void>
  onOpenChiefWorkshop: () => void
}

function IdeaWorkshopPanel({
  playbook,
  saving,
  openingChief,
  onClose,
  onSave,
  onOpenChiefWorkshop,
}: Omit<IdeaWorkshopDrawerProps, "open">) {
  const [icp, setIcp] = useState(
    () => playbook.state.icp ?? playbook.profile.customer ?? "",
  )
  const [offer, setOffer] = useState(() => playbook.state.offer ?? "")
  const [pricing, setPricing] = useState(
    () => playbook.state.pricing ?? playbook.profile.pricing ?? "",
  )
  const [advantage, setAdvantage] = useState(() => playbook.state.advantage ?? "")
  const [error, setError] = useState<string | null>(null)

  const originalGoal = (playbook.goal || playbook.profile.goal || "").trim()

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      await onSave({
        icp: icp.trim(),
        offer: offer.trim(),
        pricing: pricing.trim(),
        advantage: advantage.trim(),
        completeTaskId: "idea-workshop",
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save positioning.")
    }
  }

  return (
    <section
      aria-label="Idea workshop"
      className="rounded-[10px] border p-5 sm:p-6"
      style={{
        borderColor: "var(--dock-line-2)",
        backgroundColor: "var(--dock-panel)",
        color: "var(--dock-ink)",
      }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p
            className="font-mono text-[11px] uppercase tracking-[0.05em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            IDEA WORKSHOP · STAGE 1
          </p>
          <h2
            className="mt-1 text-[20px] font-medium leading-[1.25] tracking-[-0.02em] [overflow-wrap:anywhere] sm:text-[22px]"
            style={{ color: "var(--dock-ink)" }}
          >
            Iron out {playbook.name}
          </h2>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink-2)",
          }}
        >
          Close
        </button>
      </div>

      {/* Original onboarding goal reference */}
      {originalGoal.length > 0 && (
        <div
          className="mt-4 rounded-[8px] border px-3.5 py-2.5"
          style={{
            borderColor: "var(--dock-line)",
            backgroundColor: "var(--dock-canvas)",
          }}
        >
          <span
            className="block font-mono text-[11px] uppercase tracking-[0.05em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Original venture goal
          </span>
          <p
            className="mt-1 text-[13.5px] leading-[1.5] [overflow-wrap:anywhere]"
            style={{ color: "var(--dock-ink)" }}
          >
            {originalGoal}
          </p>
        </div>
      )}

      {/* Structured positioning inputs */}
      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        {/* 1. Exact first buyer (ICP) */}
        <div className="min-w-0">
          <label
            htmlFor="workshop-icp"
            className="block text-[13.5px] font-medium"
            style={{ color: "var(--dock-ink)" }}
          >
            1. Exact first buyer (ICP)
          </label>
          <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
            Who has this hair-on-fire problem today?
          </p>
          <input
            id="workshop-icp"
            type="text"
            value={icp}
            onChange={(e) => setIcp(e.target.value)}
            placeholder="e.g. Solo technical founders shipping B2B SaaS with <10 customers"
            className="mt-2 min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              backgroundColor: "var(--dock-canvas)",
              color: "var(--dock-ink)",
            }}
          />
        </div>

        {/* 2. Week-1 paid wedge & starter price */}
        <div className="min-w-0">
          <span
            className="block text-[13.5px] font-medium"
            style={{ color: "var(--dock-ink)" }}
          >
            2. Week-1 paid wedge &amp; starter price
          </span>
          <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
            What is the first paid deliverable and its starter price in USDC?
          </p>
          <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_190px]">
            <div className="min-w-0">
              <label htmlFor="workshop-offer" className="sr-only">
                First paid deliverable
              </label>
              <input
                id="workshop-offer"
                type="text"
                value={offer}
                onChange={(e) => setOffer(e.target.value)}
                placeholder="First paid deliverable (e.g. 48-hour teardown + implementation spec)"
                className="min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2)",
                  backgroundColor: "var(--dock-canvas)",
                  color: "var(--dock-ink)",
                }}
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="workshop-pricing" className="sr-only">
                Starter price (USDC)
              </label>
              <input
                id="workshop-pricing"
                type="text"
                value={pricing}
                onChange={(e) => setPricing(e.target.value)}
                placeholder="e.g. $49 USDC"
                className="min-h-[40px] w-full min-w-0 rounded-[8px] border px-3 py-2 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{
                  borderColor: "var(--dock-line-2)",
                  backgroundColor: "var(--dock-canvas)",
                  color: "var(--dock-ink)",
                }}
              />
            </div>
          </div>
        </div>

        {/* 3. 10x advantage / moat */}
        <div className="min-w-0">
          <label
            htmlFor="workshop-advantage"
            className="block text-[13.5px] font-medium"
            style={{ color: "var(--dock-ink)" }}
          >
            3. 10x advantage / moat
          </label>
          <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
            Why do they switch from doing this the old way?
          </p>
          <textarea
            id="workshop-advantage"
            rows={2}
            value={advantage}
            onChange={(e) => setAdvantage(e.target.value)}
            placeholder="e.g. Delivers verified output in 10 minutes instead of 2 weeks of agency back-and-forth"
            className="mt-2 min-h-[72px] w-full min-w-0 resize-y rounded-[8px] border px-3 py-2 text-[14px] leading-[1.45] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
            style={{
              borderColor: "var(--dock-line-2)",
              backgroundColor: "var(--dock-canvas)",
              color: "var(--dock-ink)",
            }}
          />
        </div>

        {error && (
          <p className="text-[13px] [overflow-wrap:anywhere]" style={{ color: "#f0b9b9" }}>
            {error}
          </p>
        )}

        {/* Footer action row */}
        <div
          className="flex flex-wrap items-center gap-2.5 border-t pt-4"
          style={{ borderColor: "var(--dock-line)" }}
        >
          <button
            type="button"
            disabled={openingChief || saving}
            onClick={onOpenChiefWorkshop}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          >
            {openingChief ? "Opening Chief…" : "Brainstorm live with Chief"}
          </button>

          <button
            type="submit"
            disabled={saving || openingChief}
            className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3.5 py-1.5 text-[13.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-45 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            {saving ? "Saving…" : "Save positioning & mark done"}
          </button>
        </div>
      </form>
    </section>
  )
}

export function IdeaWorkshopDrawer({ open, ...props }: IdeaWorkshopDrawerProps) {
  if (!open) return null
  return <IdeaWorkshopPanel key={props.playbook.projectId} {...props} />
}
