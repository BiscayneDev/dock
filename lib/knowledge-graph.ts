import type { DocRow } from "./knowledge-store.ts"

import type { SourceRepo } from "./source-recall.ts"

type Overview = Pick<DocRow, "doc_id" | "status" | "title" | "body">
export interface GraphNode {
  id: string
  label: string
  kind: "repo" | "topic"
  docId: string | null
  degree: number
  sourceIndex?: {
    sha: string; indexedAt: string; files: number; parsed: number
    skipped: number; symbols: number; edges: number
  }
}
type Evidence = {
  docId: string; quote: string
  repo?: string; sha?: string; packageName?: string; origin?: "import" | "package"
}
export interface GraphEdge {
  source: string
  target: string
  relation: "mentions" | "references" | "similar" | "imports"
  confidence: "EXTRACTED" | "INFERRED"
  score: number
  evidence: Evidence[]
}
export interface KnowledgeGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

// A mention is literal evidence only. It does not assert an installed dependency.
// Derive additional project-specific terms from repository names below.
const vocabulary = [
  "TypeScript", "JavaScript", "React", "Next.js", "Vue", "Svelte", "Node.js", "Python",
  "Rust", "Swift", "Kotlin", "Vite", "Tailwind", "Docker", "Kubernetes", "Vercel",
  "Supabase", "Postgres", "PostgreSQL", "Redis", "SQLite", "Firebase", "Cloudflare",
  "OpenAI", "Anthropic", "Claude", "Codex", "Gemini", "MCP", "LLM", "agents", "embeddings",
  "OAuth", "webhooks", "Slack", "Telegram", "Discord", "iMessage", "Gmail",
  "payments", "wallet", "x402", "USDC", "Solana", "Ethereum", "MoonPay", "Stripe",
  "blockchain", "DeFi", "trading", "prediction markets", "Polymarket", "Base44",
]
const generic = new Set("app apps api client server backend frontend test tests website site main demo project cloud package scripts dependencies description repository branch default manifest layout workspace synced connection template starter example tools docs web www development prod code github".split(" "))

function excerpt(text: string, at: number, length: number) {
  return text.slice(Math.max(0, at - 52), at + length + 72).trim()
}

// An exact name match proves neither which version was installed nor which
// repository supplied it. Multiple indexed providers make even attribution
// ambiguous, including providers without a visible overview.
function packageMatches(nodes: GraphNode[], indexed: SourceRepo[]) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const owners = new Map<string, Set<string>>()
  const visible = new Map<string, SourceRepo>()
  for (const row of indexed) {
    const id = `repo/github-${row.repo_id}/overview`
    for (const name of row.packages ?? []) {
      if (!name || name !== name.trim()) continue
      const providers = owners.get(name) ?? new Set<string>()
      providers.add(id)
      owners.set(name, providers)
    }
    const node = byId.get(id)
    if (!node || node.label.toLowerCase() !== row.repo.toLowerCase() || !row.sha) continue
    node.sourceIndex = {
      sha: row.sha, indexedAt: row.indexed_at, files: row.files, parsed: row.parsed,
      skipped: row.skipped, symbols: row.symbol_count, edges: row.edge_count,
    }
    visible.set(id, row)
  }
  const pairs = new Map<string, GraphEdge>()
  for (const [source, row] of visible) {
    for (const name of new Set(row.imports ?? [])) {
      const providers = owners.get(name)
      if (providers?.size !== 1 || providers.has(source)) continue
      const [target] = providers
      const provider = visible.get(target)
      if (!provider) continue
      const key = source + ":" + target
      const edge: GraphEdge = pairs.get(key) ?? {
        source, target, relation: "imports", confidence: "EXTRACTED", score: 1, evidence: [],
      }
      edge.evidence.push(
        { docId: source, repo: row.repo, sha: row.sha, packageName: name, origin: "import",
          quote: `${row.repo}@${row.sha.slice(0, 12)} lists ${name} as an import or manifest dependency.` },
        { docId: target, repo: provider.repo, sha: provider.sha, packageName: name, origin: "package",
          quote: `${provider.repo}@${provider.sha.slice(0, 12)} declares a package named ${name}.` },
      )
      pairs.set(key, edge)
    }
  }
  return [...pairs.values()]
}

export function buildKnowledgeGraph(docs: Overview[], indexed: SourceRepo[] = []): KnowledgeGraph {
  const repos = new Map<string, GraphNode>()
  const terms = new Map(vocabulary.map(label => [label.toLowerCase(), label]))
  const bodies = new Map<string, string>()
  // Prefer the stable GitHub id if the default-repository sync also wrote an overview.
  for (const doc of docs) {
    if (doc.status !== "active" || !/^repo\/(?:github-\d+\/)?overview$/.test(doc.doc_id)) continue
    const label = doc.title?.match(/^Repo: ([\w-]+\/[\w.-]+)$/)?.[1]
    if (!label) continue
    const key = label.toLowerCase()
    if (repos.has(key) && doc.doc_id === "repo/overview") continue
    repos.set(key, { id: doc.doc_id, docId: doc.doc_id, label, degree: 0, kind: "repo" })
    for (const token of label.split("/")[1].split(/[-_.]/)) {
      const lower = token.toLowerCase()
      if (/^[a-z][a-z0-9]{3,30}$/.test(lower) && !generic.has(lower) && !terms.has(lower)) terms.set(lower, token)
    }
    // Keep quotes verbatim while excluding the repository owner's name.
    bodies.set(doc.doc_id, doc.body.replace(/^# [\w-]+\//, ""))
  }
  const nodes = [...repos.values()].sort((a, b) => a.id.localeCompare(b.id))
  const edges = packageMatches(nodes, indexed)
  const links = new Set<string>()
  const topicHits = new Map<string, Map<string, Evidence>>()
  for (const repo of nodes) {
    const text = bodies.get(repo.id)!
    for (const match of text.matchAll(/(?:^|[\s(`"'=]|github\.com[/:])([\w-]+\/[\w.-]+)/gi)) {
      const slug = match[1].replace(/\.$/, "").replace(/\.git$/i, "")
      const target = repos.get(slug.toLowerCase())
      if (!target || target === repo || links.has(repo.id + ":" + target.id)) continue
      links.add(repo.id + ":" + target.id)
      edges.push({ source: repo.id, target: target.id, relation: "references", confidence: "EXTRACTED", score: 1,
        evidence: [{ docId: repo.id, quote: excerpt(text, match.index, match[0].length) }] })
    }
    for (const match of text.matchAll(/(?:prediction markets|next\.js|node\.js|[a-z0-9]+)/gi)) {
      const term = match[0].toLowerCase()
      if (!terms.has(term)) continue
      const hits = topicHits.get(term) ?? new Map<string, Evidence>()
      if (!hits.has(repo.id)) hits.set(repo.id, { docId: repo.id, quote: excerpt(text, match.index, match[0].length) })
      topicHits.set(term, hits)
    }
  }
  // Keep shared topics only. Isolated repos remain visible even with no evidence.
  const topics = new Map<string, Map<string, Evidence>>()
  for (const [term, hits] of topicHits) {
    if (hits.size < 2) continue
    const id = "topic:" + term
    nodes.push({ id, kind: "topic", docId: null, label: terms.get(term)!, degree: 0 })
    for (const [source, evidence] of hits) {
      edges.push({ source, target: id, relation: "mentions", confidence: "EXTRACTED", score: 1, evidence: [evidence] })
      const seen = topics.get(source) ?? new Map<string, Evidence>()
      seen.set(id, evidence)
      topics.set(source, seen)
    }
  }
  // Similarity is a heuristic, never a dependency. Require multiple shared
  // terms and retain only each repository's strongest candidate.
  for (const edge of edges) if (edge.relation === "imports") links.add(edge.source + ":" + edge.target)
  const ids = [...topics.keys()]
  const inferred = new Set<string>()
  for (const source of ids) {
    const own = topics.get(source)!
    let best: GraphEdge | undefined
    for (const target of ids) {
      if (source === target || links.has(source + ":" + target) || links.has(target + ":" + source)) continue
      const other = topics.get(target)!
      const shared = [...own.keys()].filter(id => other.has(id))
      const overlap = shared.length / (own.size + other.size - shared.length)
      if (shared.length < 2 || overlap < 0.35) continue
      const score = Math.round((0.5 + 0.4 * overlap) * 100) / 100
      if (!best || score > best.score) {
        best = { source, target, relation: "similar", score, confidence: "INFERRED",
          evidence: shared.slice(0, 2).flatMap(id => [own.get(id)!, other.get(id)!]) }
      }
    }
    if (best && !inferred.has(best.target + ":" + source)) {
      edges.push(best)
      inferred.add(source + ":" + best.target)
    }
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  for (const edge of edges) {
    byId.get(edge.source)!.degree++
    byId.get(edge.target)!.degree++
  }
  return { nodes, edges }
}

// Expand a literal search by one repo link or one shared topic, returning
// the path so Chief can cite the exact evidence and distinguish inference.
export function searchKnowledgeGraph(graph: KnowledgeGraph, query: string, seeds: string[] = []) {
  const tokens = [...new Set(query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])].slice(0, 16)
  const scores = new Map<string, number>()
  const paths = new Map<string, GraphEdge[]>()
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const neighbors = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) {
    for (const id of [edge.source, edge.target]) {
      const list = neighbors.get(id) ?? []
      list.push(edge)
      neighbors.set(id, list)
    }
  }
  for (const node of graph.nodes) {
    const words = node.label.toLowerCase().split(/[^a-z0-9]+/)
    const hits = tokens.filter(t => words.includes(t)).length
    const rank = seeds.indexOf(node.id)
    if (hits || rank >= 0) scores.set(node.id, hits * 4 + (rank >= 0 ? 2 / (1 + rank) : 0))
  }
  const roots = [...scores].sort((a,b) => b[1] - a[1])
  function visit(id: string, value: number, path: GraphEdge[]) {
    for (const edge of neighbors.get(id) ?? []) {
      const next = edge.source === id ? edge.target : edge.source
      const node = nodes.get(next)!
      const weight = edge.relation === "imports" ? 0.95 : edge.relation === "references" ? 0.9 : edge.relation === "similar" ? 0.7 * edge.score : 0.75
      const score = value * weight
      if (node.kind === "topic") {
        if (!path.length) visit(next, score / Math.sqrt(node.degree), [edge])
      } else if (score > (scores.get(next) ?? 0)) {
        scores.set(next, score)
        paths.set(next, [...path, edge])
      }
    }
  }
  for (const [id, value] of roots.slice(0, 10)) visit(id, value, [])
  return [...scores].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .filter(([id]) => nodes.get(id)?.kind === "repo")
    .map(([id]) => ({ docId: id, label: nodes.get(id)!.label, path: paths.get(id) ?? [] }))
}
