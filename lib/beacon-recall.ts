export interface BeaconRecall {
  prefer: string[]
  used: (kind: "Skill" | "Knowledge", name: string) => void
}

type NamedHit = { title: string | null; type: string }

// Previous successes break ties only. Preserve the ranker's original scores,
// trust weighting and stable ordering, and never inject a new candidate.
export function recallOrder(beacon?: BeaconRecall) {
  const preferred = new Set(beacon?.prefer.map((title) => title.trim().toLowerCase()))
  const priority = (title: string | null) => Number(!!title && preferred.has(title.trim().toLowerCase()))
  return (a: { score: number; title: string | null }, b: { score: number; title: string | null }) =>
    b.score - a.score || priority(b.title) - priority(a.title)
}

export function recordRecall(beacon: BeaconRecall | undefined, hits: NamedHit[]) {
  if (!beacon) return
  for (const { type, title } of hits) {
    const name = title?.trim()
    if (!name) continue
    try {
      beacon.used(type === "skill" ? "Skill" : "Knowledge", name)
    } catch {
      // Evidence collection must never turn successful recall into a tool failure.
    }
  }
}
