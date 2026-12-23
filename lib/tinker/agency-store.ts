import {adminClient} from "@/lib/tenancy"
import {bucket,exchange,seal,unseal,verifyIdentity,ReconnectRequired,type Login} from "./agency-auth"

export function publisherStore(ctx:{workspaceId:string;userId:string},key:string,handle:string){
  const store=adminClient().storage.from(bucket)
  const root=ctx.workspaceId+"/"+ctx.userId+"/"
  async function save(name:string,value:object){
    const path=root+name
    const {error}=await store.upload(path,seal(value,path,key),{contentType:"application/octet-stream",cacheControl:"0",upsert:true})
    if(error)throw Error("Storage write failed")
  }
  async function load<T>(name:string):Promise<T|null>{
    const path=root+name
    const {data,error}=await store.download(path)
    if(error){
      if(/not found|does not exist/i.test(error.message)||String((error as {statusCode?:string}).statusCode)==="404")return null
      throw Error("Storage unavailable")
    }
    return unseal(Buffer.from(await data.arrayBuffer()),path,key)
  }

  const lock=root+"publisher.lock"
  async function acquire(){
    const {error}=await store.upload(lock,"busy",{upsert:false})
    return !error
  }
  async function release(){await store.remove([lock])}

  async function validate(login:Login,scheduled=false){
    if(login.reconnect)throw new ReconnectRequired()
    const now=Date.now()
    // Only the provider can extend a grant. A scheduled check never requests
    // new scopes, and a rejected grant must go back through consent.
    if(login.expires<now+120000 || !login.renewedAt || (scheduled && now-login.renewedAt>=86400000)){
      try{
        login=await exchange({grant_type:"refresh_token",refresh_token:login.refresh})
      }catch(err){
        if(err instanceof ReconnectRequired)await save("login",{reconnect:true})
        throw err
      }
      // Persist the rotated token before any other network operation.
      try{await save("login",login)}catch{await save("login",login)}
    }
    await verifyIdentity(login,handle)
    return login
  }
  return {root,acquire,release,load,save,validate}
}
