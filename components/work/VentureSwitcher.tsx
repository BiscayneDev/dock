"use client"

import Link from "next/link"
import type { VentureListItem } from "@/lib/venture-playbook"

export interface VentureSwitcherProps {
  ventures: VentureListItem[]
  activeProjectId: string | null
  onSelect: (projectId: string | null) => void
  loading?: boolean
}

export function VentureSwitcher({
  ventures,
  activeProjectId,
  onSelect,
  loading = false,
}: VentureSwitcherProps) {
  if (!loading && ventures.length === 0) {
    return (
      <section
        aria-label="Venture selector"
        className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
        style={{
          borderColor: "var(--dock-line-2)",
          backgroundColor: "var(--dock-panel)",
          color: "var(--dock-ink)",
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 font-mono text-[11px]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] shrink-0 rounded-full"
                style={{ backgroundColor: "rgba(255,255,255,0.24)" }}
              />
              No ventures yet
            </span>
          </div>
          <p
            className="mt-1 text-[13px] [overflow-wrap:anywhere]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Start your first venture to unlock its 4-stage launch playbook and staged agent briefs.
          </p>
        </div>

        <Link
          href="/onboarding?mode=venture"
          className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          + New venture
        </Link>
      </section>
    )
  }

  const activeVenture =
    activeProjectId !== null
      ? (ventures.find((v) => v.projectId === activeProjectId) ?? null)
      : null

  return (
    <section
      aria-label="Venture selector"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
      style={{
        borderColor: "var(--dock-line-2)",
        backgroundColor: "var(--dock-panel)",
        color: "var(--dock-ink)",
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span
            className="text-[14px] font-medium tracking-[-0.01em] [overflow-wrap:anywhere]"
            style={{ color: "var(--dock-ink)" }}
          >
            {loading && ventures.length === 0
              ? "Loading ventures…"
              : activeVenture
                ? activeVenture.name
                : "All workspace"}
          </span>

          {activeVenture ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] tabular-nums whitespace-nowrap"
              style={{
                borderColor: "var(--dock-line)",
                backgroundColor: "var(--dock-canvas)",
                color: "var(--dock-ink-2)",
              }}
            >
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    activeVenture.completedCount > 0
                      ? "var(--dock-ready)"
                      : "rgba(255,255,255,0.24)",
                }}
              />
              {activeVenture.currentStageLabel} · {activeVenture.completedCount}/
              {activeVenture.totalCount}
            </span>
          ) : (
            !loading && (
              <span
                className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] tabular-nums whitespace-nowrap"
                style={{
                  borderColor: "var(--dock-line)",
                  backgroundColor: "var(--dock-canvas)",
                  color: "var(--dock-ink-2)",
                }}
              >
                {ventures.length} {ventures.length === 1 ? "venture" : "ventures"}
              </span>
            )
          )}
        </div>

        {activeVenture?.goal ? (
          <p
            className="mt-1 line-clamp-1 text-[13px] [overflow-wrap:anywhere]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            {activeVenture.goal}
          </p>
        ) : (
          !loading && (
            <p
              className="mt-1 text-[13px] [overflow-wrap:anywhere]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Viewing briefs and activity across every venture in this workspace.
            </p>
          )
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <label className="sr-only" htmlFor="dock-venture-switcher-select">
          Switch active venture
        </label>
        <select
          id="dock-venture-switcher-select"
          value={activeVenture?.projectId ?? ""}
          disabled={loading}
          onChange={(e) => onSelect(e.target.value || null)}
          className="min-h-[36px] max-w-full min-w-[170px] rounded-[8px] border px-2.5 py-1.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-50 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            backgroundColor: "var(--dock-canvas)",
            color: "var(--dock-ink)",
            colorScheme: "dark",
          }}
        >
          <option value="">All workspace</option>
          {ventures.map((venture) => (
            <option key={venture.projectId} value={venture.projectId}>
              {venture.name} ({venture.currentStageLabel} · {venture.completedCount}/
              {venture.totalCount})
            </option>
          ))}
        </select>

        <Link
          href="/onboarding?mode=venture"
          className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          + New venture
        </Link>
      </div>
    </section>
  )
}
