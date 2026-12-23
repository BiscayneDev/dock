import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdirSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createCapturingFetch, createShipyardCapture } from "../../lib/inference/shipyard-capture.ts"
import { artifactHash } from "../../lib/decisions.ts"
import { centsFromUsd } from "../../lib/task-runs.ts"

const sha256 = "63badf4c1d0eeb1df377727c837fa989a24e2cfefe76925925b4f5a61d094e7b"
const endpoint = "https://shipyard.invalid/v1/messages"
const model = "claude-haiku-5-5"

// Only consume a pre-fetched release. No package lifecycle scripts or remote resolution.
export async function loadSdk(archive, root) {
  const bytes = readFileSync(archive)
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error("SDK checksum mismatch")
  const dest = join(root, "sdk")
  mkdirSync(dest, { mode: 0o700 })
  execFileSync("tar", ["xz", "--strip-components=1", "-C", dest], { input: bytes })
  const { AgentRuntime } = await import(pathToFileURL(join(dest, "dist/index.js")))
  const { Sql } = await import(pathToFileURL(join(dest, "dist/node/index.js")))
  const wasm = await WebAssembly.compile(readFileSync(join(dest, "dist/nanocode_wasm.wasm")))
  return { AgentRuntime, Sql, wasm }
}

export async function driveBuilder(sdk, directory, job, host) {
  if (!Number.isSafeInteger(job.remainingCents) || job.remainingCents < 2) throw Error("Insufficient budget")
  const { binding, previous, snapshot, revision, prompt } = job
  const key = artifactHash({ binding, previous, snapshot, revision, prompt, sha256, model })
  const scope = "builder-" + key
  const request = "turn-" + key
  const session = [key.slice(0,8), key.slice(8,12), "4"+key.slice(13,16), "8"+key.slice(17,20), key.slice(20,32)].join("-")
  const sql = sdk.Sql.open(join(directory, key + ".sqlite"))
  // Keep a separate durable accounting record. A replayed WASM response may require
  // no dispatch, which must never turn a previously billed turn into a free one.
  const ledger = new DatabaseSync(join(directory, key + ".meter"))
  ledger.exec("create table if not exists calls (id integer primary key, receipt text)")
  const calls = () => ledger.prepare("select receipt from calls order by id").all()
    .map(row => row.receipt ? JSON.parse(row.receipt) : { model: null, status: null, costUsd: null })
  const capture = createShipyardCapture()
  const send = createCapturingFetch(endpoint, capture, (url, init) => host.dispatch(url, init))
  let runtime, toolCalls = 0
  try {
    // A process may die after dispatch and before its receipt is durable.
    // Do not send again or present a draft while any charge is unresolved.
    const saved = calls()
    if (saved.some(call => call.costUsd === null || call.status !== 200))
      return { output: null, calls: saved, cents: null }
    runtime = await sdk.AgentRuntime.instantiate(sdk.wasm, sql, { published() {} })
    await runtime.open({
      scope, session_id: session, provider: "claude", model, endpoint, subscription: false,
      code_mode: false, hands: false, workspace_tools: "none", remote: false, web_search: false,
      tools: [{ name: "read_fixture", description: "Read the pinned synthetic dashboard inputs.", effect: "none",
        parameters: { type: "object", properties: {}, additionalProperties: false } }],
    }, {
      async dispatch(req, signal) {
        if (req.endpoint !== endpoint || req.method !== "POST" || req.subagent || calls().length >= 2)
          throw Error("Model request refused")
        const previous = calls()
        if (previous.some(c => c.costUsd === null || c.status !== 200) ||
            previous.reduce((n,c) => n + centsFromUsd(c.costUsd), 0) + 1 > job.remainingCents)
          throw Error("Unpriced or exhausted")
        await job.record?.("reserve", { index: previous.length })
        const id = ledger.prepare("insert into calls default values").run().lastInsertRowid
        const res = await send(endpoint, { method: "POST", body: req.body, signal })
        const bytes = await res.arrayBuffer()
        const c = capture.calls.at(-1)
        const receipt = { model: c.model, costUsd: centsFromUsd(c.costUsd) === null ? null : c.costUsd, status: c.httpStatus }
        await job.record?.("price", { index: previous.length, call: receipt })
        ledger.prepare("update calls set receipt=? where id=?").run(JSON.stringify(receipt), id)
        return new Response(bytes, { status: res.status, headers: res.headers })
      },
      tools: { async call(name, input) {
        if (name !== "read_fixture" || JSON.stringify(input) !== "{}" || ++toolCalls > 1) throw Error("Tool refused")
        return host.readFixture(job.snapshot)
      } },
    })
    let turn = await runtime.turn(scope, request)
    if (!turn) await runtime.submit(scope, { request_id: request, prompt: job.prompt, metadata: {} })
    if (host.afterSubmit) await host.afterSubmit()
    for (let step = 0; step < 12; step++) {
      turn = await runtime.turn(scope, request)
      if (turn?.report.status === "completed") break
      const pending = (await runtime.pending(scope))[0]
      if (!pending || pending.report.request_id !== request) throw Error("Turn unavailable")
      const progress = await runtime.drive(request)
      if (progress.retry) throw Error("SDK turn interrupted")
      if (progress.waiting) await new Promise(resolve => setTimeout(resolve, 10))
    }
    // A reopened completed report omits ok.message. Read the scoped durable log instead.
    let output = turn?.report.ok?.message
    if (!output && turn?.report.status === "completed") {
      const page = await runtime.page(scope, 0, 128, request)
      if (page.has_more) throw Error("Fixture log exceeds cap")
      output = page.events.findLast(e => e.request_id === request && e.event.source === "agent" &&
        e.event.event?.type === "assistant.message")?.event.event.payload.text
    }
    if (turn?.report.status !== "completed" || typeof output !== "string" || !output.trim()) throw Error("Incomplete turn")
    const meter = calls()
    const known = meter.length > 0 && meter.every(c => c.status === 200 && c.model && centsFromUsd(c.costUsd) !== null)
    return { output, calls: meter, cents: known ? centsFromUsd(meter.reduce((n,c) => n + c.costUsd, 0)) : null }
  } finally {
    try { await runtime?.dispose() } finally { ledger.close(); sql.close() }
  }
}

// Only Builder produces an artifact here. Dock retains the stage graph, authorizations,
// checks, critic and Inbox. Never treat SDK-provided tool names as permission grants.
export function nanocodeBuilder(sdk, directory, stages, createHost) {
  return {
    ...stages,
    engine: "nanocode-ts/405c3b6",
    estimate: stage => stage === "build" ? 2 : stages.estimate(stage),
    async perform(stage, revision, context) {
      if (stage !== "build") return stages.perform(stage, revision, context)
      const result = await driveBuilder(sdk, directory, {
        ...context, revision, snapshot: stages.snapshot, prompt: stages.buildPrompt(revision),
      }, createHost(revision))
      if (result.output === null) return { evidence: "", meter: result.calls, cents: null }
      const draft = JSON.parse(result.output)
      if (!draft || Array.isArray(draft) || typeof draft !== "object") throw Error("Invalid draft")
      const output = { evidence: artifactHash(draft), model: result.calls.at(-1)?.model,
        meter: result.calls, cents: result.cents }
      if (output.cents !== null) await context.record?.("checkpoint", { result: output })
      return output
    },
  }
}
