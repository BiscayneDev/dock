"use client"
import { useState } from "react"
import { ArrowUpRight, ChevronDown } from "lucide-react"
import { compareRuns, matchRuns, type Observation } from "@/lib/beacon-trends"
import { BeaconReview } from "./BeaconReview"
import { sourceLink } from "./source-link"

const muted = "text-[13px] text-[var(--dock-ink-2)]"
const control =
  "min-h-9 max-w-full rounded-lg border border-[var(--dock-line)] bg-[var(--dock-panel)] px-2 text-xs"
const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
})
type Metric = ReturnType<typeof compareRuns>["cost"]
const dollars = (n: number) => (n > 0 && n < 0.00001 ? "<$0.00001" : "$" + n.toFixed(5))
const pct = (n: number) => (n * 100).toFixed(1) + "%"
function Measure({ name, m, price = false }: { name: string; m: Metric; price?: boolean }) {
  const fmt = price ? dollars : pct
  const scale = m ? (price ? Math.max(m.earlier, m.later, 0.000001) : 1) : 1
  const change = (n: number) =>
    (n > 0 ? "+" : n < 0 ? "−" : "") + (price ? dollars(Math.abs(n)) : (Math.abs(n) * 100).toFixed(1) + " pp")
  const clear = m?.interval && (m.interval[0] > 0 || m.interval[1] < 0)
  return (
    <div className="min-w-0 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h4 className="font-medium">{name}</h4>
        <span className={muted}>
          {m?.n ?? 0} {m?.n === 1 ? "pair" : "pairs"}
        </span>
      </div>
      {m ? (
        <>
          <div className="my-2 text-lg font-medium tabular-nums">
            {price && m.earlier > 0 && m.delta !== 0
              ? pct(Math.abs(m.delta) / m.earlier) + (m.delta < 0 ? " cheaper" : " more expensive")
              : m.delta === 0
                ? "No change"
                : change(m.delta)}
          </div>
          {[m.earlier, m.later].map((value, i) => (
            <div key={i} className="mb-1 flex items-center gap-2 text-xs tabular-nums">
              <span className="w-10 text-[var(--dock-ink-2)]">{i ? "Later" : "Earlier"}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/5">
                <div
                  className={"h-full rounded-full " + (i ? "bg-teal-300" : "bg-zinc-500")}
                  style={{ width: (value / scale) * 100 + "%" }}
                />
              </div>
              <span className="w-16 text-right">{fmt(value)}</span>
            </div>
          ))}
          <p className={muted + " mt-2"}>
            {m.interval
              ? (clear ? "Directional signal" : "Inconclusive") +
                " · 95% range " +
                change(m.interval[0]) +
                " to " +
                change(m.interval[1])
              : "Early read · " + (8 - m.n) + " more " + (m.n === 7 ? "pair" : "pairs") + " for a range"}
          </p>
        </>
      ) : (
        <p className={muted + " mt-3"}>
          {price
            ? "Both runs must finish and report cost."
            : name === "Rated useful"
              ? "Optional. This needs current shared ratings on both outputs."
              : name === "Automatic pass rate"
                ? "Both runs need a verdict from the same kind of check."
                : "No comparable runs yet."}
        </p>
      )}
    </div>
  )
}
export function CheckResult({ row }: { row: Observation }) {
  const pass = row.auto === "pass"
  const failed = row.auto === "fail"
  const check = row.check
  return (
    <div className="min-w-0 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
      <p className={failed ? "text-amber-200" : pass ? "text-teal-200" : "text-[var(--dock-ink-2)]"}>
        {pass ? "Passed" : failed ? "Flagged" : "No verdict"}
        {check && !["none", "unknown"].includes(check) && <> · {check}</>}
      </p>
      <p>{row.reason || "Not enough evidence for a check."}</p>
      {row.critic === "unavailable" && row.check !== "Build review" && (
        <p className={muted}>Automated reviewer unavailable</p>
      )}
      {row.critic === "revise" && row.check !== "Build review" && (
        <p className={muted}>The automated reviewer suggested changes.</p>
      )}
    </div>
  )
}

function LatestVerification({ rows }: { rows: Observation[] }) {
  const latest = rows
    .filter((row) => row.proof && Number.isFinite(Date.parse(row.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  if (!latest?.proof) return null
  const { repo, base, fix, scenario, fn, summary, toolVersion } = latest.proof
  return (
    <details key={latest.id} className="group rounded-lg border border-[var(--dock-line)] bg-[var(--dock-panel)]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-xs text-teal-200">{latest.proof.source === "cloud" ? "Cloud" : "Workspace"} before-and-after check · {date.format(new Date(latest.at))}</span>
          <span className="mt-1 block text-sm font-medium [overflow-wrap:anywhere]">{summary}</span>
        </span>
        <ChevronDown aria-hidden size={16} className="shrink-0 group-open:rotate-180" />
      </summary>
      <div className="space-y-3 px-4 pb-4 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
        <p>
          <span className={muted}>Test file · </span>
          <code>{scenario}</code>
        </p>
        <dl className="grid gap-3 border-y border-[var(--dock-line)] py-3 sm:grid-cols-2">
          {([["Before", base, "Issue reproduced"], ["After", fix, "Same test passed"]] as const).map(
            ([stage, sha, outcome]) => (
              <div key={stage}>
                <dt className="text-[var(--dock-ink-2)]">{stage}</dt>
                <dd className="font-medium">{outcome}</dd>
                <dd>
                  {sourceLink(repo, sha) && (
                    <a
                      href={`https://github.com/${repo}/commit/${sha}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 text-teal-200 hover:underline"
                    >
                      <span>{repo} · {sha.slice(0, 7)}</span>
                      <ArrowUpRight size={13} aria-hidden className="shrink-0" />
                      <span className="sr-only">View {stage.toLowerCase()} commit on GitHub in a new tab</span>
                    </a>
                  )}
                </dd>
              </div>
            ),
          )}
        </dl>
        <p className={muted}>
          The workspace runner used Pinpoint {toolVersion} to observe <code className="text-[var(--dock-ink)]">{fn}</code> running in both
          versions. This check verifies only the behavior tested by this file.
        </p>
      </div>
    </details>
  )
}

function Coverage({
  rows: eligible,
  agentName,
  onSaved,
}: {
  rows: Observation[]
  agentName: (s: string) => string
  onSaved: () => void
}) {
  const passed = eligible.filter((row) => row.auto === "pass").length
  const failed = eligible.filter((row) => row.auto === "fail").length
  const checked = passed + failed
  const unavailable = eligible.filter((row) => row.critic === "unavailable").length
  const reviewed = eligible.filter((row) => row.critic === "pass" || row.critic === "revise").length
  const feedback = eligible.filter((row) => row.feedback).length
  const checks = new Map<string, { passed: number; failed: number; missing: number }>()
  for (const row of eligible) {
    const method = row.check && !["none", "unknown"].includes(row.check) ? row.check : "No check recorded"
    const entry = checks.get(method) ?? { passed: 0, failed: 0, missing: 0 }
    if (row.auto === "pass") entry.passed++
    else if (row.auto === "fail") entry.failed++
    else entry.missing++
    checks.set(method, entry)
  }
  const exceptions = eligible
    .filter(
      (row) =>
        row.status === "succeeded" && row.useful === null && (row.auto === "fail" || row.critic === "revise"),
    )
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  if (!eligible.length) return null
  return (
    <section aria-labelledby="check-coverage" className="space-y-3 border-b border-[var(--dock-line)] pb-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="check-coverage" className="text-base font-medium">
          Automatic checks
        </h3>
        <span className={muted}>All agents · Last 30 days</span>
      </div>
      <div>
        <p className="text-lg font-medium tracking-tight tabular-nums">
          {checked} of {eligible.length} {eligible.length === 1 ? "run" : "runs"} had enough evidence for a
          verdict
        </p>
        <div aria-hidden className="my-2.5 flex h-2 overflow-hidden rounded-full bg-white/10">
          <div className="bg-teal-300" style={{ width: pct(passed / eligible.length) }} />
          <div className="bg-amber-200" style={{ width: pct(failed / eligible.length) }} />
        </div>
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] tabular-nums">
          <li className="text-teal-200">{passed} passed</li>
          <li className="text-amber-200">{failed} flagged</li>
          <li className={muted}>{eligible.length - checked} without a verdict</li>
        </ul>
      </div>
      <p className={muted}>
        Automated reviewer · {reviewed} {reviewed === 1 ? "verdict" : "verdicts"} · {unavailable} unavailable
        <br />
        {feedback} {feedback === 1 ? "run has" : "runs have"} evidence from user actions or feedback. Passing
        a check doesn’t establish that the result was useful.
      </p>
      <details className={muted}>
        <summary className="w-fit cursor-pointer font-medium text-teal-200">What was checked?</summary>
        <ul className="mt-2 max-w-prose divide-y divide-[var(--dock-line)]">
          {[...checks].map(([name, counts]) => (
            <li key={name} className="flex flex-wrap justify-between gap-x-4 py-1.5">
              <span className="text-[var(--dock-ink)]">{name}</span>
              <span>
                {counts.passed} passed · {counts.failed} flagged · {counts.missing} inconclusive
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 max-w-prose">
          Runs may have evidence from another check even when the automated reviewer was unavailable. Canceled
          runs and known duplicate tests are excluded.
        </p>
      </details>
      <LatestVerification rows={eligible} />
      {exceptions.length > 0 && (
        <div className="rounded-lg border border-amber-200/20 bg-amber-200/[0.035] px-4 py-3">
          <h4 className="font-medium">Worth a look</h4>
          <p className={muted}>
            {exceptions.length > 3 ? "Showing the latest 3 of " + exceptions.length : exceptions.length}{" "}
            flagged
            {exceptions.length === 1 ? " output" : " outputs"} without a shared rating. Review is optional.
          </p>
          <ul className="mt-1 divide-y divide-[var(--dock-line)]">
            {exceptions.slice(0, 3).map((row) => (
              <li
                key={row.surface + row.id}
                className="grid items-start gap-x-4 pt-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]"
              >
                <div>
                  <p className="font-medium [overflow-wrap:anywhere]">
                    {agentName(row.agent)} · {row.task}
                  </p>
                  <p className={muted}>
                    {row.surface} · {date.format(new Date(row.at))}
                  </p>
                </div>
                <div>
                  <CheckResult row={row} />
                  <BeaconReview id={row.id} surface={row.surface} onSaved={onSaved} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function Side({ row, title, onSaved }: { row: Observation; title: string; onSaved: () => void }) {
  return (
    <div className="min-w-0">
      <div className={muted}>
        {title} · {date.format(new Date(row.at))}
      </div>
      <div className="my-1 text-sm">
        {row.usd === null ? "Cost unavailable" : dollars(row.usd)} ·{" "}
        {row.status !== "succeeded" ? "Failed" : row.clean ? "Clean run" : "Needed recovery"}
      </div>
      <CheckResult row={row} />
      <p className={muted + " mt-1"}>
        {row.useful === null ? "No shared rating" : row.useful ? "Rated useful" : "Rated needs changes"}
      </p>
      {row.status === "succeeded" && (
        <BeaconReview key={row.id} id={row.id} surface={row.surface} onSaved={onSaved} />
      )}
    </div>
  )
}
export function BeaconTrends({
  rows,
  onSaved,
  agentName,
  label,
}: {
  rows: Observation[]
  onSaved: () => void
  agentName: (s: string) => string
  label: (s: string) => string
}) {
  const eligible = rows.filter((r) => r.status !== "cancelled" && !r.excluded)
  const agents = [...new Set(eligible.map((r) => r.agent))]
  const [selected, setAgent] = useState("")
  const agent = agents.includes(selected) ? selected : agents[0]
  const [filter, setFilter] = useState("")
  const [lesson, setLesson] = useState("")
  const mine = eligible.filter((r) => r.agent === agent)
  const tasks = [...new Set(mine.map((r) => r.task))]
  const keys = [...new Set(mine.flatMap((r) => r.keys))]
  const pairs = matchRuns(
    mine.filter((r) => !filter || r.task === filter),
    lesson,
  )
  const result = compareRuns(pairs)
  if (!eligible.length) return <p className={muted}>No eligible runs to compare yet.</p>
  return (
    <>
      {rows.some((r) => r.excluded) && (
        <details className={muted}>
          <summary className="cursor-pointer">
            Excluded from comparisons and learning · {rows.filter((r) => r.excluded).length} runs
          </summary>
          {rows
            .filter((r) => r.excluded)
            .map((r) => (
              <p className="mt-1" key={r.id}>
                {agentName(r.agent)} · {r.task} · {r.reason}{" "}
                {r.critic === "unavailable" ? "Reviewer unavailable." : ""}
              </p>
            ))}
        </details>
      )}
      <Coverage rows={eligible} agentName={agentName} onSaved={onSaved} />
      <section className="min-w-0 border-b border-[var(--dock-line)] pb-5" aria-label="Comparable tasks">
        <h3 className="text-lg font-semibold tracking-tight">Are agents improving?</h3>
        <p className={muted + " mt-1"}>
          Compare similar tasks from the last 30 days. Only runs checked the same way count toward the
          automatic pass rate.
        </p>
        <div className="my-4 flex flex-wrap items-center gap-2">
          <div className="flex max-w-full flex-wrap rounded-lg bg-[var(--dock-panel)] p-1">
            {agents.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={agent === a}
                onClick={() => {
                  setAgent(a)
                  setFilter("")
                  setLesson("")
                }}
                className="rounded-md px-3 py-1.5 text-sm aria-pressed:bg-teal-100 aria-pressed:text-zinc-950"
              >
                {agentName(a)}
              </button>
            ))}
          </div>
          <select
            className={control}
            aria-label="Task type"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All task types</option>
            {tasks.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select
            className={control}
            aria-label="Guidance comparison"
            value={lesson}
            onChange={(e) => setLesson(e.target.value)}
          >
            <option value="">Over time</option>
            <option value="*">Before vs. with guidance</option>
            {keys.map((k) => (
              <option key={k} value={k}>
                With {label(k.slice(k.indexOf("/") + 1))}
              </option>
            ))}
          </select>
        </div>
        <div aria-live="polite">
          {pairs.length ? (
            <>
              <div className="grid gap-x-7 border-y border-[var(--dock-line)] md:grid-cols-3">
                <Measure name="Automatic pass rate" m={result.automatic} />
                <Measure name="Cost per completion" m={result.cost} price />
                <Measure name="Clean runs" m={result.reliability} />
              </div>
              <p className="mt-3 font-medium">
                {result.improving
                  ? "Later runs cost less and passed more automatic checks in the same pairs."
                  : result.joint < 8
                    ? "Too few pairs to tell whether pass rates rose while costs fell."
                    : "No clear evidence of both higher pass rates and lower costs."}
              </p>
              <p className={muted}>
                {result.joint} of {pairs.length} matched {pairs.length === 1 ? "pair" : "pairs"} with both
                comparable verdicts and reported completion costs. Task difficulty can vary, so the comparison
                can’t establish what caused a change.
              </p>
              <details className="mt-3">
                <summary className="cursor-pointer py-1 font-medium text-teal-200">
                  Optional human ratings · {result.quality?.n ?? 0} rated{" "}
                  {result.quality?.n === 1 ? "pair" : "pairs"}
                </summary>
                <div className="max-w-md">
                  <Measure name="Rated useful" m={result.quality} />
                  <p className={muted}>
                    Only ratings shared with Loft on both outputs count here. Private, withdrawn or outdated
                    ratings stay out of this comparison.
                  </p>
                </div>
              </details>
              <details className="mt-1">
                <summary className="cursor-pointer py-1 font-medium text-teal-200">
                  Compare outputs and check results ({pairs.length})
                </summary>
                {pairs.map(([a, b]) => (
                  <article key={a.id + b.id} className="border-t border-[var(--dock-line)] py-3">
                    <h4 className="mb-2 text-sm font-medium">
                      {a.task} · {a.surface}
                    </h4>
                    {(a.auto === "unknown" || b.auto === "unknown" || a.check !== b.check) && (
                      <p className={muted + " mb-2"}>
                        {a.auto === "unknown" || b.auto === "unknown"
                          ? "Excluded from the pass rate because a verdict is missing."
                          : "Excluded from the pass rate because the checks differ."}
                      </p>
                    )}
                    <div className="grid gap-4 md:grid-cols-2">
                      <Side row={a} title="Earlier" onSaved={onSaved} />
                      <Side row={b} title="Later" onSaved={onSaved} />
                    </div>
                  </article>
                ))}
              </details>
            </>
          ) : (
            <p className="my-3">
              {lesson
                ? "No later run with this guidance has a matching earlier run without guidance."
                : "No comparable pairs yet. Repeat a similar task in the same project to start a comparison."}
            </p>
          )}
        </div>
        <details className={muted + " mt-2"}>
          <summary className="cursor-pointer">How matching works</summary>
          <div className="mt-2 max-w-prose space-y-2 leading-relaxed">
            <p>
              Beacon groups runs by agent, project, workflow, mode, request intent, topic and request length
              in doubling bands. It uses keyword rules and requires identical normalized requests for unknown
              topics. Difficulty and model choice can still vary.
            </p>
            <p>
              Each group pairs its older half with its newer half, skipping the middle run for odd counts.
              Guidance mode pairs later suggestions with earlier runs that had none. Each run appears once per
              comparison. Cancellations are excluded.
            </p>
            <p>
              Costs average reported inference charges on completed pairs, including recorded retries and
              critiques. Estimates are excluded. Clean runs finished without recorded tool errors or a Tinker
              repair. Chat includes recorded interruptions when available.
            </p>
            <p>
              Pass rates exclude inconclusive results and pairs checked by different methods. A higher pass
              rate can reflect fewer detectable issues. It doesn’t tell us whether you liked the output. After
              eight pairs, Beacon uses Loft’s paired resampling method to show an approximate 95% range for
              the change in dollars or percentage points (pp). Repeated tasks may be correlated. Beacon only
              calls an improvement when both cost and pass rate ranges favor the later runs on the same pairs.
            </p>
          </div>
        </details>
      </section>
    </>
  )
}
