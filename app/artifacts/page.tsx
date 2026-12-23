import Link from "next/link"
import { notFound } from "next/navigation"
import { ArrowUpRight, Plus, ListChecks, AppWindow, Rows3, Music, Globe2 } from "lucide-react"
import { publisherContext } from "@/lib/tinker/access"
import { adminClient } from "@/lib/tenancy"
import { trackerMeta } from "@/lib/tinker/records"
import { isUuid } from "@/lib/mcp-protocol"
import s from "./library.module.css"

type Item = {id:string; kind:string; family?:string; name:string; version:number; html?:string}
export default async function Artifacts({searchParams}:{searchParams:Promise<{page?:string}>}) {
  const ctx=await publisherContext()
  if(!ctx)notFound()
  const page=Math.max(0,Math.min(10000,Number.parseInt((await searchParams).page||"0",10)||0))
  const {data,error}=await adminClient().from("tinker_boards")
    .select("conversation_id,updated_at,snapshot->items,snapshot->automation")
    .match({workspace_id:ctx.workspaceId,owner_id:ctx.userId})
    .order("updated_at",{ascending:false}).range(page*12,page*12+12)
  if(error)throw new Error("Could not load saved artifacts")
  const tools=(data??[]).slice(0,12).flatMap(board=>{
    const latest=new Map<string,Item>()
    for(const item of (board.items as Item[]??[])){
      if(item.kind==="note"||!isUuid(item.id))continue
      latest.set(typeof item.family==="string"?item.family:item.id,item)
    }
    return [...latest.values()].reverse().map(item=>{
      const tracker=item.kind==="html" && item.html?.includes(trackerMeta)
      const live=tracker && (board.automation as {tool?:string}|null)?.tool===item.id
      const Icon=tracker?ListChecks:item.kind==="table"?Rows3:item.kind==="orbit"?Globe2:["beat","radio"].includes(item.kind)?Music:AppWindow
      return <Link key={board.conversation_id+item.id} className={s.row} href={"/assistant?id="+board.conversation_id+"&build="+item.id}>
        <span className={s.icon} data-live={!!live}><Icon size={22}/></span>
        <span className={s.name}><strong>{item.name}</strong>
          <small>{live?"GitHub sync on":tracker?"Action tracker":item.kind==="html"?"App":"Interactive"} · v{item.version}</small>
        </span>
        <time dateTime={board.updated_at}>{new Date(board.updated_at).toLocaleDateString("en-US",{month:"short",day:"numeric"})}</time>
        <ArrowUpRight size={16}/>
      </Link>
    })
  })
  return <main className={s.library}>
    <div className={s.head}><h1>Tinker</h1><Link href="/assistant?create=artifact"><Plus size={16}/>New artifact</Link></div>
    <h2>Saved artifacts</h2>
    {tools.length?tools:<p>Describe a tool to Chief to create your first artifact.</p>}
    <div className={s.pages}>{page>0&&<Link href={"/artifacts?page="+(page-1)}>← Newer</Link>}{data&&data.length>12&&<Link href={"/artifacts?page="+(page+1)}>Older →</Link>}</div>
  </main>
}
