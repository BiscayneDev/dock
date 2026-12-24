import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {runInNewContext} from "node:vm"

test("a local interruption survives restart without relabeling or exposing a previous result", async () => {
  let saved = JSON.stringify({index:0,model:"demo",ventures:[{
    name:"Partners",goal:"Review pilot",running:true,messages:[],missions:[],
    receipts:[{goal:"Prior goal",summary:"<previous>",runs:[{role:"Builder",text:"<draft>"}]}],
  }]})
  const calls = []
  const dock = {async postMessage({action,data}) {
    calls.push(action)
    if (action === "load") return saved
    if (action === "save") saved = data
    if (action === "models") return ["demo"]
    throw Error("Unexpected call " + action)
  }}
  const source = readFileSync("desktop/dock.js","utf8")
  for (let launch=0;launch<2;launch++) {
    const app = {}, dialog = {close(){},showModal(){}}, handlers = {}
    const context = {
      DockChrome:{labels:{},icons:{}},DockCore:{}, icons:{},
      window:{webkit:{messageHandlers:{dock}},addEventListener:(key,fn)=>{handlers[key]=fn}},
      document:{
        addEventListener(){},body:{classList:{toggle(){}}},
        querySelector:key=>({"#app":app,dialog,"#drag":{}})[key],
      },
    }
    await runInNewContext(source,context)
    assert.match(app.innerHTML,/Interrupted · Local run/)
    assert.match(app.innerHTML,/Last completed brief/)
    assert.equal(JSON.parse(saved).ventures[0].messages.length,1)
    await handlers["dock-return"]()
    await runInNewContext('act("receipt")',context)
    assert.match(dialog.innerHTML,/Prior goal/)
    assert.match(dialog.innerHTML,/&lt;draft&gt;/)
    assert.doesNotMatch(dialog.innerHTML,/<previous>|<draft>/)
  }
  assert.deepEqual(calls,["load","save","models","load","models"])
})

test("a local answer only replaces the project goal after review and never starts work", async () => {
  const answer = '</textarea><script>unsafe</script>' + "a".repeat(310)
  let saved = JSON.stringify({index:0,model:"demo",ventures:[{
    name:"Partners",goal:"Prior goal",messages:[{role:"Researcher",text:answer}],missions:[],receipts:[],
  }]})
  const calls = []
  const dock = {async postMessage({action,data}) {
    calls.push(action)
    if (action === "load") return saved
    if (action === "save") saved = data
    if (action === "models") return ["demo"]
    throw Error("Unexpected call " + action)
  }}
  const dialog = {close(){},showModal(){}}
  const nextGoal = {focus(){},value:"Draft the pilot plan"}
  const context = {
    DockChrome:{labels:{},icons:{}},DockCore:{}, icons:{},
    window:{webkit:{messageHandlers:{dock}},addEventListener(){}},
    document:{
      addEventListener(){},body:{classList:{toggle(){}}},
      querySelector:key=>({"#app":{},dialog,"#drag":{},"#nextGoal":nextGoal})[key],
    },
  }
  await runInNewContext(readFileSync("desktop/dock.js","utf8"),context)
  await runInNewContext('act("useGoal:0")', context)
  assert.match(dialog.innerHTML,/Prior goal/)
  assert.match(dialog.innerHTML,/First 280 characters/)
  assert.doesNotMatch(dialog.innerHTML,/<script>/)
  await runInNewContext('act("close")', context)
  assert.equal(JSON.parse(saved).ventures[0].goal,"Prior goal")
  await runInNewContext('act("useGoal:0")', context)
  await runInNewContext('act("replaceGoal")', context)
  assert.equal(JSON.parse(saved).ventures[0].goal,nextGoal.value)
  assert.deepEqual(calls,["load","models","save"])
})

test("Local Chief captures one answer in the selected project's notes without running tools", async () => {
  const projects = ["Plover", "Kestrel"].map(name=>({
    name, goal:name+" goal", notes:name+" notes", missions:[], receipts:[],
    messages:[{role:"Chief of Staff",text:"**"+name+"** <draft>"}],
  }))
  let saved=JSON.stringify({index:1,ventures:projects})
  const calls=[]
  const dock={async postMessage({action,data}){
    calls.push(action)
    if(action==="load")return saved
    if(action==="save")saved=data
    if(action==="models")return []
  }}
  const events={},app={},field={focus(){},setSelectionRange(){}}
  const elements={"#app":app,"#drag":{},dialog:{close(){}}, "#notes":field,
    ".localStudio":{classList:{remove(){}}},".thread":{},"#question":{focus(){}}}
  const context={DockChrome:{labels:{},icons:{}},DockCore:{},icons:{},window:{innerWidth:1160,webkit:{messageHandlers:{dock}},
    addEventListener(key,fn){events[key]=fn}},
    document:{addEventListener(){},body:{classList:{toggle(){}}},querySelector:key=>elements[key]}}
  await runInNewContext(readFileSync("desktop/dock.js","utf8"),context)
  events["dock-local-chief"]()
  assert.match(app.innerHTML,/Kestrel &lt;draft&gt;|Kestrel<\/strong> &lt;draft&gt;/)
  assert.doesNotMatch(app.innerHTML,/Plover notes|<draft>/)
  await runInNewContext('act("capture:0")',context)
  const {ventures}=JSON.parse(saved)
  assert.deepEqual(ventures[0],projects[0])
  assert.equal(ventures[1].notes,"Kestrel notes\n\nKestrel <draft>")
  assert.equal(ventures[1].goal,projects[1].goal)
  assert.deepEqual(calls,["load","models","save"])
})
