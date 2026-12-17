import { buildSandboxedPreviewSrcDoc, MAX_HTML_PREVIEW_BYTES, utf8ByteLength } from "./html-preview-pure.ts"

interface ForkState {
  draft: string
  tooLarge: boolean
  current: string
  previous?: string
  revision: number
  view: "original" | "fork" | null
}

type Action = { type: "edit"; draft: string } | { type: "undo" | "run" | "original" | "fork" }

export function startFork(html: string): ForkState {
  return { draft: html, tooLarge: false, current: html, revision: 0, view: null }
}

export function updateFork(state: ForkState, action: Action): ForkState {
  switch (action.type) {
    case "edit":
      if (action.draft.length > MAX_HTML_PREVIEW_BYTES || utf8ByteLength(action.draft) > MAX_HTML_PREVIEW_BYTES) {
        return { ...state, tooLarge: true }
      }
      return { ...state, draft: action.draft, tooLarge: false }
    case "run":
      if (state.tooLarge || !state.draft.trim()) return state
      return {
        ...state, current: state.draft, view: "fork", revision: state.revision + 1,
        previous: state.draft === state.current ? state.previous : state.current,
      }
    case "undo":
      if (!state.previous || state.draft !== state.current) return state
      return { ...startFork(state.previous), view: "fork", revision: state.revision + 1 }
    case "original":
    case "fork":
      return state.view ? { ...state, view: action.type } : state
  }
}
// The normal preview allows remote images and fonts. Apply a second, stricter
// policy before even malformed user markup, without counting it as draft bytes.
export function forkSrcDoc(html: string, id: string) {
  const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
  const doc = buildSandboxedPreviewSrcDoc(html, id).replace(/^\s*<!doctype html>/i, "")
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${doc}`
}
