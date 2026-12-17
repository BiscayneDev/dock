import { test } from "node:test"
import assert from "node:assert/strict"
import { Keypair, Transaction } from "@solana/web3.js"
import { decodeTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token"
import bs58 from "bs58"
import { signPayboxCharge } from "../lib/paybox-charge.ts"
import { listPayboxCredentialsForToken, loadWorkspacePayboxSecrets, saveWorkspacePayboxConnection } from "../lib/paybox-workspace-server.ts"
import { deriveIntegrationSealKey, sealWorkspaceSecret } from "../lib/oauth-pkce.ts"

// Node runs this file in isolation. Neither RPC nor PayBox uses a live transport.
process.env.DOCK_INTEGRATIONS_ENC_KEY = "synthetic-sealing-key"
process.env.PAYBOX_BASE_URL = "https://paybox.invalid"
const payer = Keypair.generate()
const receiver = Keypair.generate().publicKey
const blockhash = Keypair.generate().publicKey.toBase58()
const charge = {
  workspaceId: "team", ownerId: "owner", connectionId: "grant", walletAddress: payer.publicKey.toBase58(),
  network: "devnet", recipient: receiver.toBase58(), amountRaw: "10001", expiresAt: Date.now() + 300_000,
}
const oauth = { accessToken: "fixture-access", clientId: "local", resource: "https://paybox.invalid/mcp" }
const grant = {
  credential:{id:"wallet",credential_type:"wallet",name:"fixture",disabled_at:null,
    metadata:{address:charge.walletAddress,chains:["solana:devnet"]}},
  grant:{credential_id:"wallet",approval_mode:"autonomous"},
}
const sealed = bundle => sealWorkspaceSecret("pbxv1", JSON.stringify(bundle), deriveIntegrationSealKey("paybox"), "team")

function fixture(options = {}) {
  let row = {
    id: "grant", workspace_id: "team", owner_id: "owner", wallet_address: charge.walletAddress,
    wallet_credential_id: "wallet", network: "devnet", revoked_at: null, updated_at: "v1",
    encrypted_oauth: sealed({oauth, signingKey: "pbxk1.synthetic"}),
  }
  const admin = { from() {
    let matching = true, patch
    return {
      select() { return this },
      eq(key,value) { matching &&= row[key] === value; return this },
      is(key,value) { return this.eq(key,value) },
      update(values) { patch = values; return this },
      insert(values) { row = {...values,revoked_at:null}; return {error:null} },
      maybeSingle() {
        if (patch && matching) Object.assign(row,patch)
        return { data: matching ? {...row} : null, error: null }
      },
    }
  }}
  const calls = []
  async function fetchImpl(url, init) {
    const body = init.body && JSON.parse(init.body)
    calls.push({url:String(url), body, init})
    if (calls.length === 1) return Response.json({result:{value:{blockhash}}})
    if (calls.length === 2) return Response.json({result:{value:options.fee === undefined ? 5000 : options.fee}})
    if (calls.length === 3) return Response.json(options.grants ?? [grant])
    if (calls.length !== 4) throw Error("unexpected retry")
    const tx = Transaction.from(Buffer.from(body.operation.intent.transactionBase64, "base64"))
    options.alter?.(tx,row)
    tx.sign(payer)
    const bytes = tx.serialize()
    if (options.corrupt) bytes[1] ^= 1
    const output = {credential_id:"wallet", output_type:"signature",
      value:{signedTransactionBase64:bytes.toString("base64")}, ...options.output}
    return Response.json({response:{status:options.status ?? "success",output}})
  }
  return {host:{admin, fetchImpl, refresh:async()=>{throw Error("unexpected refresh")}}, calls, row}
}

test("signs a unique exact transfer through SDK, with no broadcast or extra funding", async () => {
  const {host,calls} = fixture()
  const result = await signPayboxCharge(charge,host)
  assert.deepEqual(Object.keys(result).sort(),["signature","signedTransactionBase64"])
  const tx = Transaction.from(Buffer.from(result.signedTransactionBase64,"base64"))
  assert.equal(result.signature,bs58.encode(tx.signature))
  assert(tx.verifySignatures())
  assert.equal(tx.recentBlockhash,blockhash)
  assert.equal(tx.instructions.length,2)
  const {keys,data} = decodeTransferCheckedInstruction(tx.instructions[0])
  assert.equal(keys.mint.pubkey.toBase58(),"4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU")
  assert(keys.source.pubkey.equals(getAssociatedTokenAddressSync(keys.mint.pubkey,payer.publicKey)))
  assert(keys.destination.pubkey.equals(getAssociatedTokenAddressSync(keys.mint.pubkey,receiver)))
  assert.equal(data.amount,10001n)
  assert.equal(data.decimals,6)
  assert.equal(tx.instructions[1].programId.toBase58(),"MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr")
  assert.deepEqual(calls.map(c=>c.url),["https://api.devnet.solana.com",
    "https://api.devnet.solana.com","https://paybox.invalid/agent/grants","https://paybox.invalid/agent/wallet-sign"])
  assert.equal(calls[0].body.method,"getLatestBlockhash")
  assert.equal(calls[1].body.method,"getFeeForMessage")
  assert.equal(calls[1].body.params[0],tx.serializeMessage().toString("base64"))
  assert.equal(tx.signatures.length,1)
  assert.equal(calls[3].body.operation.value_cents,2)
  assert.equal(calls[3].body.operation.chain,"solana:devnet")
  assert(calls.every(c=>c.init.redirect==="error"))
  assert.doesNotMatch(JSON.stringify(calls.map(c=>c.body)),/fixture-access|pbxk1/)
  assert.notEqual((await signPayboxCharge(charge,fixture().host)).signature,result.signature)
})

test("rejects invalid or mismatched approvals before RPC or signing", async () => {
  const {host,calls,row} = fixture()
  for (const patch of [{workspaceId:"other"},{ownerId:"other"},{connectionId:"other"},{network:"mainnet"},
    {walletAddress:receiver.toBase58()},{recipient:charge.walletAddress},{amountRaw:"0"},{amountRaw:"1.0"},
    {amountRaw:"1000000000000000"},{expiresAt:0},{expiresAt:Infinity}])
    await assert.rejects(signPayboxCharge({...charge,...patch},host), /signing unavailable/)
  row.encrypted_oauth = sealed({oauth})
  await assert.rejects(signPayboxCharge(charge,host))
  assert.equal(calls.length,0)
})

test("denies altered, invalid, pending, wrong-credential, already submitted or revoked signatures", async () => {
  for (const options of [{alter:tx=>{tx.instructions[0].data[1]^=1}}, {corrupt:true},
    {status:"pending_approval"}, {status:"denied"}, {output:{credential_id:"other"}},
    {output:{output_type:"tx_hash"}}, {alter:(_,row)=>{row.revoked_at="now"}}]) {
    const {host,calls} = fixture(options)
    await assert.rejects(signPayboxCharge(charge,host), /signing unavailable/)
    assert.equal(calls.length,4)
  }
})

test("refresh updates the same grant, loses to concurrent change, and sanitizes transport errors", async () => {
  for (const race of [false,true]) {
    const {host,calls,row} = fixture()
    row.encrypted_oauth = sealed({oauth:{...oauth,expiresAt:1,refreshToken:"refresh"},signingKey:"pbxk1.synthetic"})
    host.refresh = async () => {
      if (race) row.updated_at = "newer"
      return {...oauth,accessToken:"refreshed"}
    }
    if (race) {
      await assert.rejects(signPayboxCharge(charge,host))
      assert.equal(calls.length,0)
    } else {
      await signPayboxCharge(charge,host)
      assert.equal(calls[3].init.headers.authorization,"Bearer refreshed")
      assert.equal(row.id,"grant")
    }
  }
  const {host} = fixture()
  host.fetchImpl = async()=>{throw Error("sensitive")}
  await assert.rejects(signPayboxCharge(charge,host), {message:"PayBox charge signing unavailable"})
})

test("a new OAuth connection never inherits former signing keys or wallet selection", async () => {
  const {host} = fixture()
  await saveWorkspacePayboxConnection(host.admin,{workspaceId:"team",ownerId:"owner",oauth})
  const next = await loadWorkspacePayboxSecrets(host.admin,{workspaceId:"team"})
  assert.equal(next.signingKey,null)
  assert.equal(next.walletCredentialId,null)
  assert.equal(next.walletAddress,null)
})

test("unknown fee, fee above approval, missing or interactive grant all stop before wallet sign", async () => {
  for (const options of [{fee:null},{fee:5001},{fee:-1},{fee:"5000"},{grants:[]},
    {grants:[{...grant,grant:{...grant.grant,approval_mode:"always_approve"}}]},
    {grants:[grant,grant]}]) {
    const {host,calls} = fixture(options)
    await assert.rejects(signPayboxCharge(charge,host))
    assert.equal(calls.length,options.grants ? 3 : 2)
  }
})

test("direct SDK grants require live Solana address, credential and chain binding", async () => {
  const listed = async (entries,network="devnet") => listPayboxCredentialsForToken(
    "fixture-access",undefined,network,async()=>Response.json(entries))
  const patch = values => ({...grant,credential:{...grant.credential,...values}})
  const entries = await listed([grant])
  assert.deepEqual(entries,[{id:"wallet",label:"fixture",kind:"wallet",address:charge.walletAddress,approvalMode:"autonomous"}])
  const chains = {"solana:devnet":{address:charge.walletAddress}}
  assert.deepEqual(await listed([patch({metadata:{chains}})]),entries)
  assert.deepEqual(await listed([grant],"mainnet"),[])
  assert.deepEqual(await listed([
    patch({disabled_at:"now"}),patch({credential_type:"card"}),patch({metadata:{address:charge.walletAddress}}),
    patch({metadata:{chains,address:receiver.toBase58()}}),{...grant,grant:{credential_id:"other",approval_mode:"autonomous"}},
  ]),[])
})
