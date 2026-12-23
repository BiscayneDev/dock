"use client"

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import type {
  CurateResponse,
  CuratorProposal,
  DocsResponse,
  ExportBundle,
  ExportResponse,
  FlagCounts,
  FlagsResponse,
  KnowledgeDocument,
  KnowledgeFlag,
  ProposalsResponse,
  StatusFilter,
  TypeFilter,
} from "./types"
import {
  countOf,
  errorMessage,
  isPending,
  relativeTime,
  typeBadge,
} from "./format"
import { GhostButton } from "./badges"
import { Connections } from "./Connections"
import { GithubSync } from "./GithubSync"
import { DocViewer } from "./DocViewer"
import { FlagsQueue } from "./FlagsQueue"
import { ProposalQueue } from "./ProposalCard"

type KnowledgeTab = "library" | "curation" | "connections"

const TYPE_TABS: Array<{ id: TypeFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "github", label: "GitHub" },
  { id: "skill", label: "Skills" },
  { id: "domain", label: "Domain" },
  { id: "data_access", label: "Data access" },
]

const STATUS_TABS: Array<{ id: StatusFilter; label: string }> = [
  { id: "all", label: "Any status" },
  { id: "active", label: "Active" },
  { id: "stale", label: "Stale" },
  { id: "superseded", label: "Superseded" },
]

function normalizeKnowledgeTab(raw: string | null): KnowledgeTab {
  if (raw === "connections") return raw
  if (raw === "curation" || raw === "flags" || raw === "proposals") return "curation"
  return "library"
}

function normalizeTypeFilter(raw: string | null): TypeFilter {
  if (raw === "github" || raw === "skill" || raw === "domain" || raw === "data_access") return raw
  return "all"
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" })
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (HTTP ${res.status}).`)
  }
  return data as T
}

function KnowledgeInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const activeTab = normalizeKnowledgeTab(searchParams.get("tab"))
  const typeFilter = normalizeTypeFilter(searchParams.get("type"))


  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [searchInput, setSearchInput] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")



  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchInput.trim()), 180)
    return () => clearTimeout(t)
  }, [searchInput])

  const setTab = useCallback(
    (next: KnowledgeTab) => {
      const params = new URLSearchParams(searchParams.toString())
      if (next === "library") params.delete("tab")
      else params.set("tab", next)
      const qs = params.toString()
      router.replace(`/knowledge${qs ? `?${qs}` : ""}`, { scroll: false })
    },
    [router, searchParams],
  )

  const selectType = useCallback(
    (next: TypeFilter) => {
      const params = new URLSearchParams(searchParams.toString())
      if (next === "all") params.delete("type")
      else params.set("type", next)
      const qs = params.toString()
      router.replace(`/knowledge${qs ? `?${qs}` : ""}`, { scroll: false })
    },
    [router, searchParams],
  )

  const [docs, setDocs] = useState<KnowledgeDocument[]>([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [graphVersion, setGraphVersion] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const [flags, setFlags] = useState<KnowledgeFlag[]>([])
  const [counts, setCounts] = useState<FlagCounts>({ missing: 0, wrong: 0, stale: 0 })
  const [flagsLoading, setFlagsLoading] = useState(true)
  const [flagsError, setFlagsError] = useState<string | null>(null)

  const [proposals, setProposals] = useState<CuratorProposal[]>([])
  const [proposalsLoading, setProposalsLoading] = useState(true)
  const [proposalsError, setProposalsError] = useState<string | null>(null)
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null)
  const [errorsByProposal, setErrorsByProposal] = useState<Record<string, string>>({})
  const [showDecided, setShowDecided] = useState(false)

  const [curating, setCurating] = useState(false)
  const [curateNote, setCurateNote] = useState<string | null>(null)
  const [curateError, setCurateError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const docRequest = useRef<symbol | null>(null)
  const loadDocs = useCallback(async () => {
    const request = Symbol()
    docRequest.current = request
    setDocsLoading(true)
    try {
      const params = new URLSearchParams()
      if (typeFilter !== "all" && typeFilter !== "github") params.set("type", typeFilter)
      if (statusFilter !== "all") params.set("status", statusFilter)
      if (debouncedQuery) params.set("q", debouncedQuery)
      const qs = params.toString()
      const data = await fetchJson<DocsResponse | KnowledgeDocument[]>(
        `/api/knowledge/docs${qs ? `?${qs}` : ""}`,
      )
      if (request !== docRequest.current) return
      const payload = data as DocsResponse | KnowledgeDocument[] | null
      const list = Array.isArray(payload)
        ? payload
        : (payload as Partial<DocsResponse> | null)?.documents
      const results = Array.isArray(list) ? list : []
      setDocs(typeFilter === "github" ? results.filter(doc => doc.docId?.startsWith("repo/")) : results)
      setDocsError(null)
    } catch (e) {
      if (request === docRequest.current) setDocsError(errorMessage(e, "Could not load documents."))
    } finally {
      if (request === docRequest.current) setDocsLoading(false)
    }
  }, [typeFilter, statusFilter, debouncedQuery])

  const loadFlags = useCallback(async () => {
    setFlagsLoading(true)
    try {
      const data = await fetchJson<FlagsResponse>("/api/knowledge/flags")
      setFlags(Array.isArray(data?.flags) ? data.flags : [])
      const raw = data?.counts ?? {}
      setCounts({
        missing: countOf(raw.missing),
        wrong: countOf(raw.wrong),
        stale: countOf(raw.stale),
      })
      setFlagsError(null)
    } catch (e) {
      setFlagsError(errorMessage(e, "Could not load flags."))
    } finally {
      setFlagsLoading(false)
    }
  }, [])

  const loadProposals = useCallback(async () => {
    setProposalsLoading(true)
    try {
      const data = await fetchJson<ProposalsResponse>("/api/knowledge/proposals")
      setProposals(Array.isArray(data?.proposals) ? data.proposals : [])
      setProposalsError(null)
    } catch (e) {
      setProposalsError(errorMessage(e, "Could not load proposals."))
    } finally {
      setProposalsLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDocs(), 0)
    return () => {
      clearTimeout(timer)
      docRequest.current = null
    }
  }, [loadDocs])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadFlags()
      void loadProposals()
    }, 0)
    return () => clearTimeout(timer)
  }, [loadFlags, loadProposals])

  const sortedProposals = useMemo(
    () =>
      [...proposals].sort((a, b) => {
        const aPending = isPending(a.status) ? 0 : 1
        const bPending = isPending(b.status) ? 0 : 1
        if (aPending !== bPending) return aPending - bPending
        return Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? "")
      }),
    [proposals],
  )

  const pendingCount = useMemo(
    () => sortedProposals.filter((proposal) => isPending(proposal.status)).length,
    [sortedProposals],
  )

  const selectedDoc = useMemo(
    () => docs.find((doc) => doc.id === selectedId) ?? docs[0] ?? null,
    [docs, selectedId],
  )

  const anyLoading = docsLoading || flagsLoading || proposalsLoading
  const curationQueueCount = flags.length + pendingCount

  function setProposalError(id: string, message: string | null) {
    setErrorsByProposal((prev) => {
      const next = { ...prev }
      if (message) next[id] = message
      else delete next[id]
      return next
    })
  }

  async function refreshAll() {
    await Promise.allSettled([loadDocs(), loadFlags(), loadProposals()])
  }

  async function runCurator() {
    setCurating(true)
    setCurateNote(null)
    setCurateError(null)
    try {
      const res = await fetch("/api/knowledge/curate", { method: "POST", cache: "no-store" })
      const data = (await res.json().catch(() => null)) as (CurateResponse & { error?: string }) | null
      if (!res.ok) {
        throw new Error(data?.error ?? `Curator failed (HTTP ${res.status}).`)
      }
      const created = countOf(data?.created)
      const conflicts = countOf(data?.conflicts)
      const ignored = countOf(data?.ignored)
      setCurateNote(
        `Curator finished · ${created} created · ${conflicts} conflict${conflicts === 1 ? "" : "s"} · ${ignored} ignored.`,
      )
      await Promise.allSettled([loadDocs(), loadFlags(), loadProposals()])
    } catch (e) {
      setCurateError(errorMessage(e, "Could not run the curator."))
    } finally {
      setCurating(false)
    }
  }

  async function exportBundle() {
    setExporting(true)
    setExportError(null)
    try {
      const res = await fetch("/api/knowledge/export", { cache: "no-store" })
      const data = (await res.json().catch(() => null)) as (ExportResponse & { error?: string }) | null
      if (!res.ok) {
        throw new Error(data?.error ?? `Export failed (HTTP ${res.status}).`)
      }
      const bundle: ExportBundle = data?.bundle ?? (data as unknown as ExportBundle)
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = `dock-knowledge-bundle-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      setExportError(errorMessage(e, "Could not export the bundle."))
    } finally {
      setExporting(false)
    }
  }

  async function decide(proposal: CuratorProposal, action: "approve" | "reject", reason?: string) {
    setBusyProposalId(proposal.id)
    setProposalError(proposal.id, null)
    try {
      const res = await fetch(`/api/knowledge/proposals/${encodeURIComponent(proposal.id)}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      })
      const data = (await res.json().catch(() => null)) as {
        proposal?: CuratorProposal
        error?: string
      } | null
      if (!res.ok) {
        const message =
          data?.error ??
          (res.status === 409
            ? "This proposal is no longer pending — the list has been refreshed."
            : `Could not record the decision (HTTP ${res.status}).`)
        setProposalError(proposal.id, message)
        if (res.status === 409 || res.status === 410) {
          await loadProposals()
        }
        return
      }
      const updated = data?.proposal
      if (updated && updated.id) {
        setProposals((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      } else {
        await loadProposals()
      }
    } catch (e) {
      setProposalError(proposal.id, errorMessage(e, "Could not reach the server."))
    } finally {
      setBusyProposalId(null)
    }
  }

  return (
    <div
      className="mx-auto flex w-full max-w-[1120px] flex-col gap-6 px-5 pb-24 pt-2 lg:px-8"
      data-testid="knowledge-page"
    >
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
              Knowledge
            </h1>
            <p className="mt-1.5 max-w-[68ch] text-[14px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
              The documents and project context your agents use when they work.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <GhostButton onClick={() => void refreshAll()} disabled={anyLoading}>
              Reload library
            </GhostButton>
            <GhostButton onClick={() => void exportBundle()} disabled={exporting}>
              {exporting ? "Exporting…" : "Export"}
            </GhostButton>
            <GhostButton onClick={() => void runCurator()} disabled={curating}>
              {curating ? "Curating…" : "Run curator"}
            </GhostButton>
          </div>
        </div>

        <GithubSync refresh={async () => { setGraphVersion(v => v + 1); await loadDocs() }} />
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div
            role="tablist"
            aria-label="Knowledge views"
            className="inline-flex rounded-[8px] border p-1"
            style={{
              backgroundColor: "var(--dock-panel)",
              borderColor: "var(--dock-line)",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "library"}
              onClick={() => setTab("library")}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                backgroundColor: activeTab === "library" ? "var(--dock-selection)" : "transparent",
                color: activeTab === "library" ? "var(--dock-ink)" : "var(--dock-ink-2)",
                fontWeight: activeTab === "library" ? 500 : 400,
              }}
            >
              <span>Library</span>
              {!docsLoading && (
                <span className="font-mono text-[10.5px] tabular-nums" style={{ color: "#6b6b73" }}>
                  {docs.length}
                </span>
              )}
            </button>
            <button type="button" role="tab" aria-selected={activeTab === "connections"}
              onClick={() => setTab("connections")}
              className="min-h-8 rounded-md px-3 text-[13px] text-[var(--dock-ink-2)] aria-selected:bg-[var(--dock-selection)] aria-selected:text-[var(--dock-ink)]">
              Connections
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "curation"}
              onClick={() => setTab("curation")}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[6px] px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
              style={{
                backgroundColor: activeTab === "curation" ? "var(--dock-selection)" : "transparent",
                color: activeTab === "curation" ? "var(--dock-ink)" : "var(--dock-ink-2)",
                fontWeight: activeTab === "curation" ? 500 : 400,
              }}
            >
              <span>Review</span>
              {!flagsLoading && !proposalsLoading && (
                <span className="font-mono text-[10.5px] tabular-nums" style={{ color: "#6b6b73" }}>
                  {curationQueueCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums" style={{ color: "#6b6b73" }}>
            {curateNote ? <span style={{ color: "var(--dock-ready)" }}>{curateNote}</span> : null}
            {curateError ? (
              <span style={{ color: "#f0b9b9" }} role="alert">
                {curateError}
              </span>
            ) : null}
            {exportError ? (
              <span style={{ color: "#f0b9b9" }} role="alert">
                {exportError}
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {activeTab === "connections" ? (
        <Connections key={graphVersion} read={docId => {
          setSearchInput(docId)
          setDebouncedQuery(docId)
          setStatusFilter("all")
          setSelectedId(null)
          router.replace("/knowledge?type=github", { scroll: false })
        }} />
      ) : activeTab === "library" ? (
        <section className="flex flex-col gap-3">
          {/* Compact single-row filter + live search toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filter by knowledge type"
              className="flex flex-wrap gap-1 rounded-[8px] border p-1"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
              }}
            >
              {TYPE_TABS.map((tab) => {
                const active = typeFilter === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectType(tab.id)}
                    className="rounded-[6px] px-2.5 py-1 text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
                    style={{
                      backgroundColor: active ? "var(--dock-selection)" : "transparent",
                      color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              aria-label="Filter by status"
              className="min-h-[36px] rounded-[8px] border px-3 text-[12.5px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
                color: "var(--dock-ink)",
              }}
            >
              {STATUS_TABS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>

            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Filter by title, tag, or body…"
              aria-label="Search knowledge"
              className="min-h-[36px] min-w-[200px] flex-1 rounded-[8px] border px-3 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 sm:ml-auto sm:max-w-[280px]"
              style={{
                backgroundColor: "var(--dock-panel)",
                color: "var(--dock-ink)",
                borderColor: "var(--dock-line)",
              }}
            />
          </div>

          {docsError ? (
            <p
              className="rounded-[10px] border px-4 py-3 text-[13px]"
              style={{
                color: "#f0b9b9",
                backgroundColor: "var(--dock-panel)",
                borderColor: "rgba(240, 185, 185, 0.28)",
              }}
              role="alert"
            >
              {docsError}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[340px_minmax(0,1fr)]">
            <div
              className="self-start overflow-hidden rounded-[10px] border"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
              }}
              data-testid="document-list"
            >
              {docsLoading ? (
                <p className="px-4 py-6 text-[13px]" style={{ color: "var(--dock-ink-2)" }} role="status">
                  Loading documents…
                </p>
              ) : docs.length === 0 ? (
                <div className="p-5">
                  <p className="text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
                    No documents in this view
                  </p>
                  <p className="mt-1.5 text-[12.5px] leading-[1.5]" style={{ color: "var(--dock-ink-2)" }}>
                    Sync GitHub above or save a completed brief from{" "}
                    <Link href="/work" className="underline underline-offset-4" style={{ color: "var(--dock-ink)" }}>
                      Work
                    </Link>
                    .
                  </p>
                </div>
              ) : (
                <ul className="flex max-h-[640px] flex-col divide-y overflow-y-auto" style={{ borderColor: "var(--dock-line)" }}>
                  {docs.map((doc) => {
                    const selected = doc.id === selectedDoc?.id
                    return (
                      <li key={doc.id} style={{ borderColor: "var(--dock-line)" }}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(doc.id)
                            if (window.matchMedia("(max-width: 1023px)").matches)
                              document.getElementById("document-viewer")?.scrollIntoView({block:"start"})
                          }}
                          className="flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-colors hover:bg-[var(--dock-selection)]"
                          style={{
                            backgroundColor: selected ? "var(--dock-selection)" : "transparent",
                          }}
                          aria-pressed={selected}
                        >
                          <span className="text-sm font-medium leading-snug [overflow-wrap:anywhere]">
                            {doc.title?.replace(/^Repo: /, "") || "Untitled document"}
                          </span>
                          <span className="flex w-full items-center justify-between gap-2 text-xs text-[var(--dock-ink-2)]">
                            <span>{doc.docId?.startsWith("repo/") ? "GitHub" : typeBadge(doc.type).label}
                              {doc.status && doc.status !== "active" ? " · " + doc.status : ""}
                            </span>
                            <span>{relativeTime(doc.updatedAt)}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div
              className="min-w-0 scroll-mt-4 self-start rounded-[10px] border p-4 sm:p-5"
              style={{
                backgroundColor: "var(--dock-panel)",
                borderColor: "var(--dock-line)",
              }}
              id="document-viewer" data-testid="document-viewer"
            >
              <DocViewer doc={selectedDoc} />
            </div>
          </div>
        </section>
      ) : (
        <div className="space-y-8">
          <ProposalQueue
            proposals={sortedProposals}
            loading={proposalsLoading}
            error={proposalsError}
            busyId={busyProposalId}
            errorsById={errorsByProposal}
            showDecided={showDecided}
            onToggleDecided={() => setShowDecided((v) => !v)}
            onRetry={() => void loadProposals()}
            onDecide={(proposal, action, reason) => void decide(proposal, action, reason)}
          />

          <FlagsQueue
            flags={flags}
            counts={counts}
            loading={flagsLoading}
            error={flagsError}
            onRetry={() => void loadFlags()}
          />
        </div>
      )}
    </div>
  )
}

export function KnowledgeClient() {
  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-[1120px] px-5 pb-24 pt-8 text-[13.5px] lg:px-8"
          style={{ color: "var(--dock-ink-2)" }}
        >
          Loading knowledge…
        </div>
      }
    >
      <KnowledgeInner />
    </Suspense>
  )
}
