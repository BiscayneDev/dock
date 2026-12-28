import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdtempSync, readFileSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import test from "node:test"
import {runInNewContext} from "node:vm"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {chrome, chromeIcons, ChromeIcon, ChromeLabel, workspaceRoutes} from "../components/WorkspaceChrome.ts"

const read = file => readFileSync(file, "utf8")
test("offline build contains the exact React label and icon markup used by the workspace", t=>{
  const tmp = mkdtempSync(join(tmpdir(),"dock-chrome-"))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const output = join(tmp,"core.js")
  execFileSync(process.execPath,["desktop/bundle.mjs",output])
  const context = {}
  runInNewContext(read(output),context)
  const compiled = context.DockChrome
  for (const name of Object.keys(chrome))
    assert.equal(compiled.labels[name], renderToStaticMarkup(createElement(ChromeLabel,{name})))
  for (const name of Object.keys(chromeIcons))
    assert.equal(compiled.icons[name], renderToStaticMarkup(createElement(ChromeIcon,{name})))
  assert.deepEqual({...compiled.routes}, workspaceRoutes)
})

test("both renderers consume the same stylesheet, fonts, mark and workstation primitives",()=>{
  assert.match(read("app/globals.css"), /@import "..\/desktop\/workstation.css" \(min-width: 1100px\)/)
  assert.match(read("desktop/index.html"), /href="workstation.css"/)
  const css = read("desktop/workstation.css") + read("desktop/typography.css") + read("desktop/scenery.css")
  for (const file of ["GeistVF.woff","GeistMonoVF.woff","sail.svg"])
    assert.ok(css.includes('url("./'+file+'")'))
  const local = read("desktop/dock.js")
  const shared = ["components/Sidebar.tsx","app/assistant/page.tsx","components/assistant/Composer.tsx",
    "components/assistant/Station.tsx","components/assistant/ChatThread.tsx"].map(read).join("\n")
  for(const part of ["data-ws-rail","data-ws-chief","data-thread-header","data-speaker",
    "data-ws-composer","data-ws-panel","data-ws-context","ws-sources"]){
    for(const source of [local,shared,css])assert.ok(source.includes(part),part)
  }
})

test("ordinary launch uses Home and the privileged handler stays with trusted local pages",()=>{
  const native = read("desktop/main.swift")
  assert.match(native,/if !CommandLine.arguments.contains\("--local"\) \{\s+openWorkspace\(projectID: nil, briefID: nil\)/)
  assert.equal(native.match(/addScriptMessageHandler/g)?.length,1)
  assert.match(native,/guard message.webView === web, message.frameInfo.isMainFrame, trusted\(message.frameInfo.request.url\)/)
  const hosted = native.slice(native.indexOf("private func makeHostedView"),native.indexOf("private func openWorkspace"))
  assert.doesNotMatch(hosted,/addScriptMessageHandler|messageHandlers/)
  const destinations = native.split('case "workspaceRoute":')[1].split('case "resumeWorkspace":')[0]
  assert.deepEqual([...destinations.matchAll(/case "(.*?)":/g)].map(match=>match[1]),
    [workspaceRoutes.home,workspaceRoutes.inbox,workspaceRoutes.work])
  assert.doesNotMatch(destinations,/URL\(|URLRequest|body\["projectId"\]/)
  const resume = native.split('case "resumeWorkspace":')[1].split('case "workspace":')[0]
  assert.match(resume,/window.contentView === web/)
  assert.doesNotMatch(resume,/body\[|URLRequest/)
})


test("compact and wide desktop use a single workspace palette without moving the layout breakpoint",()=>{
  const scene=read("desktop/scenery.css"), workstation=read("desktop/workstation.css")
  for(const name of ["sea","selected","brand","canvas","paper","side","ink","muted","accent","input","mark"]){
    assert.equal((scene.match(new RegExp("--ws-"+name+":","g"))??[]).length,1,name)
    assert.doesNotMatch(workstation,new RegExp("--ws-"+name+":"))
  }
  assert.match(read("app/assistant/Chief.module.css"),/@media\(min-width:890px\)\{\s*\.desk \{\s*--ink:var\(--ws-ink\)/)
  assert.match(read("components/Sidebar.module.css"),/@media\(min-width:890px\)\{\s*\.rail \{--dock-ink:var\(--ws-brand\)/)
  assert.match(read("app/globals.css"),/@import "..\/desktop\/workstation.css" \(min-width: 1100px\)/)
})
