"use client"
import {TrackerCheck} from "./TrackerCheck"

import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { Check, Copy, Link2, LockKeyhole, Share, Ellipsis, ScanEye, GitCompareArrows, PanelLeft, MessageCircle, Orbit, CloudCheck, CloudOff, LoaderCircle, X } from "lucide-react"
import type { DraftScope } from "@/lib/device-draft"
import type { UIMessage } from "ai"
import type { CanvasControls } from "./Composer"
import { getText, type AgentDef } from "./shared"
import { designAdvisory, isNewArtifact, revisionCards, selectedDesignAdvisory, type ReceiptJump } from "./tinker-intent"
import s from "./Tinker.module.css"

export {useTinkerEnabled} from "./useTinkerEnabled"
export function TinkerToggle({open, change}:{open:boolean; change:(open:boolean)=>void}) {
  return <div className={s.switcher} role="group" aria-label="Conversation mode">
    <button aria-pressed={!open} onClick={()=>change(false)}><MessageCircle size={14}/>Chat</button>
    <button aria-pressed={open} onClick={()=>change(true)}><Orbit size={15}/>Tinker</button>
  </div>
}

type Props = {
  identity?:DraftScope
  model:string|null; open:boolean; conversationId:string; agent:AgentDef
  composer:(canvas?:CanvasControls)=>ReactNode; input:string; setInput:(value:string)=>void
  busy:boolean; messages:UIMessage[]; refresh:()=>Promise<void>; scroll:()=>void
  children:ReactNode; jump?:{id:string;receipt?:ReceiptJump}
  onFocusedReceipt:(receipt?:ReceiptJump)=>void
  canvasTarget?:"new"|string[]; setCanvasTarget:(target:"new"|string[]|undefined)=>void
  canDraftFix:boolean
  requested?:string; catalogReady:boolean; onConsume:()=>void
}
function ComposerSlot({render,controls}:{render:Props["composer"];controls?:CanvasControls}) {
  return render(controls)
}
type ShareSource={id:string;runId:string;html:string;scope:string;conversationId:string}
type ActiveLink={id:string;expires:number;url?:string;automaticCopy?:Promise<boolean>}
type ShareAction="status"|"create"|"revoke"

// Mount only for a single selected, synced revision. The capability lives in
// this dialog only, never on the board or in a message to the canvas.
function ShareReview({source,name,version,dismiss}:{source:ShareSource;name:string;version:number;dismiss:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const field=useRef<HTMLInputElement>(null)
  const request=useRef<AbortController|null>(null)
  const handoff=useRef(0)
  const [active,setActive]=useState<ActiveLink>()
  const [pending,setPending]=useState<ShareAction|undefined>("status")
  const [problem,setProblem]=useState("")
  const [notice,setNotice]=useState("")
  const [confirm,setConfirm]=useState<"create"|"revoke">()
  const {scope,conversationId,runId,html}=source
  const submit=useCallback(async(action:ShareAction,shareId?:string)=>{
    if(request.current)return
    const controller=new AbortController()
    request.current=controller
    handoff.current++
    const timer=window.setTimeout(()=>controller.abort(),15000)
    setPending(action);setNotice("");setProblem("");setConfirm(undefined)
    // Start a deferred clipboard write inside the explicit click. WebKit
    // loses user activation during the network round trip. Only a verified
    // response may resolve this Blob; cancellation/failure rejects it.
    let resolveCopy:((blob:Blob)=>void)|undefined
    let rejectCopy:((reason?:unknown)=>void)|undefined
    let automaticCopy:Promise<boolean>|undefined
    if(action==="create"&&typeof ClipboardItem!=="undefined"&&typeof navigator.clipboard?.write==="function"){
      const payload=new Promise<Blob>((resolve,reject)=>{resolveCopy=resolve;rejectCopy=reject})
      // Some implementations reject before reading the payload.
      void payload.catch(()=>{})
      controller.signal.addEventListener("abort",()=>rejectCopy?.(),{once:true})
      try{
        automaticCopy=navigator.clipboard.write([new ClipboardItem({"text/plain":payload})]).then(()=>true,()=>false)
      }catch{automaticCopy=Promise.resolve(false)}
    }
    try{
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(html))
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")
      const response=await fetch("/tinker/share",{method:"POST",cache:"no-store",redirect:"error",signal:controller.signal,
        headers:{"Content-Type":"application/json","x-tinker":"1"},
        body:JSON.stringify({action,scope,conversationId,runId,hash,shareId,confirm:action==="create"?true:undefined})})
      if(!response.ok)throw Error()
      const data=await response.json()
      if(request.current!==controller)return
      if(controller.signal.aborted)throw Error()
      if(data.active===false && action!=="create"){
        setActive(undefined)
        if(action==="revoke")setNotice("Sharing stopped. The old link no longer opens this version.")
      }else{
        const expires=Date.parse(data.expiresAt)
        if(data.active!==true||action==="revoke"||!(expires>Date.now())||
          typeof data.shareId!=="string"||!data.shareId||data.shareId===shareId||
          (action==="create"&&(typeof data.token!=="string"||!/^[a-f0-9]{64}$/.test(data.token))))throw Error()
        const url=action==="create"?location.origin+"/s/tinker#"+data.token:undefined
        if(url&&dialog.current?.open&&resolveCopy)resolveCopy(new Blob([url],{type:"text/plain"}))
        setActive({id:data.shareId,expires,url,automaticCopy})
      }
    }catch{
      if(request.current!==controller)return
      setActive(undefined)
      setProblem(action==="status"?"Couldn’t verify sharing for this saved version.":"Change unconfirmed. Check the link status before trying again.")
    }finally{
      rejectCopy?.() // no-op once resolved; never leave a failed request waiting
      clearTimeout(timer)
      if(request.current===controller){request.current=null;setPending(undefined)}
    }
  },[scope,conversationId,runId,html])
  useEffect(()=>{
    const modal=dialog.current!
    modal.showModal()
    const timer=window.setTimeout(()=>void submit("status"),0)
    return ()=>{clearTimeout(timer);request.current?.abort();request.current=null;modal.close()}
  },[submit])
  useEffect(()=>{
    if(!active||pending)return
    const timer=window.setTimeout(()=>void submit("status"),Math.max(0,active.expires-Date.now()))
    return ()=>clearTimeout(timer)
  },[active,pending,submit])
  // Only a successful create/replace returns a URL. A status check (including
  // reopening the dialog) must never write to the clipboard or issue a link.
  const deliver=useCallback(async(method:"auto"|"copy"|"share")=>{
    const input=field.current
    if(!input||!active?.url||request.current||!dialog.current?.open)return
    if(active.expires<=Date.now())return void submit("status")
    const attempt=++handoff.current
    const current=()=>handoff.current===attempt && field.current===input &&
      dialog.current?.open && active.expires>Date.now()
    try{
      if(method==="share"){
        // Never put the artifact name, prompt or source in the share sheet.
        await navigator.share({url:active.url})
        return
      }
      if(method==="auto"&&active.automaticCopy){
        if(!await active.automaticCopy)throw Error()
      }else await navigator.clipboard.writeText(active.url)
      if(current())setNotice("Link copied.")
    }catch(error){
      if(!current())return
      if(method==="share"){
        if((error as Error)?.name!=="AbortError")setNotice("Couldn’t open sharing. Copy the link instead.")
        return
      }
      input.focus();input.select()
      setNotice(method==="auto"?"Link ready. Use Copy link or copy the selected address.":"Select Copy from the menu, or press ⌘C / Ctrl+C.")
    }
  },[active,submit])
  useEffect(()=>{
    if(!active?.url)return
    const attempt=handoff.current
    let cancelled=false
    queueMicrotask(()=>{if(!cancelled&&attempt===handoff.current)void deliver("auto")})
    return ()=>{cancelled=true}
  },[active,deliver])
  function close(){
    handoff.current++
    request.current?.abort()
    request.current=null
    dialog.current?.close()
    dismiss()
  }
  return <dialog ref={dialog} className={s.shareReview} aria-label="Share version"
    onCancel={event=>{event.preventDefault();close()}} onKeyDown={event=>event.stopPropagation()}>
    <header><span><Share size={16}/> Share version {version}</span>
      <button aria-label="Close sharing" onClick={close}><X size={18}/></button></header>
    <h2>{name}</h2>
    <p>Anyone with the link can try this version and see its source. No sign-in needed.</p>
    <p>Visitors start fresh, without your chat, saved rows, progress or future edits. Check the page and code for private details.</p>
    <details><summary>Review HTML</summary><pre tabIndex={0}>{html}</pre></details>
    <section>
      {pending?<p role="status">{pending==="create"?"Creating link…":pending==="revoke"?"Stopping sharing…":"Checking link status…"}</p>
      :problem?<><p role="alert">{problem}</p><button onClick={()=>void submit("status")}>Check status</button></>
      :!active?<div className={s.linkActions}><span><LockKeyhole size={15}/> Private · Link lasts 7 days</span>
        <button className={s.primary} onClick={()=>void submit("create")}><Copy size={15} aria-hidden="true"/>Create &amp; copy link</button></div>
      :confirm?<><p>{confirm==="create"?"Replace this link and copy a new 7-day link?":"Stop sharing this version?"} The current link will stop working. Copies already opened can’t be recalled.</p>
        <div className={s.linkActions}><button onClick={()=>setConfirm(undefined)}>Cancel</button>
          <button className={s.primary} onClick={()=>void submit(confirm,active.id)}>{confirm==="create"?"Replace link":"Stop sharing"}</button></div></>
      :<>
        <span><Link2 size={16}/> Expires {new Date(active.expires).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"})}</span>
        {active.url?<div className={s.linkActions}>
          <input ref={field} aria-label="Share link" readOnly autoComplete="off" spellCheck={false} value={active.url} onFocus={e=>e.target.select()}/>
          <button className={s.primary} onClick={()=>void deliver("copy")}><Copy size={15} aria-hidden="true"/>Copy link</button>
        </div>:null}
        <p>{active.url?"This link is only visible until you close this window.":"Lost the link? Replace it to get a new one."}</p>
        <div className={s.linkActions}>
          <button className={s.stopSharing} onClick={()=>{handoff.current++;setNotice("");setConfirm("revoke")}}>Stop sharing</button>
          {!active.url?<button onClick={()=>setConfirm("create")}>Replace link</button>
            :typeof navigator.share==="function"&&<button onClick={()=>void deliver("share")}><Share size={15} aria-hidden="true"/>Share…</button>}
        </div>
      </>}
      {notice&&<span className={s.linkNotice} role="status">{notice==="Link copied."&&<Check size={16} aria-hidden="true"/>}{notice}</span>}
    </section>
  </dialog>
}

type Turn = {id:string; prompt:string; agent:string; name:string}
export function Tinker({identity,model,open,conversationId,agent,composer,input,setInput,busy,messages,refresh,scroll,children,jump,onFocusedReceipt,canvasTarget,setCanvasTarget,requested,catalogReady,onConsume,canDraftFix}:Props) {
  const binding=identity && JSON.stringify(["tinker:v1",identity.workspaceId,identity.userId,conversationId,identity.projectId])
  const [verified,setVerified]=useState<{binding:string;scope:string}>()
  const scope=binding && binding===verified?.binding ? verified.scope : undefined
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready,setReady] = useState(false)
  const [wasMounted,setWasMounted] = useState(open)
  const [selection,setSelection] = useState("")
  const [progress,setProgress] = useState("")
  const [error,setError] = useState("")
  const [turn,setTurn] = useState<Turn>()
  const lastJump = useRef<Props["jump"]>(undefined)
  const router = useRouter()
  const params = useSearchParams()
  const build = params.get("build")
  const fromDinghy = params.get("draft")==="dinghy"
  const consumedDinghy = useRef(false)
  const [showDinghyNotice,setShowDinghyNotice]=useState(false)
  const [expanded,setExpanded]=useState(!!build)
  const [artifact,setArtifact]=useState<{current:string;tracker:boolean;reader:boolean;html?:boolean;selectedRunId?:string;items:{id:string;name:string;version:number;compare:boolean;runId?:string}[]}>({current:"",tracker:false,reader:true,items:[]})
  const [revision,setRevision]=useState(0)
  const [share,setShare]=useState<ShareSource>()
  const shareRequest=useRef<string|undefined>(undefined)
  const [checking,setChecking]=useState<string>()
  const [designNote,setDesignNote]=useState<{scope:string;runId:string;codes:unknown;interaction?:unknown}>()
  const [selectionPending,setSelectionPending]=useState(false)
  const fixTarget=useRef<string[]|undefined>(undefined)
  const current=artifact.items.find(a=>a.id===artifact.current)
  const [choice,setChoice]=useState<{targets:string[];id:string}>()
  const revising=Array.isArray(canvasTarget)?canvasTarget:undefined
  const targets=revising ? revisionCards(revising,artifact.items) : []
  const targetId=revising?.length===1 ? revising[0] : choice && choice.targets===revising ? choice.id : undefined
  const target=targets.find(a=>a.runId===targetId)
  const matched=target && current?.id===target.id && target.runId===artifact.selectedRunId
  const focused = useRef<string | null>(null)
  const base=useRef<HTMLDivElement>(null)
  const [sync,setSync]=useState({text:"Syncing…",warning:false})
  const full=open && expanded && !canvasTarget && (!!current || !ready || sync.text==="Syncing…") && !error && !turn && !sync.warning
  const focus=()=>base.current?.querySelector("textarea")?.focus({preventScroll:true})
  const mounted = open || !!turn
  const synced=!!scope && ready && sync.text==="Synced" && !sync.warning
  const submitted=useRef(false)
  const completed=useRef<string|undefined>(undefined)
  useEffect(()=>{
    if(!mounted || !binding)return
    let active=true
    void globalThis.crypto?.subtle?.digest("SHA-256",new TextEncoder().encode(binding)).then(hash=>{
      if(active)setVerified({binding,scope:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")})
    }).catch(()=>{if(active)setError("Could not verify this canvas.")})
    return ()=>{active=false}
  },[mounted,binding])
  if(mounted!==wasMounted){setWasMounted(mounted);setChecking(undefined);setReady(false);setSelectionPending(false);setArtifact({current:"",tracker:false,reader:true,items:[]});setError("");setSelection("");setSync({text:"Syncing…",warning:false})}
  const post=useCallback((action:string, data:Record<string,unknown>={})=>{
    frame.current?.contentWindow?.postMessage({action,...data,scope},location.origin)
  },[scope])
  function selectArtifact(id:string){
    setSelectionPending(true)
    post("focus",{experiment:id})
  }
  // Leaving the canvas cancels an unanswered review, not a submitted build.
  // The iframe may still be preparing the preview when Chat is selected.
  useEffect(()=>{
    if(!open && turn)post("dismissReview",{id:turn.id})
  },[open,turn,post])
  const returnToDraft=useEffectEvent((brief:string)=>{
    if(!input)setInput(brief)
    if(!open)return
    setExpanded(false)
    const field=base.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Tinker message"]')
    requestAnimationFrame(()=>{
      if(field?.isConnected && field.getAttribute("aria-label")==="Tinker message")
        field.focus({preventScroll:true})
    })
  })
  const receiveDinghyDraft=useEffectEvent((value:unknown)=>{
    if(!fromDinghy || consumedDinghy.current || typeof value!=="string")return
    consumedDinghy.current=true
    if(input || messages.length || turn || requested || artifact.items.length || value.trim().length<5 || value.length>1400)return
    setCanvasTarget("new")
    setExpanded(false)
    setInput(value)
    setShowDinghyNotice(true)
  })
  useEffect(()=>{
    if(!mounted){focused.current=null;return}
    const timer = window.setTimeout(()=>{if(!ready)setError(previous=>previous || "Artifact unavailable. Reload Dock to reconnect.")},10000)
    function receive(e:MessageEvent) {
      if(e.origin!==location.origin || e.source!==frame.current?.contentWindow || e.data?.channel!=="dock-canvas") return
      const data=e.data
      if(!scope || data.scope!==scope)return
      if(data.event==="weekly-inbox"){
        router.push("/inbox"+(typeof data.decision==="string"&&/^[a-f0-9-]{36}$/i.test(data.decision)?"?d="+data.decision:""))
        return
      }
      if(data.event==="share-source"){
        if(!shareRequest.current||shareRequest.current!==data.requestId)return
        shareRequest.current=undefined
        if(typeof data.html==="string"&&data.html)setShare({scope,conversationId,id:data.cardId,runId:data.experiment,html:data.html})
        return
      }
      if(data.event==="sync"&&(data.text!=="Synced"||data.warning||data.revoked))shareRequest.current=undefined
      if(data.event==="artifacts"){setArtifact(data);setSelectionPending(false);return}
      if(data.event==="sync"){
        setRevision(data.revision)
        setSync({text:data.text,warning:!!data.warning})
        if(data.revoked){
          setDesignNote(undefined)
          if(fixTarget.current && canvasTarget===fixTarget.current){setInput("");setCanvasTarget(undefined)}
          fixTarget.current=undefined
          setReady(false)
          setSelection("")
          setArtifact({current:"",tracker:false,reader:true,items:[]})
          setError("Canvas access changed. Reload Dock to check your workspace.")
          // A staged private handoff belongs to the authorized owner. Do
          // not leave its text onscreen when that authorization is revoked.
          if(consumedDinghy.current){setInput("");setShowDinghyNotice(false)}
          if(turn){setTurn(undefined);submitted.current=false}
        }else if(data.text==="Synced" && !data.warning){
          if(data.revision===1)receiveDinghyDraft(data.dinghyDraft)
          const recovered=data.recoveredReview
          if(recovered && typeof recovered.experiment==="string" && open && ready && !turn && !error &&
            !selectionPending && artifact.reader && current?.id===recovered.cardId &&
            current?.runId===recovered.experiment && artifact.selectedRunId===recovered.experiment &&
            revisionCards([recovered.experiment],artifact.items).length===1){
            const note={scope,runId:recovered.experiment,codes:recovered.designNotes,interaction:recovered.interaction}
            setDesignNote(selectedDesignAdvisory(note,scope,current,artifact.selectedRunId,artifact.items)?note:undefined)
          }
        }
        return
      }
      if(data.event==="design-checking"){
        setChecking(typeof data.experiment==="string" ? data.experiment : undefined)
        return
      }
      if(data.event==="design-checked"){
        if(typeof data.experiment!=="string" || !open || !synced || turn || error || selectionPending || !artifact.reader ||
          current?.runId!==data.experiment || artifact.selectedRunId!==data.experiment ||
          revisionCards([data.experiment],artifact.items).length!==1)return
        const note={scope,runId:data.experiment,codes:data.designNotes,interaction:data.interaction}
        setDesignNote(selectedDesignAdvisory(note,scope,current,artifact.selectedRunId,artifact.items)?note:undefined)
        return
      }
      if(data.event==="ready"){setReady(true);setError("");setSelection(data.selection);return}
      if(data.event==="selection"){setSelection(data.selection);return}
      if(data.event==="draft"){setExpanded(false);setInput(data.text);focus();return}
      if(data.event==="notice"){setError(data.text);return}
      if(!turn || turn.id!==data.id || completed.current===turn.id)return
      if(data.event==="review"){
        if(!open)post("dismissReview",{id:turn.id})
        return
      }
      if(data.event==="progress"){setProgress(data.text);return}
      if(data.event==="failed"){
        completed.current=turn.id
        submitted.current=false;setError(data.text);setTurn(undefined);returnToDraft(turn.prompt);return
      }
      if(data.event!=="done")return
      completed.current=turn.id
      setShowDinghyNotice(false)
      setDesignNote(typeof data.experiment==="string" && (data.interaction==="passed" || designAdvisory(data.designNotes,data.interaction))
        ? {scope,runId:data.experiment,codes:data.designNotes,interaction:data.interaction} : undefined)
      setCanvasTarget(undefined)
      setProgress("Saving conversation…")
      fetch("/tinker/turn",{method:"POST",headers:{"Content-Type":"application/json","x-tinker":"1"},
        body:JSON.stringify({scope,conversationId,agent:turn.agent,prompt:turn.prompt,reply:data.text,experiment:data.experiment})})
        .then(async r=>{if(!r.ok)throw Error();await refresh();requestAnimationFrame(scroll)})
        .catch(()=>setError("Could not sync the conversation. Check the local artifact before reloading."))
        .finally(()=>{submitted.current=false;setTurn(undefined);focus()})
    }
    window.addEventListener("message",receive)
    if(!ready)post("hello")
    return ()=>{window.clearTimeout(timer);window.removeEventListener("message",receive)}
  },[mounted,ready,turn,conversationId,scope,setInput,refresh,scroll,post,router,setCanvasTarget,open,canvasTarget,synced,error,selectionPending,artifact,current])
  useEffect(()=>{
    if(open&&!full){requestAnimationFrame(scroll);focus()}
  },[open,messages,scroll,full])
  useEffect(()=>{
    if(ready && open && sync.text === "Synced" && jump && lastJump.current!==jump){
      lastJump.current=jump;post("focus",{experiment:jump.id})
    }
  },[jump,open,ready,sync.text,post])
  // Retain only the receipt the founder actually saw selected. The iframe
  // unmounts on Chat; a later revision revalidates the card before sending.
  useEffect(()=>{
    if (!open) return
    const receipt=jump?.receipt
    const selected=receipt && synced && !turn && !error && !canvasTarget &&
      current?.runId===receipt.id && artifact.selectedRunId===receipt.id &&
      revisionCards([receipt.id],artifact.items).length===1
    onFocusedReceipt(selected ? receipt : undefined)
  },[open,jump,synced,turn,error,canvasTarget,current,artifact,onFocusedReceipt])
  // Let the remote layout arrive before opening a revision on a new device.
  useEffect(()=>{
    if (canvasTarget) { focused.current=build; return }
    if (ready && open && sync.text === "Synced" && build && /^[a-f0-9-]{36}$/.test(build) && focused.current !== build) {
      focused.current = build
      post("focus", {experiment: build})
    }
  }, [ready, open, sync.text, build, post, canvasTarget])
  // Select by board card ID, not title or list position. Once the founder
  // changes selection, never silently steer them back to a different version.
  const selectedOnce=useRef<string[]|undefined>(undefined)
  useEffect(()=>{
    if (!open) { selectedOnce.current=undefined; return }
    if (revising && synced && target && selectedOnce.current!==revising) {
      selectedOnce.current=revising
      post("focus",{experiment:target.id})
    }
  },[open,revising,synced,target,post])
  const selectedNote=selectedDesignAdvisory(designNote,scope,current,artifact.selectedRunId,artifact.items)
  const advisory=open && synced && artifact.reader && !turn && !error && !canvasTarget && !selectionPending && selectedNote && "prompt" in selectedNote && selectedNote
  const matchedExample=selectedNote?.interaction==="passed"
  const checkTitle=matchedExample
    ? "One Builder example matched in a preview copy. This doesn’t verify every result. Click to check this version again."
    : "Check headings, contrast and any example in a preview copy. No build required."
  const shareable=open && synced && artifact.reader && artifact.html && !turn && !error &&
    !canvasTarget && !selectionPending && !requested && current?.runId &&
    current.runId===artifact.selectedRunId && revisionCards([current.runId],artifact.items).length===1
  const checkable=shareable&&!artifact.tracker&&!advisory
  if(share&&(!shareable||share.scope!==scope||share.id!==current?.id||share.runId!==current?.runId||share.conversationId!==conversationId))setShare(undefined)
  const mayDraft=canDraftFix && !input && !busy && !requested
  function draftFix(){
    if(!advisory || !mayDraft || submitted.current)return
    const exact=[advisory.runId]
    fixTarget.current=exact
    selectedOnce.current=exact
    setExpanded(false)
    setCanvasTarget(exact)
    setInput(advisory.prompt)
    requestAnimationFrame(focus)
  }
  function send(){
    if(turn){post("stop");return}
    const prompt=input.trim()
    if(prompt.length<5 || prompt.length>1400){setError("Use 5 to 1,400 characters for a build.");return}
    if(!synced || busy || submitted.current || (revising && (!matched || selectionPending)))return
    submitted.current=true
    const next={prompt,id:crypto.randomUUID(),agent:agent.id,name:agent.name}
    setTurn(next);setProgress("Reading your idea…");setError("");setInput("")
    const context=messages.slice(-6).map(m=>m.role+" · "+getText(m).split("--- Attached:")[0].slice(-650)).join("\n").slice(-1350)
    post("create",{...next,context,conversationId,model,fresh:canvasTarget==="new" || (!revising && isNewArtifact(prompt)),expectedRunId:target?.runId})
  }
  // Claim each handoff before posting. Repeated iframe ready messages and
  // Strict Mode effects must never enqueue a second build.
  const claimed = useRef(false)
  const consume = useEffectEvent((prompt:string) => {
    if (claimed.current || !open || input !== prompt || requested !== prompt || !synced || !catalogReady || busy || turn || error) return
    claimed.current=true
    onConsume()
    send()
  })
  const cancel = useEffectEvent(onConsume)
  useEffect(() => {
    if (!requested) {
      claimed.current = false
      return
    }
    if (claimed.current) return
    // Changing the prompt or switching back to Chat cancels a pending handoff.
    const cancelled = !open || input !== requested || sync.warning || !!error || !binding
    if (!cancelled && (!synced || !catalogReady || busy || turn)) return
    if (cancelled) {
      claimed.current = true
      cancel()
      return
    }
    const timer = window.setTimeout(() => consume(requested), 0)
    return () => window.clearTimeout(timer)
  }, [requested, open, input, synced, sync.warning, error, binding, catalogReady, busy, turn])
  return <div className={open?s.split:s.closed} data-artifact-full={full||undefined}>
    <div className={s.thread}>
      {children}
      <div ref={base}>
        {open && error && <p role="alert" className="px-3 py-2 text-sm text-amber-600">{error}</p>}
        {open && requested && !error && (
          <p role="status" className="px-3 py-2 text-sm text-[var(--ink-2)]">
            {sync.warning ? "Your idea is still here. Resolve the sync issue below to start building." : "Preparing your artifact…"}
          </p>
        )}
        {open && turn && <div className={s.status} role="status">
          <span>{turn.prompt}</span><b>{progress}</b>
        </div>}
        {open && synced && scope && artifact.tracker && current && (!revising || matched) && <TrackerCheck
          key={scope+":"+current.id+":"+revision} scope={scope} canvasId={conversationId}
          toolId={current.id} synced={synced} resync={()=>post("sync")}/>}
        {open && showDinghyNotice && canvasTarget==="new" && !turn && !requested &&
          <p role="status" className="px-3 py-1 text-sm text-[var(--ink-2)]">Draft from Dinghy. Sending starts work in this Dock workspace, not your private chat.</p>}
        {open && canvasTarget==="new" && !turn && !requested && <div className="flex items-center gap-2 px-3 py-1 text-sm text-[var(--ink-2)]">
          <span>New artifact</span>
          <button type="button" className="ml-auto underline" onClick={()=>{setShowDinghyNotice(false);setCanvasTarget(undefined);setInput("")}}>{showDinghyNotice?"Clear here":"Discard draft"}</button>
        </div>}
        {open && revising && !turn && <div className="flex flex-wrap items-center gap-2 px-3 py-1 text-sm text-[var(--ink-2)]">
          {!synced ? <span role="status">Checking saved versions…</span>
            : !targets.length ? <span role="alert">This version isn’t on this canvas. Check Recent builds or the original chat.</span>
            : revising.length>1 ? <label>Revise{" "}
              <select aria-label="Version to revise" className="max-w-48" value={matched?target.id:""}
                onChange={e=>{
                  const card=targets.find(item=>item.id===e.target.value)
                  if(!card?.runId)return
                  selectedOnce.current=revising
                  setChoice({targets:revising,id:card.runId})
                  selectArtifact(card.id)
                }}>
                <option value="" disabled>Choose a version</option>
                {targets.map(a=><option key={a.id} value={a.id}>{a.name} · v{a.version}</option>)}
              </select>
            </label>
            : matched ? <span role="status">Send to create a new version of {target.name} · v{target.version}.</span>
            : <button type="button" className="underline" onClick={()=>selectArtifact(targets[0].id)}>Return to {targets[0].name} · v{targets[0].version}</button>}
          <button type="button" className="ml-auto underline" onClick={()=>{setShowDinghyNotice(false);setCanvasTarget(undefined);setInput("")}}>Discard draft</button>
        </div>}
        <ComposerSlot render={composer} controls={open ? {
          send,selection:canvasTarget==="new" || (revising&&!matched)?"":selection,
          clear:()=>{if(revising)setCanvasTarget("new");setSelectionPending(true);post("clear")},
          tools:()=>post("tools"),fit:artifact.reader?undefined:()=>post("fit"),recent:()=>post("recent"),
          busy:!synced||!!turn||!!requested||!!(revising&&(!matched||selectionPending)),stop:turn?()=>post("stop"):undefined
        } : undefined}/>
        {open && <div className={s.sync}>
          <button type="button" onClick={()=>post("sync")} data-warning={sync.warning} aria-live="polite">
            {sync.warning?<CloudOff size={14}/>:sync.text==="Synced"?<CloudCheck size={14}/>:<LoaderCircle size={14}/>}
            {sync.text}
          </button>
          <a href="/tinker/connect" target="_blank" rel="noreferrer">Agency ↗</a>
        </div>}
      </div>
    </div>
    {mounted && <section hidden={!open} className={s.preview}>
      <div className={s.bar}>
        {current && !canvasTarget && <button disabled={!!turn} aria-label={full?(artifact.tracker?"Show chat and crew":"Show conversation"):"Expand artifact"} title={full?"Show conversation":"Expand artifact"} onClick={()=>setExpanded(!full)}>
          <PanelLeft size={16}/>{full && <span>{artifact.tracker?"Chat & crew":"Chat"}</span>}
        </button>}
        <Link href="/artifacts" title="All saved artifacts">Tinker</Link>
        {current && <>
          <span aria-hidden="true">/</span>
          <select aria-label="Artifact and version" title={current.name+" · v"+current.version} value={current.id} disabled={!!turn} onChange={e=>selectArtifact(e.target.value)}>
            {artifact.items.map(a=><option key={a.id} value={a.id}>v{a.version} · {a.name}</option>)}
          </select>
        </>}
        <div className={s.space}/>
        {!artifact.reader && <button onClick={()=>post("layout",{reader:true})}>Exit sketch</button>}
        {checkable && current && <button type="button" disabled={!!checking} aria-busy={!!checking}
          data-interaction={!checking&&matchedExample?"passed":undefined}
          aria-label={checking?"Checking preview":matchedExample?"One Builder example matched. Recheck this preview":"Check design"}
          title={checking?"Checking preview…":checkTitle}
          onClick={()=>post("check-design",{cardId:current.id,experiment:current.runId})}>
          {checking ? <LoaderCircle className={s.checkIcon} aria-hidden="true" size={16}/> : <ScanEye className={s.checkIcon} aria-hidden="true" size={16}/>}
          <span className={s.checkText}>{checking ? "Checking…" : matchedExample ? <>Example<span className={s.longLabel}> matched</span></> : <>Check<span className={s.longLabel}> design</span></>}</span>
        </button>}
        {current?.compare && <button disabled={!!turn} aria-label="Compare" title="Compare versions" onClick={()=>post("compare")}>
          <GitCompareArrows className={s.compareIcon} aria-hidden="true" size={16}/><span className={s.compareText}>Compare</span>
        </button>}
        {shareable && current && <button type="button" aria-label="Share" aria-haspopup="dialog" className={s.shareButton}
          title={"Share version "+current.version} onClick={()=>{
            shareRequest.current=crypto.randomUUID()
            post("share-source",{cardId:current.id,experiment:current.runId,requestId:shareRequest.current})
          }}><Share size={16}/><span>Share</span></button>}
        {full && <button title={sync.text} aria-label={sync.text} onClick={()=>post("sync")}>{sync.text==="Synced"?<CloudCheck size={16}/>:<LoaderCircle size={16}/>}</button>}
        {current && <button aria-label="Artifact options" title="Artifact options" onClick={()=>post("options")}><Ellipsis size={18}/></button>}
      </div>
      {share && current && shareable && <ShareReview source={share} name={current.name} version={current.version} dismiss={()=>setShare(undefined)}/>}
      {advisory && <div className={s.designNote} data-tinker-design-note data-interaction={advisory.interaction} role="status">
        <span>{advisory.text}</span>
        <button type="button" disabled={!mayDraft} title={mayDraft?undefined:"Finish your current draft first"} onClick={draftFix}>Draft a fix</button>
        <button type="button" aria-label="Dismiss design note" title="Dismiss design note" onClick={()=>setDesignNote(undefined)}><X size={14}/></button>
      </div>}
      {!binding ? <p role="alert">Open your own conversation to use Tinker.</p> : scope && <iframe ref={frame} className={s.canvas} title="Tinker artifact"
        onLoad={()=>post("hello")} src={"/tinker?thread="+encodeURIComponent(conversationId)+"&expectedScope="+scope+(fromDinghy?"&draft=dinghy":"")}/>}
    </section>}
  </div>
}
