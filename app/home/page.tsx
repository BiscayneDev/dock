import {redirect} from "next/navigation"
import {canvasBinding,publisherContext} from "@/lib/tinker/access"
import {adminClient} from "@/lib/tenancy"
import {key} from "@/lib/tinker/stable-id"
import { embeddedTypography } from "@/lib/embedded-typography"
import {Home} from "./Home"

export const dynamic="force-dynamic"
export const metadata={title:"Home · Dock"}

export default async function HomePage(){
  const ctx=await publisherContext()
  if(!ctx)redirect("/work")
  const typography = await embeddedTypography()
  // The generated tracker is the first item. Scheduled updates to an older board
  // must not make it the newest review. Never render saved HTML as the home page.
  const {data,error}=await adminClient().from("tinker_boards")
    .select("conversation_id,revision,first:snapshot->items->0,automation:snapshot->automation,conversations!inner(created_at)")
    .match({workspace_id:ctx.workspaceId,owner_id:ctx.userId})
    .not("snapshot->items->0->>sourceReview","is",null)
    .order("conversations(created_at)",{ascending:false}).limit(8)
  for(const board of data??[]){
    const id=board.conversation_id
    const first=board.first as {id:string;sourceReview:string;trackerState:string}
    if(!first||first.id!==key(id+"/card")||key([ctx.workspaceId,ctx.userId,first.sourceReview,"actions"].join("/"))!==id)continue
    const binding=await canvasBinding(ctx,id)
    if(!binding)continue
    const sync=board.automation as {tool:string;at:string}|null
    return <Home typography={typography} key={binding.scope} tracker={{id,scope:binding.scope,tool:first.id,state:first.trackerState,revision:board.revision,at:sync?.tool===first.id?sync.at:null}}/>
  }
  return <Home typography={typography} unavailable={!!error}/>
}
