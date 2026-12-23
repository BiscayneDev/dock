#!/usr/bin/env node
// Only run against trusted commits and reviewed, synthetic regression scenarios.
// An owner token with read + approve must be distinct from the run's author.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { workspaceTool } from "../bin/mcp-client.js"
import { sanitizeVerification, verificationInput } from "../lib/builder-verification.ts"

const usage = "node scripts/verify-builder.mjs --repo OWNER/REPO --base SHA --fix SHA --run UUID --scenario test/repro.mjs --function NAME --summary 'What changed' SOURCE..."
const runner = fileURLToPath(new URL("./pinpoint-regression.mjs", import.meta.url))
const hash = bytes => createHash("sha256").update(bytes).digest("hex")
class Failure extends Error {}
function requireCheck(ok, reason) { if (!ok) throw new Failure(reason) }

export async function verifyBuilder(argv, send = fetch) {
  const options = Object.fromEntries(["repo", "base", "fix", "run", "scenario", "function", "summary"].map(k => [k, { type: "string" }]))
  let args
  try { args = parseArgs({ args: argv, options, allowPositionals: true }) }
  catch { throw new Failure(usage) }
  const { repo, base, fix, run: runId, scenario, function: fn, summary } = args.values
  const sources = args.positionals
  const fields = { repo, base, fix, scenario, fn, summary }
  for (const [key, value] of Object.entries(fields)) {
    const schema = verificationInput.properties[key]
    requireCheck(value && value.length <= schema.maxLength && new RegExp(schema.pattern).test(value), usage)
  }
  requireCheck(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(runId) && base !== fix, usage)
  requireCheck(sources.length && sources.length < 256 && new Set([...sources, scenario]).size === sources.length + 1 &&
    sources.every(path => /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?[jt]s$/.test(path)), usage)
  const auth = { DOCK_URL: "https://dock-harness.vercel.app", DOCK_MCP_TOKEN: process.env.DOCK_AGENT_TOKEN?.trim() }
  requireCheck(auth.DOCK_MCP_TOKEN, "Set DOCK_AGENT_TOKEN to the separate owner approval token")
  const call = (name, args) => workspaceTool(name, args, auth, send).catch(() => {
    // Do not echo server bodies, which could contain run output or credentials.
    throw new Failure(name + " failed. Check the owner token, run and enrolled repository.")
  })
  const temp = mkdtempSync(join(tmpdir(), "verify-builder-"))
  try {
    // Allowlist the entire subprocess environment. No token, git credential
    // helpers, node preloads or caller-supplied configuration are forwarded.
    const env = { HOME: temp, TMPDIR: temp, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1",
      GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" }
    function git(...args) {
      const child = spawnSync("git", args, { env, maxBuffer: 32 * 1024 * 1024, timeout: 20000 })
      requireCheck(child.status === 0, "Git " + args[0] + " failed. Check local commits and source paths.")
      return child.stdout
    }
    const origin = git("remote", "get-url", "origin").toString().trim().replace(/\.git$/, "")
    requireCheck(["https://github.com/", "git@github.com:", "ssh://git@github.com/"].some(prefix =>
      origin.toLowerCase() === prefix + repo.toLowerCase()), "Repository does not match origin")
    requireCheck(git("rev-list", "--parents", "-1", fix).toString().trim() === fix + " " + base,
      "Fix must have exactly one parent matching base")
    const patchHash = hash(git("diff", "--binary", "--no-ext-diff", "--no-textconv", base, fix, "--"))
    const { run, outputHash, verification } = await call("dock_get_run", { runId })
    requireCheck(run?.id === runId && run.agentKey === "builder" && run.status === "succeeded" && !run.tinker &&
      typeof run.output === "string" && run.output.trim() && hash(run.output) === outputHash,
      "Expected a completed Builder run with matching output hash")

    const before = join(temp, "before"), after = join(temp, "after")
    const driver = git("show", fix + ":" + scenario)
    const write = (dir, path, content) => {
      const dest = join(dir, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, content, { flag: "wx" })
    }
    for (const dir of [before, after]) write(dir, scenario, driver)
    let matched = false
    for (const path of sources) {
      const old = git("show", base + ":" + path), next = git("show", fix + ":" + path)
      requireCheck(!old.includes(run.output), "Builder output was already present in the base sources")
      if (next.includes(run.output)) matched = true
      write(before, path, old)
      write(after, path, next)
    }
    requireCheck(matched, "Exact Builder output missing from the fix sources")

    const child = spawnSync(process.execPath, [runner, "--before", before, "--after", after, "--scenario", scenario,
      "--function", fn], { cwd: temp, env, encoding: "utf8", timeout: 40000 })
    requireCheck(!child.error && !child.signal, "Pinpoint runner unavailable or timed out")
    const result = JSON.parse(child.stdout)
    requireCheck(child.status === 0 && result.verified && hash(driver) === result.scenarioHash,
      "Regression not verified: " + (/^[a-z_]+$/.test(result.reason) ? result.reason : "invalid_result"))
    const checks = sanitizeVerification({ ...fields, patchHash, toolVersion: "2.0.0", before: result.before,
      after: result.after, scenarioHash: result.scenarioHash })
    requireCheck(checks, "Checks did not meet the Dock verification contract")
    if (!isDeepStrictEqual(verification?.checks, checks) || verification.outputHash !== outputHash) {
      const saved = await call("dock_submit_verification", { runId, outputHash, checks })
      requireCheck(saved?.recorded && saved.runId === runId && saved.outputHash === outputHash, "Verification write not confirmed")
    }
    const read = await call("dock_get_run", { runId })
    requireCheck(read.run?.id === runId && read.outputHash === outputHash && read.verification?.outputHash === outputHash &&
      isDeepStrictEqual(read.verification.checks, checks), "Verification read-back mismatch")
    return { verified: true, runId, repo, base, fix, fn, patchHash, scenarioHash: checks.scenarioHash }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await verifyBuilder(process.argv.slice(2)))) }
  catch (error) {
    console.error(error instanceof Failure ? error.message : "Builder verification failed")
    process.exitCode = 1
  }
}
