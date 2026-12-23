import { Script } from "node:vm"
import { documentFrom } from "./contract.ts"

// Compile only. Generated code runs exclusively in the browser's isolated frame.
export function checkedDocument(raw: string) {
  const html = documentFrom(raw)
  if (!html) return null
  let executable = false
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\btype\s*=\s*["']?application\/(ld\+)?json/i.test(attributes)) continue
    try {
      new Script(body)
      if (body.trim()) executable = true
    } catch { return null }
  }
  return executable ? html : null
}
