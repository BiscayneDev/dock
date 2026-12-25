"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  buildSandboxedPreviewSrcDoc,
  INLINE_PREVIEW_SANDBOX,
  MAX_HTML_PREVIEW_BYTES,
  utf8ByteLength,
} from "@/lib/html-preview-pure"
import { previewExcerpt, previewFeedbackDraft } from "@/lib/preview-feedback"
import { PreviewFork } from "./PreviewFork"

export interface InlineHtmlPreviewProps {
  id: string
  title: string
  html?: string
  onRefine?: (draft: string) => void
  externalEmbedUrl?: string | null
}

const MIN_INLINE_HEIGHT = 180
const MAX_INLINE_HEIGHT = 520
const DEFAULT_INLINE_HEIGHT = 280
const ALLOWED_DINGHY_EMBED_RE = /^https:\/\/(?:www\.)?getdinghy\.sh\/p\/[A-Za-z0-9_-]{6,64}$/

function clampInlineHeight(raw: unknown): number {
  const numeric = typeof raw === "number" && Number.isFinite(raw) ? Math.ceil(raw) : DEFAULT_INLINE_HEIGHT
  return Math.max(MIN_INLINE_HEIGHT, Math.min(MAX_INLINE_HEIGHT, numeric))
}

export function InlineHtmlPreview({
  id,
  title,
  html = "",
  externalEmbedUrl = null,
  onRefine,
}: InlineHtmlPreviewProps) {
  const [mode, setMode] = useState<"preview" | "code">("preview")
  const [expanded, setExpanded] = useState(false)
  const [frameHeight, setFrameHeight] = useState<number>(DEFAULT_INLINE_HEIGHT)
  const [copied, setCopied] = useState(false)

  const [fork, setFork] = useState<{
    id: string; title: string; html: string; expanded: boolean
  } | null>(null)
  const forkButton = useRef<HTMLButtonElement>(null)
  const inlineFrame = useRef<HTMLIFrameElement>(null)
  const expandedFrame = useRef<HTMLIFrameElement>(null)
  const source = useRef<HTMLPreElement>(null)
  const refineButton = useRef<HTMLButtonElement>(null)
  const [feedback, setFeedback] = useState<{
    id: string; title: string; html: string; selection: string
  } | null>(null)

  const validExternalUrl =
    typeof externalEmbedUrl === "string" && ALLOWED_DINGHY_EMBED_RE.test(externalEmbedUrl.trim())
      ? externalEmbedUrl.trim()
      : null

  const hasHtmlSource = typeof html === "string" && html.trim().length > 0
  const srcDoc = useMemo(() => {
    if (!hasHtmlSource) return null
    return buildSandboxedPreviewSrcDoc(html, id)
  }, [hasHtmlSource, html, id])

  useEffect(() => {
    function handleMessage(ev: MessageEvent) {
      if (!ev.source || (ev.source !== inlineFrame.current?.contentWindow &&
        ev.source !== expandedFrame.current?.contentWindow)) return
      const payload = ev.data as
        | { type?: unknown; previewId?: unknown; id?: unknown; height?: unknown }
        | null
        | undefined
      if (!payload || payload.type !== "dock-preview-height") return
      const incomingId = payload.previewId ?? payload.id
      if (incomingId !== id) return
      if (typeof payload.height !== "number" || !Number.isFinite(payload.height)) return
      setFrameHeight(clampInlineHeight(payload.height))
    }

    window.addEventListener("message", handleMessage)
    return () => {
      window.removeEventListener("message", handleMessage)
    }
  }, [id])

  useEffect(() => {
    if (!expanded) return
    function handleKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") {
        ev.preventDefault()
        setExpanded(false)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [expanded])

  const local = hasHtmlSource && !externalEmbedUrl && onRefine
  const canRefine = !fork && local
  if (fork && (!local || fork.id !== id || fork.html !== html || fork.title !== title || fork.expanded !== expanded)) {
    setFork(null)
  }
  if (feedback && (!canRefine || feedback.id !== id || feedback.html !== html || feedback.title !== title)) {
    setFeedback(null)
  }

  if (!srcDoc && !validExternalUrl) {
    return null
  }

  const displayTitle = (title || "html preview").trim() || "html preview"

  const forkAction = mode === "code" && canRefine && !feedback && utf8ByteLength(html) <= MAX_HTML_PREVIEW_BYTES && (
    <button
      ref={forkButton}
      type="button"
      title="Edit a temporary local copy"
      onClick={() => setFork({ id, title, html, expanded })}
      className="min-h-7 rounded-lg px-2 text-sm text-[var(--dock-ink)] hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-11"
    >
      Fork
    </button>
  )
  const editor = fork && (
    <PreviewFork
      id={id}
      html={html}
      frame={expanded ? expandedFrame : inlineFrame}
      height={frameHeight}
      onDiscard={() => {
        setFork(null)
        requestAnimationFrame(() => forkButton.current?.focus())
      }}
    />
  )

  function openFeedback() {
    const range = window.getSelection()
    const selection = range?.rangeCount === 1 && !range.isCollapsed &&
      source.current?.contains(range.getRangeAt(0).commonAncestorContainer)
      ? range.toString() : ""
    setFeedback({ id, title, html, selection })
  }

  const copySource = () => {
    const targetText = hasHtmlSource ? html : (validExternalUrl ?? "")
    if (!targetText) return
    navigator.clipboard?.writeText(targetText).catch(() => null)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <>
      <section
        aria-label={`Inline preview: ${displayTitle}`}
        data-inline-html-preview={id}
        inert={expanded}
        className="w-full min-w-0 overflow-hidden rounded-[8px] border"
        style={{
          backgroundColor: "var(--dock-surface, #0e0e10)",
          borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
          color: "var(--dock-ink, #ededef)",
        }}
      >
        <header
          className="flex min-h-[36px] flex-wrap items-center justify-between gap-2 border-b px-3 [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
            backgroundColor: "var(--dock-surface, #0e0e10)",
          }}
        >
          <span
            className="min-w-0 flex-[1_1_5rem] truncate text-sm tracking-[0.02em]"
            style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            title={displayTitle}
          >
            {displayTitle}
          </span>

          <div className={fork ? "hidden" : "flex min-w-0 flex-wrap items-center gap-1"}>
            {hasHtmlSource && (
              <>
                <button
                  type="button"
                  aria-pressed={mode === "preview"}
                  onClick={() => setMode("preview")}
                  className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
                  style={{
                    backgroundColor:
                      mode === "preview" ? "var(--dock-selection, rgba(255, 255, 255, 0.04))" : "transparent",
                    color: mode === "preview" ? "var(--dock-ink, #ededef)" : "var(--dock-ink-2, #a1a1a8)",
                  }}
                >
                  Preview
                </button>
                <button
                  type="button"
                  aria-pressed={mode === "code"}
                  onClick={() => setMode("code")}
                  className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
                  style={{
                    backgroundColor:
                      mode === "code" ? "var(--dock-selection, rgba(255, 255, 255, 0.04))" : "transparent",
                    color: mode === "code" ? "var(--dock-ink, #ededef)" : "var(--dock-ink-2, #a1a1a8)",
                  }}
                >
                  Code
                </button>
              </>
            )}

            {!expanded && forkAction}
            {canRefine && (
              <button
                ref={refineButton}
                type="button"
                aria-expanded={!!feedback}
                title="Refine this preview or select text in Code first"
                onMouseDown={event => event.preventDefault()}
                onClick={() => feedback ? setFeedback(null) : openFeedback()}
                className="min-h-7 rounded-lg px-2 text-sm text-[var(--dock-ink-2)] hover:text-[var(--dock-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-11"
              >
                Refine
              </button>
            )}

            {validExternalUrl && (
              <a
                href={validExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 text-sm transition-colors hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                Open -&gt;
              </a>
            )}

            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 text-sm transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
              style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            >
              Expand
            </button>
          </div>
        </header>

        {feedback && canRefine && (
          <FeedbackNote
            title={displayTitle}
            html={html}
            selection={feedback.selection}
            onRefine={canRefine}
            onClose={() => {
              setFeedback(null)
              refineButton.current?.focus()
            }}
          />
        )}

        {editor && !expanded ? editor : mode === "code" && hasHtmlSource ? (
          <div className="relative" style={{ backgroundColor: "var(--dock-canvas, #0a0a0b)" }}>
            <div
              className="flex flex-wrap items-center justify-between border-b px-3 py-1.5"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <span className="font-mono text-[10.5px]" style={{ color: "#6b6b73" }}>
                sandbox=&quot;{INLINE_PREVIEW_SANDBOX}&quot; · opaque origin
              </span>
              <button
                type="button"
                onClick={copySource}
                className="inline-flex min-h-[26px] items-center rounded-[5px] px-2 font-mono text-[10.5px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-[44px]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                {copied ? "Copied" : "Copy HTML"}
              </button>
            </div>
            <pre
              ref={source}
              className="max-h-[420px] overflow-auto p-3.5 font-mono text-[12px] leading-[1.55]"
              style={{ color: "var(--dock-ink, #ededef)" }}
            >
              <code>{html}</code>
            </pre>
          </div>
        ) : srcDoc ? (
          <iframe
            ref={inlineFrame}
            title={displayTitle}
            sandbox={INLINE_PREVIEW_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            style={{
              display: "block",
              width: "100%",
              height: `${frameHeight}px`,
              border: 0,
              backgroundColor: "var(--dock-surface, #0e0e10)",
            }}
          />
        ) : validExternalUrl ? (
          <iframe
            ref={inlineFrame}
            title={displayTitle}
            sandbox={INLINE_PREVIEW_SANDBOX}
            referrerPolicy="no-referrer"
            src={validExternalUrl}
            loading="lazy"
            style={{
              display: "block",
              width: "100%",
              height: `${frameHeight}px`,
              border: 0,
              backgroundColor: "var(--dock-surface, #0e0e10)",
            }}
          />
        ) : null}
      </section>

      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Expanded preview: ${displayTitle}`}
          className="fixed inset-0 z-50 flex flex-col p-2 sm:p-5"
          style={{ backgroundColor: "rgba(10, 10, 11, 0.92)" }}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) {
              setExpanded(false)
            }
          }}
        >
          <div
            className="mx-auto flex h-full w-full max-w-[1200px] flex-col overflow-hidden rounded-[10px] border"
            style={{
              backgroundColor: "var(--dock-surface, #0e0e10)",
              borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
              color: "var(--dock-ink, #ededef)",
            }}
          >
            <header
              className="flex min-h-[44px] shrink-0 items-center justify-between gap-3 border-b px-3.5"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <span
                className="min-w-0 flex-1 truncate text-sm tracking-[0.02em]"
                style={{ color: "var(--dock-ink, #ededef)" }}
              >
                {displayTitle}
              </span>

              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {hasHtmlSource && !fork && (
                  <>
                    <button
                      type="button"
                      aria-pressed={mode === "preview"}
                      onClick={() => setMode("preview")}
                      className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-[44px]"
                      style={{
                        backgroundColor:
                          mode === "preview"
                            ? "var(--dock-selection, rgba(255, 255, 255, 0.04))"
                            : "transparent",
                        color: mode === "preview" ? "var(--dock-ink, #ededef)" : "var(--dock-ink-2, #a1a1a8)",
                      }}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === "code"}
                      onClick={() => setMode("code")}
                      className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-[44px]"
                      style={{
                        backgroundColor:
                          mode === "code"
                            ? "var(--dock-selection, rgba(255, 255, 255, 0.04))"
                            : "transparent",
                        color: mode === "code" ? "var(--dock-ink, #ededef)" : "var(--dock-ink-2, #a1a1a8)",
                      }}
                    >
                      Code
                    </button>
                  </>
                )}
                {forkAction}
                {validExternalUrl && (
                  <a
                    href={validExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 text-sm hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-[44px]"
                    style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
                  >
                    Open -&gt;
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] border px-2.5 text-sm transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current [@media(pointer:coarse)]:min-h-[44px]"
                  style={{
                    borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
                    color: "var(--dock-ink, #ededef)",
                  }}
                >
                  Close
                </button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-auto" style={{ backgroundColor: "var(--dock-surface, #0e0e10)" }}>
              {editor ?? (mode === "code" && hasHtmlSource ? (
                <pre
                  className="h-full overflow-auto p-4 font-mono text-[12.5px] leading-[1.6]"
                  style={{
                    backgroundColor: "var(--dock-canvas, #0a0a0b)",
                    color: "var(--dock-ink, #ededef)",
                  }}
                >
                  <code>{html}</code>
                </pre>
              ) : srcDoc ? (
                <iframe
                  ref={expandedFrame}
                  title={`${displayTitle} (expanded)`}
                  sandbox={INLINE_PREVIEW_SANDBOX}
                  referrerPolicy="no-referrer"
                  srcDoc={srcDoc}
                  style={{
                    display: "block",
                    width: "100%",
                    height: "100%",
                    border: 0,
                    backgroundColor: "var(--dock-surface, #0e0e10)",
                  }}
                />
              ) : validExternalUrl ? (
                <iframe
                  ref={expandedFrame}
                  title={`${displayTitle} (expanded)`}
                  sandbox={INLINE_PREVIEW_SANDBOX}
                  referrerPolicy="no-referrer"
                  src={validExternalUrl}
                  style={{
                    display: "block",
                    width: "100%",
                    height: "100%",
                    border: 0,
                    backgroundColor: "var(--dock-surface, #0e0e10)",
                  }}
                />
              ) : null)}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
function FeedbackNote({ title, html, selection, onRefine, onClose }: {
  title: string
  html: string
  selection: string
  onRefine: (draft: string) => void
  onClose: () => void
}) {
  const [note, setNote] = useState("")
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle")
  const pending = useRef(false)
  const excerpt = previewExcerpt(html, selection)

  // Leaving this version, including cancellation, invalidates an in-flight digest.
  useLayoutEffect(() => () => { pending.current = false }, [])

  async function addToDraft() {
    if (!note.trim() || pending.current) return
    pending.current = true
    setStatus("pending")
    let draft: string
    try {
      draft = await previewFeedbackDraft({ title, html, selection, note })
    } catch {
      if (pending.current) setStatus("error")
      pending.current = false
      return
    }
    if (!pending.current) return
    onClose()
    onRefine(draft)
  }

  return (
    <div className="space-y-2 border-b border-white/10 p-3 text-sm" onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) onClose()
    }}>
      {excerpt && (
        <blockquote className="max-h-20 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-[#a1a1a8]">
          {excerpt}
        </blockquote>
      )}
      <textarea
        autoFocus
        aria-label="Refinement note"
        placeholder="What should change?"
        rows={2}
        value={note}
        readOnly={status === "pending"}
        onChange={event => setNote(event.target.value)}
        className="block w-full resize-y rounded-lg border border-white/40 bg-[#0a0a0b] p-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 sm:text-sm"
      />
      {status === "error" && <p role="alert">Could not verify the preview version. Try again.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onClose} className="min-h-9 rounded-lg px-2 text-[#a1a1a8] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-11">
          Cancel
        </button>
        <button
          type="button"
          disabled={!note.trim() || status === "pending"}
          onClick={addToDraft}
          className="min-h-9 rounded-lg bg-[#ededef] px-3 font-medium text-[#0a0a0b] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
        >
          Add to draft
        </button>
      </div>
    </div>
  )
}