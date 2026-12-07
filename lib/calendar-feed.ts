/**
 * Calendar feed shaping. Pure module: no runtime imports, no I/O.
 *
 * Accepts the two shapes Dock already handles — Google Calendar API rows (summary/start/end)
 * and the legacy gog CLI rows (title/name/start string) — and produces one normalized event
 * list. All-day events carry a bare date; timed events carry a dateTime.
 */

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string | null
  location: string | null
  allDay: boolean
}

export interface CalendarEventLike {
  id?: string
  summary?: string
  title?: string
  name?: string
  start?: string | { dateTime?: string; date?: string } | null
  end?: string | { dateTime?: string; date?: string } | null
  location?: string | null
}

function parsePoint(
  value: CalendarEventLike["start"],
): { iso: string; allDay: boolean } | null {
  if (!value) return null
  if (typeof value === "string") {
    const iso = value.trim()
    if (!iso) return null
    return { iso, allDay: !iso.includes("T") }
  }
  if (typeof value === "object") {
    if (value.dateTime) return { iso: value.dateTime, allDay: false }
    if (value.date) return { iso: value.date, allDay: true }
  }
  return null
}

export function normalizeCalendarEvents(raw: unknown, limit = 50): CalendarEvent[] {
  let items: unknown = raw
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.items)) items = record.items
    else if (Array.isArray(record.events)) items = record.events
    else return []
  }
  if (!Array.isArray(items)) return []
  const max = Math.max(1, Math.min(200, Math.trunc(limit)))
  const out: CalendarEvent[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] as CalendarEventLike
    if (!item || typeof item !== "object") continue
    const start = parsePoint(item.start)
    if (!start) continue
    const end = parsePoint(item.end)
    out.push({
      id: typeof item.id === "string" && item.id ? item.id : String(index),
      title: item.summary || item.title || item.name || "Untitled",
      start: start.iso,
      end: end?.iso ?? null,
      location: item.location ?? null,
      allDay: start.allDay,
    })
    if (out.length >= max) break
  }
  return out
}
