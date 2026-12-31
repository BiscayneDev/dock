import { Script } from "node:vm"
import { appStateMeta, documentFrom } from "./contract.ts"
import { trackerMeta } from "./records.ts"

// Compile only. Generated code runs exclusively in the browser's isolated frame.
export function checkedDocument(raw: string, source?: string, durable?: boolean) {
  const html = documentFrom(raw)
  if (!html) return null
  // Only check newly generated code, never rewrite or invalidate saved runs.
  // Even a stateless follow-up ("make the buttons bigger") must carry forward
  // its parent's protocol. No saved values are needed to enforce this.
  const app = html.includes(appStateMeta)
  const tracker = html.includes(trackerMeta)
  if (app && tracker) return null
  const parentApp = source?.includes(appStateMeta)
  const parentTracker = source?.includes(trackerMeta)
  if ((parentApp && !app) || (parentTracker && !tracker)) return null
  if (!parentApp && !parentTracker && durable !== undefined && (app || tracker) !== durable) return null
  const scripts: string[] = []
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\btype\s*=\s*["']?application\/(ld\+)?json/i.test(attributes)) continue
    try {
      new Script(body)
      if (body.trim()) scripts.push(body)
    } catch { return null }
  }
  if (!scripts.length) return null
  // Structural signals only, not proof that a given app uses its data correctly.
  const code = scripts.join("\n")
  if (app && (!/\bdockState\s*\?\.load\s*\(/.test(code) || !/\bdockState\s*\?\.save\s*\(/.test(code))) return null
  if (!app && /\bdockState\s*\??\.(?:load|save)\b/.test(code)) return null
  if (tracker && (!code.includes("tracker-load") || !/\btracker-save\b/.test(code))) return null
  return html
}
