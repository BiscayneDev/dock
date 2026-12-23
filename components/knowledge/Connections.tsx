"use client"

import { useEffect, useState } from "react"
import { ArrowRight, BookOpen, Network } from "lucide-react"
import { SourceIndex, SourceLink } from "./SourceIndex"
import type { KnowledgeGraph } from "@/lib/knowledge-graph"

export function Connections({ read }: { read: (docId: string) => void }) {
  return <>
    <SourceIndex/>
    <ProjectConnections read={read}/>
  </>
}

function ProjectConnections({ read }: { read: (docId: string) => void }) {
  const [graph, setGraph] = useState<KnowledgeGraph>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState("")
  const [focus, setFocus] = useState("")
  const [direct, setDirect] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/knowledge/graph", { signal: controller.signal, cache: "no-store" })
      .then(res => { if (!res.ok) throw Error(); return res.json() })
      .then(setGraph)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [])
  if (failed) return <p role="alert">Couldn’t load connections. Refresh the page to try again.</p>
  if (!graph) return <p role="status">Finding connections between projects…</p>
  if (!graph.nodes.length) return <p>Sync GitHub above to see which projects mention each other or share topics.</p>

  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  const sorted = [...graph.nodes].sort((a,b) => b.degree - a.degree || a.label.localeCompare(b.label))
  const current = byId.get(focus) ?? sorted.find(n => n.kind === "repo") ?? sorted[0]
  const visible = sorted.filter(n => n.label.toLowerCase().includes(query.trim().toLowerCase()))
  const links = graph.edges.filter(e => (e.source === current.id || e.target === current.id) && (!direct || e.confidence === "EXTRACTED"))
    .sort((a,b) => b.score - a.score)
  const jump = (id: string) => {
    setFocus(id)
    setQuery("")
    document.getElementById("links-heading")?.focus()
  }
  return <section className="grid min-w-0 gap-6 md:grid-cols-[minmax(210px,30%)_1fr]">
    <div className="min-w-0">
      <input type="search" aria-label="Find a project or topic" placeholder="Find a project or topic" className="mb-3 w-full rounded-lg border border-[var(--dock-line)] bg-[var(--dock-panel)] px-3 py-2 text-sm"
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="max-h-48 overflow-y-auto md:max-h-[62vh]">
        {visible.length === 0 && <p className="text-sm">No matching projects or topics.</p>}
        {visible.map(n => <button key={n.id} aria-pressed={current.id === n.id} title={n.label} onClick={() => jump(n.id)}
          className="flex w-full items-center gap-2 rounded-lg p-2.5 text-left text-sm hover:bg-white/5 aria-pressed:bg-[var(--dock-selection)]">
          {n.kind === "repo" ? <BookOpen className="shrink-0" size={15}/> : <Network className="shrink-0 text-teal-300" size={15}/>}
          <span className="flex-1 truncate">{n.label}</span>
          <span className="text-xs tabular-nums text-[var(--dock-ink-2)]">{n.degree}</span>
        </button>)}
      </div>
    </div>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="links-heading" tabIndex={-1} className="text-xl font-medium [overflow-wrap:anywhere]">{current.label}</h2>
        {current.docId && <button onClick={() => read(current.docId!)} className="dock-action">Read overview</button>}
      </div>
      <p className="my-3 text-sm text-[var(--dock-ink-2)]">Follow a connection to explore it, or check the passages behind it. Shared topics suggest overlap but don’t prove a dependency.</p>
      <label className="mb-4 flex items-center gap-2 text-sm"><input className="accent-teal-300" type="checkbox" checked={direct} onChange={e => setDirect(e.target.checked)}/>Only show direct mentions and package matches</label>
      {links.length === 0 && <p className="text-sm">No matching links in the indexed documents.</p>}
      {links.map(edge => {
        const other = byId.get(edge.source === current.id ? edge.target : edge.source)!
        const inferred = edge.confidence === "INFERRED"
        const label = edge.relation === "imports" ? "Package match" : inferred ? "Possible overlap" : edge.relation === "mentions" ? current.kind === "topic" ? "Mentioned by" : "Mentions" : edge.source === current.id ? "References" : "Referenced by"
        return <article key={edge.source + "|" + edge.target + "|" + edge.relation} className="border-t border-[var(--dock-line)] py-3">
          <button onClick={() => jump(other.id)} className="flex w-full flex-wrap items-center gap-2 text-left text-sm hover:underline">
            <span className={inferred ? "text-amber-200" : "text-teal-200"}>{label}</span>
            <span className="font-medium [overflow-wrap:anywhere]">{other.label}</span><ArrowRight size={15}/>
          </button>
          <details className="mt-1 text-xs text-[var(--dock-ink-2)]">
            <summary className="cursor-pointer py-1">{inferred ? "Why these projects may be related" : "See source"}</summary>
            {edge.relation === "imports" && <p className="mt-1">The package names match. Dock hasn’t verified which version is installed or whether it runs in this project.</p>}
            {edge.evidence.map((ev,i) => <blockquote key={i} className="my-2 border-l border-[var(--dock-line)] pl-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
              {ev.quote}
              {ev.repo && ev.sha ?
                <div className="mt-1 text-xs"><SourceLink repo={ev.repo} sha={ev.sha}>View {ev.repo} at {ev.sha.slice(0, 7)}</SourceLink></div> :
                <button onClick={() => read(ev.docId)} className="mt-1 block text-xs underline">{byId.get(ev.docId)?.label}</button>}
            </blockquote>)}
          </details>
        </article>
      })}
    </div>
  </section>
}
