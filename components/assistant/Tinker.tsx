"use client"
import {TrackerCheck} from "./TrackerCheck"

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { MessageCircle, Orbit, CloudCheck, CloudOff, LoaderCircle } from "lucide-react"
import type { UIMessage } from "ai"
import type { CanvasControls } from "./Composer"
import { getText, type AgentDef } from "./shared"
import { isNewArtifact } from "./tinker-intent"
import s from "./Tinker.module.css"

export function useTinkerEnabled(){
  const [enabled,setEnabled]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    fetch("/tinker?access=1",{signal:controller.signal,cache:"no-store"})
      .then(r=>setEnabled(r.status===204)).catch(()=>{})
    return ()=>controller.abort()
  },[])
  return enabled
}

export function TinkerToggle({open, change}:{open:boolean; change:(open:boolean)=>void}) {
  return <div className={s.switcher} role="group" aria-label="Conversation mode">
    <button aria-pressed={!open} onClick={()=>change(false)}><MessageCircle size={14}/>Chat</button>
    <button aria-pressed={open} onClick={()=>change(true)}><Orbit size={15}/>Tinker</button>
  </div>
}

type Props = {
  model:string|null; open:boolean; conversationId:string; agent:AgentDef
  composer:(canvas?:CanvasControls)=>ReactNode; input:string; setInput:(value:string)=>void
  busy:boolean; messages:UIMessage[]; refresh:()=>Promise<void>; scroll:()=>void
  children:ReactNode; jump?:{id:string}
  requested?:string; catalogReady:boolean; onConsume:()=>void
}
type Turn = {id:string; prompt:string; agent:string; name:string}
export function Tinker({model,open,conversationId,agent,composer,input,setInput,busy,messages,refresh,scroll,children,jump,requested,catalogReady,onConsume}:Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready,setReady] = useState(false)
  const [wasMounted,setWasMounted] = useState(open)
  const [selection,setSelection] = useState("")
  const [progress,setProgress] = useState("")
  const [error,setError] = useState("")
  const [turn,setTurn] = useState<Turn>()
  const lastJump = useRef<Props["jump"]>(undefined)
  const build = useSearchParams().get("build")
  const focused = useRef<string | null>(null)
  const base=useRef<HTMLDivElement>(null)
  const [sync,setSync]=useState({text:"Syncing…",warning:false})
  const focus=()=>base.current?.querySelector("textarea")?.focus({preventScroll:true})
  const mounted = open || !!turn
  if(mounted!==wasMounted){setWasMounted(mounted);setReady(false);setError("");setSelection("");setSync({text:"Syncing…",warning:false})}
  function post(action:string, data:Record<string,unknown>={}) {
    frame.current?.contentWindow?.postMessage({action,...data},location.origin)
  }
  useEffect(()=>{
    if(!mounted) return
    const timer = window.setTimeout(()=>{if(!ready)setError("Canvas unavailable. Reload Dock to reconnect.")},10000)
    function receive(e:MessageEvent) {
      if(e.origin!==location.origin || e.source!==frame.current?.contentWindow || e.data?.channel!=="dock-canvas") return
      const data=e.data
      if(data.event==="sync"){setSync({text:data.text,warning:!!data.warning});return}
      if(data.event==="ready"){setReady(true);setError("");setSelection(data.selection);return}
      if(data.event==="selection"){setSelection(data.selection);return}
      if(data.event==="draft"){setInput(data.text);focus();return}
      if(data.event==="notice"){setError(data.text);return}
      if(!turn || turn.id!==data.id)return
      if(data.event==="progress"){setProgress(data.text);return}
      if(data.event==="failed"){
        setError(data.text);setTurn(undefined);setInput(turn.prompt);return
      }
      if(data.event!=="done")return
      setProgress("Saving conversation…")
      fetch("/tinker/turn",{method:"POST",headers:{"Content-Type":"application/json","x-tinker":"1"},
        body:JSON.stringify({conversationId,agent:turn.agent,prompt:turn.prompt,reply:data.text,experiment:data.experiment})})
        .then(async r=>{if(!r.ok)throw Error();await refresh();requestAnimationFrame(scroll)})
        .catch(()=>setError("Could not sync the conversation. Check the local canvas before reloading."))
        .finally(()=>{setTurn(undefined);focus()})
    }
    window.addEventListener("message",receive)
    if(!ready)post("hello")
    return ()=>{window.clearTimeout(timer);window.removeEventListener("message",receive)}
  },[mounted,ready,turn,conversationId,setInput,refresh,scroll])
  useEffect(()=>{
    if(open){requestAnimationFrame(scroll);focus()}
  },[open,messages,scroll])
  useEffect(()=>{
    if(ready && open && sync.text === "Synced" && jump && lastJump.current!==jump){
      lastJump.current=jump;post("focus",{experiment:jump.id})
    }
  },[jump,open,ready,sync.text])
  // Let the remote layout arrive before opening a revision on a new device.
  useEffect(()=>{
    if (ready && open && sync.text === "Synced" && build && /^[a-f0-9-]{36}$/.test(build) && focused.current !== build) {
      focused.current = build
      post("focus", {experiment: build})
    }
  }, [ready, open, sync.text, build])
  // Claim each handoff before posting. Repeated iframe ready messages and
  // Strict Mode effects must never enqueue a second build.
  const claimed = useRef(false)
  const consume = useEffectEvent((submit: boolean) => {
    onConsume()
    if (submit) send()
  })
  useEffect(() => {
    if (!requested) {
      claimed.current = false
      return
    }
    if (claimed.current) return
    // Changing the prompt or switching back to Chat cancels a pending handoff.
    const cancelled = !open || input !== requested
    if (!cancelled && (!ready || sync.text !== "Synced" || !catalogReady || busy || turn)) return
    claimed.current = true
    consume(!cancelled)
  }, [requested, open, input, ready, sync.text, catalogReady, busy, turn])
  function send(){
    if(turn){post("stop");return}
    const prompt=input.trim()
    if(prompt.length<5 || prompt.length>1400){setError("Use 5 to 1,400 characters for a build.");return}
    if(!ready || busy)return
    const next={prompt,id:crypto.randomUUID(),agent:agent.id,name:agent.name}
    setTurn(next);setProgress("Reading your idea…");setError("");setInput("")
    const context=messages.slice(-6).map(m=>m.role+" · "+getText(m).split("--- Attached:")[0].slice(-650)).join("\n").slice(-1350)
    post("create",{...next,context,conversationId,model,fresh:isNewArtifact(prompt)})
  }
  return <div className={open?s.split:s.closed}>
    <div className={s.thread}>
      {children}
      <div ref={base}>
        {open && error && <p role="alert" className="px-3 py-2 text-sm text-amber-600">{error}</p>}
        {open && requested && !error && (
          <p role="status" className="px-3 py-2 text-sm text-[var(--ink-2)]">
            {sync.warning ? "Your idea is still here. Resolve the sync issue below to start building." : "Getting your canvas ready…"}
          </p>
        )}
        {open && turn && <div className={s.status} role="status">
          <span>{turn.prompt}</span><b>{progress}</b>
        </div>}
        {open && build && <TrackerCheck resync={()=>post("sync")} key={build} canvasId={conversationId} toolId={build} synced={sync.text==="Synced"}/>}
        {composer(open ? {send,selection,clear:()=>post("clear"),tools:()=>post("tools"),fit:()=>post("fit"),recent:()=>post("recent"),
          busy:!ready||!!turn||!!requested,stop:turn?()=>post("stop"):undefined} : undefined)}
        {open && <div className={s.sync}>
          <button type="button" onClick={()=>post("sync")} data-warning={sync.warning} aria-live="polite">
            {sync.warning?<CloudOff size={14}/>:sync.text==="Synced"?<CloudCheck size={14}/>:<LoaderCircle size={14}/>}
            {sync.text}
          </button>
          <a href="/tinker/connect" target="_blank" rel="noreferrer">Agency ↗</a>
        </div>}
      </div>
    </div>
    {mounted && <iframe ref={frame} hidden={!open} className={s.canvas} title="Tinker canvas"
      onLoad={()=>post("hello")} src={"/tinker?thread="+encodeURIComponent(conversationId)}/>}
  </div>
}
