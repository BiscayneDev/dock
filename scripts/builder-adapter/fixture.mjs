// Deterministic SSE provider. The first model reply requests a read, the next returns a draft.
export function fakeHost(draft, rows, priced = true) {
  let requests = 0, reads = 0
  return {
    counts: () => ({ requests, reads }),
    readFixture() { reads++; return rows },
    async dispatch(url, init) {
      if (url !== "https://shipyard.invalid/v1/messages" || init.method !== "POST") throw Error("Unexpected dispatch")
      const tool = requests++ === 0
      const events = [
        { type: "message_start", message: { id: "msg_" + requests, type: "message", role: "assistant",
          model: "claude-haiku-5-5", content: [], usage: { input_tokens: 8, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: tool
          ? { type: "tool_use", id: "call_fixture", name: "read_fixture", input: {} } : { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: tool
          ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: draft } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
          usage: { output_tokens: 3 } },
        { type: "message_stop" },
      ]
      return new Response(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
        headers: { "content-type": "text/event-stream", "x-shipyard-model": "anthropic/claude-haiku-5-5",
          ...(priced || tool ? { "x-shipyard-cost-usd": "0.007" } : {}) },
      })
    },
  }
}
