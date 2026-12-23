"use client"
import {TrackerCheck} from "./TrackerCheck"

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import Link from "next/link"
import { Ellipsis, PanelLeft, MessageCircle, Orbit, CloudCheck, CloudOff, LoaderCircle } from "lucide-react"
import type { UIMessage } from "ai"
import type { CanvasControls } from "./Composer"
import { getText, type AgentDef } from "./shared"
import { isNewArtifact } from "./tinker-intent"
import s from "./Tinker.module.css"

export {useTinkerEnabled} from "./useTinkerEnabled"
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
  const [expanded,setExpanded]=useState(!!build)
  const [artifact,setArtifact]=useState<{current:string;tracker:boolean;reader:boolean;items:{id:string;name:string;version:number;compare:boolean}[]}>({current:"",tracker:false,reader:true,items:[]})
  const [revision,setRevision]=useState(0)
  const current=artifact.items.find(a=>a.id===artifact.current)
  const focused = useRef<string | null>(null)
  const base=useRef<HTMLDivElement>(null)
  const [sync,setSync]=useState({text:"Syncing…",warning:false})
  const full=open && expanded && (!!current || !ready || sync.text==="Syncing…") && !error && !turn && !sync.warning
  const focus=()=>base.current?.querySelector("textarea")?.focus({preventScroll:true})
  const mounted = open || !!turn
  if(mounted!==wasMounted){setWasMounted(mounted);setReady(false);setError("");setSelection("");setSync({text:"Syncing…",warning:false})}
  function post(action:string, data:Record<string,unknown>={}) {
    frame.current?.contentWindow?.postMessage({action,...data},location.origin)
  }
  useEffect(()=>{
    if(!mounted){focused.current=null;return}
    const timer = window.setTimeout(()=>{if(!ready)setError("Artifact unavailable. Reload Dock to reconnect.")},10000)
    function receive(e:MessageEvent) {
      if(e.origin!==location.origin || e.source!==frame.current?.contentWindow || e.data?.channel!=="dock-canvas") return
      const data=e.data
      if(data.event==="weekly-inbox"){
        location.assign("/inbox"+(typeof data.decision==="string"&&/^[a-f0-9-]{36}$/i.test(data.decision)?"?d="+data.decision:""))
        return
      }
      if(data.event==="artifacts"){setArtifact(data);return}
      if(data.event==="sync"){setRevision(data.revision);setSync({text:data.text,warning:!!data.warning});return}
      if(data.event==="ready"){setReady(true);setError("");setSelection(data.selection);return}
      if(data.event==="selection"){setSelection(data.selection);return}
      if(data.event==="draft"){setExpanded(false);setInput(data.text);focus();return}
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
        .catch(()=>setError("Could not sync the conversation. Check the local artifact before reloading."))
        .finally(()=>{setTurn(undefined);focus()})
    }
    window.addEventListener("message",receive)
    if(!ready)post("hello")
    return ()=>{window.clearTimeout(timer);window.removeEventListener("message",receive)}
  },[mounted,ready,turn,conversationId,setInput,refresh,scroll])
  useEffect(()=>{
    if(open&&!full){requestAnimationFrame(scroll);focus()}
  },[open,messages,scroll,full])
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
        {open && artifact.tracker && current && <TrackerCheck resync={()=>post("sync")} key={current.id+":"+revision} canvasId={conversationId} toolId={current.id} synced={sync.text==="Synced"}/>}
        {composer(open ? {send,selection,clear:()=>post("clear"),tools:()=>post("tools"),fit:artifact.reader?undefined:()=>post("fit"),recent:()=>post("recent"),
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
    {mounted && <section hidden={!open} className={s.preview}>
      <div className={s.bar}>
        {current && <button disabled={!!turn} aria-label={full?(artifact.tracker?"Show chat and crew":"Show conversation"):"Expand artifact"} title={full?"Show conversation":"Expand artifact"} onClick={()=>setExpanded(!full)}>
          <PanelLeft size={16}/>{full && <span>{artifact.tracker?"Chat & crew":"Chat"}</span>}
        </button>}
        <Link href="/artifacts" title="All saved artifacts">Tinker</Link>
        {current && <>
          <span aria-hidden="true">/</span>
          <select aria-label="Artifact and version" value={current.id} disabled={!!turn} onChange={e=>post("focus",{experiment:e.target.value})}>
            {artifact.items.map(a=><option key={a.id} value={a.id}>{a.name} · v{a.version}</option>)}
          </select>
        </>}
        <div className={s.space}/>
        {!artifact.reader && <button onClick={()=>post("layout",{reader:true})}>Exit sketch</button>}
        {current?.compare && <button disabled={!!turn} onClick={()=>post("compare")}>Compare</button>}
        {full && <button title={sync.text} aria-label={sync.text} onClick={()=>post("sync")}>{sync.text==="Synced"?<CloudCheck size={16}/>:<LoaderCircle size={16}/>}</button>}
        {current && <button aria-label="Artifact options" title="Artifact options" onClick={()=>post("options")}><Ellipsis size={18}/></button>}
      </div>
      <iframe ref={frame} className={s.canvas} title="Tinker artifact"
        onLoad={()=>post("hello")} src={"/tinker?thread="+encodeURIComponent(conversationId)}/>
    </section>}
  </div>
}
