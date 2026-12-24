// Compile the same TypeScript sources used by Dock. Only relative pure modules are allowed.
import ts from "typescript"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { chrome, ChromeLabel, chromeIcons, ChromeIcon, workspaceRoutes } from "../components/WorkspaceChrome.ts"

// Render static React chrome once, offline. No local data enters the templates.
const workstation = {
  labels:Object.fromEntries(Object.keys(chrome).map(name=>[name,renderToStaticMarkup(createElement(ChromeLabel,{name}))])),
  icons:Object.fromEntries(Object.keys(chromeIcons).map(name=>[name,renderToStaticMarkup(createElement(ChromeIcon,{name}))])),
  routes: workspaceRoutes,
}
import { readFileSync, writeFileSync } from "node:fs"
import { resolve, dirname, relative } from "node:path"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../lib/", import.meta.url)),
  modules = new Map()
function add(file) {
  const key = relative(root, file)
  if (!/^[\w/-]+\.ts$/.test(key))
    throw new Error("Unexpected desktop import " + key)
  if (modules.has(key)) return key
  modules.set(key, "")
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const body = outputText.replace(/require\("([^"]+)"\)/g, (_, id) => {
    // Branch hashing is exclusive to the server-side GitHub publisher. Fail closed on that path.
    if (
      ["landing-sync.ts", "github-proposals.ts"].includes(key) &&
      id === "node:crypto"
    )
      return "({createHash(){throw Error('Publishing requires the Dock server')}})"
    if (!id.startsWith(".")) throw Error("Nonlocal dependency " + id)
    return "load(" + JSON.stringify(add(resolve(dirname(file), id))) + ")"
  })
  modules.set(
    key,
    JSON.stringify(key) + ":function(exports,load){" + body + "\n}",
  )
  return key
}
for (const id of ["desktop-crew", "company-guide"])
  add(resolve(root, id + ".ts"))
writeFileSync(
  process.argv[2],
  "globalThis.DockChrome=Object.freeze("+JSON.stringify(workstation)+");(()=>{const modules={" +
    [...modules.values()].join(",") +
    '};const cache=new Map();function load(id){if(!cache.has(id)){const obj={};cache.set(id,obj);modules[id](obj,load)}return cache.get(id)}globalThis.DockCore=Object.freeze({...load("desktop-crew.ts"),...load("company-guide.ts")});})();',
)
