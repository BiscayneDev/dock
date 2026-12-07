// Calendar feed shaping: Google rows, legacy gog rows, all-day detection.
// Run: node --test test/calendar-feed.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { normalizeCalendarEvents } from "../lib/calendar-feed.ts"

test("Google Calendar rows normalize with all-day detection", () => {
  const events = normalizeCalendarEvents({
    items: [
      { id: "a", summary: "Board call", start: { dateTime: "2026-12-06T15:00:00Z" }, location: "Zoom" },
      { id: "b", summary: "Launch day", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } },
    ],
  })
  assert.equal(events.length, 2)
  assert.deepEqual(events[0], {
    id: "a",
    title: "Board call",
    start: "2026-12-06T15:00:00Z",
    end: null,
    location: "Zoom",
    allDay: false,
  })
  assert.equal(events[1].allDay, true)
})

test("legacy gog rows (title/name, string start) still parse", () => {
  const events = normalizeCalendarEvents([
    { title: "Standup", start: "2026-12-06T09:00:00Z" },
    { name: "Holiday", start: "2026-12-25" },
  ])
  assert.deepEqual(events.map((e) => e.title), ["Standup", "Holiday"])
  assert.equal(events[1].allDay, true)
})

test("rows without a usable start are dropped, and the cap holds", () => {
  const events = normalizeCalendarEvents(
    [
      { summary: "No start" },
      { summary: "One", start: { dateTime: "2026-12-06T10:00:00Z" } },
      { summary: "Two", start: { dateTime: "2026-12-06T11:00:00Z" } },
    ],
    1,
  )
  assert.equal(events.length, 1)
  assert.equal(events[0].title, "One")
})

test("garbage input yields no rows", () => {
  assert.deepEqual(normalizeCalendarEvents(null), [])
  assert.deepEqual(normalizeCalendarEvents("nope"), [])
  assert.deepEqual(normalizeCalendarEvents({ items: "nope" }), [])
})
