import assert from "node:assert/strict"
import test from "node:test"
import { buildKnowledgeGraph, searchKnowledgeGraph } from "../lib/knowledge-graph.ts"
import { compactSources, ownsSourceIndex, recallSource, sourceContext } from "../lib/source-recall.ts"
import { buildWorkerTools } from "../lib/worker-tools.ts"

const item = {
  repo: "team/ui", sha: "a".repeat(40), path: "src/panel.tsx", line: 14,
  name: "renderPanel", kind: "function",
  links: [{ source:"renderPanel", target:"render", relation:"calls", path:"src/panel.tsx", line:16, confidence:"INFERRED" }],
}
function db(owner = "user") {
  const calls = []
  return {
    calls,
    from(table) { assert.equal(table,"workspaces"); return this },
    select() { return this },
    eq(key,id) { assert.equal(key,"id"); assert.equal(id,"ws"); return this },
    abortSignal() { return this },
    maybeSingle() { return { data: { owner_id: owner } } },
    rpc(name, args) {
      calls.push({name,args})
      return { abortSignal: () => ({ data:Array(20).fill({...item,raw:"never expose file contents"}) }) }
    },
  }
}
test("source recall scopes the RPC, preserves link confidence and caps prompt size", async () => {
  const admin = db()
  const rows = await recallSource(admin,"ws","renderPanel")
  assert.equal(rows.length,12)
  assert.deepEqual(admin.calls,[{name:"beacon_recall",args:{p_workspace:"ws",p_query:"renderPanel"}}])
  assert.deepEqual(rows[0],item)
  const compact = compactSources(rows,500)
  assert.ok(compact.length && JSON.stringify(compact).length <= 500)
  assert.equal(compact[0].links[0].confidence,"INFERRED")
  assert.deepEqual(compactSources([{...item,path:"x".repeat(2000)}],100),[])
  assert.deepEqual(await recallSource({},"ws","renderPanel"),[])
})

test("automatic context does not query unrelated requests or expose another owner's index", async () => {
  const admin = db()
  assert.equal(await sourceContext(admin,"ws","Make a grocery list","user"),"")
  assert.equal(await sourceContext(admin,"ws","Use renderPanel","someone"),"")
  assert.equal(await ownsSourceIndex({},"ws","user"),false)
  assert.equal(admin.calls.length,0)
  const context = await sourceContext(admin,"ws","Use renderPanel in a React component","user")
  assert.match(context,/renderPanel/)
  assert.ok(context.length <= 1800)
})

test("Builder memory returns scoped source citations alongside documents", async () => {
  for (const ownerId of ["user","other"]) {
    const admin = db()
    const tools = buildWorkerTools({ admin, workspaceId:"ws", ownerId, runId:"run", mode:"build",
      knowledgeRepo:{ listDocs:async () => [] } })
    const result = await tools.memory.execute({query:"renderPanel"},{})
    assert.deepEqual(result.matches,[])
    if (ownerId === "user") assert.deepEqual(result.sources[0],item)
    else assert.deepEqual(result.sources,[])
  }
})

const indexed = (repo_id, packages, imports) => ({
  repo_id, repo:"team/r"+repo_id, sha:String(repo_id).repeat(40), packages, imports,
  indexed_at:"2026-12-01", files:40, parsed:10, skipped:30, symbol_count:99, edge_count:33,
})
const docs = [1,2].map(id => ({doc_id:`repo/github-${id}/overview`, title:`Repo: team/r${id}`, body:"", status:"active"}))

test("package matches require an exact unique provider and cite both snapshots", () => {
  const rows = [indexed(1,["self"],["self","@team/core","@team/core"]), indexed(2,["@team/core"],[])]
  const graph = buildKnowledgeGraph(docs,rows)
  assert.equal(graph.nodes[0].sourceIndex.symbols,99)
  assert.equal(graph.edges.length,1)
  const edge = graph.edges[0]
  assert.equal(edge.source,docs[0].doc_id)
  assert.equal(edge.target,docs[1].doc_id)
  assert.equal(edge.relation,"imports")
  assert.deepEqual(edge.evidence.map(e => e.sha),rows.map(row => row.sha))
  assert.equal(searchKnowledgeGraph(graph,"r1")[1].path[0],edge)
  assert.deepEqual(buildKnowledgeGraph(docs,[...rows,indexed(3,["@team/core"],[])]).edges,[])
  assert.deepEqual(buildKnowledgeGraph(docs,[rows[0],{...rows[1],repo:"other/changed"}]).edges,[])
  assert.deepEqual(buildKnowledgeGraph(docs,[rows[0],indexed(2,["@team/Core"],[])]).edges,[])
})
