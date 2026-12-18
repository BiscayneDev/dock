type Source = { type?: string; raw?: Record<string, unknown> }
export function threadHref(item: Source) {
  const id = item.raw?.conversation_id
  return item.type === "message" &&
    typeof id === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    ? `/assistant?id=${id}`
    : null
}
export function overview<T extends Source & { group: string }>(items: T[]) {
  const seen = new Set<string>()
  const recent: T[] = []
  for (const item of items) {
    if (item.group !== "done") continue
    const thread = threadHref(item)
    if (thread && seen.has(thread)) continue
    if (thread) seen.add(thread)
    recent.push(item)
    if (recent.length === 3) break
  }
  return {
    attention: items.filter((item) => item.group === "needs-you"),
    active: items.filter((item) => item.group === "running").slice(0, 3),
    recent,
  }
}

export function subject(prompt: unknown, output: string) {
  const text = (typeof prompt === "string" && prompt.trim() ? prompt : output).slice(0, 500).trim()
  if (/^(?:```html|<!doctype html|<html)/i.test(text)) return "HTML preview"
  if (/^```/.test(text)) return "Code update"
  const line = text
    .split(/\r?\n/, 1)[0]
    .replace(/^#+\s*|[*`]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim()
  return line.length > 90 ? line.slice(0, 89).trimEnd() + "…" : line || "Task update"
}
