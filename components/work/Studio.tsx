"use client"
import { useEffect, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import {
  ArrowRight,
  Orbit,
  GitBranch,
  CalendarDays,
  Inbox,
  ArrowUpRight,
  History,
} from "lucide-react"
import { useTinkerEnabled } from "@/components/assistant/Tinker"
import { saveExploreDraft } from "@/lib/explore-draft"
import { repoDraft, tasks, tools } from "@/lib/studio"
import type { ReviewProject } from "@/lib/weekly-review"
import s from "./Studio.module.css"

type HistoryData = {
  workspaceId: string
  recent: { title: string; build: string }[]
  review?: { id: string; goal: string; state: string }
  historyUnavailable: boolean
}
export function Studio({
  items,
  notice,
  error,
  reviewId,
  ranking,
  children,
}: {
  items: ReviewProject[] | null
  notice: string
  error: string
  reviewId: string | null
  ranking?: { role: string; takeaway: string }[]
  children: ReactNode
}) {
  const router = useRouter()
  const enabled = useTinkerEnabled()
  const [mode, setMode] = useState<"build" | "github" | "review">(
    reviewId ? "review" : "build",
  )
  const [opening, setOpening] = useState(false)
  async function openTracker() {
    if (opening) return
    setOpening(true)
    setWarning("")
    try {
      const response = await fetch("/tinker/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-tinker": "1" },
        body: JSON.stringify({ review: reviewId }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error || "Could not open tracker.")
      router.push(
        "/assistant?id=" +
          encodeURIComponent(data.id) +
          "&build=" +
          encodeURIComponent(data.build),
      )
    } catch (e) {
      setWarning((e as Error).message)
      setOpening(false)
    }
  }
  const [history, setHistory] = useState<HistoryData>()
  const [warning, setWarning] = useState("")
  const [drafts, setDrafts] = useState({ build: "", github: "" })
  const [repo, setRepo] = useState("")
  const repositories = items?.filter((p) => p.source === "GitHub") ?? []
  const current =
    repositories.find((r) => r.id === repo) ??
    (!repo ? repositories[0] : undefined)
  const git = mode === "github"
  const key = git ? "github" : "build"
  useEffect(() => {
    let gone = false
    fetch("/api/work/studio", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error()
        const data = await r.json()
        if (!gone) setHistory(data)
      })
      .catch(() => {
        if (!gone)
          setWarning(
            "Couldn’t reconnect to your workspace. Reload Dock to try again.",
          )
      })
    return () => {
      gone = true
    }
  }, [])
  function handoff(prompt: string, canvas: boolean) {
    if (!history?.workspaceId || !prompt.trim()) return
    const url = saveExploreDraft(history.workspaceId, prompt)
    if (!url) {
      setWarning("Allow session storage to open this draft.")
      return
    }
    router.push(url + (canvas ? "&canvas=1" : ""))
  }
  function edit(value: string) {
    setDrafts((prev) => ({ ...prev, [key]: value }))
  }
  return (
    <>
      {!reviewId && (
        <div className={s.studio} data-mode={mode}>
          <div className={s.top}>
            <nav aria-label="Project actions">
              {(
                [
                  ["build", "Tinker", Orbit],
                  ["github", "GitHub", GitBranch],
                  ["review", "Weekly review", CalendarDays],
                ] as const
              ).map(([name, label, Icon]) => (
                <button
                  key={name}
                  aria-pressed={mode === name}
                  onClick={() => setMode(name)}
                >
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </nav>
            <a href="/inbox">
              <Inbox size={16} />
              Inbox
            </a>
          </div>
          {mode !== "review" && (
            <div className={s.body} key={mode}>
              <h2>
                {git ? "What should change?" : "What would make work easier?"}
              </h2>
              <p>
                {git
                  ? "Pick a repository. Chief can inspect issues and pull requests, then draft a change for review."
                  : "Describe a tool for the way you work. Preview it in Tinker, try it out and refine it with Chief."}
              </p>
              <div className={s.paper}>
                {git && (
                  <div className={s.repo}>
                    <GitBranch size={15} />
                    <select
                      aria-label="GitHub repository"
                      value={current?.id ?? ""}
                      onChange={(e) => setRepo(e.target.value)}
                    >
                      {!current && (
                        <option value="">
                          {items
                            ? "Choose a repository"
                            : "Finding repositories…"}
                        </option>
                      )}
                      {repositories.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    {current && (
                      <a
                        href={"https://github.com/" + current.name}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View source <ArrowUpRight size={14} />
                      </a>
                    )}
                  </div>
                )}
                <textarea
                  aria-label={git ? "Repository task" : "Tool idea"}
                  rows={3}
                  maxLength={git ? 1800 : 1400}
                  value={drafts[key]}
                  onChange={(e) => edit(e.target.value)}
                  placeholder={
                    git
                      ? "Compare open PRs and show me what’s blocking release…"
                      : "I want a dashboard that turns customer interviews into a roadmap…"
                  }
                />
                <div className={s.bottom}>
                  <span>
                    {git
                      ? "Review with Chief before sending"
                      : enabled
                        ? "Editable draft · No build starts here"
                        : "Tinker unavailable · Plan with Chief"}
                  </span>
                  <button
                    disabled={
                      !history || !drafts[key].trim() || (git && !current)
                    }
                    onClick={() =>
                      handoff(
                        git && current
                          ? repoDraft(current.name, drafts.github)
                          : drafts.build,
                        !git && enabled,
                      )
                    }
                  >
                    {git || !enabled ? "Draft with Chief" : "Open in Tinker"}
                    <ArrowRight size={16} />
                  </button>
                </div>
              </div>
              <div className={s.examples}>
                {(git ? tasks : tools).map(([label, idea]) => (
                  <button key={label} onClick={() => edit(idea)}>
                    {label}
                  </button>
                ))}
              </div>
              {git && (error || notice || (!current && items)) && (
                <p>
                  {error || notice || "No repositories available."}{" "}
                  <a href="/settings">GitHub settings ↗</a>
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {mode === "review" && children}
      {reviewId && ranking?.length && enabled ? (
        <div className={s.follow}>
          <button disabled={opening} onClick={openTracker}>
            <Orbit size={17} />
            {opening ? "Opening…" : "Open weekly action tracker"}
            <ArrowRight size={15} />
          </button>
          <p className="mt-2 text-xs">
            Saved to Tinker · Crew can read these actions · Free to open
          </p>
        </div>
      ) : null}
      {warning && <p role="alert">{warning}</p>}
      {!reviewId && history && (
        <div className={s.history}>
          {history.historyUnavailable && <p>Some recent work couldn’t load.</p>}
          {((enabled && history.recent.length > 0) || history.review) && (
            <h3>
              <History size={15} />
              Pick up where you left off
            </h3>
          )}
          {enabled &&
            history.recent.map((r) => (
              <a
                key={r.build}
                href={"/tinker/open?build=" + encodeURIComponent(r.build)}
              >
                <Orbit size={16} />
                <span>{r.title}</span>
                <ArrowUpRight size={15} />
              </a>
            ))}
          {history.review && (
            <a
              href={
                "/work?tab=projects&venture=all&review=" +
                encodeURIComponent(history.review.id)
              }
            >
              <CalendarDays size={16} />
              <span>{history.review.goal}</span>
              <small>{history.review.state}</small>
              <ArrowUpRight size={15} />
            </a>
          )}
        </div>
      )}
    </>
  )
}
