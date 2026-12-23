#!/usr/bin/env node
// Trusted synthetic fixtures only. No application credentials, network, package
// installs, or repository hooks. Node permissions aren't a hostile-code sandbox.
// node scripts/pinpoint-regression.mjs --before old --after new \
//   --scenario repro.mjs --function compute [--pinpoint /path/to/usepinpoint]
// Use identical repro files in both trees and a node:assert/strict assertion
// with message "PINPOINT_REGRESSION". The before failure must be uncaught.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

const fail = reason => ({verified:false, reason})
const inside = (dir, path) => path === dir || path.startsWith(dir + sep)
const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const project = fileURLToPath(new URL("../", import.meta.url))

// Stage only small source fixtures. A supplied pinpoint.json or prior trace
// cannot choose the recording path, affect hook settings, or supply evidence.
function stage(source, dest) {
  let files = 0, bytes = 0
  function visit(from, to) {
    mkdirSync(to)
    for (const entry of readdirSync(from, {withFileTypes:true})) {
      if (entry.name.startsWith(".") || ["node_modules","pinpoint.json"].includes(entry.name)) continue
      if (entry.isSymbolicLink()) throw Error()
      const path = join(from,entry.name)
      const out = join(to,entry.name)
      if (entry.isDirectory()) visit(path,out)
      if (!entry.isFile() || !/\.(?:[cm]?[jt]s|json)$/.test(entry.name)) continue
      bytes += statSync(path).size
      if (++files > 256 || bytes > 8 * 1024 * 1024) throw Error()
      copyFileSync(path,out)
    }
  }
  visit(source,dest)
}

// Pinpoint v2 writes a tree per JSONL record. Its default spine groups
// fast calls under hidden/hiddenInside. A site in the metadata alone is
// never proof of execution. Count only calls outside the test driver.
function sites(out, name, scenario) {
  const hits = new Set()
  if (!existsSync(out) || statSync(out).size > 16 * 1024 * 1024) return hits
  const observe = fn => {
    if (fn?.name === name && fn.file && fn.file !== scenario && fn.line > 0) hits.add(fn.file)
  }
  for (const line of readFileSync(out,"utf8").split("\n")) {
    if (!line) continue
    const pending = [JSON.parse(line).tree]
    while (pending.length) {
      const node = pending.pop()
      observe(node.fn)
      for (const group of [node.hidden, node.hiddenInside]) {
        for (const item of group ?? []) if (item.calls > 0) observe(item.fn)
      }
      for (const child of node.children ?? []) pending.push(child)
    }
  }
  return hits
}

// Child output is discarded at the OS boundary. Record only whether Node
// observed the expected assertion, never its operands or the error stack.
const monitor = `
import { AssertionError } from "node:assert"
import { writeFileSync } from "node:fs"
if (!process.permission || process.permission.has("net")) process.exit(2)
process.on("uncaughtExceptionMonitor", error => {
  if (error instanceof AssertionError && error.code === "ERR_ASSERTION" &&
      error.message.split("\\n",1)[0] === "PINPOINT_REGRESSION")
    writeFileSync("expected", "1", {flag:"wx"})
})
`

function run(dir, register, typescript, scenario, name) {
  const fixture = join(dir,"fixture")
  const out = join(dir,"trace.jsonl")
  mkdirSync(join(dir,"node_modules")) // confine Pinpoint's transform cache
  writeFileSync(join(dir,"pinpoint.json"),JSON.stringify({root:fixture,out,agentRules:false}))
  const observer = join(dir,"observe.mjs")
  writeFileSync(observer,monitor)
  const child = spawnSync(process.execPath, [
    "--permission", "--allow-fs-read="+dir, "--allow-fs-read="+dirname(dirname(register)),
    "--allow-fs-read="+typescript, "--allow-fs-write="+dir,
    "--max-old-space-size=256", "--import", pathToFileURL(observer).href,
    "--import", pathToFileURL(register).href, join(fixture,scenario),
  ], {cwd:dir, env:{HOME:dir,TMPDIR:dir,TZ:"UTC"}, stdio:"ignore", timeout:15000, killSignal:"SIGKILL"})
  if (child.error || child.signal || child.status === null) throw Error()
  return {exit:child.status, assertion:existsSync(join(dir,"expected")), hits:sites(out,name,scenario)}
}

function main() {
  if (Number(process.versions.node.split(".")[0]) < 26) return fail("node_26_required")
  const options = Object.fromEntries(["before","after","scenario","function","pinpoint"].map(key=>[key,{type:"string"}]))
  const {values:v} = parseArgs({options})
  const name = v.function, scenario = v.scenario
  if (!v.before || !v.after || !name || !scenario || isAbsolute(scenario) ||
      !/^[\w./-]+\.[cm]?[jt]s$/.test(scenario) || scenario.split("/").some(p=>!p || p.startsWith("."))) return fail("invalid_arguments")
  const before = realpathSync(v.before), after = realpathSync(v.after)
  if (inside(before,after) || inside(after,before)) return fail("overlapping_fixtures")

  const pkg = v.pinpoint ?? join(project,"node_modules/usepinpoint")
  if (!existsSync(join(pkg,"package.json"))) return fail("pinpoint_unavailable")
  const manifest = realpathSync(join(pkg,"package.json"))
  const installed = JSON.parse(readFileSync(manifest,"utf8"))
  if (installed.name !== "usepinpoint" || installed.version !== "2.0.0") return fail("unsupported_pinpoint")
  const register = join(dirname(manifest),"dist/register.js")
  const typescript = dirname(createRequire(manifest).resolve("typescript/package.json"))
  const tmp = realpathSync(mkdtempSync(join(tmpdir(),"pinpoint-regression-")))
  try {
    const old = join(tmp,"before"), next = join(tmp,"after")
    for (const [src,dest] of [[before,old],[after,next]]) {
      if (inside(src,tmp)) return fail("overlapping_fixtures")
      mkdirSync(dest)
      stage(src,join(dest,"fixture"))
    }
    const script = dir => readFileSync(join(dir,"fixture",scenario))
    const source = script(old)
    if (!source.equals(script(next))) return fail("scenario_changed")
    const first = run(old,register,typescript,scenario,name)
    if (first.exit !== 1 || !first.assertion) return fail("expected_assertion_missing")
    if (!first.hits.size) return fail("before_trace_missing")
    const second = run(next,register,typescript,scenario,name)
    if (second.exit !== 0 || second.assertion) return fail("after_failed")
    if (!second.hits.size) return fail("after_trace_missing")
    if (![...first.hits].some(path=>second.hits.has(path))) return fail("function_moved")
    return {verified:true,scenarioHash:sha(source),before:{exit:1,traced:true},after:{exit:0,traced:true}}
  } finally {
    rmSync(tmp,{recursive:true,force:true})
  }
}

let result
try {result = main()} catch {result = fail("runner_error")}
process.stdout.write(JSON.stringify(result)+"\n")
process.exitCode = result.verified ? 0 : 1
