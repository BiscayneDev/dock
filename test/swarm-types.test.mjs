import test from "node:test"
import assert from "node:assert/strict"
import {
  EVENT_CHIEF_SYNTHESIS,
  consumeSwarmSseBuffer,
  formatSwarmSse,
} from "../lib/swarm-types.ts"

const BRIEF_ID = "11111111-2222-3333-4444-555555555555"
const RUN_ID_SCOUT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

test("EVENT_CHIEF_SYNTHESIS matches canonical task_run_events kind", () => {
  assert.equal(EVENT_CHIEF_SYNTHESIS, "chief_synthesis")
})

test("formatSwarmSse encodes standard SSE frames and round-trips all SwarmStreamEvent variants", () => {
  const sampleEvents = [
    {
      type: "swarm_started",
      briefId: BRIEF_ID,
      runCount: 4,
      budgetCents: 80,
    },
    {
      type: "run_status",
      briefId: BRIEF_ID,
      runId: RUN_ID_SCOUT,
      agentKey: "scout",
      agentName: "Researcher",
      status: "running",
      servedModel: "anthropic/claude-sonnet-4-5",
      spentCents: 12,
      error: null,
    },
    {
      type: "tool_step",
      briefId: BRIEF_ID,
      runId: RUN_ID_SCOUT,
      agentKey: "scout",
      tool: "web_search",
      label: "Searching x402 Solana USDC settlement docs",
      step: 1,
      createdAt: "2026-11-28T18:00:00.000Z",
    },
    {
      type: "text_delta",
      briefId: BRIEF_ID,
      runId: RUN_ID_SCOUT,
      agentKey: "scout",
      preview: "Solana USDC settlement via x402 finalizes sub-second with deterministic metering.",
    },
    {
      type: "chief_synthesizing",
      briefId: BRIEF_ID,
    },
    {
      type: "synthesis_delta",
      briefId: BRIEF_ID,
      preview: "Ship x402 Solana USDC metering first and gate Base USDC behind demand.",
    },
    {
      type: "swarm_complete",
      briefId: BRIEF_ID,
      state: "succeeded",
      spentCents: 42,
      synthesis: {
        headline: "Launch x402 Solana USDC metering first and pair MoonPay Commerce for fiat onramps.",
        bullets: [
          {
            role: "Researcher",
            takeaway: "x402 per-request settlement avoids custodial float.",
          },
        ],
        nextActions: [
          {
            id: "act-knowledge",
            kind: "save_knowledge",
            label: "Save x402 spec to Knowledge",
            rationale: "Preserve verified settlement findings for future runs.",
            payload: {
              docId: "domain/swarm-x402-metering",
              title: "x402 Solana USDC Metering",
              description: "Verified findings on x402 Solana USDC per-call settlement.",
              tags: ["payments", "x402", "solana"],
            },
          },
        ],
        synthesizedBy: "auto",
        createdAt: "2026-11-28T18:01:00.000Z",
      },
    },
    {
      type: "swarm_error",
      briefId: BRIEF_ID,
      error: "Upstream timeout",
    },
  ]

  for (const ev of sampleEvents) {
    const wire = formatSwarmSse(ev)
    assert.ok(wire.startsWith(`event: ${ev.type}\ndata: `))
    assert.ok(wire.endsWith("\n\n"))

    const parsed = consumeSwarmSseBuffer(wire)
    assert.equal(parsed.remainder, "")
    assert.deepEqual(parsed.events, [ev])
  }
})

test("consumeSwarmSseBuffer handles multiple events in a single chunk and retains trailing remainder", () => {
  const ev1 = {
    type: "swarm_started",
    briefId: BRIEF_ID,
    runCount: 4,
    budgetCents: 60,
  }
  const ev2 = {
    type: "chief_synthesizing",
    briefId: BRIEF_ID,
  }
  const partialTail = 'event: synthesis_delta\ndata: {"type":"synthesis_delta","brief'

  const combined = formatSwarmSse(ev1) + formatSwarmSse(ev2) + partialTail
  const firstPass = consumeSwarmSseBuffer(combined)

  assert.deepEqual(firstPass.events, [ev1, ev2])
  assert.equal(firstPass.remainder, partialTail)

  const completion = `Id":"${BRIEF_ID}","preview":"Ready"}\n\n`
  const secondPass = consumeSwarmSseBuffer(firstPass.remainder + completion)
  assert.equal(secondPass.remainder, "")
  assert.deepEqual(secondPass.events, [
    {
      type: "synthesis_delta",
      briefId: BRIEF_ID,
      preview: "Ready",
    },
  ])
})

test("consumeSwarmSseBuffer reassembles partial multi-chunk splits including across \\n\\n boundaries", () => {
  const streamEvents = [
    { type: "swarm_started", briefId: BRIEF_ID, runCount: 2, budgetCents: 40 },
    {
      type: "tool_step",
      briefId: BRIEF_ID,
      runId: RUN_ID_SCOUT,
      agentKey: "scout",
      tool: "webfetch",
      label: "Reading https://solana.com/docs",
      step: 1,
      createdAt: "2026-11-28T18:02:00.000Z",
    },
    {
      type: "text_delta",
      briefId: BRIEF_ID,
      runId: RUN_ID_SCOUT,
      agentKey: "scout",
      preview: "Line 1 with escaped newline \\n and colon: inside JSON",
    },
    {
      type: "swarm_complete",
      briefId: BRIEF_ID,
      state: "succeeded",
      spentCents: 18,
      synthesis: null,
    },
  ]

  const fullStream =
    ": connected\n\n" +
    formatSwarmSse(streamEvents[0]) +
    ": ping\n\n" +
    formatSwarmSse(streamEvents[1]) +
    formatSwarmSse(streamEvents[2]) +
    ": ping\n\n" +
    formatSwarmSse(streamEvents[3])

  // Test explicit split right between the two newlines of \n\n
  const singleFrame = formatSwarmSse(streamEvents[0])
  const withoutFinalLf = singleFrame.slice(0, -1) // ends with single \n
  const splitFirst = consumeSwarmSseBuffer(withoutFinalLf)
  assert.deepEqual(splitFirst.events, [])
  assert.equal(splitFirst.remainder, withoutFinalLf)
  const splitSecond = consumeSwarmSseBuffer(splitFirst.remainder + "\n")
  assert.deepEqual(splitSecond.events, [streamEvents[0]])
  assert.equal(splitSecond.remainder, "")

  // Test deterministic small chunk sizes (1, 3, 7, 13 chars) across the entire stream
  for (const stepSize of [1, 3, 7, 13]) {
    let remainder = ""
    const collected = []
    for (let i = 0; i < fullStream.length; i += stepSize) {
      const chunk = fullStream.slice(i, i + stepSize)
      const res = consumeSwarmSseBuffer(remainder + chunk)
      collected.push(...res.events)
      remainder = res.remainder
    }
    assert.equal(remainder, "")
    assert.deepEqual(collected, streamEvents)
  }
})

test("consumeSwarmSseBuffer ignores SSE heartbeat comments (: connected, : ping, inline comments)", () => {
  const validEvent = {
    type: "chief_synthesizing",
    briefId: BRIEF_ID,
  }
  const wire =
    ": connected\n\n" +
    ": ping\n\n" +
    `: inline comment before event\nevent: chief_synthesizing\n: inline comment mid-frame\ndata: ${JSON.stringify(validEvent)}\n\n` +
    ": trailing-ping\n\n"

  const res = consumeSwarmSseBuffer(wire)
  assert.equal(res.remainder, "")
  assert.deepEqual(res.events, [validEvent])
})

test("consumeSwarmSseBuffer skips malformed JSON and untyped payloads gracefully without dropping valid frames", () => {
  const goodBefore = {
    type: "swarm_started",
    briefId: BRIEF_ID,
    runCount: 4,
    budgetCents: 80,
  }
  const goodAfter = {
    type: "swarm_error",
    briefId: BRIEF_ID,
    error: "Recovered after bad frame",
  }

  const noisyWire =
    formatSwarmSse(goodBefore) +
    "event: broken\ndata: {not-valid-json\n\n" +
    "event: primitive\ndata: 12345\n\n" +
    "event: nullish\ndata: null\n\n" +
    'event: missing_type\ndata: {"briefId":"123"}\n\n' +
    "event: empty_frame\n\n" +
    formatSwarmSse(goodAfter)

  const res = consumeSwarmSseBuffer(noisyWire)
  assert.equal(res.remainder, "")
  assert.deepEqual(res.events, [goodBefore, goodAfter])
})

test("consumeSwarmSseBuffer normalizes CRLF line endings and multi-line data frames", () => {
  const ev = {
    type: "text_delta",
    briefId: BRIEF_ID,
    runId: RUN_ID_SCOUT,
    agentKey: "builder",
    preview: "CRLF frame decoded cleanly",
  }
  const prettyLines = JSON.stringify(ev, null, 2).split("\n")
  const multiLineDataCrlf =
    ": connected\r\n\r\n" +
    "event: text_delta\r\n" +
    prettyLines.map((line) => `data: ${line}`).join("\r\n") +
    "\r\n\r\n" +
    "event: chief_synthesizing\r\ndata: {\"type\":\"chief_synthesizing\""

  const first = consumeSwarmSseBuffer(multiLineDataCrlf)
  assert.deepEqual(first.events, [ev])
  assert.equal(
    first.remainder,
    'event: chief_synthesizing\ndata: {"type":"chief_synthesizing"',
  )

  const second = consumeSwarmSseBuffer(
    first.remainder + `,"briefId":"${BRIEF_ID}"}\r\n\r\n`,
  )
  assert.equal(second.remainder, "")
  assert.deepEqual(second.events, [{ type: "chief_synthesizing", briefId: BRIEF_ID }])
})
