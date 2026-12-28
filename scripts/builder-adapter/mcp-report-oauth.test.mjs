// Complete private OAuth + actual MCP handlers over disposable PostgreSQL/PostgREST.
// No real accounts, credentials, workspace, GitHub writes, queue execution or provider calls.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { renderToStaticMarkup } from "react-dom/server"
import { build } from "../agency/node_modules/esbuild/lib/main.js"
import { cluster } from "./postgres.mjs"
import { startPostgrest } from "./postgrest.mjs"
import { prepare, workspace, owner, peer, outsider, other, projects } from "./chief-fixture.mjs"

const origin = "http://127.0.0.1:43219", resource=origin+"/api/mcp/reports"
const chat="dock-chatgpt-private", claude="dock-claude-private"
const redirects={ [chat]:"https://chatgpt.com/connector_platform_oauth_redirect",[claude]:"https://claude.ai/api/mcp/auth_callback" }
const verifier=randomBytes(48).toString("base64url")
const challenge=createHash("sha256").update(verifier,"ascii").digest("base64url")
const hash=v=>createHash("sha256").update(v).digest("hex")
const fixture = { projectId:projects[0],title:"Report an existing PR",
  prUrl:"https://github.com/example/dock/pull/1",commit:"a".repeat(40) }

async function routes(state) {
  const bundle=await build({
    stdin:{resolveDir:process.cwd(),contents:`
      export {GET as metadata} from "./app/.well-known/oauth-protected-resource/api/mcp/reports/route"
      export {GET as issuer} from "./app/.well-known/oauth-authorization-server/route"
      export {default as page} from "./app/connect/mcp-report/page"
      export {POST as consent} from "./app/api/mcp-oauth/consent/route"
      export {POST as token} from "./app/api/mcp-oauth/token/route"
      export {POST as revoke} from "./app/api/mcp-oauth/revoke/route"
      export {POST as mcp} from "./app/api/mcp/reports/route"
      export {DELETE as revokeSettings} from "./app/api/agent-tokens/route"
      export {isAgentTokenFormat} from "./lib/agent-token-rules"
      export {authorizationRequest,oauthConfig} from "./lib/mcp-report-oauth"
    `},
    jsx:"automatic",bundle:true,platform:"node",format:"cjs",packages:"external",write:false,
    plugins:[{name:"fixture",setup(b) {
      b.onResolve({filter:/^(next\/(server|headers|navigation)|@\/lib\/tenancy|\.\/tenancy)$/},
        ({path})=>({path,namespace:"fixture"}))
      b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"module.exports = adapters"}))
    }}],
  })
  const mod={exports:{}}
  const adapters={
    NextResponse:Response, sessionClient:async()=>({}), currentUser:async()=>state.viewer ? {id:state.viewer,email:"owner@example.invalid"} : null,
    resolveUserWorkspace:async()=>({workspaceId:state.workspace,role:state.role}),
    ensureWorkspace:async()=>({id:state.workspace,role:state.role}),
    adminClient:()=>state.admin,
    headers:async()=>new Headers({host:new URL(state.env.DOCK_REPORT_OAUTH_ORIGIN).host}),
    notFound:()=>{throw Error("not found")},redirect:url=>{throw Error("redirect:"+url)},
  }
  new Function("module","require","adapters","process",bundle.outputFiles[0].text)(mod,createRequire(import.meta.url),adapters,
    {env:state.env,cwd:()=>process.cwd()})
  return mod.exports
}

function form(path,fields,extra={}) {
  return new Request(origin+path,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",...extra},
    body:new URLSearchParams(fields)})
}
const codeRequest=(client=chat,state="state-"+randomUUID())=>({
  client_id:client, redirect_uri:redirects[client], resource, response_type:"code", code_challenge:challenge,
  code_challenge_method:"S256", scope:"report offline_access", state,
})
const codeForm=(client,code,extra={})=>({grant_type:"authorization_code",client_id:client,resource,
  redirect_uri:redirects[client],code,code_verifier:verifier,...extra})
const refreshForm=(client,refresh,extra={})=>({grant_type:"refresh_token",client_id:client,resource,refresh_token:refresh,...extra})

test("private ChatGPT and Claude consent, one-time exchange, stable PR report, rotation and revocation",async t=>{
  const dir=mkdtempSync("/tmp/dock-oauth-")
  const pg=await cluster(dir,t)
  const {db,session}=await startPostgrest(pg,t,async db=>{
    await prepare(db)
    for(const name of ["0013_knowledge","0020_workspace_agent_tokens"])
      await db.query(readFileSync("db/migrations/"+name+".sql","utf8"))
    await db.query(readFileSync("db/pilots/mcp-report-oauth-v1.sql","utf8"))
    await db.query("grant select on workspaces,projects to service_role; grant select,insert,update on workspace_agent_tokens to service_role; grant select,insert on knowledge_documents to service_role")
  })
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const state={admin:session("service_role",owner),workspace,viewer:owner,role:"owner",env:{
    NODE_ENV:"test", DOCK_REPORT_OAUTH_ORIGIN:origin,
  }}
  const api=await routes(state)
  const post=(handler,fields,extra={})=>api[handler](form("/api/mcp-oauth/"+handler,fields,extra))
  const call=(method,params={},token)=>api.mcp(new Request(resource,{method:"POST",
    headers:token?{"Authorization":"Bearer "+token}: {},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}))
  const requestPage=async input=>renderToStaticMarkup(await api.page({searchParams:Promise.resolve(input)}))
  const requestId=html=>/name="request_id" value="([0-9a-f-]{36})"/.exec(html)?.[1] ??
    /value="([0-9a-f-]{36})" name="request_id"/.exec(html)?.[1]
  const authorize=async(client=chat)=> {
    const query=codeRequest(client), html=await requestPage(query), id=requestId(html)
    assert.ok(id&&html.includes("Allow PR reports")&&html.includes(workspace))
    const approved=await post("consent",{request_id:id,decision:"approve"},{origin})
    assert.equal(approved.status,303)
    const url=new URL(approved.headers.get("location"))
    assert.equal(url.origin+url.pathname,redirects[client])
    assert.equal(url.searchParams.get("state"),query.state)
    assert.equal(url.searchParams.get("iss"),origin)
    return {id,code:url.searchParams.get("code")}
  }
  const exchange=async (client,code)=> {
    const result=await post("token",codeForm(client,code))
    assert.equal(result.status,200)
    return result.json()
  }

  // Feature flag and canonical endpoint binding.
  assert.equal(api.metadata(new Request(origin+"/.well-known/oauth-protected-resource/api/mcp/reports")).status,404)
  assert.equal((await call("initialize")).status,404)
  state.env.DOCK_REPORT_OAUTH_ENABLED="1"
  const metadata=await api.metadata(new Request(origin+"/.well-known/oauth-protected-resource/api/mcp/reports")).json()
  assert.deepEqual(metadata,{resource,authorization_servers:[origin],scopes_supported:["report"],bearer_methods_supported:["header"]})
  const issuer=await api.issuer(new Request(origin+"/.well-known/oauth-authorization-server")).json()
  assert.equal(issuer.issuer,origin)
  assert.ok(issuer.code_challenge_methods_supported.includes("S256"))
  assert.ok(issuer.authorization_response_iss_parameter_supported)
  assert.equal(issuer.registration_endpoint,undefined)
  assert.equal(api.metadata(new Request("https://other.invalid/.well-known/oauth-protected-resource/api/mcp/reports")).status,404)
  const unauthorized=await call("initialize")
  assert.equal(unauthorized.status,401)
  assert.ok(unauthorized.headers.get("www-authenticate").includes(origin+"/.well-known/oauth-protected-resource/api/mcp/reports"))

  // No open redirect, duplicated parameter, plain challenge, unknown scope, or alternate resource.
  const invalid={...codeRequest(),redirect_uri:"https://chatgpt.com/connector_platform_oauth_redirect?next=https://evil.invalid"}
  assert.equal(api.authorizationRequest(invalid,api.oauthConfig()).redirect,null)
  for (const patch of [{resource:"https://wrong.invalid/mcp"},{code_challenge_method:"plain"},{scope:"read"},
    {response_type:"token"},{state:["a","b"]}]) {
    const bad=api.authorizationRequest({...codeRequest(),...patch},api.oauthConfig())
    assert.equal(bad.ok,false)
    assert.ok(bad.redirect.startsWith(redirects[chat]+"?"))
    assert.equal(new URL(bad.redirect).searchParams.get("iss"),origin)
  }

  // Consent is session/owner-bound, same-origin POST, and no code exists before approval.
  const query=codeRequest(), html=await requestPage(query), id=requestId(html)
  assert.ok(id)
  assert.ok(!html.includes(verifier)&&!html.includes("dock-oauth-code-v1_"))
  assert.equal((await db.query("select code_hash from mcp_report_oauth_requests where id=$1",[id])).rows[0].code_hash,null)
  assert.equal((await post("consent",{request_id:id,decision:"approve"},{origin:"https://evil.invalid"})).status,403)
  state.viewer=peer;state.role="member"
  assert.equal((await post("consent",{request_id:id,decision:"approve"},{origin})).status,403)
  assert.ok((await requestPage(codeRequest())).includes("Connection unavailable"))
  state.viewer=owner;state.role="owner";state.workspace=other
  assert.equal((await post("consent",{request_id:id,decision:"approve"},{origin})).status,400)
  state.workspace=workspace
  const approved=await post("consent",{request_id:id,decision:"approve"},{origin})
  assert.equal(approved.status,303)
  const code=new URL(approved.headers.get("location")).searchParams.get("code")
  assert.equal((await post("consent",{request_id:id,decision:"approve"},{origin})).status,400)

  // Clients cannot redeem someone else's redirect/client or bypass PKCE and audience.
  for (const patch of [{code_verifier:"z".repeat(43)},{resource:"https://wrong.invalid/mcp"},{redirect_uri:redirects[claude]},
    {client_id:claude,redirect_uri:redirects[claude]}]) {
    assert.equal((await post("token",codeForm(chat,code,patch))).status,400)
  }
  const both=await Promise.all([post("token",codeForm(chat,code)),post("token",codeForm(chat,code))])
  assert.deepEqual(both.map(r=>r.status).sort(),[200,400])
  const replayed=await both.find(r=>r.status===200).json()
  assert.equal((await call("initialize",{},replayed.access_token)).status,401)
  assert.equal((await post("token",refreshForm(chat,replayed.refresh_token))).status,400)
  const normal=await authorize(chat), tokens=await exchange(chat,normal.code)
  assert.equal(tokens.scope,"report offline_access")
  assert.equal(tokens.expires_in,900)
  assert.equal(api.isAgentTokenFormat(tokens.access_token),false)
  assert.equal(api.isAgentTokenFormat(tokens.refresh_token),false)
  assert.equal((await call("initialize",{},tokens.refresh_token)).status,401)
  assert.equal((await call("initialize",{},"dock-report-v2_"+"x".repeat(43))).status,401)
  assert.equal((await call("initialize",{},tokens.access_token)).status,200)
  const list=await (await call("tools/list",{},tokens.access_token)).json()
  assert.deepEqual(list.result.tools.map(tool=>tool.name),["dock_report_pr"])
  assert.deepEqual(list.result.tools[0].securitySchemes,[{type:"oauth2",scopes:["report"]}])
  for(const name of ["dock_today","dock_file_run","dock_submit_verification"]) {
    assert.equal((await (await call("tools/call",{name},tokens.access_token)).json()).result.isError,true)
  }
  const report=async token=>JSON.parse((await (await call("tools/call",{name:"dock_report_pr",arguments:fixture},token)).json()).result.content[0].text)
  const saved=await report(tokens.access_token)
  assert.equal(saved.verification,"unverified")
  assert.equal(saved.replay,false)
  const anchor=(await db.query("select * from workspace_agent_tokens where token_hash=$1",[hash(tokens.access_token)])).rows[0]
  assert.deepEqual(anchor.scopes,["report"])
  assert.equal(anchor.created_by,owner)

  // Refresh preserves report identity and invalidates old access. Replay revokes the entire family.
  const renewed=await (await post("token",refreshForm(chat,tokens.refresh_token))).json()
  assert.ok(renewed.access_token)
  assert.equal((await call("tools/list",{},tokens.access_token)).status,401)
  assert.equal((await report(renewed.access_token)).reportId,saved.reportId)
  assert.equal((await report(renewed.access_token)).replay,true)
  assert.equal((await db.query("select id from workspace_agent_tokens where token_hash=$1",[hash(renewed.access_token)])).rows[0].id,anchor.id)
  assert.equal((await post("token",refreshForm(chat,tokens.refresh_token))).status,400)
  assert.equal((await call("tools/list",{},renewed.access_token)).status,401)
  assert.equal((await post("token",refreshForm(chat,renewed.refresh_token))).status,400)

  // Claude has a distinct exact callback; deny never issues an authorization code.
  const denyQuery=codeRequest(claude), denyId=requestId(await requestPage(denyQuery))
  const denied=await post("consent",{request_id:denyId,decision:"deny"},{origin})
  assert.equal(denied.status,303)
  const deniedUrl=new URL(denied.headers.get("location"))
  assert.equal(deniedUrl.origin+deniedUrl.pathname,redirects[claude])
  assert.equal(deniedUrl.searchParams.get("error"),"access_denied")
  assert.equal(deniedUrl.searchParams.get("code"),null)
  const claudeCode=await authorize(claude), claudeTokens=await exchange(claude,claudeCode.code)
  assert.equal((await call("tools/list",{},claudeTokens.access_token)).status,200)
  // Host disconnect uses RFC7009 and invalidates both access and refresh.
  assert.equal((await post("revoke",{client_id:claude,token:claudeTokens.refresh_token})).status,200)
  assert.equal((await call("tools/list",{},claudeTokens.access_token)).status,401)
  assert.equal((await post("token",refreshForm(claude,claudeTokens.refresh_token))).status,400)

  // Owner settings revocation uses the existing token ID, no alternate revoke UI.
  const third=await authorize(chat), thirdTokens=await exchange(chat,third.code)
  const thirdId=(await db.query("select id from workspace_agent_tokens where token_hash=$1",[hash(thirdTokens.access_token)])).rows[0].id
  assert.equal((await api.revokeSettings(new Request(origin+"/api/agent-tokens?id="+thirdId,{method:"DELETE"}))).status,200)
  assert.equal((await call("tools/list",{},thirdTokens.access_token)).status,401)

  // Canonical owner change before exchange invalidates a code. After exchange it invalidates credentials.
  const fourth=await authorize(chat), fourthTokens=await exchange(chat,fourth.code), fifth=await authorize(chat)
  await db.query("update workspaces set owner_id=$1 where id=$2",[peer,workspace])
  assert.equal((await call("tools/list",{},fourthTokens.access_token)).status,401)
  assert.equal((await post("token",codeForm(chat,fifth.code))).status,400)
  assert.equal((await post("token",refreshForm(chat,fourthTokens.refresh_token))).status,400)
  await db.query("update workspaces set owner_id=$1 where id=$2",[owner,workspace])

  // No direct user access to any OAuth table or service function.
  for (const role of ["anon","authenticated"]) {
    const userDb=await pg.connect()
    await userDb.query("set role "+role)
    for(const table of ["mcp_report_oauth_connections","mcp_report_oauth_requests","mcp_report_oauth_refreshes"]) {
      await assert.rejects(userDb.query("select * from "+table),/permission denied/)
    }
    await assert.rejects(userDb.query("select mcp_report_oauth_authenticate($1,$2)",[resource,hash(tokens.access_token)]),/permission denied/)
  }
  // Expired authorization code and expired access token cannot be used.
  const expired=await authorize(chat)
  await db.query("update mcp_report_oauth_requests set code_expires_at=now()-interval '1 second' where id=$1",[expired.id])
  assert.equal((await post("token",codeForm(chat,expired.code))).status,400)
  const sixth=await authorize(chat), sixthTokens=await exchange(chat,sixth.code)
  const sixthId=(await db.query("select id from workspace_agent_tokens where token_hash=$1",[hash(sixthTokens.access_token)])).rows[0].id
  await db.query("update mcp_report_oauth_connections set access_expires_at=now()-interval '1 second' where token_id=$1",[sixthId])
  assert.equal((await call("tools/list",{},sixthTokens.access_token)).status,401)
  const sixthRefresh=await (await post("token",refreshForm(chat,sixthTokens.refresh_token))).json()
  assert.equal((await call("tools/list",{},sixthRefresh.access_token)).status,200)
  await db.query("update mcp_report_oauth_connections set expires_at=now()-interval '1 second' where token_id=$1",[sixthId])
  assert.equal((await call("tools/list",{},sixthRefresh.access_token)).status,401)
  assert.equal((await post("token",refreshForm(chat,sixthRefresh.refresh_token))).status,400)

  // Duplicate form fields, missing verifier, oversized body and cross-origin resource request fail closed.
  assert.equal((await api.token(new Request(origin+"/api/mcp-oauth/token",{method:"POST",
    headers:{"content-type":"application/x-www-form-urlencoded"},body:"client_id=x&client_id=y"}))).status,400)
  assert.equal((await api.token(new Request(origin+"/api/mcp-oauth/token",{method:"POST",
    headers:{"content-type":"application/x-www-form-urlencoded"},body:"x="+"a".repeat(8193)}))).status,400)
  assert.equal((await api.mcp(new Request(resource,{method:"POST",headers:{origin:"https://untrusted.invalid",authorization:"Bearer "+sixthRefresh.access_token},
    body:'{"jsonrpc":"2.0","id":1,"method":"initialize"}'}))).status,403)
  const knowledge=await db.query("select trust_tier,doc_id from knowledge_documents")
  assert.equal(knowledge.rowCount,1);assert.equal(knowledge.rows[0].trust_tier,"unverified")
  for(const table of ["task_runs","project_briefs","decisions","ledger_entries"])
    assert.equal((await db.query("select * from "+table)).rowCount,0)

  // Optional actual browser owner click through the real consent page; all external callbacks intercepted.
  if(process.env.CHROME_PATH) {
    const [{default:puppeteer},{default:postcss},{default:tailwind}]=await Promise.all([import("puppeteer-core"),import("postcss"),import("@tailwindcss/postcss")])
    const css=await postcss([tailwind({base:process.cwd()})]).process(readFileSync("app/globals.css","utf8"),{from:"app/globals.css"})
    const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:["--no-sandbox","--disable-dev-shm-usage"]})
    try {
      const page=await browser.newPage();await page.setViewport({width:1160,height:760})
      const q=codeRequest(claude), start=origin+"/connect/mcp-report?"+new URLSearchParams(q)
      await page.setRequestInterception(true)
      page.on("request",async req=>{
        const url=new URL(req.url())
        if(url.protocol==="data:") return req.continue()
        if(req.url()===start) return req.respond({contentType:"text/html",body:await requestPage(q)})
        if(url.origin===origin&&url.pathname==="/api/mcp-oauth/consent"&&req.method()==="POST") {
          const response=await api.consent(new Request(req.url(),{method:"POST",headers:req.headers(),body:req.postData()}))
          return req.respond({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()})
        }
        return req.abort()
      })
      await page.goto(start)
      await page.addStyleTag({content:css.css})
      for(const width of [890,1160,1440]) {
        await page.setViewport({width,height:760})
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
        assert.equal(await page.$eval('button[value="approve"]',b=>{const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&r.right<=innerWidth&&r.left>=0}),true)
      }
      const clientCallback=page.waitForRequest(req=>req.url().startsWith(redirects[claude]+"?"))
      await page.click('button[value="approve"]')
      const outbound=new URL((await clientCallback).url())
      assert.equal(outbound.searchParams.get("state"),q.state)
      assert.equal(outbound.searchParams.get("iss"),origin)
      const browserTokens=await exchange(claude,outbound.searchParams.get("code"))
      assert.equal((await call("tools/list",{},browserTokens.access_token)).status,200)
    } finally { await browser.close() }
  }
})
