import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import * as contract from '../lib/tinker/contract.ts'

const canvas = readFileSync(new URL('../app/tinker/canvas.html',import.meta.url),'utf8')
const section=(a,b)=>canvas.slice(canvas.indexOf(a),canvas.indexOf(b,canvas.indexOf(a)))
const runId='fc9b5a32-a709-4ad1-be16-073231d63ca9'
const html='<!doctype html><html><body><button>Save</button><script>let x=0</script></body></html>'

test('extract only bounded explicit labels',()=>{
  const cases=[
    'Make a game. Always display these buttons: “Save” and " Reset " and "SAVE".',
    'ordinary instructions',
    'Always show buttons: "</script>" and "a\\b".',
    'Always show buttons: '+Array.from({length:20},(_,i)=>'"b'+i+'"').join(' '),
    'Always show buttons: "'+'a'.repeat(80)+'"',
    'Always show buttons: "save"\n'+'A'.repeat(1500),
    null,
  ]
  assert.deepEqual(contract.requiredButtons(cases[1]),[])
  assert.deepEqual(contract.requiredButtons(cases[4]),[])
  assert.deepEqual(contract.requiredButtons(cases[6]),[])
  assert.deepEqual(contract.requiredButtons(cases[0]),['save','reset'])
  assert.deepEqual(contract.requiredButtons(cases[2]),['</script>','a\\b'])
  assert.equal(contract.requiredButtons(cases[3]).length,12)
  assert.deepEqual(contract.requiredButtons(cases[5]),[])
})

test('read saved labels only from the authenticated owner revision',async()=>{
  const src=readFileSync(new URL('../lib/tinker/runs.ts',import.meta.url),'utf8')
  const {outputText}=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}})
  const exports={}
  runInNewContext(outputText,{exports,require:()=>contract})
  const saved={id:runId,workspace_id:'workspace',owner_id:'owner',status:'succeeded',agent_key:'builder',output:html,
    payload:{tinker:{version:1,chief:'chief',parentRunId:null},prompt:'Private business context. Always show buttons: "Save" and "Reset".'}}
  const db={from(){const filters={};return {select(){return this},eq(k,v){filters[k]=v;return this},
    maybeSingle(){return {data:Object.entries(filters).every(([k,v])=>saved[k]===v)?saved:null}}}}}
  const revision=await exports.readRevision(db,{workspaceId:'workspace',ownerId:'owner'},runId)
  assert.deepEqual(JSON.parse(JSON.stringify(revision)),{runId,html,parentRunId:null,coder:'builder',requiredLabels:['save','reset']})
  await assert.rejects(exports.readRevision(db,{workspaceId:'workspace',ownerId:'wrong'},runId),/unavailable/)
})

test('sandbox checks required visible buttons, disabled control and inert click without executing label markup', {skip:!process.env.CHROME_BIN},async t=>{
  const {default:puppeteer}=await import('puppeteer-core')
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,pipe:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  await page.setContent('<body></body>')
  await page.addScriptTag({content:[
    'const embedded=false,uid=()=>crypto.getRandomValues(new Uint32Array(2)).join("-"),scene=a=>a.html',
    section('function isTracker(', 'function card('),
    section('async function htmlDigest(', 'async function submitChief('),
  ].join('\n')})
  const check=(html,labels=[])=>page.evaluate(async({html,labels})=>{
    try{await window.checkHTML({html},new AbortController().signal,labels);return true}catch(e){return e.message}
  },{html,labels})
  const complete=html.replace('<button>Save</button>','<button>Save</button><button data-smoke onclick="this.nextElementSibling.textContent=2">Reset</button><span>1</span>')
  assert.equal(await check(complete,['save','reset']),true)
  assert.match(await check(html,['reset']),/Always show the button reset/)
  assert.match(await check(complete.replace('this.nextElementSibling.textContent=2','this.remove()'),['save','reset']),/Always show the button reset/)
  assert.match(await check(complete.replace('data-smoke','data-smoke disabled')),/usable at startup/)
  assert.match(await check(complete.replace('data-smoke','data-smoke style="display:none"')),/primary button visible/)
  const footer=complete.replace('<body>','<body><div style="height:800px"></div>')
  assert.equal(await check(footer),true)
  assert.match(await check(footer.replace('<body>','<body style="overflow:hidden">')),/primary button visible/)
  assert.match(await check(footer.replace('this.nextElementSibling.textContent=2','void 0')),/no visible feedback/)
  const malicious='</script><script>/*x*/</script>'
  assert.match(await check(complete,[malicious]),/Always show the button/)
})
