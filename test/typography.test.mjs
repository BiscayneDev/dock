import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { embeddedTypography } from "../lib/embedded-typography.ts"

const read = file => readFileSync(file,"utf8")
const css = read("desktop/typography.css")

test("the same variable fonts ship in Next, offline Dock and both isolated first-party documents", async () => {
  assert.match(read("app/globals.css"), /@import "..\/desktop\/typography.css"/)
  assert.match(read("desktop/index.html"), /href="typography.css"/)
  assert.match(read("desktop/build.sh"), /\*\.css .*\*\.woff/)
  const embedded = await embeddedTypography()
  assert.doesNotMatch(embedded,/url\((?!data:font\/woff2;base64,)/)
  assert.equal(css.match(/font-weight: 100 900/g)?.length,2)
  for (const name of ["GeistVF.woff","GeistMonoVF.woff"]) {
    const bytes = readFileSync("desktop/"+name)
    assert.equal(bytes.toString("ascii",0,4),"wOF2")
    assert.ok(embedded.includes(bytes.toString("base64")))
    assert.ok(css.includes('url("./'+name+'") format("woff2")'))
  }
  for (const path of ["app/tinker/route.ts","app/home/page.tsx"])
    assert.ok(read(path).includes("await embeddedTypography()"))
  for (const path of ["app/tinker/route.ts","app/home/Home.tsx"])
    assert.match(read(path),/font-src data:;/)
  assert.match(read("app/home/Home.tsx"),/sandbox="allow-scripts"/)
})

test("no secondary type sources in Dock chrome", () => {
  for (const root of ["app","components","desktop"]) {
    for (const file of readdirSync(root,{recursive:true})) {
      if (!/\.(css|tsx)$/.test(file) || file==="typography.css") continue
      assert.doesNotMatch(read(root+"/"+file), /@font-face|next\/font|Georgia|Iowan Old Style|font-serif|--ws-display|var\(--serif\)/,file)
    }
  }
  const chrome = read("app/tinker/canvas.html").split("</style>")[0]
  assert.doesNotMatch(chrome,/Georgia|Menlo|system-ui|-apple-system/)
  assert.match(css,/--type-label: 12px;/)
  for (const role of ["title","reading","section","caption","body","control","code"])
    assert.ok(css.includes("--type-"+role+":"))
})

test("both rails and the conversation hierarchy consume the shared sizes and leading", () => {
  for (const path of ["components/Sidebar.module.css","desktop/style.css"])
    assert.ok(read(path).includes("font:var(--type-control)"))
  const shared = read("desktop/workstation.css")
  for (const [selector,role] of [["data-thread-header","thread"],["data-answer","reading"],["data-ws-context","section"]])
    assert.ok(shared.split("\n").some(line=>line.includes("["+selector+"]") && line.includes("font:var(--type-"+role+")")))
})

test("compact desktop keeps approval prose and Chief hierarchy across the panel breakpoint", () => {
  assert.ok(css.includes("pre:not(.font-sans)"))
  const desktop = css.split("@media (min-width: 890px)")[1]
  assert.ok(desktop.includes("[data-answer] table {font:var(--type-body)"))
  assert.ok(desktop.includes("h1,h2,h3) {font:var(--type-section)"))
  assert.doesNotMatch(read("app/assistant/Chief.module.css"), /^\.desk \[data-answer\] h3 \{font-size:/m)
  assert.match(read("app/globals.css"), /@media \(min-width: 890px\)[^}]*text-\[11px\][^}]*var\(--type-label\)/)
})
