import { createHmac, randomUUID } from "node:crypto"
import { authorized } from "@/lib/cron-auth"
import { adminClient } from "@/lib/tenancy"
import { ownsSourceIndex } from "@/lib/source-recall"
import { resolveWorkspaceGithubRuntimeConfig } from "@/lib/github-connect-server"

export const dynamic = "force-dynamic"
export const maxDuration = 800

type Target = {workspace_id:string; owner_id:string; repo_id:number; repo:string; lease_until:string|null}

export async function GET(request: Request) {
  if (authorized(request)!==true) return new Response(null,{status:401})
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) return new Response(null,{status:503})
  const db = adminClient()
  const targets = () => db.from("beacon_targets")
  const {data,error} = await targets().select("workspace_id,owner_id,repo_id,repo,lease_until")
    .order("checked_at",{ascending:true,nullsFirst:true}).limit(100)
  if(error) return new Response(null,{status:503})
  const result = {checked:0, unchanged:0, empty:0, indexed:0, failed:0, pending:0}
  const deadline = Date.now()+760000
  const tokens = new Map<string,Promise<string|null>>()
  async function connection(workspaceId:string, ownerId:string) {
    if(!await ownsSourceIndex(db,workspaceId,ownerId)) return null
    const config = await resolveWorkspaceGithubRuntimeConfig(db,{workspaceId,ownerId,isOwnerHint:false})
    return config.token
  }
  const jobs: Array<()=>Promise<void>> = []
  async function check(t:Target) {
    if(t.lease_until && Date.parse(t.lease_until)>Date.now()) return
    const scope = {workspace_id:t.workspace_id,repo_id:t.repo_id,owner_id:t.owner_id}
    const k = t.workspace_id+"/"+t.owner_id
    const checked_at = new Date().toISOString()
    const key = randomUUID()
    const claim = await targets().update({lease:key,lease_until:new Date(Date.now()+850000).toISOString()})
      .match(scope).or("lease_until.is.null,lease_until.lt."+checked_at).select("repo_id").maybeSingle()
    if (!claim.data) return
    async function finish(status:string,head?:string) {
      await targets().update({status,head,checked_at,lease:null,lease_until:null}).match(scope).eq("lease",key)
    }
    try {
      if (!tokens.has(k)) tokens.set(k,connection(t.workspace_id,t.owner_id))
      const token = await tokens.get(k)
      if (!token || !/^[\w-]+\/[\w.-]+$/.test(t.repo)) throw Error()
      const gh = (path:string,accept:string)=>fetch("https://api.github.com/repos/"+t.repo+path,{
        headers:{Authorization:"Bearer "+token,Accept:accept},cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(15000)
      })
      const head = await gh("/commits/HEAD","application/vnd.github.sha")
      result.checked++
      if(head.status===409){result.empty++;return await finish("empty")}
      if(!head.ok) throw Error()
      const sha = (await head.text()).trim()
      if (!/^[a-f0-9]{40}$/.test(sha)) throw Error()
      const last = await db.from("beacon_repos").select("sha").eq("workspace_id",t.workspace_id).eq("repo_id",t.repo_id).maybeSingle()
      if(last.error) throw Error()
      if(last.data?.sha===sha){result.unchanged++;return await finish("ready",sha)}
      const updated = await targets().update({checked_at,head:sha,status:"running"}).match(scope).eq("lease",key).select("repo_id").single()
      if(updated.error) throw Error()
      jobs.push(async()=>{
        if(Date.now()>deadline-30000){result.pending++;return finish("pending",sha)}
        try {
          // A single pinned archive URL is the only GitHub capability sent to the parser.
          const response = await gh("/tarball/"+sha,"application/vnd.github+json")
          const archive = response.headers.get("location")
          if(!archive || new URL(archive).origin!=="https://codeload.github.com") throw Error()
          const body = JSON.stringify({archive,sha,version:key,workspace:t.workspace_id,repo_id:t.repo_id,issued:Math.floor(Date.now()/1000)})
          const signature = createHmac("sha256",process.env.CRON_SECRET!).update("beacon-v1:"+body).digest("hex")
          const parsed = await fetch("https://"+host+"/api/beacon_graphify",{method:"POST",body,redirect:"error",
            headers:{"Content-Type":"application/json","X-Beacon-Signature":signature},signal:AbortSignal.timeout(deadline-Date.now())})
          if(!parsed.ok || await parsed.text()!=="ok") throw Error()
          result.indexed++
        } catch { result.failed++; await finish("failed",sha) }
      })
    } catch { result.failed++; await finish("failed") }
  }
  const queue = [...data]
  await Promise.all(Array.from({length:5},async()=>{
    while(queue.length && Date.now()<deadline-30000) await check(queue.shift()!)
  }))
  await Promise.all(Array.from({length:2},async()=>{while(jobs.length)await jobs.shift()!()}))
  return Response.json(result,{status:result.failed?502:200})
}
