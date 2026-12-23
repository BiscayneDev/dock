"use client"

import Link from "next/link"
import { useEffect, useId, useState } from "react"
import { ArrowUpRight, ChevronDown } from "lucide-react"
import { RunFeedback } from "@/components/work/RunFeedback"
import { INLINE_PREVIEW_SANDBOX, MAX_HTML_PREVIEW_BYTES, utf8ByteLength } from "@/lib/html-preview-pure"
import { inboxPreviewDocument } from "@/lib/inbox-build"

type Props = { id: string; surface: string; onSaved: () => void }
type Result = { output: string } | { error: string }

const markup = /<!doctype\s+html\b|<!--|<\/?[a-z][\w-]*(?=[\s/>])|```html\b/i

function Output({ output, id, surface }: Omit<Props, "onSaved"> & { output: string }) {
  const isTinker = surface === "Tinker"
  const start = output.search(markup)
  const end = output.toLowerCase().lastIndexOf("</html>")
  // Preserve surrounding conversation text. Never render broken or oversized
  // documents as source, and keep generated markup outside the Dock DOM.
  const documentStart = output.search(/<!doctype\s+html\b|<html\b/i)
  const html = documentStart >= 0 && end > documentStart ? output.slice(documentStart, end + 7) : ""
  const preview = html && utf8ByteLength(html) <= MAX_HTML_PREVIEW_BYTES
  const before = start < 0 ? output : output.slice(0, start).replace(/```\s*$/, "")
  const after = end > start ? output.slice(end + 7).replace(/^\s*```/, "") : ""
  const text = (s: string) => s.trim() && (
    <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{s.trim()}</p>
  )
  return <div className="space-y-2">
    {text(before)}
    {preview ? (
      <iframe
        title="Preview of the completed work"
        sandbox={INLINE_PREVIEW_SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={inboxPreviewDocument(html)}
        className="block h-[min(48dvh,420px)] min-h-64 w-full rounded-lg border border-[var(--dock-line)] bg-white"
      />
    ) : start >= 0 && <p className="text-[var(--dock-ink-2)]">This preview is unavailable here.</p>}
    {!markup.test(after) && text(after)}
    {isTinker && <Link prefetch={false} className="inline-flex items-center gap-1 text-teal-200 hover:underline"
      href={"/tinker/open?build=" + encodeURIComponent(id)}>
      Open in Tinker <ArrowUpRight size={14} aria-hidden/>
    </Link>}
  </div>
}

function ReviewBody({ id, surface, onSaved }: Props) {
  const [result, setResult] = useState<Result>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ id, surface })
    fetch("/api/knowledge/beacon/output?" + params, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error()
        const data = await response.json()
        if (controller.signal.aborted) return
        if (typeof data.output !== "string" || !data.output.trim()) {
          setResult({ error: "There’s no saved output to review." })
          return
        }
        setResult({ output: data.output })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ error: "Couldn’t load this result." })
      })
    return () => controller.abort()
  }, [id, surface, attempt])

  if (!result) return <p role="status" className="py-2 text-[var(--dock-ink-2)]">Loading result…</p>
  if ("error" in result) return <div className="flex flex-wrap items-center gap-2">
    <p role="alert">{result.error}</p>
    <button type="button" className="min-h-9 underline" onClick={() => {
      setResult(undefined)
      setAttempt(n => n + 1)
    }}>Retry</button>
  </div>
  return <div className="space-y-3 pb-2">
    <Output output={result.output} id={id} surface={surface}/>
    <RunFeedback runId={id} output={result.output} chat={surface === "Chat"} onSaved={onSaved}/>
  </div>
}

export function BeaconReview(props: Props) {
  const [open, setOpen] = useState(false)
  const panel = useId()
  return <div className="min-w-0 text-[13px]">
    <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)}
      className="inline-flex min-h-9 items-center gap-1.5 rounded text-teal-200 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 [@media(pointer:coarse)]:min-h-11">
      {open ? "Hide result" : "View & rate"}
      <ChevronDown aria-hidden size={14} className={open ? "rotate-180" : ""}/>
    </button>
    <div id={panel} hidden={!open}>
      {open && <ReviewBody key={props.surface + ":" + props.id} {...props}/>}
    </div>
  </div>
}
