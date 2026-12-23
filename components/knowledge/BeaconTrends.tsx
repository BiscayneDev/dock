"use client"
import { useState } from "react"
import { compareRuns, matchRuns, type Observation } from "@/lib/beacon-trends"
import { BeaconReview } from "./BeaconReview"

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
              ? "Rate both outputs in a pair and share the reviews with Loft to compare quality."
              : "No comparable runs yet."}
        </p>
      )}
    </div>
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
      <p className={muted}>
        {row.useful === null ? "No shared rating" : row.useful ? "Useful" : "Needs changes"}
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
  const agents = [...new Set(rows.map((r) => r.agent))]
  const [selected, setAgent] = useState("")
  const agent = agents.includes(selected) ? selected : agents[0]
  const [filter, setFilter] = useState("")
  const [lesson, setLesson] = useState("")
  const mine = rows.filter((r) => r.agent === agent)
  const tasks = [...new Set(mine.map((r) => r.task))]
  const keys = [...new Set(mine.flatMap((r) => r.keys))]
  const pairs = matchRuns(mine.filter((r) => !filter || r.task === filter), lesson)
  const result = compareRuns(pairs)
  return (
    <section className="min-w-0 border-b border-[var(--dock-line)] pb-5" aria-label="Comparable tasks">
      <h3 className="text-lg font-semibold tracking-tight">Are agents improving?</h3>
      <p className={muted + " mt-1"}>
        Compare earlier and later work of the same kind over the last 30 days.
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
              <Measure name="Cost per completion" m={result.cost} price />
              <Measure name="Rated useful" m={result.quality} />
              <Measure name="Clean runs" m={result.reliability} />
            </div>
            <p className="mt-3 font-medium">
              {result.improving
                ? "Lower cost and higher usefulness in the same rated pairs."
                : result.joint < 8
                  ? "Too early to call a joint improvement."
                  : "No clear joint improvement."}
            </p>
            <p className={muted}>
              {result.joint} of {pairs.length} matched {pairs.length === 1 ? "pair has" : "pairs have"} both
              ratings and reported costs. These comparisons cannot establish what caused a change.
            </p>
            <details className="mt-3">
              <summary className="cursor-pointer py-1 font-medium text-teal-200">
                Compare and rate outputs ({pairs.length})
              </summary>
              {pairs.map(([a, b]) => (
                <article key={a.id + b.id} className="border-t border-[var(--dock-line)] py-3">
                  <h4 className="mb-2 text-sm font-medium">{a.task}</h4>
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
            Beacon groups runs by agent, project, workflow, mode, request intent, topic and request length in
            doubling bands. It uses keyword rules and requires identical normalized requests for unknown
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
            repair. Chat only includes completed replies.
          </p>
          <p>
            Usefulness uses current shared Loft ratings on both outputs. Private, withdrawn and stale reviews
            are excluded. After eight pairs, Beacon uses Loft’s paired resampling method to show an
            approximate 95% range for the change in dollars or percentage points (pp). Repeated tasks may be
            correlated. A joint improvement requires both ranges to favor the later runs on the same pairs.
          </p>
        </div>
      </details>
    </section>
  )
}
