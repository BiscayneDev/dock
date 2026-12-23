import { Sandbox } from "@vercel/sandbox"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { posix } from "node:path"

type TraceResult = {
  verified: boolean
  reason?: string
  before?: { exit: 1; traced: true }
  after?: { exit: 0; traced: true }
  scenarioHash?: string
}

const fail = (reason: string): TraceResult => ({ verified: false, reason })
const failures = new Set([
  "invalid_arguments",
  "scenario_changed",
  "expected_assertion_missing",
  "before_trace_missing",
  "after_failed",
  "after_trace_missing",
  "function_moved",
  "runner_error",
])
const node = "node_modules/node-linux-x64/bin/node"
const runner = "scripts/pinpoint-regression.mjs"

function validFixture(files: Record<string, string>, scenario: string) {
  const entries = Object.entries(files)
  if (!Object.hasOwn(files, scenario) || entries.length > 256) return false
  let bytes = 0
  return entries.every(([path, source]) => {
    if (
      typeof source !== "string" ||
      !/^[\w./-]+\.(?:[cm]?[jt]s|json)$/.test(path) ||
      path
        .split("/")
        .some((part) => !part || part.startsWith(".") || part === "node_modules" || part === "pinpoint.json")
    )
      return false
    bytes += Buffer.byteLength(source)
    return bytes <= 8 * 1024 * 1024
  })
}

export async function traceRegression(
  before: Record<string, string>,
  after: Record<string, string>,
  scenario: string,
  fn: string,
): Promise<TraceResult> {
  if (
    !/\.[cm]?[jt]s$/.test(scenario) ||
    !fn ||
    fn.startsWith("-") ||
    !validFixture(before, scenario) ||
    !validFixture(after, scenario)
  )
    return fail("invalid_arguments")
  if (before[scenario] !== after[scenario]) return fail("scenario_changed")
  const scenarioHash = createHash("sha256").update(before[scenario]).digest("hex")
  let sandbox: Sandbox | undefined
  let phase = "runner"
  try {
    const script = await readFile(process.cwd() + "/scripts/pinpoint-regression.mjs")
    // SDK authenticates the control plane via Vercel OIDC. No caller env,
    // repository checkout, credentials, ports or snapshots enter this VM.
    phase = "create"
    sandbox = await Sandbox.create({
      image: "vercel/sandbox/node:24",
      architecture: "amd64",
      persistent: false,
      timeout: 120_000,
      networkPolicy: { allow: ["registry.npmjs.org"] },
    })
    phase = "install"
    const setup = await sandbox.runCommand(
      "npm",
      [
        "install",
        "--prefix",
        sandbox.cwd,
        "--no-save",
        "--no-package-lock",
        "--ignore-scripts",
        "--no-fund",
        "--no-audit",
        "--registry=https://registry.npmjs.org",
        "--fetch-retries=1",
        "usepinpoint@2.0.0",
        "typescript@6.0.3",
        "node-linux-x64@26.8.0",
      ],
      { timeoutMs: 60_000 },
    )
    if (setup.exitCode !== 0) return fail("sandbox_install_failed")
    phase = "deny"
    await sandbox.update({ networkPolicy: "deny-all" })
    phase = "node"
    const binary = posix.join(sandbox.cwd, node)
    const version = await sandbox.runCommand(binary, ["--version"])
    if (version.exitCode !== 0 || (await version.stdout()).trim() !== "v26.8.0")
      return fail("sandbox_node_failed")

    phase = "stage"
    const files = [{ path: runner, content: script }]
    for (const [side, tree] of Object.entries({ before, after })) {
      for (const [path, source] of Object.entries(tree)) {
        files.push({ path: side + "/" + path, content: Buffer.from(source) })
      }
    }
    const dirs = new Set(files.map((file) => posix.dirname(file.path)))
    if ((await sandbox.runCommand("mkdir", ["-p", "--", ...dirs])).exitCode !== 0)
      return fail("sandbox_mkdir_failed")
    await sandbox.writeFiles(files)
    phase = "run"
    const command = await sandbox.runCommand(
      binary,
      [runner, "--before", "before", "--after", "after", "--scenario", scenario, "--function", fn],
      { timeoutMs: 40_000 },
    )
    phase = "evidence"
    const result = JSON.parse(await command.stdout())
    if (command.exitCode === 1 && result?.verified === false && failures.has(result.reason))
      return fail(result.reason)
    if (
      command.exitCode !== 0 ||
      result?.verified !== true ||
      result.scenarioHash !== scenarioHash ||
      result.before?.exit !== 1 ||
      result.before?.traced !== true ||
      result.after?.exit !== 0 ||
      result.after?.traced !== true
    )
      return fail("invalid_evidence")
    return {
      verified: true,
      scenarioHash,
      before: { exit: 1, traced: true },
      after: { exit: 0, traced: true },
    }
  } catch {
    return fail(`sandbox_${phase}_failed`)
  } finally {
    if (sandbox) {
      try {
        await sandbox.delete()
      } catch {
        await sandbox.stop().catch(() => undefined)
      }
    }
  }
}
