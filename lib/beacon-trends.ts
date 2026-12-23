// Comparisons run on the dashboard only, outside the agents' inference path.
import type { Assessment } from "./beacon-quality.ts"
export type Observation = Assessment & {
  id: string
  agent: string
  surface: string
  status: string
  at: string
  task: string
  cohort: number
  keys: string[]
  usd: number | null
  useful: boolean | null
  clean: boolean
  proof?: {
    source: "cloud" | "workspace"
    repo: string
    base: string
    fix: string
    scenario: string
    fn: string
    summary: string
    toolVersion: string
  }
}
export type Pair = [Observation, Observation]

// No run is reused within a comparison. Within each cohort take equal-sized
// earliest and latest halves. For guidance, freeze controls before first exposure.
export function matchRuns(rows: Observation[], guidance = "") {
  const groups = new Map<string, Observation[]>()
  const seen = new Set<string>()
  for (const row of rows) {
    if (
      row.excluded ||
      row.status === "cancelled" ||
      !Number.isFinite(Date.parse(row.at)) ||
      !Number.isInteger(row.cohort) ||
      seen.has(row.id)
    )
      continue
    seen.add(row.id)
    const key = JSON.stringify([row.agent, row.surface, row.cohort])
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const pairs: Pair[] = []
  for (const group of groups.values()) {
    group.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
    const exposed = (r: Observation) => (guidance === "*" ? !!r.keys.length : r.keys.includes(guidance))
    const pivot = guidance ? group.findIndex(exposed) : Math.floor(group.length / 2)
    if (pivot <= 0) continue
    const early = group.slice(0, pivot).filter((r) => !guidance || !r.keys.length)
    const late = group.slice(pivot).filter((r) => !guidance || exposed(r))
    const n = Math.min(early.length, late.length)
    for (let i = 0; i < n; i++) {
      const a = early[early.length - n + i],
        b = late[late.length - n + i]
      if (Date.parse(a.at) < Date.parse(b.at)) pairs.push([a, b])
    }
  }
  return pairs.sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
}

// Loft uncertainty/run.mjs method adapted to paired Dock observations.
// Keep both sides together through 5,000 deterministic resamples.
function metric(pairs: Pair[], measure: (r: Observation) => number | null) {
  const values = pairs.flatMap(([a, b]) => {
    const x = measure(a),
      y = measure(b)
    return x === null || y === null ? [] : [[x, y]]
  })
  const n = values.length
  if (!n) return null
  const earlier = values.reduce((sum, [x]) => sum + x, 0) / n
  const later = values.reduce((sum, [, y]) => sum + y, 0) / n
  const delta = later - earlier
  let interval: null | [number, number] = null
  if (n >= 8) {
    let state = 20261215
    const samples = []
    for (let i = 0; i < 5000; i++) {
      let total = 0
      for (let j = 0; j < n; j++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const [x, y] = values[Math.floor((state / 2 ** 32) * n)]
        total += y - x
      }
      samples.push(total / n)
    }
    samples.sort((a, b) => a - b)
    interval = [samples[124], samples[4874]]
  }
  return { n, earlier, later, delta, interval }
}

export function compareRuns(pairs: Pair[]) {
  const cost = metric(pairs, (r) => (r.status === "succeeded" ? r.usd : null))
  const quality = metric(pairs, (r) => (r.useful === null ? null : Number(r.useful)))
  const reliability = metric(pairs, (r) => Number(r.clean))
  const checked = pairs.filter(
    (pair) =>
      pair[0].check === pair[1].check &&
      pair.every((r) => !r.excluded && (r.auto === "pass" || r.auto === "fail")),
  )
  const pass = (r: Observation) => Number(r.auto === "pass")
  const automatic = metric(checked, pass)
  const both = checked.filter((pair) => pair.every((r) => r.status === "succeeded" && r.usd !== null))
  const price = metric(both, (r) => r.usd),
    rating = metric(both, pass)
  const improving = !!price?.interval && !!rating?.interval && price.interval[1] < 0 && rating.interval[0] > 0
  return { cost, quality, automatic, reliability, improving, joint: both.length }
}
