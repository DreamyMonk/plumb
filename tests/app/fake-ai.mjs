import http from "node:http";

/** Stands in for the AI service, so tests cost nothing. Records what it was sent. */
export async function startFakeAi() {
  const seen = { messages: [], local: [], keys: new Set(), dropped: 0 };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const json = (data) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      // The same server also plays a local Ollama, which needs no key.
      if (req.url === "/api/tags") return json({ models: [{ name: "llama-test:latest" }] });
      if (req.url === "/api/show") return json({ capabilities: ["completion", "tools"], model_info: { "llama.context_length": 131072 } });
      if (req.url === "/api/chat") {
        seen.local.push(JSON.parse(body));
        res.write(`${JSON.stringify({ message: { role: "assistant", content: "Hello from " }, done: false })}\n`);
        return res.end(JSON.stringify({ message: { role: "assistant", content: "the local model." }, done: true, done_reason: "stop" }));
      }
      const key = req.headers["x-api-key"] ?? req.headers.authorization?.replace("Bearer ", "");
      seen.keys.add(key);
      const reply = (status, data) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      if (key !== "sk-test-good") return reply(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      if (req.method === "GET") return reply(200, { data: [{ type: "model", id: "claude-sonnet-5-5", display_name: "Model", lifecycle: "active", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null });
      seen.messages.push(body);
      const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      send({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "model", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello from the test AI." } });
      if (body.includes("never finish")) return void res.on("close", () => seen.dropped++);
      send({ type: "content_block_stop", index: 0 });
      send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
      send({ type: "message_stop" });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => (server.closeAllConnections(), server.close()) };
}
