import { test } from "node:test"
import assert from "node:assert/strict"
import { createCapturingFetch, createShipyardCapture } from "../lib/inference/shipyard-capture.ts"
import { CHIEF_EXECUTIVE_TOOLS_PROMPT } from "../lib/chief-chat-tools-pure.ts"
import { isBetaPathAllowed } from "../lib/owner-gate.ts"

test("createCapturingFetch excludes retired direct anthropic route by default and retries on 404", async () => {
  const originalFetch = globalThis.fetch
  const seenBodies = []
  let callCount = 0

  globalThis.fetch = async (_input, init) => {
    callCount++
    seenBodies.push(JSON.parse(String(init?.body ?? "{}")))
    if (callCount === 1) {
      return new Response(
        JSON.stringify({
          error: { message: "model: claude-sonnet-4-5 was not found. It was retired on 2026-11-30." },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      )
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "Here are the top AI assistants." } }],
        usage: { prompt_tokens: 42, completion_tokens: 18 },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "x-shipyard-model": "anthropic/claude-sonnet-5",
          "x-shipyard-provider": "hopscotch",
          "x-shipyard-cost-usd": "0.000264",
        },
      },
    )
  }

  try {
    const capture = createShipyardCapture()
    const wrapped = createCapturingFetch("https://shipyard-inference.vercel.app/v1", capture)
    const res = await wrapped("https://shipyard-inference.vercel.app/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-dock-run": "worker" },
      body: JSON.stringify({
        model: "auto",
        stream: false,
        messages: [{ role: "user", content: "What are the most popular personal ai assistant products right now?" }],
      }),
    })

    assert.equal(res.status, 200)
    assert.equal(callCount, 2)
    assert.ok(!seenBodies[0].shipyard.providers.includes("anthropic"))
    assert.deepEqual(seenBodies[1].shipyard.providers, ["openai", "hopscotch"])
    assert.equal(capture.calls[0].failover, true)
    assert.equal(capture.calls[0].provider, "hopscotch")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("CHIEF_EXECUTIVE_TOOLS_PROMPT includes web_search for direct Q&A and /api/runs is allowed for beta accounts", () => {
  assert.ok(CHIEF_EXECUTIVE_TOOLS_PROMPT.includes("`web_search`"))
  assert.ok(CHIEF_EXECUTIVE_TOOLS_PROMPT.includes("never stage a swarm for simple Q&A"))
  assert.equal(isBetaPathAllowed("/api/runs/conv-1/run-1"), true)
})

test("durable Shipyard capture never repeats an ambiguous 5xx or 404 at the transport layer", async () => {
  const endpoint = "https://gateway.invalid/v1"
  for (const status of [404, 500, 502, 503]) {
    const bodies = []
    const capture = createShipyardCapture({ allowRouteFallback: false })
    const wrapped = createCapturingFetch(endpoint, capture, async (_input, init) => {
      bodies.push(JSON.parse(init.body))
      // A failed response may already reflect billed upstream work. It must not
      // be hidden behind a second successful HTTP request.
      if (bodies.length > 1) assert.fail("Unexpected second transport dispatch")
      return new Response(JSON.stringify({ error: "upstream unavailable" }), {
        status, headers: { "content-type": "application/json", "x-shipyard-cost-usd": "0.04" },
      })
    })
    const response = await wrapped(endpoint + "/chat/completions", {
      method: "POST", headers: { "x-dock-run": "worker" },
      body: JSON.stringify({ model: "auto", stream: false, messages: [] }),
    })
    assert.equal(response.status, status)
    assert.deepEqual(await response.json(), { error: "upstream unavailable" })
    assert.equal(bodies.length, 1)
    assert.equal(Array.isArray(bodies[0].shipyard.providers), true)
    assert.equal(capture.calls.length, 1)
    assert.equal(capture.calls[0].httpStatus, status)
    assert.equal(capture.calls[0].costUsd, 0.04)
    assert.equal(capture.calls[0].failover, false)
    assert.ok(capture.calls[0].endedAt)
  }
})

test("durable Shipyard transport loss is recorded once with unknown billing", async () => {
  const capture = createShipyardCapture({ allowRouteFallback: false })
  const cause = Error("connection lost after send")
  let sends = 0
  const wrapped = createCapturingFetch("https://gateway.invalid/v1", capture, async () => {
    sends++
    throw cause
  })
  await assert.rejects(wrapped("https://gateway.invalid/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "auto", stream: false }),
  }), error => error === cause)
  assert.equal(sends, 1)
  assert.equal(capture.calls.length, 1)
  assert.equal(capture.calls[0].httpStatus, null)
  assert.equal(capture.calls[0].costUsd, null)
  assert.equal(capture.calls[0].billed, null)
  assert.ok(capture.calls[0].endedAt)
})

test("durable policy propagates through the SDK model factory and workspace-key override", async () => {
  const { readFileSync } = await import("node:fs")
  for (const path of [
    "lib/worker.ts", "lib/tinker/worker.ts", "lib/home-runs.ts", "lib/swarm-synthesis-server.ts",
  ]) {
    const source = readFileSync(new URL("../" + path, import.meta.url), "utf8")
    assert.match(source, /createShipyardCapture\(\{ allowRouteFallback: false \}\)/, path)
  }
  const providers = readFileSync(new URL("../lib/inference/providers.ts", import.meta.url), "utf8")
  assert.match(providers, /createCapturingFetch\(baseURL, capture\)/)
})

test("real AI SDK maxRetries: 0 cannot trigger a hidden durable Shipyard fallback", async () => {
  const { createOpenAI } = await import("@ai-sdk/openai")
  const { generateText, streamText } = await import("ai")
  const endpoint = "https://gateway.invalid/v1"
  for (const streaming of [false, true]) {
    const capture = createShipyardCapture({ allowRouteFallback: false })
    let sends = 0
    const provider = createOpenAI({
      apiKey: "fixture-only", baseURL: endpoint,
      fetch: createCapturingFetch(endpoint, capture, async () => {
        sends++
        return new Response(JSON.stringify({ error: { message: "upstream response lost" } }), {
          status: 502, headers: { "content-type": "application/json" },
        })
      }),
    })
    const options = {
      model: provider.chat("auto"), prompt: "fixture-only", maxRetries: 0,
      headers: { "x-dock-run": "worker" },
    }
    if (streaming) {
      let sawError = false
      const result = streamText({ ...options, onError: () => {} })
      for await (const part of result.fullStream) {
        if (part.type === "error") sawError = true
      }
      assert.equal(sawError, true)
    } else {
      await assert.rejects(generateText(options), /upstream response lost/)
    }
    assert.equal(sends, 1)
    assert.equal(capture.calls.length, 1)
    assert.equal(capture.calls[0].httpStatus, 502)
    assert.equal(capture.calls[0].costUsd, null)
  }
})
