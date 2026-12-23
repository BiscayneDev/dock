"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowUpRight, RefreshCw, Search } from "lucide-react"
import { absoluteTime, relativeTime } from "./format"
import { sourceLink } from "./source-link"
import type { SourceRepo, SourceMatch } from "@/lib/source-recall"

type IndexResponse = {
  repos: (Omit<SourceRepo, "repo_id" | "packages" | "imports"> & {errors:number})[]; total: number; pending: number; empty: number; failed: number; checkedAt: string | null; hits?: SourceMatch[]
}

const muted = "text-xs leading-5 text-[var(--dock-ink-2)]"
const number = new Intl.NumberFormat("en-US")

export function SourceLink({ repo, sha, path, line, children }: {
  repo: string; sha: string; path?: string; line?: number | null; children: ReactNode
}) {
  const href = sourceLink(repo, sha, path, line)
  if (!href) return <span>{children}</span>
  return <a href={href} target="_blank" rel="noopener noreferrer"
    className="rounded-sm text-teal-200 hover:underline [overflow-wrap:anywhere]">
    {children}<ArrowUpRight aria-hidden className="ml-0.5 inline" size={13}/>
    <span className="sr-only"> on GitHub, opens in a new tab</span>
  </a>
}

function Result({ hit }: { hit: SourceMatch }) {
  return <li className="border-t border-[var(--dock-line)] py-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <span className="font-medium">{hit.name}</span>
      <span className={muted}>{hit.kind} · {hit.repo}</span>
    </div>
    <SourceLink {...hit}>{hit.path}{hit.line !== null && hit.line > 0 && " · line " + hit.line}</SourceLink>
    {!!hit.links.length && <details className={muted}>
      <summary className="w-fit cursor-pointer py-1">{hit.links.length} related {hit.links.length === 1 ? "reference" : "references"}</summary>
      <ul className="space-y-2 border-l border-[var(--dock-line)] pl-3">
        {hit.links.map((link, i) => <li key={i}>
          {link.confidence !== "EXTRACTED" && <span className="text-amber-200">
            {typeof link.confidence === "number" ? "Confidence " + link.confidence : link.confidence === "INFERRED" ? "Possible match" : link.confidence} · </span>}
          {link.source} <span className="text-[var(--dock-ink)]">{link.relation.replaceAll("_", " ").toLowerCase()}</span> {link.target}
          <div><SourceLink repo={hit.repo} sha={hit.sha} path={link.path} line={link.line}>
            {link.path}{link.line !== null && link.line > 0 && " · line " + link.line}
          </SourceLink></div>
        </li>)}
      </ul>
    </details>}
  </li>
}

export function SourceIndex() {
  const [query, setQuery] = useState("")
  const [request, setRequest] = useState({ term: "" })
  const [result, setResult] = useState<{ data?: IndexResponse; request: typeof request; error?: string; hidden?: boolean }>()
  const search = useRef<HTMLInputElement>(null)
  const loading = request !== result?.request
  const data = result?.data
  const term = query.trim()
  const valid = term.length >= 2 && term.length <= 120

  useEffect(() => {
    const abort = new AbortController()
    const url = "/api/knowledge/source" + (request.term ? "?q=" + encodeURIComponent(request.term) : "")
    fetch(url, { signal: abort.signal, cache: "no-store" })
      .then(async res => {
        if (abort.signal.aborted) return
        if (res.status === 401 || res.status === 403) return setResult({ request, hidden: true })
        if (!res.ok) throw Error()
        const data: IndexResponse = await res.json()
        if (!abort.signal.aborted) setResult({ data, request })
      })
      .catch(() => {
        if (!abort.signal.aborted) setResult(previous => ({
          data: previous?.data, request, error: "Couldn’t load the source index. Refresh to try again.",
        }))
      })
    return () => abort.abort()
  }, [request])

  if (result?.hidden) return null
  const parsed = data?.repos.reduce((sum, repo) => sum + repo.parsed, 0) ?? 0
  const skipped = data?.repos.reduce((sum, repo) => sum + repo.skipped, 0) ?? 0
  const names = data?.repos.reduce((sum, repo) => sum + repo.symbol_count, 0) ?? 0
  const links = data?.repos.reduce((sum, repo) => sum + repo.edge_count, 0) ?? 0
  const results = data?.hits ?? []
  const filesRead = number.format(parsed) + (parsed === 1 ? " file read" : " files read")
  const skipNote = number.format(skipped) + (skipped === 1 ? " file skipped" : " files skipped")
  return <section aria-label="Source index" className="border-b border-[var(--dock-line)] pb-5 text-sm">
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <div className="min-w-0 flex-[1_1_300px]">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-medium">Source index</h2>
          <button type="button" disabled={loading} onClick={() => setRequest({ ...request })}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-xs text-[var(--dock-ink-2)] hover:text-[var(--dock-ink)]">
            <RefreshCw size={13} className={loading ? "motion-safe:animate-spin" : ""} aria-hidden/>
            {loading ? request.term ? "Searching…" : "Checking…" : "Refresh status"}
          </button>
        </div>
        {data && <p className={muted}>
          {data.total ? <>{data.repos.length} of {data.total} {data.total === 1 ? "repository" : "repositories"} indexed · {filesRead}</>
            : "No source repositories enrolled."}
          {data.empty > 0 && <> · {data.empty} empty</>}
          {data.pending > 0 && <> · {data.pending} pending</>}
          {data.failed > 0 && <span className="text-amber-200"> · {data.failed} failed</span>}
          {data.checkedAt && <> · Checked <time title={absoluteTime(data.checkedAt)}>{relativeTime(data.checkedAt)}</time></>}
        </p>}
      </div>
      <form role="search" aria-label="Search code" className="flex min-w-0 flex-[1_1_300px] items-center gap-2"
        onSubmit={event => { event.preventDefault(); if (valid) setRequest({term}) }}>
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--dock-line-2)] bg-[var(--dock-panel)] px-3 focus-within:border-[var(--dock-ready)]">
          <Search size={15} aria-hidden className="shrink-0 text-[var(--dock-ink-2)]"/>
          <input type="search" ref={search} value={query} minLength={2} maxLength={120}
            aria-label="Search by code name or file path" placeholder="Function name or file path"
            className="min-h-10 min-w-0 flex-1 bg-transparent outline-none"
            onChange={event => {
              setQuery(event.target.value)
              if (!event.target.value.trim() && request.term) setRequest({ term: "" })
            }}/>
        </label>
        <button type="submit" className="dock-action" disabled={!valid || (loading && term === request.term)}>Search</button>
      </form>
    </div>
    {term.length === 1 && <p className={muted} role="status">Enter at least two characters to search.</p>}
    {data && <details className={muted}>
      <summary className="w-fit cursor-pointer py-1">What’s indexed{skipped > 0 && " · " + skipNote}</summary>
      <p className="mb-2 max-w-prose">Graphify found {number.format(names)} names and {number.format(links)} connections. Dock checks the default branch about every 15 minutes. Search covers names and paths in supported source files. Skipped files include documents, unsupported formats and files Dock couldn’t read. GitHub links open the exact version Dock indexed.</p>
      <ul className="max-h-56 overflow-auto">
        {data.repos.map(repo => <li key={repo.repo} className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-[var(--dock-line)] py-2">
          <SourceLink repo={repo.repo} sha={repo.sha}>{repo.repo}</SourceLink>
          <span>{number.format(repo.parsed)} read of {number.format(repo.files)} files · {number.format(repo.skipped)} skipped{repo.errors > 0 && <> ({number.format(repo.errors)} parser errors)</>} · {number.format(repo.symbol_count)} names · {number.format(repo.edge_count)} links · <time title={absoluteTime(repo.indexed_at)}>{relativeTime(repo.indexed_at)}</time></span>
        </li>)}
      </ul>
    </details>}
    {!loading && result?.error && <p className="mt-2 text-amber-200" role="alert">{result.error}</p>}
    {!loading && !result?.error && request.term && <div className="mt-3">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <p role="status" className="min-w-0 [overflow-wrap:anywhere]">
          {results.length ? `Showing ${results.length} ${results.length === 1 ? "match" : "matches"}` : "No indexed matches"} for “{request.term}”
        </p>
        <button type="button" className="shrink-0 rounded py-1 text-xs underline" onClick={() => {
          setQuery(""); setRequest({ term: "" }); search.current?.focus()
        }}>Clear search</button>
      </div>
      <ul className="max-h-[44vh] overflow-y-auto">{results.map((hit,i) => <Result key={hit.repo + hit.path + hit.name + hit.line + i} hit={hit}/>)}</ul>
    </div>}
  </section>
}
