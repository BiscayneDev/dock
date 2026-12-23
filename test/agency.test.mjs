import {test} from "node:test"
import assert from "node:assert/strict"
import {randomBytes} from "node:crypto"
import {readFileSync} from "node:fs"
import {Script} from "node:vm"
import {unzipSync} from "fflate"
import {seal,unseal} from "../lib/tinker/agency-auth.ts"
import {pack,digest} from "../lib/tinker/package.ts"

test("stored credentials are bound to the owner and path",()=>{
  const key=randomBytes(32).toString("base64")
  const data=seal({access:"test"},"owner/login",key)
  assert.equal(unseal(data,"owner/login",key).access,"test")
  assert.throws(()=>unseal(data,"other/login",key))
  data[30]^=1
  assert.throws(()=>unseal(data,"owner/login",key))
})
test("canvas script parses without a local publishing bridge",()=>{
  const html=readFileSync("app/tinker/canvas.html","utf8")
  new Script(html.slice(html.indexOf("<script>")+8,html.lastIndexOf("</script>")))
  assert.doesNotMatch(html,/127\.0\.0\.1|\/tinker\/chief/)
})
test("release packages exactly the selected document as data",async()=>{
  const html='<title>Test</title><script>throw Error("never run")</script>'
  const zip=unzipSync(await pack("12345678",html))
  const read=path=>Buffer.from(zip[path]).toString()
  const manifest=JSON.parse(read("agent.json"))
  assert.equal(manifest.protocol,"portal.v1")
  assert.equal(manifest.network,"none")
  assert.deepEqual(manifest.runtime.model.default,{type:"llm",capabilities:[],optional:false})
  assert.deepEqual(manifest.runtime.pay,[])
  const lock=JSON.parse(read("ai.lock.json"))
  for(const file of lock.files)assert.equal(file.sha256,digest(zip[file.path]))
  assert.equal(lock.bundle.name,"dock-test-12345678")
  assert.ok(read("dist/agent.js").includes(JSON.stringify(html)))
})
