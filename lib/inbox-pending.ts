// Only full activity windows can have older pending rows. Bound the second
// read too; if it fills or fails, keep available work but suppress all-clear.
export async function withPending<T extends { id: string }>(
  recent: T[],
  limit: number,
  readPending: () => Promise<T[]>,
) {
  if (recent.length < limit) return { rows: recent, complete: true }
  try {
    const pending = await readPending()
    const rows = new Map(recent.map(row => [row.id, row]))
    for (const row of pending) rows.set(row.id, row)
    return { rows: Array.from(rows.values()), complete: pending.length < limit }
  } catch {
    return { rows: recent, complete: false }
  }
}
