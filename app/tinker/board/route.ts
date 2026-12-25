import {adminClient} from "@/lib/tenancy"
import {canvasBinding,publisherContext} from "@/lib/tinker/access"
import {maxBoardBytes,validBoard} from "@/lib/tinker/board"
import {isUuid} from "@/lib/mcp-protocol"

const json=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}})
export async function POST(request:Request){
  if(request.headers.get("x-tinker")!=="1" || request.headers.get("origin")!==new URL(request.url).origin)
    return json({},403)
  if(Number(request.headers.get("content-length"))>maxBoardBytes)return json({},413)
  const raw=await request.text()
  if(Buffer.byteLength(raw)>maxBoardBytes)return json({},413)
  let input
  try{input=JSON.parse(raw)}catch{return json({},400)}
  if(!isUuid(input?.conversationId)||!Number.isSafeInteger(input.revision)||input.revision<0)return json({},400)
  const ctx=await publisherContext()
  if(!ctx)return json({},403)
  const {conversationId,revision,snapshot}=input
  const binding=await canvasBinding(ctx,conversationId)
  if(!binding || input.scope!==binding.scope)return json({},403)
  const scoped=(value:object)=>json({...value,scope:binding.scope})
  const db=adminClient()
  const scope={workspace_id:ctx.workspaceId,owner_id:ctx.userId,conversation_id:conversationId}
  if(input.action==="read"){
    // Keep idle polling cheap even for boards containing several HTML builds.
    // Conversation IDs are unique across owners. An older owner's board
    // blocks reuse of this slot. Never present it as an empty editable board.
    const head=await db.from("tinker_boards").select("revision,owner_id")
      .match({workspace_id:ctx.workspaceId,conversation_id:conversationId}).maybeSingle()
    if(head.error)return json({},503)
    if(!head.data)return scoped({revision:0})
    if(head.data.owner_id!==ctx.userId)return json({},403)
    if(head.data.revision===revision)return scoped({revision})
    const {data,error}=await db.from("tinker_boards").select("revision,snapshot").match(scope).single()
    return error||!data?json({},503):scoped(data)
  }
  if(input.action!=="save"||!validBoard(snapshot))return json({},400)
  // Only a signed-in owner's explicit sync action can activate automation.
  delete snapshot.automation
  if(revision>0){
    const previous=await db.from("tinker_boards").select("snapshot->automation").match({...scope,revision}).maybeSingle()
    if(previous.error)return json({},503)
    const link=previous.data?.automation as {tool:string}|null
    if(link && snapshot.items.some((c:{id:string;crewRead?:boolean})=>c.id===link.tool&&c.crewRead===true))snapshot.automation=link
  }
  // Compare and swap. Concurrent initial inserts collide on the conversation key.
  const row={revision:revision+1,snapshot,updated_at:new Date().toISOString()}
  const write=revision===0?db.from("tinker_boards").insert({...scope,...row}):
    db.from("tinker_boards").update(row).match({...scope,revision})
  const {data,error}=await write.select("revision").maybeSingle()
  if(error && error.code!=="23505")return json({},503)
  if(data)return scoped(data)
  if(error?.code==="23505"){
    const own=await db.from("tinker_boards").select("revision").match(scope).maybeSingle()
    if(own.error)return json({},503)
    if(!own.data)return json({},403)
  }
  return json({},409)
}
