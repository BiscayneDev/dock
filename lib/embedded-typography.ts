import { readFile } from "node:fs/promises"
import path from "node:path"

// Opaque-origin frames cannot inherit the parent stylesheet. Only use this
// for Dock-owned documents, never to modify saved or user-authored HTML.
let embedded: Promise<string> | undefined
export function embeddedTypography(): Promise<string> {
  return embedded ??= Promise.all([
    readFile(path.join(process.cwd(), "desktop", "typography.css"), "utf8"),
    readFile(path.join(process.cwd(), "desktop", "GeistVF.woff"), "base64"),
    readFile(path.join(process.cwd(), "desktop", "GeistMonoVF.woff"), "base64"),
  ]).then(([css, sans, mono]) => css
    .replace('url("./GeistVF.woff")', `url(data:font/woff2;base64,${sans})`)
    .replace('url("./GeistMonoVF.woff")', `url(data:font/woff2;base64,${mono})`)
  ).catch(error => {
    embedded = undefined
    throw error
  })
}
