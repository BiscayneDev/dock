import {createHash} from "node:crypto"
import {execFile} from "node:child_process"
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {promisify} from "node:util"

const run=promisify(execFile)

export const digest=(data:string|Uint8Array)=>createHash("sha256").update(data).digest("hex")
export function snapshot(runId:string,html:string){
  const title=html.match(/<title>([^<]+)<\/title>/i)?.[1].trim().slice(0,60)||"Experiment"
  const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,20).replace(/^-|-$/g,"")||"app"
  return {name:"dock-"+slug+"-"+runId.slice(0,8),title,version:"0.1.3",hash:digest(html)}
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
  const temp=await mkdtemp(join(tmpdir(),"dock-agency-"))
  try{
    const root=join(temp,"snapshot")
    await mkdir(join(root,"dist"),{recursive:true})
    await Promise.all([
      copyFile(process.cwd()+"/lib/tinker/aex.txt",join(temp,"aex.mjs")),
      writeFile(join(root,"agent.json"),JSON.stringify(manifest)),
      writeFile(join(root,"dist","agent.js"),"const dockSnapshot="+JSON.stringify({title,html})+";\n"+runtime),
    ])
    // Pack fixed filenames only. No shell, workspace files, inherited secrets or agent execution.
    await run(process.execPath,["aex.mjs","pack","snapshot","-o","release.axe"],{
      cwd:temp,env:{HOME:temp,TMPDIR:temp,NODE_ENV:"production"},timeout:20000,maxBuffer:65536
    })
    return await readFile(join(temp,"release.axe"))
  }finally{
    await rm(temp,{recursive:true,force:true})
  }
}
