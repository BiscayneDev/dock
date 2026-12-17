import test from "node:test"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { NextRequest } from "next/server.js"
import { Keypair } from "@solana/web3.js"

// Use real route handlers and PKCE encryption. Replace sessions, DB and all network I/O.
const origin = "https://dock.invalid"
const issuer = "https://paybox.invalid"
process.env.PAYBOX_BASE_URL = issuer
process.env.PAYBOX_NETWORK = "devnet"
process.env.DOCK_INTEGRATIONS_ENC_KEY = "offline-test-seal-only"
const owner = {workspaceId:"w1",userId:"u1",supabase:{rpc:async(name,params)=>{
  assert.equal(name,"revoke_paybox_budget")
  assert.equal(params.p_workspace,"w1")
  log.push("revoke")
  return {data:true}
}}}
const log = []
let failWrite = false
globalThis.fakeOwner = owner
globalThis.fakeAdmin = {from(table){
  assert.equal(table,"workspace_paybox_connections")
  return {
    select(){return this}, eq(){return this}, is(){return this},
    maybeSingle:async()=>({data:null}),
    update(){log.push("disconnect"); return this},
    insert(row){
      assert.equal(row.owner_id,"u1")
      assert.equal(row.workspace_id,"w1")
      assert.equal(row.wallet_credential_id,"automatic")
      assert.match(row.encrypted_oauth,/^pbxv1\./)
      log.push("connect")
      return {error:failWrite ? {message:"sensitive"} : null}
    },
  }
}}
registerHooks({
  resolve(name,ctx,next) {
    if (name === "next/server") return next("next/server.js",ctx)
    if (name === "@/lib/tenancy" || name === "@/lib/paybox-owner") {
      return {url:"data:text/javascript,export const adminClient=()=>globalThis.fakeAdmin,payboxOwner=()=>globalThis.fakeOwner",shortCircuit:true}
    }
    if (name.startsWith("@/")) return next(new URL("../"+name.slice(2)+".ts",import.meta.url).href,ctx)
    return next(name,ctx)
  }
})
const {GET:start} = await import("../app/api/paybox/connect/route.ts")
const {GET:callback} = await import("../app/api/paybox/connect/callback/route.ts")
const {GET:status} = await import("../app/api/paybox/status/route.ts")
const {POST:disconnect} = await import("../app/api/paybox/disconnect/route.ts")
const address = Keypair.generate().publicKey.toBase58()
globalThis.fetch = async url => {
  const path = new URL(url).pathname
  assert.equal(new URL(url).origin,issuer)
  if(path==="/.well-known/oauth-authorization-server") return Response.json({
    authorization_endpoint:issuer+"/authorize",registration_endpoint:issuer+"/register",token_endpoint:issuer+"/token",
  })
  if(path==="/register") return Response.json({client_id:"fixture-client"})
  if(path==="/token") {
    log.push("exchange")
    return Response.json({access_token:"fixture-oauth"})
  }
  if(path==="/agent/grants") return Response.json(["interactive","automatic"].map(id=>({
    credential:{id,name:id,credential_type:"wallet",disabled_at:null,metadata:{address,chains:["solana:devnet"]}},
    grant:{credential_id:id,approval_mode:id==="automatic"?"autonomous":"always_approve"},
  })))
  throw Error("unexpected fetch")
}

async function begin() {
  globalThis.fakeOwner = owner
  log.length = 0
  const response = await start(new NextRequest(origin+"/api/paybox/connect"))
  const cookie = response.headers.get("set-cookie")
  assert.match(cookie,/HttpOnly/i)
  const state = new URL(response.headers.get("location")).searchParams.get("state")
  return (base=origin,token=state)=>new NextRequest(base+"/api/paybox/connect/callback?code=sample&state="+token,{
    headers:{cookie:cookie.split(";")[0]},
  })
}

test("sealed callback rejects state, workspace, owner and origin changes before token exchange",async()=>{
  const request = await begin()
  for (const context of [null,{...owner,userId:"u2"},{...owner,workspaceId:"w2"}]) {
    globalThis.fakeOwner=context
    assert.match((await callback(request())).headers.get("location"),/paybox=error/)
  }
  globalThis.fakeOwner=owner
  for(const invalid of [request("https://other.invalid"),request(origin,"wrong")])
    assert.match((await callback(invalid)).headers.get("location"),/paybox=error/)
  assert.deepEqual(log,[])
})

test("valid reconnect selects an autonomous wallet and revokes the previous budget before replacement",async()=>{
  for(const failure of [true,false]){
    failWrite=failure
    const request=await begin()
    const result=await callback(request())
    assert.equal(result.headers.get("location"),origin+"/settings?paybox="+(failure?"error":"connected"))
    assert.deepEqual(log,["exchange","revoke","disconnect","connect"])
  }
})

test("disconnection requires same origin and owner, with no shared-wallet fallback",async()=>{
  log.length=0
  const request = new NextRequest(origin+"/api/paybox/disconnect",{method:"POST",headers:{origin}})
  globalThis.fakeOwner=null
  assert.equal((await disconnect(request)).status,403)
  assert.equal((await status()).status,403)
  globalThis.fakeOwner=owner
  assert.equal((await disconnect(new NextRequest(request.url,{headers:{origin:"https://other.invalid"}}))).status,403)
  assert.equal((await (await status()).json()).workspaceConnected,false)
  assert.equal((await disconnect(request)).status,200)
  assert.deepEqual(log,["revoke","disconnect"])
})

test("legacy handlers never touch global credentials",async()=>{
  for(const name of ["pay","wallet","signing","history"]) {
    const routes=await import("../app/api/paybox/"+name+"/route.ts")
    for(const handler of Object.values(routes)) assert.equal((await handler()).status,410)
  }
})
