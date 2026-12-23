"use client"

import { BeaconTrends, CheckResult } from "./BeaconTrends"
import { BeaconReview } from "./BeaconReview"
import type { Observation } from "@/lib/beacon-trends"
import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowUpRight, BookOpen, RefreshCw, Shapes, Wrench } from "lucide-react"
import { CHIEF_RUNTIME_KEY, DEFAULT_CHIEF_NAME } from "@/lib/chief-key"
import { EmptyState, ErrorNote, GhostButton } from "./badges"
import { absoluteTime, relativeTime } from "./format"

const kinds = { Tool: Wrench, Skill: Shapes, Knowledge: BookOpen }
type Lesson = {
  kind: keyof typeof kinds
  name: string
  agent: string
  uses: number
  wins: number
  unknown: number
  applied: number
  advice: string
}
type Report = {
  observations: Observation[]
  runs: number
  completed: number
  reportedUsd: number
  priced: number
  estimatedUsd: number
  estimated: number
  shipyard: {
    requests: number
    spentUsd: number
    baselineUsd: number
    savedUsd: number
    windowMs: number
    at: number
  } | null
  lessons: Lesson[]
  recent: {
    surface: string
    id: string
    agent: string
    status: string
    at: string
    usd: number | null
    estimated: boolean
    applied: string[]
  }[]
}

const muted = "text-[13px] leading-relaxed text-[var(--dock-ink-2)]"
const link = "inline-flex items-center gap-1 text-[13px] text-teal-200 hover:underline"
const border = "border-[var(--dock-line)]"
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 })

function money(value: number) {
  return value > 0 && value < 0.0001 ? "<$0.0001" : usd.format(value)
}

function runs(n: number) {
  return n === 1 ? "1 run" : n + " runs"
}

const labels = new Map([
  ["github_read_file", "Read a source file"],
  ["github_list_files", "Find files in a repository"],
  ["github_activity", "Check recent GitHub activity"],
  ["propose_github_pr", "Propose a code change"],
  ["web_search", "Research on the web"],
  ["inspect_workspace", "Check workspace activity"],
  ["memory", "Search workspace memory"],
  ["recall_knowledge", "Look up company knowledge"],
  ["render_html_preview", "Preview an app"],
])
function label(name: string) {
  return labels.get(name) ?? name.replaceAll("_", " ")
}

function agentName(name: string) {
  return name === CHIEF_RUNTIME_KEY
    ? DEFAULT_CHIEF_NAME
    : name.replace(/[-_]/g, " ").replace(/^./, (s) => s.toUpperCase())
}

function usageWindow(ms: number) {
  if (ms >= 86400000 && ms % 86400000 === 0) return ms === 86400000 ? "24 hours" : ms / 86400000 + " days"
  if (ms >= 3600000 && ms % 3600000 === 0) return ms === 3600000 ? "1 hour" : ms / 3600000 + " hours"
  const minutes = Math.round(ms / 60000)
  return minutes === 1 ? "1 minute" : minutes + " minutes"
}

function ShipyardUsage({ data }: { data: Report["shipyard"] }) {
  const peak = data ? Math.max(data.baselineUsd, data.spentUsd) : 0
  const hasBaseline = !!data && data.baselineUsd > 0
  const at = data?.at ? new Date(data.at < 1e12 ? data.at * 1000 : data.at) : null
  const timestamp = at && Number.isFinite(at.getTime()) ? at.toISOString() : null
  return (
    <div className="min-w-0">
      <h3 className="font-medium">Connected Shipyard project</h3>
      {!data ? (
        <p className={muted + " mt-2"}>Shipyard usage is unavailable. Refresh to check again.</p>
      ) : (
        <>
          <p className="my-2 text-lg font-medium tracking-tight tabular-nums">
            {!hasBaseline ? (
              money(data.spentUsd) + " spent"
            ) : (
              <span className={data.savedUsd < 0 ? "text-amber-200" : "text-teal-200"}>
                {data.savedUsd === 0
                  ? "No savings"
                  : money(Math.abs(data.savedUsd)) + (data.savedUsd < 0 ? " over baseline" : " saved")}
              </span>
            )}{" "}
            · Last {usageWindow(data.windowMs)}
          </p>
          <dl className="space-y-2 text-xs tabular-nums">
            {(
              [
                ["Premium, uncached", data.baselineUsd],
                ["Project spend", data.spentUsd],
              ] as const
            ).map(([label, value], index) => (
              <div key={label} className="grid grid-cols-[7.5rem_1fr] items-center gap-2">
                <dt className="text-[var(--dock-ink-2)]">{label}</dt>
                <dd className="flex items-center gap-3">
                  {index === 0 && !hasBaseline ? (
                    <span className="ml-auto text-[var(--dock-ink-2)]">Unavailable</span>
                  ) : (
                    <>
                      <div aria-hidden className="h-2 flex-1 rounded-sm bg-white/5">
                        <div
                          className={
                            "h-full rounded-sm " +
                            (index === 0 ? "bg-zinc-500" : data.savedUsd < 0 ? "bg-amber-200" : "bg-teal-200")
                          }
                          style={{ width: (peak ? (100 * value) / peak : 0) + "%" }}
                        />
                      </div>
                      <span className="min-w-16 text-right">{money(value)}</span>
                    </>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <p className={muted + " mt-3"}>
            {data.requests.toLocaleString()} {data.requests === 1 ? "request" : "requests"}
            {timestamp && (
              <>
                {" "}
                · Updated{" "}
                <time dateTime={timestamp} title={absoluteTime(timestamp)}>
                  {relativeTime(timestamp)}
                </time>
              </>
            )}
          </p>
          <p className={muted}>
            Shipyard reports spending across this project, which may include other apps.{" "}
            {hasBaseline
              ? "Savings use its premium uncached rate as the baseline."
              : "The premium uncached baseline is unavailable."}{" "}
            These figures don’t measure Beacon’s impact.
          </p>
        </>
      )}
    </div>
  )
}

function Costs({ report }: { report: Report }) {
  const unknown = report.runs - report.priced - report.estimated
  return (
    <section
      aria-label="Activity and cost"
      className={"grid gap-6 border-y py-5 lg:grid-cols-2 lg:gap-12 " + border}
    >
      <div>
        <h3 className="font-medium">Workspace activity</h3>
        <p className={muted}>Last 30 days · Up to 500 most recent runs</p>
        <p className="my-2 text-lg font-medium tracking-tight tabular-nums">
          {report.completed} of {runs(report.runs)} completed
        </p>
        <dl className="space-y-2 text-[13px] tabular-nums">
          {(
            [
              ["Reported cost", report.priced, report.reportedUsd],
              ["Estimated cost", report.estimated, report.estimatedUsd],
            ] as const
          ).map(([label, n, cost]) => (
            <div key={label} className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--dock-ink-2)]">
                {label} · {runs(n)}
              </dt>
              <dd>{n ? money(cost) : "—"}</dd>
            </div>
          ))}
        </dl>
        {unknown > 0 && (
          <p className={muted + " mt-2"}>
            Cost unavailable for {runs(unknown)}. Those runs are excluded from spending totals.
          </p>
        )}
      </div>
      <ShipyardUsage data={report.shipyard} />
    </section>
  )
}

function Lessons({ lessons }: { lessons: Lesson[] }) {
  const [kind, setKind] = useState("All")
  const visible = lessons.filter((lesson) => kind === "All" || kind === lesson.kind)
  return (
    <section className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-medium">What agents have learned</h3>
        {!!lessons.length && (
          <select
            aria-label="Filter lessons"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className={"min-h-9 rounded-lg border bg-[var(--dock-panel)] px-2 text-xs " + border}
          >
            <option value="All">All lessons</option>
            <option value="Tool">Tools</option>
            <option value="Skill">Skills</option>
            <option value="Knowledge">Knowledge</option>
          </select>
        )}
      </div>
      {visible.length ? (
        <ul className="divide-y divide-[var(--dock-line)]">
          {visible.map((lesson) => {
            const Icon = kinds[lesson.kind]
            const unknown = lesson.unknown ?? 0
            const judged = lesson.uses - unknown
            return (
              <li
                key={[lesson.kind, lesson.agent, lesson.name].join("/")}
                className="py-4 first:pt-2 [overflow-wrap:anywhere]"
              >
                <div className="flex items-center gap-2 text-xs text-[var(--dock-ink-2)]">
                  <Icon size={15} aria-hidden />
                  {lesson.kind} · {agentName(lesson.agent)}
                </div>
                <h4 className="mt-1.5 font-medium">
                  {lesson.kind === "Tool" ? label(lesson.name) : lesson.name}
                </h4>
                <p className="my-1.5 text-sm leading-relaxed">{lesson.advice}</p>
                <p className={muted}>
                  {judged ? lesson.wins + " of " + judged + " successful" : "No conclusive outcomes"} ·{" "}
                  {unknown} inconclusive
                  <br />
                  Guidance supplied to {runs(lesson.applied)}
                </p>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className={muted}>
          {lessons.length
            ? "No lessons of this kind yet."
            : "Lessons will appear here as agents repeat tasks and record outcomes."}
        </p>
      )}
      <Link href="/knowledge?tab=curation" className={link + " mt-3"}>
        Review proposed knowledge changes <ArrowUpRight size={14} aria-hidden />
      </Link>
    </section>
  )
}

function Recent({
  recent,
  observations,
  onSaved,
}: {
  recent: Report["recent"]
  observations: Observation[]
  onSaved: () => void
}) {
  const byId = new Map(observations.map((row) => [row.id, row]))
  return (
    <section className="min-w-0">
      <h3 className="mb-2 flex min-h-9 items-center text-base font-medium">Recent runs</h3>
      {!recent.length && <p className={muted}>No recent activity.</p>}
      <ul className="divide-y divide-[var(--dock-line)]">
        {recent.map((run) => (
          <li key={run.id} className="py-3 first:pt-2 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="font-medium">
                {agentName(run.agent)} · {run.surface}
              </span>
              <span className="text-[13px] tabular-nums">
                {run.usd === null ? "Cost unavailable" : (run.estimated ? "Est. " : "") + money(run.usd)}
              </span>
            </div>
            <div className={muted}>
              <span className="capitalize">
                {run.status === "succeeded" ? "Completed" : run.status.replaceAll("_", " ")}
              </span>
              {" · "}
              <time dateTime={run.at} title={absoluteTime(run.at)}>
                {relativeTime(run.at)}
              </time>
            </div>
            {byId.has(run.id) && (
              <details className="mt-1 text-[13px]">
                <summary className="w-fit cursor-pointer py-1 text-[var(--dock-ink-2)]">
                  Check details
                </summary>
                <CheckResult row={byId.get(run.id)!} />
              </details>
            )}
            {run.status === "succeeded" && (
              <BeaconReview id={run.id} surface={run.surface} onSaved={onSaved} />
            )}
            {!!run.applied.length && (
              <p className="mt-1.5 text-[13px] leading-relaxed text-teal-200">
                Guidance received · {run.applied.map(label).join(" · ")}
              </p>
            )}
          </li>
        ))}
      </ul>
      <Link href="/work?tab=swarms" className={link + " mt-3"}>
        Give feedback on completed work <ArrowUpRight size={14} aria-hidden />
      </Link>
    </section>
  )
}

export function Beacon() {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ revision: number; report?: Report; error?: string }>()
  const loading = revision !== result?.revision
  const report = result?.report
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/knowledge/beacon", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const report: Report = await response.json()
        if (!controller.signal.aborted) setResult({ revision, report })
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResult({ revision, error: "Couldn’t load Beacon. Refresh to try again." })
      })
    return () => controller.abort()
  }, [revision])

  return (
    <section aria-labelledby="beacon-heading" className="space-y-5 text-sm" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="beacon-heading" className="text-xl font-semibold tracking-tight">
            Beacon
          </h2>
          <p className={muted}>
            See where agents improve, what needs a second look and how much the work costs.
          </p>
        </div>
        <GhostButton onClick={() => setRevision((r) => r + 1)} disabled={loading}>
          <RefreshCw aria-hidden size={14} className={loading ? "motion-safe:animate-spin" : ""} />
          {loading ? "Checking…" : "Refresh"}
        </GhostButton>
      </div>
      <details className={muted}>
        <summary className="w-fit cursor-pointer font-medium text-[var(--dock-ink)]">
          How Beacon learns from work
        </summary>
        <div className="mt-2 max-w-prose space-y-2">
          <p>
            Beacon checks the evidence each task leaves behind, such as a source match, a working preview or
            an automated review. Passing a check only tells you what that check could verify. Human ratings
            are optional and appear separately.
          </p>
          <p>
            Beacon tracks outcomes for tools, skills and knowledge. Inconclusive runs are excluded from each
            lesson’s success rate. After at least two successes and a 75% success rate, Beacon can suggest a
            relevant tool or favor a skill or document in a tie. Receiving guidance doesn’t mean the agent
            followed it.
          </p>
          <p>
            Workspace figures cover the latest 500 runs in 30 days. Reported costs and estimates are shown
            separately. Your connected Shipyard project has its own reporting period and may include the same
            work.
          </p>
        </div>
      </details>
      {!loading && result?.error && <ErrorNote message={result.error} />}
      {report && report.observations?.length > 0 && (
        <BeaconTrends
          rows={report.observations}
          agentName={agentName}
          label={label}
          onSaved={() => setRevision((n) => n + 1)}
        />
      )}
      {report && <Costs report={report} />}
      {report &&
        (report.runs ? (
          <>
            <div className="grid gap-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:gap-12">
              <Lessons lessons={report.lessons} />
              <Recent
                recent={report.recent}
                observations={report.observations ?? []}
                onSaved={() => setRevision((n) => n + 1)}
              />
            </div>
          </>
        ) : (
          <div>
            <EmptyState
              title="No runs in the last 30 days"
              body="Give an agent a task in Work. When it finishes, return here to see the outcome and any recorded costs."
            />
            <Link href="/work" className={link + " mt-3"}>
              Open Work <ArrowUpRight size={14} aria-hidden />
            </Link>
          </div>
        ))}
    </section>
  )
}
