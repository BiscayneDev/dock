"use client"

import Link from "next/link"

export interface LaunchArrival {
  workspaceId: string
  goal: string
  projectId?: string | null
  ventureName?: string | null
  conversationId?: string | null
}

export interface WorkspaceReadinessSummary {
  readyCount: number
  totalCount: number
  inference: {
    ready: boolean
    mode: "workspace_key" | "instance_default" | "unconfigured"
    budgetUsd: number | null
  }
  github: {
    ready: boolean
    mode: "workspace_token" | "instance_owner_fallback" | "unconfigured"
    login: string | null
    defaultRepo: string | null
  }
  dinghy: {
    ready: boolean
    linkedAt: string | null
  }
}

export function launchStorageKey(workspaceId: string): string {
  return `dock:just-launched:${workspaceId}`
}

export function writeLaunchArrival(
  workspaceId: string | null,
  goal: string,
  meta?: { projectId?: string | null; ventureName?: string | null; conversationId?: string | null },
): void {
  if (!workspaceId) return
  try {
    window.sessionStorage.setItem(
      launchStorageKey(workspaceId),
      JSON.stringify({
        goal: goal.trim(),
        projectId: meta?.projectId ?? null,
        ventureName: meta?.ventureName ?? null,
        conversationId: meta?.conversationId ?? null,
        seen: false,
      }),
    )
  } catch {
    // Storage blocked: the user still lands on /work without the one-time banner.
  }
}

export function clearLaunchArrival(workspaceId: string): void {
  if (!workspaceId) return
  try {
    window.sessionStorage.removeItem(launchStorageKey(workspaceId))
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Reads the one-time launch state for `workspaceId`.
 * Marks `seen: true` on first mount so a browser refresh removes the key instead of
 * showing the arrival card twice, while keeping the key present until dismissed.
 */
export function consumeLaunchArrival(workspaceId: string, fallbackGoal = ""): LaunchArrival | null {
  if (!workspaceId) return null
  const key = launchStorageKey(workspaceId)
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return null

    let hasGoalField = false
    let parsedGoal = ""
    let projectId: string | null = null
    let ventureName: string | null = null
    let conversationId: string | null = null
    let seen = false

    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as {
          goal?: unknown
          projectId?: unknown
          ventureName?: unknown
          conversationId?: unknown
          seen?: unknown
        }
        seen = rec.seen === true
        if ("goal" in rec && typeof rec.goal === "string") {
          hasGoalField = true
          parsedGoal = rec.goal.trim()
        }
        if (typeof rec.projectId === "string" && rec.projectId.trim()) {
          projectId = rec.projectId.trim()
        }
        if (typeof rec.ventureName === "string" && rec.ventureName.trim()) {
          ventureName = rec.ventureName.trim()
        }
        if (typeof rec.conversationId === "string" && rec.conversationId.trim()) {
          conversationId = rec.conversationId.trim()
        }
      }
    } catch {
      // Plain string marker in sessionStorage: fall back to workspace goal if present.
    }

    if (seen) {
      window.sessionStorage.removeItem(key)
      return null
    }

    const goal = hasGoalField ? parsedGoal : fallbackGoal.trim()
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ goal, projectId, ventureName, conversationId, seen: true }),
    )
    return { workspaceId, goal, projectId, ventureName, conversationId }
  } catch {
    return null
  }
}

function ReadinessRow({ readiness }: { readiness: WorkspaceReadinessSummary }) {
  const pillars = [
    {
      id: "inference",
      label: "Shipyard Inference",
      ready: readiness.inference.ready,
      detail: readiness.inference.ready
        ? readiness.inference.budgetUsd !== null
          ? `$${readiness.inference.budgetUsd} cap`
          : "Connected"
        : "Connect key",
    },
    {
      id: "github",
      label: "GitHub Repo",
      ready: readiness.github.ready,
      detail: readiness.github.ready
        ? readiness.github.defaultRepo ??
          (readiness.github.login ? `@${readiness.github.login}` : "Connected")
        : "Connect token",
    },
    {
      id: "dinghy",
      label: "Dinghy iMessage",
      ready: readiness.dinghy.ready,
      detail: readiness.dinghy.ready ? "Paired" : "Optional pair",
    },
  ]

  return (
    <div
      className="mt-4 rounded-[8px] border px-3.5 py-2.5"
      style={{
        borderColor: "var(--dock-line)",
        backgroundColor: "var(--dock-canvas)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--dock-ink-2)" }}>
          Execution connections · {readiness.readyCount}/{readiness.totalCount} ready
        </span>
        {readiness.readyCount < readiness.totalCount && (
          <Link
            href="/settings"
            className="font-mono text-[11px] underline underline-offset-[3px] hover:text-[var(--dock-ink)]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Configure in Settings
          </Link>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px]">
        {pillars.map((item) => (
          <Link
            key={item.id}
            href="/settings"
            className="inline-flex min-h-[28px] items-center gap-2 hover:underline hover:underline-offset-[3px] [@media(pointer:coarse)]:min-h-[44px]"
            style={{ color: item.ready ? "var(--dock-ink)" : "var(--dock-ink-2)" }}
          >
            <span
              aria-hidden="true"
              className="h-[6px] w-[6px] shrink-0 rounded-full"
              style={{
                backgroundColor: item.ready ? "var(--dock-ready)" : "rgba(255,255,255,0.24)",
              }}
            />
            <span className="font-medium">{item.label}</span>
            <span className="font-mono text-[11px]" style={{ color: "#6b6b73" }}>
              {item.detail}
            </span>
          </Link>
        ))}
      </div>
    </div>
  )
}

export function LaunchCard({
  goal,
  onDismiss,
  onIronOutIdea,
  onStageSwarm,
  stagingSwarm = false,
  conversationId,
  readiness,
}: {
  goal: string
  onDismiss: () => void
  onIronOutIdea?: () => void
  onStageSwarm?: () => void
  stagingSwarm?: boolean
  conversationId?: string | null
  readiness?: WorkspaceReadinessSummary | null
}) {
  const headline = goal.trim()
  const chiefHref = conversationId
    ? `/assistant?conversation=${encodeURIComponent(conversationId)}`
    : "/assistant"

  return (
    <section
      aria-label="Venture live"
      data-launch-card="true"
      className="mt-8 rounded-[10px] border p-6"
      style={{
        borderColor: "var(--dock-line-2)",
        backgroundColor: "var(--dock-panel)",
        color: "var(--dock-ink)",
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className="inline-flex items-center gap-2 font-mono text-[11px]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          <span
            aria-hidden
            className="h-[6px] w-[6px] rounded-full"
            style={{ backgroundColor: "var(--dock-ready)" }}
          />
          Venture live
        </span>
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex min-h-[36px] items-center rounded-[8px] px-2.5 text-[12.5px] transition-colors hover:text-[var(--dock-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Dismiss
        </button>
      </div>

      {headline.length > 0 && (
        <h2
          className="mt-3 text-[22px] font-medium leading-[1.3] tracking-[-0.02em] [overflow-wrap:anywhere]"
          style={{ color: "var(--dock-ink)" }}
        >
          {headline}
        </h2>
      )}

      <p
        className="mt-1.5 text-[13.5px] leading-[1.5]"
        style={{ color: "var(--dock-ink-2)" }}
      >
        Start in Stage 1 below: sharpen your positioning with Chief, then stage your first competitor teardown ($0 draft until approved).
      </p>

      {readiness && <ReadinessRow readiness={readiness} />}

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        {onIronOutIdea ? (
          <button
            type="button"
            onClick={onIronOutIdea}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          >
            Iron out idea with Chief
          </button>
        ) : (
          <Link
            href={chiefHref}
            className="dock-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          >
            Iron out idea with Chief
          </Link>
        )}
        {onStageSwarm && (
          <button
            type="button"
            onClick={onStageSwarm}
            disabled={stagingSwarm}
            className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            {stagingSwarm ? "Staging…" : "Stage market teardown"}
          </button>
        )}
        <Link
          href={chiefHref}
          className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13.5px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          Open Chief thread
        </Link>
      </div>
    </section>
  )
}
