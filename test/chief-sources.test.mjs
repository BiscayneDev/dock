import test from "node:test"
import assert from "node:assert/strict"
import { SourceRecords, readResearch } from "../lib/chief-sources.ts"
import { assess, checkReply } from "../lib/beacon-quality.ts"

const url="https://example.org/pricing_(bar)"
const snippet="Trial $0 then $19.00 on 2026-04-01. Café €2,50."
async function setup(s=snippet){
  const book=new SourceRecords()
  const shown=await book.search(async()=>({results:[{url,snippet:s}]}))
  return {book,shown}
}
test("bind immutable search text by observed ID and balanced URL, with literal quote selection",async()=>{
  const {book,shown}=await setup()
  shown.results[0].snippet="invented"
  const text='The trial is free. [“$19.00”]('+url+')'
  const receipt=book.bind(text,"turn","answer")
  assert.deepEqual(readResearch(receipt,"answer",text),receipt)
  assert.equal(receipt.sources[0].excerpt,"$19.00")
  assert.equal(receipt.sources[0].start,snippet.indexOf("$19.00"))
  assert.equal(receipt.sources[0].origin,"snippet")
  assert.equal(receipt.sources[0].publishedAt,null)
  assert.equal(readResearch(receipt,"other",text),undefined)
  assert.equal(readResearch(receipt,"answer",url+"more"),undefined)
  assert.equal(new SourceRecords().bind(text,"turn","other"),undefined)
  for(const bad of ["[src99]("+url+")",url.slice(0,-1),url+"/other"]) {
    const miss=book.bind(bad,"turn","answer")
    assert.equal(miss.sources.length,0)
    assert.equal(miss.unbound,true)
  }
  const invented=book.bind('[“everyone pays $0”]('+url+')',"turn","answer")
  assert.equal(invented.unbound,true)
  assert.equal(invented.sources[0].excerpt,null)
})
test("never cut dates, currency amounts, Unicode words or the shown prefix",async()=>{
  const {book}=await setup()
  for(const partial of ["19.00","$19","04-01","2026","Caf","2,50","€2","$99"]) assert.equal(book.locate("src1",partial),null,partial)
  for(const quote of ["$19.00","2026-04-01","Café","€2,50"]) assert.equal(book.locate("src1",quote).excerpt,quote)
  assert.equal(book.resolve("src1",0.5,1),null)
  assert.equal(book.resolve("src1",0,501),null)
  assert.equal(book.resolve("src91",0,2),null)
  const {book:long,shown}=await setup(" ".repeat(997)+"$19.00")
  assert.equal(shown.results[0].snippet.length,1000)
  assert.equal(long.locate("src1","$19"),null)
  assert.equal(long.locate("src1","$19.00"),null)
  assert.equal(long.bind(url,"a","b").sources[0].excerpt,null)
})
test("only successful public search hits are eligible and evidence stays bounded",async()=>{
  const book=new SourceRecords()
  const invalid=["https://localhost/","file:///etc/passwd","javascript:alert(1)","https://u:p@example.org","https://127.0.0.1","https://example.org/?token=private"]
  await book.search(async()=>({results:invalid.map(url=>({url,snippet}))}))
  await book.search(async()=>{throw Error("private")})
  await book.search(async()=>({ok:false,results:[{url,snippet}]}))
  assert.equal(book.bind(url,"a","b").unavailable,true)
  assert.equal(book.bind(url,"a","b").sources.length,0)
  const shown=await book.search(async()=>({results:Array.from({length:8},(_,i)=>({url:url+i,snippet:"Word ".repeat(300)}))}))
  assert.ok(JSON.stringify(shown).length<=4000)
  assert.equal(book.bind(url+"7","a","b").sources.length,0)
  const {book:missing}=await setup("")
  assert.equal(missing.bind(url,"a","b").sources[0].excerpt,null)
})
test("a matched link does not turn an unsupported claim into a Beacon win",async()=>{
  const {book,shown}=await setup()
  const text="No payment ever required. [src1]("+url+")"
  assert.equal(book.bind(text,"a","b").sources[0].excerpt,snippet)
  const reply=checkReply("",text,[{toolName:"web_search",output:shown}],false)
  assert.equal(reply,"matched-links")
  assert.equal(assess({surface:"Chat",status:"succeeded",negative:false},{reply},null).auto,"unknown")
})

test("a repeated URL cannot launder a fabricated source ID or quotation in either order",async()=>{
  const {book}=await setup()
  const valid="[src1]("+url+")"
  for(const bad of ["[src99]("+url+")",'[“everyone pays $0”]('+url+')']){
    for(const answer of [bad+" "+valid,valid+" "+bad,bad+valid,valid+bad]){
      const receipt=book.bind(answer,"turn","answer")
      assert.equal(receipt.unbound,true)
      assert.equal(receipt.sources.length,0)
    }
  }
  assert.equal(book.bind(valid+" "+valid,"turn","answer").sources.length,1)
})
