import {randomBytes} from "node:crypto"
import {publisherStore} from "@/lib/tinker/agency-store"
import {canvasBinding,publisherContext,standaloneScope} from "@/lib/tinker/access"
import {agency,ReconnectRequired,exchange,rpc,seal,unseal,verifyIdentity,type Login} from "@/lib/tinker/agency-auth"
import {digest,pack,snapshot} from "@/lib/tinker/package"
import {readRevision} from "@/lib/tinker/runs"
import {isUuid} from "@/lib/mcp-protocol"

export const maxDuration=120
const reply=(value:object,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}})
const fail=(error:string,status=409)=>reply({error},status)
const redirect_uri=agency+"/api/v1/oauth/cli/code"
type Receipt={publishId:string;version?:string;hash:string;verifyUrl?:string;url?:string}

export async function POST(request:Request){
  if(request.headers.get("x-tinker")!=="1" || request.headers.get("origin")!==new URL(request.url).origin)
    return fail("Invalid origin",403)
  const ctx=await publisherContext()
  const key=process.env.DOCK_AGENCY_KEY, handle=process.env.DOCK_AGENCY_HANDLE
  if(!ctx || !handle || !key)return fail("Publisher unavailable",403)
  const body=await request.json().catch(()=>null)
  if(!body || typeof body.action!=="string")return fail("Invalid request",400)
  const {action,runId}=body
  if(action==="review" || action==="publish"){
    const expected=body.conversationId===null ? standaloneScope(ctx)
      : isUuid(body.conversationId) ? (await canvasBinding(ctx,body.conversationId))?.scope : null
    if(!expected || body.scope!==expected)return fail("Canvas access changed. Reload Dock.",403)
  }
  const {root,acquire,release,load,save,validate}=publisherStore(ctx,key,handle)
  if(action==="connect"){
    const verifier=randomBytes(40).toString("base64url"),state=randomBytes(24).toString("base64url")
    const query=new URLSearchParams({client_id:"aex",response_type:"code",redirect_uri,
      scope:"agent:publish agent:read offline_access",state,code_challenge_method:"S256",
      code_challenge:Buffer.from(digest(verifier),"hex").toString("base64url")})
    const result=reply({url:agency+"/api/auth/oauth2/authorize?"+query,handle})
    const challenge=seal({state,verifier,expires:Date.now()+600000},root,key).toString("base64url")
    result.headers.set("Set-Cookie","__Host-dock-agency="+challenge+"; HttpOnly; Secure; Path=/; SameSite=Strict; Max-Age=600")
    return result
  }
  if(action!=="link"&&action!=="status"&&(!isUuid(runId)||!["review","publish"].includes(action)))return fail("Invalid action",400)
  if(!await acquire())return fail("Publisher busy or unavailable. Try again shortly.")
  let stage="connecting to Agency"
  try{
    if(action==="status"){
      const login=await load<Login>("login")
      const verified=login?await validate(login):null
      return reply({connected:!!verified,handle,renewedAt:verified?.renewedAt})
    }
    if(action==="link"){
      const cookie=request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-dock-agency=([\w-]+)/)?.[1]
      if(!cookie || typeof body.code!=="string")return fail("Restart sign-in.")
      const challenge=unseal(Buffer.from(cookie,"base64url"),root,key)
      const text=body.code.trim(),split=text.lastIndexOf(".")
      if(split<1||text.slice(split+1)!==challenge.state||challenge.expires<Date.now())return fail("Code mismatch or expired. Restart sign-in.")
      const login=await exchange({grant_type:"authorization_code",code:text.slice(0,split),code_verifier:challenge.verifier,redirect_uri})
      await verifyIdentity(login,handle)
      await save("login",login)
      const result=reply({handle,connected:true})
      result.headers.set("Set-Cookie","__Host-dock-agency=; Secure; HttpOnly; Path=/; Max-Age=0")
      return result
    }

    stage="checking the saved revision"
    const revision=await readRevision(ctx.supabase,{workspaceId:ctx.workspaceId,ownerId:ctx.userId},runId)
    const {name,version,hash}=snapshot(runId,revision.html)
    if(body.hash!==hash)return fail("Reopen the saved revision before publishing.")
    const path="releases/"+runId
    let receipt=await load<Receipt>(path)
    if(receipt && receipt.hash!==hash)return fail("Release source changed.")
    if(receipt?.url){
      const previous=receipt.version ?? "0.1.1"
      if(previous===version)return reply({url:receipt.url,version})
      if(action==="review")return reply({url:receipt.url,version:previous,upgrade:version})
      if(body.upgrade!==version)return fail("Review and confirm the runtime update first.")
      receipt=null
    }
    let login=await load<Login>("login")
    if(!login||login.reconnect)return reply({connect:true,handle})
    if(action==="review")return reply({name,handle,verifyUrl:receipt?.verifyUrl})
    if(body.confirm!=="private")return fail("Confirm a private release.",400)
    stage="checking your Agency connection"
    login=await validate(login)
    if(!receipt){
      stage="packaging the scene"
      const zip=await pack(runId,revision.html)
      stage="starting a private release"
      const init=await rpc(login,"InitiatePublish",{name,version,sha256:digest(zip),sizeBytes:String(zip.length),visibility:"private",supportsVerification:true})
      if(!init.publishId || new URL(init.uploadUrl).protocol!=="https:")throw Error("Invalid upload")
      stage="uploading the package"
      const upload=await fetch(init.uploadUrl,{method:"PUT",body:new Uint8Array(zip),redirect:"error",
        signal:AbortSignal.timeout(25000),headers:{"Content-Type":"application/octet-stream"}})
      if(!upload.ok)throw Error("Upload failed")
      receipt={publishId:init.publishId,hash,version}
      if(init.verifyUrl){
        const verify=new URL(init.verifyUrl)
        if(verify.origin!==agency || !verify.pathname.startsWith("/publish/"))throw Error("Invalid approval URL")
        receipt.verifyUrl=verify.href
      }
      await save(path,receipt)
      if(receipt.verifyUrl)return reply({verifyUrl:receipt.verifyUrl})
    }
    stage="finalizing the release"
    const result=await rpc(login,"FinalizePublish",{publishId:receipt.publishId})
    if([4,3,"PUBLISH_STATUS_AWAITING_VERIFICATION","PUBLISH_STATUS_PENDING"].includes(result.status))
      return reply({pending:true,verifyUrl:receipt.verifyUrl})
    if(![1,"PUBLISH_STATUS_COMPLETE"].includes(result.status)||result.agent?.name!==name||result.agent.version!==version)
      return fail("Agency did not confirm the release. Check the agent in Agency.")
    const url=agency+"/@"+handle+"/"+name
    await save(path,{hash,publishId:receipt.publishId,url,version})
    return reply({url,version})
  }catch(err){
    if(err instanceof ReconnectRequired){
      if(action==="link")return fail("This code expired. Start over to request a new code.")
      return reply({connected:false,connect:true,expired:true,handle})
    }
    if(action==="status")return fail("Could not verify Agency. Retry the check or reconnect if your grant expired.",502)
    return fail("Could not finish "+stage+". Check Agency before retrying.",502)
  }finally{
    await release()
  }
}
