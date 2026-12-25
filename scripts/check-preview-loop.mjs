// Run with Chrome and esbuild on NODE_PATH. No app server, credentials or model calls.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { build } = createRequire(import.meta.url)('esbuild')
const bundle = await build({outfile:'test.js', bundle: true, write: false, jsx: 'automatic', define: {'process.env.NODE_ENV':'"production"', 'process.env':'{}'},
  plugins: [{ name:'router', setup(b) {
    b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"test"}))
    b.onLoad({filter:/.*/,namespace:"test"},()=>({
      contents:"export const useSearchParams=()=>new URLSearchParams(),useRouter=()=>({}),usePathname=()=>location.pathname"
    }))
  }}, { name:'measure', setup(b) {
    b.onLoad({filter:/html-preview-pure\.ts$/}, async ({path}) => {
      const source = await readFile(path, 'utf8')
      return { loader:'ts', contents:source.replace('export function extractHtmlPreviewsFromMarkdown(',
        `export function extractHtmlPreviewsFromMarkdown(markdown:string){window.parses++;return extract(markdown)}\nfunction extract(`) }
    })
  }}], stdin: {loader:'tsx',resolveDir:process.cwd(),contents:`
import { createRoot } from 'react-dom/client'
import { ChatThread } from './components/assistant/ChatThread'
window.parses=0
const writes=[]
window.fetch=async (url,init)=>{if((init?.method||'GET')!=='GET')writes.push(url);return Response.json([])}
const root=createRoot(document.querySelector('main'))
const agent={id:'chief',name:'Chief',emoji:''}
const messages=Array.from({length:40},(_,i)=>({id:String(i),role:'assistant',parts:[{type:'text',text:i===0?
  ['\u0060\u0060\u0060html preview','<html><title>Music toy</title><body>Play a note</body></html>','\u0060\u0060\u0060'].join('\\n'):'A paragraph of history. '.repeat(150)}]}))
const pause=()=>new Promise(resolve=>setTimeout(resolve,25))
const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const type=(box,value)=>{
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,value)
  box.dispatchEvent(new Event('input',{bubbles:true}))
}
const button=label=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===label)
async function run(){
  root.render(<ChatThread conversationId='demo' agent={agent} agents={[agent]} initialMessages={messages} onRefresh={async()=>{}} onAgentChange={()=>{}} integrations={[]} catalog={{loaded:true,defaultModel:null,providers:[]}}/>)
  for(let i=0;i<30&&!document.querySelector('iframe');i++)await pause()
  const frame=document.querySelector('iframe'), box=document.querySelector('textarea[placeholder="Message Chief…"]')
  check(frame&&box&&window.parses>=40,'Missing thread, preview or instrumentation')
  await pause()
  const before=window.parses
  for(let i=1;i<=25;i++){type(box,'keep '+i);await pause();check(box.value==='keep '+i,'typing lost')}
  check(document.querySelector('button[aria-label="Send"]')?.disabled===false,'composer did not accept edits')
  const delta=window.parses-before
  check(delta===0,'History reparsed '+delta+' times during 25 edits')
  check(frame===document.querySelector('iframe'),'frame replaced')
  check(frame.getAttribute('sandbox')==='allow-scripts','sandbox changed')
  check(button('Refine'),'No Refine button');button('Refine').click();await pause()
  const note=[...document.querySelectorAll('textarea')].find(t=>t!==box)
  check(note,'missing note');type(note,'Make the keys wider');await pause()
  check(button('Add to draft'),'missing handoff');button('Add to draft').click()
  for(let i=0;i<40&&!box.value.includes('wider');i++)await pause()
  check(box.value.startsWith('keep 25')&&box.value.includes('Make the keys wider')&&!box.value.includes('<html>'),'invalid draft')
  check(document.activeElement===box,'composer not focused')
  button('Code').click();await pause()
  check(button('Fork'),'missing Fork action');button('Fork').click();await pause()
  const editor=[...document.querySelectorAll('textarea')].find(t=>t!==box)
  check(editor?.value.includes('Play a note'),'fork not seeded')
  const frameSource=()=>document.querySelector('iframe')?.srcdoc||''
  const edit=editor.value.replace('Play a note','Play a chord')
  type(editor,edit);await pause()
  check(!frameSource().includes('Play a chord'),'executed during edit')
  button('Run').click();await pause()
  check(frameSource().includes('Play a chord'),'fork not rendered')
  check(document.querySelectorAll('iframe').length===1&&document.querySelector('iframe').getAttribute('sandbox')==='allow-scripts','fork isolation')
  button('Original').click();await pause()
  check(frameSource().includes('Play a note'),'lost original')
  button('Fork').click();await pause()
  check(frameSource().includes('Play a chord'),'lost fork')
  button('Undo').click();await pause()
  check(frameSource().includes('Play a note'),'undo failed')
  button('Discard').click();await pause()
  check(!document.querySelector('iframe')&&document.querySelector('pre code')?.textContent.includes('Play a note'),'discard failed')
  check(box.value.includes('Make the keys wider'),'composer lost')
  check(!writes.length,'unexpected POST')
  return 'PASS: '+delta+' repeat parses; refine, fork, run, compare, undo and discard; draft retained, unsent'
}
run().catch(e=>e.message).then(s=>document.querySelector('output').textContent=s)
`}})
const server=createServer((req,res)=>{
  if(req.url==='/test.js'){res.setHeader('Content-Type','application/javascript');return res.end(bundle.outputFiles[0].contents)}
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline'; frame-src 'self' about:; style-src 'unsafe-inline'")
  res.end('<!doctype html><main></main><output>not finished</output><script>window.onerror=msg=>document.querySelector("output").textContent=msg</script><script src="/test.js"></script>')
})
const profile=await mkdtemp(join(tmpdir(),'dock-loop-'))
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const chrome=process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-background-networking','--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--virtual-time-budget=6000','--dump-dom','http://127.0.0.1:'+server.address().port],{timeout:20000,maxBuffer:4*1024*1024})
  const status=stdout.match(/<output>(.*?)<\/output>/)?.[1]
  if(!status?.startsWith('PASS:'))throw Error(status||'no browser result')
  console.log(status)
} finally {server.close();await rm(profile,{recursive:true,force:true,maxRetries:3})}
