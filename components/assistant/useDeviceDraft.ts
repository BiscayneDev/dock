"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { UIMessage } from "ai"
import { acceptedTurn, draftKey, readDraft, saveDraft, type DeviceDraft, type DraftScope } from "@/lib/device-draft"

// ThreadView keys the editor by the authenticated scope. No effects write
// user input: only explicit edits, sends and canonical acknowledgements do.
export function useDeviceDraft(scope: DraftScope | undefined, canonical: UIMessage[]) {
  const composer = scope && draftKey(scope, "composer")
  const pending = scope && draftKey(scope, "pending")
  const [initial] = useState(() => composer ? readDraft(composer) : null)
  const [text, setText] = useState(initial?.text ?? "")
  const [reattach, setReattach] = useState(!!initial?.reattach)
  const revision = useRef(initial?.revision)
  const [problem, setProblem] = useState<"failed" | "conflict" | null>(initial === undefined ? "failed" : null)
  const [sending, setSending] = useState(() => {
    const entry = pending && readDraft(pending)
    return entry && entry.clientId ? entry : null
  })
  const [checked, setChecked] = useState<string>()
  const [sendFailure, setSendFailure] = useState(false)

  const edit = useCallback((next: string, needsFiles = false) => {
    setText(next)
    setReattach(needsFiles)
    if (!composer) return
    const result = saveDraft(composer, revision.current, next || needsFiles ? {text:next, reattach:needsFiles} : null)
    if (typeof result === "string") return setProblem(result)
    revision.current = result?.revision
    setProblem(null)
  }, [composer])

  // Store an independently versioned snapshot before clearing the input.
  // A recovery click reuses the same client ID, never the latest composer.
  function isCurrent(record: DeviceDraft) {
    if (!record.revision || (pending && readDraft(pending)?.revision === record.revision)) return true
    setProblem("conflict")
    return false
  }

  function remember(text:string, clientId:string, files:boolean) {
    if (!pending) return false
    if (sending?.clientId === clientId && sending.text === text) return isCurrent(sending)
    const value = {text, clientId, reattach:files}
    const result = saveDraft(pending, undefined, value)
    if (result === "conflict") {
      setProblem("conflict")
      return false
    }
    setSendFailure(result === "failed")
    setSending(typeof result === "object" && result ? result : {...value,revision:""})
    return true
  }

  const forget = useCallback((record: DeviceDraft) => {
    if (pending && record.revision) {
      const result = saveDraft(pending,record.revision,null)
      if (typeof result === "string" && readDraft(pending) !== null) setProblem(result)
    }
    setSending(current=>current?.clientId===record.clientId ? null : current)
    setSendFailure(false)
  }, [pending])

  useEffect(() => {
    if (!scope || !sending?.clientId) return
    let cancelled = false
    const id = sending.clientId
    void acceptedTurn(scope,id,canonical).catch(()=>false).then(accepted=>{
      if (cancelled) return
      if (accepted) forget(sending)
      else setChecked(id)
    })
    return ()=>{cancelled=true}
  }, [canonical,scope,sending,forget])

  const notice = problem === "conflict" ? "Another tab changed this draft. Copy your edits before reloading."
    : problem === "failed" || sendFailure ? "Not saved on this device"
      : composer && (text || reattach) ? "On this device" : null
  return {text, edit, reattach, notice, remember, forget, sending, isCurrent,
    checked: !!sending?.clientId && checked === sending.clientId}
}
