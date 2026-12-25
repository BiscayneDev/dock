"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { ArrowUp, ChevronDown, X } from "lucide-react"
import { INLINE_PREVIEW_SANDBOX } from "@/lib/html-preview-pure"
import { forkSrcDoc } from "@/lib/preview-fork"

type Props = { id: string; pinnedVersion?: number; onClose: () => void; onSaved: (version: number) => void }
type LandingBindingShape = {
  productRepo: string
  landingRepo: string
  targetPath: string
  liveUrl: string | null
} | null
type Artifact = {
  id: string
  title: string
  html: string
  version: number
  history: { version: number; note: string }[]
  landingBinding?: LandingBindingShape
}
type StagedPr = {
  decisionId: string
  repo: string
  targetPath: string
  branchName: string
  reused?: boolean
}

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dock-ready)]"
const secondary = `min-h-11 cursor-pointer rounded-lg px-3 text-sm hover:bg-[var(--dock-selection)] ${focus}`

export function ArtifactReview(props: Props) {
  // A different artifact must never inherit a draft, pending save or cached HTML.
  return <Review key={JSON.stringify([props.id, props.pinnedVersion])} {...props} />
}

function Review({ id, pinnedVersion, onClose, onSaved }: Props) {
  const titleId = useId()
  const noteId = useId()
  const repoId = useId()
  const pathId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const url = `/api/inbox/artifacts/${encodeURIComponent(id)}`
  const [latest, setLatest] = useState<Artifact>()
  const [past, setPast] = useState<Artifact>()
  const [loading, setLoading] = useState<number | "latest" | null>(pinnedVersion ?? "latest")
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState("")
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [notice, setNotice] = useState("")
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop")
  const [landingBinding, setLandingBinding] = useState<LandingBindingShape>(null)
  const [pushOpen, setPushOpen] = useState(false)
  const [repoInput, setRepoInput] = useState("")
  const [pathInput, setPathInput] = useState("public/landing.html")
  const [pushing, setPushing] = useState(false)
  const [pushError, setPushError] = useState("")
  const [stagedPr, setStagedPr] = useState<StagedPr | null>(null)
  const initializedInputs = useRef(false)
  const lastVersionRef = useRef<number | undefined>(undefined)

  const [failedVersion, setFailedVersion] = useState<number>()
  const shown = failedVersion === undefined ? past ?? latest : undefined
  const srcDoc = useMemo(() => shown && forkSrcDoc(shown.html, id), [shown, id])

  useEffect(() => {
    if (!latest) return
    if (lastVersionRef.current !== undefined && lastVersionRef.current !== latest.version) {
      setStagedPr(null)
      setPushError("")
    }
    lastVersionRef.current = latest.version
  }, [latest])

  const applyBinding = useCallback((binding: LandingBindingShape | undefined) => {
    const normalized = binding ?? null
    setLandingBinding(normalized)
    if (normalized) {
      setRepoInput(normalized.landingRepo)
      if (!initializedInputs.current) {
        setPathInput(normalized.targetPath || "public/landing.html")
      }
      initializedInputs.current = true
    } else if (!initializedInputs.current) {
      initializedInputs.current = true
    }
  }, [])

  const load = useCallback(async (version: number | undefined = pinnedVersion) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    try {
      const response = await fetch(version === undefined ? url : `${url}?version=${version}`, { signal, cache: "no-store" })
      if (!response.ok) throw new Error()
      const data: Artifact = await response.json()
      if (signal.aborted) return
      if (data.id !== id || (version !== undefined && data.version !== version)) throw new Error()
      if (version === undefined) {
        setRefreshFailed(false)
        setLatest(data)
        setPast(undefined)
        applyBinding(data.landingBinding)
      } else setPast(data)
    } catch {
      if (!signal.aborted) {
        if (version === undefined) setRefreshFailed(true)
        else setFailedVersion(version)
        setError("Couldn’t load this version. Try again.")
      }
    } finally {
      if (!signal.aborted) setLoading(null)
    }
  }, [id, url, pinnedVersion, applyBinding])

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    // Wait until the dialog survives Strict Mode's mount/cleanup cycle before
    // fetching. A dismissed or replaced dialog must never start a late request.
    let active = true
    queueMicrotask(() => { if (active) void load(pinnedVersion) })
    return () => {
      active = false
      request.current?.abort()
      element.close()
    }
  }, [load, pinnedVersion])

  function select(version?: number) {
    if (saving) return
    setError("")
    setNotice("")
    setFailedVersion(undefined)
    setLoading(version ?? "latest")
    void load(version)
  }

  const submitting = useRef(false)
  async function save() {
    const note = draft.trim()
    if (failedVersion !== undefined || pinnedVersion !== undefined || submitting.current || !note || !latest || past || refreshFailed || loading !== null) return
    submitting.current = true
    setSaving(true)
    setError("")
    setNotice("")
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    let data: Artifact
    try {
      const response = await fetch(url, {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: latest.version, note }),
      })
      if (signal.aborted) return
      if (response.status === 409) {
        setNotice("A newer version is available. Review it before resending your note.")
        setLoading("latest")
        void load()
        return
      }
      if (!response.ok) throw new Error()
      data = await response.json()
    } catch {
      if (!signal.aborted) setError("Couldn’t send your note. Your draft is still here.")
      return
    } finally {
      submitting.current = false
      setSaving(false)
    }
    if (signal.aborted) return
    setLatest(data)
    applyBinding(data.landingBinding)
    setDraft("")
    setNotice(`Version ${data.version} saved.`)
    onSaved(data.version)
  }

  const pushingRef = useRef(false)
  async function stagePr() {
    if (failedVersion !== undefined || pinnedVersion !== undefined || pushingRef.current || !latest || past || loading !== null || !repoInput.trim()) return
    pushingRef.current = true
    setPushing(true)
    setPushError("")
    try {
      const response = await fetch(`${url}/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: latest.version,
          ...(landingBinding ? {} : { landingRepo: repoInput.trim() }),
          targetPath: pathInput.trim(),
        }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        setPushError(typeof payload?.error === "string" ? payload.error : "Could not stage pull request.")
        return
      }
      setStagedPr({
        decisionId: String(payload.decisionId),
        repo: String(payload.repo),
        targetPath: String(payload.targetPath),
        branchName: String(payload.branchName),
        reused: Boolean(payload.reused),
      })
    } catch {
      setPushError("Could not stage pull request.")
    } finally {
      pushingRef.current = false
      setPushing(false)
    }
  }

  const versions = latest && [...new Set([latest.version, ...latest.history.map(item => item.version)])].sort((a,b) => b-a)
  const context = latest?.history.find(item => item.version === shown?.version)?.note
  const title = shown?.title || "Artifact review"
  const busy = loading !== null

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose() }}
      data-artifact-review data-pinned-version={pinnedVersion} className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-[var(--dock-canvas)] p-0 font-sans text-sm text-[var(--dock-ink)] open:flex open:flex-col backdrop:bg-black">
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--dock-line-2)] px-4 py-3 min-[890px]:gap-4 min-[890px]:px-8 min-[890px]:py-4">
        <h1 id={titleId} title={title} className="min-w-0 truncate text-xl font-semibold tracking-[-.025em] min-[890px]:text-2xl min-[890px]:leading-[1.15]">{title}</h1>
        {pinnedVersion !== undefined && <span className="shrink-0 text-sm text-[var(--dock-ink-2)]">v{pinnedVersion} · Read-only</span>}
        {latest && (
          <div className="relative shrink-0 text-[var(--dock-ink-2)]">
            <select aria-label="Version" value={typeof loading === "number" ? loading : failedVersion ?? shown?.version} disabled={saving}
              onChange={event => {
                const version = Number(event.target.value)
                select(version === latest.version ? undefined : version)
              }}
              className={`h-11 cursor-pointer appearance-none rounded-lg bg-transparent pr-7 pl-3 font-medium text-sm tabular-nums hover:bg-[var(--dock-selection)] ${focus}`}>
              {versions?.map(v => <option key={v} value={v}>v{v}{v === latest.version ? " · Latest" : ""}</option>)}
            </select>
            <ChevronDown aria-hidden size={14} className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2" />
          </div>
        )}
        <div role="group" aria-label="Preview viewport" className="ml-auto hidden shrink-0 items-center rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-surface)] p-0.5 text-xs sm:flex">
          <button
            type="button"
            aria-pressed={viewport === "desktop"}
            onClick={() => setViewport("desktop")}
            className={`min-h-8 cursor-pointer rounded-md px-2 font-medium transition-colors sm:px-2.5 ${
              viewport === "desktop" ? "bg-[var(--dock-selection)] text-[var(--dock-ink)]" : "text-[var(--dock-ink-2)] hover:text-[var(--dock-ink)]"
            } ${focus}`}
          >
            Desktop
          </button>
          <button
            type="button"
            aria-pressed={viewport === "mobile"}
            onClick={() => setViewport("mobile")}
            className={`min-h-8 cursor-pointer rounded-md px-2 font-mono tabular-nums transition-colors sm:px-2.5 ${
              viewport === "mobile" ? "bg-[var(--dock-selection)] text-[var(--dock-ink)]" : "text-[var(--dock-ink-2)] hover:text-[var(--dock-ink)]"
            } ${focus}`}
          >
            390px
          </button>
        </div>
        <button type="button" aria-label="Close review" onClick={onClose} className={`${secondary} ml-auto shrink-0 sm:ml-0`}><X size={20} /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col min-[890px]:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center p-3 min-[890px]:p-5">
          {busy || !shown ? (
            error ? <div><p role="alert">{error}</p><button className={secondary} onClick={() => select(failedVersion ?? pinnedVersion)}>Retry</button></div>
              : <p role="status" className="text-[var(--dock-ink-2)]">Loading preview…</p>
          ) : viewport === "mobile" ? (
            <div className="mx-auto flex w-full max-w-[390px] flex-1 min-h-0 flex-col border-x border-[var(--dock-line-2)]">
              <iframe key={shown.version} title="Artifact preview" sandbox={INLINE_PREVIEW_SANDBOX} srcDoc={srcDoc}
                className="w-full flex-1 min-h-0 min-w-0 rounded-lg border-0 bg-white" />
            </div>
          ) : (
            <iframe key={shown.version} title="Artifact preview" sandbox={INLINE_PREVIEW_SANDBOX} srcDoc={srcDoc}
              className="w-full flex-1 min-h-0 min-w-0 rounded-lg border-0 bg-white" />
          )}
        </div>
        {shown && pinnedVersion === undefined && (
          <aside className="max-h-[43dvh] shrink-0 space-y-4 overflow-y-auto border-t border-[var(--dock-line-2)] bg-[var(--dock-surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] min-[890px]:max-h-none min-[890px]:w-[clamp(300px,26vw,420px)] min-[890px]:space-y-6 min-[890px]:border-t-0 min-[890px]:border-l min-[890px]:p-6">
            {context && <div className={past ? "" : "hidden min-[890px]:block"}>
              <p className="mb-2 font-medium text-xs text-[var(--dock-ink-2)]">Note for v{shown.version}</p>
              <p className="max-h-[20dvh] overflow-auto leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{context}</p>
            </div>}
            {error && <p role="alert">{error}</p>}
            {refreshFailed && !past && !busy && <button aria-label="Reload latest" className={secondary} onClick={() => select()}>Reload latest</button>}
            {notice && <p role="status" className="text-[var(--dock-ink-2)]">{notice}</p>}
            {past ? (
              <div>
                <p className="text-[var(--dock-ink-2)]">This version is read-only.</p>
                <button className={`${secondary} -ml-3 underline underline-offset-4`} onClick={() => select()}>Return to latest</button>
              </div>
            ) : (
              <>
                <form className="space-y-2.5 min-[890px]:space-y-3" onSubmit={event => { event.preventDefault(); void save() }}>
                  <label htmlFor={noteId} className="block text-base font-medium tracking-tight min-[890px]:text-lg">Note to Chief</label>
                  <textarea id={noteId} value={draft} disabled={saving || busy} maxLength={2000}
                    onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        event.currentTarget.form?.requestSubmit()
                      }
                    }}
                    placeholder="What would you like to change?"
                    className={`block h-16 w-full resize-none rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-canvas)] p-3 text-base leading-relaxed placeholder:text-[var(--dock-ink-2)] sm:h-20 min-[890px]:h-40 ${focus}`} />
                  <button type="submit" disabled={busy || saving || refreshFailed || !draft.trim()}
                    className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-[var(--dock-ink)] px-4 text-[13.5px] font-medium text-[var(--dock-canvas)] enabled:hover:opacity-90 disabled:cursor-default disabled:opacity-50 ${focus}`}>
                    {saving ? "Revising preview…" : "Send to Chief"}<ArrowUp size={16} aria-hidden />
                  </button>
                </form>
                <div className="mt-3 border-t border-[var(--dock-line-2)] pt-3">
                  <button
                    type="button"
                    aria-expanded={pushOpen}
                    onClick={() => setPushOpen(open => !open)}
                    className={`flex min-h-11 w-full cursor-pointer items-center justify-between rounded-lg border border-[var(--dock-line-2)] bg-transparent px-3 text-left text-xs font-medium text-[var(--dock-ink)] hover:bg-[var(--dock-selection)] min-[890px]:min-h-9 ${focus}`}
                  >
                    <span>Stage GitHub PR</span>
                    <ChevronDown aria-hidden size={14} className={`text-[var(--dock-ink-2)] transition-transform ${pushOpen ? "rotate-180" : ""}`} />
                  </button>
                  {pushOpen && (
                    <div className="mt-3 space-y-3">
                      <div className="space-y-1">
                        <label htmlFor={repoId} className="block text-xs font-medium text-[var(--dock-ink-2)]">Repository</label>
                        <input
                          id={repoId}
                          type="text"
                          aria-label="Target repository"
                          value={repoInput}
                          readOnly={Boolean(landingBinding)}
                          onChange={event => setRepoInput(event.target.value)}
                          placeholder="owner/repo"
                          className={`block min-h-9 w-full rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-canvas)] px-3 font-mono text-xs text-[var(--dock-ink)] placeholder:text-[var(--dock-ink-2)] read-only:opacity-75 ${focus}`}
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor={pathId} className="block text-xs font-medium text-[var(--dock-ink-2)]">Target file</label>
                        <input
                          id={pathId}
                          type="text"
                          aria-label="Target file path"
                          value={pathInput}
                          onChange={event => setPathInput(event.target.value)}
                          placeholder="public/landing.html or app/page.tsx"
                          className={`block min-h-9 w-full rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-canvas)] px-3 font-mono text-xs text-[var(--dock-ink)] placeholder:text-[var(--dock-ink-2)] ${focus}`}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={pushing || busy || !repoInput.trim()}
                        onClick={() => void stagePr()}
                        className={`flex min-h-11 w-full cursor-pointer items-center justify-center rounded-lg border border-[var(--dock-line-2)] bg-white/[0.04] px-3 text-xs font-medium text-[var(--dock-ink)] enabled:hover:bg-white/[0.08] disabled:cursor-default disabled:opacity-50 min-[890px]:min-h-9 ${focus}`}
                      >
                        {pushing ? "Staging…" : "Create draft PR in Inbox"}
                      </button>
                      {pushError && <p role="alert" className="text-xs text-[var(--dock-ink)]">{pushError}</p>}
                      {stagedPr && (
                        <div className="space-y-1.5 rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-canvas)] p-2.5 text-xs">
                          <p className="text-[var(--dock-ink-2)] [overflow-wrap:anywhere]">
                            Draft PR staged for {stagedPr.repo} ({stagedPr.targetPath})
                          </p>
                          <a
                            href={`/inbox?d=${encodeURIComponent(stagedPr.decisionId)}`}
                            className={`inline-block font-medium text-[var(--dock-ink)] underline underline-offset-4 hover:text-[var(--dock-ready)] ${focus}`}
                          >
                            Review &amp; approve PR in Inbox -&gt;
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>
    </dialog>
  )
}
