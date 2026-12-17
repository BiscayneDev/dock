import { test } from "node:test"
import assert from "node:assert/strict"
import { buildWorkerTools } from "../lib/worker-tools.ts"

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url")
const path = "/v1/chat/completions"
const origin = "https://inference.invalid"
const slug = "inference"
const details = {
  network: "devnet", decimals: 6,
  tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
}

function offer(request = {}, fields = {}) {
  const params = {
    id: "a".repeat(43), realm: "inference.invalid", method: "solana", intent: "charge",
    request: encode({
      amount: "1000", currency: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      recipient: "TreasuryMpp11111111111111111111111111111111", methodDetails: details, ...request,
    }),
    description: "do not echo this, even with commas",
    expires: new Date(Date.now() + 60000).toISOString(),
    opaque: encode({resource: path, _mpp_nonce: "private-nonce"}),
    ...fields,
  }
  return "Payment " + Object.entries(params).map(([k,v]) => k + "=" + JSON.stringify(v)).join(", ")
}

async function probe(header, requested = path) {
  const calls = []
  const tools = buildWorkerTools({
    mode: "build", admin: {}, ownerId: "owner", workspaceId: "workspace", runId: "run",
    buoyEnabled: true, buoyMaxSpendCents: 2,
    fetchImpl: async (url, opts) => {
      calls.push({url, opts})
      if (calls.length === 1) return Response.json({data: {
        slug, base_url: origin, cost_per_call: 0.001, endpoints: [{method:"POST", path}],
      }})
      return new Response("private body", {status:402, headers: {
        "www-authenticate": header,
        "payment-required": encode({accepts:[{scheme:"exact",network:"eip155:8453",amount:"1000",asset:"USDC"}]}),
      }})
    },
  })
  const result = await tools.buoy_call.execute({slug, path:requested, method:"POST", body:{model:"test"}}, {})
  assert.equal(calls.length, requested === path ? 2 : 1)
  assert.equal(calls[0].opts.redirect, "manual")
  if (calls.length > 1) {
    assert.equal(calls[1].url, origin + path)
    assert.equal(calls[1].opts.redirect, "manual")
    assert.deepEqual(Object.keys(calls[1].opts.headers).sort(), ["Accept","Content-Type","User-Agent"])
  }
  assert.doesNotMatch(JSON.stringify(result), /private|nonce|do not echo|TreasuryMpp/)
  return result
}

test("Buoy reports the MPP amount and stops for approval, without wallet or retry", async () => {
  const result = await probe(offer())
  assert.equal(result.ok, true)
  assert.equal(result.paymentRequired, true)
  assert.equal(result.approvalRequired, true)
  assert.equal(result.status, 402)
  assert.deepEqual(result.challenge, { protocol:"mpp", network:"devnet", amountUsdc:0.001, amountRaw:"1000" })
})

test("reject an unlisted destination and flag a quote above budget before approval", async () => {
  assert.equal((await probe(offer(), "/elsewhere")).ok, false)
  const result = await probe(offer({amount:"20001"}))
  assert.equal(result.ok, false)
  assert.equal(result.error, "quote_exceeds_budget")
})

test("a malformed or unsupported MPP challenge cannot fall back to a cheaper offer", async () => {
  for (const header of [
    offer({currency:"wrong"}), offer({amount:"0"}), offer({amount:"1.5"}), offer({amount:"9".repeat(55)}),
    offer({methodDetails:{...details,network:"mainnet"}}), offer({methodDetails:{...details,splits:[{}]}}),
    offer({}, {method:"tempo"}), offer({}, {intent:"session"}), offer({}, {expires:"2021-01-01T00:00:00Z"}),
    offer({}, {realm:"other.invalid"}), offer({}, {opaque:encode({resource:"/other"})}),
    offer({}, {header:"X-Unauthorized"}), offer({}, {digest:"sha-256=:wrong:"}),
    offer() + ', id="ambiguous"', offer() + ', ' + offer(), "Payment malformed", "Payment " + "a".repeat(17000),
  ]) {
    const result = await probe(header)
    assert.equal(result.ok, false)
    assert.equal(result.error, "unsupported_payment_challenge")
  }
})

test("registry budget, small x402 prices, free results and error redaction", async () => {
  const tools = buildWorkerTools({
    mode:"build", admin:{}, ownerId:"owner", workspaceId:"workspace", runId:"run",
    buoyEnabled:true, buoyMaxSpendCents:2,
    fetchImpl: async url => {
      if (url.includes("/api/v1/registry/")) return Response.json({data:{
        slug, base_url:origin, proxy_enabled:true, proxy_slug:proxy, cost:{per_call:listed},
        endpoints:[{method:"GET",path,summary:"Lookup"}],
      }})
      attempts++
      assert.equal(url, "https://openshipyard.xyz/x/active-proxy" + path)
      if (status === 200) return new Response("Free result")
      if (status === 503) return new Response("private details", {status})
      return Response.json({x402:{accepts:[{
        scheme:"x402-solana",network:"mainnet-beta",asset:"USDC",amount:"500",payTo:"private destination",
      }]}}, {status})
    },
  })
  let listed = 0.03, attempts = 0, status = 402, proxy = null
  const probe = () => tools.buoy_call.execute({slug,path}, {})
  assert.equal((await probe()).error, "proxy_unavailable")
  proxy = "active-proxy"
  assert.equal((await probe()).status, "budget_exceeded")
  assert.equal(attempts, 0)
  listed = 0.0005
  const result = await probe()
  assert.equal(result.listedPriceUsdc, listed)
  assert.deepEqual(result.challenge, {protocol:"x402", network:"mainnet-beta", amountRaw:"500", amountUsdc:listed})
  assert.doesNotMatch(JSON.stringify(result), /private/)
  status = 503
  assert.doesNotMatch(JSON.stringify(await probe()), /private/)
  status = 200
  assert.equal((await probe()).data, "Free result")
  assert.equal(attempts, 3)
})

import { requestSecondOpinion } from "../lib/paybox-inference.ts"
import { INFERENCE_URL, TREASURY } from "../lib/payment-egress-pure.ts"

test("the fixed review operation requires build permission and a question only", async () => {
  const calls = []
  const ctx = { admin:{}, ownerId:"o", workspaceId:"w", runId:"r", buoyEnabled:true,
    secondOpinion:async question => { calls.push(question); return {ok:true} } }
  for (const mode of ["explore","plan"]) assert(!buildWorkerTools({...ctx,mode}).buoy_call)
  const tool = buildWorkerTools({...ctx,mode:"build"}).buoy_call
  const call = patch => tool.execute({slug:"shipyard-inference",path,method:"POST",body:{question:"Check this"},...patch},{})
  for (const patch of [{path:"/other"},{method:"GET"},{queryParams:{}},{body:{question:"Hi",url:origin}},{body:{question:" "}}]) {
    assert.equal((await call(patch)).ok,false)
  }
  assert.equal((await call({})).ok,true)
  assert.deepEqual(calls,["Check this"])
})

test("reserve before probing, recheck before paying and require a matching receipt", async () => {
  const run = { admin:{}, ownerId:"o", workspaceId:"w", runId:"r", agentKey:"chief" }
  for (const mode of ["deny","changed","revoked","timeout","wrong","ok"]) {
    const calls = []
    const result = await requestSecondOpinion(run,"private question",{
      load:async()=>({ownerId:"o",network:"mainnet",walletAddress:"payer",walletCredentialId:"id",rowId:"c",signingKey:"private"}),
      budget:()=>({
        reserve:async()=>{calls.push("reserve"); if(mode==="deny") throw Error(); return {fresh:true}},
        recheck:async()=>{calls.push("recheck"); if(mode==="revoked") throw Error()},
        hold:async()=>calls.push("hold"),finalize:async()=>calls.push("settle"),
      }),
      sign:async()=>{calls.push("sign");return {signature:"private",signedTransactionBase64:"private"}},
      fetch:async(url,init)=>{
        assert.equal(url,INFERENCE_URL)
        assert.equal(init.redirect,"error")
        if (init.body==="{}") {
          calls.push("probe")
          return new Response(null,{status:402,headers:{"www-authenticate":offer({
            recipient:mode==="changed"?"TreasuryMpp11111111111111111111111111111111":TREASURY,
            currency:"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",methodDetails:{...details,network:"mainnet"},
          },{realm:new URL(url).hostname})}})
        }
        calls.push("send")
        if(mode==="timeout") throw Error("private")
        return Response.json({choices:[{message:{content:"answer"}}]},{headers:{"payment-receipt":encode({
          status:"success",method:"solana",challengeId:"a".repeat(43),reference:mode==="wrong"?"other":"private",
        })}})
      },
    })
    assert.equal(result.ok,mode==="ok")
    assert.doesNotMatch(JSON.stringify(result),/private/)
    const expected = {deny:"reserve",changed:"reserve probe hold",revoked:"reserve probe sign recheck hold",
      timeout:"reserve probe sign recheck send",wrong:"reserve probe sign recheck send",ok:"reserve probe sign recheck send settle"}
    assert.equal(calls.join(" "),expected[mode])
  }
})
