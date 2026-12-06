/**
 * Dependency ordering for a swarm brief's specialist assignments.
 *
 * Pure module: ZERO runtime imports and no I/O, so `node --test` loads it directly under Node 25
 * native type-stripping. Validation fails closed: unknown dependency ids and cycles are returned
 * as errors, and the caller refuses to create runs.
 */

export interface SwarmDagAssignment {
  /** Stable step id. Missing ids are generated as s1..sn in list order. */
  id?: string
  agentKey: string
  /** Step ids that must finish successfully before this step may run. */
  dependsOn?: string[]
}

export interface SwarmDagNode {
  /** Index into the original assignments array. */
  index: number
  id: string
  agentKey: string
}

export interface SwarmWaves {
  /** Nodes grouped by dependency depth. Wave 0 has no dependencies. */
  waves: SwarmDagNode[][]
  /** Unknown dependency ids, duplicate ids, cycles. Non-empty means refuse. */
  errors: string[]
}

function generatedId(index: number): string {
  return `s${index + 1}`
}

function cleanDeps(value: string[] | undefined): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const dep of value) {
    if (typeof dep !== "string") continue
    const trimmed = dep.trim()
    if (trimmed && !out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

/**
 * Groups assignments into dependency waves (Kahn's algorithm by level). Every node in wave N
 * depends only on nodes in waves 0..N-1. A cyclic graph returns the reachable waves plus an error;
 * callers must check `errors` and refuse to run.
 */
export function topoWaves(assignments: SwarmDagAssignment[]): SwarmWaves {
  const errors: string[] = []
  const nodes: SwarmDagNode[] = []
  const depsById = new Map<string, string[]>()
  const orderById = new Map<string, number>()

  for (let index = 0; index < assignments.length; index += 1) {
    const assignment = assignments[index]
    const id = typeof assignment.id === "string" && assignment.id.trim() ? assignment.id.trim() : generatedId(index)
    if (orderById.has(id)) {
      errors.push(`duplicate assignment id "${id}"`)
      continue
    }
    orderById.set(id, index)
    depsById.set(id, cleanDeps(assignment.dependsOn))
    nodes.push({ index, id, agentKey: assignment.agentKey })
  }

  const ids = new Set(orderById.keys())
  for (const node of nodes) {
    for (const dep of depsById.get(node.id) ?? []) {
      if (!ids.has(dep)) errors.push(`unknown dependency "${dep}" for assignment "${node.id}"`)
    }
  }

  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const node of nodes) {
    const deps = (depsById.get(node.id) ?? []).filter((dep) => ids.has(dep))
    indegree.set(node.id, deps.length)
    for (const dep of deps) {
      const list = dependents.get(dep)
      if (list) list.push(node.id)
      else dependents.set(dep, [node.id])
    }
  }

  const byId = new Map(nodes.map((node) => [node.id, node]))
  const waves: SwarmDagNode[][] = []
  let frontier = nodes
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .sort((a, b) => a.index - b.index)
  let processed = 0

  while (frontier.length > 0) {
    waves.push(frontier)
    processed += frontier.length
    const next: SwarmDagNode[] = []
    for (const node of frontier) {
      for (const dependentId of dependents.get(node.id) ?? []) {
        const remaining = (indegree.get(dependentId) ?? 0) - 1
        indegree.set(dependentId, remaining)
        if (remaining === 0) {
          const dependent = byId.get(dependentId)
          if (dependent) next.push(dependent)
        }
      }
    }
    next.sort((a, b) => a.index - b.index)
    frontier = next
  }

  if (processed < nodes.length) {
    const remaining = nodes.filter((node) => (indegree.get(node.id) ?? 0) > 0).map((node) => node.id)
    errors.push(`cycle detected among assignments: ${remaining.join(", ")}`)
  }

  return { waves, errors }
}

/**
 * Each step's upstream agent keys, resolved from dependency step ids. Unknown ids are skipped.
 * Useful for diagnostics; ordering should always come from `topoWaves`.
 */
export function dependsOnKeys(assignments: SwarmDagAssignment[]): Record<string, string[]> {
  const keyById = new Map<string, string>()
  assignments.forEach((assignment, index) => {
    const id = typeof assignment.id === "string" && assignment.id.trim() ? assignment.id.trim() : generatedId(index)
    if (!keyById.has(id)) keyById.set(id, assignment.agentKey)
  })
  const out: Record<string, string[]> = {}
  assignments.forEach((assignment, index) => {
    const id = typeof assignment.id === "string" && assignment.id.trim() ? assignment.id.trim() : generatedId(index)
    out[id] = cleanDeps(assignment.dependsOn)
      .map((dep) => keyById.get(dep))
      .filter((key): key is string => typeof key === "string")
  })
  return out
}
