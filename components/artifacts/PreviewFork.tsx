import { useMemo, useReducer, type Ref } from "react"
import { INLINE_PREVIEW_SANDBOX, MAX_HTML_PREVIEW_BYTES } from "@/lib/html-preview-pure"
import { forkSrcDoc, startFork, updateFork } from "@/lib/preview-fork"

const control = "min-h-8 rounded-lg px-2 text-[#a1a1a8] enabled:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"

export function PreviewFork({ id, html, frame, height, onDiscard }: {
  id: string
  html: string
  frame: Ref<HTMLIFrameElement>
  height: number
  onDiscard: () => void
}) {
  const [state, dispatch] = useReducer(updateFork, html, startFork)
  const { draft, current, previous, view, revision, tooLarge } = state
  const dirty = draft !== current
  const shown = view === "original" ? html : view === "fork" ? current : null
  const srcDoc = useMemo(() => shown === null ? null : forkSrcDoc(shown, id), [shown, id])

  return (
    <div
      className="text-[13px]"
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          onDiscard()
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-3 py-1">
        <span>Local fork <span className="text-[#a1a1a8]">· Not saved or sent</span></span>
        <button type="button" onClick={onDiscard} className={control}>Discard</button>
      </div>
      <textarea
        autoFocus
        aria-label="Local fork HTML"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        rows={8}
        value={draft}
        onChange={event => dispatch({ type: "edit", draft: event.target.value })}
        onKeyDown={event => { if (event.key !== "Escape" || event.nativeEvent.isComposing) event.stopPropagation() }}
        className="block max-h-[45dvh] min-h-28 w-full resize-y border-y border-white/15 bg-[#0a0a0b] p-3 font-mono text-base leading-relaxed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/65 sm:text-[13px]"
      />
      {tooLarge && <p role="alert" className="px-3 pt-2">Edit rejected. Keep HTML under {MAX_HTML_PREVIEW_BYTES / 1024} KB.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <span role="status" className="font-mono text-[11px] text-[#a1a1a8]">
          {!draft.trim() ? "Enter HTML" : dirty ? "Changes not run" : view ? `Run ${revision}` : "Edit, then run"}
        </span>
        <div className="ml-auto flex gap-2">
          <button type="button" className={control} disabled={!previous || dirty} title="Restore previous run" onClick={() => dispatch({ type: "undo" })}>Undo</button>
          <button
            type="button"
            disabled={tooLarge || !draft.trim()}
            className="min-h-9 rounded-lg bg-[#ededef] px-4 font-medium text-[#0a0a0b] enabled:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
            onClick={() => dispatch({ type: "run" })}
          >Run</button>
        </div>
      </div>
      {srcDoc && (
        <>
          <div role="group" aria-label="Compare previews" className="flex gap-1 border-t border-white/10 px-3 py-1 font-mono text-[11px]">
            {(["original", "fork"] as const).map(type => (
              <button
                key={type}
                type="button"
                aria-pressed={view === type}
                className={`${control} aria-pressed:bg-white/10 aria-pressed:font-semibold aria-pressed:text-white`}
                onClick={() => dispatch({ type })}
              >{type === "original" ? "Original" : "Fork"}</button>
            ))}
          </div>
          <iframe
            key={`${revision}-${view}`}
            ref={frame}
            title={view === "original" ? "Original preview" : "Local fork preview"}
            sandbox={INLINE_PREVIEW_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            className="block w-full border-0"
            style={{ height }}
          />
        </>
      )}
    </div>
  )
}
