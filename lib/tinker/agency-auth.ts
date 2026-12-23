import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto"

export const agency="https://app.agency"
export const bucket="dock-agency-private"
export type Login={access:string; refresh:string; expires:number; renewedAt?:number; reconnect?:boolean}

export function seal(value:unknown,path:string,key:string){
  const iv=randomBytes(12)
  const cipher=createCipheriv("aes-256-gcm",Buffer.from(key,"base64"),iv)
  cipher.setAAD(Buffer.from(path))
  const payload=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),payload])
}
export function unseal(data:Buffer,path:string,key:string){
  const cipher=createDecipheriv("aes-256-gcm",Buffer.from(key,"base64"),data.subarray(0,12))
  cipher.setAAD(Buffer.from(path))
  cipher.setAuthTag(data.subarray(12,28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString())
}
export class ReconnectRequired extends Error {}
export async function exchange(params:Record<string,string>):Promise<Login>{
  const response=await fetch(agency+"/api/auth/oauth2/token",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
    body:new URLSearchParams({...params,client_id:"aex",resource:"urn:agency:aex"})
  })
  if(!response.ok){
    const reason=await response.json().catch(()=>null)
    if(reason?.error==="invalid_grant")throw new ReconnectRequired()
    throw Error("Token exchange failed "+response.status)
  }
  const t=await response.json()
  if(!t.access_token||!t.refresh_token||!(Number(t.expires_in)>0))throw Error("Incomplete login")
  return {renewedAt:Date.now(),access:t.access_token,refresh:t.refresh_token,expires:Date.now()+Number(t.expires_in)*1000}
}
export async function rpc(login:Login,method:string,body:object={}){
  const response=await fetch(agency+"/api/v1/rpc/silver.v1.AppService/"+method,{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),
    headers:{"content-type":"application/json","connect-protocol-version":"1",authorization:"Bearer "+login.access},
    body:JSON.stringify(body)
  })
  if(!response.ok)throw Error(method+" failed "+response.status)
  return response.json()
}
export async function verifyIdentity(login:Login,handle:string){
  const user=await rpc(login,"WhoAmI")
  if(!handle || user.username!==handle || !user.namespaces?.some((n:Record<string,string>)=>
    n.handle===handle && n.kind==="personal" && n.role==="owner"))throw Error("Unexpected Agency identity")
}
