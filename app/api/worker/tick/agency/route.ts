import {authorized} from "@/lib/cron-auth"
import {adminClient} from "@/lib/tenancy"
import {publisherStore} from "@/lib/tinker/agency-store"
import {ReconnectRequired,type Login} from "@/lib/tinker/agency-auth"

export const maxDuration=90
export async function GET(request:Request){
  if(authorized(request)!==true)return new Response(null,{status:401})
  const workspaceId=process.env.DOCK_TINKER_WORKSPACE
  const key=process.env.DOCK_AGENCY_KEY,handle=process.env.DOCK_AGENCY_HANDLE
  if(!workspaceId||!key||!handle||process.env.DOCK_TINKER_QUEUE!=="1")return new Response(null,{status:204})
  const {data,error}=await adminClient().from("workspaces").select("owner_id").eq("id",workspaceId).single()
  if(error||!data?.owner_id)return new Response(null,{status:503})
  const store=publisherStore({workspaceId,userId:data.owner_id},key,handle)
  if(!await store.acquire())return new Response(null,{status:409})
  try{
    const login=await store.load<Login>("login")
    if(!login)return new Response(null,{status:204})
    if(login.reconnect)return Response.json({state:"reconnect"})
    const verified=await store.validate(login,true)
    return Response.json({state:"connected",renewedAt:verified.renewedAt})
  }catch(err){
    if(err instanceof ReconnectRequired)return Response.json({state:"reconnect"})
    return new Response(null,{status:502})
  }finally{await store.release()}
}
