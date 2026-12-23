import test from "node:test"
import assert from "node:assert/strict"
import { buildKnowledgeGraph, searchKnowledgeGraph } from "../lib/knowledge-graph.ts"
import { buildRepoOverviewSpec } from "../lib/code-knowledge.ts"

function doc(id, name, readme) {
  const spec = buildRepoOverviewSpec({ repo: "team/" + name, readme }, "2026-01-01T00:00:00Z")
  return { doc_id: `repo/github-${id}/overview`, status: "active", title: spec.frontmatter.title, body: spec.body }
}

test("isolates active repository overviews, prefers stable IDs and retains isolated nodes", () => {
  const row = doc(1, "alpha")
  const graph = buildKnowledgeGraph([
    {...row, doc_id:"repo/overview"}, row, {...doc(2,"beta"),status:"superseded"},
    {...row, doc_id:"repo/pr-42"}, {...row, doc_id:"emails/thread"},
  ])
  assert.deepEqual(graph.nodes, [{ id:row.doc_id, docId:row.doc_id, label:"team/alpha", kind:"repo", degree:0 }])
  assert.deepEqual(graph.edges, [])
})

test("references use exact slugs, preserve direction and outrank heuristic links", () => {
  const a = doc(1, "alpha", "See https://github.com/team/beta.git and team/beta. React and SQLite.")
  const b = doc(2, "beta", "React and SQLite.")
  const c = doc(3, "bet")
  const graph = buildKnowledgeGraph([a,b,c])
  const links = graph.edges.filter(edge => edge.relation !== "mentions")
  assert.equal(links.length, 1)
  assert.equal(links[0].source, a.doc_id)
  assert.equal(links[0].target, b.doc_id)
  assert.equal(links[0].score, 1)
  assert.equal(links[0].confidence, "EXTRACTED")
  assert.ok(a.body.includes(links[0].evidence[0].quote))
  assert.equal(graph.nodes.find(node => node.id === c.doc_id).degree, 0)
  assert.equal(searchKnowledgeGraph(graph, "alpha")[1].path[0].relation, "references")
})

test("similarity requires multiple topics and cites both sides with verbatim evidence", () => {
  const docs = [doc(1,"alpha","X402 and USDC"),doc(2,"beta","USDC with x402"),doc(3,"delta","USDC")]
  const graph = buildKnowledgeGraph(docs)
  const inferred = graph.edges.filter(edge => edge.confidence === "INFERRED")
  assert.equal(inferred.length, 1)
  assert.equal(inferred[0].relation, "similar")
  assert.ok(inferred[0].score < 1)
  assert.equal(new Set(inferred[0].evidence.map(e => e.docId)).size, 2)
  for (const edge of graph.edges) for (const evidence of edge.evidence) {
    assert.ok(docs.find(d => d.doc_id === evidence.docId).body.includes(evidence.quote))
  }
  for (const node of graph.nodes) {
    assert.equal(node.degree, graph.edges.filter(edge => [edge.source,edge.target].includes(node.id)).length)
  }
})

test("project-specific terms support two-hop retrieval with no invented links", () => {
  const docs = [doc(1,"harbor-client"),doc(2,"harbor_server"),doc(3,"delta")]
  const graph = buildKnowledgeGraph(docs)
  const hits = searchKnowledgeGraph(graph, "client")
  assert.deepEqual(hits.map(hit => hit.docId), docs.slice(0,2).map(d => d.doc_id))
  assert.deepEqual(hits[1].path.map(edge => edge.target), ["topic:harbor","topic:harbor"])
  assert.equal(searchKnowledgeGraph(graph, "harbor").length, 2)
  assert.equal(searchKnowledgeGraph(graph, "unrelated", [docs[0].doc_id]).length, 2)
  assert.deepEqual(searchKnowledgeGraph(graph, "unrelated"), [])
})
