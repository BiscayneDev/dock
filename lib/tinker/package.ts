import {createHash} from "node:crypto"
import {readFile} from "node:fs/promises"
import {zipSync} from "fflate"

export const digest=(data:string|Uint8Array)=>createHash("sha256").update(data).digest("hex")
export function snapshot(runId:string,html:string){
  const title=html.match(/<title>([^<]+)<\/title>/i)?.[1].trim().slice(0,60)||"Experiment"
  const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,20).replace(/^-|-$/g,"")||"app"
  return {name:"dock-"+slug+"-"+runId.slice(0,8),title,version:"0.1.2",hash:digest(html)}
}
export async function pack(runId:string,html:string){
  const {name,title,version}=snapshot(runId,html)
  // aex pack normalizes the manifest before hashing. An integrity check alone
  // cannot tell us whether a default model or Portal protocol is declared.
  const manifest={name,version,manifestVersion:1,
    about:{summary:"Interactive HTML artifact from OpenShipyard Dock.",description:"Open the interactive scene. This is a standalone snapshot."},
    files:["dist/**"],runtime:{
      model:{default:{type:"llm",capabilities:[],optional:false}},
      memory:[],mcp:{},web:[],userSummary:[],pay:[]
    },
    network:"none",entrypoint:"bun dist/agent.js",protocol:"portal.v1",env:{requires:["bun"]}}
  const runtime=await readFile(process.cwd()+"/lib/tinker/scene.txt","utf8")
  const entries={
    "agent.json":Buffer.from(JSON.stringify(manifest,null,2)+"\n"),
    "dist/agent.js":Buffer.from("const dockSnapshot="+JSON.stringify({title,html})+";\n"+runtime)
  }
  const files=Object.entries(entries).map(([path,data])=>({path,sha256:digest(data),size:data.length}))
  const lock={lockfile_version:1,bundle:{name,version,manifest_version:1},files}
  return Buffer.from(zipSync({
    "agent.json":entries["agent.json"],
    "ai.lock.json":Buffer.from(JSON.stringify(lock,null,2)+"\n"),
    "dist/agent.js":entries["dist/agent.js"],
  },{os:3,attrs:0o100644 << 16,mtime:new Date(1980,0,1)}))
}
