"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowUpRight, ChevronRight, CircleCheck, CircleDashed, CirclePause, FileText, FolderOpen, MessageSquare, OctagonAlert, ShieldCheck, Waves } from "lucide-react"
import { relativeTime, type ConversationSummary, type ProjectOption } from "@/components/assistant/shared"
import { readDeepLinkId } from "@/lib/dock-deep-links"
import s from "./Today.module.css"

export type Overview = {
  attention:{title:string;label:string;id?:string;brief?:string}[]
  crew:{name:string;task:string;at:string;status:string;brief?:string}[]
  partial?:boolean
  crewPartial?:boolean
}

const statuses:Record<string,string>={queued:"Queued",leased:"Assigned",running:"Running",awaiting_approval:"Awaiting approval",succeeded:"Completed",failed:"Failed",cancelled:"Cancelled"}
function destination(brief?:string,id?:string){
  return readDeepLinkId(brief)?"/work?brief="+brief:readDeepLinkId(id)?"/inbox?d="+id:"/inbox"
}

export function Today({overview,weekly,review}:{overview?:Overview|null;weekly:()=>void;review:(id:string)=>void}){
  const [workspace,setWorkspace]=useState<{mainGoal?:string;projects:ProjectOption[]}|null>()
  const [history,setHistory]=useState<ConversationSummary[]|null>()
  const [filter,narrow]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    async function get(url:string){
      const res=await fetch(url,{cache:"no-store",signal:controller.signal})
      if(!res.ok)throw Error()
      return res.json()
    }
    get("/api/workspace").then(data=>setWorkspace(Array.isArray(data?.projects)?data:null)).catch(()=>setWorkspace(null))
    get("/api/conversations").then(data=>setHistory(Array.isArray(data)?data:null)).catch(()=>setHistory(null))
    return ()=>controller.abort()
  },[])
  const rows=overview?.crew.filter(r=>!filter||["queued","running","leased","awaiting_approval"].includes(r.status))
  return <section className={s.today} aria-label="Company overview">
    <header><Waves size={20}/> Home <button onClick={weekly}>Weekly tracker <ChevronRight size={15}/></button></header>
    <div className={s.body}>
      <div className={s.feed}>
        <div className={s.row}><h1>Today</h1><Link href="/assistant" className={s.ask}><MessageSquare size={16}/> Ask Chief</Link></div>
        <h2>For your review</h2>
        {overview===null && <p role="alert">Activity unavailable. <Link href="/inbox">Check Inbox</Link></p>}
        {overview===undefined && <p role="status">Checking for decisions…</p>}
        {overview?.partial && <p role="alert">Some requests couldn’t load. <Link href="/inbox">Check Inbox</Link></p>}
        {overview && !overview.partial && !overview.attention.length && <p>No pending requests.</p>}
        {overview?.attention.map((a,i)=>{
          const content=<><span className={s.seal}>{a.brief?<FileText size={18}/>:<ShieldCheck size={19}/>}</span><span>{a.title}<small>{a.label}</small></span><ChevronRight size={16}/></>
          return a.brief && readDeepLinkId(a.brief)
            ? <button className={s.issue} key={i} onClick={()=>review(a.brief!)}>{content}</button>
            : <Link className={s.issue} key={i} href={destination(undefined,a.id)}>{content}</Link>
        })}
        <div className={s.row}><h2>Agent activity</h2>
          <button aria-pressed={filter} onClick={()=>narrow(!filter)}>{filter?"Show all":"In progress only"}</button>
        </div>
        {overview?.crewPartial && <p role="alert">Some runs couldn’t load.</p>}
        {rows && !rows.length && !overview?.crewPartial && <p>{filter?"No active runs.":"No recent runs."}</p>}
        {rows?.map((r,i)=>{
          const Icon=r.status==="succeeded"?CircleCheck:r.status==="failed"?OctagonAlert:r.status==="awaiting_approval"?CirclePause:CircleDashed
          const content=<>
            <span className={s.agent}>{r.name.slice(0,1)}</span>
            <span>{r.task}<small>{r.name}　·　{relativeTime(r.at)}</small></span>
            <span data-state={r.status}><Icon size={14}/>{statuses[r.status]??"Unknown"}</span>
          </>
          return readDeepLinkId(r.brief)
            ? <button key={i} className={s.run} onClick={()=>review(r.brief!)}>{content}</button>
            : <Link key={i} className={s.run} href={r.status==="awaiting_approval"?"/inbox":"/work"}>{content}</Link>
        })}
      </div>
      <aside>
        <div className={s.caption}>Company direction</div>
        <h3>{workspace===null?"Workspace unavailable":workspace?.mainGoal || (workspace?"No goal set":"Loading…")}</h3>
        <div className={s.caption}>Continue with Chief</div>
        {history===null && <p>Conversations unavailable</p>}
        {history?.slice(0,4).map(c=><Link key={c.id} href={"/assistant?id="+encodeURIComponent(c.id)}>
          <span>{c.title}<small>{c.projectName || "No project"}　·　{relativeTime(c.updatedAt)}</small></span><ArrowUpRight size={15}/>
        </Link>)}
        {history?.length===0 && <Link href="/assistant">Start a conversation</Link>}
        <div className={s.caption}>Projects</div>
        {workspace?.projects.map(p=><Link key={p.id} href={"/work?tab=projects&venture="+encodeURIComponent(p.id)}><FolderOpen size={16}/>{p.name}<ArrowUpRight size={15}/></Link>)}
        <Link href="/work?tab=projects">All projects <ArrowUpRight size={15}/></Link>
      </aside>
    </div>
  </section>
}
