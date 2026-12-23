import {createHash} from "node:crypto"
import {readFile} from "node:fs/promises"
import {zipSync} from "fflate"

export const digest=(data:string|Uint8Array)=>createHash("sha256").update(data).digest("hex")
export function snapshot(runId:string,html:string){
  const title=html.match(/<title>([^<]+)<\/title>/i)?.[1].trim().slice(0,60)||"Experiment"
  const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,20).replace(/^-|-$/g,"")||"app"
  return {name:"dock-"+slug+"-"+runId.slice(0,8),title,version:"0.1.1",hash:digest(html)}
}
export async function pack(runId:string,html:string){
  const {name,title,version}=snapshot(runId,html)
  const manifest={manifestVersion:1,name,version,
    about:{summary:"Interactive HTML artifact from OpenShipyard Dock.",description:"Open the interactive scene. This is a standalone snapshot."},
    files:["dist/**"],runtime:{model:{},memory:[],mcp:{},web:[],userSummary:[]},entrypoint:"bun dist/agent.js",env:{requires:["bun"]}}
  const runtime=await readFile(process.cwd()+"/lib/tinker/scene.txt","utf8")
  const entries={
    "agent.json":Buffer.from(JSON.stringify(manifest)),
    "dist/agent.js":Buffer.from("const dockSnapshot="+JSON.stringify({title,html})+";\n"+runtime)
  }
  const files=Object.entries(entries).map(([path,data])=>({path,size:data.length,sha256:digest(data)}))
  const lock={lockfile_version:1,bundle:{name,version,manifest_version:1},files}
  return Buffer.from(zipSync({...entries,"ai.lock.json":Buffer.from(JSON.stringify(lock))},{os:3,attrs:0o100644 << 16,mtime:new Date(2020,0,1)}))
}
