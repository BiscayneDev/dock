"use client"
import {useEffect,useRef,useState,useSyncExternalStore} from "react"
import {useRouter} from "next/navigation"
import {UsersRound,X,ArrowRight} from "lucide-react"
import {actionDocument} from "@/lib/tinker/actions"
import {composeHomeBrief,type ProjectChoice} from "@/lib/home-crew"
import {Today,type Overview} from "./Today"
import {useStation} from "@/components/assistant/Station"
import {BriefCard} from "@/components/assistant/BriefCard"
import s from "./home.module.css"

type Tracker={id:string;scope:string;tool:string;state:string;revision:number;at:string|null}
type Draft={project:string;goal:string;brief?:string}
function trackerDocument(typography:string){
  return actionDocument.replace("<head>",`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">`).replace("</head>", () => `<style>
    ${typography}
    body {font:var(--type-body)}
    h1 {font:var(--type-title);letter-spacing:-.035em}
    .eyebrow {font:var(--type-caption);letter-spacing:.075em}
    .pill,.trend small,.entry time {font-size:var(--type-label)}
    /* Only this trusted Home copy receives the quiet document header. */
    /* Allow for up to 248px of rail inside an 890px workstation. */
    @media (min-width: 642px) {
      body.home {background:#f6f5ef;color:#173638}
      .home header {background:#f6f5ef;border-color:#cdd5cf}
      .home header svg,.home #start span {display:none}
      .home header .hero {background:none;padding-block:26px}
      .home header .eyebrow {letter-spacing:.08em;color:#564d39}
      .home .panel {border-radius:8px;box-shadow:none;border-color:#dce0d7}
      .home #start {border-radius:8px;box-shadow:none}
      .home .row {box-shadow:none;border-radius:6px}
    }
  </style></head>`)
}
const subscribeMounted=()=>()=>{}
const uuid=/^[0-9a-f-]{36}$/i
async function board(input:object){
  const res=await fetch("/tinker/board",{method:"POST",headers:{"content-type":"application/json","x-tinker":"1"},body:JSON.stringify(input)})
  if(!res.ok)throw Error("Could not sync actions")
  return res.json()
}
export function Home({tracker,unavailable,typography}:{typography:string;tracker?:Tracker;unavailable?:boolean}){
  const [documentHtml]=useState(()=>trackerDocument(typography))
  const desktop=useStation()
  const [weekly,showWeekly]=useState(false)
  const [summary,update]=useState<Overview|null>()
  const frame=useRef<HTMLIFrameElement>(null)
  const current=useRef(tracker)
  const router=useRouter()
  const mounted=useSyncExternalStore(subscribeMounted,()=>true,()=>false)
  const [ready,setReady]=useState(false)
  const [choices,setChoices]=useState<ProjectChoice[]>([])
  const [draft,setDraft]=useState<Draft>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [tick,setTick]=useState(0)
  const modal=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const url=new URL(window.location.href)
    const brief=url.searchParams.get("revision")
    if(!brief||!uuid.test(brief))return
    const open = window.requestAnimationFrame(()=>{
      setDraft({project:"",goal:"",brief})
      modal.current?.showModal()
      url.searchParams.delete("revision")
      window.history.replaceState(window.history.state,"",url)
    })
    return ()=>window.cancelAnimationFrame(open)
  },[])
  const post=(action:string,fields:object={})=>frame.current?.contentWindow?.postMessage({action,...fields},"*")
  const refresh=()=>setTick(v=>v+1)
  useEffect(()=>{
    if(!ready)return
    const t=current.current
    post("home-ready",{editable:!!t,unavailable,revision:t?.revision})
    post("tracker-load",{state:t?.state||"[]"})
    let stopped=false
    async function directory(){
      if(document.hidden)return
      try{
        const res=await fetch("/api/swarm/weekly",{cache:"no-store"})
        if(!res.ok)throw Error()
        const data=await res.json()
        if(stopped)return
        setChoices(data.projects)
        post("weekly-directory",{projects:data.projects.map((p:ProjectChoice)=>({...p,updated_at:p.updated})),notice:data.github})
      }catch{if(!stopped)post("weekly-directory",{notice:"Could not load projects. Check your connection."})}
    }
    void directory()
    const timer=setInterval(directory,300000)
    return ()=>{stopped=true;clearInterval(timer)}
  },[ready,unavailable])
  useEffect(()=>{
    if(!ready)return
    let stopped=false,working=false
    async function activity(){
      if(document.hidden||working)return
      working=true
      try{
        const res=await fetch("/tinker/overview",{cache:"no-store",signal:AbortSignal.timeout(15000)})
        if(!res.ok)throw Error()
        const overview=await res.json()
        if(!Array.isArray(overview.crew)||!Array.isArray(overview.attention)) throw Error()
        if(!stopped)update(overview)
        if(!stopped)post("weekly-data",{overview,at:current.current?.at})
      }catch{if(!stopped){update(null);post("weekly-error")}}
      finally{working=false}
    }
    void activity()
    const timer=setInterval(activity,30000)
    document.addEventListener("visibilitychange",activity)
    return ()=>{stopped=true;clearInterval(timer);document.removeEventListener("visibilitychange",activity)}
  },[ready,tick])
  useEffect(()=>{
    if(!ready)return
    let saving=false,stopped=false
    const t=current.current
    async function sync(state?:string){
      if(!t||saving||(!state&&document.hidden))return
      const start=t.revision
      if(state)saving=true
      try{
        const data=await board({action:"read",scope:t.scope,conversationId:t.id,revision:state?0:start})
        if(stopped||(!state&&(t.revision!==start||saving)))return
        if(!state)post("home-connected")
        const card=data.snapshot?.items?.find((a:{id:string})=>a.id===t.tool)
        if(state){
          if(!card||data.revision!==start)throw Error()
          card.trackerState=state
          const next=await board({action:"save",scope:t.scope,conversationId:t.id,revision:start,snapshot:data.snapshot})
          t.revision=next.revision;t.state=state
          post("home-saved",{revision:t.revision})
        }else if(card&&data.revision>start){
          t.revision=data.revision;t.state=card.trackerState
          t.at=data.snapshot.automation?.tool===t.tool?data.snapshot.automation.at:null
          post("home-update",{state:t.state,at:t.at,revision:t.revision})
        }
      }catch{post(state?"home-conflict":"home-offline")}
      finally{if(state)saving=false}
    }
    function receive(e:MessageEvent){
      if(e.source!==frame.current?.contentWindow)return
      const m=e.data
      if(m?.action==="weekly-inbox")router.push("/inbox"+(uuid.test(m.decision)?"?d="+m.decision:""))
      if(m?.action==="home-tracker"&&t)router.push("/assistant?id="+t.id+"&build="+t.tool)
      if(m?.action==="home-work")router.push("/work?tab=projects&venture=all")
      if(m?.action==="tracker-save"&&typeof m.state==="string"&&m.state.length<=120000){
        if(!t||m.revision!==t.revision)post("home-conflict")
        else void sync(m.state)
      }
      if(m?.action==="home-crew"){
        setError("")
        setDraft({project:String(m.project||""),goal:String(m.goal||""),brief:uuid.test(m.brief)?m.brief:undefined})
        modal.current?.showModal()
      }
    }
    window.addEventListener("message",receive)
    const timer=setInterval(()=>void sync(),30000)
    void sync()
    return ()=>{stopped=true;clearInterval(timer);window.removeEventListener("message",receive)}
  },[ready,router])
  const selected=choices.find(p=>p.name===draft?.project) || (draft?.project?{name:draft.project}:undefined)
  const proposal=draft&&composeHomeBrief(selected,draft.goal)
  async function propose(){
    if(!draft||!proposal||busy)return
    setBusy(true);setError("")
    try{
      const res=await fetch("/api/swarm",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(proposal)})
      const data=await res.json()
      if(!res.ok||!data.brief?.id)throw Error(data.error||"Check Work for the proposal before retrying.")
      setDraft({...draft,brief:data.brief.id});refresh()
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  return <div className={s.home}>
    {desktop&&!weekly&&<Today overview={summary} weekly={()=>showWeekly(true)} review={brief=>{
      setError("")
      setDraft({project:"",goal:"",brief})
      modal.current?.showModal()
    }}/>}
    {desktop&&weekly&&<button className={s.back} onClick={()=>showWeekly(false)}>← Today</button>}
    {mounted&&<iframe style={desktop?{display:weekly?"block":"none",height:"calc(100% - 44px)"}:undefined} ref={frame} title="Dock Home" sandbox="allow-scripts" srcDoc={documentHtml} onLoad={()=>setReady(true)}/>}
    <dialog ref={modal} className={s.dialog} aria-label="Crew brief" onCancel={e=>{if(busy)e.preventDefault()}} onClose={()=>{setDraft(undefined);refresh()}}>
      <div className={s.top}><UsersRound size={20}/> Dock crew <button aria-label="Close brief" disabled={busy} onClick={()=>modal.current?.close()}><X size={18}/></button></div>
      {draft?.brief?<BriefCard key={draft.brief} briefId={draft.brief} home onChange={refresh}/>:draft&&<form onSubmit={e=>{e.preventDefault();void propose()}}>
        <h2>What should the crew do?</h2>
        <label>Project<select disabled={busy} value={draft.project} onChange={e=>setDraft({project:e.target.value,goal:""})}>
          <option value="">Across the workspace</option>
          {draft.project&&!choices.some(p=>p.name===draft.project)&&<option>{draft.project}</option>}
          {choices.map(p=><option key={p.id} value={p.name}>{p.name}</option>)}
        </select></label>
        <label>Outcome<textarea autoFocus disabled={busy} value={draft.goal} onChange={e=>setDraft({...draft,goal:e.target.value})} placeholder="Review the latest changes and recommend the next release milestone." rows={4}/></label>
        <div className={s.meta}><span>{selected?.source==="GitHub"?"Repository named in the brief":"Crew proposal"}</span><span>{draft.goal.trim().length+(draft.project?draft.project.length+3:0)} / 280</span></div>
        <p>Review the assignments and budget before approving. Preparing the brief is free.</p>
        {error&&<p role="alert">{error}</p>}
        <button className={s.submit} disabled={busy||!proposal}>{busy?"Preparing…":"Review brief"}<ArrowRight size={16}/></button>
      </form>}
    </dialog>
  </div>
}
