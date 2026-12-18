export function overview<T extends { group: string }>(items: T[]) {
  return {
    attention: items.filter((item) => item.group === "needs-you"),
    active: items.filter((item) => item.group === "running").slice(0, 3),
    recent: items.filter((item) => item.group === "done").slice(0, 3),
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
