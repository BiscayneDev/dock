// Local browser smoke test. NODE_PATH must make esbuild available; no npm install in Dock.
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const {build}=createRequire(import.meta.url)('esbuild')
const result=await build({outfile:'test.js',bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {StrictMode} from 'react'
    import {createRoot} from 'react-dom/client'
    import {VentureLaunchStudio} from './components/onboarding/VentureLaunchStudio'
    import Assistant from './app/assistant/page'
    const root=createRoot(document.querySelector('main'))
    const calls=[], routes=[]
    const workspaceId='00aabbcc-0000-4000-8111-000000000000'
    window.fetch=async (url,opts={})=>{
      calls.push([url,opts.method||'GET'])
      if(url==='/api/workspace')return Response.json({viewerId:'fixture-viewer',workspaceId,workspace:{id:workspaceId},chief:{displayName:'Chief',runtimeAgent:'vic'},projects:[]})
      if(url==='/api/ventures/architect')return Response.json({error:'Intercepted'},{status:400})
      return Response.json([])
    }
    const show=()=>root.render(<StrictMode>{location.pathname==='/assistant'?<Assistant/>:<VentureLaunchStudio workspaceId={workspaceId} chiefName='Chief'/>}</StrictMode>)
    function navigate(path){routes.push(path);history.replaceState(null,'',path);show()}
    window.router={push:navigate,replace:navigate}
    const wait=()=>new Promise(resolve=>setTimeout(resolve,100))
    const check=(ok,message)=>{if(!ok)throw new Error(message)}
    const enter=value=>{
      const box=document.querySelector('textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,value)
      box.dispatchEvent(new Event('input',{bubbles:true}))
    }
    async function run(){
      show();await wait()
      enter('Moon toy');await wait()
      const explore=[...document.querySelectorAll('button')].find(b=>/explore|tinker/i.test(b.textContent))
      check(explore,'missing explore action'); explore.click();await wait();await wait()
      check(location.pathname==='/assistant','not in Chief chat')
      check(!routes.some(p=>p.includes('Moon')),'draft leaked into URL')
      check(document.querySelector('textarea')?.value.includes('Moon toy'),'missing unsent idea')
      check(!calls.some(([url,method])=>method!=='GET'||url.includes('architect')),'explore side effect')
      navigate('/onboarding');await wait();enter('Music newspaper for friends');await wait()
      const launch=[...document.querySelectorAll('button')].find(b=>/launch venture/i.test(b.textContent))
      check(launch,'missing launch action'); launch.click();await wait()
      check(calls.filter(([url,method])=>url==='/api/ventures/architect'&&method==='POST').length===1,'launch request count')
      return 'PASS'
    }
    run().catch(e=>e.message).then(msg=>document.querySelector('output').textContent=msg)
  `},plugins:[{name:'router',setup(b){
    b.onResolve({filter:/^next\/(navigation|link)$/},args=>({path:args.path,namespace:'test'}))
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export default function Link({children}){return children}; export const useRouter=()=>window.router,useSearchParams=()=>new URLSearchParams(location.search),usePathname=()=>location.pathname`}))
  }}]})
const server=createServer((req,res)=>{
  if(req.url==='/test.js'){res.setHeader('Content-Type','application/javascript');return res.end(result.outputFiles[0].contents)}
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'")
  res.end('<!doctype html><main></main><output>not finished</output><script src="/test.js"></script>')
})
const profile=await mkdtemp(join(tmpdir(),'dock-smoke-'))
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const chrome=process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-background-networking','--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--virtual-time-budget=5000','--dump-dom','http://127.0.0.1:'+server.address().port],{timeout:20000})
  const status=stdout.match(/<output>(.*?)<\/output>/)?.[1]
  if(status!=='PASS')throw Error(status||'no browser result')
  console.log('PASS Strict Mode: editable idea, no automatic POST, explicit launch intercepted once')
}finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:3})}
