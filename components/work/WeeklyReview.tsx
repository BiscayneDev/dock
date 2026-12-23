"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowRight, Check, RefreshCw } from "lucide-react"
import type { SwarmBriefView } from "@/app/api/swarm/route"
import {
  weeklyBudget,
  weeklyRows,
  weeklyTeam,
  type ReviewProject,
} from "@/lib/weekly-review"
import { Studio } from "./Studio"
import styles from "./WeeklyReview.module.css"

const usd = (cents: number) => "$" + (cents / 100).toFixed(2)
async function request(url: string, body?: object) {
  const response = await fetch(url, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw Error(
      data?.error || "Could not reach Dock. Check your connection and refresh.",
    )
  return data
}
const projectsUrl = "/work?tab=projects&venture=all"
export function WeeklyReview({ id }: { id: string | null }) {
  const router = useRouter()
  const [items, setItems] = useState<ReviewProject[] | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [filter, setFilter] = useState("")
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [brief, setBrief] = useState<SwarmBriefView | null>(null)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const start = Date.now()
    async function load() {
      try {
        if (id) {
          const data = await request(
            "/api/swarm?review=" + encodeURIComponent(id),
          )
          if (gone) return
          const b: SwarmBriefView = data.briefs?.[0]
          if (!b || !weeklyRows(b.context))
            throw Error("Weekly review unavailable.")
          setBrief(b)
          const pending =
            ["running", "approved"].includes(b.state) ||
            (b.state === "succeeded" &&
              (!b.synthesis || b.synthesis.synthesizedBy === "deterministic"))
          if (pending && Date.now() - start < 300000)
            timer = setTimeout(load, 5000)
        } else {
          const data = await request("/api/swarm/weekly")
          if (gone) return
          setItems(data.projects)
          setNotice(data.github)
          setSelected((s) =>
            s.filter((key) =>
              data.projects.some((p: ReviewProject) => p.id === key),
            ),
          )
        }
        setError("")
      } catch (e) {
        if (!gone) setError((e as Error).message)
      }
    }
    void load()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [id, refresh])

  async function submit() {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      if (!id) {
        const result = await request("/api/swarm/weekly", { ids: selected })
        router.push(projectsUrl + "&review=" + encodeURIComponent(result.id), {
          scroll: false,
        })
      } else {
        await request("/api/briefs/" + encodeURIComponent(id) + "/approve", {})
        setBrief((b) => (b ? { ...b, state: "approved" } : null))
        setRefresh((n) => n + 1)
        setBusy(false)
      }
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const shown = items?.filter((p) =>
    p.name.toLowerCase().includes(filter.toLowerCase()),
  )
  const rows = brief && weeklyRows(brief.context)
  const result = brief?.synthesis
  return (
    <Studio items={items} notice={notice} error={error} reviewId={id} ranking={result?.synthesizedBy !== "deterministic" ? result?.bullets : undefined}>
    <section aria-label="Hosted weekly review" className={styles.panel}>
      <header>
        <div>
          <small>DOCK &nbsp; / &nbsp; HOSTED CREW</small>
          <h2>Weekly review</h2>
        </div>
        <button
          aria-label="Refresh weekly review"
          disabled={busy}
          onClick={() => setRefresh((n) => n + 1)}
        >
          <RefreshCw size={15} />
        </button>
      </header>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {!id && (
        <>
          <p>
            Select two to four projects. Chief will rank this week’s priorities
            and flag what can wait.
          </p>
          {notice && <p>{notice}</p>}
          {!items && !error && <p role="status">Finding your projects…</p>}
          {items && (
            <>
              <input
                type="search"
                aria-label="Filter projects"
                placeholder="Find a project…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div className={styles.grid}>
                {shown?.map((p) => {
                  const checked = selected.includes(p.id)
                  return (
                    <button
                      key={p.id}
                      aria-pressed={checked}
                      disabled={busy || (!checked && selected.length >= 4)}
                      onClick={() =>
                        setSelected((ids) =>
                          checked
                            ? ids.filter((key) => key !== p.id)
                            : [...ids, p.id],
                        )
                      }
                    >
                      <span>
                        <strong>{p.name}</strong>
                        <span>
                          {p.source} · {p.updated.slice(0, 10) || "No date"}
                        </span>
                      </span>
                      {checked && <Check size={16} />}
                    </button>
                  )
                })}
                {!shown?.length && <p>No matching projects.</p>}
              </div>
              <footer>
                <span>
                  {selected.length} selected · No spend until approval
                </span>
                <button
                  className={styles.primary}
                  disabled={busy || selected.length < 2}
                  onClick={submit}
                >
                  {busy ? "Preparing…" : "Review brief"}{" "}
                  <ArrowRight size={15} />
                </button>
              </footer>
            </>
          )}
        </>
      )}
      {id && !brief && !error && <p>Opening review…</p>}
      {brief && rows && (
        <>
          {brief.state === "proposed" && (
            <p>
              The hosted crew will use the snapshot below. No code changes,
              messages or external tool calls.
            </p>
          )}
          <div className={styles.snapshot}>
            {rows.map((p) => (
              <div key={p.id}>
                <strong>{p.name}</strong>
                <p>
                  {p.updated} · {p.detail || p.source}
                </p>
              </div>
            ))}
          </div>
          <div className={styles.team}>
            {weeklyTeam.map(([key, name, task]) => {
              const run = brief.runs.find((r) => r.agentKey === key)
              return (
                <details key={key}>
                  <summary>
                    {name} · {run?.status || "Ready"}
                  </summary>
                  <p>{run?.error || run?.output || task}</p>
                </details>
              )
            })}
          </div>
          {brief.state === "proposed" ? (
            <footer>
              <span>
                Specialist budget {usd(weeklyBudget)} · Chief synthesis metered
                separately
              </span>
              <button
                className={styles.primary}
                disabled={busy}
                onClick={submit}
              >
                {busy ? "Starting…" : "Approve & run"} <ArrowRight size={15} />
              </button>
            </footer>
          ) : (
            <div aria-live="polite">
              <p>
                {brief.state} ·{" "}
                {brief.runs.filter((r) => r.status === "succeeded").length}/4
                specialists complete · {usd(brief.spentCents)} specialist spend
              </p>
              {brief.error && <p className={styles.error}>{brief.error}</p>}
              {result && result.synthesizedBy !== "deterministic" ? (
                <>
                  <h3>{result.headline}</h3>
                  {result.bullets.map((b, i) => (
                    <p key={i}>
                      <strong>
                        {i + 1}. {b.role}
                      </strong>{" "}
                      — {b.takeaway}
                    </p>
                  ))}
                  <small>
                    Chief · {result.synthesizedBy} ·{" "}
                    {brief.chiefCostUsd == null
                      ? "Chief cost unavailable"
                      : "Chief cost $" + brief.chiefCostUsd.toFixed(5)}
                  </small>
                  {brief.economics.meteredCostUsd != null && (
                    <p>
                      Metered model calls · $
                      {brief.economics.meteredCostUsd.toFixed(5)} including
                      reported Chief usage. Dock rounds specialist charges up to
                      cents.
                    </p>
                  )}
                </>
              ) : (
                brief.state === "succeeded" && (
                  <p>
                    Chief’s ranking isn’t available yet. Specialist drafts are
                    saved above.
                  </p>
                )
              )}
            </div>
          )}
        </>
      )}
      {id && (
        <footer>
          <button onClick={() => router.push(projectsUrl, { scroll: false })}>
            Back to projects
          </button>
          {brief && (
            <a href={"/work?venture=all&brief=" + encodeURIComponent(id)}>
              Open run details →
            </a>
          )}
        </footer>
      )}
    </section>
    </Studio>
  )
}
