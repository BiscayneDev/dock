"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowUp, MessageCircle, Orbit, Square, X } from "lucide-react"
import type { UIMessage } from "ai"
import { AgentPicker } from "./Composer"
import { getText, type AgentDef } from "./shared"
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
  model:string|null; open:boolean; conversationId:string; agent:AgentDef; agents:AgentDef[]
  changeAgent:(agent:AgentDef)=>void; input:string; setInput:(value:string)=>void
  busy:boolean; messages:UIMessage[]; refresh:()=>Promise<void>; scroll:()=>void
  children:ReactNode; jump?:{id:string}
}
const ideas = [
  ["Light garden","Grow a garden of glowing flowers where I touch the canvas"],
  ["Mirror ink","Make a kaleidoscope with 12 mirrors in blue"],
  ["Star chase","Make a star catcher with 12 pink stars and a 30 second timer"],
]
type Turn = {id:string; prompt:string; agent:string; name:string}
export function Tinker({model,open,conversationId,agent,agents,changeAgent,input,setInput,busy,messages,refresh,scroll,children,jump}:Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready,setReady] = useState(false)
  const [wasMounted,setWasMounted] = useState(open)
  const [selection,setSelection] = useState("")
  const [progress,setProgress] = useState("")
  const [error,setError] = useState("")
  const [turn,setTurn] = useState<Turn>()
  const lastJump = useRef(jump)
  const field = useRef<HTMLTextAreaElement>(null)
  const mounted = open || !!turn
  if(mounted!==wasMounted){setWasMounted(mounted);setReady(false);setError("");setSelection("")}
  function post(action:string, data:Record<string,unknown>={}) {
    frame.current?.contentWindow?.postMessage({action,...data},location.origin)
  }
  useEffect(()=>{
    if(!mounted) return
    const timer = window.setTimeout(()=>{if(!ready)setError("Canvas unavailable. Reload Dock to reconnect.")},10000)
    function receive(e:MessageEvent) {
      if(e.origin!==location.origin || e.source!==frame.current?.contentWindow || e.data?.channel!=="dock-canvas") return
      const data=e.data
      if(data.event==="ready"){setReady(true);setError("");setSelection(data.selection);return}
      if(data.event==="selection"){setSelection(data.selection);return}
      if(data.event==="draft"){setInput(data.text);field.current?.focus({preventScroll:true});return}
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
        .finally(()=>{setTurn(undefined);field.current?.focus({preventScroll:true})})
    }
    window.addEventListener("message",receive)
    if(!ready)post("hello")
    return ()=>{window.clearTimeout(timer);window.removeEventListener("message",receive)}
  },[mounted,ready,turn,conversationId,setInput,refresh,scroll])
  useEffect(()=>{
    if(open){requestAnimationFrame(scroll);field.current?.focus({preventScroll:true})}
  },[open,messages,scroll])
  useEffect(()=>{
    if(ready && open && jump && lastJump.current!==jump){
      lastJump.current=jump;post("focus",{experiment:jump.id})
    }
  },[jump,open,ready])
  function send(){
    if(turn){post("stop");return}
    const prompt=input.trim()
    if(!ready || !prompt || busy || prompt.length>1400)return
    const next={prompt,id:crypto.randomUUID(),agent:agent.id,name:agent.name}
    setTurn(next);setProgress("Reading your idea…");setError("");setInput("")
    const context=messages.slice(-6).map(m=>m.role+" · "+getText(m).split("--- Attached:")[0].slice(-650)).join("\n").slice(-1350)
    post("create",{...next,context,conversationId,model})
  }
  return <div className={open?s.split:s.closed}>
    <div className={s.thread}>
      {children}
      {open && <div className={s.base}>
        {error && <p role="alert">{error}</p>}
        {turn ? <div className={s.status} role="status"><span>{turn.prompt}</span><b>{turn.name} · {progress}</b></div>
          : !selection && messages.some(m=>(m.metadata as {experiment?:string})?.experiment) && <div className={s.ideas}>{ideas.map(([label,text])=>
            <button key={label} onClick={()=>{setInput(text);field.current?.focus({preventScroll:true})}}>{label}</button>)}</div>}
        <form className={s.composer} onSubmit={e=>{e.preventDefault();send()}}>
          {selection && <button type="button" className={s.choice} disabled={!!turn} onClick={()=>post("clear")} title="Start a separate experiment">
            <Orbit size={13}/>{selection}<X size={12}/></button>}
          <textarea ref={field} rows={2} aria-label="Tinker message" value={input} disabled={!!turn}
            maxLength={1400} onChange={e=>setInput(e.target.value)}
            onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}
            placeholder={selection?"What should change?":"Ask "+agent.name+" to make something…"}/>
          <div className={s.actions}>
            <AgentPicker agents={agents} value={agent} onChange={changeAgent}/>
            <button className={s.go} aria-label={turn?"Stop waiting for build":"Send to Tinker"} disabled={!turn && (busy || !input.trim() || !ready)}>
              {turn?<Square size={13} fill="currentColor"/>:<ArrowUp size={19}/>}</button>
          </div>
        </form>
        <small>Builds saved in Dock · Layout saved on this device</small>
      </div>}
    </div>
    {mounted && <iframe ref={frame} hidden={!open} className={s.canvas} title="Tinker canvas"
      onLoad={()=>post("hello")} src={"/tinker?thread="+encodeURIComponent(conversationId)}/>}
  </div>
}
