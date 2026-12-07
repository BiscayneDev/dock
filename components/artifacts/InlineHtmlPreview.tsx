"use client"

import { useEffect, useMemo, useState } from "react"
import {
  buildSandboxedPreviewSrcDoc,
  INLINE_PREVIEW_SANDBOX,
} from "@/lib/html-preview-pure"

export interface InlineHtmlPreviewProps {
  id: string
  title: string
  html?: string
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
}: InlineHtmlPreviewProps) {
  const [mode, setMode] = useState<"preview" | "code">("preview")
  const [expanded, setExpanded] = useState(false)
  const [frameHeight, setFrameHeight] = useState<number>(DEFAULT_INLINE_HEIGHT)
  const [copied, setCopied] = useState(false)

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

  if (!srcDoc && !validExternalUrl) {
    return null
  }

  const displayTitle = (title || "html preview").trim() || "html preview"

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
        className="w-full min-w-0 overflow-hidden rounded-[8px] border"
        style={{
          backgroundColor: "#0e0e10",
          borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
          color: "var(--dock-ink, #ededef)",
        }}
      >
        <header
          className="flex min-h-[36px] flex-wrap items-center justify-between gap-2 border-b px-3 [@media(pointer:coarse)]:min-h-[44px]"
          style={{
            borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))",
            backgroundColor: "#0e0e10",
          }}
        >
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] tracking-[0.02em]"
            style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            title={displayTitle}
          >
            {displayTitle}
          </span>

          <div className="flex shrink-0 items-center gap-1">
            {hasHtmlSource && (
              <>
                <button
                  type="button"
                  aria-pressed={mode === "preview"}
                  onClick={() => setMode("preview")}
                  className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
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
                  className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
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

            {validExternalUrl && (
              <a
                href={validExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 font-mono text-[11px] transition-colors hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                Open -&gt;
              </a>
            )}

            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-[28px] items-center justify-center rounded-[6px] px-2 font-mono text-[11px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:px-2.5"
              style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
            >
              Expand
            </button>
          </div>
        </header>

        {mode === "code" && hasHtmlSource ? (
          <div className="relative" style={{ backgroundColor: "var(--dock-canvas, #0a0a0b)" }}>
            <div
              className="flex items-center justify-between border-b px-3 py-1.5"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <span className="font-mono text-[10.5px]" style={{ color: "#6b6b73" }}>
                sandbox=&quot;{INLINE_PREVIEW_SANDBOX}&quot; · opaque origin
              </span>
              <button
                type="button"
                onClick={copySource}
                className="inline-flex min-h-[26px] items-center rounded-[5px] px-2 font-mono text-[10.5px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
              >
                {copied ? "Copied" : "Copy HTML"}
              </button>
            </div>
            <pre
              className="max-h-[420px] overflow-auto p-3.5 font-mono text-[12px] leading-[1.55]"
              style={{ color: "var(--dock-ink, #ededef)" }}
            >
              <code>{html}</code>
            </pre>
          </div>
        ) : srcDoc ? (
          <iframe
            title={displayTitle}
            sandbox={INLINE_PREVIEW_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            style={{
              display: "block",
              width: "100%",
              height: `${frameHeight}px`,
              border: 0,
              backgroundColor: "#0e0e10",
            }}
          />
        ) : validExternalUrl ? (
          <iframe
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
              backgroundColor: "#0e0e10",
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
              backgroundColor: "#0e0e10",
              borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
              color: "var(--dock-ink, #ededef)",
            }}
          >
            <header
              className="flex min-h-[44px] shrink-0 items-center justify-between gap-3 border-b px-3.5"
              style={{ borderColor: "var(--dock-line, rgba(255, 255, 255, 0.08))" }}
            >
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] tracking-[0.02em]"
                style={{ color: "var(--dock-ink, #ededef)" }}
              >
                {displayTitle}
              </span>

              <div className="flex shrink-0 items-center gap-1.5">
                {hasHtmlSource && (
                  <>
                    <button
                      type="button"
                      aria-pressed={mode === "preview"}
                      onClick={() => setMode("preview")}
                      className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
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
                      className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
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
                {validExternalUrl && (
                  <a
                    href={validExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] px-2.5 font-mono text-[11px] hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                    style={{ color: "var(--dock-ink-2, #a1a1a8)" }}
                  >
                    Open -&gt;
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="inline-flex min-h-[32px] items-center justify-center rounded-[6px] border px-2.5 font-mono text-[11px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
                  style={{
                    borderColor: "var(--dock-line-2, rgba(255, 255, 255, 0.14))",
                    color: "var(--dock-ink, #ededef)",
                  }}
                >
                  Close
                </button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-auto" style={{ backgroundColor: "#0e0e10" }}>
              {mode === "code" && hasHtmlSource ? (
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
                  title={`${displayTitle} (expanded)`}
                  sandbox={INLINE_PREVIEW_SANDBOX}
                  referrerPolicy="no-referrer"
                  srcDoc={srcDoc}
                  style={{
                    display: "block",
                    width: "100%",
                    height: "100%",
                    border: 0,
                    backgroundColor: "#0e0e10",
                  }}
                />
              ) : validExternalUrl ? (
                <iframe
                  title={`${displayTitle} (expanded)`}
                  sandbox={INLINE_PREVIEW_SANDBOX}
                  referrerPolicy="no-referrer"
                  src={validExternalUrl}
                  style={{
                    display: "block",
                    width: "100%",
                    height: "100%",
                    border: 0,
                    backgroundColor: "#0e0e10",
                  }}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
