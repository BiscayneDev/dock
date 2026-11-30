"use client"

import { useEffect, useState } from "react"
import styles from "@/app/landing.module.css"

type ScenarioId = "pricing" | "infra" | "memo"

interface SpecialistRow {
  role: "Market" | "Technical" | "Ops" | "Finance"
  summary: string
  cost: string
  trace: [string, string]
}

interface Scenario {
  id: ScenarioId
  tab: string
  headline: string
  ceiling: string
  promptTokens: string
  cacheHit: string
  completionTokens: string
  totalCost: string
  specialists: SpecialistRow[]
  synthesisHeadline: string
  bullets: [string, string, string]
  imessagePreview: string
  approvedReceipt: string
}

const SCENARIOS: Scenario[] = [
  {
    id: "pricing",
    tab: "Usage-based pricing migration",
    headline: "Move Pro workspaces from flat seats to hybrid seat + metered runs",
    ceiling: "$0.10",
    promptTokens: "18,420",
    cacheHit: "84%",
    completionTokens: "2,140",
    totalCost: "$0.03",
    specialists: [
      {
        role: "Market",
        summary: "Benchmarked 9 AI dev-tool pricing pages; hybrid base + credit pack retains 91% of solo seats.",
        cost: "$0.008",
        trace: [
          "web_search(\"cursor linear vercel usage pricing seat hybrid\") -> 6 primary pricing docs",
          "write_deliverable(\"market-benchmarks.md\") -> anchored $20 base + $10 metered pack",
        ],
      },
      {
        role: "Technical",
        summary: "Existing task_runs ledger already meters prompt + cached tokens per workspace with zero schema DDL.",
        cost: "$0.007",
        trace: [
          "repo_inspect(\"db/migrations/0005_task_queue.sql\") -> verified append-only usage columns",
          "propose_github_pr(\"feat/hybrid-meter-gate\") -> 3 files, 88 lines staged",
        ],
      },
      {
        role: "Ops",
        summary: "Grandfathering active annual workspaces avoids billing churn; 14-day notice email drafted.",
        cost: "$0.007",
        trace: [
          "flag_knowledge(\"billing-rollout-checklist\") -> linked Beacon OKF rollout SOP",
          "write_deliverable(\"customer-migration-note.md\") -> ready for owner review",
        ],
      },
      {
        role: "Finance",
        summary: "Gross margin lifts from 68% to 81% at p90 swarm volume with hard per-brief spend caps.",
        cost: "$0.008",
        trace: [
          "sql_margin_model(\"p50=14 runs/mo, p90=62 runs/mo, cache_share=0.84\") -> +13pt margin",
          "write_deliverable(\"unit-economics-table.md\") -> break-even at 4 metered runs",
        ],
      },
    ],
    synthesisHeadline: "Ship $20 base seat with $0.00 staged briefs and metered execution above 25 runs.",
    bullets: [
      "Zero DDL migration risk: meter directly off task_runs settled Shipyard Inference receipts.",
      "Keep proposed briefs free so teams draft aggressively before approving spend.",
      "Grandfather existing cohorts for one billing cycle and gate overages behind Inbox approval.",
    ],
    imessagePreview:
      "@Chief finished pricing migration ($0.03). Recommendation: ship hybrid $20 base + metered pack. Reply Y to stage the 2 implementation PRs.",
    approvedReceipt: "Approved via Dinghy · 2 implementation tasks queued",
  },
  {
    id: "infra",
    tab: "Q4 infrastructure vendor audit",
    headline: "Cut monthly inference and database spend 28% without raising p95 latency",
    ceiling: "$0.10",
    promptTokens: "16,190",
    cacheHit: "86%",
    completionTokens: "1,890",
    totalCost: "$0.02",
    specialists: [
      {
        role: "Market",
        summary: "Compared zero-markup router rates across Anthropic, OpenAI, and Nous endpoints.",
        cost: "$0.005",
        trace: [
          "web_search(\"shipyard inference zero markup prompt caching rates\") -> 4 provider schedules",
          "write_deliverable(\"provider-rate-matrix.md\") -> Jev auto-tier saves 34% on triage turns",
        ],
      },
      {
        role: "Technical",
        summary: "Found 3 unindexed JSONB filters on task_run_events and idle preview worker polling.",
        cost: "$0.006",
        trace: [
          "repo_inspect(\"lib/worker.ts\") -> lazy slot leasing cuts idle DB reads 61%",
          "propose_github_pr(\"perf/event-index-and-lease\") -> migration + query patch staged",
        ],
      },
      {
        role: "Ops",
        summary: "Failover policy verified: 40s per-provider timeout keeps SSE streams alive on Vercel.",
        cost: "$0.004",
        trace: [
          "repo_inspect(\"app/api/swarm/stream/route.ts\") -> 12s keepalive ping verified",
          "flag_knowledge(\"incident-failover-runbook\") -> human-reviewed tier confirmed",
        ],
      },
      {
        role: "Finance",
        summary: " Annualized run-rate drops $14.8k/yr while keeping frontier models on synthesis turns.",
        cost: "$0.005",
        trace: [
          "sql_margin_model(\"monthly_calls=420k, cache_hit=0.86\") -> $1,240/mo net reduction",
          "write_deliverable(\"q4-vendor-savings.md\") -> itemized by service",
        ],
      },
    ],
    synthesisHeadline: "Enable Jev auto-tiering on worker tool loops and land the partial event index today.",
    bullets: [
      "Routing standard tool turns via model: \"auto\" preserves frontier quality on Chief synthesis.",
      "Partial index on task_run_events drops tail reconnect queries from 180ms to 9ms.",
      "No vendor lock-in: x402 USDC channels settle per call without prepaid annual commits.",
    ],
    imessagePreview:
      "@Chief finished Q4 infra audit ($0.02). Projected savings: $1,240/mo with zero p95 regression. Reply Y to open the index & routing PR.",
    approvedReceipt: "Approved via Dinghy · PR #412 staged for review",
  },
  {
    id: "memo",
    tab: "Seed extension memo",
    headline: "Assemble partner update metrics, cohort retention, and Q1 hiring plan",
    ceiling: "$0.10",
    promptTokens: "21,080",
    cacheHit: "82%",
    completionTokens: "2,410",
    totalCost: "$0.03",
    specialists: [
      {
        role: "Market",
        summary: "Positioned the 3-layer stack: Shipyard Inference router, Dock workspace, Dinghy iMessage agent.",
        cost: "$0.008",
        trace: [
          "flag_knowledge(\"shipyard-product-thesis\") -> pulled verified Beacon OKF narrative",
          "write_deliverable(\"narrative-positioning.md\") -> crisp 3-pillar differentiation",
        ],
      },
      {
        role: "Technical",
        summary: "Compiled shipped velocity: 6 workspace surfaces, live SSE swarms, and ZDR taint guards.",
        cost: "$0.007",
        trace: [
          "repo_inspect(\"CHANGELOG / git log\") -> verified production SHA milestones",
          "write_deliverable(\"shipped-architecture-appendix.md\") -> zero roadmap vaporware",
        ],
      },
      {
        role: "Ops",
        summary: "Mapped 18-month runway with 2 founding systems engineers and zero paid acquisition spend.",
        cost: "$0.007",
        trace: [
          "write_deliverable(\"hiring-and-ops-plan.md\") -> milestone-gated headcount plan",
          "stage_swarm_brief(\"investor-diligence-faq\") -> follow-up brief staged at $0.00",
        ],
      },
      {
        role: "Finance",
        summary: "Reconciled net burn, PayBox USDC settlement volume, and 82% prompt-cache efficiency.",
        cost: "$0.008",
        trace: [
          "sql_margin_model(\"runway_months=18, net_burn_cap=true\") -> verified cash waterfall",
          "write_deliverable(\"financial-snapshot.md\") -> ready for partner data room",
        ],
      },
    ],
    synthesisHeadline: "Lead with shipped multi-agent execution and non-custodial margins; save memo to Knowledge.",
    bullets: [
      "Every claim in the memo links to a live production surface and append-only run receipt.",
      "Save synthesis to Beacon OKF as human-reviewed domain context for future investor follow-ups.",
      "Follow-up diligence FAQ brief is staged at $0.00 and ready whenever you approve.",
    ],
    imessagePreview:
      "@Chief finished seed memo ($0.03). Partner brief and 18-mo model are ready. Reply Y to save to Knowledge and draft the partner email.",
    approvedReceipt: "Approved via Dinghy · Saved to Beacon OKF + draft staged",
  },
]

const STEPS = ["Proposed $0.00", "Streaming 4 agents", "Chief synthesis", "Dinghy handoff"] as const

export function SwarmShowcase() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>("pricing")
  const [expandedRole, setExpandedRole] = useState<string>("Market")
  const [approved, setApproved] = useState<Record<ScenarioId, boolean>>({
    pricing: false,
    infra: false,
    memo: false,
  })
  const [stepIndex, setStepIndex] = useState<number>(3)

  const scenario = SCENARIOS.find((s) => s.id === scenarioId) ?? SCENARIOS[0]
  const isApproved = approved[scenario.id]

  useEffect(() => {
    if (stepIndex >= 3) return
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    if (reduced) {
      setStepIndex(3)
      return
    }
    const timer = window.setTimeout(() => {
      setStepIndex((prev) => Math.min(3, prev + 1))
    }, 420)
    return () => window.clearTimeout(timer)
  }, [stepIndex])

  function handleSelectScenario(id: ScenarioId) {
    setScenarioId(id)
    setStepIndex(3)
  }

  function handleReplay() {
    setApproved((prev) => ({ ...prev, [scenario.id]: false }))
    setStepIndex(0)
  }

  return (
    <section className={styles.showcaseSection} aria-label="Interactive swarm run explorer">
      <div className={styles.workstation}>
        <div className={styles.workstationBar}>
          <div className={styles.scenarioTabs} role="tablist" aria-label="Swarm brief scenarios">
            {SCENARIOS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === scenario.id}
                className={`${styles.scenarioTab} ${item.id === scenario.id ? styles.scenarioTabActive : ""}`}
                onClick={() => handleSelectScenario(item.id)}
              >
                {item.tab}
              </button>
            ))}
          </div>

          <div className={styles.barRight}>
            <div className={styles.progressGroup} aria-label="Swarm lifecycle stage">
              <div className={styles.progressSegments}>
                {STEPS.map((label, idx) => (
                  <span
                    key={label}
                    className={styles.progressSeg}
                    data-filled={idx <= stepIndex}
                    title={label}
                  />
                ))}
              </div>
              <span className={styles.progressText}>
                {stepIndex === 0
                  ? "Proposed · $0.00 staged"
                  : stepIndex === 1
                    ? "Streaming 4 specialists…"
                    : stepIndex === 2
                      ? "Synthesizing verdict…"
                      : `${scenario.totalCost} settled · ${scenario.cacheHit} cache hit`}
              </span>
            </div>
            <button type="button" className={styles.replayBtn} onClick={handleReplay}>
              Replay run
            </button>
          </div>
        </div>

        <div className={styles.workstationGrid}>
          {/* Left Column: Venture Brief + Token Receipt + Dinghy iMessage Handoff */}
          <div className={styles.leftCol}>
            <div className={styles.briefDoc}>
              <div className={styles.monoLabel}>Brief · Staged at $0.00</div>
              <h2 className={styles.briefHeadline}>{scenario.headline}</h2>
              <dl className={styles.briefMeta}>
                <div className={styles.metaRow}>
                  <dt>Specialists</dt>
                  <dd>Market, Technical, Ops, Finance</dd>
                </div>
                <div className={styles.metaRow}>
                  <dt>Budget ceiling</dt>
                  <dd>{scenario.ceiling}</dd>
                </div>
                <div className={styles.metaRow}>
                  <dt>Gate</dt>
                  <dd>Principal approval required</dd>
                </div>
              </dl>
            </div>

            <div className={styles.receiptBox}>
              <div className={styles.receiptRow}>
                <span>Prompt tokens</span>
                <span>
                  {stepIndex === 0 ? "0" : `${scenario.promptTokens} (${scenario.cacheHit} cached)`}
                </span>
              </div>
              <div className={styles.receiptRow}>
                <span>Completion tokens</span>
                <span>{stepIndex < 2 ? "—" : scenario.completionTokens}</span>
              </div>
              <div className={`${styles.receiptRow} ${styles.receiptTotal}`}>
                <span>Run total</span>
                <span>{stepIndex === 0 ? "$0.00" : scenario.totalCost}</span>
              </div>
            </div>

            <div className={styles.handoffBlock}>
              <div className={styles.monoLabelSecondary}>iMessage handoff · Dinghy</div>
              <div className={styles.imessageCard}>{scenario.imessagePreview}</div>
              {isApproved ? (
                <div className={styles.approvedState} role="status">
                  <span className={styles.readyDot} aria-hidden="true" />
                  <span>{scenario.approvedReceipt}</span>
                </div>
              ) : (
                <button
                  type="button"
                  className={styles.approveBtn}
                  onClick={() => setApproved((prev) => ({ ...prev, [scenario.id]: true }))}
                >
                  Approve with Y
                </button>
              )}
            </div>
          </div>

          {/* Right Column: 4 Stacked Hairline Specialist Rows + Chief Synthesis */}
          <div className={styles.rightCol}>
            <div>
              <div className={styles.streamHeader}>
                <span className={styles.monoLabelSecondary}>Specialist stream · 4 parallel workers</span>
                <span className={styles.monoQuiet}>Click any row to inspect tool calls</span>
              </div>

              <div className={styles.streamList}>
                {scenario.specialists.map((spec, idx) => {
                  const isOpen = expandedRole === spec.role
                  const rowDone = stepIndex >= 2 || (stepIndex === 1 && idx < 2)
                  const rowStreaming = stepIndex === 1 && idx >= 2
                  return (
                    <div key={spec.role} className={styles.streamItem}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        className={styles.streamTrigger}
                        onClick={() => setExpandedRole(isOpen ? "" : spec.role)}
                      >
                        <span className={styles.roleBadge}>{spec.role}</span>
                        <span className={styles.roleSummary}>{spec.summary}</span>
                        <span className={styles.roleStatus}>
                          <span
                            className={styles.readyDot}
                            data-muted={!rowDone}
                            aria-hidden="true"
                          />
                          <span>
                            {stepIndex === 0
                              ? "Staged · $0.000"
                              : rowStreaming
                                ? "Streaming…"
                                : `Done · ${spec.cost}`}
                          </span>
                          <span className={styles.chevron} aria-hidden="true">
                            {isOpen ? "⌄" : "›"}
                          </span>
                        </span>
                      </button>
                      {isOpen && (
                        <div className={styles.traceDrawer}>
                          {spec.trace.map((line) => (
                            <div key={line} className={styles.traceLine}>
                              {line}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            <div className={styles.synthesisPanel}>
              <div className={styles.synthesisHeader}>
                <span className={styles.monoLabelSecondary}>Chief synthesis · Ready for decision</span>
                <span className={styles.monoQuiet}>model: &quot;auto&quot; via Shipyard Inference</span>
              </div>
              <h3 className={styles.synthesisTitle}>
                {stepIndex < 2 ? "Waiting for specialist deliverables to settle…" : scenario.synthesisHeadline}
              </h3>
              <ul className={styles.synthesisList}>
                {scenario.bullets.map((b) => (
                  <li key={b} className={styles.synthesisItem}>
                    <span className={styles.bulletDash} aria-hidden="true">
                      &mdash;
                    </span>
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
