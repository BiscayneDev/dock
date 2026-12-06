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
