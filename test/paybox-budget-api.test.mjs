// Local session and database doubles. Exercise the actual SDK decoder, credential list,
// encrypted workspace CAS and session RPC wrappers without a signing request.
import { registerHooks } from "node:module"
import { beforeEach, test } from "node:test"
import assert from "node:assert/strict"
import { Keypair } from "@solana/web3.js"
import { deriveIntegrationSealKey, sealWorkspaceSecret } from "../lib/oauth-pkce.ts"
import { inferenceScope } from "../lib/payment-egress-pure.ts"

process.env.DOCK_INTEGRATIONS_ENC_KEY = "synthetic-only-test-sealing-key-1234"
process.env.PAYBOX_BASE_URL = "https://paybox.invalid"
const wallet = Keypair.generate().publicKey.toBase58()
const pair = Keypair.generate()
const token = p => "pbxk1." + Buffer.from(JSON.stringify({
  p, s:Buffer.from(pair.secretKey.slice(0,32)).toString("hex"),
})).toString("base64url")
const signingKey = token(pair.publicKey.toBuffer().toString("hex"))
const origin = "https://dock.invalid"
const approval = { connectionId:"connection", agentKey:"chief", calls:10, days:7, signingKey }
const req = (body=approval, source=origin) => new Request(origin + "/api/paybox/budget", {
  method:"POST", headers:{origin:source, "content-type":"application/json"}, body:JSON.stringify(body),
})

let ctx, owner, row, mode, raced, grant, writes, requests
const admin = {
  from(table) {
    const record = table === "workspaces" ? owner : row
    let matches = !!record, patch
    return {
      select(){ return this }, update(values){ patch = values; return this },
      eq(k,v){ matches &&= record[k] === v; return this }, is(k,v){ return this.eq(k,v) },
      maybeSingle(){
        if (patch && raced) matches = false
        if (patch && matches) Object.assign(record, patch)
        return {data:matches ? {...record} : null}
      },
    }
  },
}
const session = {
  rpc(name, args){
    if (name === "read_paybox_budget") return { data:grant }
    writes.push({name,args})
    return {data:true}
  },
}
globalThis.fetch = async url => {
  requests.push(String(url))
  if (!String(url).startsWith("https://paybox.invalid/")) throw Error("unmocked")
  return Response.json([{
    credential:{ id:"cred",name:"Fixture",disabled_at:null,credential_type:"wallet",
      metadata:{chains:["solana:mainnet-beta"],address:wallet} },
    grant:{credential_id:"cred",approval_mode:mode},
  }])
}
globalThis.fixture = { ctx:()=>ctx, admin }
const mocks = new Map([
  ["assistant-store", "export const assistantContext=globalThis.fixture.ctx"],
  ["tenancy", "export const adminClient=()=>globalThis.fixture.admin"],
  ["briefs-store", "export const loadRoster=()=>[{key:'chief',displayName:'Ada'}]"],
].map(([name,source])=>[new URL("../lib/"+name+".ts",import.meta.url).href,source]))
const hook = registerHooks({load(url,context,next){
  return mocks.has(url) ? {format:"module",source:mocks.get(url),shortCircuit:true} : next(url,context)
}})
const {GET,POST,DELETE} = await import("../app/api/paybox/budget/route.ts")
hook.deregister()

beforeEach(()=>{
  ctx = {workspaceId:"team",userId:"owner",role:"owner",supabase:session}
  owner = {id:"team",owner_id:"owner"}
  const oauth = {accessToken:"not-a-token",resource:"https://paybox.invalid/mcp"}
  row = {id:"connection",workspace_id:"team",owner_id:"owner",wallet_credential_id:"cred",
    wallet_address:wallet,network:"mainnet",updated_at:"v1",revoked_at:null,
    encrypted_oauth:sealWorkspaceSecret("pbxv1",JSON.stringify({oauth}),deriveIntegrationSealKey("paybox"),"team")}
  grant=null
  mode="autonomous"
  raced=false
  writes=[]
  requests=[]
})

test("Only a current owner can read and write, and writes require same origin",async()=>{
  assert.equal((await POST(req(approval,"https://other.invalid"))).status,403)
  assert.equal((await DELETE(new Request(origin))).status,403)
  ctx.role="member"
  ctx.isOwner=true
  assert.equal((await GET()).status,403)
  ctx.role="owner"
  owner.owner_id="other"
  assert.equal((await POST(req())).status,403)
  assert.equal((await DELETE(req())).status,403)
  assert.deepEqual(writes,[])
  assert.deepEqual(requests,[])
})

test("Approval binds server terms and exposes neither oauth nor key",async()=>{
  const before=Date.now()
  assert.deepEqual(await (await POST(req())).json(),{ok:true})
  assert.equal(requests.length,1)
  assert.equal(writes.length,1)
  const {p_expires,...args}=writes[0].args
  assert.equal(writes[0].name,"authorize_paybox_budget")
  assert.deepEqual(args,{p_workspace:"team",p_agent:"chief",p_scope:inferenceScope,p_network:"mainnet",
    p_connection:"connection",p_wallet:wallet,p_cap:"10000",p_per_call:"1000"})
  assert.ok(Date.parse(p_expires)-7*86400000>=before && Date.parse(p_expires)-7*86400000<=Date.now())
  const res = await GET()
  assert.match(res.headers.get("cache-control"),/no-store/)
  assert.deepEqual(await res.json(),{agents:[{key:"chief",name:"Ada"}],grant:null,connectionId:"connection",walletAddress:wallet,signerReady:true})
  assert.equal((await POST(req({...approval,signingKey:undefined}))).status,200)
})

test("Invalid scope, key, limits, provider grant and stale wallet cannot approve",async()=>{
  const initial=row.encrypted_oauth
  for(const patch of [{agentKey:"unknown"},{calls:0},{calls:1001},{calls:0.5},{days:14},{scopeHash:"override"},
    {signingKey:undefined},{signingKey:"pbxk1.invalid"},{signingKey:token("ab".repeat(32))}])
    assert.equal((await POST(req({...approval,...patch}))).status,400)
  assert.equal((await POST(req({...approval,connectionId:"other"}))).status,409)
  assert.deepEqual(requests,[])
  mode="always_approve"
  assert.equal((await POST(req())).status,409)
  mode="autonomous"
  raced=true
  assert.equal((await POST(req())).status,409)
  assert.equal(row.encrypted_oauth,initial)
  assert.deepEqual(writes,[])
})

test("Disconnected owners can revoke inactive grants without any SDK call",async()=>{
  row=null
  grant={active:false}
  assert.deepEqual((await (await GET()).json()).grant,grant)
  assert.deepEqual(await (await DELETE(req())).json(),{ok:true})
  assert.deepEqual(writes,[{name:"revoke_paybox_budget",args:{p_workspace:"team"}}])
  assert.deepEqual(requests,[])
})
