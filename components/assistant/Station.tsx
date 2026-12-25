"use client"

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ArrowUpRight, BookOpen, Check, Clipboard, Download, FilePenLine, FolderOpen, Route, X } from "lucide-react"
import { ChromeIcon, ChromeLabel } from "../WorkspaceChrome"
import { Prose } from "./Prose"
import type { ProjectOption } from "./shared"
import s from "./Station.module.css"

const desktop = (width: number) => window.matchMedia(`(min-width: ${width}px)`)
function subscribe(width:number, change:()=>void) {
  const query = desktop(width)
  query.addEventListener("change",change)
  return ()=>query.removeEventListener("change",change)
}
const wide = subscribe.bind(null, 1100)
const compact = subscribe.bind(null, 890)
export function useStation(width: 890 | 1100 = 1100) {
  return useSyncExternalStore(width === 890 ? compact : wide, ()=>desktop(width).matches, ()=>false)
}

export function HistorySlot({children}:{children:ReactNode}) {
  const wide = useStation()
  const host = wide && document.getElementById("station-history")
  return host ? createPortal(children,host) : null
}

export function Directory({projects,goal,select}:{projects:ProjectOption[];goal?:string;select:(id:string)=>void}) {
  return <aside className={s.directory}>
    <div className={s.label}><BookOpen size={15}/>Company direction</div>
    <h2>{goal || "No company goal set"}</h2>
    <div className={s.label}>Projects</div>
    {projects.map(p=><div className={s.entry} key={p.id}>
      <button type="button" onClick={()=>select(p.id)} title="Start a conversation in this project">
        <FolderOpen size={17}/><span>{p.name}{p.goal && <small>{p.goal}</small>}</span>
      </button>
      <a href={work(p.id)} title={`Open ${p.name} in Work`}><ArrowUpRight size={16}/></a>
    </div>)}
    <a className={s.jump} href="/work?tab=projects">All projects <ArrowUpRight size={15}/></a>
  </aside>
}

const work=(id:string)=>"/work?tab=projects&venture="+encodeURIComponent(id)
export type Sheet = {source:string;text:string;reading?:boolean;sourceId?:string;key?:string;revision?:string;status?:"saved"|"failed"|"conflict"|"restored"}
export function Station({compact,project,goal,sheet,update,activity,propose,busy,answers}:{
  compact?:boolean;project?:ProjectOption;goal?:string;sheet:Sheet|null;update:(sheet:Sheet|null)=>void
  activity:ReactNode;propose?:(text:string)=>void;busy:boolean
  answers:{title:string;open:()=>void}[]
}) {
  const [hidden,hide] = useState(false)
  const [copy,label] = useState("Copy")
  const [preview,setPreview] = useState(false)
  const editor=useRef<HTMLTextAreaElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    editor.current?.focus()
    return () => el.close()
  }, [compact])
  const expanded = !!sheet || !hidden
  const editing = sheet && !sheet.reading
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(e.defaultPrevented || e.isComposing || !(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase()!=="e")return
      e.preventDefault()
      if(sheet) update({...sheet,reading:!sheet.reading})
      else hide(v=>!v)
    }
    window.addEventListener("keydown",shortcut)
    return ()=>window.removeEventListener("keydown",shortcut)
  },[sheet,update])
  useEffect(()=>{editor.current?.focus()},[sheet?.source,sheet?.reading])
  useEffect(()=>{
    if(!sheet || sheet.source===sheet.text || sheet.status==="saved" || sheet.status==="restored")return
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
    window.addEventListener("beforeunload",warn)
    return ()=>window.removeEventListener("beforeunload",warn)
  },[sheet])
  const name=project?.name || "Conversation"
  function close(){
    if(sheet && sheet.status!=="saved" && sheet.status!=="restored" && sheet.text!==sheet.source && !window.confirm("Discard your changes to this draft?"))return
    hide(false)
    update(null)
  }
  const panel = <aside data-ws-panel className={s.station} aria-label="Work surface" data-folded={!expanded}>
    <header>
      <button title={sheet?"Close draft":"Toggle work surface (⌘/Ctrl Shift E)"} aria-label={sheet?"Close draft":"Toggle work surface"} onClick={()=>sheet?close():hide(!hidden)}>
        {sheet?<X size={17}/>:<ChromeIcon name="panel"/>}
      </button>
      {expanded && <>{sheet?compact?"Working draft":<button className={s.mode} onClick={()=>update({...sheet,reading:!sheet.reading})}>{editing?"Show activity":"Return to draft"}</button>:"Project & activity"}
        {project && <a href={work(project.id)}>Work <ArrowUpRight size={14}/></a>}</>}
    </header>
    <div hidden={!expanded || !!editing} className="ws-scroll">
      <div data-ws-context className={s.context}>
        <div data-ws-label className={s.label}>{project?<ChromeLabel name="project"/>:<><FolderOpen size={15}/> No project selected</>}</div>
        <h2>{name}</h2>
        {(project?.goal||goal) && <p>{project?.goal||goal}</p>}
      </div>
      <div className={s.activity}>{activity}</div>
      {!!answers.length && <div className="ws-sources">
        <div data-ws-label className={s.label}><ChromeLabel name="answers"/></div>
        {answers.map(({title,open},i)=><button disabled={busy} key={i} onClick={open}><span>{title}</span><ChromeIcon name="open"/></button>)}
      </div>}
    </div>
    {editing && <div className={s.editor}>
      <div className={s.label}><FilePenLine size={15}/>{name}</div>
      <div className={s.tools}><h2>Working draft</h2>
        <button onClick={()=>setPreview(!preview)}>{preview?"Edit":"Preview"}</button></div>
      {preview?<div className={s.preview}><Prose text={sheet.text}/></div>:
      <textarea aria-label="Working draft" ref={editor} value={sheet.text} onChange={e=>update({...sheet,text:e.target.value})}/>}
      <small role="status">
        {sheet.status==="restored"?"Restored from this device":sheet.status==="saved"?"Saved on this device":
          sheet.status==="conflict"?"Another tab has newer edits. This copy is unsaved.":
          sheet.status==="failed"?"Not saved on this device. Download to keep edits.":"Working copy · Original unchanged"}
        {sheet.text!==sheet.source && <button type="button" className="underline" onClick={()=>{
          if(window.confirm("Discard your edits and restore the original answer?")){
            setPreview(false)
            update({...sheet,text:sheet.source})
          }
        }}>Discard edits</button>}
      </small>
      <footer>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(sheet.text);label("Copied")}catch{label("Copy failed")}setTimeout(()=>label("Copy"),1800)}}>
          {copy==="Copied"?<Check size={15}/>:<Clipboard size={15}/>}{copy}
        </button>
        <button title="Download Markdown" onClick={()=>{
          const a=document.createElement("a")
          a.href=URL.createObjectURL(new Blob([sheet.text],{type:"text/markdown"}))
          a.download="dock-draft.md"
          a.click()
          setTimeout(()=>URL.revokeObjectURL(a.href),1000)
        }}><Download size={15}/>Download .md</button>
        {propose && <button disabled={busy||!sheet.text.trim()} onClick={()=>{propose(sheet.text);update({...sheet,reading:true})}}><Route size={15}/>Propose task</button>}
      </footer>
    </div>}
  </aside>
  return compact ? <dialog ref={dialog} aria-label="Edit working draft" className={s.compact}
    onCancel={e=>{e.preventDefault();close()}}>{panel}</dialog> : panel
}
